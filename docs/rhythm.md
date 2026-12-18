# Rhythm: your day at the PC, next to your agents'

Spec for a Marumado plan. The answers it is built on (2026-12-08): Linux X11 only for now, backend on the same PC,
sensor in the desktop app, Teams in the browser, titles matched but never stored, kept forever (per minute for 30 days,
then per hour), owner only.

## What it is

A record of when you are at the PC and what you are doing, minute by minute: **active**, **idle**, **in a call**,
**locked/asleep**, with the app, a category and the project on top. Shown as today's timeline (a ribbon on the same time
axis as the agent ribbons on Home) and as a weekly heatmap. You can correct it: remove, add and relabel activities.

## 1. Sensor: the desktop app (`desktop/src-tauri/src/rhythm.rs`)

The backend container can't see the X session, so the Tauri app (already in the session, already started with it, and
already holding Marumado's address and token) samples it every 10 s and posts one sample per minute.

- **Idle**: MIT-SCREEN-SAVER `QueryInfo` → ms since last input (crate `x11rb`, features `screensaver`).
  Idle after **5 min** with no input, unless in a call, or the front app is playing audio (a PipeWire sink-input from
  its PID: watching a video).
- **Locked / asleep**: logind over D-Bus (`zbus`, already a dependency): the session's `LockedHint`,
  `PrepareForSleep`. Minutes asleep are not posted; the gap says it.
- **Front window**: `_NET_ACTIVE_WINDOW` → `WM_CLASS` (the app), `_NET_WM_NAME` (title), `_NET_WM_PID`.
  For a terminal, the cwd of the deepest child process under that PID (`/proc/<pid>/cwd`): the project being worked on.
- **Calls**: `pactl -f json list source-outputs`. An app holding the mic is in a call: Discord
  (`application.process.binary` Discord, or `WEBRTC VoiceEngine`), a browser, anything else by its binary. A browser
  holding the mic is named by the titles of all windows (`_NET_CLIENT_LIST`): "Microsoft Teams" → Teams,
  "Meet –" → Meet, else "browser call". Just "in a call": no mute or channel.
- **Posting**: `POST /api/rhythm/samples` with the minute (UTC), state, app class, terminal cwd, call app, and the
  titles needed to match rules. Up to a day buffered on disk if Marumado can't be reached, sent once it can.
  The titles are matched in memory by the backend (same PC) and **never stored or logged**.
- Written so another platform can add its own sampler later (a `Sampler` trait; X11 is the only one now). The sensor
  does nothing outside an X11 session, or while rhythm is off in Marumado, and says so in the app's log.
- Titles (the front window's, and every window's while a browser holds the mic) are sent only to a Marumado on the
  same machine or over HTTPS. Buffered samples are sent 60 at a time; a batch Marumado refuses as malformed is dropped.

- **Music** (only while *Record what you listen to* is on): MPRIS on the session bus (`org.mpris.MediaPlayer2.*`):
  the player that is `Playing` (Spotify first), its `xesam:title`, `xesam:artist` and `xesam:url`. The minute sends
  the track it heard most. A browser plays YouTube without saying so, so its windows' titles go with it to name the
  site.

## 2. Backend (`backend/core/rhythm.py`, models, migration 0020)

- `RhythmMinute`: minute (UTC), state, app, category, project (FK, nullable), call_app. One row per minute.
- `RhythmHour`: after 30 days, minutes become hours: seconds per state, per app, per category, per project, per
  call app (JSON). Compacted once a day, so the weekly view and day bounds still work forever.
- `RhythmDay`: a day's facts for the Stats tab (`core/rhythm_stats.py`), stored by the same compaction just before the
  minutes go, since hours lose their order: changes of app, focus blocks and what ended them, agent minutes, waits. No
  track or title; artists as in the hours, and forgotten with them. A day is the one of the time zone the browser last
  had (Setting `rhythm_tz`). If storing fails, no minute is dropped.
- **Rules** (Setting `rhythm_rules`, editable in the app): app class / title pattern → category (code, comms,
  meeting, browsing, games, other) and → project. Projects are also matched without rules: a terminal cwd or a title
  containing a project's folder path or name. Defaults ship for common apps (code, terminals, Discord, Firefox,
  Chrome, Steam…).
- **Edits** (`RhythmEdit`): your corrections, kept apart from what was sensed so they can be undone:
  - *remove* a span (it shows as not recorded, and counts nowhere),
  - *add* a span (an activity away from the PC or missed: "meeting in person", "gym", "call on the phone"), with a
    label, category, optional project,
  - *relabel* a span (another category, project or call app).
  Reading a day applies the edits over the minutes. Custom activity labels you add are offered again next time.
  Deleting an edit restores what was sensed. Only the last 30 days can be edited: when minutes are summed by hour,
  the edits over them are baked in.
- **Owner only**: Marumado has one login today (token or password), so everyone who can open it is the owner: anyone
  who can log in sees rhythm. It is off until turned on in the app (Setting `rhythm`); while off, samples are refused
  and nothing is recorded. Streaming mode hides app and project names on the page.
- **Limits**: a request body of 2 MB at most (with a Content-Length), 3000 samples, 40 titles of 300 characters,
  200 rules with patterns of 200 characters (plain substrings: no regular expressions, so no ReDoS), 5000 edits,
  an edit of a week at most; samples older than 2 days or in the future are dropped.
- Endpoints: `GET /api/rhythm/day?date=&tz=` (minutes with edits applied, plus the day's figures below),
  `GET /api/rhythm/today?tz=` (the top bar's dial: minutes at the PC today, per hour), `GET /api/rhythm/weeks?weeks=&tz=` (hour × day heatmap, day bounds), `GET/PUT /api/rhythm/rules`,
  `POST /api/rhythm/edits`, `DELETE /api/rhythm/edits/<id>`, `GET/PUT /api/rhythm/settings`, `GET /api/rhythm/music?days=&tz=` (what you listened to over a span: sources, artists,
  tracks, by day and hour, plays, what plays now), `DELETE /api/rhythm/music` (forget what you listened to).
  `GET /api/rhythm/stats?days=&tz=` (the Stats tab; 0 for all kept) and `GET /api/rhythm/stats/usage?days=&tz=` (tokens and cost over
  the same days, apart since it reads the usage ledgers).
- **A day**: in the browser's time zone; activity after midnight belongs to the day before until the first gap of
  3 h or more (so a late night stays one day).

## 3. Figures for a day / week

- **Day bounds**: first and last activity, and how they drift over the weeks.
- **Late night**: a day that ran past a set hour (setting, default 23:00).
- **Call totals**: time in calls per day and week, by app (Discord, Teams, Meet, other).
- **Focus blocks**: 25 min or more active on one project (or in code) with no call and under 2 min in comms apps.
- **Listening**: minutes by source (Spotify, YouTube, YouTube Music, another player), top artists and tracks; a lane
  on the timeline. Kept per minute (with tracks) for 30 days, then sources and artists per hour.
- **Agents vs you**: from the agent ribbons' minutes (core/pulse, transcripts) and yours: how long agents waited on
  you (needs you / turn done) while you were away and while you were there, and how long they worked while you
  were away.
- **Break nudge**: after 90 min active with no break (5 min idle or locked; calls count as active), the desktop app
  sends one gentle notification, then again 30 min later at most; never during a call. Setting to change or turn off.

## 4. Frontend

- **Home**: your ribbon above the agents' ribbons, on the same axis (last hour), coloured by state, then category.
- **Rhythm module** (`#/m/rhythm`): today's timeline per minute (state, app, category, project, call), the day's
  figures, a day picker; below it, the weeks' heatmap with day bounds and late nights. Follows DESIGN.md.
- **Listening tab** (`#/m/rhythm/listening`, `modules/rhythmListening.tsx`): what you listened to on a page of its own,
  over Today / 7 / 30 / 90 days / a year (remembered): what plays now and the plays before it, the span's figures, minutes by day
  and by hour of the day (side by side on a wide screen), where it played; then Artists, Tracks and History as tabs of their own (`…/listening/tracks`,
  `…/listening/history`), with a find box and 30 rows at a time. Picking an artist shows their tracks. History is the
  plays (a track heard with no pause over 2 min), newest first, under a heading per day. The Day tab keeps its top 5
  tracks with a link here.
- **Stats tab** (`#/m/rhythm/stats`, `modules/rhythmStats.tsx`), over 7 / 30 / 90 days, a year or all (remembered): agent hours
  for each of yours; focus by hour of the day, what ended it, days in a row; changes of app and project, where you go next,
  how soon you are back at work after a call or a chat; agents by day, what was spent while you were away, how long they
  waited on you; focus with and without music; habits and records.
  - Changes are seen by the minute (the app most in front), so short glances are missed. Counting them from the sensor's
    10 s looks was left for later.
  - Waits: tasks from their events, to the second. Every agent, from how many waited each minute, first come first served: an
    estimate. A wait still open isn't counted.
  - Tokens and cost go by the hour, split by how much of the hour you were there; only this Marumado's own sources.
- **Timeline**: lanes (you, calls, listening, agents, edits) on one time axis, ticks at round times for the zoom.
  Day / 4 h / 1 h keys, − and +, Ctrl + scroll (a pinch) to zoom at the pointer, Shift + scroll or a sideways swipe
  to move, dragging the hour axis or the overview strip (shown once zoomed), and on the focused timeline ← → + − 0.
  Hovering says what the minute was (the block's span, app, project, call, track, agents). Today ends half an hour
  past now, not at midnight.
- **Editing**: click a block (or a gap) to pick it, or drag over the timeline, or type the times. The picked span
  shows what it holds (time here, idle, locked, not recorded, agents; doing, apps, projects, calls, played), *Zoom to
  it*, then *Relabel*, *Add an activity* (the only choice over a gap) or *Remove*, each explained, with a sentence of
  what the edit will do by its key. Edits are marked on the ribbon, listed under the day, and undone from there (or with the page's Undo
  note, as archiving works). Rules editor: app/title pattern → category/project, with a preview of what it matches
  today.

## Status

Built on 2026-12-08: backend (`backend/core/rhythm.py`, tests in `test_rhythm.py`), desktop sensor
(`desktop/src-tauri/src/rhythm.rs`), frontend (`frontend/src/modules/rhythm.tsx`, Home's "You" lane).

Out of scope for now: Windows/macOS samplers, Microsoft Graph presence, Discord mute/channel, a Claude recap of your day,
a separate login for teammates.
