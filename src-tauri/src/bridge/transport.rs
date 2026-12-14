// The contract between the bridge and a platform's Bluetooth transport.
// Nothing here depends on the app shell, so a transport is plain OS code.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct DeviceList {
    pub devices: Vec<DeviceChoice>,
    pub selected: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct DeviceChoice {
    pub name: String,
    pub address: String,
}

/// What a transport reports back.
pub trait Events: Send + Sync {
    /// A channel to the earbuds is open. `name` is the device's Bluetooth name.
    /// `model_id` is set when the transport identified the exact model by
    /// something more reliable than the name (e.g. "B192", the Headphone (1) Pro).
    fn connected(&self, name: &str, address: &str, model_id: Option<&str>);
    /// Bytes received from the earbuds.
    fn data(&self, bytes: &[u8]);
    /// The channel closed.
    fn disconnected(&self);
    fn devices(&self, list: DeviceList);
    fn log(&self, message: &str);
}

/// A running transport. It finds the earbuds, keeps a channel open and
/// reconnects on its own.
pub trait Transport: Send + Sync {
    /// Sends bytes to the earbuds; ignored while not connected.
    fn write(&self, bytes: &[u8], address: &str);
    fn select_device(&self, _address: &str) -> bool { false }
    /// Closes the channel cleanly and stops reconnecting.
    fn stop(&self);
}
