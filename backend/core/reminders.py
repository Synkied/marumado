"""Reminders: a line of text and when to be reminded of it. The top bar's bell lists them and rings when one is due
(the page does, from what this gives); done ones are kept a day, to take back, then forgotten.

The quick picks ("in 10 min", "in 30 min"…) are a list of minutes kept as a Setting, editable in the app."""

from datetime import datetime, timedelta

from django.utils import timezone

from .models import Reminder, Setting

PRESETS_KEY = 'reminder_presets'
DEFAULT_PRESETS = [10, 30, 60, 180, 1440]
MAX_PRESETS = 8
MAX_MINUTES = 60 * 24 * 365
KEEP_DONE = timedelta(days=1)


def presets() -> list[int]:
    row = Setting.objects.filter(key=PRESETS_KEY).first()
    value = row.value if row else None
    return value if isinstance(value, list) and value else list(DEFAULT_PRESETS)


def set_presets(value) -> list[int]:
    """Keep the quick picks: minutes from now, each 1 to a year, at most 8, in order, once each."""
    if not isinstance(value, list):
        raise ValueError('Give the quick picks as a list of minutes.')
    out = set()
    for v in value:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not 1 <= v <= MAX_MINUTES:
            raise ValueError('Each quick pick is a number of minutes, from 1 to a year.')
        out.add(int(v))
    if not out:
        raise ValueError('Keep at least one quick pick.')
    if len(out) > MAX_PRESETS:
        raise ValueError(f'{MAX_PRESETS} quick picks at most.')
    kept = sorted(out)
    Setting.objects.update_or_create(key=PRESETS_KEY, defaults={'value': kept})
    return kept


def as_dict(r: Reminder) -> dict:
    return {
        'id': r.id,
        'text': r.text,
        'due_at': r.due_at.isoformat(),
        'done_at': r.done_at.isoformat() if r.done_at else None,
        'created_at': r.created_at.isoformat(),
    }


def listing() -> dict:
    """Every reminder still to come or due, soonest first, then the ones done in the last day; and the quick picks."""
    now = timezone.now()
    Reminder.objects.filter(done_at__lt=now - KEEP_DONE).delete()
    rows = list(Reminder.objects.all())
    return {
        'now': now.isoformat(),
        'reminders': [as_dict(r) for r in rows],
        'presets': presets(),
    }


def _due(data: dict) -> datetime:
    """When, from {due_at: ISO time} or {in_minutes: n}."""
    if data.get('in_minutes') is not None:
        n = data['in_minutes']
        if isinstance(n, bool) or not isinstance(n, (int, float)) or not 0 < n <= MAX_MINUTES:
            raise ValueError('In how many minutes: from 1 to a year.')
        return timezone.now() + timedelta(minutes=n)
    raw = data.get('due_at')
    if not isinstance(raw, str):
        raise ValueError('Say when: a day and a time.')
    try:
        at = datetime.fromisoformat(raw)
    except ValueError:
        raise ValueError(f'Not a day and time: {raw}') from None
    if timezone.is_naive(at):
        raise ValueError('Give the time with its offset from UTC.')
    return at


def _text(data: dict) -> str:
    text = data.get('text')
    text = text.strip() if isinstance(text, str) else ''
    if not text:
        raise ValueError('Say what to be reminded of.')
    return text[:300]


def create(data: dict) -> Reminder:
    if not isinstance(data, dict):
        raise ValueError('Expected {text, due_at} or {text, in_minutes}.')
    return Reminder.objects.create(text=_text(data), due_at=_due(data))


def change(r: Reminder, data: dict) -> Reminder:
    """{text}, {due_at} or {in_minutes} (which also brings a done one back), {done: true/false}."""
    if not isinstance(data, dict):
        raise ValueError('Expected an object.')
    if 'text' in data:
        r.text = _text(data)
    if 'due_at' in data or 'in_minutes' in data:
        r.due_at = _due(data)
        r.done_at = None
    if 'done' in data:
        r.done_at = timezone.now() if data['done'] else None
    r.save()
    return r
