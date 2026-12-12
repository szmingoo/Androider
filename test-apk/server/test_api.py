from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fastapi.testclient import TestClient

from testlab_api import create_app


class TestLabApiTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.database = Path(directory) / 'testlab.sqlite3'

    def login(self, client, password='123456'):
        response = client.post('/api/v1/auth/login', json={'username': 'test', 'password': password})
        self.assertEqual(response.status_code, 200)
        return {'Authorization': 'Bearer ' + response.json()['token']}

    def test_plan_and_diary_crud_require_session(self):
        with TestClient(create_app(self.database)) as client:
            self.assertEqual(client.get('/api/v1/plans').status_code, 401)
            self.assertEqual(client.get('/api/v1/diaries').status_code, 401)
            self.assertEqual(client.post('/api/v1/auth/login', json={'username': 'test', 'password': 'wrong'}).status_code, 401)
            headers = self.login(client)
            for route, initial, edit in (
                ('plans', {'title': 'First', 'date': '2026-11-29'}, {'title': 'Changed', 'date': '2026-11-30'}),
                ('diaries', {'body': 'First\nSecond line'}, {'body': 'Edited\nFull text'}),
            ):
                collection = f'/api/v1/{route}'
                created = client.post(collection, json=initial, headers=headers)
                self.assertEqual(created.status_code, 201)
                item = created.json()
                self.assertEqual(client.get(collection, headers=headers).json(), [item])
                item_url = f'{collection}/{item["id"]}'
                updated = client.put(item_url, json=edit, headers=headers)
                self.assertEqual(updated.status_code, 200)
                self.assertEqual(client.get(collection, headers=headers).json(), [updated.json()])
                self.assertEqual(client.delete(item_url, headers=headers).status_code, 204)
                self.assertEqual(client.delete(item_url, headers=headers).status_code, 404)
                self.assertEqual(client.get(collection, headers=headers).json(), [])
            self.assertEqual(client.post('/api/v1/plans', json={'title': '   ', 'date': '2026-99-99'}, headers=headers).status_code, 422)
            self.assertEqual(client.post('/api/v1/diaries', json={'body': '   '}, headers=headers).status_code, 422)
            self.assertEqual(client.post('/api/v1/auth/logout', headers=headers).status_code, 204)
            self.assertEqual(client.get('/api/v1/plans', headers=headers).status_code, 401)

    def test_password_and_data_persist_and_reset_revokes_sessions(self):
        with TestClient(create_app(self.database)) as client:
            first = self.login(client)
            second = self.login(client)
            saved = client.post('/api/v1/diaries', json={'body': 'Persisted'}, headers=first).json()
            change = client.put('/api/v1/auth/password', json={'old_password': '123456', 'new_password': 'changed-pass'}, headers=first)
            self.assertEqual(change.status_code, 204)
            self.assertEqual(client.get('/api/v1/diaries', headers=second).status_code, 401)
        with TestClient(create_app(self.database)) as client:
            headers = self.login(client, 'changed-pass')
            self.assertEqual(client.get('/api/v1/diaries', headers=headers).json(), [saved])
            self.assertEqual(client.post('/api/v1/auth/reset', headers=headers).status_code, 204)
            self.assertEqual(client.get('/api/v1/diaries', headers=headers).status_code, 401)
            restored = self.login(client)
            self.assertEqual(client.get('/api/v1/diaries', headers=restored).json(), [])
