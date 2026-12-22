"""首次运行向导（routers/setup → services/setup_service）冒烟测试。

2026-12-08 解耦整改：安装流改为服务层产出纯文本行、路由加 ``data:`` 帧。前端按
``data: <行>`` 逐行显示，并认 ``__DONE__`` / ``__ERROR__`` 两个哨兵 —— 帧格式必须和以前逐字一致。
"""
from __future__ import annotations

import asyncio

from app.routers import setup as R
from app.services import setup_service as S


def _body(resp) -> str:
    async def run() -> str:
        return "".join([c if isinstance(c, str) else c.decode() async for c in resp.body_iterator])
    return asyncio.run(run())


def test_install_stream_frames_unknown_agent():
    resp = asyncio.run(R.install_stream("nope", "u"))
    assert resp.media_type == "text/event-stream"
    assert resp.headers["x-accel-buffering"] == "no"
    body = _body(resp)
    assert body.startswith("data: ERROR: unknown agent/component 'nope'.")
    assert body.endswith("\n\n") and body.count("\n\n") == 1


def test_install_stream_keeps_sentinels_and_blank_line(monkeypatch):
    async def fake(agent):
        for line in ("> npm install -g x", "", "✓ x installed successfully.", "__DONE__"):
            yield line
    monkeypatch.setattr(R, "_install_stream", fake)
    body = _body(asyncio.run(R.install_stream("x", "u")))
    assert body == ("data: > npm install -g x\n\n" "data: \n\n"
                    "data: ✓ x installed successfully.\n\n" "data: __DONE__\n\n")


def test_unknown_component_yields_error_sentinel():
    async def run() -> list[str]:
        return [line async for line in S._component_install_stream("nope")]
    lines = asyncio.run(run())
    assert lines[0].startswith("ERROR: unknown component 'nope'") and lines[-1] == "__ERROR__"


def test_windows_bundle_uses_samz_paths(tmp_path, monkeypatch):
    monkeypatch.setattr(S.sys, "platform", "win32")
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "windows-action-gui.ps1").touch()
    assert not S._windows_update_supported(tmp_path)
    (tmp_path / "SamzServer.exe").touch()
    assert S._windows_update_supported(tmp_path)
    assert S._UPDATE_ZIP_URL.endswith("/Samz-Windows-x64.zip")


def test_cli_detection_includes_node_installed_by_samz(tmp_path, monkeypatch):
    import os

    from app.agents import codex_driver
    from app.services.agent_backends import locate

    monkeypatch.setattr(S.Path, "home", lambda: tmp_path)
    node = tmp_path / ".samz" / "node"
    node.mkdir(parents=True)
    binary = node / ("codex.cmd" if os.name == "nt" else "codex")
    binary.touch()
    binary.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert str(node) in locate.extra_dirs()
    assert S.Path(codex_driver._codex_bin()) == binary
    assert str(tmp_path) in codex_driver._proc_env()["PATH"].split(os.pathsep)


def test_status_shape(monkeypatch):
    from app.services import runners
    monkeypatch.setattr(runners, "_find_bin", lambda name: None)
    monkeypatch.setattr(S, "_ivyea_bin", lambda root=None: "/usr/local/bin/ivyea")
    out = R.setup_status("u")
    assert set(out) == {"needs_setup", "setup_done", "checks"}
    assert out["checks"]["agents"]["ivyea-agent"] is True and out["checks"]["any_agent_found"] is True
    assert S.update_progress() == dict(S._UPDATE_STATE)
