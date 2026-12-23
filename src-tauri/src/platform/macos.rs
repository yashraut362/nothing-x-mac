// macOS: SF Symbols, the system accent colour and the login item.

use std::{collections::BTreeMap, sync::OnceLock};

use base64::{engine::general_purpose::STANDARD, Engine};
use objc2::{define_class, msg_send, rc::Retained, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSBackingStoreType, NSBitmapImageFileType, NSBitmapImageRep, NSColor,
    NSColorSpace, NSEvent, NSFloatingWindowLevel, NSFontWeightRegular, NSImage,
    NSImageSymbolConfiguration, NSPanel, NSResponder, NSScreen, NSStatusWindowLevel,
    NSTrackingArea, NSTrackingAreaOptions, NSView, NSWindow, NSWindowCollectionBehavior,
    NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_foundation::{NSDictionary, NSObject, NSPoint, NSRect, NSSize, NSString};
use objc2_service_management::{SMAppService, SMAppServiceStatus};

pub const NAME: &str = "macos";
/// Label of the start-at-login item in the tray menu.
pub const LOGIN_ITEM_LABEL: &str = "Open at Login";

#[derive(Clone, Copy, PartialEq)]
pub struct Notch {
    center: f64,
    top: f64,
    pub width: f64,
    pub height: f64,
    pub screen_height: f64,
}

impl Notch {
    /// AppKit reports the two usable areas beside the camera housing in screen points.
    pub fn find() -> Option<Self> {
        let main = MainThreadMarker::new()?;
        NSScreen::screens(main).iter().find_map(|screen| {
            let inset = screen.safeAreaInsets().top;
            if inset <= 0.0 {
                return None;
            }
            let left = screen.auxiliaryTopLeftArea();
            let right = screen.auxiliaryTopRightArea();
            let left_edge = left.origin.x + left.size.width;
            let right_edge = right.origin.x;
            let width = right_edge - left_edge;
            if left.size.width <= 0.0 || right.size.width <= 0.0 || width <= 0.0 {
                return None;
            }
            let frame = screen.frame();
            Some(Self {
                center: left_edge + width / 2.0,
                top: frame.origin.y + frame.size.height,
                width,
                height: inset,
                screen_height: frame.size.height,
            })
        })
    }

    pub fn resize(&self, window: &tauri::WebviewWindow, width: f64, height: f64) {
        let Some(native) = native_window(window) else { return };
        let frame = self.frame(width, height);
        if native.frame() != frame {
            native.setFrame_display(frame, true);
        }
    }

    /// Whether a screen point lies within a top-anchored island of this size.
    pub fn contains(&self, point: NSPoint, width: f64, height: f64) -> bool {
        (point.x - self.center).abs() <= width / 2.0 && point.y <= self.top && point.y >= self.top - height
    }

    fn frame(&self, width: f64, height: f64) -> NSRect {
        NSRect::new(NSPoint::new(self.center - width / 2.0, self.top - height), NSSize::new(width, height))
    }
}

struct SensorIvars {
    on_change: Box<dyn Fn(bool)>,
    on_click: Box<dyn Fn()>,
}

define_class!(
    // A transparent view that only reports the pointer entering, leaving and
    // clicking it.
    #[unsafe(super(NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "NXMIslandSensorView"]
    #[ivars = SensorIvars]
    struct SensorView;

    impl SensorView {
        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, _event: &NSEvent) {
            (self.ivars().on_change)(true);
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            (self.ivars().on_change)(false);
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, _event: &NSEvent) {
            (self.ivars().on_click)();
        }

        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }
    }
);

/// An invisible window over the collapsed island. While the island is
/// collapsed it is the only thing watching the pointer, and the window server
/// tells it when the pointer arrives, so the app gets no events at all while
/// the mouse moves elsewhere.
pub struct HoverSensor {
    panel: Retained<NSPanel>,
}

impl HoverSensor {
    pub fn new(on_change: impl Fn(bool) + 'static, on_click: impl Fn() + 'static) -> Option<Self> {
        let main = MainThreadMarker::new()?;
        let rect = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1.0, 1.0));
        // A non-activating panel, so a click that lands on it never brings the
        // app forward.
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            main.alloc(),
            rect,
            NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        // The struct owns the panel, so AppKit must not release it on close.
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setOpaque(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setHasShadow(false);
        // Transparent windows let the mouse through unless told otherwise.
        panel.setIgnoresMouseEvents(false);
        panel.setLevel(NSStatusWindowLevel);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );

        let view = SensorView::alloc(main).set_ivars(SensorIvars {
            on_change: Box::new(on_change),
            on_click: Box::new(on_click),
        });
        let view: Retained<SensorView> = unsafe { msg_send![super(view), initWithFrame: rect] };
        let options = NSTrackingAreaOptions::MouseEnteredAndExited
            | NSTrackingAreaOptions::ActiveAlways
            | NSTrackingAreaOptions::InVisibleRect;
        // The view keeps the area; the area does not retain its owner.
        let area = unsafe {
            NSTrackingArea::initWithRect_options_owner_userInfo(
                main.alloc(),
                rect,
                options,
                Some(&view),
                None,
            )
        };
        view.addTrackingArea(&area);
        panel.setContentView(Some(&view));
        Some(Self { panel })
    }

    /// Covers a top-anchored island of this size, just beneath `island`.
    pub fn place(&self, notch: &Notch, width: f64, height: f64, island: &tauri::WebviewWindow) {
        let frame = notch.frame(width, height);
        if self.panel.frame() != frame {
            self.panel.setFrame_display(frame, false);
        }
        match native_window(island) {
            Some(island) => self.panel.orderWindow_relativeTo(NSWindowOrderingMode::Below, island.windowNumber()),
            None => self.panel.orderFrontRegardless(),
        }
    }

    pub fn hide(&self) {
        self.panel.orderOut(None);
    }
}

/// Whether the user has answered the system's Bluetooth prompt. Asking this
/// never raises the prompt.
pub fn bluetooth_decided() -> bool {
    #[link(name = "CoreBluetooth", kind = "framework")]
    extern "C" {}
    const NOT_DETERMINED: isize = 0;
    let status: isize = unsafe { msg_send![objc2::class!(CBManager), authorization] };
    status != NOT_DETERMINED
}

/// Passes clicks and hovers to whatever is beneath the window.
pub fn set_click_through(window: &tauri::WebviewWindow, through: bool) {
    if let Some(native) = native_window(window) {
        if native.ignoresMouseEvents() != through {
            native.setIgnoresMouseEvents(through);
        }
    }
}

pub fn prepare_island_window(window: &tauri::WebviewWindow) {
    if let Some(native) = native_window(window) {
        // This level lets the window meet the top edge behind the camera housing.
        // It is one above the hover sensor's: within a level macOS can reorder
        // the two, and a sensor on top would swallow every click.
        native.setLevel(NSStatusWindowLevel + 1);
        native.setHasShadow(false);
    }
}

pub fn order_island_front(window: &tauri::WebviewWindow) {
    if let Some(native) = native_window(window) {
        native.orderFrontRegardless();
    }
}

pub fn restore_floating_window(window: &tauri::WebviewWindow) {
    if let Some(native) = native_window(window) {
        native.setLevel(NSFloatingWindowLevel);
        native.setHasShadow(true);
    }
}

pub fn release_island_focus(window: &tauri::WebviewWindow) {
    if native_window(window).is_some_and(|native| native.isKeyWindow()) {
        if let Some(main) = MainThreadMarker::new() {
            NSApplication::sharedApplication(main).deactivate();
        }
    }
}

fn native_window(window: &tauri::WebviewWindow) -> Option<&NSWindow> {
    MainThreadMarker::new()?;
    // The Tauri webview owns the window for the duration of this borrow.
    unsafe { window.ns_window().ok()?.cast::<NSWindow>().as_ref() }
}

/// SF Symbols used by the panel, keyed by the names the UI uses (data-sym="…").
/// Loaded from macOS so they match the system exactly.
const SYMBOLS: &[(&str, &str)] = &[
    ("budLeft", "airpodpro.left"),
    ("headphones", "headphones"),
    ("eq_detail", "waveform"),
    ("budRight", "airpodpro.right"),
    ("case", "earbuds.case.fill"),
    ("anc", "person.wave.2.fill"),
    ("transparency", "ear.and.waveform"),
    ("off", "person.fill"),
    ("settings", "gearshape"),
    ("power", "power"),
    ("ancLow", "dial.low"),
    ("ancMid", "dial.medium"),
    ("ancHigh", "dial.high"),
    ("ancAdaptive", "sparkles"),
    ("bassToggle", "hifispeaker.fill"),
    ("bassWave", "waveform"),
    ("back", "chevron.left"),
    ("qsInEar", "ear"),
    ("qsLatency", "bolt.fill"),
    ("qsFind", "speaker.wave.2.fill"),
    ("qsSpatial", "person.spatialaudio.fill"),
    ("heart", "heart.fill"),
    ("gestures", "hand.tap"),
    ("devices", "earbuds"),
    ("qsPersonalSound", "waveform.and.person.filled"),
    ("qsDual", "macbook.and.iphone"),
    ("popUpChevrons", "chevron.up.chevron.down"),
    // Dual connection device rows (guessed from the device name)
    ("dev_laptop", "laptopcomputer"),
    ("dev_phone", "iphone"),
    ("dev_tablet", "ipad"),
    ("dev_desktop", "desktopcomputer"),
    ("dev_tv", "tv"),
    ("dev_watch", "applewatch"),
    ("dev_other", "antenna.radiowaves.left.and.right"),
    ("equalizer", "slider.vertical.3"),
    // Equalizer preset tiles (keys match web/core/eq-presets.js)
    ("eq_balanced", "equal.circle"),
    ("eq_moreBass", "speaker.wave.3.fill"),
    ("eq_moreTreble", "waveform.path.ecg"),
    ("eq_voice", "person.wave.2"),
    ("eq_dirac", "sparkles"),
    ("eq_pop", "music.note"),
    ("eq_rock", "guitars.fill"),
    ("eq_classical", "pianokeys"),
    ("eq_electronic", "waveform.path"),
    ("eq_vocals", "music.mic"),
    ("eq_custom", "slider.horizontal.3"),
];

/// Drawn large so the masks stay sharp on Retina displays; CSS scales them down.
const SYMBOL_POINT_SIZE: f64 = 48.0;

/// PNG data URLs the page uses as CSS masks, so glyphs pick up theme colours.
/// A symbol this macOS version doesn't have maps to null.
pub fn symbols() -> BTreeMap<&'static str, Option<String>> {
    static CACHE: OnceLock<BTreeMap<&'static str, Option<String>>> = OnceLock::new();
    CACHE
        .get_or_init(|| SYMBOLS.iter().map(|(key, name)| (*key, symbol_data_url(name))).collect())
        .clone()
}

#[allow(unused_unsafe)]
fn symbol_data_url(name: &str) -> Option<String> {
    let png = unsafe {
        let image = NSImage::imageWithSystemSymbolName_accessibilityDescription(
            &NSString::from_str(name),
            None,
        )?;
        let config = NSImageSymbolConfiguration::configurationWithPointSize_weight(
            SYMBOL_POINT_SIZE,
            NSFontWeightRegular,
        );
        let image = image.imageWithSymbolConfiguration(&config)?;
        let tiff = image.TIFFRepresentation()?;
        let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)?;
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())?
    };
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png.to_vec())))
}

/// The system accent colour as #rrggbb.
#[allow(unused_unsafe)]
pub fn accent_color() -> String {
    let rgb = unsafe {
        NSColor::controlAccentColor()
            .colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())
            .map(|c| (c.redComponent(), c.greenComponent(), c.blueComponent()))
    };
    let byte = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    match rgb {
        Some((r, g, b)) => format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b)),
        None => "#007aff".into(),
    }
}

/// The tray icon and whether it is a template image: the app logo, which
/// macOS tints for light and dark menu bars. Rebuilt by `npm run build:icon`.
pub fn tray_icon() -> (&'static [u8], bool) {
    (include_bytes!("../../icons/tray.png"), true)
}

/// Lets the window appear on every Space, including on top of another app's
/// full-screen Space (that needs its own flag, and an accessory app; see
/// main.rs). Call on the main thread.
#[allow(unused_unsafe)]
pub fn join_all_spaces(window: &tauri::WebviewWindow) {
    let Ok(ptr) = window.ns_window() else { return };
    if ptr.is_null() {
        return;
    }
    unsafe {
        let ns_window: &NSWindow = &*ptr.cast();
        ns_window.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
    }
}

/// On macOS any app bundle counts as installed.
pub fn is_installed_copy() -> bool {
    login_item_supported()
}

/// Login items need an app bundle (…/Nothing X Mac.app/Contents/MacOS/…).
pub fn login_item_supported() -> bool {
    std::env::current_exe().is_ok_and(|exe| exe.to_string_lossy().contains(".app/Contents/MacOS/"))
}

#[allow(unused_unsafe)]
pub fn login_item_enabled() -> bool {
    unsafe { SMAppService::mainAppService().status() == SMAppServiceStatus::Enabled }
}

#[allow(unused_unsafe)]
pub fn set_login_item_enabled(enabled: bool) -> Result<(), String> {
    let result = unsafe {
        let service = SMAppService::mainAppService();
        if enabled {
            service.registerAndReturnError()
        } else {
            service.unregisterAndReturnError()
        }
    };
    result.map_err(|err| err.localizedDescription().to_string())
}
