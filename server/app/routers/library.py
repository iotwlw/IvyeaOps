"""登录账号自己的提示词和素材。管理员也只读取本账号的内容。"""
from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Response, UploadFile
from pydantic import BaseModel

from app.core.security import require_user_info
from app.services import library

router = APIRouter()
_PRIVATE = "private, no-store"


def _owner(response: Response, user: dict = Depends(require_user_info)) -> str:
    response.headers["Cache-Control"] = _PRIVATE
    return str(user["id"])


class PromptBody(BaseModel):
    title: str
    category: str = ""
    content: str


class AssetBody(BaseModel):
    name: str
    category: str = ""


@router.get("/prompts")
def list_prompts(owner: str = Depends(_owner)):
    return library.list_prompts(owner)


@router.post("/prompts")
def create_prompt(body: PromptBody, owner: str = Depends(_owner)):
    return library.save_prompt(owner, body.title, body.category, body.content)


@router.put("/prompts/{prompt_id}")
def update_prompt(prompt_id: str, body: PromptBody, owner: str = Depends(_owner)):
    return library.save_prompt(owner, body.title, body.category, body.content, prompt_id)


@router.delete("/prompts/{prompt_id}", status_code=204)
def delete_prompt(prompt_id: str, owner: str = Depends(_owner)):
    library.delete_prompt(owner, prompt_id)


@router.get("/assets")
def list_assets(owner: str = Depends(_owner)):
    return library.list_assets(owner)


@router.post("/assets")
def upload_asset(file: UploadFile = File(...), category: str = Form(""), owner: str = Depends(_owner)):
    return library.add_asset(owner, file.filename or "", category, file.file)


@router.put("/assets/{asset_id}")
def update_asset(asset_id: str, body: AssetBody, owner: str = Depends(_owner)):
    return library.update_asset(owner, asset_id, body.name, body.category)


@router.delete("/assets/{asset_id}", status_code=204)
def delete_asset(asset_id: str, owner: str = Depends(_owner)):
    library.delete_asset(owner, asset_id)


def _file_response(owner: str, asset_id: str, *, preview: bool) -> Response:
    name, mime, data = library.read_asset(owner, asset_id, preview=preview)
    return Response(data, media_type=mime, headers={
        "Cache-Control": _PRIVATE,
        "Content-Disposition": "inline" if preview else f"attachment; filename*=UTF-8''{quote(name, safe='')}",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
    })


@router.get("/assets/{asset_id}/download")
def download_asset(asset_id: str, owner: str = Depends(_owner)):
    return _file_response(owner, asset_id, preview=False)


@router.get("/assets/{asset_id}/preview")
def preview_asset(asset_id: str, owner: str = Depends(_owner)):
    return _file_response(owner, asset_id, preview=True)
