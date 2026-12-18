"""Rhythm: the owner's day at the PC, minute by minute, next to their agents'.

The desktop app senses the PC (it runs in the owner's session; this container can't see it) and posts one sample a
minute: whether they were there (active, idle, locked), the app in front, the folder a terminal in front is in, which
programs hold the microphone (a call), and window titles only as needed to name a call or a project. Titles are
matched here against the rules, in memory, and never kept or logged: a minute keeps only its state, app, category,
project and call (models.RhythmMinute).

The owner corrects the record with edits (models.RhythmEdit: remove a span, add an activity, relabel a span), kept
apart from what was sensed and applied whenever it is read, so deleting an edit brings back what was there.
Minutes are kept for MINUTE_DAYS, then summed by hour (models.RhythmHour) with the edits over them applied: edits are
only possible over the minutes still kept. What their order said is stored first, by day (core/rhythm_stats.py).

While rhythm is on, the agents' states are recorded every minute too (models.RhythmAgents), for "agents vs you".

A day runs in the browser's time zone, but activity after midnight belongs to the day before until the first gap of
GAP or more: a late night stays one day.

Off until the owner turns it on (Setting `rhythm`); while off, samples are refused and nothing is recorded.
Patterns in rules are plain case-insensitive substrings ("|" between alternatives), never regular expressions.
"""
import logging
import threading
import time
from collections import Counter
from datetime import date, datetime, timedelta, timezone

from django.db import transaction

from . import daily
from .models import Project, RhythmAgents, RhythmDay, RhythmEdit, RhythmHour, RhythmMinute, Setting

log = logging.getLogger(__name__)

KEY = 'rhythm'
RULES_KEY = 'rhythm_rules'
ZONE_KEY = 'rhythm_tz'
MINUTE = timedelta(minutes=1)
HOUR = timedelta(hours=1)
GAP = timedelta(hours=3)  # a gap this long after midnight ends the day before
LOOKAHEAD = timedelta(hours=12)  # how far past midnight the day before can run
MINUTE_DAYS = 30  # minutes kept this long, then summed by hour
EARLIEST = timedelta(days=2)  # samples older than this are refused (the app buffers a day)
FOCUS_MINUTES = 25
FOCUS_CHAT = 2  # minutes in chat a focus block lets by
COMPACT_SECONDS = 6 * 3600

# Limits on what is posted and kept, so a bad client can't fill the database or the memory.
MAX_SAMPLES = 3000
MAX_TITLES = 60
MAX_TEXT = 300  # characters of a title, an app, a folder
MAX_RULES = 200
MAX_PATTERN = 200
MAX_EDITS = 5000
MAX_EDIT_SPAN = timedelta(days=7)
MAX_WEEKS = 52
TOP_MUSIC = 20  # artists and tracks listed for a day, and artists kept for an hour
CATEGORIES = ['code', 'chat', 'meeting', 'browsing', 'games', 'media', 'other']
STATES = {RhythmMinute.ACTIVE, RhythmMinute.IDLE, RhythmMinute.LOCKED}

DEFAULTS = {'enabled': False, 'music': False, 'late_hour': 23, 'break_minutes': 90, 'idle_minutes': 5}
SWITCHES = ('enabled', 'music')  # music: keep what you listen to (track, artist, source)
LIMITS = {'late_hour': (0, 23), 'break_minutes': (0, 600), 'idle_minutes': (1, 60)}  # break 0: no nudge

BROWSERS = 'firefox|chrome|chromium|brave|vivaldi|opera|edge|librewolf|zen'
DEFAULT_RULES = [
    {'when': 'app', 'pattern': 'code|codium|cursor|zed|jetbrains|idea|pycharm|webstorm|goland|rustrover|android-studio|godot|sublime|emacs|gvim|neovide', 'category': 'code'},
    {'when': 'app', 'pattern': 'kitty|alacritty|terminal|konsole|xterm|urxvt|wezterm|terminator|tilix|foot|ghostty|st-256color', 'category': 'code'},
    {'when': 'app', 'pattern': 'discord|vesktop|slack|telegram|signal|element|whatsapp|teams|thunderbird|evolution|mattermost', 'category': 'chat'},
    {'when': 'app', 'pattern': 'zoom|skype|jitsi', 'category': 'meeting'},
    {'when': 'app', 'pattern': 'steam|lutris|heroic|minecraft|retroarch|bottles', 'category': 'games'},
    {'when': 'app', 'pattern': 'mpv|vlc|spotify|totem|celluloid', 'category': 'media'},
    {'when': 'title', 'pattern': 'microsoft teams|google meet|meet -', 'category': 'meeting'},
    {'when': 'title', 'pattern': 'youtube|twitch|netflix', 'category': 'media'},
    {'when': 'app', 'pattern': BROWSERS, 'category': 'browsing'},
    # Calls: a browser holding the microphone is named by the titles of the open windows.
    {'when': 'call title', 'pattern': 'microsoft teams', 'call': 'Teams'},
    {'when': 'call title', 'pattern': 'google meet|meet -', 'call': 'Meet'},
    {'when': 'mic', 'pattern': 'discord|vesktop|webrtc voiceengine', 'call': 'Discord'},
    {'when': 'mic', 'pattern': 'zoom', 'call': 'Zoom'},
    {'when': 'mic', 'pattern': 'teams', 'call': 'Teams'},
    {'when': 'mic', 'pattern': 'slack', 'call': 'Slack'},
]
WHENS = ('app', 'title', 'mic', 'call title')

_lock = threading.Lock()
_compacted_at = 0.0


# ---------------------------------------------------------------- settings and rules

def settings() -> dict:
    row = Setting.objects.filter(key=KEY).first()
    value = row.value if row and isinstance(row.value, dict) else {}
    return {**DEFAULTS, **{k: value[k] for k in DEFAULTS if k in value}}


def enabled() -> bool:
    return bool(settings()['enabled'])


def save_settings(data: dict) -> dict:
    """{enabled?, music?, late_hour?, break_minutes?, idle_minutes?}: keep those given."""
    if not isinstance(data, dict):
        raise ValueError('Expected an object.')
    out = settings()
    for k in SWITCHES:
        if k in data:
            if not isinstance(data[k], bool):
                raise ValueError(f'{k} is true or false.')
            out[k] = data[k]
    for k, (lo, hi) in LIMITS.items():
        if k in data:
            v = data[k]
            if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
                raise ValueError(f'{k} is a whole number from {lo} to {hi}.')
            out[k] = v
    Setting.objects.update_or_create(key=KEY, defaults={'value': out})
    return out


def time_zone() -> str:
    """The time zone the owner's browser last had: what a day is when no browser asks."""
    row = Setting.objects.filter(key=ZONE_KEY).first()
    return row.value if row and isinstance(row.value, str) else ''


def remember_zone(tz: str) -> None:
    if tz and tz != time_zone() and str(daily._zone(tz)) == tz:
        Setting.objects.update_or_create(key=ZONE_KEY, defaults={'value': tz})


def rules() -> list[dict]:
    row = Setting.objects.filter(key=RULES_KEY).first()
    return row.value if row and isinstance(row.value, list) else [dict(r) for r in DEFAULT_RULES]


def save_rules(data) -> list[dict]:
    """A list of {when: app|title|mic|call title, pattern, category?, project?, call?}; null puts the defaults back."""
    if data is None:
        Setting.objects.filter(key=RULES_KEY).delete()
        return rules()
    if not isinstance(data, list) or len(data) > MAX_RULES:
        raise ValueError(f'Rules are a list of at most {MAX_RULES}.')
    projects = set(Project.objects.values_list('id', flat=True))
    out = []
    for r in data:
        if not isinstance(r, dict):
            raise ValueError('Each rule is an object.')
        when, pattern = r.get('when'), r.get('pattern')
        if when not in WHENS:
            raise ValueError(f'A rule applies to one of: {", ".join(WHENS)}.')
        if not isinstance(pattern, str) or not pattern.strip() or len(pattern) > MAX_PATTERN:
            raise ValueError(f'A rule needs a pattern of at most {MAX_PATTERN} characters.')
        rule = {'when': when, 'pattern': pattern.strip()}
        category, project, call = r.get('category') or '', r.get('project'), r.get('call') or ''
        if category:
            if category not in CATEGORIES:
                raise ValueError(f'Categories are: {", ".join(CATEGORIES)}.')
            rule['category'] = category
        if project is not None:
            if isinstance(project, bool) or not isinstance(project, int) or project not in projects:
                raise ValueError('That project doesn\'t exist.')
            rule['project'] = project
        if call:
            if not isinstance(call, str) or len(call) > 40:
                raise ValueError('A call\'s name is at most 40 characters.')
            rule['call'] = call.strip()
        if not ({'category', 'project', 'call'} & rule.keys()):
            raise ValueError('A rule sets a category, a project or a call.')
        out.append(rule)
    Setting.objects.update_or_create(key=RULES_KEY, defaults={'value': out})
    return out


def _hits(pattern: str, text: str) -> bool:
    text = text.lower()
    return any(p and p in text for p in (s.strip().lower() for s in pattern.split('|')))


def _text(value, limit: int = MAX_TEXT) -> str:
    return value[:limit] if isinstance(value, str) else ''


# ---------------------------------------------------------------- matching a sample

def _projects() -> list[tuple[str, str, int]]:
    """(folder, name, id) of every project with a folder, longest folder first."""
    rows = Project.objects.filter(kind=Project.KIND_PROJECT).exclude(path='').values_list('path', 'name', 'id')
    # A folder of "/" (or nothing) would match every terminal and every title: left out.
    return sorted(((p.rstrip('/'), n, i) for p, n, i in rows if p.rstrip('/')), key=lambda r: -len(r[0]))


def _word(name: str, text: str) -> bool:
    """`name` in `text` as a whole word (letters, digits, - and _ around it don't count)."""
    name, text = name.lower(), text.lower()
    at = text.find(name)
    while at >= 0:
        before = text[at - 1] if at else ' '
        after = text[at + len(name)] if at + len(name) < len(text) else ' '
        if not (before.isalnum() or before in '-_') and not (after.isalnum() or after in '-_'):
            return True
        at = text.find(name, at + 1)
    return False


def _project_of(cwd: str, title: str, projects) -> int | None:
    """A terminal's folder inside a project's, else its folder or its name (4+ letters) in the window title."""
    if cwd:
        for folder, _, pid in projects:
            if cwd == folder or cwd.startswith(folder + '/'):
                return pid
    if title:
        for folder, _, pid in projects:
            if folder in title:
                return pid
        for _, name, pid in sorted(projects, key=lambda r: -len(r[1])):
            if len(name) >= 4 and _word(name, title):
                return pid
    return None


def match(sample: dict, rule_list: list[dict], projects) -> dict:
    """What a sample is, by the rules: {app, category, project, call}. The titles go no further than this."""
    app, title, cwd = sample['app'], sample['title'], sample['cwd']
    category = project = None
    for r in rule_list:
        hit = (r['when'] == 'app' and _hits(r['pattern'], app)) or (r['when'] == 'title' and _hits(r['pattern'], title))
        if not hit:
            continue
        if category is None and r.get('category'):
            category = r['category']
        if project is None and r.get('project'):
            project = r['project']
    if project is None:
        project = _project_of(cwd, title, projects)
    call = ''
    mic = sample['mic']
    if mic:
        browser_call = any(_hits(BROWSERS, m) for m in mic)
        for r in rule_list:
            if not r.get('call'):
                continue
            if r['when'] == 'call title' and browser_call and any(_hits(r['pattern'], t) for t in sample['titles']):
                call = r['call']
                break
            if r['when'] == 'mic' and any(_hits(r['pattern'], m) for m in mic):
                call = r['call']
                break
        if not call:
            call = 'Browser call' if browser_call else mic[0][:40]
    return {'app': app[:80], 'category': category or ('other' if app else ''), 'project': project, 'call': call}


def music_source(player: str, url: str, titles: list[str]) -> str:
    """Where a track plays from: Spotify, YouTube Music, YouTube, else the player's name (a browser on another site,
    VLC…). A browser doesn't say which site plays, so its URL is used when it gives one, else the windows' titles."""
    player = player.lower()
    if 'spotify' in player:
        return 'Spotify'
    if _hits(BROWSERS, player):
        for text in [url, *titles]:
            low = text.lower()
            if 'music.youtube' in low or 'youtube music' in low:
                return 'YouTube Music'
            if 'youtube' in low or 'youtu.be' in low:
                return 'YouTube'
            if 'soundcloud' in low:
                return 'SoundCloud'
            if 'deezer' in low:
                return 'Deezer'
    name = player.split('.')[0]
    return name[:1].upper() + name[1:40] if name else 'Music'


# ---------------------------------------------------------------- samples in

def _minute(dt: datetime) -> datetime:
    return dt.replace(second=0, microsecond=0)


def _cutoff(now: datetime) -> datetime:
    """Before this, minutes are summed by hour: no samples or edits there."""
    return (now - timedelta(days=MINUTE_DAYS)).replace(minute=0, second=0, microsecond=0)


def _clean(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    t, state = raw.get('t'), raw.get('state')
    if isinstance(t, bool) or not isinstance(t, (int, float)) or state not in STATES:
        return None
    mic = raw.get('mic') if isinstance(raw.get('mic'), list) else []
    titles = raw.get('titles') if isinstance(raw.get('titles'), list) else []
    try:
        at = _minute(datetime.fromtimestamp(t, timezone.utc))
    except (OverflowError, OSError, ValueError):
        return None
    music = raw.get('music') if isinstance(raw.get('music'), dict) else None
    if music is not None:
        music = {'player': _text(music.get('player'), 80), 'title': _text(music.get('title')),
                 'artist': _text(music.get('artist')), 'url': _text(music.get('url'), 1000)}
        music = music if music['player'] else None
    return {
        'music': music,
        't': at, 'state': state, 'app': _text(raw.get('app')), 'title': _text(raw.get('title')),
        'cwd': _text(raw.get('cwd'), 1000), 'mic': [m[:80] for m in mic[:10] if isinstance(m, str) and m],
        'titles': [_text(x) for x in titles[:MAX_TITLES] if isinstance(x, str)],
    }


def ingest(samples, now: datetime | None = None) -> int:
    """Keep what the desktop app sensed: a list of {t (epoch seconds), state, app, title, cwd, mic [...], titles [...],
    music: {player, title, artist, url} | null}. The music is kept only while it is turned on in the settings; the
    URL, like the titles, only names the source. A minute sent again replaces the one kept. Returns how many were
    kept."""
    if not isinstance(samples, list) or len(samples) > MAX_SAMPLES:
        raise ValueError(f'Samples are a list of at most {MAX_SAMPLES}.')
    now = now or datetime.now(timezone.utc)
    earliest, latest = max(now - EARLIEST, _cutoff(now)), now + 2 * MINUTE
    rule_list, projects = rules(), _projects()
    music_on = settings()['music']
    kept = {}
    for raw in samples:
        s = _clean(raw)
        if s is None or not earliest <= s['t'] <= latest:
            continue
        m = s['music'] if music_on else None
        kept[s['t']] = {'state': s['state'], **match(s, rule_list, projects),
                        'music': music_source(m['player'], m['url'], s['titles']) if m else '',
                        'track': m['title'] if m else '', 'artist': m['artist'] if m else ''}
    with transaction.atomic():
        for t, fields in kept.items():
            fields['project_id'] = fields.pop('project')
            RhythmMinute.objects.update_or_create(t=t, defaults=fields)
    return len(kept)


def record_agents(now: datetime | None = None) -> None:
    """How many agents are working, and how many wait on the owner, this minute."""
    from . import herdr
    listed = herdr.agents(include_machines=True)
    rows = [a for a in listed['agents'] if a.get('kind') != 'terminal']
    working = sum(1 for a in rows if a.get('status') == 'working')
    waiting = sum(1 for a in rows if a.get('status') in ('blocked', 'done'))
    t = _minute(now or datetime.now(timezone.utc))
    RhythmAgents.objects.update_or_create(t=t, defaults={'working': min(working, 999), 'waiting': min(waiting, 999)})


def tick(now: float) -> None:
    """Every minute (core/monitor.py): the agents, while rhythm is on; minutes summed by hour now and then."""
    global _compacted_at
    if not enabled():
        return
    try:
        record_agents()
    except Exception:
        log.exception('recording the agents for rhythm failed')
    if now - _compacted_at > COMPACT_SECONDS:
        _compacted_at = now
        compact()


# ---------------------------------------------------------------- edits

def _ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def _from_ms(value) -> datetime:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError('Times are epoch milliseconds.')
    try:
        return _minute(datetime.fromtimestamp(value / 1000, timezone.utc))
    except (OverflowError, OSError, ValueError):
        raise ValueError('That time is off the calendar.') from None


def edit_row(e: RhythmEdit) -> dict:
    return {'id': e.id, 'kind': e.kind, 'start': _ms(e.start), 'end': _ms(e.end), 'label': e.label,
            'category': e.category, 'project': e.project_id, 'call': e.call}


def add_edit(data, now: datetime | None = None) -> RhythmEdit:
    """{kind: remove|add|relabel, start, end (epoch ms), label?, category?, project?, call?}."""
    if not isinstance(data, dict):
        raise ValueError('Expected an object.')
    now = now or datetime.now(timezone.utc)
    kind = data.get('kind')
    if kind not in (RhythmEdit.REMOVE, RhythmEdit.ADD, RhythmEdit.RELABEL):
        raise ValueError('An edit removes, adds or relabels.')
    start, end = _from_ms(data.get('start')), _from_ms(data.get('end'))
    if end <= start:
        raise ValueError('An edit ends after it starts.')
    if end - start > MAX_EDIT_SPAN:
        raise ValueError('An edit spans a week at most.')
    if start < _cutoff(now):
        raise ValueError(f'Only the last {MINUTE_DAYS} days can be edited: older ones are kept by the hour.')
    if end > now + timedelta(days=1):
        raise ValueError('That is in the future.')
    if RhythmEdit.objects.count() >= MAX_EDITS:
        raise ValueError('Too many edits.')
    label, category, call = data.get('label') or '', data.get('category') or '', data.get('call') or ''
    project = data.get('project')
    if not isinstance(label, str) or len(label) > 80 or not isinstance(call, str) or len(call) > 40:
        raise ValueError('A label is at most 80 characters, a call 40.')
    if category and category not in CATEGORIES:
        raise ValueError(f'Categories are: {", ".join(CATEGORIES)}.')
    if project is not None and (isinstance(project, bool) or not isinstance(project, int)
                                or not Project.objects.filter(id=project).exists()):
        raise ValueError('That project doesn\'t exist.')
    if kind == RhythmEdit.ADD and not label.strip():
        raise ValueError('Say what the activity was.')
    if kind == RhythmEdit.RELABEL and not (label.strip() or category or project is not None or call):
        raise ValueError('Relabel it as what?')
    return RhythmEdit.objects.create(kind=kind, start=start, end=end, label=label.strip(), category=category,
                                     project_id=project, call=call.strip())


def labels() -> list[str]:
    """Activities added before, most used first, to offer again."""
    counts = Counter(RhythmEdit.objects.filter(kind=RhythmEdit.ADD).values_list('label', flat=True))
    return [label for label, _ in counts.most_common(30)]


# ---------------------------------------------------------------- reading

def _row(m: RhythmMinute) -> dict:
    return {'t': m.t, 'state': m.state, 'app': m.app, 'category': m.category, 'project': m.project_id,
            'call': m.call, 'music': m.music, 'track': m.track, 'artist': m.artist, 'edit': None}


def _resolve(start: datetime, end: datetime) -> tuple[dict[datetime, dict], list[RhythmEdit]]:
    """The minutes in [start, end), the edits over them applied in the order they were made; and those edits."""
    rows = {m.t: _row(m) for m in RhythmMinute.objects.filter(t__gte=start, t__lt=end)}
    edits = list(RhythmEdit.objects.filter(start__lt=end, end__gt=start).order_by('created_at', 'id'))
    for e in edits:
        a, b = max(e.start, start), min(e.end, end)
        if e.kind == RhythmEdit.REMOVE:
            for t in [t for t in rows if a <= t < b]:
                del rows[t]
        elif e.kind == RhythmEdit.RELABEL:
            for t, r in rows.items():
                if a <= t < b:
                    if e.label:
                        r['app'] = e.label
                    if e.category:
                        r['category'] = e.category
                    if e.project_id is not None:
                        r['project'] = e.project_id
                    if e.call:
                        r['call'] = '' if e.call.lower() == 'none' else e.call
                    r['edit'] = e.id
        else:
            t = a
            while t < b:
                rows[t] = {'t': t, 'state': RhythmMinute.ACTIVE, 'app': e.label, 'category': e.category or 'other',
                           'project': e.project_id, 'call': '' if e.call.lower() == 'none' else e.call,
                           'music': '', 'track': '', 'artist': '', 'edit': e.id}
                t += MINUTE
    return rows, edits


def _here(r: dict) -> bool:
    return r['state'] == RhythmMinute.ACTIVE or bool(r['call'])


def _boundary(midnight: datetime, here: list[datetime], until: datetime | None = None) -> datetime:
    """Where the day starting at `midnight` (UTC) really starts: midnight, unless the night before ran on past it,
    then at the first gap of GAP or more (at most LOOKAHEAD after midnight). `here`: minutes present, sorted. `until`:
    now, for a night still under way: a pause shorter than GAP so far isn't a gap yet, so the day before goes on."""
    before = [t for t in here if midnight - GAP < t < midnight]
    if not before:
        return midnight
    prev = before[-1]
    for t in (t for t in here if t >= midnight):
        if t - prev >= GAP or t >= midnight + LOOKAHEAD:
            return max(midnight, prev + MINUTE)
        prev = t
    if until is not None and until - prev < GAP and until < midnight + LOOKAHEAD:
        return max(midnight, until + MINUTE)
    return max(midnight, prev + MINUTE)


def _midnight(day: date, zone) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=zone).astimezone(timezone.utc)


def _agents(start: datetime, end: datetime) -> dict[datetime, tuple[int, int]]:
    return {a.t: (a.working, a.waiting) for a in RhythmAgents.objects.filter(t__gte=start, t__lt=end)}


def figures(rows: list[dict], agents: dict, zone, day: date, late_hour: int) -> dict:
    """What a day adds up to: minutes by state, app, category, project and call; when it started and ended; whether
    it ran late; its focus blocks; the agents against the owner; and what played (by source, artist and track)."""
    states, apps, categories, projects, calls = Counter(), Counter(), Counter(), Counter(), Counter()
    music, artists, tracks = Counter(), Counter(), Counter()
    for r in rows:
        states[r['state']] += 1
        if _here(r):
            apps[r['app'] or '?'] += 1
            categories[r['category'] or 'other'] += 1
            if r['project'] is not None:
                projects[str(r['project'])] += 1
        if r['call']:
            calls[r['call']] += 1
        if r['music']:
            music[r['music']] += 1
            if r['artist']:
                artists[r['artist']] += 1
            if r['track']:
                tracks[(r['track'], r['artist'], r['music'])] += 1
    present = [r['t'] for r in rows if _here(r)]
    first, last = (present[0], present[-1]) if present else (None, None)
    late = False
    if last is not None:
        local = (last + MINUTE).astimezone(zone)
        late = local.date() > day or local.hour >= late_hour
    by_t = {r['t']: r for r in rows}
    you = {'waiting_away': 0, 'waiting_here': 0, 'working_away': 0}
    for t, (working, waiting) in agents.items():
        r = by_t.get(t)
        here = r is not None and _here(r)
        if waiting:
            you['waiting_here' if here else 'waiting_away'] += 1
        if working and not here:
            you['working_away'] += 1
    return {
        'states': dict(states), 'apps': dict(apps.most_common()), 'categories': dict(categories.most_common()),
        'projects': dict(projects.most_common()), 'calls': dict(calls.most_common()),
        'first': _ms(first) if first else None, 'last': _ms(last + MINUTE) if last else None, 'late': late,
        'focus': focus_blocks(rows), 'agents': you,
        'music': dict(music.most_common()), 'artists': dict(artists.most_common(TOP_MUSIC)),
        'tracks': [{'title': t, 'artist': a, 'source': src, 'minutes': n} for (t, a, src), n in tracks.most_common(TOP_MUSIC)],
    }


def focus_blocks(rows: list[dict]) -> list[dict]:
    """Runs of FOCUS_MINUTES or more on one project (or in code), present, out of calls, with at most FOCUS_CHAT
    minutes in chat. Code with no project joins the block it is in; a project joins a block of code with no project."""
    blocks, cur = [], None

    def close():
        if cur and cur['minutes'] >= FOCUS_MINUTES:
            blocks.append({'start': _ms(cur['start']), 'end': _ms(cur['end'] + MINUTE), 'minutes': cur['minutes'],
                           'project': cur['project']})

    for r in rows:
        working = r['state'] == RhythmMinute.ACTIVE and not r['call']
        on_it = working and (r['project'] is not None or r['category'] == 'code')
        follows = cur is not None and r['t'] - cur['end'] == MINUTE
        if follows and on_it and r['project'] in (None, cur['project']) or follows and on_it and cur['project'] is None:
            cur['project'] = cur['project'] if r['project'] is None else r['project']
            cur['end'], cur['minutes'] = r['t'], cur['minutes'] + 1
            continue
        if follows and working and r['category'] == 'chat' and cur['chat'] < FOCUS_CHAT:
            cur['end'], cur['chat'] = r['t'], cur['chat'] + 1
            continue
        close()
        cur = {'start': r['t'], 'end': r['t'], 'minutes': 1, 'chat': 0, 'project': r['project']} if on_it else None
    close()
    return blocks


def _out(r: dict) -> dict:
    return {'t': _ms(r['t']), 'state': r['state'], 'app': r['app'], 'category': r['category'], 'project': r['project'],
            'call': r['call'], 'music': r['music'], 'track': r['track'], 'artist': r['artist'], 'edit': r['edit']}


def current_day(zone, now: datetime | None = None) -> date:
    """The day `now` belongs to: yesterday, while last night still runs on."""
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(zone).date()
    midnight = _midnight(today, zone)
    rows, _ = _resolve(midnight - GAP, now + MINUTE)
    here = sorted(t for t, r in rows.items() if _here(r))
    return today - timedelta(days=1) if _boundary(midnight, here, now) > now else today


def day(day_str: str = '', tz: str = '', now: datetime | None = None) -> dict:
    """A day's minutes (edits applied), its edits and its figures; for a day older than the minutes kept, its hours."""
    zone = daily._zone(tz)
    now = now or datetime.now(timezone.utc)
    the_day = date.fromisoformat(day_str) if day_str else current_day(zone, now)
    midnight, next_midnight = _midnight(the_day, zone), _midnight(the_day + timedelta(days=1), zone)
    conf = settings()
    out = {'day': the_day.isoformat(), 'today': current_day(zone, now).isoformat(), 'tz': str(zone),
           'cutoff': _ms(_cutoff(now))}
    if next_midnight <= _cutoff(now):
        hours = list(RhythmHour.objects.filter(t__gte=midnight, t__lt=next_midnight))
        return {**out, 'kept': 'hours', 'minutes': [], 'edits': [], 'start': _ms(midnight), 'end': _ms(next_midnight),
                'hours': [{'t': _ms(h.t), **h.data} for h in hours], 'figures': hour_figures(hours, zone, the_day, conf['late_hour'])}
    rows, edits = _resolve(midnight - GAP, next_midnight + LOOKAHEAD)
    here = sorted(t for t, r in rows.items() if _here(r))
    start, end = _boundary(midnight, here, now), _boundary(next_midnight, here, now)
    in_day = [rows[t] for t in sorted(rows) if start <= t < end]
    agents = _agents(start, min(end, now + MINUTE))
    return {
        **out, 'kept': 'minutes', 'start': _ms(start), 'end': _ms(end), 'hours': [],
        'minutes': [_out(r) for r in in_day],
        'agents': [[_ms(t), w, q] for t, (w, q) in sorted(agents.items())],
        'edits': [edit_row(e) for e in edits if e.start < end and e.end > start],
        'figures': figures(in_day, agents, zone, the_day, conf['late_hour']),
    }


def today(tz: str = '', now: datetime | None = None) -> dict:
    """For the top bar's dial, light enough to poll each minute: whether rhythm is on, the minutes at the PC so far
    today, per clock hour (`hours`: [[hour's start ms, minutes]], oldest first), when the day started, whether it
    runs late, and whether you are at the PC now."""
    if not enabled():
        return {'enabled': False}
    now = now or datetime.now(timezone.utc)
    d = day('', tz, now)
    present = [m['t'] for m in d['minutes'] if m['state'] == RhythmMinute.ACTIVE or m['call']]
    hours = Counter(t - t % 3_600_000 for t in present)
    last = d['minutes'][-1] if d['minutes'] else None
    here_now = bool(last) and _ms(now) - last['t'] <= 2 * 60_000 and (last['state'] == RhythmMinute.ACTIVE or bool(last['call']))
    return {'enabled': True, 'day': d['day'], 'present': len(present), 'hours': [list(h) for h in sorted(hours.items())],
            'first': d['figures']['first'], 'late': d['figures']['late'], 'here': here_now,
            'call': (last or {}).get('call') if here_now else None}


def hour_figures(hours: list[RhythmHour], zone, the_day: date, late_hour: int) -> dict:
    total = {k: Counter() for k in ('states', 'apps', 'categories', 'projects', 'calls', 'music', 'artists')}
    you = Counter()
    present = []
    for h in hours:
        for k in total:
            total[k].update(h.data.get(k) or {})
        you.update(h.data.get('agents') or {})
        if (h.data.get('states') or {}).get('active') or h.data.get('calls'):
            present.append(h.t)
    late = bool(present) and ((present[-1] + HOUR).astimezone(zone).hour >= late_hour)
    total['artists'] = Counter(dict(total['artists'].most_common(TOP_MUSIC)))
    return {**{k: dict(v.most_common()) for k, v in total.items()}, 'tracks': [],
            'first': _ms(present[0]) if present else None, 'last': _ms(present[-1] + HOUR) if present else None,
            'late': late, 'focus': [], 'agents': {k: you.get(k, 0) for k in ('waiting_away', 'waiting_here', 'working_away')}}


def weeks(n: int = 8, tz: str = '', now: datetime | None = None) -> dict:
    """The last `n` weeks, a row per day: minutes present in each local hour, minutes in calls, when the day started
    and ended (by the day rule, while minutes are kept) and whether it ran late."""
    n = max(1, min(int(n), MAX_WEEKS))
    zone = daily._zone(tz)
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(zone).date()
    first_day = today - timedelta(days=7 * n - 1)
    start, end = _midnight(first_day, zone), _midnight(today + timedelta(days=1), zone)
    cutoff = _cutoff(now)
    late_hour = settings()['late_hour']
    days = {first_day + timedelta(days=i): {'hours': [0] * 24, 'calls': 0, 'first': None, 'last': None, 'late': False}
            for i in range(7 * n)}
    for h in RhythmHour.objects.filter(t__gte=start, t__lt=min(end, cutoff)):
        local = h.t.astimezone(zone)
        d = days.get(local.date())
        if d is None:
            continue
        present = (h.data.get('states') or {}).get('active', 0)
        d['hours'][local.hour] += present
        d['calls'] += sum((h.data.get('calls') or {}).values())
        if present:
            d['first'] = d['first'] or _ms(h.t)
            d['last'] = _ms(h.t + HOUR)
    rows, _ = _resolve(max(start, cutoff) - GAP, end)
    here = sorted(t for t, r in rows.items() if _here(r))
    for t in here:
        if t < max(start, cutoff):
            continue
        local = t.astimezone(zone)
        d = days.get(local.date())
        if d is not None:
            d['hours'][local.hour] += 1
            d['calls'] += 1 if rows[t]['call'] else 0
    for the_day, d in days.items():
        midnight = _midnight(the_day, zone)
        if midnight < cutoff:
            if d['last'] is not None:
                d['late'] = datetime.fromtimestamp(d['last'] / 1000, timezone.utc).astimezone(zone).hour >= late_hour
            continue
        a, b = _boundary(midnight, here, now), _boundary(_midnight(the_day + timedelta(days=1), zone), here, now)
        inside = [t for t in here if a <= t < b]
        if inside:
            d['first'], d['last'] = _ms(inside[0]), _ms(inside[-1] + MINUTE)
            local = (inside[-1] + MINUTE).astimezone(zone)
            d['late'] = local.date() > the_day or local.hour >= late_hour
    return {'tz': str(zone), 'days': [{'day': k.isoformat(), **v} for k, v in sorted(days.items())]}


MAX_LISTEN_DAYS = 366
TOP_LISTEN = 100  # artists and tracks listed for a span
MAX_PLAYS = 1000  # plays listed for a span, newest first
PLAY_GAP = 2 * MINUTE  # a pause this long or shorter keeps a track one play


WEEK_PARTS = {'weekdays': frozenset(range(5)), 'weekends': frozenset((5, 6))}


def listening(n_days: int = 7, tz: str = '', now: datetime | None = None, *, source: str = '', artist: str = '',
              day: str = '', hours: list[int] | None = None, week: str = '') -> dict:
    """What you listened to over the last `n_days` calendar days (today included) in the time zone `tz`: minutes in
    all, by source, artist and track, by day and by hour of the day; the plays (a track heard with no pause over
    PLAY_GAP), newest first; the longest stretch of music; and what plays now. Tracks and plays only while minutes are
    kept (`cutoff`); before it, the hours' sources and artists.

    Narrowed to one `source`, one `artist`, one `day` (YYYY-MM-DD, in the span), some `hours` of the day (0-23) or the
    `week`'s weekdays or weekends. Each chart leaves out its own filter, so it still shows what can be picked: `sources`
    ignores the source, `by_day` the day, `by_hour` the hours. The hours before the cutoff don't say which artist played
    on which source: an artist leaves them out, and a source keeps only their minutes, not their artists (`partial`).
    Now playing ignores the filters. Raises ValueError for a filter it can't read."""
    n = max(1, min(int(n_days), MAX_LISTEN_DAYS))
    zone = daily._zone(tz)
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(zone).date()
    first_day = today - timedelta(days=n - 1)
    start, end = _midnight(first_day, zone), _midnight(today + timedelta(days=1), zone)
    cutoff = _cutoff(now)
    picked = date.fromisoformat(day) if day else None
    if picked and not first_day <= picked <= today:
        raise ValueError('The day is outside the span.')
    hour_set = frozenset(hours) if hours else None
    if hour_set and not all(isinstance(h, int) and 0 <= h <= 23 for h in hour_set):
        raise ValueError('Hours are 0 to 23.')
    if week and week not in WEEK_PARTS:
        raise ValueError('week is weekdays or weekends.')
    week_set = WEEK_PARTS.get(week)

    sources, all_sources, artists = Counter(), Counter(), Counter()
    days = {first_day + timedelta(days=i): 0 for i in range(n)}
    hour_minutes = [0] * 24
    partial = False

    def fits(local: datetime, skip: str = '') -> bool:
        return ((skip == 'day' or picked is None or local.date() == picked)
                and (skip == 'hour' or hour_set is None or local.hour in hour_set)
                and (week_set is None or local.weekday() in week_set))

    def count(local: datetime, by: dict, source_ok: bool) -> bool:
        """Count `by` (minutes by source) where each chart wants it; True when it is in the filtered whole."""
        n_by = sum(by.values())
        in_time = fits(local)
        if in_time:
            all_sources.update(by)
        if not source_ok:
            return False
        if fits(local, 'day') and local.date() in days:
            days[local.date()] += n_by
        if fits(local, 'hour'):
            hour_minutes[local.hour] += n_by
        if in_time:
            sources.update(by)
        return in_time

    for h in RhythmHour.objects.filter(t__gte=start, t__lt=min(end, cutoff)):
        music = h.data.get('music')
        if not music:
            continue
        if artist:
            partial = True
            continue
        if source:
            partial = True
            music = {source: music[source]} if source in music else {}
            if not music:
                continue
        if count(h.t.astimezone(zone), music, True) and not source:
            artists.update(h.data.get('artists') or {})

    rows, _ = _resolve(max(start, cutoff), end)
    tracks: dict[tuple, dict] = {}
    by_artist: dict[str, dict] = {}
    plays: list[dict] = []
    stretch = longest = None
    run = None  # the play now, whatever the filters
    for t in sorted(rows):
        r = rows[t]
        if not r['music']:
            continue
        key = (r['track'], r['artist'], r['music'])
        run = run if run and run['key'] == key and t - run['end'] <= PLAY_GAP else {'key': key, 'start': t, 'minutes': 0}
        run['end'], run['minutes'] = t + MINUTE, run['minutes'] + 1
        if artist and r['artist'] != artist:
            continue
        if not count(t.astimezone(zone), {r['music']: 1}, not source or r['music'] == source):
            continue
        if r['artist']:
            artists[r['artist']] += 1
        last = plays[-1] if plays else None
        new_play = not (last and last['key'] == key and t - last['end'] <= PLAY_GAP)
        if new_play:
            last = {'key': key, 'start': t, 'end': t + MINUTE, 'minutes': 1}
            plays.append(last)
        else:
            last['end'], last['minutes'] = t + MINUTE, last['minutes'] + 1
        if stretch and t - stretch['end'] <= PLAY_GAP:
            stretch['end'], stretch['minutes'] = t + MINUTE, stretch['minutes'] + 1
        else:
            stretch = {'start': t, 'end': t + MINUTE, 'minutes': 1}
        if not longest or stretch['minutes'] > longest['minutes']:
            longest = stretch
        if r['artist']:
            a = by_artist.setdefault(r['artist'], {'tracks': set(), 'plays': 0, 'last': t})
            a['last'] = t
            a['plays'] += new_play
            if r['track']:
                a['tracks'].add(r['track'])
        if r['track']:
            tr = tracks.setdefault(key, {'minutes': 0, 'plays': 0, 'first': t, 'last': t})
            tr['minutes'] += 1
            tr['plays'] += new_play
            tr['last'] = t

    def play(p: dict) -> dict:
        title, by, where = p['key']
        return {'start': _ms(p['start']), 'end': _ms(p['end']), 'minutes': p['minutes'], 'title': title, 'artist': by,
                'source': where}

    def artist_row(name: str, minutes: int) -> dict:
        a = by_artist.get(name)
        return {'name': name, 'minutes': minutes, 'tracks': len(a['tracks']) if a else 0, 'plays': a['plays'] if a else 0,
                'last': _ms(a['last']) if a else None}

    ranked = sorted(tracks.items(), key=lambda kv: (-kv[1]['minutes'], -kv[1]['plays']))
    return {
        'tz': str(zone), 'days': n, 'start': _ms(start), 'end': _ms(end), 'cutoff': _ms(cutoff), 'partial': partial,
        'total': sum(sources.values()),
        'sources': dict(sources.most_common()),
        'all_sources': dict(all_sources.most_common()),
        'artists': [artist_row(a, m) for a, m in artists.most_common(TOP_LISTEN)],
        'artist_count': len(artists),
        'tracks': [{'title': t, 'artist': a, 'source': s, 'minutes': v['minutes'], 'plays': v['plays'], 'first': _ms(v['first']),
                    'last': _ms(v['last'])} for (t, a, s), v in ranked[:TOP_LISTEN]],
        'track_count': len(tracks),
        'by_day': [{'day': d.isoformat(), 'minutes': m} for d, m in sorted(days.items())],
        'by_hour': hour_minutes,
        'plays': [play(p) for p in reversed(plays[-MAX_PLAYS:])],
        'play_count': len(plays),
        'longest': {'start': _ms(longest['start']), 'end': _ms(longest['end']), 'minutes': longest['minutes']} if longest else None,
        'now': play(run) if run and now - run['end'] <= PLAY_GAP else None,
    }


# ---------------------------------------------------------------- compaction

def _sum_hour(rows: list[dict], agents: dict) -> dict:
    data = {k: Counter() for k in ('states', 'apps', 'categories', 'projects', 'calls', 'agents', 'music', 'artists')}
    by_t = {r['t']: r for r in rows}
    for r in rows:
        data['states'][r['state']] += 1
        if _here(r):
            data['apps'][r['app'] or '?'] += 1
            data['categories'][r['category'] or 'other'] += 1
            if r['project'] is not None:
                data['projects'][str(r['project'])] += 1
        if r['call']:
            data['calls'][r['call']] += 1
        if r['music']:
            data['music'][r['music']] += 1
            if r['artist']:
                data['artists'][r['artist']] += 1
    data['artists'] = Counter(dict(data['artists'].most_common(TOP_MUSIC)))
    for t, (working, waiting) in agents.items():
        r = by_t.get(t)
        here = r is not None and _here(r)
        if waiting:
            data['agents']['waiting_here' if here else 'waiting_away'] += 1
        if working and not here:
            data['agents']['working_away'] += 1
    return {k: dict(v) for k, v in data.items() if v}


def compact(now: datetime | None = None) -> int:
    """Sum the minutes older than MINUTE_DAYS by hour, edits applied; drop them, and the edits wholly before. Their
    days' facts are stored first: if that fails, nothing is dropped. Returns how many hours were written."""
    from . import rhythm_stats
    now = now or datetime.now(timezone.utc)
    cutoff = _cutoff(now)
    with _lock:
        firsts = [q.filter(**{f'{f}__lt': cutoff}).order_by(f).values_list(f, flat=True).first()
                  for q, f in ((RhythmMinute.objects, 't'), (RhythmAgents.objects, 't'), (RhythmEdit.objects, 'start'))]
        firsts = [f for f in firsts if f is not None]
        if not firsts:
            return 0
        rhythm_stats.keep(cutoff, now)
        written = 0
        chunk = min(firsts).replace(minute=0, second=0, microsecond=0)
        while chunk < cutoff:
            chunk_end = min(chunk + timedelta(days=1), cutoff)
            rows, _ = _resolve(chunk, chunk_end)
            agents = _agents(chunk, chunk_end)
            with transaction.atomic():
                hour = chunk
                while hour < chunk_end:
                    in_hour = [rows[t] for t in sorted(rows) if hour <= t < hour + HOUR]
                    data = _sum_hour(in_hour, {t: v for t, v in agents.items() if hour <= t < hour + HOUR})
                    if data:
                        kept = RhythmHour.objects.filter(t=hour).first()
                        if kept:
                            data = {k: dict(Counter(kept.data.get(k) or {}) + Counter(data.get(k) or {}))
                                    for k in set(kept.data) | set(data)}
                        RhythmHour.objects.update_or_create(t=hour, defaults={'data': data})
                        written += 1
                    hour += HOUR
                RhythmMinute.objects.filter(t__gte=chunk, t__lt=chunk_end).delete()
                RhythmAgents.objects.filter(t__gte=chunk, t__lt=chunk_end).delete()
            chunk = chunk_end
        RhythmEdit.objects.filter(end__lte=cutoff).delete()
        RhythmEdit.objects.filter(start__lt=cutoff).update(start=cutoff)
        return written


def forget_music() -> int:
    """Drop everything kept about what you listened to: the minutes' tracks, the hours' sources and artists,
    and the days' facts. Returns how many minutes and hours held some."""
    with _lock, transaction.atomic():
        n = RhythmMinute.objects.exclude(music='', track='', artist='').update(music='', track='', artist='')
        for h in RhythmHour.objects.filter(data__has_any_keys=['music', 'artists']):
            h.data = {k: v for k, v in h.data.items() if k not in ('music', 'artists')}
            h.save(update_fields=['data'])
            n += 1
        for d in RhythmDay.objects.exclude(data__music=None):
            d.data = {**d.data, 'music': None}
            d.save(update_fields=['data'])
    return n


def status() -> dict:
    """For the desktop app and the page: whether it is on, the settings, the last sample."""
    last = RhythmMinute.objects.order_by('-t').values_list('t', flat=True).first()
    return {**settings(), 'categories': CATEGORIES, 'labels': labels(), 'last_sample': _ms(last) if last else None,
            'at': int(time.time() * 1000)}
