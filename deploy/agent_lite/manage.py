# -*- coding: utf-8 -*-
"""在有服务器 SSH 管理权限的 Windows 工作站上签发和撤销个人客户端。"""
import base64
import hashlib
import json
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import zipfile

BASE = Path(__file__).resolve().parent
SETTINGS = json.loads((BASE / "admin.json").read_text(encoding="utf-8-sig"))
CLIENTS = BASE / "Clients"


def remote(command: str) -> None:
    text = ("$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n"
            "Set-Location -LiteralPath 'C:\\ProgramData\\IvyeaAgentLite\\keys'\n" + command)
    encoded = base64.b64encode(text.encode("utf-16le")).decode("ascii")
    subprocess.run(["ssh.exe", "-n", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8",
                    "-o", "StrictHostKeyChecking=yes", SETTINGS["ssh"], "powershell.exe",
                    "-NonInteractive", "-NoProfile", "-EncodedCommand", encoded], check=True)


def check_name(name: str) -> None:
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}", name):
        raise ValueError("编号只能由 1 至 40 位英文字母、数字、下划线和短横线组成。")


def issue(name: str) -> None:
    check_name(name)
    path = CLIENTS / name
    archive = CLIENTS / (name + ".zip")
    if path.exists() or archive.exists():
        raise ValueError("编号已使用，请先撤销旧凭证并选择新编号。")
    path.mkdir(parents=True)
    key = secrets.token_hex(32)
    digest = hashlib.sha256(key.encode("ascii")).hexdigest()
    config = "\n".join([SETTINGS["endpoint"], SETTINGS["pin"], key]) + "\n"
    (path / "client.conf").write_text(config, encoding="ascii")
    shutil.copyfile(BASE / "Ivyea.exe", path / "Ivyea.exe")
    shutil.copyfile(BASE / "使用说明.txt", path / "使用说明.txt")
    example = {"mcpServers": {"ivyea": {"command": str(path / "Ivyea.exe"), "args": ["--stdio"]}}}
    (path / "mcp.json").write_text(json.dumps(example, indent=2, ensure_ascii=False), encoding="utf-8")
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED) as package:
        for file in ["Ivyea.exe", "client.conf", "使用说明.txt"]:
            package.write(path / file, file)
    remote(f"""
if (Get-ChildItem -Filter '*.key' | Where-Object {{(Get-Content -LiteralPath $_.FullName -Raw).Trim() -eq '{name}'}}) {{
    throw 'Name already registered'
}}
New-Item -ItemType File -Path '{digest}.key' -Value '{name}' | Out-Null
""")
    print("请将这个压缩包只交给对应使用人：", archive)
    print("本机可执行程序：", path / "Ivyea.exe")


def revoke(name: str) -> None:
    check_name(name)
    remote(f"""
$records = @(Get-ChildItem -Filter '*.key' | Where-Object {{(Get-Content -LiteralPath $_.FullName -Raw).Trim() -eq '{name}'}})
if ($records.Count -ne 1) {{throw 'Expected one matching key'}}
Remove-Item -LiteralPath $records[0].FullName
""")
    print("已撤销。请妥善清理本机和收件人的旧接入包。")


if __name__ == "__main__":
    try:
        action, account = sys.argv[1:] if len(sys.argv) == 3 else (
            input("签发请输入 1，撤销请输入 2，列出已授权编号请输入 3：").strip(), "")
        if action in ("3", "list"):
            remote("Get-ChildItem -Filter '*.key' | ForEach-Object {Get-Content -LiteralPath $_.FullName}")
        elif action in ("1", "issue", "2", "revoke"):
            account = account or input("请输入员工唯一编号（如 ops01）：").strip()
            (issue if action in ("1", "issue") else revoke)(account)
        else:
            raise ValueError("请输入有效操作。")
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print("没有确认操作成功，请勿分发未确认的接入包。", type(exc).__name__)
        if isinstance(exc, ValueError):
            print(exc)
        sys.exit(1)
