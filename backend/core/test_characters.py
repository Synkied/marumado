from unittest import mock

from django.db import DatabaseError
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from . import characters, herdr, monitor
from .models import Character, Project
from .tests import agents


@override_settings(MARUMADO_TOKEN='test-token')
@mock.patch.object(monitor, 'ensure_started', lambda: None)
class CharacterTests(TestCase):
    def setUp(self):
        self.api = APIClient()
        self.api.credentials(HTTP_AUTHORIZATION='Bearer test-token')
        self.one = Project.objects.create(name='one', path='/one')
        self.two = Project.objects.create(name='two', path='/two')

    def listed(self, *panes, down=()):
        """Who each pane is: {pane: name}. A pane is (id, folder), its kind (claude) and its source (0) if given."""
        rows = [(*p, *('claude', 0)[len(p) - 2:]) for p in panes]
        data = agents(*[(pane, '', kind, 'idle', '', source) for pane, _, kind, source in rows], down=down)
        for a in data['agents']:
            a['cwd'] = next(cwd for pane, cwd, _, source in rows if (pane, source) == (a['pane_id'], a['source']))
        with mock.patch.object(herdr, 'agents', return_value=data):
            got = self.api.get('/api/agents').json()['agents']
        return {a['pane_id']: a['character'] and a['character']['name'] for a in got}

    def change(self, pane, **body):
        return self.api.patch(f'/api/agents/{pane}/character', body, format='json')

    def test_a_project_keeps_its_agents_character_from_one_session_to_the_next(self):
        first = self.listed(('w1:p1', '/one'), ('w2:p1', '/two'))
        self.assertEqual(first, {'w1:p1': 'Ramon', 'w2:p1': 'Donna'})
        self.listed()
        self.assertEqual(self.listed(('w7:p3', '/two')), {'w7:p3': 'Donna'}, 'another pane, the same character')

    def test_agents_side_by_side_in_a_project_are_told_apart(self):
        both = self.listed(('w1:p1', '/one'), ('w1:p2', '/one'))
        self.assertEqual(len(set(both.values())), 2)
        self.assertEqual(self.listed(('w1:p2', '/one'), ('w1:p3', '/one')), {'w1:p2': both['w1:p2'], 'w1:p3': both['w1:p1']},
                         'the newcomer takes the place of the one that left')

    def test_an_agent_keeps_its_character_where_it_moves(self):
        self.listed(('w1:p1', '/one'))
        self.assertEqual(self.listed(('w1:p1', '/tmp')), {'w1:p1': 'Ramon'})
        self.assertEqual(Character.objects.count(), 1)

    def test_an_agent_started_again_in_its_pane_is_the_same(self):
        both = self.listed(('w1:p1', '/one'), ('w1:p2', '/one'))
        self.assertEqual(self.listed(('w1:p1', '/one', 'terminal'), ('w1:p2', '/one', 'terminal')), {'w1:p1': None, 'w1:p2': None})
        self.assertEqual(self.listed(('w1:p2', '/one')), {'w1:p2': both['w1:p2']})

    def test_a_source_that_drops_keeps_its_characters(self):
        self.listed(('w1:p1', '/one', 'claude', 3))
        self.assertEqual(self.listed(('w1:p1', '/one'), down=(3,)), {'w1:p1': 'Donna'}, 'Ramon is still at work over there')

    def test_renaming_is_remembered_by_the_project(self):
        self.listed(('w1:p1', '/one'))
        self.assertEqual(self.change('w1:p1', name='  Chef  Noodle ').json(), {'look': 'ramen', 'name': 'Chef Noodle'})
        self.listed()
        self.assertEqual(self.listed(('w9:p9', '/one')), {'w9:p9': 'Chef Noodle'})
        self.assertEqual(self.change('w9:p9', look='v60').json(), {'look': 'v60', 'name': 'Chef Noodle'}, 'a given name stays')
        self.assertEqual(self.change('w9:p9', name='').json(), {'look': 'v60', 'name': 'Kona'})

    def test_what_cannot_be_changed_is_refused(self):
        self.listed(('w1:p1', '/one'))
        self.assertEqual(self.change('w1:p1', look='dragon').status_code, 400)
        self.assertEqual(self.change('w1:p1', name='x' * 41).status_code, 400)
        self.assertEqual(self.change('w1:p1', name=['x']).status_code, 400)
        self.assertEqual(self.change('w5:p1', name='Nobody').status_code, 404)

    def test_folders_without_a_project_give_their_characters_back_once_all_are_taken(self):
        for i in range(len(characters.LOOKS) + 10):
            self.listed((f'w{i}:p1', f'/tmp/{i}'))
        self.assertEqual(Character.objects.count(), len(characters.LOOKS))
        self.assertEqual(len(set(Character.objects.values_list('look', flat=True))), len(characters.LOOKS))

    def test_agents_are_still_listed_when_characters_cannot_be_saved(self):
        with mock.patch.object(characters, '_give', side_effect=DatabaseError('locked')):
            self.assertEqual(self.listed(('w1:p1', '/one')), {'w1:p1': None})
