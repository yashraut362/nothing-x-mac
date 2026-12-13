// Decides whether the Windows transport may open an RFCOMM channel.
//
// The Mac helper asks for the service record and opens only the channel id
// it finds. Windows has to do the same. `connect` with a service id and port
// 0 resolves the channel inside the call; when that fails, Winsock returns
// WSAEADDRNOTAVAIL and Intel adapters drop the audio link as part of the
// failed attempt. CMF Buds 2a hit that path (the name looks like earbuds, so
// the retry stayed at a few seconds) and disconnected for as long as the app
// was open. CMF Headphone Pro stayed connected because its channel opens and
// the socket is held, so nothing is retried.
//
// No Windows types here, so the policy is unit-tested on every platform.

use std::time::Duration;

/// How often the transport looks for a device that is due for another try.
pub(super) const SCAN_INTERVAL: Duration = Duration::from_secs(3);
/// A device that has the service but refused the channel (the phone app is
/// holding it). Earbuds are retried often; anything else is probably a
/// headset that will never answer.
const RETRY_CAP_EARBUDS: Duration = Duration::from_secs(15);
const RETRY_CAP_OTHER: Duration = Duration::from_secs(10 * 60);
/// No Nothing control record. SDP is cheap next to an RFCOMM connect, but
/// there is no reason to ask again every scan.
const ABSENT_WAIT_EARBUDS: Duration = Duration::from_secs(60);
/// `connect` failed this way: the service id did not resolve to a channel.
/// Retrying it is what knocks the buds off, so it waits like a missing record.
pub(super) const WSAEADDRNOTAVAIL: i32 = 10049;

/// What a service lookup on one device returned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ServiceLookup {
    /// RFCOMM channel for the Nothing control service.
    Channel(u32),
    /// The device has no record for that service.
    NotOffered,
    /// The lookup could not be completed (radio busy, and so on).
    Unavailable(i32),
}

/// What to do with that lookup.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Probe {
    /// Open this channel. The service id is not looked up again.
    Connect(u32),
    /// Do not open a socket. Ask again after this.
    BackOff(Duration),
}

/// Remote RFCOMM server channels are 1 through 30. Port 0 is "look it up in
/// connect()", which is the call that drops the link.
pub(super) fn is_rfcomm_channel(port: u32) -> bool {
    (1..=30).contains(&port)
}

pub(super) fn probe(name: &str, lookup: ServiceLookup, failures: u32) -> Probe {
    match lookup {
        ServiceLookup::Channel(port) if is_rfcomm_channel(port) => Probe::Connect(port),
        // A record with no usable channel is the same as no record: opening
        // anything would be a guess, and a guessed connect is the bug.
        ServiceLookup::Channel(_) | ServiceLookup::NotOffered => Probe::BackOff(absent_wait(name)),
        ServiceLookup::Unavailable(_) => Probe::BackOff(retry_delay(name, failures)),
    }
}

/// Turns a Winsock error from the service lookup into a lookup result.
/// Address-not-available means the service is not there, not that the link
/// is busy, so it must not be retried on the short interval.
pub(super) fn lookup_from_error(error: i32) -> ServiceLookup {
    const NOT_OFFERED: [i32; 6] = [
        WSAEADDRNOTAVAIL, // 10049 the address is not valid
        10108,            // WSASERVICE_NOT_FOUND
        10109,            // WSATYPE_NOT_FOUND
        10110,            // WSA_E_NO_MORE
        11001,            // WSAHOST_NOT_FOUND
        11004,            // WSANO_DATA
    ];
    if NOT_OFFERED.contains(&error) {
        ServiceLookup::NotOffered
    } else {
        ServiceLookup::Unavailable(error)
    }
}

/// How long to wait after `connect` itself failed. A resolved channel that
/// refuses (the phone app holds it) keeps the short retry. Address-not-
/// available did not reach a channel, so it waits out like a missing record.
pub(super) fn backoff_after_connect(name: &str, error: i32, failures: u32) -> Duration {
    if error == WSAEADDRNOTAVAIL {
        absent_wait(name)
    } else {
        retry_delay(name, failures)
    }
}

/// Doubles from the scan interval up to a cap that depends on the device.
pub(super) fn retry_delay(name: &str, failures: u32) -> Duration {
    let cap = if looks_like_earbuds(name) {
        RETRY_CAP_EARBUDS
    } else {
        RETRY_CAP_OTHER
    };
    let shift = failures.saturating_sub(1).min(16);
    SCAN_INTERVAL.saturating_mul(1u32 << shift).min(cap)
}

fn absent_wait(name: &str) -> Duration {
    if looks_like_earbuds(name) {
        ABSENT_WAIT_EARBUDS
    } else {
        RETRY_CAP_OTHER
    }
}

/// True for names Nothing and CMF products use ("CMF Buds 2 Plus", "Ear (a)",
/// "Nothing Headphone (1)"). Only a hint for how often to retry.
pub(super) fn looks_like_earbuds(name: &str) -> bool {
    let name = name.to_lowercase();
    name.contains("nothing")
        || name.contains("cmf")
        || name.starts_with("ear ")
        || name.starts_with("ear(")
        || name.starts_with("headphone")
}

/// A control session shorter than this counts as "dropped right after
/// opening". CMF Buds 2a lose their whole Bluetooth link about 10 seconds
/// after the channel opens (Windows' audio log shows the headset endpoints
/// going away each time), and the app reopening the channel 3 seconds later
/// knocked them off again, over and over.
pub(super) const SHORT_SESSION: Duration = Duration::from_secs(30);
/// After this many short sessions in a row the app stops opening the channel
/// on that device for a while, so the audio stays up even if the controls
/// are what upsets the buds.
pub(super) const SHORT_SESSIONS_BEFORE_PAUSE: u32 = 2;
pub(super) const UNSTABLE_PAUSE: Duration = Duration::from_secs(30 * 60);

/// How long to leave a device alone after its control channel closed.
/// short_in_a_row counts the session that just ended.
pub(super) fn pause_after_session(lasted: Duration, short_in_a_row: u32) -> Option<Duration> {
    if lasted < SHORT_SESSION && short_in_a_row >= SHORT_SESSIONS_BEFORE_PAUSE {
        Some(UNSTABLE_PAUSE)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_resolved_channel_is_opened_for_every_model() {
        // The Headphone Pro already stays connected; it must keep that path.
        assert_eq!(
            probe("CMF Headphone Pro", ServiceLookup::Channel(8), 1),
            Probe::Connect(8)
        );
        assert_eq!(
            probe("CMF Buds 2 Plus", ServiceLookup::Channel(15), 1),
            Probe::Connect(15)
        );
        assert_eq!(
            probe("CMF Buds 2a", ServiceLookup::Channel(15), 4),
            Probe::Connect(15)
        );
    }

    #[test]
    fn a_missing_or_unusable_channel_is_never_opened() {
        for lookup in [
            ServiceLookup::NotOffered,
            ServiceLookup::Channel(0),
            ServiceLookup::Channel(31),
            lookup_from_error(WSAEADDRNOTAVAIL),
        ] {
            let Probe::BackOff(wait) = probe("CMF Buds 2a", lookup, 1) else {
                panic!("opened a channel for {lookup:?}");
            };
            // Not the 3s scan, and not the 15s cap that was dropping the buds.
            assert!(wait >= ABSENT_WAIT_EARBUDS, "{lookup:?} waited {wait:?}");
        }
    }

    #[test]
    fn other_headsets_without_the_service_are_left_for_much_longer() {
        let Probe::BackOff(wait) = probe("WH-1000XM5", ServiceLookup::NotOffered, 1) else {
            panic!("opened a channel");
        };
        assert_eq!(wait, RETRY_CAP_OTHER);
    }

    #[test]
    fn a_busy_channel_still_retries_promptly() {
        // The phone app holds the one control channel. That refusal is a real
        // channel, so the short retry stays.
        assert_eq!(
            backoff_after_connect("CMF Buds 2 Plus", 10061, 1),
            SCAN_INTERVAL
        );
        assert_eq!(
            backoff_after_connect("CMF Buds 2 Plus", 10061, 2),
            Duration::from_secs(6)
        );
        assert_eq!(retry_delay("CMF Headphone Pro", 4), RETRY_CAP_EARBUDS);
        assert_eq!(retry_delay("Speakers", 20), RETRY_CAP_OTHER);
    }

    #[test]
    fn an_unresolved_connect_does_not_use_the_short_retry() {
        assert_eq!(
            backoff_after_connect("CMF Buds 2a", WSAEADDRNOTAVAIL, 1),
            ABSENT_WAIT_EARBUDS,
        );
    }

    #[test]
    fn earbud_names_match_the_products_the_app_knows() {
        assert!(looks_like_earbuds("CMF Buds 2a"));
        assert!(looks_like_earbuds("CMF Headphone Pro"));
        assert!(looks_like_earbuds("Nothing Ear (a)"));
        assert!(looks_like_earbuds("Ear (2)"));
        assert!(!looks_like_earbuds("AirPods Pro"));
        assert!(!looks_like_earbuds("WH-1000XM5"));
    }

    #[test]
    fn a_device_that_keeps_dropping_right_after_opening_is_left_alone() {
        let quick = Duration::from_secs(10);
        assert_eq!(pause_after_session(quick, 1), None);
        assert_eq!(pause_after_session(quick, 2), Some(UNSTABLE_PAUSE));
        assert_eq!(pause_after_session(quick, 5), Some(UNSTABLE_PAUSE));
    }

    #[test]
    fn a_long_session_never_pauses_the_device() {
        assert_eq!(pause_after_session(Duration::from_secs(600), 3), None);
    }
}
