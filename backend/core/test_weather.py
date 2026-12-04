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
