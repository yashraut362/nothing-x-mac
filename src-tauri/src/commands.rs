// Commands the web view calls (see web/platform/nx.js).

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

use crate::{app_name, bridge::Bridge, platform, popover, tray, AUTHOR_URL};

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
}

#[tauri::command]
pub fn init(app: AppHandle) -> InitInfo {
    InitInfo {
        app_name: app_name(&app),
        app_version: app.package_info().version.to_string(),
        platform: platform::NAME,
        accent: platform::accent_color(),
        symbols: platform::symbols(),
    }
}

/// Keeps the window as tall as the panel's content.
#[tauri::command]
pub fn set_height(app: AppHandle, window: WebviewWindow, height: f64, wide: bool) {
    popover::set_height(&app, &window, height, wide);
}

#[tauri::command]
pub fn set_tooltip(app: AppHandle, text: String) {
    tray::set_tooltip(&app, &text);
}

#[tauri::command]
pub fn open_author(app: AppHandle) {
    open_in_browser(&app, AUTHOR_URL);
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

/// Sends raw bytes (hex) to the earbuds.
#[tauri::command]
pub fn bridge_write(bridge: State<Bridge>, hex: String) {
    bridge.write(&hex);
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn import_eq_qr() -> Result<Option<String>, String> {
    Err("QR image import is available on macOS.".into())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn import_eq_qr(
    window: WebviewWindow,
    state: State<'_, popover::PopoverState>,
) -> Result<Option<String>, String> {
    use std::sync::atomic::Ordering;
    if state.popup_menu_open.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err("A panel is already open.".into());
    }
    let result = tauri::async_runtime::spawn_blocking(|| {
        std::process::Command::new(crate::bridge::helper_path()).arg("--import-eq-qr").output()
    }).await;
    let _ = window.set_focus();
    state.popup_menu_open.store(false, Ordering::SeqCst);
    let output = result.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        return Err(message.lines().last().unwrap_or("Could not read the QR image.").to_owned());
    }
    let result = String::from_utf8(output.stdout).map_err(|e| e.to_string())?;
    Ok((!result.trim().is_empty()).then(|| result.trim().to_owned()))
}
