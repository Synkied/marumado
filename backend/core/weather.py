"""The weather where the owner is, for the top bar: a place chosen in the app, its weather from Open-Meteo (no key).

Only the place's coordinates leave the machine, and only once a place is chosen. The answer is kept 10 minutes, so
every browser open on Marumado costs one request to Open-Meteo per 10 minutes between them."""

import threading
import time

import httpx

from .models import Setting

KEY = 'weather'
TTL = 600
SEARCH_URL = 'https://geocoding-api.open-meteo.com/v1/search'
FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
HEADERS = {'User-Agent': 'Marumado weather'}

_lock = threading.Lock()
_cache: dict = {'key': None, 'at': 0.0, 'data': None}

# WMO weather codes (Open-Meteo's `weather_code`): what the sky does, in words, and the kind of icon it gets.
CODES = {
    0: ('Clear', 'clear'),
    1: ('Mostly clear', 'clear'),
    2: ('Partly cloudy', 'partly'),
    3: ('Overcast', 'cloud'),
    45: ('Fog', 'fog'),
    48: ('Freezing fog', 'fog'),
    51: ('Light drizzle', 'rain'),
    53: ('Drizzle', 'rain'),
    55: ('Heavy drizzle', 'rain'),
    56: ('Freezing drizzle', 'rain'),
    57: ('Freezing drizzle', 'rain'),
    61: ('Light rain', 'rain'),
    63: ('Rain', 'rain'),
    65: ('Heavy rain', 'rain'),
    66: ('Freezing rain', 'rain'),
    67: ('Freezing rain', 'rain'),
    71: ('Light snow', 'snow'),
    73: ('Snow', 'snow'),
    75: ('Heavy snow', 'snow'),
    77: ('Snow grains', 'snow'),
    80: ('Light showers', 'rain'),
    81: ('Showers', 'rain'),
    82: ('Violent showers', 'rain'),
    85: ('Snow showers', 'snow'),
    86: ('Heavy snow showers', 'snow'),
    95: ('Thunderstorm', 'storm'),
    96: ('Thunderstorm with hail', 'storm'),
    99: ('Thunderstorm with hail', 'storm'),
}


def place() -> dict | None:
    """The place chosen, with its unit: {name, region, country, latitude, longitude, unit}; None before one is."""
    row = Setting.objects.filter(key=KEY).first()
    value = row.value if row else None
    return value if isinstance(value, dict) and 'latitude' in value else None


def _number(value, low: float, high: float) -> float:
    n = float(value)
    if not low <= n <= high:
        raise ValueError('That place is off the map.')
    return round(n, 4)


def choose(data: dict) -> dict:
    """Keep a place (from search) and a unit (`c` or `f`). Only a unit: the place stays, in that unit."""
    unit = 'f' if data.get('unit') == 'f' else 'c'
    if 'latitude' not in data:
        current = place()
        if not current:
            raise ValueError('Pick a place first.')
        value = {**current, 'unit': unit}
    else:
        value = {
            'name': str(data.get('name') or '')[:80] or 'Here',
            'region': str(data.get('region') or '')[:80],
            'country': str(data.get('country') or '')[:80],
            'latitude': _number(data['latitude'], -90, 90),
            'longitude': _number(data['longitude'], -180, 180),
            'unit': unit,
        }
    Setting.objects.update_or_create(key=KEY, defaults={'value': value})
    return value


def forget() -> None:
    Setting.objects.filter(key=KEY).delete()


def search(q: str) -> list[dict]:
    """Places named like `q`, best first."""
    q = q.strip()[:80]
    if len(q) < 2:
        return []
    r = httpx.get(SEARCH_URL, params={'name': q, 'count': 6, 'language': 'en', 'format': 'json'}, timeout=8, headers=HEADERS)
    r.raise_for_status()
    return [
        {
            'name': p.get('name', ''),
            'region': p.get('admin1', '') or '',
            'country': p.get('country', '') or '',
            'latitude': p['latitude'],
            'longitude': p['longitude'],
        }
        for p in r.json().get('results') or []
        if 'latitude' in p and 'longitude' in p
    ]


def _sky(code) -> tuple[int, str, str]:
    code = int(code or 0)
    words, kind = CODES.get(code, ('Unknown', 'cloud'))
    return code, words, kind


def _fetch(p: dict) -> dict:
    """The sky now, the next 24 hours and the next 7 days, in one request: the top bar reads the first part, the
    weather panel all of it."""
    f = p.get('unit') == 'f'
    r = httpx.get(
        FORECAST_URL,
        params={
            'latitude': p['latitude'],
            'longitude': p['longitude'],
            'current': 'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,wind_direction_10m,'
            'wind_gusts_10m,relative_humidity_2m,pressure_msl,cloud_cover,precipitation,uv_index',
            'hourly': 'temperature_2m,precipitation_probability,weather_code,is_day',
            'daily': 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,'
            'sunrise,sunset,uv_index_max,wind_speed_10m_max',
            'timezone': 'auto',
            'forecast_days': 7,
            'temperature_unit': 'fahrenheit' if f else 'celsius',
            'wind_speed_unit': 'mph' if f else 'kmh',
            'precipitation_unit': 'inch' if f else 'mm',
        },
        timeout=8,
        headers=HEADERS,
    )
    r.raise_for_status()
    data = r.json()
    cur, day, hour = data.get('current') or {}, data.get('daily') or {}, data.get('hourly') or {}
    at = lambda block, k, i: ((block.get(k) or [])[i:i + 1] or [None])[0]  # noqa: E731
    code, words, kind = _sky(cur.get('weather_code'))

    # The next 24 hours, from the one under way (times are the place's own, `2026-12-07T14:00`).
    hour_now = (cur.get('time') or '')[:13]
    times = hour.get('time') or []
    first = next((i for i, t in enumerate(times) if t[:13] >= hour_now), 0)
    hours = []
    for i in range(first, min(first + 24, len(times))):
        h_code, h_words, h_kind = _sky(at(hour, 'weather_code', i))
        hours.append({
            'time': times[i],
            'temperature': at(hour, 'temperature_2m', i),
            'rain_chance': at(hour, 'precipitation_probability', i),
            'code': h_code,
            'words': h_words,
            'kind': h_kind,
            'day': bool(at(hour, 'is_day', i) if at(hour, 'is_day', i) is not None else 1),
        })

    days = []
    for i, date in enumerate(day.get('time') or []):
        d_code, d_words, d_kind = _sky(at(day, 'weather_code', i))
        days.append({
            'date': date,
            'code': d_code,
            'words': d_words,
            'kind': d_kind,
            'high': at(day, 'temperature_2m_max', i),
            'low': at(day, 'temperature_2m_min', i),
            'rain_chance': at(day, 'precipitation_probability_max', i),
            'precipitation': at(day, 'precipitation_sum', i),
            'sunrise': at(day, 'sunrise', i),
            'sunset': at(day, 'sunset', i),
            'uv_max': at(day, 'uv_index_max', i),
            'wind_max': at(day, 'wind_speed_10m_max', i),
        })

    today = days[0] if days else {}
    return {
        'temperature': cur.get('temperature_2m'),
        'feels_like': cur.get('apparent_temperature'),
        'wind': cur.get('wind_speed_10m'),
        'wind_direction': cur.get('wind_direction_10m'),
        'gusts': cur.get('wind_gusts_10m'),
        'humidity': cur.get('relative_humidity_2m'),
        'pressure': cur.get('pressure_msl'),
        'cloud_cover': cur.get('cloud_cover'),
        'precipitation': cur.get('precipitation'),
        'uv': cur.get('uv_index'),
        'code': code,
        'words': words,
        'kind': kind,
        'day': bool(cur.get('is_day', 1)),
        'high': today.get('high'),
        'low': today.get('low'),
        'rain_chance': today.get('rain_chance'),
        'sunrise': today.get('sunrise'),
        'sunset': today.get('sunset'),
        'time': cur.get('time'),
        'timezone': data.get('timezone') or '',
        'units': {
            'wind': 'mph' if f else 'km/h',
            'precipitation': 'in' if f else 'mm',
        },
        'hours': hours,
        'days': days,
    }


def now() -> dict:
    """{place, now, error}: the weather at the place chosen, at most 10 minutes old. A failed fetch keeps the last
    answer, said to be stale, rather than blanking the top bar."""
    p = place()
    if not p:
        return {'place': None, 'now': None, 'error': ''}
    key = (p['latitude'], p['longitude'], p.get('unit'))
    with _lock:
        if _cache['key'] == key and time.monotonic() - _cache['at'] < TTL:
            return {'place': p, 'now': _cache['data'], 'error': ''}
    try:
        data = _fetch(p)
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        with _lock:
            stale = _cache['data'] if _cache['key'] == key else None
        return {'place': p, 'now': stale, 'error': f"Couldn't reach Open-Meteo: {exc}"}
    with _lock:
        _cache.update(key=key, at=time.monotonic(), data=data)
    return {'place': p, 'now': data, 'error': ''}
