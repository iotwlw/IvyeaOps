"""个人素材和提示词经过真实会话、路由和 SQLite 的读写与隔离。"""
from __future__ import annotations

import io
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core import security, users
from app.services import library
from app.services.capabilities import registry

PROMPTS = "/api/library/prompts"
ASSETS = "/api/library/assets"
PROMPT = {"title": "商品主图", "category": "图片", "content": "  描述商品\n保持外观一致。\n"}


@pytest.fixture()
def client(tmp_path, monkeypatch):
    from app.main import app

    monkeypatch.setattr(library.settings, "data_dir", tmp_path)
    monkeypatch.setattr(users, "get_by_id", lambda uid: {
        "id": uid, "email": f"{uid}@example.com", "menu_keys": [],
        "status": "suspended" if uid == 9 else "active",
    })
    # 不启动应用里的常驻任务。真实签名 cookie 由请求依赖解析，账号表使用桩。
    c = TestClient(app, headers={"Origin": next(iter(app.state.allowed_origins), "http://testserver")})
    _login(c, 1)
    yield c
    c.close()


def _login(client, uid):
    role = "admin" if uid == security.ADMIN_ID else "user"
    client.cookies.set(security.settings.session_cookie_name, security.issue_session(uid, role))


def _upload(client, name="商品资料.txt", data=b"product"):
    return client.post(ASSETS, files={"file": (name, data, "text/html")}, data={"category": "  商品  "})


def test_no_anonymous_or_suspended_access_and_no_agent_discovery(client):
    client.cookies.clear()
    assert client.get(PROMPTS).status_code == 401
    assert _upload(client).status_code == 401
    _login(client, 9)
    assert client.get(ASSETS).status_code == 403
    assert client.post(PROMPTS, json=PROMPT).status_code == 403
    assert not any(route.path.startswith("/api/library/") for _, route, _ in registry.business_routes(client.app))


def test_prompt_crud_preserves_format_and_limits(client, monkeypatch):
    monkeypatch.setattr(library, "MAX_PROMPTS", 1)
    for field, value in [("title", "  "), ("title", "x" * 121), ("content", "\t"),
                         ("content", "x" * 20001), ("category", "x" * 41)]:
        assert client.post(PROMPTS, json={**PROMPT, field: value}).status_code == 400
    first = client.post(PROMPTS, json=PROMPT).json()
    assert first["content"] == PROMPT["content"]
    assert "owner" not in first
    assert client.post(PROMPTS, json=PROMPT).status_code == 409
    url = PROMPTS + "/" + first["id"]
    edited = client.put(url, json={**PROMPT, "title": "  产品图 ", "category": ""}).json()
    assert edited["title"] == "产品图" and edited["category"] == ""
    assert edited["updated_at"] >= first["updated_at"] > 0
    assert client.get(PROMPTS).json()["items"] == [edited]
    assert client.delete(url).status_code == 204
    assert client.get(PROMPTS).json()["items"] == []
    assert client.put(url, json=PROMPT).status_code == 404


@pytest.mark.parametrize("other", [2, security.ADMIN_ID])
def test_other_accounts_cannot_read_overwrite_or_delete(client, other):
    prompt = client.post(PROMPTS, json={**PROMPT, "owner": str(other)}).json()
    asset = _upload(client).json()
    p, a = PROMPTS + "/" + prompt["id"], ASSETS + "/" + asset["id"]
    _login(client, other)
    assert client.get(PROMPTS).json()["items"] == client.get(ASSETS).json()["items"] == []
    assert client.put(p, json=PROMPT).status_code == 404
    assert client.delete(p).status_code == 404
    assert client.get(a + "/download").status_code == 404
    assert client.get(a + "/preview").status_code == 404
    assert client.put(a, json={"name": "无权限.txt"}).status_code == 404
    assert client.delete(a).status_code == 404
    _login(client, 1)
    assert client.get(PROMPTS).json()["items"] == [prompt]
    assert client.get(ASSETS).json()["items"] == [asset]


def test_asset_download_rename_and_delete(client):
    asset = _upload(client).json()
    assert asset["category"] == "商品" and asset["mime"] == "text/plain"
    assert asset["size"] == len(b"product") and "owner" not in asset
    url = ASSETS + "/" + asset["id"]
    assert client.get(url + "/preview").status_code == 415
    for name in ("文件.pdf", "路径/文件.txt", "..\\文件.txt", "NUL.txt", "换\n行.txt", "x" * 177 + ".txt"):
        assert client.put(url, json={"name": name}).status_code == 400
    name = "新 名称.txt"
    updated = client.put(url, json={"name": name, "category": "资料"}).json()
    assert updated["name"] == name and updated["category"] == "资料"
    assert client.get(ASSETS).json()["items"] == [updated]
    download = client.get(url + "/download")
    assert download.content == b"product"
    assert download.headers["content-disposition"] == "attachment; filename*=UTF-8''" + quote(name)
    assert download.headers["x-content-type-options"] == "nosniff"
    assert "no-store" in download.headers["cache-control"]
    assert client.delete(url).status_code == 204
    assert client.get(url + "/download").status_code == 404
    assert client.get(ASSETS).json()["items"] == []


def test_preview_only_decoded_images_preserving_original(client):
    assert _upload(client, "假图.png", b"<html>not an image</html>").status_code == 400
    image = io.BytesIO()
    Image.new("RGB", (1024, 512), "red").save(image, format="JPEG")
    data = image.getvalue()
    assert _upload(client, "错扩展名.png", data).status_code == 400
    asset = _upload(client, "主图.JPG", data).json()
    assert asset["mime"] == "image/jpeg"
    url = ASSETS + "/" + asset["id"]
    preview = client.get(url + "/preview")
    assert preview.headers["content-type"] == "image/png"
    assert preview.headers["content-disposition"] == "inline"
    assert Image.open(io.BytesIO(preview.content)).size == (768, 384)
    assert client.get(url + "/download").content == data


def test_file_and_account_limits(client, monkeypatch):
    monkeypatch.setattr(library, "MAX_BYTES", 8)
    monkeypatch.setattr(library, "QUOTA_BYTES", 10)
    monkeypatch.setattr(library, "MAX_ASSETS", 2)
    rules = client.get(ASSETS).json()
    assert rules["max_bytes"] == 8 and rules["quota_bytes"] == 10 and rules["max_items"] == 2
    assert ".png" in rules["extensions"] and ".svg" not in rules["extensions"]
    assert _upload(client, "../name.txt").status_code == 400
    assert _upload(client, "test.svg").status_code == 415
    assert _upload(client, data=b"").status_code == 400
    assert _upload(client, data=b"123456789").status_code == 413
    first = _upload(client, data=b"12345678").json()
    assert _upload(client, data=b"456").status_code == 409
    second = _upload(client, data=b"4").json()
    assert first["id"] != second["id"]
    assert _upload(client, data=b"1").status_code == 409
    _login(client, 2)
    assert _upload(client).status_code == 200
    _login(client, 1)
    assert client.delete(ASSETS + "/" + first["id"]).status_code == 204
    assert _upload(client).status_code == 200
