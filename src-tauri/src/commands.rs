// Commands the web view calls (see web/platform/nx.js).

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

use crate::{app_name, bridge::{Bridge, DeviceList}, platform, popover, tray, AUTHOR_URL};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InitInfo {
    app_name: String,
    /// This build's version, e.g. "0.2.0" (from package.json).
    app_version: String,
    /// "macos" or "windows"; the UI styles itself per platform.
    platform: &'static str,
    /// System accent colour as #rrggbb.
    accent: String,
    /// System symbols as image data URLs, used as CSS masks.
    symbols: BTreeMap<&'static str, Option<String>>,
    #[cfg(target_os = "macos")]
    island: Option<crate::island::Presentation>,
}

#[tauri::command]
pub fn init(app: AppHandle) -> InitInfo {
    InitInfo {
        app_name: app_name(&app),
        app_version: app.package_info().version.to_string(),
        platform: platform::NAME,
        accent: platform::accent_color(),
        symbols: platform::symbols(),
        #[cfg(target_os = "macos")]
        island: crate::island::presentation(&app),
    }
}

/// Keeps the window as tall as the panel's content.
#[tauri::command]
pub fn set_height(app: AppHandle, window: WebviewWindow, height: f64, preview: Option<f64>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || popover::set_height(&handle, &window, height, preview));
}

#[tauri::command]
pub fn set_island_mode(app: AppHandle, mode: String) {
    #[cfg(target_os = "macos")]
    {
        use crate::island::{self, Mode};
        let mode = match mode.as_str() {
            "compact" => Mode::Compact,
            "preview" => Mode::Preview,
            "expanded" => Mode::Expanded,
            _ => return,
        };
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || { island::set_mode(&handle, mode); });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, mode);
}

/// Where the app lives and whether the user has said so, or null without a notch.
#[tauri::command]
pub async fn placement(app: AppHandle) -> Option<Value> {
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = std::sync::mpsc::channel();
        let handle = app.clone();
        // AppKit only describes the screens on the main thread.
        app.run_on_main_thread(move || { let _ = send.send(crate::island::placement(&handle)); }).ok()?;
        receive.recv().ok()?
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = app; None }
}

#[tauri::command]
pub fn set_placement(app: AppHandle, placement: String) {
    #[cfg(target_os = "macos")]
    {
        let in_menu_bar = match placement.as_str() {
            "island" => false,
            "menubar" => true,
            _ => return,
        };
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || crate::island::set_placement(&handle, in_menu_bar));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, placement);
}

/// The size the island is settling to, so only that shape takes the mouse.
#[tauri::command]
pub fn set_island_hit(app: AppHandle, width: f64, height: f64) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || crate::island::set_hit_size(&handle, width, height));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, width, height);
}

#[tauri::command]
pub fn dismiss_panel(app: AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || popover::hide(&handle));
}

#[tauri::command]
pub fn set_tooltip(app: AppHandle, text: String) {
    tray::set_tooltip(&app, &text);
}

#[tauri::command]
pub fn open_author(app: AppHandle) {
    open_in_browser(&app, AUTHOR_URL);
}

#[tauri::command]
pub fn open_bluetooth_settings(app: AppHandle) {
    #[cfg(target_os = "macos")]
    if let Err(err) = app.opener().open_url("x-apple.systempreferences:com.apple.BluetoothSettings", None::<&str>) {
        eprintln!("[shell] could not open Bluetooth Settings: {err}");
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

fn open_in_browser(app: &AppHandle, url: &str) {
    if let Err(err) = app.opener().open_url(url, None::<&str>) {
        eprintln!("[shell] could not open {url}: {err}");
    }
}

#[tauri::command]
pub fn quit(app: AppHandle) {
    app.exit(0);
}

/// The connected earbuds ({ name, address }), or null.
#[tauri::command]
pub fn bridge_connection(bridge: State<Bridge>) -> Option<Value> {
    bridge.connection()
}

#[tauri::command]
pub fn bridge_devices(bridge: State<Bridge>) -> DeviceList {
    bridge.devices()
}

#[tauri::command]
pub fn bridge_select_device(bridge: State<Bridge>, address: String) -> bool {
    bridge.select_device(&address)
}

/// Sends raw bytes (hex) to the earbuds.
#[tauri::command]
pub fn bridge_write(bridge: State<Bridge>, hex: String, address: String) {
    bridge.write(&hex, &address);
}
