"""个人提示词与素材库。原件、缩略图和索引同事务写入，文件名只作展示，永不拼接路径。"""
from __future__ import annotations

import io
import re
import sqlite3
import time
import uuid
from contextlib import closing, contextmanager
from pathlib import PurePath
from typing import BinaryIO, Iterator

from PIL import Image, ImageOps

from app.core.config import settings
from app.core.errors import ServiceError

MAX_BYTES = 50 * 1024 * 1024
QUOTA_BYTES = 1024 * 1024 * 1024
MAX_ASSETS = 1000
MAX_PROMPTS = 500
_TYPES = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".gif": "image/gif",
    ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".pdf": "application/pdf", ".zip": "application/zip",
    ".mp4": "video/mp4", ".mov": "video/quicktime",
}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS prompts (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, category TEXT NOT NULL,
    content TEXT NOT NULL, updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS prompts_owner ON prompts(owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL,
    size INTEGER NOT NULL, mime TEXT NOT NULL, updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS assets_owner ON assets(owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS asset_files (
    id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    original BLOB NOT NULL, preview BLOB
);
"""


@contextmanager
def _db(*, write: bool = False) -> Iterator[sqlite3.Connection]:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(settings.data_dir / "library.sqlite3", timeout=10)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.executescript(_SCHEMA)
        if write:
            # 配额检查和写入串行化，防止并行上传时各自都看到最后一份空间。
            db.execute("BEGIN IMMEDIATE")
        yield db


def _category(value: str) -> str:
    value = value.strip()
    if len(value) > 40 or not value.isprintable():
        raise ServiceError(400, "分类最多 40 个字符，不能包含控制字符")
    return value


def _one(cursor: sqlite3.Cursor) -> sqlite3.Row:
    row = cursor.fetchone()
    if row is None:
        raise ServiceError(404, "未找到这条记录")
    return row


def list_prompts(owner: str) -> dict:
    with _db() as db:
        rows = db.execute("SELECT id, title, category, content, updated_at FROM prompts "
                          "WHERE owner=? ORDER BY updated_at DESC", (owner,))
        return {"items": [dict(r) for r in rows], "max_items": MAX_PROMPTS}


def save_prompt(owner: str, title: str, category: str, content: str, prompt_id: str | None = None) -> dict:
    title, category = title.strip(), _category(category)
    if not title or len(title) > 120 or not title.isprintable():
        raise ServiceError(400, "请填写 1 到 120 个字符的单行标题")
    if not content.strip() or len(content) > 20000 or "\x00" in content:
        raise ServiceError(400, "请填写 1 到 20000 个字符的提示词")
    now = time.time()
    with _db(write=True) as db:
        if prompt_id is None:
            if db.execute("SELECT COUNT(*) FROM prompts WHERE owner=?", (owner,)).fetchone()[0] >= MAX_PROMPTS:
                raise ServiceError(409, f"每个账号最多保存 {MAX_PROMPTS} 条提示词")
            prompt_id = uuid.uuid4().hex
            db.execute("INSERT INTO prompts(id, owner, title, category, content, updated_at) VALUES (?,?,?,?,?,?)",
                       (prompt_id, owner, title, category, content, now))
        else:
            changed = db.execute("UPDATE prompts SET title=?, category=?, content=?, updated_at=? "
                                 "WHERE owner=? AND id=?", (title, category, content, now, owner, prompt_id))
            if not changed.rowcount:
                raise ServiceError(404, "未找到这条提示词")
    return {"id": prompt_id, "title": title, "category": category, "content": content, "updated_at": now}


def delete_prompt(owner: str, prompt_id: str) -> None:
    with _db(write=True) as db:
        if not db.execute("DELETE FROM prompts WHERE owner=? AND id=?", (owner, prompt_id)).rowcount:
            raise ServiceError(404, "未找到这条提示词")


def list_assets(owner: str) -> dict:
    with _db() as db:
        rows = db.execute("SELECT id, name, category, size, mime, updated_at FROM assets "
                          "WHERE owner=? ORDER BY updated_at DESC", (owner,))
        return {"items": [dict(r) for r in rows], "extensions": list(_TYPES),
                "max_bytes": MAX_BYTES, "quota_bytes": QUOTA_BYTES, "max_items": MAX_ASSETS}


def _filename(name: str) -> str:
    name = name.strip()
    if (not name or len(name) > 180 or not name.isprintable() or name.startswith(".")
            or re.search(r'[<>:"/\\|?*]', name)
            or re.fullmatch(r"CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]", name.split(".")[0].rstrip(), re.I)):
        raise ServiceError(400, "请使用不含路径、特殊字符或设备名的文件名，最多 180 个字符")
    if PurePath(name).suffix.lower() not in _TYPES:
        raise ServiceError(415, "暂不支持这种素材格式")
    return name


def _thumbnail(data: bytes, mime: str) -> bytes | None:
    if not mime.startswith("image/"):
        return None
    # 只解码文件名指定的位图类型，预览不直接回显上传内容。动图取首帧，下载仍保留原件。
    try:
        with Image.open(io.BytesIO(data), formats=[mime.split("/")[1].upper()]) as image:
            if image.width * image.height > 40_000_000:
                raise ServiceError(413, "图片分辨率超过 4000 万像素，请先缩小尺寸")
            image.thumbnail((768, 768))
            preview = ImageOps.exif_transpose(image).convert("RGBA")
            preview.info.clear()
            output = io.BytesIO()
            preview.save(output, format="PNG")
            return output.getvalue()
    except (Image.DecompressionBombError, OSError, ValueError, SyntaxError, EOFError) as exc:
        raise ServiceError(400, "图片无法读取，请检查文件内容和扩展名") from exc


def add_asset(owner: str, name: str, category: str, source: BinaryIO) -> dict:
    name, category = _filename(name), _category(category)
    mime = _TYPES[PurePath(name).suffix.lower()]
    data = source.read(MAX_BYTES + 1)
    if not data:
        raise ServiceError(400, "不能上传空文件")
    if len(data) > MAX_BYTES:
        raise ServiceError(413, f"单份素材最大 {MAX_BYTES // 1024 // 1024} MB")
    preview = _thumbnail(data, mime)
    asset_id, now = uuid.uuid4().hex, time.time()
    with _db(write=True) as db:
        count, used = db.execute("SELECT COUNT(*), COALESCE(SUM(size),0) FROM assets WHERE owner=?", (owner,)).fetchone()
        if count >= MAX_ASSETS or used + len(data) > QUOTA_BYTES:
            raise ServiceError(409, "当前账号素材数量或容量已达上限，请先清理部分文件")
        db.execute("INSERT INTO assets(id, owner, name, category, size, mime, updated_at) VALUES (?,?,?,?,?,?,?)",
                   (asset_id, owner, name, category, len(data), mime, now))
        db.execute("INSERT INTO asset_files(id, original, preview) VALUES (?,?,?)", (asset_id, data, preview))
    return {"id": asset_id, "name": name, "category": category, "size": len(data), "mime": mime, "updated_at": now}


def update_asset(owner: str, asset_id: str, name: str, category: str) -> dict:
    with _db(write=True) as db:
        row = _one(db.execute("SELECT name, size, mime FROM assets WHERE owner=? AND id=?", (owner, asset_id)))
        name, category = _filename(name), _category(category)
        if PurePath(row["name"]).suffix.lower() != PurePath(name).suffix.lower():
            raise ServiceError(400, "重命名时请保留原扩展名")
        now = time.time()
        db.execute("UPDATE assets SET name=?, category=?, updated_at=? WHERE owner=? AND id=?",
                   (name, category, now, owner, asset_id))
    return {"id": asset_id, "name": name, "category": category,
            "size": row["size"], "mime": row["mime"], "updated_at": now}


def read_asset(owner: str, asset_id: str, *, preview: bool = False) -> tuple[str, str, bytes]:
    with _db() as db:
        field = "preview" if preview else "original"
        row = _one(db.execute(f"SELECT name, mime, {field} AS data FROM assets JOIN asset_files USING(id) "
                              "WHERE owner=? AND id=?", (owner, asset_id)))
    if row["data"] is None:
        raise ServiceError(415, "仅支持图片预览，请下载原件查看")
    return row["name"], "image/png" if preview else row["mime"], row["data"]


def delete_asset(owner: str, asset_id: str) -> None:
    with _db(write=True) as db:
        if not db.execute("DELETE FROM assets WHERE owner=? AND id=?", (owner, asset_id)).rowcount:
            raise ServiceError(404, "未找到这份素材")
