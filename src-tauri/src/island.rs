//! Persistent, top-anchored audio controls for displays with a physical notch.
//!
//! The window never moves or resizes while the island animates. It is sized
//! to fit the largest island, and the web view springs the black shape inside
//! it, the way the native notch apps animate a SwiftUI shape inside a fixed
//! panel. Resizing an NSWindow every frame makes WebKit relayout and repaint
//! the whole page, which is what made the old island stutter.
//!
//! The transparent part of that window must not block the menu bar or the
//! apps beneath it, so the window ignores the mouse except over the island's
//! current shape.
//!
//! A collapsed island costs nothing. The window server routes every mouse move
//! over a window's frame to its app, even where the window lets the mouse
//! through, so once a collapse has finished animating the window shrinks to
//! the collapsed island's strip. It keeps its top edge and width, so nothing on
//! screen moves, and grows back when the island opens, before it animates.
//!
//! The island opens on a click. A small invisible sensor window over the
//! collapsed island notices the pointer arriving, so the island can take that
//! click. From then until the pointer has left and the island is collapsed
//! again, two event monitors follow the mouse: a global one while it is over
//! other apps and a local one while it is over this window.

use std::cell::{Cell, OnceCell, RefCell};
use std::fs;
use std::path::PathBuf;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_app_kit::{
    NSApplicationDidChangeScreenParametersNotification, NSEvent, NSEventMask, NSEventType,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::{platform::{self, HoverSensor, Notch}, popover};

const EVENT: &str = "island:state";
const HOVER_EVENT: &str = "island:hover";
const WING_WIDTH: f64 = 52.0;
/// Room around the widest island for its spring overshoot and shadow.
const SIDE_PADDING: f64 = 36.0;
const BOTTOM_PADDING: f64 = 64.0;
const SCREEN_BOTTOM_MARGIN: f64 = 24.0;
const MAX_PANEL_HEIGHT: f64 = 640.0;
/// Holds where the user chose to keep the app; missing until they are asked.
const PLACEMENT_FILE: &str = "placement";
const IN_ISLAND: &str = "island";
const IN_MENU_BAR: &str = "menubar";
/// The first-launch question waits for the page, then for the Bluetooth prompt,
/// which the island would otherwise cover, but not forever.
const ASK_DELAY: Duration = Duration::from_millis(1000);
const ASK_POLL: Duration = Duration::from_millis(500);
const ASK_POLLS: u32 = 240;
/// Lets the pointer reach the compact island from just below the notch.
const HOVER_SLOP: f64 = 4.0;
/// Outlasts the collapse spring, so the window never shrinks under it.
const SETTLE_DELAY: Duration = Duration::from_millis(1500);

/// Invalidates a scheduled shrink when the island wakes again before it runs.
static REST_TICKET: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Compact,
    Preview,
    Expanded,
}

#[derive(Clone, Copy, Default)]
struct Layout {
    notch: Option<Notch>,
    mode: Mode,
}

/// The island's settled size, as the page reports it, and whether the
/// pointer is currently over it.
#[derive(Clone, Copy, Default)]
struct Hit {
    width: f64,
    height: f64,
    inside: bool,
}

thread_local! {
    // AppKit objects, so they live on the main thread with the code that uses them.
    static SENSOR: OnceCell<Option<HoverSensor>> = const { OnceCell::new() };
    static MONITORS: RefCell<Option<[Retained<AnyObject>; 2]>> = const { RefCell::new(None) };
    /// Whether the window is at its full size; `None` until it is sized.
    static AWAKE: Cell<Option<bool>> = const { Cell::new(None) };
    static REST_PENDING: Cell<bool> = const { Cell::new(false) };
}

#[derive(Default)]
pub struct State {
    layout: Mutex<Layout>,
    hit: Mutex<Hit>,
    in_menu_bar: AtomicBool,
    /// Whether the user has chosen where the app lives.
    asked: AtomicBool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Presentation {
    mode: Mode,
    header_height: f64,
    notch_width: f64,
    compact_width: f64,
    panel_width: f64,
    panel_max_height: f64,
}

impl Layout {
    fn presentation(self) -> Option<Presentation> {
        self.notch.map(|notch| Presentation {
            mode: self.mode,
            header_height: notch.height,
            notch_width: notch.width,
            compact_width: notch.width + 2.0 * WING_WIDTH,
            panel_width: popover::WIDTH,
            panel_max_height: (notch.screen_height - notch.height - BOTTOM_PADDING - SCREEN_BOTTOM_MARGIN)
                .min(MAX_PANEL_HEIGHT),
        })
    }
}

pub fn start(app: &AppHandle) {
    let saved = placement_file(app).and_then(|path| fs::read_to_string(path).ok());
    let state = app.state::<State>();
    state.asked.store(saved.is_some(), Ordering::Relaxed);
    state.in_menu_bar.store(saved.is_some_and(|value| value.trim() == IN_MENU_BAR), Ordering::Relaxed);
    let handle = app.clone();
    let clicked = app.clone();
    SENSOR.with(|sensor| {
        sensor.get_or_init(|| HoverSensor::new(move |entered| {
            if entered {
                // The pointer reached the collapsed island: follow it from here.
                set_monitors(&handle, true);
            }
            track_pointer(&handle);
        }, move || {
            // Clicked before the island above could take the mouse.
            if mode(&clicked) == Some(Mode::Compact) {
                set_mode(&clicked, Mode::Preview);
            }
        }));
    });
    refresh_displays(app);
    ask_on_first_launch(app);

    let handle = app.clone();
    let changed = RcBlock::new(move |_: NonNull<NSNotification>| refresh_displays(&handle));
    // The notification center retains this observer for the app's lifetime.
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidChangeScreenParametersNotification),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &changed,
        );
    }
}

fn placement_file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join(PLACEMENT_FILE))
}

/// Opens the island once so the page can ask where the app should live.
fn ask_on_first_launch(app: &AppHandle) {
    if app.state::<State>().asked.load(Ordering::Relaxed) || mode(app).is_none() { return; }
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(ASK_DELAY);
        for _ in 0..ASK_POLLS {
            if platform::bluetooth_decided() { break; }
            std::thread::sleep(ASK_POLL);
        }
        let app = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if !app.state::<State>().asked.load(Ordering::Relaxed) {
                set_mode(&app, Mode::Expanded);
            }
        });
    });
}

/// Where the app lives and whether the user chose it, or `None` when there is
/// no notch to choose.
pub fn placement(app: &AppHandle) -> Option<serde_json::Value> {
    Notch::find()?;
    let state = app.state::<State>();
    let value = if state.in_menu_bar.load(Ordering::Relaxed) { IN_MENU_BAR } else { IN_ISLAND };
    Some(serde_json::json!({ "value": value, "asked": state.asked.load(Ordering::Relaxed) }))
}

/// Remembers where the app lives. If that changed, moves it and opens it there
/// so the user sees where it went.
pub fn set_placement(app: &AppHandle, in_menu_bar: bool) {
    let state = app.state::<State>();
    state.asked.store(true, Ordering::Relaxed);
    let moved = state.in_menu_bar.swap(in_menu_bar, Ordering::Relaxed) != in_menu_bar;
    if let Some(file) = placement_file(app) {
        let value = if in_menu_bar { IN_MENU_BAR } else { IN_ISLAND };
        let saved = file.parent().map_or(Ok(()), fs::create_dir_all).and_then(|()| fs::write(&file, value));
        if let Err(err) = saved {
            eprintln!("[island] could not save where the app lives: {err}");
        }
    }
    if moved {
        refresh_displays(app);
        popover::show(app, None);
    }
}

/// Whether the island is open.
fn open(app: &AppHandle) -> bool {
    let layout = *app.state::<State>().layout.lock().unwrap();
    layout.notch.is_some() && layout.mode != Mode::Compact
}

/// Follows the mouse while the island is open or the pointer is on it, keeps
/// the window at full size while it is open, and lets it rest once it isn't.
/// (The sensor sits beneath the island window, so it can't be relied on to
/// see the pointer leave; the monitors do.)
fn sync_activity(app: &AppHandle) {
    let on = open(app);
    let inside = app.state::<State>().hit.lock().unwrap().inside;
    set_monitors(app, on || inside);
    if on {
        REST_TICKET.fetch_add(1, Ordering::Relaxed);
        REST_PENDING.set(false);
        if AWAKE.get() != Some(true) {
            size_window(app, true);
        }
    } else if AWAKE.get() == Some(true) && !REST_PENDING.get() {
        REST_PENDING.set(true);
        let ticket = REST_TICKET.fetch_add(1, Ordering::Relaxed) + 1;
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(SETTLE_DELAY);
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if REST_TICKET.load(Ordering::Relaxed) != ticket { return; }
                REST_PENDING.set(false);
                if !open(&app) {
                    size_window(&app, false);
                }
            });
        });
    }
}

/// Full size fits the open island; at rest only the collapsed island's strip.
fn size_window(app: &AppHandle, awake: bool) {
    let Some(window) = app.get_webview_window(popover::LABEL) else { return };
    let layout = *app.state::<State>().layout.lock().unwrap();
    let (Some(notch), Some(view)) = (layout.notch, layout.presentation()) else { return };
    let height = if awake {
        view.header_height + view.panel_max_height + BOTTOM_PADDING
    } else {
        view.header_height
    };
    notch.resize(&window, view.panel_width + 2.0 * SIDE_PADDING, height);
    AWAKE.set(Some(awake));
}

fn set_monitors(app: &AppHandle, on: bool) {
    MONITORS.with(|monitors| {
        let mut monitors = monitors.borrow_mut();
        match (on, monitors.is_some()) {
            (true, false) => {
                let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseDragged;
                let presses = NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown;
                let handle = app.clone();
                let elsewhere = RcBlock::new(move |event: NonNull<NSEvent>| {
                    // Tracking can remove this monitor, so keep our own handle.
                    let app = handle.clone();
                    // Valid for the duration of the callback.
                    let kind = unsafe { event.as_ref() }.r#type();
                    track_pointer(&app);
                    if matches!(kind, NSEventType::LeftMouseDown | NSEventType::RightMouseDown) {
                        clicked_elsewhere(&app);
                    }
                });
                let handle = app.clone();
                let here = RcBlock::new(move |event: NonNull<NSEvent>| {
                    track_pointer(&handle);
                    event.as_ptr()
                });
                let global = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask | presses, &elsewhere);
                let local = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &here) };
                if let (Some(global), Some(local)) = (global, local) {
                    *monitors = Some([global, local]);
                }
            }
            (false, true) => {
                for monitor in monitors.take().into_iter().flatten() {
                    // Each was returned by an add…Monitor call and is removed once.
                    unsafe { NSEvent::removeMonitor(&monitor) };
                }
            }
            _ => {}
        }
    });
}

fn place_sensor(window: &WebviewWindow, notch: Option<(Notch, f64, f64)>) {
    SENSOR.with(|sensor| {
        let Some(Some(sensor)) = sensor.get() else { return };
        match notch {
            Some((notch, width, height)) => sensor.place(&notch, width, height, window),
            None => sensor.hide(),
        }
    });
}

/// Lets the mouse through everywhere except over the island's shape, and tells
/// the page when the pointer arrives or leaves.
fn track_pointer(app: &AppHandle) {
    let state = app.state::<State>();
    let Some(notch) = state.layout.lock().unwrap().notch else { return };
    let mut hit = state.hit.lock().unwrap();
    let inside = notch.contains(NSEvent::mouseLocation(), hit.width, hit.height + HOVER_SLOP);
    if inside == hit.inside {
        drop(hit);
        sync_activity(app);
        return;
    }
    hit.inside = inside;
    drop(hit);
    if let Some(window) = app.get_webview_window(popover::LABEL) {
        platform::set_click_through(&window, !inside);
    }
    let _ = app.emit_to(popover::LABEL, HOVER_EVENT, inside);
    sync_activity(app);
}

/// Whether losing focus should leave the island as it is. A glance never holds
/// focus. The full view can lose it without a click: when the pointer nears the
/// top edge over a full-screen app, macOS brings that app forward to reveal its
/// menu bar, and the island's own toolbar sits on that edge. So focus lost with
/// the pointer on the island isn't the user leaving.
pub fn keeps_open_without_focus(app: &AppHandle) -> bool {
    let state = app.state::<State>();
    let layout = *state.layout.lock().unwrap();
    let Some(notch) = layout.notch else { return false };
    let hit = *state.hit.lock().unwrap();
    match layout.mode {
        Mode::Preview => true,
        // It opens by itself to ask where to live, so it waits for a click.
        Mode::Expanded if !state.asked.load(Ordering::Relaxed) => true,
        Mode::Expanded => notch.contains(NSEvent::mouseLocation(), hit.width, hit.height + HOVER_SLOP),
        Mode::Compact => false,
    }
}

/// Closes the full view on a click in another app, which focus alone can miss
/// once the island has stayed open without it.
fn clicked_elsewhere(app: &AppHandle) {
    let inside = app.state::<State>().hit.lock().unwrap().inside;
    let menu_open = app.state::<popover::PopoverState>().popup_menu_open.load(Ordering::SeqCst);
    if open(app) && !inside && !menu_open {
        popover::hide(app);
    }
}

fn refresh_displays(app: &AppHandle) {
    let Some(window) = app.get_webview_window(popover::LABEL) else { return };
    let state = app.state::<State>();
    let notch = if state.in_menu_bar.load(Ordering::Relaxed) { None } else { Notch::find() };
    let layout = {
        let mut layout = state.layout.lock().unwrap();
        if layout.notch == notch { return; }
        layout.notch = notch;
        layout.mode = Mode::Compact;
        *layout
    };
    let _ = app.emit_to(popover::LABEL, EVENT, layout.presentation());
    if let (Some(notch), Some(view)) = (notch, layout.presentation()) {
        *state.hit.lock().unwrap() = Hit { width: view.compact_width, height: view.header_height, inside: false };
        let _ = window.set_focusable(false);
        platform::join_all_spaces(&window);
        platform::prepare_island_window(&window);
        size_window(app, false);
        platform::set_click_through(&window, true);
        platform::order_island_front(&window);
        platform::release_island_focus(&window);
        place_sensor(&window, Some((notch, view.compact_width, view.header_height + HOVER_SLOP)));
    } else {
        state.hit.lock().unwrap().inside = false;
        place_sensor(&window, None);
        AWAKE.set(None);
        let _ = window.hide();
        let _ = window.set_focusable(true);
        platform::set_click_through(&window, false);
        platform::restore_floating_window(&window);
        let body = popover::body_height(app);
        popover::set_height(app, &window, body.full, Some(body.preview));
    }
    sync_activity(app);
}

pub fn presentation(app: &AppHandle) -> Option<Presentation> {
    app.state::<State>().layout.lock().unwrap().presentation()
}

pub fn mode(app: &AppHandle) -> Option<Mode> {
    let state = app.state::<State>();
    let layout = state.layout.lock().unwrap();
    layout.notch.map(|_| layout.mode)
}

pub fn set_mode(app: &AppHandle, next: Mode) -> bool {
    let Some(window) = app.get_webview_window(popover::LABEL) else { return false };
    let state = app.state::<State>();
    let (layout, previous) = {
        let mut layout = state.layout.lock().unwrap();
        if layout.notch.is_none() { return false; }
        let previous = layout.mode;
        if previous == next || (next == Mode::Preview && previous != Mode::Compact) { return true; }
        layout.mode = next;
        (*layout, previous)
    };
    // Grow the window before the page starts to animate.
    sync_activity(app);
    let _ = app.emit_to(popover::LABEL, EVENT, layout.presentation());
    let _ = window.set_focusable(next == Mode::Expanded);
    if next == Mode::Expanded {
        let _ = window.set_focus();
    } else if next == Mode::Compact {
        platform::release_island_focus(&window);
    }
    if previous == Mode::Compact {
        popover::emit_shown(app);
    }
    true
}

/// The page reports the size the island is springing toward.
pub fn set_hit_size(app: &AppHandle, width: f64, height: f64) {
    if !(width.is_finite() && height.is_finite()) { return; }
    {
        let state = app.state::<State>();
        let mut hit = state.hit.lock().unwrap();
        hit.width = width.max(0.0);
        hit.height = height.max(0.0);
    }
    track_pointer(app);
}

/// The island sizes itself in the page, so the window keeps its frame.
pub fn update_body_height(app: &AppHandle, _window: &WebviewWindow) -> bool {
    app.state::<State>().layout.lock().unwrap().notch.is_some()
}
