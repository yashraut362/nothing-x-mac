// Windows transport: opens the earbuds' control channel itself.
//
// The earbuds expose a serial-style service (RFCOMM) with a fixed id. Windows'
// Bluetooth sockets can connect to a paired device by that service id, so no
// separate helper program is needed:
//   1. list paired audio devices that are connected right now,
//   2. look up which RFCOMM channel carries the Nothing control service,
//   3. open that channel; the first device that accepts it is the earbuds,
//   4. relay bytes until the channel closes, then look again.
//
// The channel is resolved before connect(). A connect with the service id and
// port 0 does that lookup inside the call, and a failed lookup
// (WSAEADDRNOTAVAIL) disconnects the audio link on Intel adapters. CMF Buds 2a
// took that path on every retry. A device with no record for the service is
// not opened at all.

use std::{
    collections::HashMap,
    mem::size_of,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{sync_channel, Receiver, SyncSender},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use windows::{
    core::{GUID, PWSTR},
    Win32::{
        Devices::Bluetooth::{
            BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindNextDevice, AF_BTH,
            BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS, BTHPROTO_RFCOMM, SOCKADDR_BTH,
        },
        Foundation::HANDLE,
        Networking::WinSock::{
            closesocket, connect, recv, send, shutdown, socket, WSAAddressToStringW,
            WSAGetLastError, WSALookupServiceBeginW, WSALookupServiceEnd, WSALookupServiceNextW,
            WSAStartup, CSADDR_INFO, LUP_FLUSHCACHE, LUP_RETURN_ADDR, SD_BOTH, SEND_RECV_FLAGS,
            SOCKADDR, SOCKET, SOCK_STREAM, WSADATA, WSAQUERYSETW,
        },
    },
};

use super::probe::{self, Probe, ServiceLookup};
use super::transport::{Events, Transport};

/// Nothing / CMF control service (the same id the macOS helper uses).
const SERVICE_ID: GUID = GUID::from_u128(0xAEAC4A03_DFF5_498F_843A_34487CF133EB);
/// Bluetooth namespace id (`NS_BTH`). The windows crate this app uses does not
/// re-export it.
const NS_BTH: u32 = 16;
/// Frames waiting to be sent; more than this means the link is stuck.
const OUTBOX_SIZE: usize = 64;
/// Bluetooth "major device class" for audio/video devices (earbuds, headphones).
const MAJOR_CLASS_AUDIO: u32 = 0x04;
/// Winsock 2.2.
const WINSOCK_VERSION: u16 = 0x0202;
const NO_SOCKET: usize = usize::MAX;

struct Shared {
    /// The open channel's socket, or NO_SOCKET. Whoever swaps it out closes it.
    socket: AtomicUsize,
    stopping: AtomicBool,
    /// Held while sending, and while freeing the socket, so a send never
    /// touches a handle that was already closed.
    sending: Mutex<()>,
}

pub struct WinsockTransport {
    shared: Arc<Shared>,
    /// Frames queued for the writer thread.
    outbox: SyncSender<Vec<u8>>,
}

struct Device {
    address: u64,
    name: String,
}

/// How a device that refused the service is being retried.
struct Retry {
    failures: u32,
    next_attempt: Instant,
}

pub fn start(events: Arc<dyn Events>) -> WinsockTransport {
    let shared = Arc::new(Shared {
        socket: AtomicUsize::new(NO_SOCKET),
        stopping: AtomicBool::new(false),
        sending: Mutex::new(()),
    });
    let (outbox, frames) = sync_channel(OUTBOX_SIZE);

    let reader = shared.clone();
    thread::spawn(move || run(&reader, events.as_ref()));
    let writer = shared.clone();
    thread::spawn(move || send_frames(&writer, &frames));

    WinsockTransport { shared, outbox }
}

impl Transport for WinsockTransport {
    /// Queues the bytes and returns at once. Sending can block when the link
    /// stalls, and this is called from the app's main thread.
    fn write(&self, bytes: &[u8]) {
        if self.shared.socket.load(Ordering::SeqCst) != NO_SOCKET {
            // A full queue means the link is stuck; dropping the frame is fine,
            // the page re-reads settings it didn't get confirmed.
            let _ = self.outbox.try_send(bytes.to_vec());
        }
    }

    fn stop(&self) {
        self.shared.stopping.store(true, Ordering::SeqCst);
        close(&self.shared); // also unblocks the read loop
    }
}

/// Closes the open socket, if any. Safe to call from any thread, any number of times.
fn close(shared: &Shared) {
    let raw = shared.socket.swap(NO_SOCKET, Ordering::SeqCst);
    if raw != NO_SOCKET {
        // Shutting down first unblocks a send or receive in progress; the
        // handle is only freed once no send is using it.
        unsafe { shutdown(SOCKET(raw), SD_BOTH) };
        let _sending = shared.sending.lock().unwrap();
        unsafe { closesocket(SOCKET(raw)) };
    }
}

/// Writer thread: sends queued frames, one at a time, to the open channel.
fn send_frames(shared: &Shared, frames: &Receiver<Vec<u8>>) {
    for frame in frames {
        let _sending = shared.sending.lock().unwrap();
        let raw = shared.socket.load(Ordering::SeqCst);
        if raw == NO_SOCKET {
            continue; // disconnected while the frame was queued
        }
        let mut rest = frame.as_slice();
        while !rest.is_empty() {
            let sent = unsafe { send(SOCKET(raw), rest, SEND_RECV_FLAGS(0)) };
            if sent <= 0 {
                break; // the read loop notices the broken channel
            }
            rest = &rest[sent as usize..];
        }
    }
}

fn run(shared: &Shared, events: &dyn Events) {
    let mut wsa = WSADATA::default();
    if unsafe { WSAStartup(WINSOCK_VERSION, &mut wsa) } != 0 {
        events.log("Windows sockets could not start; Bluetooth is unavailable");
        return;
    }

    // Devices that refused the service, by address, and when to try them again.
    let mut retries: HashMap<u64, Retry> = HashMap::new();
    // "Nothing to connect to" is logged once per dry spell.
    let mut reported_none = false;
    // Devices whose control channel keeps closing right after it opens: how
    // many short sessions in a row, and when the channel may be opened again.
    // Kept apart from the retry map because a device that drops briefly
    // leaves the candidate list, which resets that map.
    let mut unstable: HashMap<u64, (u32, Option<Instant>)> = HashMap::new();

    while !shared.stopping.load(Ordering::SeqCst) {
        let candidates = connected_audio_devices();
        if candidates.is_empty() {
            if !reported_none {
                events.log("No connected Bluetooth audio device found; waiting for one");
                reported_none = true;
            }
        } else {
            reported_none = false;
        }
        // A device that disconnected starts fresh when it comes back.
        retries.retain(|address, _| candidates.iter().any(|device| device.address == *address));

        let now = Instant::now();
        let candidates: Vec<Device> = candidates
            .into_iter()
            .filter(|device| {
                !unstable
                    .get(&device.address)
                    .and_then(|(_, until)| *until)
                    .is_some_and(|until| now < until)
            })
            .collect();

        if let Some((socket, device)) = connect_to_earbuds(candidates, events, &mut retries) {
            shared.socket.store(socket.0, Ordering::SeqCst);
            // `stop` may have run between connecting and storing the socket.
            if shared.stopping.load(Ordering::SeqCst) {
                close(shared);
                break;
            }
            retries.clear();
            events.connected(&device.name, &format_address(device.address), None);

            let opened = Instant::now();
            let mut buffer = [0u8; 1024];
            let (received, error) = loop {
                let received = unsafe { recv(socket, &mut buffer, SEND_RECV_FLAGS(0)) };
                if received <= 0 {
                    // closed by the earbuds, by stop(), or the link dropped
                    let error = if received < 0 { unsafe { WSAGetLastError() }.0 } else { 0 };
                    break (received, error);
                }
                events.data(&buffer[..received as usize]);
            };
            let lasted = opened.elapsed();

            close(shared);
            if !shared.stopping.load(Ordering::SeqCst) {
                events.log(&format!(
                    "Control channel to {} closed after {:.1}s (recv returned {received}, Windows socket error {error}; 0 means the earbuds closed it, 10053/10054/10060 mean the link dropped)",
                    device.name,
                    lasted.as_secs_f64(),
                ));
            }
            events.disconnected();

            let entry = unstable.entry(device.address).or_insert((0, None));
            entry.0 = if lasted < probe::SHORT_SESSION { entry.0 + 1 } else { 0 };
            entry.1 = None;
            if let Some(pause) = probe::pause_after_session(lasted, entry.0) {
                entry.1 = Some(Instant::now() + pause);
                events.log(&format!(
                    "{} dropped {} times right after the control channel opened; leaving it alone for {} minutes so the audio stays up",
                    device.name,
                    entry.0,
                    pause.as_secs() / 60,
                ));
            }
        }

        // Wait before looking again, but wake up quickly for `stop`.
        let mut waited = Duration::ZERO;
        while waited < probe::SCAN_INTERVAL && !shared.stopping.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(100));
            waited += Duration::from_millis(100);
        }
    }
}

/// Tries each candidate that is due until one opens the control channel.
fn connect_to_earbuds(
    candidates: Vec<Device>,
    events: &dyn Events,
    retries: &mut HashMap<u64, Retry>,
) -> Option<(SOCKET, Device)> {
    for device in candidates {
        if retries
            .get(&device.address)
            .is_some_and(|retry| Instant::now() < retry.next_attempt)
        {
            continue;
        }
        let where_ = format!("{} ({})", device.name, format_address(device.address));
        let lookup = control_channel(device.address);
        let attempt = failures_of(retries, device.address) + 1;
        match probe::probe(&device.name, lookup, attempt) {
            Probe::Connect(port) => match open_channel(device.address, port) {
                Ok(socket) => {
                    events.log(&format!(
                        "Nothing control service for {where_} is on channel {port}"
                    ));
                    return Some((socket, device));
                }
                Err(error) => note_failure(
                    retries,
                    &device,
                    probe::backoff_after_connect(&device.name, error, attempt),
                    events,
                    &format!("Could not open channel to {where_}: Windows socket error {error}"),
                ),
            },
            Probe::BackOff(delay) => {
                let message = match lookup {
                    ServiceLookup::Unavailable(error) => format!(
                        "Could not look up the control service on {where_}: Windows socket error {error}"
                    ),
                    _ => format!(
                        "{where_} has no Nothing control service; leaving its audio link alone"
                    ),
                };
                note_failure(retries, &device, delay, events, &message);
            }
        }
    }
    None
}

fn failures_of(retries: &HashMap<u64, Retry>, address: u64) -> u32 {
    retries
        .get(&address)
        .map(|retry| retry.failures)
        .unwrap_or(0)
}

/// Records the miss and logs it once per device, not on every retry.
fn note_failure(
    retries: &mut HashMap<u64, Retry>,
    device: &Device,
    delay: Duration,
    events: &dyn Events,
    message: &str,
) {
    let retry = retries.entry(device.address).or_insert(Retry {
        failures: 0,
        next_attempt: Instant::now(),
    });
    retry.failures += 1;
    retry.next_attempt = Instant::now() + delay;
    if retry.failures == 1 {
        events.log(message);
    }
}

/// The RFCOMM channel for the control service, or why there isn't one.
///
/// The cached record is enough for a device Windows has already talked to. A
/// miss asks over the air once: the cache is sometimes missing a 128-bit
/// service id until something queries it. Either way, no RFCOMM socket is
/// opened here. SDP's own connection is closed before the lookup returns.
fn control_channel(address: u64) -> ServiceLookup {
    match lookup_channel(address, false) {
        ServiceLookup::NotOffered => lookup_channel(address, true),
        found => found,
    }
}

fn lookup_channel(address: u64, flush: bool) -> ServiceLookup {
    let mut context = match address_context(address) {
        Ok(context) => context,
        Err(error) => return ServiceLookup::Unavailable(error),
    };
    let mut service_id = SERVICE_ID;
    let query = WSAQUERYSETW {
        dwSize: size_of::<WSAQUERYSETW>() as u32,
        lpServiceClassId: &mut service_id,
        dwNameSpace: NS_BTH,
        lpszContext: PWSTR(context.as_mut_ptr()),
        ..Default::default()
    };
    let mut lookup = HANDLE::default();
    let flags = if flush {
        LUP_RETURN_ADDR | LUP_FLUSHCACHE
    } else {
        LUP_RETURN_ADDR
    };
    if unsafe { WSALookupServiceBeginW(&query, flags, &mut lookup) } != 0 {
        return probe::lookup_from_error(unsafe { WSAGetLastError() }.0);
    }
    // The handle is only freed once the result has been copied out of its buffer.
    let result = next_channel(lookup);
    unsafe { WSALookupServiceEnd(lookup) };
    result
}

/// `WSAAddressToString` form of a Bluetooth address, which is what a service
/// lookup takes as its device ("(AA:BB:CC:DD:EE:FF)").
fn address_context(address: u64) -> Result<Vec<u16>, i32> {
    let sockaddr = SOCKADDR_BTH {
        addressFamily: AF_BTH,
        btAddr: address,
        serviceClassId: GUID::from_u128(0),
        port: 0,
    };
    let mut buf = vec![0u16; 64];
    let mut len = buf.len() as u32;
    let rc = unsafe {
        WSAAddressToStringW(
            (&raw const sockaddr).cast(),
            size_of::<SOCKADDR_BTH>() as u32,
            None,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
    };
    if rc != 0 {
        Err(unsafe { WSAGetLastError() }.0)
    } else {
        Ok(buf)
    }
}

fn next_channel(lookup: HANDLE) -> ServiceLookup {
    // The result struct is variable sized: the addresses are written after it,
    // into this same buffer. Aligned so the struct at the front is aligned.
    // `dwSize` has to be set or the next call rejects the buffer.
    #[repr(C, align(8))]
    struct Buffer([u8; 8192]);
    let mut buffer = Buffer([0; 8192]);
    unsafe {
        (*buffer.0.as_mut_ptr().cast::<WSAQUERYSETW>()).dwSize = size_of::<WSAQUERYSETW>() as u32;
    }
    let mut size = buffer.0.len() as u32;
    let rc = unsafe {
        WSALookupServiceNextW(
            lookup,
            LUP_RETURN_ADDR,
            &mut size,
            Some(buffer.0.as_mut_ptr().cast()),
        )
    };
    if rc != 0 {
        return probe::lookup_from_error(unsafe { WSAGetLastError() }.0);
    }
    let query = unsafe { &*buffer.0.as_ptr().cast::<WSAQUERYSETW>() };
    match channel_in(query) {
        Some(port) => ServiceLookup::Channel(port),
        None => ServiceLookup::NotOffered,
    }
}

/// First usable RFCOMM channel in a lookup result. The sockaddr is packed, so
/// it is copied out before its fields are read.
fn channel_in(query: &WSAQUERYSETW) -> Option<u32> {
    if query.lpcsaBuffer.is_null() || query.dwNumberOfCsAddrs == 0 {
        return None;
    }
    let addrs =
        unsafe { std::slice::from_raw_parts(query.lpcsaBuffer, query.dwNumberOfCsAddrs as usize) };
    addrs.iter().find_map(|addr| channel_of(addr))
}

fn channel_of(addr: &CSADDR_INFO) -> Option<u32> {
    let sockaddr = addr.RemoteAddr.lpSockaddr;
    let len = addr.RemoteAddr.iSockaddrLength as usize;
    if sockaddr.is_null() || len < size_of::<SOCKADDR_BTH>() {
        return None;
    }
    let bth = unsafe { sockaddr.cast::<SOCKADDR_BTH>().read_unaligned() };
    probe::is_rfcomm_channel(bth.port).then_some(bth.port)
}

/// Opens the channel SDP already resolved. The port is set and the service id
/// left empty: with a port, Windows does not look the service up again, which
/// is the call that was disconnecting the buds.
fn open_channel(address: u64, port: u32) -> Result<SOCKET, i32> {
    if !probe::is_rfcomm_channel(port) {
        return Err(probe::WSAEADDRNOTAVAIL);
    }
    let Ok(socket) = (unsafe { socket(i32::from(AF_BTH), SOCK_STREAM, BTHPROTO_RFCOMM as i32) })
    else {
        return Err(unsafe { WSAGetLastError() }.0);
    };
    let addr = SOCKADDR_BTH {
        addressFamily: AF_BTH,
        btAddr: address,
        serviceClassId: GUID::from_u128(0),
        port,
    };
    let result = unsafe {
        connect(
            socket,
            (&raw const addr).cast::<SOCKADDR>(),
            size_of::<SOCKADDR_BTH>() as i32,
        )
    };
    if result == 0 {
        Ok(socket)
    } else {
        let error = unsafe { WSAGetLastError() }.0;
        unsafe { closesocket(socket) };
        Err(error)
    }
}

/// Paired Bluetooth devices that are connected and are audio devices.
fn connected_audio_devices() -> Vec<Device> {
    let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
        dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
        fReturnAuthenticated: true.into(),
        fReturnRemembered: true.into(),
        fReturnUnknown: false.into(),
        fReturnConnected: true.into(),
        // Only what Windows already knows about: no radio scan.
        fIssueInquiry: false.into(),
        cTimeoutMultiplier: 0,
        hRadio: HANDLE::default(),
    };
    let blank = || BLUETOOTH_DEVICE_INFO {
        dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
        ..Default::default()
    };

    let mut devices = Vec::new();
    let mut info = blank();
    let Ok(search) = (unsafe { BluetoothFindFirstDevice(&params, &mut info) }) else {
        return devices;
    };
    loop {
        let major_class = (info.ulClassofDevice >> 8) & 0x1f;
        if info.fConnected.as_bool() && major_class == MAJOR_CLASS_AUDIO {
            let length = info.szName.iter().position(|&c| c == 0).unwrap_or(info.szName.len());
            devices.push(Device {
                address: unsafe { info.Address.Anonymous.ullLong },
                name: String::from_utf16_lossy(&info.szName[..length]),
            });
        }
        info = blank();
        if unsafe { BluetoothFindNextDevice(search, &mut info) }.is_err() {
            break;
        }
    }
    unsafe {
        let _ = BluetoothFindDeviceClose(search);
    }
    devices
}

/// 48-bit address as AA-BB-CC-DD-EE-FF.
fn format_address(address: u64) -> String {
    let bytes = address.to_be_bytes();
    bytes[2..].iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join("-")
}
