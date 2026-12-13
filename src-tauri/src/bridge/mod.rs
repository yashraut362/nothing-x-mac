// Bluetooth byte transport between the web view and the earbuds.
//
// The earbud protocol lives in the page (web/core); this only moves bytes.
// The page hears from it through "bridge:message" events:
//   { type: "connected", name, address, modelId } | { type: "data", hex } | { type: "disconnected" }
// and sends bytes with the `bridge_write` command.
//
// Each platform has its own transport behind the same interface:
//   macOS    helper.rs    runs the Swift helper (native/mac/NXBridge.swift)
//   Windows  winsock.rs   opens the RFCOMM channel itself
//
// Connection events and errors also go to a log file, because an installed
// Windows app has no terminal to print to:
//   Windows  %LOCALAPPDATA%\<app id>\logs\bluetooth.log
//   macOS    ~/Library/Logs/<app id>/bluetooth.log

#[cfg(target_os = "macos")]
mod helper;
mod probe;
mod transport;
#[cfg(windows)]
mod winsock;

use std::{
    fs::{self, File},
    io::Write,
    sync::{Arc, Mutex, OnceLock},
};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use transport::{Events, Transport};

const EVENT: &str = "bridge:message";
const LOG_FILE: &str = "bluetooth.log";
/// The log starts fresh on each launch and stops growing at this size, so an
/// app left running for weeks can't fill the disk with retry messages.
const LOG_LIMIT_BYTES: usize = 512 * 1024;
/// Set NXM_DEBUG=1 to log every message to and from the earbuds.
const DEBUG_ENV: &str = "NXM_DEBUG";

fn debug() -> bool {
    static DEBUG: OnceLock<bool> = OnceLock::new();
    *DEBUG.get_or_init(|| std::env::var_os(DEBUG_ENV).is_some())
}

pub struct Bridge {
    /// { name, address, modelId } while the earbuds are connected.
    connection: Arc<Mutex<Option<Value>>>,
    transport: Option<Box<dyn Transport>>,
    events: Arc<dyn Events>,
}

impl Bridge {
    pub fn start(app: &AppHandle) -> Self {
        let connection = Arc::new(Mutex::new(None));
        let events: Arc<dyn Events> = Arc::new(AppEvents {
            app: app.clone(),
            connection: connection.clone(),
            log_file: Mutex::new(open_log(app).map(|file| LogFile { file, written: 0 })),
        });
        events.log(&format!("Bluetooth transport starting ({})", std::env::consts::OS));
        Self { connection, transport: start_transport(events.clone()), events }
    }

    pub fn connection(&self) -> Option<Value> {
        self.connection.lock().unwrap().clone()
    }

    /// Sends raw bytes (as hex) to the earbuds.
    pub fn write(&self, hex: &str) {
        if debug() {
            eprintln!("[nx-bridge] -> {hex}");
        }
        // Every frame sent is in the log, so a drop can be matched to the
        // command just before it.
        if self.connection.lock().unwrap().is_some() {
            self.events.log(&format!("TX {}", describe_frame(hex)));
        }
        if let (Some(transport), Some(bytes)) = (&self.transport, from_hex(hex)) {
            transport.write(&bytes);
        }
    }

    /// Closes the Bluetooth channel cleanly. Dropping it without this leaves
    /// the channel open on the earbuds, which blocks the next connection.
    pub fn stop(&self) {
        if let Some(transport) = &self.transport {
            transport.stop();
        }
    }
}

#[cfg(target_os = "macos")]
fn start_transport(events: Arc<dyn Events>) -> Option<Box<dyn Transport>> {
    Some(Box::new(helper::start(events)))
}

#[cfg(windows)]
fn start_transport(events: Arc<dyn Events>) -> Option<Box<dyn Transport>> {
    Some(Box::new(winsock::start(events)))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn start_transport(events: Arc<dyn Events>) -> Option<Box<dyn Transport>> {
    events.log("Bluetooth is not supported on this platform yet");
    None
}

/// Forwards transport events to the web view and remembers the connection.
struct AppEvents {
    app: AppHandle,
    connection: Arc<Mutex<Option<Value>>>,
    log_file: Mutex<Option<LogFile>>,
}

struct LogFile {
    file: File,
    written: usize,
}

/// Starts a fresh log for this run; None if the folder can't be written.
fn open_log(app: &AppHandle) -> Option<File> {
    let dir = app.path().app_log_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    File::create(dir.join(LOG_FILE)).ok()
}

impl Events for AppEvents {
    fn connected(&self, name: &str, address: &str, model_id: Option<&str>) {
        let connection = json!({ "name": name, "address": address, "modelId": model_id });
        *self.connection.lock().unwrap() = Some(connection.clone());
        self.log(&format!("Connected to {name} ({address})"));
        let mut message = connection;
        message["type"] = json!("connected");
        let _ = self.app.emit(EVENT, message);
    }

    fn data(&self, bytes: &[u8]) {
        let hex = to_hex(bytes);
        if debug() {
            eprintln!("[nx-bridge] <- {hex}");
        }
        self.log(&format!("RX {}", describe_frame(&hex)));
        let _ = self.app.emit(EVENT, json!({ "type": "data", "hex": hex }));
    }

    fn disconnected(&self) {
        if self.connection.lock().unwrap().take().is_some() {
            self.log("Disconnected");
        }
        let _ = self.app.emit(EVENT, json!({ "type": "disconnected" }));
    }

    fn log(&self, message: &str) {
        let message = &format!("{} {message}", timestamp());
        eprintln!("[nx-bridge] {message}");
        let mut log_file = self.log_file.lock().unwrap();
        let Some(log) = log_file.as_mut() else { return };
        log.written += message.len() + 1;
        if log.written > LOG_LIMIT_BYTES {
            let _ = writeln!(log.file, "Log is full; later messages are not recorded");
            *log_file = None;
            return;
        }
        let _ = writeln!(log.file, "{message}").and_then(|()| log.file.flush());
    }
}

/// Seconds since the app started, plus UTC wall-clock time, e.g.
/// "[+12.345s 03:51:08.660Z]". No time zone crate: UTC is enough to line the
/// log up with Windows' event log.
fn timestamp() -> String {
    use std::time::{Instant, SystemTime, UNIX_EPOCH};
    static START: OnceLock<Instant> = OnceLock::new();
    let since_start = START.get_or_init(Instant::now).elapsed().as_secs_f64();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let day_ms = (now.as_millis() % 86_400_000) as u64;
    format!(
        "[+{since_start:.3}s {:02}:{:02}:{:02}.{:03}Z]",
        day_ms / 3_600_000,
        day_ms / 60_000 % 60,
        day_ms / 1_000 % 60,
        day_ms % 1_000
    )
}

/// One line per chunk: the command id of each frame in it, then the raw hex.
/// e.g. "c007 op=03 len=0 | 556001 07c0 ...". Bytes that don't parse as a
/// frame are still shown in full.
fn describe_frame(hex: &str) -> String {
    let Some(bytes) = from_hex(hex) else { return hex.to_string() };
    let mut parts = Vec::new();
    let mut at = 0;
    while at + 8 <= bytes.len() && bytes[at] == 0x55 {
        let command = u16::from(bytes[at + 3]) | (u16::from(bytes[at + 4]) << 8);
        let len = usize::from(bytes[at + 5]) | (usize::from(bytes[at + 6]) << 8);
        parts.push(format!("{command:04x} op={:02x} len={len}", bytes[at + 7]));
        let crc = if bytes[at + 1] & 0x20 != 0 { 2 } else { 0 };
        at += 8 + len + crc;
    }
    let summary = if parts.is_empty() { "?".to_string() } else { parts.join(", ") };
    let shown = if hex.len() > 400 { format!("{}...", &hex[..400]) } else { hex.to_string() };
    format!("{summary} | {shown}")
}

fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

fn from_hex(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 || !hex.is_ascii() {
        return None;
    }
    (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok()).collect()
}
