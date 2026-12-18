"""Rhythm's Stats tab: what the order of the minutes says, over many days.

A day comes down to its `facts`: counts, small histograms and lists that add up over days (how often the app changed,
what focus blocks ended on, how long agents waited on you…). They are worked out from the minutes while those are kept,
and stored (models.RhythmDay) just before the minutes are summed by hour, which loses their order; so a span of any
length reads the same way, whichever its days come from.

A minute holds only the app most in front, so a change is seen when it outlasts most of a minute: quick glances at
another window are not counted. Tracks' names are never stored in a day's facts; artists are, as in the hours.

How long an agent waited on you comes from two places: a task's own events, to the second; and for every agent, how
many were waiting each minute (models.RhythmAgents), taken as first come, first served, which is an estimate.
"""
from bisect import bisect_left
from collections import Counter, deque
from datetime import date, datetime, timedelta, timezone

from . import daily, rhythm
from .models import RhythmAgents, RhythmDay, RhythmMinute, TaskEvent

MINUTE, HOUR, DAY = timedelta(minutes=1), timedelta(hours=1), timedelta(days=1)
MAX_DAYS = 3660
BREAK = timedelta(minutes=10)  # away this long ends a sitting (as on the Day tab)
BACK = 2  # minutes: back in the app before within this is a look, not a move
WORKED = timedelta(minutes=10)  # at work this recently when a call or chat began: it interrupted the work
RECOVERY = 120  # minutes: not back at work by then, it wasn't an interruption any more
WAIT = DAY  # an agent's wait is followed this long
GOOD_DAY = 30  # minutes at the PC for a day to count in the habits
KEEP_MOVES, KEEP_ARTISTS, KEEP_WAITS = 60, 30, 300  # per day
TOP_MOVES, TOP_ARTISTS = 12, 10
ARTIST_MINUTES = 30  # heard this long at the PC to be compared


# ---------------------------------------------------------------- one day

def _work(r: dict) -> bool:
    """At work, as a focus block sees it: active, out of calls, on a project or in code."""
    return r['state'] == RhythmMinute.ACTIVE and not r['call'] and (r['project'] is not None or r['category'] == 'code')


def _changes(rows: list[dict]) -> dict:
    """The app and project changes, and how long each stretch in one app lasted. `at`: the minutes an app changed."""
    stretches, moves, at = Counter(), {}, []
    runs: list[list] = []  # [app, start, minutes], a None between two that don't touch
    projects, project, prev = 0, None, None
    for r in rows:
        if prev is None or r['t'] - prev > BREAK:
            project = None
        touches = prev is not None and r['t'] - prev == MINUTE
        if touches and runs[-1][0] == r['app']:
            runs[-1][2] += 1
        else:
            if not touches and runs:
                runs.append([None, None, 0])
            runs.append([r['app'], r['t'], 1])
        if r['project'] is not None:
            projects += project is not None and project != r['project']
            project = r['project']
        prev = r['t']
    for i, (app, start, n) in enumerate(runs):
        if app is None:
            continue
        stretches[str(n)] += 1
        before = runs[i - 1][0] if i else None
        if not app or not before:  # the first of a sitting, or an app that didn't say its name
            continue
        at.append(start)
        move = moves.setdefault((before, app), [0, 0])
        move[0] += 1
        move[1] += n <= BACK and i + 1 < len(runs) and runs[i + 1][0] == before
    ranked = sorted(moves.items(), key=lambda kv: -kv[1][0])[:KEEP_MOVES]
    return {'apps': len(at), 'projects': projects, 'stretches': dict(stretches), 'moves': [[a, b, *v] for (a, b), v in ranked], 'at': at}


def _recovery(rows: list[dict]) -> dict:
    """After a call or a chat that cut into work: the minutes from its end to the next one at work, as {minutes: times};
    `lost`: the times work didn't resume within RECOVERY."""
    out = {'call': Counter(), 'chat': Counter()}
    lost = Counter()
    worked = pending = None
    for r in rows:
        t = r['t']
        kind = 'call' if r['call'] else 'chat' if rhythm._here(r) and r['category'] == 'chat' and not _work(r) else ''
        if pending and t - pending[1] > timedelta(minutes=RECOVERY):
            lost[pending[0]] += 1
            pending = None
        if _work(r):
            if pending:
                out[pending[0]][str(int((t - pending[1]) / MINUTE))] += 1
                pending = None
            worked = t
        elif kind and (pending or (worked and t - worked <= WORKED)):
            # A chat during the way back from a call is still the call's.
            pending = ('call' if pending and pending[0] == 'call' else kind, t + MINUTE)
    return {**{k: dict(v) for k, v in out.items()}, 'lost': dict(lost)}


def _ended(block_end: datetime, project, by_t: dict, now: datetime) -> str:
    """What a focus block ended on; '' while it may still be going."""
    r = by_t.get(block_end)
    if r is None:
        return '' if now - block_end <= 3 * MINUTE else 'away'
    if r['call']:
        return 'call'
    if r['state'] != RhythmMinute.ACTIVE:
        return 'idle' if r['state'] == RhythmMinute.IDLE else 'away'
    if r['project'] is not None and r['project'] != project:
        return 'project'
    return r['category'] if r['category'] in ('chat', 'browsing', 'games', 'media', 'meeting') else 'other'


def _waits(agents: dict, start: datetime, end: datetime, here: set) -> dict:
    """How long agents waited on you, in minutes, for the waits that began in [start, end), by where you were then."""
    out = {'here': [], 'away': []}
    queue: deque = deque()
    prev = None
    for t in sorted(agents):
        if t < start - MINUTE:
            continue
        waiting = agents[t][1]
        if prev is None or t - prev > 3 * MINUTE:  # not recorded for a while: when they came and went is unknown
            queue = deque([None] * waiting)
        while len(queue) > waiting:
            since = queue.popleft()
            if since is not None:
                out['here' if since in here else 'away'].append(int((t - since) / MINUTE))
        while len(queue) < waiting:
            queue.append(t if start <= t < end else None)
        if t >= end and not any(queue):
            break
        prev = t
    return {k: v[:KEEP_WAITS] for k, v in out.items()}


def _asks(events: list[tuple]) -> list[tuple[datetime, str, float]]:
    """The times a task needed you (`blocked`: a question or an approval; `review`: its agent finished) and the minutes
    until you acted. `events`: (task, at, kind, state, text), in order. One nobody acted on, or that ended without you (its
    plan's check sent it back, its agent was closed), is left out."""
    out, asked = [], {}
    for task, at, kind, state, text in events:
        was = asked.get(task)
        if kind == 'state' and state == 'blocked':
            asked[task] = was if was and was[1] == 'blocked' else (at, 'blocked')
        elif kind == 'state' and state in ('idle', 'done') and text == 'Finished its turn':
            if was and was[1] == 'blocked':  # answered, and done before it was seen working again
                out.append((*was, (at - was[0]) / MINUTE))
            asked[task] = (at, 'review')
        elif was and (kind in ('done', 'merged', 'discarded', 'pr', 'reopened') or kind == 'feedback' and 'by the check' not in text
                      or kind == 'state' and (state == 'working' or was[1] == 'blocked')):
            out.append((*was, (at - was[0]) / MINUTE))
            del asked[task]
        elif was and kind in ('closed', 'feedback'):
            del asked[task]
    return out


def _music(rows: list[dict], focus: set, changed: set) -> tuple[dict | None, list]:
    """Focus and changes with music and without, on a day with music; and its plays, (track, artist) each."""
    if not any(r['music'] for r in rows):
        return None, []
    out = {k: 0 for k in ('with', 'without', 'focus_with', 'focus_without', 'changes_with', 'changes_without')}
    artists: dict[str, list] = {}
    plays: list[list] = []  # [key, last minute, minutes]
    skips = 0
    for r in rows:
        t = r['t']
        if rhythm._here(r):
            side = 'with' if r['music'] else 'without'
            out[side] += 1
            out[f'focus_{side}'] += t in focus
            out[f'changes_{side}'] += t in changed
            if r['artist']:
                a = artists.setdefault(r['artist'], [0, 0])
                a[0] += 1
                a[1] += t in focus
        if not r['track']:
            continue
        key = (r['track'], r['artist'], r['music'])
        last = plays[-1] if plays else None
        if last and last[0] == key and t - last[1] <= rhythm.PLAY_GAP:
            last[1], last[2] = t, last[2] + 1
            continue
        # Gone within its minute for another on the same player: skipped.
        skips += bool(last and last[2] == 1 and t - last[1] == MINUTE and last[0][2] == key[2])
        plays.append([key, t, 1])
    ranked = sorted(artists.items(), key=lambda kv: -kv[1][0])[:KEEP_ARTISTS]
    return {**out, 'artists': [[a, *v] for a, v in ranked], 'plays': len(plays), 'skips': skips}, [p[0][:2] for p in plays]


def facts(rows: list[dict], agents: dict, asks: list, start: datetime, end: datetime, the_day: date, zone, now: datetime) -> dict | None:
    """What the day [start, end) comes down to; None when nothing was recorded. `rows`: its minutes, in order; `agents`:
    theirs, going on past its end (a wait can); `asks`: see _asks. `plays` holds tracks: never stored."""
    in_day = {t: v for t, v in agents.items() if start <= t < end}
    if not rows and not in_day:
        return None
    by_t = {r['t']: r for r in rows}
    present = [r for r in rows if rhythm._here(r)]
    here = {r['t'] for r in present}
    local = {}

    def hour(t: datetime) -> int:
        k = t.replace(minute=0)
        # The whole hour's local hour, then the half-hour zones' minutes.
        if k not in local:
            local[k] = k.astimezone(zone)
        return (local[k] + (t - k)).hour

    def wall(t: datetime) -> int:
        """Minutes past the day's midnight on the wall clock: past 1440 after a late night."""
        at = t.astimezone(zone)
        return (at.date() - the_day).days * 1440 + at.hour * 60 + at.minute

    changes = _changes(present)
    blocks = rhythm.focus_blocks(rows)
    focus = {r['t'] for r in present if _work(r) and any(b['start'] <= rhythm._ms(r['t']) < b['end'] for b in blocks)}
    ends = Counter(_ended(rhythm._from_ms(b['end']), b['project'], by_t, now) for b in blocks)
    ends.pop('', None)
    hours = {k: [0] * 24 for k in ('here', 'changes', 'focus', 'agents')}
    for t in here:
        hours['here'][hour(t)] += 1
    for t in focus:
        hours['focus'][hour(t)] += 1
    for t in changes['at']:
        hours['changes'][hour(t)] += 1
    for t, (working, _) in in_day.items():
        hours['agents'][hour(t)] += working

    sitting = longest = None
    for r in present:
        t = r['t']
        sitting = [sitting[0], t + MINUTE] if sitting and t - sitting[1] < BREAK else [t, t + MINUTE]
        if not longest or sitting[1] - sitting[0] > longest[1] - longest[0]:
            longest = list(sitting)

    peak = max(in_day, key=lambda t: in_day[t][0], default=None)
    tasks = {f'{kind}_{where}': [] for kind in ('blocked', 'review') for where in ('here', 'away')}
    for at, kind, took in asks:
        if start <= at < end:
            tasks[f'{kind}_{"here" if rhythm._minute(at) in here else "away"}'].append(round(took, 1))
    music, plays = _music(rows, focus, set(changes['at']))
    return {
        'present': len(present),
        'from': rhythm._ms(min([*in_day, *(r['t'] for r in rows[:1])])),
        'first': rhythm._ms(present[0]['t']) if present else None, 'last': rhythm._ms(present[-1]['t'] + MINUTE) if present else None,
        'start': wall(present[0]['t']) if present else None, 'end': wall(present[-1]['t'] + MINUTE) if present else None,
        'hours': hours,
        # Minutes at the PC in each UTC hour, to set against the usage ledger's.
        'utc': dict(Counter(t.strftime('%Y-%m-%dT%H') for t in sorted(here))),
        'changes': {k: v for k, v in changes.items() if k != 'at'},
        'recovery': _recovery(rows),
        'focus': {'minutes': len(focus), 'blocks': len(blocks), 'longest': max(blocks, key=lambda b: b['minutes'], default=None), 'ends': dict(ends)},
        'sitting': {'start': rhythm._ms(longest[0]), 'end': rhythm._ms(longest[1]), 'minutes': int((longest[1] - longest[0]) / MINUTE)} if longest else None,
        'agents': {
            'minutes': sum(w for w, _ in in_day.values()), 'any': sum(1 for w, _ in in_day.values() if w),
            'away': sum(w for t, (w, _) in in_day.items() if t not in here),
            'peak': in_day[peak][0] if peak else 0, 'peak_at': rhythm._ms(peak) if peak else None,
        },
        'waits': _waits(agents, start, end, here), 'tasks': tasks, 'music': music, 'plays': plays,
    }


# ---------------------------------------------------------------- many days

def _read(first: date, last: date, zone, now: datetime) -> dict[date, dict]:
    """The facts of the days first..last, from the minutes."""
    days = [first + timedelta(days=i) for i in range((last - first).days + 1)]
    a, b = rhythm._midnight(first, zone), rhythm._midnight(last + DAY, zone)
    rows, _ = rhythm._resolve(a - rhythm.GAP, b + rhythm.LOOKAHEAD)
    times = sorted(rows)
    here = [t for t in times if rhythm._here(rows[t])]
    agents = rhythm._agents(a - rhythm.GAP, b + rhythm.LOOKAHEAD + WAIT)
    agent_times = sorted(agents)
    asks = _asks(list(TaskEvent.objects.filter(at__gte=a - WAIT, at__lt=b + 7 * DAY).order_by('at', 'id')
                      .values_list('task_id', 'at', 'kind', 'state', 'text')))
    # Where each day starts: only the hours around its midnight say.
    bounds = []
    for d in [*days, last + DAY]:
        m = rhythm._midnight(d, zone)
        near = here[bisect_left(here, m - rhythm.GAP):bisect_left(here, m + rhythm.LOOKAHEAD + HOUR)]
        bounds.append(rhythm._boundary(m, near, now))
    out = {}
    for d, start, end in zip(days, bounds, bounds[1:]):
        in_day = [rows[t] for t in times[bisect_left(times, start):bisect_left(times, end)]]
        around = agent_times[bisect_left(agent_times, start - MINUTE):bisect_left(agent_times, end + WAIT)]
        f = facts(in_day, {t: agents[t] for t in around}, asks, start, end, d, zone, now)
        if f:
            out[d] = f
    return out


def keep(cutoff: datetime, now: datetime) -> int:
    """Store the facts of the days about to lose minutes (rhythm.compact, before it drops any). A day is stored a day
    ahead, while the night before it, which says where it starts, is still there whole. Returns how many."""
    zone = daily._zone(rhythm.time_zone())
    oldest = [q.order_by('t').values_list('t', flat=True).first() for q in (RhythmMinute.objects, RhythmAgents.objects)]
    oldest = [t for t in oldest if t]
    if not oldest:
        return 0
    first, last = min(oldest).astimezone(zone).date(), (cutoff + DAY).astimezone(zone).date()
    stored = set(RhythmDay.objects.filter(day__gte=first, day__lte=last).values_list('day', flat=True))
    missing = [first + timedelta(days=i) for i in range((last - first).days + 1)]
    missing = [d for d in missing if d not in stored]
    n = 0
    for at in range(0, len(missing), 31):  # after months away, a month at a time
        part = missing[at:at + 31]
        wanted = set(part)
        for d, f in _read(part[0], part[-1], zone, now).items():
            if d in wanted:
                RhythmDay.objects.update_or_create(day=d, defaults={'data': {k: v for k, v in f.items() if k != 'plays'}})
                n += 1
    return n


def _days(n_days: int, zone, now: datetime) -> tuple[date, date, dict[date, dict]]:
    """The facts of the last `n_days` days (0: all there are), today included: from the minutes where a day still has
    all of them, else as stored."""
    today = rhythm.current_day(zone, now)
    if n_days:
        first = today - timedelta(days=min(n_days, MAX_DAYS) - 1)
    else:
        t = RhythmMinute.objects.order_by('t').values_list('t', flat=True).first()
        known = [d for d in (RhythmDay.objects.order_by('day').values_list('day', flat=True).first(), t and t.astimezone(zone).date()) if d]
        first = max(min([*known, today]), today - timedelta(days=MAX_DAYS))
    live = first
    while rhythm._midnight(live, zone) - rhythm.GAP < rhythm._cutoff(now):
        live += DAY
    out = {d: f for d, f in RhythmDay.objects.filter(day__gte=first, day__lt=live).values_list('day', 'data')}
    # A day the cutoff has reached but that wasn't stored yet is read from what minutes are left.
    edge = next((d for d in (live - 2 * DAY, live - DAY) if d >= first and d not in out), live)
    out.update({d: f for d, f in _read(edge, today, zone, now).items() if d not in out})
    return first, today, dict(sorted(out.items()))


def _quantile(values: list, q: float):
    s = sorted(values)
    return s[min(len(s) - 1, int(q * len(s)))] if s else None


def _median(values: list):
    s = sorted(values)
    i = len(s) // 2
    return None if not s else s[i] if len(s) % 2 else (s[i - 1] + s[i]) / 2


def _times(values: list) -> dict:
    """Waits as {n, median, p90}, in minutes."""
    return {'n': len(values), 'median': _median(values), 'p90': _quantile(values, 0.9)}


def _spread(values: list) -> dict | None:
    """The middle value, and how far from it a middling day is."""
    if not values:
        return None
    mid = _median(values)
    return {'median': round(mid), 'spread': round(_median([abs(v - mid) for v in values]))}


def _histogram(counts: Counter) -> list[int]:
    return [int(k) for k, n in counts.items() for _ in range(n)]


def _streaks(days: dict[date, dict], today: date) -> dict:
    """Days in a row with a focus block, over the days at the PC (a day off breaks nothing). Today only adds."""
    run = best = 0
    for d, f in days.items():
        if f['focus']['blocks']:
            run += 1
            best = max(best, run)
        elif f['present'] >= GOOD_DAY and d != today:
            run = 0
    return {'now': run, 'best': best}


def _records(days: dict[date, dict]) -> list[dict]:
    out = []

    def best(kind: str, value, at=lambda f: None):
        rows = [(value(f), d, f) for d, f in days.items() if value(f)]
        if rows:
            v, d, f = max(rows, key=lambda r: r[0])
            out.append({'kind': kind, 'day': d.isoformat(), 'value': v, 'at': at(f)})

    best('present', lambda f: f['present'])
    best('sitting', lambda f: (f['sitting'] or {}).get('minutes'), lambda f: f['sitting']['start'])
    best('latest', lambda f: f['end'], lambda f: f['last'])
    best('focus_day', lambda f: f['focus']['minutes'])
    best('focus_block', lambda f: (f['focus']['longest'] or {}).get('minutes'), lambda f: f['focus']['longest']['start'])
    best('agents_day', lambda f: f['agents']['minutes'])
    best('agents_peak', lambda f: f['agents']['peak'], lambda f: f['agents']['peak_at'])
    return out


def _habits(days: dict[date, dict]) -> dict:
    """When your days start and end and how far that moves, on weekdays and weekends; and the time away overnight."""
    good = {d: f for d, f in days.items() if f['present'] >= GOOD_DAY}

    def part(rows: list[dict], ended: list[dict]) -> dict:
        return {'days': len(rows), 'start': _spread([f['start'] for f in rows]), 'end': _spread([f['end'] for f in ended]),
                'present': round(_median([f['present'] for f in ended])) if ended else None}

    last = max(days, default=None)  # still under way: it has started, not ended
    sides = {}
    for name, off in (('weekdays', False), ('weekends', True)):
        mine = {d: f for d, f in good.items() if (d.weekday() >= 5) == off}
        sides[name] = part(list(mine.values()), [f for d, f in mine.items() if d != last])
    nights = [(good[d + DAY]['first'] - f['last']) / 60_000 for d, f in good.items() if d + DAY in good]
    return {**sides, 'overnight': _spread(nights)}


def report(n_days: int = 30, tz: str = '', now: datetime | None = None) -> dict:
    """The Stats tab over the last `n_days` days (0: all kept), today included, in the time zone `tz`."""
    zone = daily._zone(tz)
    now = now or datetime.now(timezone.utc)
    first, today, days = _days(max(0, int(n_days)), zone, now)
    all_ = list(days.values())
    present = sum(f['present'] for f in all_)

    hours = {k: [sum(f['hours'][k][h] for f in all_) for h in range(24)] for k in ('here', 'changes', 'focus', 'agents')}
    stretches, ends, lost = Counter(), Counter(), Counter()
    recovery = {'call': Counter(), 'chat': Counter()}
    moves: dict[tuple, list] = {}
    leaving = Counter()
    for f in all_:
        stretches.update(f['changes']['stretches'])
        ends.update(f['focus']['ends'])
        lost.update(f['recovery']['lost'])
        for k, c in recovery.items():
            c.update(f['recovery'][k])
        for a, b, n, back in f['changes']['moves']:
            m = moves.setdefault((a, b), [0, 0])
            m[0] += n
            m[1] += back
            leaving[a] += n

    agent_minutes, any_agent = sum(f['agents']['minutes'] for f in all_), sum(f['agents']['any'] for f in all_)
    waits = {k: _times([w for f in all_ for w in f['waits'][k]]) for k in ('here', 'away')}
    tasks = {k: _times([w for f in all_ for w in f['tasks'][k]]) for k in ('blocked_here', 'blocked_away', 'review_here', 'review_away')}

    music = None
    heard = [f['music'] for f in all_ if f['music']]
    if heard:
        keys = ('with', 'without', 'focus_with', 'focus_without', 'changes_with', 'changes_without', 'plays', 'skips')
        artists: dict[str, list] = {}
        for m in heard:
            for a, n, focused in m['artists']:
                row = artists.setdefault(a, [0, 0])
                row[0] += n
                row[1] += focused
        ranked = sorted(((a, n, x) for a, (n, x) in artists.items() if n >= ARTIST_MINUTES), key=lambda r: (-r[2] / r[1], -r[1]))
        plays = [tuple(p) for f in all_ for p in f.get('plays', [])]  # only of the days read from minutes
        music = {**{k: sum(m[k] for m in heard) for k in keys}, 'days': len(heard), 'named': len(plays), 'different': len(set(plays)),
                 'artists': [{'name': a, 'minutes': n, 'focus': x} for a, n, x in ranked[:TOP_ARTISTS]]}

    return {
        'tz': str(zone), 'start': first.isoformat(), 'today': today.isoformat(),
        'recorded': len(days), 'present': present, 'present_days': sum(1 for f in all_ if f['present']),
        'since': min(days).isoformat() if days else None,
        'days': [{'day': d.isoformat(), 'present': f['present'], 'focus': f['focus']['minutes'], 'agents': f['agents']['minutes'],
                  'changes': f['changes']['apps']} for d, f in days.items()],
        'hours': hours,
        'changes': {
            'apps': sum(f['changes']['apps'] for f in all_), 'projects': sum(f['changes']['projects'] for f in all_),
            'stretch': _median(_histogram(stretches)), 'stretch_long': _quantile(_histogram(stretches), 0.9),
            'moves': [{'from': a, 'to': b, 'times': n, 'back': back, 'share': n / leaving[a]}
                      for (a, b), (n, back) in sorted(moves.items(), key=lambda kv: -kv[1][0])[:TOP_MOVES]],
        },
        'recovery': {k: {**_times(_histogram(c)), 'lost': lost[k]} for k, c in recovery.items()},
        'focus': {'minutes': sum(f['focus']['minutes'] for f in all_), 'blocks': sum(f['focus']['blocks'] for f in all_),
                  'ends': dict(ends.most_common()), 'streak': _streaks(days, today)},
        'agents': {'minutes': agent_minutes, 'any': any_agent, 'away': sum(f['agents']['away'] for f in all_),
                   'peak': max((f['agents']['peak'] for f in all_), default=0)},
        'waits': waits, 'tasks': tasks, 'music': music, 'habits': _habits(days), 'records': _records(days),
    }


def spending(n_days: int = 30, tz: str = '', now: datetime | None = None) -> dict:
    """What the agents used over the same days, from the usage ledgers (core/daily.py), set against your time at the PC.
    A ledger goes by the hour, so an hour you were there for half of counts half as yours. Only this machine's own
    sources: another Marumado reports its usage by the day (`left_out`)."""
    zone = daily._zone(tz)
    now = now or datetime.now(timezone.utc)
    _, _, days = _days(max(0, int(n_days)), zone, now)
    used, trouble, left_out = daily.by_hour()
    here = Counter()
    for f in days.values():
        here.update(f['utc'])
    since = min((f['from'] for f in days.values()), default=None)
    recorded = set(days)
    total, away = [0, 0.0], [0.0, 0.0]
    for hour, (tokens, cost) in used.items():
        t = datetime.strptime(hour, '%Y-%m-%dT%H').replace(tzinfo=timezone.utc)
        if since is None or rhythm._ms(t + HOUR) <= since or t > now or t.astimezone(zone).date() not in recorded:
            continue
        length = max(1.0, min(60.0, (now - t) / MINUTE))
        gone = 1 - min(1.0, here.get(hour, 0) / length)
        total[0] += tokens
        total[1] += cost
        away[0] += tokens * gone
        away[1] += cost * gone
    return {'present': sum(f['present'] for f in days.values()), 'tokens': total[0], 'cost': round(total[1], 4),
            'away_tokens': round(away[0]), 'away_cost': round(away[1], 4), 'trouble': trouble, 'left_out': left_out}
