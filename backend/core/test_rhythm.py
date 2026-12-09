import json
from datetime import date, datetime, timedelta, timezone
from unittest import mock

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from . import rhythm
from .models import Project, RhythmAgents, RhythmEdit, RhythmHour, RhythmMinute

NOW = datetime(2026, 12, 8, 15, 0, tzinfo=timezone.utc)
PARIS = 'Europe/Paris'  # UTC+1 in December


def at(h, m=0, day=8):
    return datetime(2026, 12, day, h, m, tzinfo=timezone.utc)


def sample(t: datetime, state='active', app='code', title='', cwd='', mic=(), titles=(), music=None):
    return {'t': t.timestamp(), 'state': state, 'app': app, 'title': title, 'cwd': cwd, 'mic': list(mic), 'titles': list(titles),
            'music': music}


def minutes(start: datetime, n: int, **kw):
    return [sample(start + timedelta(minutes=i), **kw) for i in range(n)]


class MatchTests(TestCase):
    def setUp(self):
        self.maru = Project.objects.create(name='marumado', path='/projects/marumado')
        self.api_ = Project.objects.create(name='api', path='/projects/api')

    def one(self, **kw):
        rhythm.ingest([sample(at(14), **kw)], now=NOW)
        return RhythmMinute.objects.get(t=at(14))

    def test_titles_are_matched_and_never_kept(self):
        m = self.one(app='firefox', title='Secret DM with someone — Discord', titles=['Bank statement'])
        self.assertEqual((m.app, m.category, m.call), ('firefox', 'browsing', ''))
        kept = json.dumps(list(RhythmMinute.objects.values()), default=str)
        self.assertNotIn('Secret', kept)
        self.assertNotIn('Bank', kept)

    def test_discord_holding_the_mic_is_a_discord_call(self):
        m = self.one(app='code', mic=['Discord'])
        self.assertEqual(m.call, 'Discord')
        self.assertEqual(m.category, 'code')

    def test_a_browser_call_is_named_by_the_open_windows(self):
        self.assertEqual(self.one(app='firefox', mic=['firefox'], titles=['Chat | Microsoft Teams']).call, 'Teams')
        self.assertEqual(self.one(app='firefox', mic=['firefox'], titles=['Inbox']).call, 'Browser call')

    def test_project_from_a_terminal_folder_or_the_title(self):
        self.assertEqual(self.one(app='kitty', cwd='/projects/marumado/backend').project_id, self.maru.id)
        self.assertIsNone(self.one(app='kitty', cwd='/projects/marumadox').project_id)
        self.assertEqual(self.one(app='code', title='views.py - marumado - Visual Studio Code').project_id, self.maru.id)
        # Short names only count as folders: "api" alone in a title is too common.
        self.assertIsNone(self.one(app='firefox', title='The api docs').project_id)

    def test_a_project_at_the_root_matches_nothing(self):
        Project.objects.create(name='rootfs', path='/')
        self.assertIsNone(self.one(app='kitty', cwd='/home/me').project_id)
        self.assertIsNone(self.one(app='firefox', title='/ anything').project_id)

    def test_rules_are_substrings_not_regular_expressions(self):
        rhythm.save_rules([{'when': 'app', 'pattern': '(a+)+$', 'category': 'games'}])
        self.assertEqual(self.one(app='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab').category, 'other')
        self.assertEqual(self.one(app='x(a+)+$y').category, 'games')

    def test_bad_rules_are_refused(self):
        for bad in ('nope', [{'when': 'shell', 'pattern': 'x', 'category': 'code'}],
                    [{'when': 'app', 'pattern': 'x' * 500, 'category': 'code'}],
                    [{'when': 'app', 'pattern': 'x', 'category': 'nope'}],
                    [{'when': 'app', 'pattern': 'x', 'project': 99999}],
                    [{'when': 'app', 'pattern': 'x'}]):
            with self.assertRaises(ValueError):
                rhythm.save_rules(bad)
        rhythm.save_rules(None)
        self.assertEqual(rhythm.rules(), rhythm.DEFAULT_RULES)


class IngestTests(TestCase):
    def test_samples_outside_the_window_are_dropped(self):
        kept = rhythm.ingest([sample(NOW + timedelta(hours=1)), sample(NOW - timedelta(days=3)), sample(at(14))], now=NOW)
        self.assertEqual(kept, 1)
        self.assertEqual(list(RhythmMinute.objects.values_list('t', flat=True)), [at(14)])

    def test_malformed_samples_are_skipped(self):
        bad = [None, 'x', {'t': 'now', 'state': 'active'}, {'t': at(14).timestamp(), 'state': 'asleep'},
               {'t': True, 'state': 'active'}, {'t': 1e30, 'state': 'active'},
               {'t': at(14).timestamp(), 'state': 'active', 'app': ['x'], 'mic': 'Discord', 'titles': [1, None]}]
        self.assertEqual(rhythm.ingest(bad, now=NOW), 1)
        m = RhythmMinute.objects.get()
        self.assertEqual((m.app, m.call), ('', ''))

    def test_too_many_samples_are_refused(self):
        with self.assertRaises(ValueError):
            rhythm.ingest([sample(at(14))] * (rhythm.MAX_SAMPLES + 1), now=NOW)
        with self.assertRaises(ValueError):
            rhythm.ingest({'samples': []}, now=NOW)

    def test_a_minute_sent_again_replaces_it(self):
        rhythm.ingest([sample(at(14), app='code')], now=NOW)
        rhythm.ingest([sample(at(14, 0) + timedelta(seconds=30), app='kitty')], now=NOW)
        self.assertEqual(list(RhythmMinute.objects.values_list('app', flat=True)), ['kitty'])


class EditTests(TestCase):
    def setUp(self):
        rhythm.ingest(minutes(at(13), 60, app='code'), now=NOW)

    def edit(self, kind, start, end, **kw):
        return rhythm.add_edit({'kind': kind, 'start': rhythm._ms(start), 'end': rhythm._ms(end), **kw}, now=NOW)

    def day(self):
        with mock.patch.object(rhythm, 'datetime', wraps=datetime) as dt:
            dt.now.return_value = NOW
            return rhythm.day('2026-12-08', 'UTC', now=NOW)

    def test_remove_add_relabel_and_undo(self):
        removed = self.edit('remove', at(13, 0), at(13, 10))
        self.edit('add', at(9), at(10), label='Gym', category='other')
        self.edit('relabel', at(13, 30), at(14), category='meeting', call='Teams')
        d = self.day()
        by_t = {m['t']: m for m in d['minutes']}
        self.assertNotIn(rhythm._ms(at(13, 5)), by_t)
        self.assertEqual(by_t[rhythm._ms(at(9, 30))]['app'], 'Gym')
        self.assertEqual(by_t[rhythm._ms(at(13, 45))]['call'], 'Teams')
        self.assertEqual(d['figures']['states']['active'], 50 + 60)
        self.assertEqual(len(d['edits']), 3)
        removed.delete()
        self.assertIn(rhythm._ms(at(13, 5)), {m['t'] for m in self.day()['minutes']})
        self.assertEqual(rhythm.labels(), ['Gym'])

    def test_bad_edits_are_refused(self):
        for kind, start, end, kw in (('nuke', at(13), at(14), {}), ('remove', at(14), at(13), {}),
                                     ('remove', at(13) - timedelta(days=40), at(13) - timedelta(days=39), {}),
                                     ('remove', at(13) - timedelta(days=9), at(13), {}),
                                     ('add', at(13), at(14), {}), ('add', at(13), at(14), {'label': 'x' * 81}),
                                     ('add', at(13), at(14), {'label': 'x', 'project': 12345}),
                                     ('relabel', at(13), at(14), {})):
            with self.assertRaises(ValueError, msg=kind):
                self.edit(kind, start, end, **kw)
        with self.assertRaises(ValueError):
            rhythm.add_edit({'kind': 'remove', 'start': 'soon', 'end': 1}, now=NOW)


class DayTests(TestCase):
    def test_a_late_night_stays_with_the_day_before(self):
        # 21:00-02:00 Paris (20:00-01:00 UTC), then 09:00 Paris: the night belongs to the 7th.
        now = at(10)
        rhythm.ingest(minutes(at(20, day=7), 300) + minutes(at(8), 60), now=now)
        seventh = rhythm.day('2026-12-07', PARIS, now=now)
        eighth = rhythm.day('2026-12-08', PARIS, now=now)
        self.assertEqual(seventh['figures']['states']['active'], 300)
        self.assertTrue(seventh['figures']['late'])
        self.assertEqual(seventh['figures']['last'], rhythm._ms(at(1)))
        self.assertEqual(eighth['figures']['states']['active'], 60)
        self.assertEqual(eighth['figures']['first'], rhythm._ms(at(8)))
        # At 01:30 Paris, still up: "today" is still the 7th.
        self.assertEqual(rhythm.current_day(rhythm.daily._zone(PARIS), at(0, 30)), date(2026, 12, 7))

    def test_a_short_pause_after_midnight_doesnt_end_the_night(self):
        # Up until 01:20 Paris, now 01:30: a ten-minute pause isn't the gap that ends the day yet.
        zone = rhythm.daily._zone(PARIS)
        rhythm.ingest(minutes(at(22, day=7), 141), now=at(0, 30))
        self.assertEqual(rhythm.current_day(zone, at(0, 30)), date(2026, 12, 7))
        seventh = rhythm.day('2026-12-07', PARIS, now=at(0, 30))
        self.assertEqual(seventh['figures']['states']['active'], 141)
        # Three hours later, the night is over: today is the 8th.
        self.assertEqual(rhythm.current_day(zone, at(3, 30)), date(2026, 12, 8))

    def test_focus_blocks_and_agents_vs_you(self):
        maru = Project.objects.create(name='marumado', path='/projects/marumado')
        rhythm.ingest(minutes(at(13), 20, app='kitty', cwd='/projects/marumado')
                      + minutes(at(13, 20), 2, app='discord')
                      + minutes(at(13, 22), 20, app='code')
                      + minutes(at(13, 42), 10, app='code', mic=['Discord']), now=NOW)
        for i in range(30):
            RhythmAgents.objects.create(t=at(13, 40) + timedelta(minutes=i), working=1, waiting=1 if i >= 20 else 0)
        f = rhythm.day('2026-12-08', 'UTC', now=NOW)['figures']
        self.assertEqual(f['focus'], [{'start': rhythm._ms(at(13)), 'end': rhythm._ms(at(13, 42)), 'minutes': 40, 'project': maru.id}])
        self.assertEqual(f['calls'], {'Discord': 10})
        self.assertEqual(f['agents'], {'waiting_here': 0, 'waiting_away': 10, 'working_away': 18})

    def test_today_for_the_top_bar(self):
        self.assertEqual(rhythm.today('UTC', now=NOW), {'enabled': False})
        rhythm.save_settings({'enabled': True})
        rhythm.ingest(minutes(at(13, 30), 60) + minutes(at(14, 30), 29, state='idle') + minutes(at(14, 59), 1, mic=['Discord']), now=NOW)
        t = rhythm.today('UTC', now=NOW)
        self.assertEqual((t['present'], t['first'], t['here'], t['call']), (61, rhythm._ms(at(13, 30)), True, 'Discord'))
        self.assertEqual(t['hours'], [[rhythm._ms(at(13)), 30], [rhythm._ms(at(14)), 31]])
        self.assertNotIn('minutes', t)

    def test_weeks(self):
        rhythm.ingest(minutes(at(13), 30), now=NOW)
        w = rhythm.weeks(2, 'UTC', now=NOW)
        self.assertEqual(len(w['days']), 14)
        today = w['days'][-1]
        self.assertEqual((today['day'], today['hours'][13], today['first']), ('2026-12-08', 30, rhythm._ms(at(13))))


class CompactTests(TestCase):
    def test_old_minutes_become_hours_with_their_edits(self):
        old = NOW - timedelta(days=31)
        rhythm.ingest(minutes(old, 30, app='code'), now=old + timedelta(hours=1))
        rhythm.add_edit({'kind': 'remove', 'start': rhythm._ms(old), 'end': rhythm._ms(old + timedelta(minutes=10))},
                        now=old + timedelta(hours=1))
        RhythmAgents.objects.create(t=old, working=1, waiting=0)
        self.assertEqual(rhythm.compact(now=NOW), 1)
        self.assertFalse(RhythmMinute.objects.exists())
        self.assertFalse(RhythmAgents.objects.exists())
        self.assertFalse(RhythmEdit.objects.exists())
        h = RhythmHour.objects.get()
        self.assertEqual(h.data['states'], {'active': 20})
        self.assertEqual(h.data['agents'], {'working_away': 1})
        d = rhythm.day(old.date().isoformat(), 'UTC', now=NOW)
        self.assertEqual((d['kept'], d['figures']['states']), ('hours', {'active': 20}))


@override_settings(MARUMADO_TOKEN='test-token')
class ApiTests(TestCase):
    def setUp(self):
        self.api = APIClient()
        self.api.credentials(HTTP_AUTHORIZATION='Bearer test-token')

    def test_every_endpoint_needs_the_token(self):
        anon = APIClient()
        for method, url in (('get', '/api/rhythm/day'), ('get', '/api/rhythm/today'), ('get', '/api/rhythm/weeks'), ('get', '/api/rhythm/settings'),
                            ('get', '/api/rhythm/rules'), ('post', '/api/rhythm/samples'), ('post', '/api/rhythm/edits'),
                            ('delete', '/api/rhythm/edits/1'), ('get', '/api/rhythm/music'), ('delete', '/api/rhythm/music')):
            self.assertIn(getattr(anon, method)(url).status_code, (401, 403), url)

    def test_off_until_turned_on(self):
        body = {'samples': [sample(datetime.now(timezone.utc))]}
        self.assertEqual(self.api.post('/api/rhythm/samples', body, format='json').status_code, 409)
        self.assertFalse(RhythmMinute.objects.exists())
        r = self.api.put('/api/rhythm/settings', {'enabled': True}, format='json')
        self.assertTrue(r.json()['enabled'])
        r = self.api.post('/api/rhythm/samples', body, format='json')
        self.assertEqual(r.json(), {'kept': 1})

    def test_settings_are_checked(self):
        for bad in ({'enabled': 'yes'}, {'music': 1}, {'late_hour': 24}, {'break_minutes': -1}, {'idle_minutes': True}):
            self.assertEqual(self.api.put('/api/rhythm/settings', bad, format='json').status_code, 400, bad)

    def test_a_large_body_is_refused_before_it_is_read(self):
        rhythm.save_settings({'enabled': True})
        r = self.api.post('/api/rhythm/samples', data='x', content_type='application/json',
                          CONTENT_LENGTH=str(rhythm_body() + 1))
        self.assertEqual(r.status_code, 413)

    def test_edits_round_trip(self):
        now = datetime.now(timezone.utc)
        r = self.api.post('/api/rhythm/edits', {'kind': 'add', 'label': 'Gym', 'start': rhythm._ms(now - timedelta(hours=2)),
                                                'end': rhythm._ms(now - timedelta(hours=1))}, format='json')
        self.assertEqual(r.status_code, 201)
        self.assertEqual(self.api.delete(f'/api/rhythm/edits/{r.json()["id"]}').status_code, 204)
        self.assertEqual(self.api.delete(f'/api/rhythm/edits/{r.json()["id"]}').status_code, 404)
        self.assertEqual(self.api.get('/api/rhythm/day?date=nope').status_code, 400)
        self.assertEqual(self.api.get('/api/rhythm/weeks?weeks=x').status_code, 400)
        self.assertEqual(self.api.get('/api/rhythm/music?days=x').status_code, 400)
        self.assertEqual(self.api.get('/api/rhythm/music?days=30&tz=UTC').json()['days'], 30)


class MusicTests(TestCase):
    SONG = {'player': 'spotify', 'title': 'Teardrop', 'artist': 'Massive Attack', 'url': ''}

    def test_kept_only_while_turned_on(self):
        rhythm.ingest(minutes(at(13), 3, music=self.SONG), now=NOW)
        self.assertFalse(RhythmMinute.objects.exclude(music='').exists())
        rhythm.save_settings({'music': True})
        rhythm.ingest(minutes(at(13), 3, music=self.SONG), now=NOW)
        m = RhythmMinute.objects.first()
        self.assertEqual((m.music, m.track, m.artist), ('Spotify', 'Teardrop', 'Massive Attack'))

    def test_sources(self):
        self.assertEqual(rhythm.music_source('spotify', '', []), 'Spotify')
        self.assertEqual(rhythm.music_source('firefox.instance_1_42', '', ['Lofi beats - YouTube — Mozilla Firefox']), 'YouTube')
        self.assertEqual(rhythm.music_source('chromium.instance9', 'https://music.youtube.com/watch?v=x', []), 'YouTube Music')
        self.assertEqual(rhythm.music_source('firefox.instance_1_42', '', ['Some page']), 'Firefox')
        self.assertEqual(rhythm.music_source('vlc', '', []), 'Vlc')

    def test_figures_hours_and_forgetting(self):
        rhythm.save_settings({'music': True})
        yt = {'player': 'firefox.instance_1', 'title': 'Live set', 'artist': 'Boiler Room', 'url': ''}
        rhythm.ingest(minutes(at(13), 20, music=self.SONG) + minutes(at(13, 20), 10, state='idle', music=yt, titles=['Live set - YouTube'])
                      + minutes(at(13, 30), 5), now=NOW)
        f = rhythm.day('2026-12-08', 'UTC', now=NOW)['figures']
        self.assertEqual(f['music'], {'Spotify': 20, 'YouTube': 10})
        self.assertEqual(f['artists'], {'Massive Attack': 20, 'Boiler Room': 10})
        self.assertEqual(f['tracks'][0], {'title': 'Teardrop', 'artist': 'Massive Attack', 'source': 'Spotify', 'minutes': 20})
        # Summed by hour: sources and artists stay, tracks go.
        later = NOW + timedelta(days=rhythm.MINUTE_DAYS + 1)
        rhythm.compact(now=later)
        h = RhythmHour.objects.get()
        self.assertEqual((h.data['music'], h.data['artists']), ({'Spotify': 20, 'YouTube': 10}, {'Massive Attack': 20, 'Boiler Room': 10}))
        self.assertNotIn('Teardrop', json.dumps(h.data))
        rhythm.ingest(minutes(later - timedelta(hours=1), 2, music=self.SONG), now=later)
        self.assertEqual(rhythm.forget_music(), 3)
        self.assertFalse(RhythmMinute.objects.exclude(music='', track='', artist='').exists())
        self.assertNotIn('music', RhythmHour.objects.get().data)

    def test_listening(self):
        rhythm.save_settings({'music': True})
        other = {'player': 'spotify', 'title': 'Angel', 'artist': 'Massive Attack', 'url': ''}
        # Teardrop, a pause of 1 min (still one play), Angel, then Teardrop again after a long pause.
        rhythm.ingest(minutes(at(12), 4, music=self.SONG) + minutes(at(12, 5), 2, music=self.SONG)
                      + minutes(at(12, 7), 3, music=other) + minutes(at(14, 56), 4, music=self.SONG), now=NOW)
        rhythm.ingest(minutes(at(20, day=7), 6, music=other), now=NOW)
        out = rhythm.listening(7, 'UTC', now=NOW)
        self.assertEqual(out['total'], 19)
        self.assertEqual(out['sources'], {'Spotify': 19})
        self.assertEqual([(a['name'], a['minutes'], a['tracks'], a['plays']) for a in out['artists']], [('Massive Attack', 19, 2, 4)])
        self.assertEqual([(t['title'], t['minutes'], t['plays']) for t in out['tracks']], [('Teardrop', 10, 2), ('Angel', 9, 2)])
        self.assertEqual([(p['title'], p['minutes']) for p in out['plays']], [('Teardrop', 4), ('Angel', 3), ('Teardrop', 6), ('Angel', 6)])
        self.assertEqual(out['now']['title'], 'Teardrop')
        self.assertEqual([d['minutes'] for d in out['by_day']][-2:], [6, 13])
        self.assertEqual(out['by_hour'][12], 9)
        self.assertEqual(rhythm.listening(1, 'UTC', now=NOW)['total'], 13)
        self.assertIsNone(rhythm.listening(1, 'UTC', now=NOW + timedelta(hours=1))['now'])

    def test_listening_filters(self):
        rhythm.save_settings({'music': True})
        yt = {'player': 'firefox', 'title': 'Lofi', 'artist': 'Chill', 'url': 'https://www.youtube.com/watch?v=x'}
        # Spotify at 12h today (a Tuesday) and on Saturday 5th at 20h; YouTube at 9h today.
        rhythm.ingest(minutes(at(12), 4, music=self.SONG) + minutes(at(9), 3, music=yt), now=NOW)
        rhythm.ingest(minutes(at(20, day=5), 5, music=self.SONG), now=at(21, day=5))
        out = rhythm.listening(7, 'UTC', now=NOW, source='YouTube')
        self.assertEqual((out['total'], out['artist_count']), (3, 1))
        self.assertEqual(out['all_sources'], {'Spotify': 9, 'YouTube': 3})
        self.assertEqual(out['artists'][0]['name'], 'Chill')
        out = rhythm.listening(7, 'UTC', now=NOW, artist='Massive Attack')
        self.assertEqual((out['total'], out['play_count']), (9, 2))
        self.assertEqual(out['artists'][0] | {'last': 0}, {'name': 'Massive Attack', 'minutes': 9, 'tracks': 1, 'plays': 2, 'last': 0})
        out = rhythm.listening(7, 'UTC', now=NOW, day='2026-12-05')
        self.assertEqual(out['total'], 5)
        self.assertEqual([d['minutes'] for d in out['by_day']][-4:], [5, 0, 0, 7])  # the days still show every day
        out = rhythm.listening(7, 'UTC', now=NOW, hours=[9, 10])
        self.assertEqual(out['total'], 3)
        self.assertEqual((out["by_hour"][12], out["by_hour"][9]), (4, 3))  # the hours still show every hour
        self.assertEqual(rhythm.listening(7, 'UTC', now=NOW, week='weekends')['total'], 5)
        self.assertEqual(rhythm.listening(7, 'UTC', now=NOW)['longest']['minutes'], 5)
        for bad in ({'day': '2026-11-01'}, {'day': 'soon'}, {'hours': [24]}, {'week': 'mondays'}):
            with self.assertRaises(ValueError):
                rhythm.listening(7, 'UTC', now=NOW, **bad)

    def test_bad_music_is_dropped(self):
        rhythm.save_settings({'music': True})
        rhythm.ingest([sample(at(13), music='Teardrop'), sample(at(13, 1), music={'title': 'no player'}),
                       sample(at(13, 2), music={'player': 'spotify', 'title': 'x' * 5000, 'artist': ['?']})], now=NOW)
        rows = list(RhythmMinute.objects.values_list('music', 'track', 'artist'))
        self.assertEqual(rows, [('', '', ''), ('', '', ''), ('Spotify', 'x' * 300, '')])


def rhythm_body():
    from . import views
    return views.RHYTHM_BODY
