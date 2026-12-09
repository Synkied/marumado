from datetime import timedelta
from unittest import mock

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from . import monitor, reminders
from .models import Reminder


@override_settings(MARUMADO_TOKEN='test-token')
@mock.patch.object(monitor, 'ensure_started', lambda: None)
class ReminderTests(TestCase):
    def setUp(self):
        self.api = APIClient()
        self.api.credentials(HTTP_AUTHORIZATION='Bearer test-token')

    def test_in_minutes_and_at_a_time(self):
        r = self.api.post('/api/reminders', {'text': ' Tea ', 'in_minutes': 10}, format='json')
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()['text'], 'Tea')
        due = timezone.now() + timedelta(minutes=10)
        self.assertLess(abs(Reminder.objects.get().due_at - due), timedelta(seconds=5))
        r = self.api.post('/api/reminders', {'text': 'Call', 'due_at': '2027-01-02T09:30:00+01:00'}, format='json')
        self.assertEqual(r.status_code, 201)
        self.assertEqual(Reminder.objects.get(text='Call').due_at.isoformat(), '2027-01-02T08:30:00+00:00')

    def test_refuses_what_says_nothing(self):
        self.assertEqual(self.api.post('/api/reminders', {'text': '', 'in_minutes': 10}, format='json').status_code, 400)
        self.assertEqual(self.api.post('/api/reminders', {'text': 'x'}, format='json').status_code, 400)
        self.assertEqual(self.api.post('/api/reminders', {'text': 'x', 'due_at': '2027-01-02T09:30'}, format='json').status_code, 400)
        self.assertEqual(self.api.post('/api/reminders', {'text': 'x', 'in_minutes': 0}, format='json').status_code, 400)

    def test_done_put_off_and_forgotten(self):
        r = Reminder.objects.create(text='Tea', due_at=timezone.now())
        self.api.patch(f'/api/reminders/{r.id}', {'done': True}, format='json')
        r.refresh_from_db()
        self.assertIsNotNone(r.done_at)
        # Putting it off brings it back.
        self.api.patch(f'/api/reminders/{r.id}', {'in_minutes': 30}, format='json')
        r.refresh_from_db()
        self.assertIsNone(r.done_at)
        self.assertGreater(r.due_at, timezone.now() + timedelta(minutes=29))
        self.assertEqual(self.api.delete(f'/api/reminders/{r.id}').status_code, 204)
        self.assertEqual(self.api.delete(f'/api/reminders/{r.id}').status_code, 404)

    def test_done_ones_are_kept_a_day(self):
        Reminder.objects.create(text='old', due_at=timezone.now(), done_at=timezone.now() - timedelta(days=2))
        Reminder.objects.create(text='new', due_at=timezone.now(), done_at=timezone.now())
        self.assertEqual([r['text'] for r in self.api.get('/api/reminders').json()['reminders']], ['new'])

    def test_presets(self):
        self.assertEqual(self.api.get('/api/reminders').json()['presets'], reminders.DEFAULT_PRESETS)
        r = self.api.put('/api/reminders/presets', {'presets': [60, 5, 5, 15]}, format='json')
        self.assertEqual(r.json(), {'presets': [5, 15, 60]})
        self.assertEqual(self.api.get('/api/reminders').json()['presets'], [5, 15, 60])
        for bad in ([], [0], ['10'], list(range(1, 10)), None):
            self.assertEqual(self.api.put('/api/reminders/presets', {'presets': bad}, format='json').status_code, 400, bad)
