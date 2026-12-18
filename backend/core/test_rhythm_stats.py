import json
from datetime import date, datetime, timedelta, timezone
from unittest import mock

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from . import daily, rhythm, rhythm_stats
from .models import Project, RhythmAgents, RhythmDay, RhythmMinute, Task, TaskEvent
from .test_rhythm import NOW, PARIS, at, minutes


def agents(start: datetime, waiting: list[int], working: int = 0):
    RhythmAgents.objects.bulk_create(RhythmAgents(t=start + timedelta(minutes=i), working=working, waiting=w) for i, w in enumerate(waiting))


def report(days=1, tz='UTC', now=NOW):
    return rhythm_stats.report(days, tz, now)


class OrderTests(TestCase):
    """What the order of a day's minutes says."""

    def setUp(self):
        self.maru = Project.objects.create(name='marumado', path='/projects/marumado')
        self.other = Project.objects.create(name='other', path='/projects/other')

    def test_nothing_recorded(self):
        r = report(0)
        self.assertEqual((r['recorded'], r['present'], r['records'], r['music'], r['since']), (0, 0, [], None, None))

    def test_changes_and_looks(self):
        # kitty 5, firefox 1 (a look), kitty 4, then nothing for an hour, then firefox 5 (a new sitting, no change).
        rhythm.ingest(minutes(at(9), 5, app='kitty') + minutes(at(9, 5), 1, app='firefox') + minutes(at(9, 6), 4, app='kitty')
                      + minutes(at(11), 5, app='firefox'), now=NOW)
        c = report()['changes']
        self.assertEqual((c['apps'], c['stretch'], c['stretch_long']), (2, 4.5, 5))
        self.assertEqual(c['moves'][0], {'from': 'kitty', 'to': 'firefox', 'times': 1, 'back': 1, 'share': 1})
        self.assertEqual(c['moves'][1]['back'], 0)

    def test_projects_change_within_a_sitting_only(self):
        rhythm.ingest(minutes(at(9), 5, app='kitty', cwd='/projects/marumado') + minutes(at(9, 5), 2, app='firefox')
                      + minutes(at(9, 7), 5, app='kitty', cwd='/projects/other') + minutes(at(12), 5, app='kitty', cwd='/projects/marumado'), now=NOW)
        self.assertEqual(report()['changes']['projects'], 1)

    def test_back_to_work_after_a_call(self):
        rhythm.ingest(minutes(at(9), 10, app='kitty') + minutes(at(9, 10), 20, app='discord', mic=['discord'])
                      + minutes(at(9, 30), 6, app='firefox') + minutes(at(9, 36), 5, app='kitty'), now=NOW)
        r = report()['recovery']
        self.assertEqual((r['call']['n'], r['call']['median'], r['chat']['n']), (1, 6, 0))

    def test_a_chat_that_interrupts_nothing_is_not_counted(self):
        rhythm.ingest(minutes(at(9), 10, app='discord') + minutes(at(9, 10), 5, app='kitty'), now=NOW)
        self.assertEqual(report()['recovery']['chat']['n'], 0)

    def test_work_that_never_resumed_is_lost(self):
        rhythm.ingest(minutes(at(9), 10, app='kitty') + minutes(at(9, 10), 5, app='discord') + minutes(at(14), 5, app='kitty'), now=NOW)
        self.assertEqual((report()['recovery']['chat']['n'], report()['recovery']['chat']['lost']), (0, 1))

    def test_what_focus_ended_on_and_when_it_was(self):
        rhythm.ingest(minutes(at(9), 30, app='kitty') + minutes(at(9, 30), 10, app='kitty', mic=['discord'])
                      + minutes(at(10), 40, app='kitty', cwd='/projects/marumado') + minutes(at(10, 40), 30, app='kitty', cwd='/projects/other')
                      + minutes(at(14, 30), 30, app='kitty'), now=NOW)
        r = report(tz=PARIS)
        # The last one may still be going.
        self.assertEqual(r['focus']['ends'], {'call': 1, 'project': 1, 'away': 1})
        self.assertEqual((r['focus']['blocks'], r['focus']['minutes']), (4, 130))
        self.assertEqual((r['hours']['focus'][10], r['hours']['focus'][11]), (30, 60))  # 9 UTC is 10 in Paris
        self.assertEqual(r['hours']['here'][10], 40)

    def test_habits_streaks_and_records(self):
        for day, start in ((2, 9), (3, 8), (4, 9), (7, 9), (8, 10)):  # Wed, Thu, Fri, Mon, Tue
            rhythm.ingest(minutes(at(start, 0, day), 60, app='kitty'), now=at(20, 0, day))
        rhythm.ingest(minutes(at(10, 0, 5), 60, app='firefox'), now=at(20, 0, 5))  # Saturday, no focus
        r = report(0)
        self.assertEqual((r['start'], r['recorded'], r['since']), ('2026-12-02', 6, '2026-12-02'))
        self.assertEqual(r['habits']['weekdays'], {'days': 5, 'start': {'median': 540, 'spread': 0}, 'end': {'median': 600, 'spread': 0}, 'present': 60})
        self.assertEqual(r['habits']['weekends']['days'], 1)
        self.assertEqual(r['habits']['overnight']['median'], 24 * 60)
        self.assertEqual(r['focus']['streak'], {'now': 2, 'best': 3})
        records = {x['kind']: x for x in r['records']}
        self.assertEqual((records['latest']['day'], records['latest']['value']), ('2026-12-05', 660))
        self.assertNotIn('agents_peak', records)


class AgentTests(TestCase):
    def test_agent_hours_and_estimated_waits(self):
        rhythm.ingest(minutes(at(9), 30, app='kitty'), now=NOW)
        # One asks at 9:05 (you're here) for 4 min; at 9:40 (away) two ask, one is seen at 9:50, the other at 10:10.
        agents(at(9), [0] * 5 + [1] * 4 + [0] * 31 + [2] * 10 + [1] * 20 + [0] * 5, working=2)
        r = report()
        self.assertEqual(r['agents'], {'minutes': 150, 'any': 75, 'away': 90, 'peak': 2})
        self.assertEqual(r['waits'], {'here': {'n': 1, 'median': 4, 'p90': 4}, 'away': {'n': 2, 'median': 20, 'p90': 30}})

    def test_a_wait_runs_past_its_day_and_a_hole_ends_it(self):
        rhythm.ingest(minutes(at(22, 0, 7), 5, app='kitty'), now=at(23, 0, 7))
        agents(at(23, 0, 7), [1] * 600 + [0] * 3)
        self.assertEqual(report(2)['waits']['away'], {'n': 0, 'median': None, 'p90': None})
        RhythmAgents.objects.create(t=at(22, 59, 7), waiting=0)  # now it is known when it began
        self.assertEqual(report(2)['waits']['away']['median'], 600)
        RhythmAgents.objects.filter(t__gte=at(2), t__lt=at(3)).delete()  # Marumado was down
        self.assertEqual(report(2)['waits']['away']['n'], 0)

    def test_tasks_say_when_you_acted(self):
        rhythm.ingest(minutes(at(9), 30, app='kitty'), now=NOW)
        task = Task.objects.create(title='x')

        def event(m, kind, state='', text=''):
            e = TaskEvent.objects.create(task=task, kind=kind, state=state, text=text)
            TaskEvent.objects.filter(pk=e.pk).update(at=at(9, m))

        event(1, 'state', 'working')
        event(5, 'state', 'blocked')
        event(8, 'state', 'working')  # answered in 3
        event(40, 'state', 'done', 'Finished its turn')
        event(41, 'feedback', text='Sent back by the check')  # not you
        event(45, 'state', 'done', 'Finished its turn')
        event(57, 'done')  # 12, asked while away
        t = report()['tasks']
        self.assertEqual((t['blocked_here'], t['review_away']), ({'n': 1, 'median': 3.0, 'p90': 3.0}, {'n': 1, 'median': 12.0, 'p90': 12.0}))
        self.assertEqual((t['blocked_away']['n'], t['review_here']['n']), (0, 0))

    def test_spending_splits_by_the_hour(self):
        rhythm.ingest(minutes(at(9), 30, app='kitty'), now=NOW)
        agents(at(9), [0] * 120)
        used = {'2026-12-08T09': [1000, 2.0], '2026-12-08T10': [500, 1.0], '2026-12-08T07': [9, 9.0], '2026-12-01T10': [9, 9.0]}
        with mock.patch.object(daily, 'by_hour', return_value=(used, [], ['vm'])):
            s = rhythm_stats.spending(30, 'UTC', NOW)
        self.assertEqual((s['tokens'], s['cost'], s['away_tokens'], s['away_cost'], s['left_out']), (1500, 3.0, 1000, 2.0, ['vm']))


class MusicStatsTests(TestCase):
    def test_focus_with_and_without_and_skips(self):
        rhythm.save_settings({'music': True})
        song = lambda title, artist: {'player': 'spotify', 'title': title, 'artist': artist, 'url': ''}
        rhythm.ingest(minutes(at(9), 1, app='kitty', music=song('Skipped', 'A')) + minutes(at(9, 1), 39, app='kitty', music=song('Teardrop', 'Massive Attack'))
                      + minutes(at(9, 40), 20, app='firefox') + minutes(at(10), 2, app='firefox', music=song('Teardrop', 'Massive Attack')), now=NOW)
        m = report()['music']
        self.assertEqual((m['with'], m['without'], m['focus_with'], m['focus_without']), (42, 20, 40, 0))
        self.assertEqual((m['plays'], m['skips'], m['named'], m['different']), (3, 1, 3, 2))
        self.assertEqual(m['artists'], [{'name': 'Massive Attack', 'minutes': 41, 'focus': 39}])


class KeepTests(TestCase):
    def test_days_read_the_same_once_their_minutes_are_gone(self):
        rhythm.remember_zone(PARIS)
        rhythm.save_settings({'music': True})
        song = {'player': 'spotify', 'title': 'Teardrop', 'artist': 'Massive Attack', 'url': ''}
        # A late night: the 7th runs on until 1:30 on the 8th, in Paris.
        rhythm.ingest(minutes(at(22, 0, 7), 150, app='kitty', music=song) + minutes(at(9), 60, app='kitty'), now=NOW)
        agents(at(22, 0, 7), [0, 1, 1, 0], working=3)
        before = report(0, PARIS)
        later = NOW
        while later < NOW + timedelta(days=33):  # as it runs, every few hours
            later += timedelta(hours=7)
            rhythm.compact(now=later)
        self.assertFalse(RhythmMinute.objects.exists())
        self.assertEqual(list(RhythmDay.objects.values_list('day', flat=True)), [date(2026, 12, 7), date(2026, 12, 8)])
        after = report(0, PARIS, later)
        for k in ('days', 'hours', 'changes', 'agents', 'waits', 'records', 'recovery', 'present'):
            self.assertEqual(after[k], before[k], k)
        self.assertEqual(after['focus']['minutes'], 210)
        self.assertNotIn('Teardrop', json.dumps(list(RhythmDay.objects.values_list('data', flat=True))))
        self.assertEqual(after['music']['focus_with'], 150)
        rhythm.forget_music()
        self.assertNotIn('Massive', json.dumps(list(RhythmDay.objects.values_list('data', flat=True))))
        self.assertIsNone(report(0, PARIS, later)['music'])

    def test_nothing_is_dropped_when_a_day_cannot_be_stored(self):
        old = NOW - timedelta(days=31)
        rhythm.ingest(minutes(old, 5), now=old + timedelta(hours=1))
        with mock.patch.object(rhythm_stats, 'facts', side_effect=RuntimeError), self.assertRaises(RuntimeError):
            rhythm.compact(now=NOW)
        self.assertEqual(RhythmMinute.objects.count(), 5)

    def test_only_real_zones_are_remembered(self):
        rhythm.remember_zone('Nowhere/Land')
        self.assertEqual(rhythm.time_zone(), '')
        rhythm.remember_zone(PARIS)
        self.assertEqual(rhythm.time_zone(), PARIS)


@override_settings(MARUMADO_TOKEN='test-token')
class ApiTests(TestCase):
    def test_endpoints(self):
        for url in ('/api/rhythm/stats', '/api/rhythm/stats/usage'):
            self.assertIn(APIClient().get(url).status_code, (401, 403))
            api = APIClient()
            api.credentials(HTTP_AUTHORIZATION='Bearer test-token')
            with mock.patch.object(daily, 'by_hour', return_value=({}, [], [])):
                self.assertEqual(api.get(f'{url}?days=x').status_code, 400)
                self.assertEqual(api.get(f'{url}?days=0&tz=Europe/Paris').status_code, 200)
