"""ASIN 采集：启动服务器采集任务，或接收工作台浏览器扩展读取的商品信息。"""
from __future__ import annotations

from fastapi import APIRouter, Depends

from app.core.security import require_user
from app.services.listing import scrape as _svc

router = APIRouter()


@router.post("/projects/{project_id}/scrape")
async def scrape_endpoint(project_id: str, _user: str = Depends(require_user)):
    """启动采集后台任务，立即返回 job。"""
    return await _svc.start_scrape(project_id=project_id)


@router.post("/projects/{project_id}/extension-scrape")
def extension_scrape(project_id: str, body: _svc.ExtensionScrapeReq, _user: str = Depends(require_user)):
    """保存当前用户在浏览器中读取的商品信息。"""
    return _svc.save_extension_scrape(project_id, body)
