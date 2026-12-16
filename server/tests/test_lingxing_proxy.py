"""领星专用代理与凭据隔离。全部使用临时配置和离线响应。"""
import asyncio
import json

import httpx
import pytest

from app.core import hub_settings as hs
from app.services import lingxing_openapi as lo, lingxing_service as lx

PROXY = "http://alice:sample@proxy.invalid:8181"
SECRETS = {"lingxing_openapi_secret": "example-secret", "lingxing_mcp_key": "example-mcp"}


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(lo, "_conn_states", {})
    monkeypatch.setattr(lo, "_token_locks", {})
    hs.save({"lingxing_openapi_appid": "0123456789abcdef", **SECRETS})


def test_proxy_and_keys_are_encrypted_and_do_not_roundtrip_as_plaintext(tmp_path):
    hs.save({"lingxing_proxy_secret": PROXY, "lingxing_enabled": True})
    disk = json.loads((tmp_path / "hub_settings.json").read_text("utf-8"))
    assert disk["lingxing_proxy_secret"].startswith("enc:v1:")
    # 不认识代理的旧进程既拿不到凭据，也不会尝试启动数据读取。
    assert not set(disk) & {*SECRETS, "lingxing_openapi_appid", "lingxing_enabled", "lingxing_accounts"}
    visible = hs.visible()
    assert "lingxing_proxy_secret" not in visible
    assert visible["lingxing_enabled"]
    for key, value in SECRETS.items():
        assert disk["proxied_" + key].startswith("enc:v1:")
        assert visible[key] and visible[key] != value
    hs.save(visible)
    assert hs.get("lingxing_proxy_secret") == PROXY
    assert all(hs.get(key) == value for key, value in SECRETS.items())


def test_lost_proxy_blocks_requests_until_explicitly_reset(tmp_path):
    hs.save({"lingxing_proxy_secret": PROXY})
    path = tmp_path / "hub_settings.json"
    disk = json.loads(path.read_text("utf-8"))
    del disk["lingxing_proxy_secret"]
    path.write_text(json.dumps(disk), encoding="utf-8")
    with pytest.raises(lo.LingXingProxyError):
        lo.http_client()
    hs.save({"lingxing_proxy_secret": None})
    restored = json.loads(path.read_text("utf-8"))
    assert all(restored[k].startswith("enc:v1:") and hs.get(k) == v for k, v in SECRETS.items())


@pytest.mark.parametrize("bad", ["", "enc:v1:corrupt", "http://alice:sample@proxy.invalid:bad"])
def test_invalid_proxy_never_falls_back_or_exposes_credentials(bad):
    hs.save({"lingxing_proxy_secret": bad})
    with pytest.raises(lo.LingXingOpenAPIError) as exc:
        lo.http_client()
    assert "sample" not in str(exc.value)


def test_unreadable_settings_never_fall_back(tmp_path):
    (tmp_path / "hub_settings.json").write_text("{", encoding="utf-8")
    with pytest.raises(lo.LingXingProxyError):
        lo.http_client()


def test_only_configured_lingxing_clients_override_system_proxy(monkeypatch):
    real_client = httpx.AsyncClient
    clients = []
    auth_requests = []

    def respond(request):
        if request.url.path.endswith(("/access-token", "/refresh")):
            auth_requests.append(request.url.path.rsplit("/", 1)[-1])
            assert not request.url.query
            assert request.headers["Content-Type"].startswith("multipart/form-data")
            if auth_requests[-1] == "access-token":
                assert b'example-secret' in request.content
            else:
                assert b'offline-refresh' in request.content
            data = {"access_token": "offline", "refresh_token": "offline-refresh", "expires_in": 3600}
        elif request.url.path.endswith("/seller/lists"):
            data = [{}]
        else:
            assert request.headers["X-Mcp-Key"] == SECRETS["lingxing_mcp_key"]
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": 1, "result": {}})
        return httpx.Response(200, json={"code": 200, "data": data})

    def capture(**kwargs):
        clients.append((kwargs.get("proxy"), kwargs.get("trust_env", True)))
        return real_client(transport=httpx.MockTransport(respond), trust_env=False)

    async def check():
        async with lo.http_client():
            pass
        assert clients.pop() == (None, True)
        hs.save({"lingxing_proxy_secret": PROXY})
        assert (await lo.verify())["probe_seller_count"] == 1
        lo._save_token({**lo._load_token(), "expire_at": 0})
        assert (await lo.check_connection())["ok"]
        assert auth_requests == ["access-token", "refresh"]
        async with lx._McpSession():
            pass
        assert clients == [(PROXY, False)] * 4

    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setattr(httpx, "AsyncClient", capture)
    asyncio.run(check())


def test_proxy_unreachable_blocks_both_backends_even_with_no_proxy(monkeypatch):
    from httpcore._backends.anyio import AnyIOBackend

    attempts = []

    async def unavailable(self, host, port, *args, **kwargs):
        attempts.append((host, port))
        raise httpx.ConnectError("offline")

    async def check():
        with pytest.raises(lo.LingXingOpenAPIError):
            await lo.verify()
        with pytest.raises(lx.LingXingError):
            async with lx._McpSession():
                pytest.fail("连接失败时不得建立会话")

    hs.save({"lingxing_proxy_secret": PROXY})
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setattr(lo, "_notify_failure", lambda *args: None)
    monkeypatch.setattr(AnyIOBackend, "connect_tcp", unavailable)
    asyncio.run(check())
    assert attempts == [("proxy.invalid", 8181)] * 2
