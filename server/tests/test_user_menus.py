"""用户菜单独立于板块授权，登录、会话刷新和管理员列表应看到同一份配置。"""
from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import bcrypt
import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.core import users
from app.core.menus import MENU_KEYS


def test_menu_keys_follow_nav_registry():
    src = (Path(__file__).resolve().parents[2] / "client/src/lib/navRegistry.ts").read_text(encoding="utf-8")
    boards = src.split("export const BOARDS", 1)[1].split("\n]", 1)[0]
    extra = src.split("export const EXTRA_MENUS", 1)[1].split("\n]", 1)[0]
    keys = re.findall(r'\bkey:\s*"([^"]+)"', extra)
    for entry in re.findall(r"^  \{(.*?)^  \},?", boards, re.M | re.S):
        if re.search(r"\bready:\s*false", entry):
            continue
        route = re.search(r'\bpath:\s*"/([^"]+)"', entry) or re.search(r'\bto:\s*"/([^"?]+)', entry)
        assert route, entry
        keys.append(route.group(1))
    assert sorted(keys) == sorted(MENU_KEYS)


@pytest.fixture
def db(tmp_path, monkeypatch):
    path = tmp_path / "users.sqlite3"
    monkeypatch.setattr(users, "_DB", path)
    return path


def test_migrate_existing_users_and_keep_explicit_empty_menus(db):
    with sqlite3.connect(db) as conn:
        conn.execute("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, permissions TEXT)")
        conn.execute("INSERT INTO users VALUES (1, ?, ?)", ("old@example.org", '["listing"]'))
    users.init_db()
    assert users.get_by_id(1)["menu_keys"] == ["console", "workspace"]
    users.set_menu_keys(1, [])
    users.init_db()
    user = users.get_by_id(1)
    assert user["menu_keys"] == []
    assert user["permissions"] == ["listing"]
    with sqlite3.connect(db) as conn:
        conn.execute("UPDATE users SET menu_keys='broken'")
    assert users.get_by_id(1)["menu_keys"] == ["console", "workspace"]


def test_menu_configuration_is_per_user_and_does_not_grant_api_access(db, monkeypatch):
    from app.core import hub_settings, security
    from app.routers import auth

    users.init_db()
    admin_hash = bcrypt.hashpw(b"test-admin", bcrypt.gensalt(rounds=4)).decode()
    monkeypatch.setattr(hub_settings, "get", lambda key: admin_hash if key == "password_hash" else None)
    app = FastAPI()
    app.include_router(auth.router, prefix="/auth")

    @app.get("/terminal-check", dependencies=[Depends(security.require_module("terminal"))])
    def check():
        return {"ok": True}

    with TestClient(app) as admin, TestClient(app) as member:
        account = {"username": "user@example.org", "password": "test-member"}
        uid = users.create_user(account["username"], account["password"])["id"]
        users.set_status(uid, "active")
        other = users.create_user("other@example.org", "test-member")["id"]
        url = f"/auth/admin/users/{uid}/menus"
        assert member.post(url, json={"menu_keys": []}).status_code == 401
        defaults = ["console", "workspace"]
        assert member.post("/auth/login", json=account).json()["menu_keys"] == defaults
        assert member.get("/auth/me").json()["menu_keys"] == defaults
        assert member.post(url, json={"menu_keys": []}).status_code == 403

        login = admin.post("/auth/login", json={"username": auth.settings.admin_user, "password": "test-admin"})
        assert login.json()["menu_keys"] == list(MENU_KEYS)
        assert admin.get("/auth/me").json()["menu_keys"] == list(MENU_KEYS)
        assert admin.get("/auth/admin/permissions-catalog").json()["default_menu_keys"] == defaults
        assert admin.post(url, json={}).status_code == 422
        assert admin.post(url, json={"menu_keys": ["bogus"]}).status_code == 400
        assert member.get("/auth/me").json()["menu_keys"] == defaults

        saved = admin.post(url, json={"menu_keys": ["terminal", "terminal", "manual"]})
        assert saved.json() == {"ok": True, "menu_keys": ["terminal", "manual"]}
        rows = {u["id"]: u for u in admin.get("/auth/admin/users").json()}
        assert rows[uid]["menu_keys"] == ["terminal", "manual"]
        assert rows[other]["menu_keys"] == defaults
        assert "password_hash" not in rows[uid]
        assert member.get("/auth/me").json()["menu_keys"] == ["terminal", "manual"]
        assert member.get("/terminal-check").status_code == 403

        users.set_permissions(uid, "测试", ["terminal"])
        assert member.get("/auth/me").json()["menu_keys"] == ["terminal", "manual"]
        assert admin.post(url, json={"menu_keys": []}).json()["menu_keys"] == []
        assert member.get("/auth/me").json()["menu_keys"] == []
        assert member.post("/auth/login", json=account).json()["menu_keys"] == []
        assert member.get("/terminal-check").status_code == 200
