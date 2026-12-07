from unittest import mock

import httpx
from django.test import TestCase

from . import weather

LYON = {'name': 'Lyon', 'region': 'Auvergne-Rhône-Alpes', 'country': 'France', 'latitude': 45.74906, 'longitude': 4.84789}
NOW = {'temperature': 8.2, 'words': 'Partly cloudy', 'kind': 'partly'}


class WeatherTests(TestCase):
    def setUp(self):
        weather._cache.update(key=None, at=0.0, data=None)

    def test_nothing_until_a_place_is_chosen(self):
        with mock.patch.object(weather, '_fetch') as fetch:
            self.assertEqual(weather.now(), {'place': None, 'now': None, 'error': ''})
        fetch.assert_not_called()

    def test_choose_keeps_the_place_and_its_unit(self):
        weather.choose({**LYON, 'unit': 'f'})
        self.assertEqual(weather.place(), {**LYON, 'latitude': 45.7491, 'longitude': 4.8479, 'unit': 'f'})
        weather.choose({'unit': 'c'})
        self.assertEqual(weather.place()['unit'], 'c')
        self.assertEqual(weather.place()['name'], 'Lyon')

    def test_choose_refuses_what_is_off_the_map(self):
        with self.assertRaises(ValueError):
            weather.choose({**LYON, 'latitude': 120})
        with self.assertRaises(ValueError):
            weather.choose({'unit': 'f'})

    def test_one_fetch_per_ten_minutes(self):
        weather.choose(LYON)
        with mock.patch.object(weather, '_fetch', return_value=NOW) as fetch:
            self.assertEqual(weather.now()['now'], NOW)
            self.assertEqual(weather.now()['now'], NOW)
        self.assertEqual(fetch.call_count, 1)

    def test_a_failed_fetch_keeps_the_last_answer(self):
        weather.choose(LYON)
        with mock.patch.object(weather, '_fetch', return_value=NOW):
            weather.now()
        weather._cache['at'] -= weather.TTL + 1
        with mock.patch.object(weather, '_fetch', side_effect=httpx.ConnectError('down')):
            out = weather.now()
        self.assertEqual(out['now'], NOW)
        self.assertIn("Couldn't reach Open-Meteo", out['error'])

    def test_forget(self):
        weather.choose(LYON)
        weather.forget()
        self.assertIsNone(weather.place())

    def test_fetch_reads_the_next_hours_and_days(self):
        answer = {
            'timezone': 'Europe/Paris',
            'current': {'time': '2026-12-07T14:15', 'temperature_2m': 8.2, 'weather_code': 2, 'is_day': 1, 'relative_humidity_2m': 71},
            'hourly': {
                'time': [f'2026-12-07T{h:02}:00' for h in range(24)] + [f'2026-12-08T{h:02}:00' for h in range(24)],
                'temperature_2m': list(range(48)),
                'precipitation_probability': [10] * 48,
                'weather_code': [61] * 48,
                'is_day': [0] * 48,
            },
            'daily': {
                'time': ['2026-12-07', '2026-12-08'],
                'weather_code': [2, 95],
                'temperature_2m_max': [10, 12],
                'temperature_2m_min': [3, 4],
                'precipitation_probability_max': [20, 80],
                'sunrise': ['2026-12-07T08:05', '2026-12-08T08:06'],
                'sunset': ['2026-12-07T16:55', '2026-12-08T16:55'],
            },
        }
        response = mock.Mock(json=lambda: answer, raise_for_status=lambda: None)
        with mock.patch.object(weather.httpx, 'get', return_value=response) as get:
            out = weather._fetch({**LYON, 'unit': 'f'})
        self.assertEqual(get.call_args.kwargs['params']['wind_speed_unit'], 'mph')
        self.assertEqual((out['words'], out['kind'], out['humidity']), ('Partly cloudy', 'partly', 71))
        self.assertEqual((out['high'], out['low'], out['rain_chance'], out['sunset']), (10, 3, 20, '2026-12-07T16:55'))
        self.assertEqual(len(out['hours']), 24)
        self.assertEqual(out['hours'][0]['time'], '2026-12-07T14:00')
        self.assertEqual(out['hours'][0]['kind'], 'rain')
        self.assertFalse(out['hours'][0]['day'])
        self.assertEqual([d['kind'] for d in out['days']], ['partly', 'storm'])
        self.assertIsNone(out['days'][1]['uv_max'])
        self.assertEqual(out['units']['wind'], 'mph')
