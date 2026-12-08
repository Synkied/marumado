//! Rhythm: the owner's day at the PC, sensed here (the app runs in their session; Marumado's container can't see
//! it) and posted to Marumado one minute at a time (POST /api/rhythm/samples, backend/core/rhythm.py).
//!
//! Every TICK the sampler reads how long since the last input, whether the session is locked, the window in front
//! (its app, title and process), and which programs hold the microphone (a call) or play sound. Each minute becomes one
//! sample: active, idle or locked, the app most in front, the folder a terminal in front is in, the microphone's
//! holders, and the titles needed to name a call. Titles go only to a Marumado on this machine or over HTTPS, and
//! Marumado matches them against its rules without keeping them.
//!
//! While "what you listen to" is on in Marumado, it also reads what plays: from MPRIS, where Spotify, browsers (YouTube
//! included) and most players say their track, artist and state on the session bus. Only a player that is playing
//! counts; its track goes with the sample under the same rule as the titles.
//!
//! Nothing is sensed while rhythm is off in Marumado, outside an X11 session (Wayland hides the window in front), or
//! on other systems for now: a `Sampler` for them can be added beside the X11 one.
//!
//! Samples Marumado couldn't take wait in rhythm-pending.json (readable by the owner only), a day at most.
//! The break nudge: after `break_minutes` present with no break of BREAK_MINUTES, one notification, and one more
//! NUDGE_AGAIN minutes later at most; never during a call.

use crate::config::Config;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const TICK: Duration = Duration::from_secs(10);
const SETTINGS_EVERY: u64 = 300; // seconds between readings of Marumado's rhythm settings
const OFF_WAIT: Duration = Duration::from_secs(60);
const KEEP: usize = 1440; // samples waiting for Marumado, at most (a day)
const BATCH: usize = 60; // samples sent at a time: well under what Marumado takes in one request (2 MB)
const BREAK_MINUTES: u32 = 5;
const NUDGE_AGAIN: u32 = 30;
const MAX_TITLES: usize = 40;
const MAX_TEXT: usize = 300;
const TERMINALS: &[&str] = &[
    "kitty",
    "alacritty",
    "terminal",
    "konsole",
    "xterm",
    "urxvt",
    "wezterm",
    "terminator",
    "tilix",
    "foot",
    "ghostty",
    "st-256color",
];
const BROWSERS: &[&str] = &["firefox", "chrome", "chromium", "brave", "vivaldi", "opera", "edge", "librewolf", "zen"];

/// One look at the session.
#[derive(Default, Clone)]
pub struct Look {
    pub idle_ms: u64,
    pub locked: bool,
    /// The front window's app (its WM_CLASS class), lowercase; its title; its process.
    pub app: String,
    pub title: String,
    pub pid: Option<u32>,
    /// Every open window's title, read only when a browser holds the microphone (to name the call).
    pub titles: Vec<String>,
}

/// What reads the session. X11 is the only one for now.
pub trait Sampler {
    fn look(&mut self, want_titles: bool) -> Option<Look>;
}

/// What plays: the MPRIS player (its bus name after org.mpris.MediaPlayer2., lowercase), the track or video, its
/// artist or channel, and its URL when the player gives one (to tell YouTube from another site in a browser).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash, Default)]
pub struct Track {
    pub player: String,
    pub title: String,
    pub artist: String,
    pub url: String,
}

impl Track {
    fn in_browser(&self) -> bool {
        BROWSERS.iter().any(|b| self.player.contains(b))
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Sample {
    pub t: u64,
    pub state: String,
    pub app: String,
    pub title: String,
    pub cwd: String,
    pub mic: Vec<String>,
    pub titles: Vec<String>,
    /// What played most of the minute; None when nothing did, or while music is off in Marumado.
    #[serde(default)]
    pub music: Option<Track>,
}

#[derive(Deserialize, Clone)]
struct Settings {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    music: bool,
    #[serde(default = "five")]
    idle_minutes: u32,
    #[serde(default)]
    break_minutes: u32,
}

fn five() -> u32 {
    5
}

fn now_s() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn clip(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

// ---------- the minute ----------

/// The looks of one minute, as they come.
#[derive(Default)]
struct Minute {
    start: u64,
    looks: u32,
    locked: u32,
    min_idle: u64,
    /// app → (looks in front, its last title, its last process)
    apps: HashMap<String, (u32, String, Option<u32>)>,
    mic: Vec<String>,
    playing: bool,
    titles: Vec<String>,
    /// track → looks it was playing
    tracks: HashMap<Track, u32>,
}

impl Minute {
    fn new(start: u64) -> Self {
        Minute {
            start,
            min_idle: u64::MAX,
            ..Default::default()
        }
    }

    fn add(&mut self, look: &Look, mic: &[String], playing_front: bool, track: Option<&Track>) {
        self.looks += 1;
        if let Some(t) = track {
            *self.tracks.entry(t.clone()).or_default() += 1;
        }
        if look.locked {
            self.locked += 1;
        }
        self.min_idle = self.min_idle.min(look.idle_ms);
        if !look.app.is_empty() {
            let e = self.apps.entry(look.app.clone()).or_default();
            e.0 += 1;
            e.1 = look.title.clone();
            e.2 = look.pid;
        }
        for m in mic {
            if !self.mic.contains(m) {
                self.mic.push(m.clone());
            }
        }
        self.playing |= playing_front;
        if !look.titles.is_empty() {
            self.titles = look.titles.clone();
        }
    }

    /// The minute as one sample; `with_titles` false leaves titles out (a Marumado reached over plain HTTP elsewhere).
    fn sample(&self, idle_minutes: u32, with_titles: bool) -> Option<Sample> {
        if self.looks == 0 {
            return None;
        }
        let state = if self.locked * 2 > self.looks {
            "locked"
        } else if self.min_idle < u64::from(idle_minutes) * 60_000 || !self.mic.is_empty() || self.playing {
            "active"
        } else {
            "idle"
        };
        let front = self.apps.iter().max_by_key(|(name, (n, _, _))| (*n, std::cmp::Reverse((*name).clone())));
        let (app, title, pid) = front.map_or((String::new(), String::new(), None), |(a, (_, t, p))| (a.clone(), t.clone(), *p));
        // The track most played this minute; past a plain-HTTP Marumado elsewhere, only which player.
        let music = self
            .tracks
            .iter()
            .max_by_key(|(t, n)| (**n, std::cmp::Reverse(t.title.clone())))
            .map(|(t, _)| Track {
                player: clip(&t.player),
                title: if with_titles { clip(&t.title) } else { String::new() },
                artist: if with_titles { clip(&t.artist) } else { String::new() },
                url: if with_titles { clip(&t.url) } else { String::new() },
            });
        let cwd = match pid {
            Some(pid) if TERMINALS.iter().any(|t| app.contains(t)) => terminal_cwd(pid).unwrap_or_default(),
            _ => String::new(),
        };
        Some(Sample {
            t: self.start,
            state: state.into(),
            app: clip(&app),
            title: if with_titles { clip(&title) } else { String::new() },
            cwd: clip(&cwd),
            mic: self.mic.clone(),
            titles: if with_titles {
                self.titles.iter().take(MAX_TITLES).map(|t| clip(t)).collect()
            } else {
                vec![]
            },
            music,
        })
    }
}

// ---------- breaks ----------

/// Minutes present since the last break, and the nudges sent for them.
#[derive(Default)]
pub struct Breaks {
    present: u32,
    away: u32,
    nudged_at: Option<u32>,
    nudges: u32,
}

impl Breaks {
    /// After each minute: whether to nudge now.
    pub fn minute(&mut self, here: bool, in_call: bool, break_minutes: u32) -> bool {
        if here {
            self.present += 1;
            self.away = 0;
        } else {
            self.away += 1;
            if self.away >= BREAK_MINUTES {
                *self = Breaks {
                    away: self.away,
                    ..Default::default()
                };
            }
            return false;
        }
        if break_minutes == 0 || in_call || self.present < break_minutes || self.nudges >= 2 {
            return false;
        }
        if self.nudged_at.is_some_and(|at| self.present < at + NUDGE_AGAIN) {
            return false;
        }
        self.nudged_at = Some(self.present);
        self.nudges += 1;
        true
    }

    pub fn present(&self) -> u32 {
        self.present
    }
}

// ---------- sound ----------

/// What `pactl -f json list <what>` lists: each stream's properties (and whether it is paused).
fn pactl(what: &str) -> Vec<serde_json::Value> {
    let out = std::process::Command::new("pactl")
        .args(["-f", "json", "list", what])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output();
    match out {
        Ok(o) if o.status.success() => serde_json::from_slice(&o.stdout).unwrap_or_default(),
        _ => vec![],
    }
}

fn prop<'a>(v: &'a serde_json::Value, key: &str) -> &'a str {
    v.get("properties").and_then(|p| p.get(key)).and_then(|s| s.as_str()).unwrap_or("")
}

/// Who records from a microphone: each program's binary (or name), lowercase. Level meters don't count.
fn mic_holders() -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for s in pactl("source-outputs") {
        if s.get("corked").and_then(|c| c.as_bool()) == Some(true) {
            continue;
        }
        let media = prop(&s, "media.name").to_lowercase();
        let name = prop(&s, "application.name").to_lowercase();
        if media.contains("peak detect") || name.contains("volume control") || name.contains("pavucontrol") {
            continue;
        }
        let binary = prop(&s, "application.process.binary").to_lowercase();
        let who = if binary.is_empty() { name } else { binary };
        if !who.is_empty() && !out.contains(&who) {
            out.push(clip(&who));
        }
    }
    out
}

/// Whether the process `pid` (or one of its children: browsers play from a child) plays sound now.
fn plays(pid: Option<u32>, parents: &HashMap<u32, (u32, u64)>) -> bool {
    let Some(front) = pid else { return false };
    pactl("sink-inputs").iter().any(|s| {
        s.get("corked").and_then(|c| c.as_bool()) != Some(true)
            && prop(s, "application.process.id")
                .parse::<u32>()
                .is_ok_and(|p| descends(p, front, parents))
    })
}

// ---------- processes ----------

/// Every process's parent and start time, from /proc.
fn processes() -> HashMap<u32, (u32, u64)> {
    let mut out = HashMap::new();
    let Ok(dir) = std::fs::read_dir("/proc") else { return out };
    for e in dir.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else {
            continue;
        };
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
            continue;
        };
        // After the name in parentheses (which may hold spaces and parentheses): state, ppid, … starttime (22nd).
        let Some(rest) = stat.rfind(')').map(|i| &stat[i + 1..]) else { continue };
        let fields: Vec<&str> = rest.split_whitespace().collect();
        if let (Some(ppid), Some(start)) = (fields.get(1).and_then(|f| f.parse().ok()), fields.get(19).and_then(|f| f.parse().ok())) {
            out.insert(pid, (ppid, start));
        }
    }
    out
}

fn descends(mut pid: u32, from: u32, parents: &HashMap<u32, (u32, u64)>) -> bool {
    for _ in 0..64 {
        if pid == from {
            return true;
        }
        match parents.get(&pid) {
            Some((ppid, _)) if *ppid != 0 && *ppid != pid => pid = *ppid,
            _ => return false,
        }
    }
    false
}

/// The folder a terminal is in: its youngest process with no children (the shell, or what runs in it).
fn terminal_cwd(pid: u32) -> Option<String> {
    let all = processes();
    let has_children: std::collections::HashSet<u32> = all.values().map(|(p, _)| *p).collect();
    let leaf = all
        .iter()
        .filter(|(p, _)| **p != pid && !has_children.contains(p) && descends(**p, pid, &all))
        .max_by_key(|(_, (_, start))| *start)
        .map(|(p, _)| *p)?;
    std::fs::read_link(format!("/proc/{leaf}/cwd"))
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

// ---------- music ----------

#[cfg(target_os = "linux")]
mod mpris {
    use super::Track;
    use std::collections::HashMap;
    use zbus::blocking::Connection;
    use zbus::zvariant::{OwnedValue, Value};

    const PREFIX: &str = "org.mpris.MediaPlayer2.";
    const PATH: &str = "/org/mpris/MediaPlayer2";
    const PLAYER: &str = "org.mpris.MediaPlayer2.Player";

    fn get(bus: &Connection, name: &str, prop: &str) -> Option<OwnedValue> {
        bus.call_method(Some(name), PATH, Some("org.freedesktop.DBus.Properties"), "Get", &(PLAYER, prop))
            .ok()?
            .body()
            .deserialize::<OwnedValue>()
            .ok()
    }

    /// A metadata value as text: a string, or a list of them (artists) joined.
    fn text(v: &Value) -> String {
        match v {
            Value::Value(inner) => text(inner),
            Value::Str(s) => s.to_string(),
            Value::Array(a) => a.iter().map(text).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(", "),
            _ => String::new(),
        }
    }

    /// What plays now, if a player says it is playing. Spotify first, then any other player.
    pub fn playing(bus: &Connection) -> Option<Track> {
        let names: Vec<String> = bus
            .call_method(
                Some("org.freedesktop.DBus"),
                "/org/freedesktop/DBus",
                Some("org.freedesktop.DBus"),
                "ListNames",
                &(),
            )
            .ok()?
            .body()
            .deserialize()
            .ok()?;
        let mut players: Vec<&String> = names.iter().filter(|n| n.starts_with(PREFIX)).collect();
        players.sort_by_key(|n| !n.contains("spotify"));
        for name in players {
            let status = get(bus, name, "PlaybackStatus").and_then(|v| String::try_from(v).ok());
            if status.as_deref() != Some("Playing") {
                continue;
            }
            let meta: HashMap<String, Value> = get(bus, name, "Metadata").and_then(|v| HashMap::try_from(v).ok()).unwrap_or_default();
            let field = |k: &str| meta.get(k).map(text).unwrap_or_default();
            let track = Track {
                player: name[PREFIX.len()..].to_lowercase(),
                title: field("xesam:title"),
                artist: field("xesam:artist"),
                url: field("xesam:url"),
            };
            // A page that plays a sound without saying what it is (a notification, an ad) isn't music.
            if !track.title.is_empty() {
                return Some(track);
            }
        }
        None
    }
}

#[cfg(target_os = "linux")]
struct Music(Option<zbus::blocking::Connection>);

#[cfg(target_os = "linux")]
impl Music {
    fn new() -> Self {
        Music(None)
    }
    fn playing(&mut self) -> Option<Track> {
        if self.0.is_none() {
            self.0 = zbus::blocking::Connection::session().ok();
        }
        mpris::playing(self.0.as_ref()?)
    }
}

#[cfg(not(target_os = "linux"))]
struct Music;

#[cfg(not(target_os = "linux"))]
impl Music {
    fn new() -> Self {
        Music
    }
    fn playing(&mut self) -> Option<Track> {
        None
    }
}

// ---------- X11 ----------

#[cfg(target_os = "linux")]
mod x11 {
    use super::{Look, Sampler};
    use x11rb::connection::Connection;
    use x11rb::protocol::screensaver::ConnectionExt as _;
    use x11rb::protocol::xproto::{Atom, AtomEnum, ConnectionExt as _, Window};
    use x11rb::rust_connection::RustConnection;

    pub struct X11 {
        conn: RustConnection,
        root: Window,
        active: Atom,
        name: Atom,
        utf8: Atom,
        pid: Atom,
        clients: Atom,
        bus: Option<zbus::blocking::Connection>,
    }

    impl X11 {
        /// None outside an X11 session (Wayland, no display) or without the screensaver extension.
        pub fn connect() -> Option<Self> {
            if std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "wayland") || std::env::var_os("DISPLAY").is_none() {
                return None;
            }
            let (conn, screen) = x11rb::connect(None).ok()?;
            let root = conn.setup().roots.get(screen)?.root;
            conn.screensaver_query_version(1, 1).ok()?.reply().ok()?;
            let atom = |name: &[u8]| conn.intern_atom(false, name).ok()?.reply().ok().map(|r| r.atom);
            let (active, name, utf8, pid, clients) = (
                atom(b"_NET_ACTIVE_WINDOW")?,
                atom(b"_NET_WM_NAME")?,
                atom(b"UTF8_STRING")?,
                atom(b"_NET_WM_PID")?,
                atom(b"_NET_CLIENT_LIST")?,
            );
            Some(X11 {
                conn,
                root,
                active,
                name,
                utf8,
                pid,
                clients,
                bus: zbus::blocking::Connection::system().ok(),
            })
        }

        fn prop(&self, win: Window, prop: Atom, kind: Atom, len: u32) -> Option<x11rb::protocol::xproto::GetPropertyReply> {
            self.conn.get_property(false, win, prop, kind, 0, len).ok()?.reply().ok()
        }

        fn title(&self, win: Window) -> String {
            let utf8 = self.prop(win, self.name, self.utf8, 256).map(|r| r.value).filter(|v| !v.is_empty());
            let value = utf8.or_else(|| self.prop(win, AtomEnum::WM_NAME.into(), AtomEnum::STRING.into(), 256).map(|r| r.value));
            String::from_utf8_lossy(&value.unwrap_or_default()).into_owned()
        }

        /// The session's lock, as logind knows it (screen lockers tell it).
        fn locked(&self) -> bool {
            let Some(bus) = &self.bus else { return false };
            let reply = bus.call_method(
                Some("org.freedesktop.login1"),
                "/org/freedesktop/login1/session/auto",
                Some("org.freedesktop.DBus.Properties"),
                "Get",
                &("org.freedesktop.login1.Session", "LockedHint"),
            );
            match reply {
                Ok(msg) => msg
                    .body()
                    .deserialize::<zbus::zvariant::OwnedValue>()
                    .ok()
                    .and_then(|v| bool::try_from(v).ok())
                    .unwrap_or(false),
                Err(_) => false,
            }
        }
    }

    impl Sampler for X11 {
        fn look(&mut self, want_titles: bool) -> Option<Look> {
            let idle_ms = u64::from(self.conn.screensaver_query_info(self.root).ok()?.reply().ok()?.ms_since_user_input);
            let mut look = Look {
                idle_ms,
                locked: self.locked(),
                ..Default::default()
            };
            let front = self
                .prop(self.root, self.active, AtomEnum::WINDOW.into(), 1)
                .and_then(|r| r.value32().and_then(|mut v| v.next()))
                .filter(|w| *w != 0);
            if let Some(win) = front {
                // WM_CLASS is "instance\0Class\0": the class names the app.
                if let Some(r) = self.prop(win, AtomEnum::WM_CLASS.into(), AtomEnum::STRING.into(), 64) {
                    let mut parts = r.value.split(|b| *b == 0).filter(|p| !p.is_empty());
                    let instance = parts.next().unwrap_or_default();
                    let class = parts.next().unwrap_or(instance);
                    look.app = String::from_utf8_lossy(class).to_lowercase();
                }
                look.title = self.title(win);
                look.pid = self
                    .prop(win, self.pid, AtomEnum::CARDINAL.into(), 1)
                    .and_then(|r| r.value32().and_then(|mut v| v.next()));
            }
            if want_titles {
                let windows: Vec<u32> = self
                    .prop(self.root, self.clients, AtomEnum::WINDOW.into(), 1024)
                    .and_then(|r| r.value32().map(|v| v.collect()))
                    .unwrap_or_default();
                look.titles = windows
                    .into_iter()
                    .take(super::MAX_TITLES)
                    .map(|w| self.title(w))
                    .filter(|t| !t.is_empty())
                    .collect();
            }
            Some(look)
        }
    }
}

// ---------- Marumado ----------

/// Titles may go to Marumado only on this machine, or over HTTPS.
fn titles_allowed(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(u) => u.scheme() == "https" || matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]" | "::1")),
        Err(_) => false,
    }
}

fn read_settings(http: &ureq::Agent, c: &Config) -> Option<Settings> {
    let mut res = http
        .get(format!("{}/api/rhythm/settings", c.url))
        .header("Authorization", format!("Bearer {}", c.token))
        .header("Accept", "application/json")
        .call()
        .ok()?;
    if res.status().as_u16() != 200 {
        return None; // refused, or a Marumado too old to have rhythm
    }
    res.body_mut().read_json::<Settings>().ok()
}

enum Sent {
    Taken,
    /// Rhythm was turned off: what waits is dropped, as nothing should be recorded.
    Off,
    /// Marumado can't use them (malformed, too large): dropped, or they would block the rest for good.
    Refused,
    /// Not reached, or the token refused: kept for later.
    Failed,
}

fn send(http: &ureq::Agent, c: &Config, samples: &[Sample]) -> Sent {
    let res = http
        .post(format!("{}/api/rhythm/samples", c.url))
        .header("Authorization", format!("Bearer {}", c.token))
        .send_json(serde_json::json!({ "samples": samples }));
    match res.map(|r| r.status().as_u16()) {
        Ok(200) => Sent::Taken,
        Ok(409) => Sent::Off,
        Ok(400 | 413) => Sent::Refused,
        _ => Sent::Failed,
    }
}

/// Sends what waits, oldest first, a batch at a time, until done or Marumado can't be reached.
fn flush(http: &ureq::Agent, c: &Config, pending: &mut Vec<Sample>) {
    while !pending.is_empty() {
        let n = pending.len().min(BATCH);
        match send(http, c, &pending[..n]) {
            Sent::Taken | Sent::Refused => {
                pending.drain(..n);
            }
            Sent::Off => return pending.clear(),
            Sent::Failed => return,
        }
    }
}

fn pending_path(dir: &Path) -> PathBuf {
    dir.join("rhythm-pending.json")
}

fn load_pending(dir: &Path) -> Vec<Sample> {
    std::fs::read_to_string(pending_path(dir))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_pending(dir: &Path, pending: &[Sample]) {
    let path = pending_path(dir);
    if pending.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    let Ok(text) = serde_json::to_string(pending) else { return };
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    if let Ok(mut f) = options.open(path) {
        let _ = f.write_all(text.as_bytes());
    }
}

#[cfg(target_os = "linux")]
fn sampler() -> Option<Box<dyn Sampler>> {
    x11::X11::connect().map(|x| Box::new(x) as Box<dyn Sampler>)
}

#[cfg(not(target_os = "linux"))]
fn sampler() -> Option<Box<dyn Sampler>> {
    None
}

/// Senses the session for as long as the app runs. `config` gives Marumado's address and token (None: not connected
/// yet); `nudge` shows a notification; `log` writes to the app's log.
pub fn run(dir: PathBuf, config: impl Fn() -> Option<Config>, nudge: impl Fn(&str, &str), log: impl Fn(&str)) {
    let Some(mut sampler) = sampler() else {
        log("rhythm: not an X11 session, so nothing is sensed (Wayland hides the window in front)");
        return;
    };
    let http = crate::marumado::http();
    let mut pending = load_pending(&dir);
    let mut settings: Option<Settings> = None;
    let mut read_at = 0u64;
    let mut minute: Option<Minute> = None;
    let mut breaks = Breaks::default();
    let mut music = Music::new();
    let mut last_tick = now_s();
    loop {
        let now = now_s();
        let Some(c) = config() else {
            std::thread::sleep(OFF_WAIT);
            continue;
        };
        if settings.is_none() || now.saturating_sub(read_at) >= SETTINGS_EVERY {
            settings = read_settings(&http, &c);
            read_at = now;
        }
        let Some(s) = settings.clone().filter(|s| s.enabled) else {
            // Off (or Marumado can't say): sense nothing, keep nothing new.
            minute = None;
            std::thread::sleep(OFF_WAIT);
            last_tick = now_s();
            read_at = 0;
            continue;
        };
        // Back from sleep (or a long stall): the minute under way isn't the owner's.
        if now.saturating_sub(last_tick) > 120 {
            minute = None;
            breaks = Breaks::default();
        }
        last_tick = now;
        let start = now - now % 60;
        if minute.as_ref().is_some_and(|m| m.start != start) {
            let done = minute.take().unwrap();
            if let Some(sample) = done.sample(s.idle_minutes, titles_allowed(&c.url)) {
                let here = sample.state == "active";
                if breaks.minute(here, !sample.mic.is_empty(), s.break_minutes) {
                    nudge("Time for a break", &format!("{} minutes at the PC without a break.", breaks.present()));
                }
                pending.push(sample);
                if pending.len() > KEEP {
                    pending.drain(..pending.len() - KEEP);
                }
                flush(&http, &c, &mut pending);
                save_pending(&dir, &pending);
            }
        }
        let mic = mic_holders();
        let browser_call = mic.iter().any(|m| BROWSERS.iter().any(|b| m.contains(b)));
        let track = if s.music { music.playing() } else { None };
        // A browser names its call, or the site it plays from, by its windows' titles.
        let want_titles = browser_call || track.as_ref().is_some_and(Track::in_browser);
        if let Some(look) = sampler.look(want_titles) {
            // Watching something counts as being there: checked only once input stops counting.
            let playing = look.idle_ms >= u64::from(s.idle_minutes) * 60_000 && plays(look.pid, &processes());
            minute.get_or_insert_with(|| Minute::new(start)).add(&look, &mic, playing, track.as_ref());
        }
        std::thread::sleep(TICK);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn look(app: &str, idle_ms: u64) -> Look {
        Look {
            idle_ms,
            app: app.into(),
            title: format!("{app} window"),
            ..Default::default()
        }
    }

    #[test]
    fn a_minute_is_active_idle_or_locked() {
        let mut m = Minute::new(60);
        m.add(&look("code", 400_000), &[], false, None);
        assert_eq!(m.sample(5, true).unwrap().state, "idle");
        m.add(&look("code", 1_000), &[], false, None);
        assert_eq!(m.sample(5, true).unwrap().state, "active");
        let mut call = Minute::new(60);
        call.add(&look("firefox", 900_000), &["discord".into()], false, None);
        assert_eq!(call.sample(5, true).unwrap().state, "active");
        let mut locked = Minute::new(60);
        locked.add(
            &Look {
                locked: true,
                ..look("code", 0)
            },
            &[],
            false,
            None,
        );
        assert_eq!(locked.sample(5, true).unwrap().state, "locked");
        assert!(Minute::new(60).sample(5, true).is_none());
    }

    #[test]
    fn the_app_most_in_front_wins_and_titles_stay_home() {
        let mut m = Minute::new(120);
        m.add(&look("firefox", 0), &[], false, None);
        m.add(&look("code", 0), &[], false, None);
        m.add(&look("code", 0), &[], false, None);
        let s = m.sample(5, false).unwrap();
        assert_eq!((s.app.as_str(), s.title.as_str(), s.t), ("code", "", 120));
        assert_eq!(m.sample(5, true).unwrap().title, "code window");
    }

    #[test]
    fn the_track_most_played_goes_and_stays_home_past_plain_http() {
        let song = |title: &str| Track {
            player: "spotify".into(),
            title: title.into(),
            artist: "Massive Attack".into(),
            url: String::new(),
        };
        let mut m = Minute::new(60);
        m.add(&look("code", 0), &[], false, Some(&song("Angel")));
        m.add(&look("code", 0), &[], false, Some(&song("Teardrop")));
        m.add(&look("code", 0), &[], false, Some(&song("Teardrop")));
        m.add(&look("code", 0), &[], false, None);
        assert_eq!(m.sample(5, true).unwrap().music, Some(song("Teardrop")));
        let hidden = m.sample(5, false).unwrap().music.unwrap();
        assert_eq!(
            (hidden.player.as_str(), hidden.title.as_str(), hidden.artist.as_str()),
            ("spotify", "", "")
        );
        let mut quiet = Minute::new(60);
        quiet.add(&look("code", 0), &[], false, None);
        assert_eq!(quiet.sample(5, true).unwrap().music, None);
        // Samples buffered by an older app still load.
        let old: Sample = serde_json::from_str(r#"{"t":60,"state":"active","app":"code","title":"","cwd":"","mic":[],"titles":[]}"#).unwrap();
        assert_eq!(old.music, None);
    }

    #[test]
    fn titles_only_go_to_a_local_or_https_marumado() {
        assert!(titles_allowed("http://127.0.0.1:7878"));
        assert!(titles_allowed("http://localhost:7878"));
        assert!(titles_allowed("https://maru.example.com"));
        assert!(!titles_allowed("http://192.168.1.20:7878"));
        assert!(!titles_allowed("not a url"));
    }

    #[test]
    fn breaks_nudge_twice_then_wait_for_a_break() {
        let mut b = Breaks::default();
        let nudges: Vec<u32> = (1..=200).filter(|_| b.minute(true, false, 90)).collect();
        assert_eq!(nudges.len(), 2);
        for _ in 0..BREAK_MINUTES {
            assert!(!b.minute(false, false, 90));
        }
        assert_eq!(b.present(), 0);
        let mut call = Breaks::default();
        assert!(!(1..=120).any(|_| call.minute(true, true, 90)));
        let mut off = Breaks::default();
        assert!(!(1..=300).any(|_| off.minute(true, false, 0)));
    }
}
