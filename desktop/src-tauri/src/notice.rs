//! What reaches the desktop outside the app's windows: notifications, and the count on the app's icon in the taskbar
//! or dock (the agents waiting on you).
//!
//! Linux goes to D-Bus itself. The notification plugin there drops what the notification service answers, so a
//! notification it refused went unseen; and Tauri's badge only reaches Unity, where docks (KDE, Ubuntu's, Dash to Dock)
//! listen for the LauncherEntry signal.

use tauri::AppHandle;

/// The app's desktop entry, as the .deb and .rpm install it (usr/share/applications/Marumado.desktop).
#[cfg(target_os = "linux")]
const DESKTOP_ENTRY: &str = "Marumado";

/// The app's one connection to the session bus, kept open while it runs. GNOME takes an app's notifications down as
/// soon as the connection that sent them closes: one opened for each notification showed none.
#[cfg(target_os = "linux")]
static BUS: std::sync::Mutex<Option<zbus::blocking::Connection>> = std::sync::Mutex::new(None);

/// Runs `call` on the session bus, outside the lock: a notification service that doesn't answer holds up nothing else.
#[cfg(target_os = "linux")]
fn on_bus<T>(call: impl Fn(&zbus::blocking::Connection) -> zbus::Result<T>) -> Result<T, String> {
    let bus = {
        let mut kept = BUS.lock().unwrap();
        match &*kept {
            Some(bus) => bus.clone(),
            None => kept.insert(zbus::blocking::Connection::session().map_err(|e| e.to_string())?).clone(),
        }
    };
    call(&bus).map_err(|e| {
        // An error the service answered with says the connection works, and closing it would take down what it shows.
        // Any other: the session bus may have gone away, so connect again next time.
        if !matches!(e, zbus::Error::MethodError(..)) {
            *BUS.lock().unwrap() = None;
        }
        e.to_string()
    })
}

/// Notification bodies are markup: a command line with `<` or `&` in it must read as it is.
#[cfg(target_os = "linux")]
fn plain(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// `urgent`: it stays on the screen until you close it, and shows in Do Not Disturb too.
#[cfg(target_os = "linux")]
pub fn notify(_app: &AppHandle, title: &str, body: &str, urgent: bool) -> Result<(), String> {
    use std::collections::HashMap;
    use zbus::zvariant::Value;
    let body = plain(body);
    on_bus(|bus| {
        let hints: HashMap<&str, Value> = HashMap::from([
            ("desktop-entry", Value::from(DESKTOP_ENTRY)),
            ("urgency", Value::from(if urgent { 2u8 } else { 1u8 })),
        ]);
        let actions: &[&str] = &[];
        bus.call_method(
            Some("org.freedesktop.Notifications"),
            "/org/freedesktop/Notifications",
            Some("org.freedesktop.Notifications"),
            "Notify",
            // Replaces none (0), and leaves how long it shows to the desktop (-1).
            &("Marumado", 0u32, "marumado-desktop", title, body.as_str(), actions, hints, -1i32),
        )
        .map(|_| ())
    })
}

#[cfg(not(target_os = "linux"))]
pub fn notify(app: &AppHandle, title: &str, body: &str, _urgent: bool) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt as _;
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

/// Puts `count` on the app's icon in the taskbar or dock; 0 takes it off.
#[cfg(target_os = "linux")]
pub fn badge(_app: &AppHandle, count: usize) -> Result<(), String> {
    use std::collections::HashMap;
    use zbus::zvariant::Value;
    on_bus(|bus| {
        let props: HashMap<&str, Value> = HashMap::from([("count", Value::from(count as i64)), ("count-visible", Value::from(count > 0))]);
        bus.emit_signal(
            None::<&str>,
            "/dev/marumado/desktop",
            "com.canonical.Unity.LauncherEntry",
            "Update",
            &(format!("application://{DESKTOP_ENTRY}.desktop"), props),
        )
    })
}

#[cfg(target_os = "macos")]
pub fn badge(app: &AppHandle, count: usize) -> Result<(), String> {
    use tauri::Manager as _;
    let Some(w) = app.get_webview_window("main") else { return Ok(()) };
    w.set_badge_count((count > 0).then_some(count as i64)).map_err(|e| e.to_string())
}

/// Windows has no count on taskbar buttons: a small persimmon disc with the count is laid over the icon. The button
/// is there only while the window shows, so this is done again when it does.
#[cfg(windows)]
pub fn badge(app: &AppHandle, count: usize) -> Result<(), String> {
    use tauri::Manager as _;
    let Some(w) = app.get_webview_window("main") else { return Ok(()) };
    let overlay = (count > 0).then(|| tauri::image::Image::new_owned(crate::icon::badge(count), crate::icon::SIZE, crate::icon::SIZE));
    w.set_overlay_icon(overlay).map_err(|e| e.to_string())
}
