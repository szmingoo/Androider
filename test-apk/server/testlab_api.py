from contextlib import asynccontextmanager, closing, contextmanager
from datetime import date as CalendarDate
from hashlib import pbkdf2_hmac, sha256
from hmac import compare_digest
from pathlib import Path
from secrets import token_bytes, token_urlsafe
from time import time
from typing import Annotated
import os
import sqlite3

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, field_validator


class Login(BaseModel):
    username: str = Field(min_length=1, max_length=40)
    password: str = Field(min_length=1, max_length=40)


class PasswordChange(BaseModel):
    old_password: str = Field(min_length=1, max_length=40)
    new_password: str = Field(min_length=6, max_length=20)


class PlanInput(BaseModel):
    title: str = Field(min_length=1, max_length=50)
    description: str = Field(default='', max_length=500)
    date: CalendarDate

    @field_validator('title', mode='before')
    @classmethod
    def trim_title(cls, value):
        return value.strip() if isinstance(value, str) else value


class DiaryInput(BaseModel):
    body: str = Field(min_length=1, max_length=10000)

    @field_validator('body')
    @classmethod
    def require_content(cls, value: str) -> str:
        if not value.strip():
            raise ValueError('日记内容不能为空')
        return value


class Plan(PlanInput):
    id: int


class Diary(DiaryInput):
    id: int


class Session(BaseModel):
    username: str
    token: str


def password_hash(password: str, salt: bytes) -> bytes:
    return pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 600000)


def token_hash(token: str) -> bytes:
    return sha256(token.encode('utf-8')).digest()


def create_app(db_path: Path, initial_password: str = '123456') -> FastAPI:
    if not 6 <= len(initial_password) <= 40 or not initial_password.strip():
        raise ValueError('TESTLAB_INITIAL_PASSWORD 需为 6 至 40 个字符')

    @contextmanager
    def database(write: bool = False):
        with closing(sqlite3.connect(db_path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys = ON')
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db

    @asynccontextmanager
    async def lifespan(_app):
        db_path.parent.mkdir(parents=True, exist_ok=True)
        with database() as db:
            db.execute('PRAGMA journal_mode = WAL')
            db.executescript('''
                CREATE TABLE IF NOT EXISTS accounts (
                    username TEXT PRIMARY KEY, salt BLOB NOT NULL, password_hash BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash BLOB PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username), expires_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS plans (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL REFERENCES accounts(username),
                    title TEXT NOT NULL, description TEXT NOT NULL, due_date TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS diaries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL REFERENCES accounts(username), body TEXT NOT NULL
                );
            ''')
            if db.execute('SELECT 1 FROM accounts WHERE username = ?', ('test',)).fetchone() is None:
                salt = token_bytes(16)
                db.execute('INSERT OR IGNORE INTO accounts VALUES (?, ?, ?)', ('test', salt, password_hash(initial_password, salt)))
        yield

    app = FastAPI(title='Androider TestLab API', version='1.0.3', lifespan=lifespan)
    auth = HTTPBearer(auto_error=False)
    Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(auth)]

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request, _error):
        return JSONResponse(status_code=422, content={'detail': '请检查提交的参数'})

    def rejected(message: str = '登录已失效，请重新登录') -> HTTPException:
        return HTTPException(401, message, headers={'WWW-Authenticate': 'Bearer'})

    def current_account(db: sqlite3.Connection, credentials: HTTPAuthorizationCredentials | None) -> str:
        if credentials is None or not 1 <= len(credentials.credentials) <= 128:
            raise rejected()
        row = db.execute('SELECT username FROM sessions WHERE token_hash = ? AND expires_at > ?',
                         (token_hash(credentials.credentials), int(time()))).fetchone()
        if row is None:
            raise rejected()
        return row['username']

    @app.get('/health')
    def health():
        return {'status': 'ok'}

    @app.post('/api/v1/auth/login', response_model=Session)
    def login(body: Login, response: Response):
        username = body.username.strip()
        response.headers['Cache-Control'] = 'no-store'
        with database(write=True) as db:
            row = db.execute('SELECT salt, password_hash FROM accounts WHERE username = ?', (username,)).fetchone()
            candidate = password_hash(body.password, row['salt'] if row else b'\0' * 16)
            if not row or not compare_digest(candidate, row['password_hash']):
                raise rejected('账号或密码错误')
            now = int(time())
            db.execute('DELETE FROM sessions WHERE expires_at <= ?', (now,))
            token = token_urlsafe(32)
            db.execute('INSERT INTO sessions VALUES (?, ?, ?)', (token_hash(token), username, now + 86400))
        return Session(username=username, token=token)

    @app.post('/api/v1/auth/logout', status_code=204)
    def logout(credentials: Credentials):
        with database(write=True) as db:
            current_account(db, credentials)
            db.execute('DELETE FROM sessions WHERE token_hash = ?', (token_hash(credentials.credentials),))
        return Response(status_code=204)

    @app.put('/api/v1/auth/password', status_code=204)
    def change_password(body: PasswordChange, credentials: Credentials):
        if not body.new_password.strip() or body.new_password == body.old_password:
            raise HTTPException(422, '新密码不能为空白或与原密码相同')
        with database(write=True) as db:
            username = current_account(db, credentials)
            row = db.execute('SELECT salt, password_hash FROM accounts WHERE username = ?', (username,)).fetchone()
            if not compare_digest(password_hash(body.old_password, row['salt']), row['password_hash']):
                raise HTTPException(400, '原密码错误')
            salt = token_bytes(16)
            db.execute('UPDATE accounts SET salt = ?, password_hash = ? WHERE username = ?',
                       (salt, password_hash(body.new_password, salt), username))
            db.execute('DELETE FROM sessions WHERE username = ?', (username,))
        return Response(status_code=204)

    @app.post('/api/v1/auth/reset', status_code=204)
    def reset(credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            for table in ('plans', 'diaries', 'sessions'):
                db.execute(f'DELETE FROM {table} WHERE username = ?', (username,))
            salt = token_bytes(16)
            db.execute('UPDATE accounts SET salt = ?, password_hash = ? WHERE username = ?',
                       (salt, password_hash(initial_password, salt), username))
        return Response(status_code=204)

    @app.get('/api/v1/plans', response_model=list[Plan])
    def list_plans(credentials: Credentials):
        with database() as db:
            username = current_account(db, credentials)
            return [dict(row) for row in db.execute('SELECT id, title, description, due_date AS date FROM plans WHERE username = ? ORDER BY id DESC', (username,))]

    @app.post('/api/v1/plans', response_model=Plan, status_code=201)
    def create_plan(body: PlanInput, credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            item = db.execute('INSERT INTO plans(username, title, description, due_date) VALUES (?, ?, ?, ?)',
                              (username, body.title, body.description, body.date.isoformat()))
            return Plan(id=item.lastrowid, **body.model_dump())

    @app.put('/api/v1/plans/{item_id}', response_model=Plan)
    def edit_plan(item_id: int, body: PlanInput, credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            item = db.execute('UPDATE plans SET title = ?, description = ?, due_date = ? WHERE id = ? AND username = ?',
                              (body.title, body.description, body.date.isoformat(), item_id, username))
            if item.rowcount != 1:
                raise HTTPException(404, '计划不存在，请刷新列表')
            return Plan(id=item_id, **body.model_dump())

    @app.delete('/api/v1/plans/{item_id}', status_code=204)
    def delete_plan(item_id: int, credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            if db.execute('DELETE FROM plans WHERE id = ? AND username = ?', (item_id, username)).rowcount != 1:
                raise HTTPException(404, '计划不存在，请刷新列表')
        return Response(status_code=204)

    @app.get('/api/v1/diaries', response_model=list[Diary])
    def list_diaries(credentials: Credentials):
        with database() as db:
            username = current_account(db, credentials)
            return [dict(row) for row in db.execute('SELECT id, body FROM diaries WHERE username = ? ORDER BY id DESC', (username,))]

    @app.post('/api/v1/diaries', response_model=Diary, status_code=201)
    def create_diary(body: DiaryInput, credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            item = db.execute('INSERT INTO diaries(username, body) VALUES (?, ?)', (username, body.body))
            return Diary(id=item.lastrowid, body=body.body)

    @app.put('/api/v1/diaries/{item_id}', response_model=Diary)
    def edit_diary(item_id: int, body: DiaryInput, credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            if db.execute('UPDATE diaries SET body = ? WHERE id = ? AND username = ?', (body.body, item_id, username)).rowcount != 1:
                raise HTTPException(404, '日记不存在，请刷新列表')
            return Diary(id=item_id, body=body.body)

    @app.delete('/api/v1/diaries/{item_id}', status_code=204)
    def delete_diary(item_id: int, credentials: Credentials):
        with database(write=True) as db:
            username = current_account(db, credentials)
            if db.execute('DELETE FROM diaries WHERE id = ? AND username = ?', (item_id, username)).rowcount != 1:
                raise HTTPException(404, '日记不存在，请刷新列表')
        return Response(status_code=204)

    return app


app = create_app(Path(os.environ.get('TESTLAB_DB_PATH', Path(__file__).parent / 'data' / 'testlab.sqlite3')),
                 os.environ.get('TESTLAB_INITIAL_PASSWORD', '123456'))
