"""ops 共享层：任何智能体经 ops MCP 用到同一份数据源 / 记忆 / 知识。

盯住的故障：
- 换成 Claude/Codex 后深度分析的提示词还写着 mcp_sorftime_*，它手里没这些工具 → 编数字；
- 为了让别家能取数把 Sorftime key 抄进每家配置（密钥撒一地）；
- 参数规整（英国站 UK→GB、驼峰转下划线）只在 ops 自己的调用里生效，直通时漏了。
"""
from __future__ import annotations

import asyncio
import contextlib

import pytest


@pytest.fixture
def fake_mcp(monkeypatch):
    from app.services import custom_source_mcp, sorftime_service
    from app.services.shared_layer import datasources
    seen: dict = {}

    @contextlib.asynccontextmanager
    async def session(cfg):
        seen["cfg"] = cfg
        yield {"cfg": cfg}

    async def call_tool(state, tool, arguments):
        seen["tool"], seen["arguments"] = tool, arguments
        return seen.get("result", {"ok": True})

    async def list_tools(state):
        return [{"name": "keyword_detail", "description": "d" * 999, "inputSchema": {"type": "object"}}]

    monkeypatch.setattr(custom_source_mcp, "session", session)
    monkeypatch.setattr(custom_source_mcp, "call_tool", call_tool)
    monkeypatch.setattr(custom_source_mcp, "list_tools", list_tools)
    monkeypatch.setattr(sorftime_service, "api_key", lambda: "sf-key")
    monkeypatch.setattr(datasources, "_LABELS", {"sorftime": "Sorftime"})
    return seen


def test_datasource_call_uses_ops_key_and_normalizes_args(fake_mcp):
    from app.services.shared_layer import tools
    res = asyncio.run(tools.call("samz_datasource_call", {
        "source": "sorftime", "tool": "keyword_detail",
        "arguments": {"keyword": "yoga mat", "keywordSupportSite": "UK"}}))
    assert not res.get("isError"), res
    assert fake_mcp["tool"] == "keyword_detail"
    # 英国站 Sorftime 只认 GB；驼峰参数 Sorftime 会静默丢掉
    assert fake_mcp["arguments"] == {"keyword": "yoga mat", "keyword_support_site": "GB"}
    # 密钥由 ops 带上，智能体那边从头到尾没见过
    assert fake_mcp["cfg"]["auth"]["value"] == "sf-key"


def test_datasource_arguments_may_arrive_as_a_json_string(fake_mcp):
    from app.services.shared_layer import tools
    asyncio.run(tools.call("samz_datasource_call",
                           {"source": "sorftime", "tool": "keyword_detail", "arguments": '{"keyword": "x"}'}))
    assert fake_mcp["arguments"] == {"keyword": "x"}


def test_huge_results_are_cut_with_a_hint(fake_mcp):
    from app.services.shared_layer import datasources
    fake_mcp["result"] = {"rows": ["x" * 100] * 2000}
    out = asyncio.run(datasources.call("sorftime", "category_report", {}))
    assert out["truncated"] is True and len(out["head"]) <= datasources._RESULT_MAX and out["hint"]


def test_unknown_source_lists_what_is_available(fake_mcp):
    from app.services.shared_layer import tools
    res = asyncio.run(tools.call("samz_datasource_call", {"source": "helium10", "tool": "x"}))
    text = res["content"][0]["text"]
    assert res.get("isError") and "sorftime" in text


def test_datasource_tools_are_read_scope_and_listed(fake_mcp):
    from app.services.shared_layer import tools
    names = {t["name"] for t in tools.listed({"read"})}
    assert {"samz_datasource_list", "samz_datasource_tools", "samz_datasource_call"} <= names
    # 写记忆要 write 权限，只读令牌看不到
    assert "samz_memory_save" not in names
    listing = asyncio.run(tools.call("samz_datasource_tools", {"source": "sorftime"}))
    assert "keyword_detail" in listing["content"][0]["text"]


def test_mcp_handshake_and_client_config_use_samz(monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.security import require_admin
    from app.main import app
    from app.services import mcp_tokens

    def verify(token, **kwargs):
        return {"id": "test-samz", "scopes": "read"} if token == "test-token" else None

    monkeypatch.setattr(mcp_tokens, "verify", verify)
    monkeypatch.setitem(app.dependency_overrides, require_admin, lambda: "admin")
    client = TestClient(app)
    cfg = client.get("/api/mcp-admin/config").json()
    for key in ("claude_desktop", "cursor"):
        assert list(cfg[key]["mcpServers"]) == ["samz"]
        assert cfg[key]["mcpServers"]["samz"]["url"] == "http://testserver/api/mcp"

    headers = {"Authorization": "Bearer test-token"}
    init = client.post("/api/mcp", headers=headers, json={"id": 1, "method": "initialize"})
    info = init.json()["result"]["serverInfo"]
    assert (info["name"], info["title"]) == ("samz", "Samz")
    notification = {"jsonrpc": "2.0", "method": "notifications/initialized"}
    assert client.post("/api/mcp", json=notification).status_code == 401
    accepted = client.post("/api/mcp", headers=headers, json=notification)
    assert accepted.status_code == 202 and accepted.content == b""
    listing = client.post("/api/mcp", headers=headers, json={"id": 2, "method": "tools/list"})
    assert "samz_datasource_call" in {t["name"] for t in listing.json()["result"]["tools"]}


def test_claude_allow_list_matches_shared_server():
    from app.services.agent_backends.claude import ClaudeBackend
    from app.services.agent_backends.protocol import ChatRequest

    args, _ = ClaudeBackend.chat_mode_args(ChatRequest(message="只读"))
    assert args[args.index("--allowedTools") + 1] == "mcp__samz"


@pytest.mark.parametrize("old_url,old_token,migrate", [
    ("http://localhost/api/mcp", "test-token", True),
    ("http://localhost/api/mcp", "other-token", False),
    ("http://localhost/other", "test-token", False),
])
def test_reconnect_only_removes_matching_legacy_server(tmp_path, monkeypatch, old_url, old_token, migrate):
    import json
    from subprocess import CompletedProcess

    from app.services.agent_backends import claude, codex
    from app.services.shared_layer import connect, endpoint

    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    monkeypatch.setattr(endpoint, "local_url", lambda: "http://localhost/api/mcp")
    monkeypatch.setattr(endpoint, "token_for", lambda *a: "test-token")
    monkeypatch.setattr(codex.locate, "find", lambda name: name)
    cfg = tmp_path / "config.toml"
    cfg.write_text(f'[mcp_servers.ivyea-ops]\nurl = "{old_url}"\n'
                   f'http_headers = {{ Authorization = "Bearer {old_token}" }}\n', encoding="utf-8")
    new = {"url": endpoint.local_url(), "headers": {"Authorization": "Bearer test-token"}}
    old = {"url": old_url, "headers": {"Authorization": f"Bearer {old_token}"}}
    (tmp_path / ".claude.json").write_text(json.dumps({"mcpServers": {"samz": new, "ivyea-ops": old}}),
                                          encoding="utf-8")
    removed = []

    def run(agent_id, label, binary, args, **kwargs):
        if args[:2] == ["mcp", "remove"]:
            removed.append(args[2])
        rows = [{"name": "samz", "transport": {"url": new["url"], "http_headers": new["headers"]}}]
        return CompletedProcess(args, 0, stdout=json.dumps(rows), stderr="")

    for module, backend in ((codex, codex.CodexBackend()), (claude, claude.ClaudeBackend())):
        removed.clear()
        monkeypatch.setattr(module, "run_sync", run)
        assert backend.shared_connect(connect.server_for(backend), [])["connected"]
        assert removed == (["samz", "ivyea-ops"] if migrate else ["samz"])
    assert "[mcp_servers.samz]" in cfg.read_text(encoding="utf-8")


def test_external_guide_maps_old_tool_names(fake_mcp):
    from app.services.shared_layer.guide import for_external
    text = for_external("写一份报告")
    assert text.startswith("写一份报告")
    assert "samz_datasource_call" in text and "mcp_sorftime_" in text and "samz_memory_search" in text


def test_sync_text_entry_works_inside_a_running_loop(monkeypatch):
    """老的同步路径（会话压缩）有时就是在异步路由里被调用的：不能 asyncio.run 撞车。"""
    from app.services import ai_synthesis_service as ai

    async def fake(prompt, inject_retrieval=True):
        return f"摘要:{prompt}:{inject_retrieval}"
    monkeypatch.setattr(ai, "generate_text", fake)
    assert ai.generate_text_sync("a", inject_retrieval=False) == "摘要:a:False"

    async def inside():
        return ai.generate_text_sync("b")
    assert asyncio.run(inside()) == "摘要:b:True"
