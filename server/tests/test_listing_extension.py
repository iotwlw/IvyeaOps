"""浏览器扩展回传只更新指定项目的采集字段，测试库与工作台数据隔离。"""
from __future__ import annotations

import json
from contextlib import closing

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.errors import ServiceError
from app.core.security import require_user
from app.routers.listing.scrape import router
from app.services.listing import common
from app.services.listing.scrape import ExtensionScrapeReq, save_extension_scrape

DETAIL = {"asin": "B0DEMO0001", "marketplace": "US", "title": "台灯"}
PHOTO = "https://m.media-amazon.com/images/I/61Ab%2Bx.jpg"


@pytest.fixture()
def project(monkeypatch, tmp_path):
    monkeypatch.setattr(common, "DB_PATH", tmp_path / "listing.sqlite3")
    with closing(common._db()) as conn, conn:
        conn.execute("INSERT INTO listing_projects (id, asin, marketplace) VALUES ('p1',' b0demo0001 ','us')")
    return "p1"


def test_extension_requires_login_and_saves_details(project):
    app = FastAPI()
    app.include_router(router, prefix="/api/listing")
    path = f"/api/listing/projects/{project}/extension-scrape"
    images = [PHOTO, "https://images-eu.ssl-images-amazon.com/images/I/71-abc_xyz.webp"]
    with TestClient(app) as client:
        assert client.post(path, json=DETAIL).status_code == 401
        app.dependency_overrides[require_user] = lambda: "test"
        payload = dict(DETAIL, asin=" b0demo0001 ", marketplace=" us ", brand="示例", bullets=["可调光"],
                       price="$19.99", rating="4.8", review_count="123", description="阅读灯", images=images + [PHOTO])
        assert client.post(path, json=payload).json() == {"ok": True}

    row = common.project_row(project)
    data = json.loads(row["scrape_data"])
    assert row["status"] == "scraped"
    assert data["scrape_source"] == "extension"
    assert data["full_images_available"] is True
    assert data["reference_images"] == data["imageUrls"] == images
    for key, value in {**payload, **DETAIL}.items():
        if key != "images":
            assert data[key] == value


def test_refresh_preserves_project_material_and_copy(project):
    saved = {
        "manual": {"product_name": "手动名称"},
        "uploaded_images": ["front.png"],
        "product_truth_roles": {"front.png": "primary"},
        "white_product_source": "/api/listing/images/p1/front.png",
        "white_product_source_check": {"ready": True, "manual": True},
    }
    old = dict(saved, title="旧标题", product={"description": "旧描述"}, reference_images=[PHOTO])
    common.update_project(project, status="copywritten", title="文案标题", analysis_data="{}",
                          scrape_data=json.dumps(old))
    save_extension_scrape(project, ExtensionScrapeReq(**DETAIL))
    row = common.project_row(project)
    data = json.loads(row["scrape_data"])
    assert row["status"] == "copywritten" and row["title"] == "文案标题" and row["analysis_data"] == "{}"
    assert all(data[key] == value for key, value in saved.items())
    assert data["title"] == "台灯" and not data["reference_images"] and "product" not in data


@pytest.mark.parametrize("patch", [
    {"manual": {}}, {"uploaded_images": []}, {"title": " \t"}, {"title": "a" * 1001},
    {"asin": "B0DEMO000/"}, {"marketplace": "ZZ"}, {"price": 19},
    {"bullets": ["x"] * 6}, {"bullets": ["x" * 3001]}, {"images": [PHOTO] * 8},
    {"images": ["http://m.media-amazon.com/images/I/abc.jpg"]},
    {"images": ["https://m.media-amazon.com.evil.example/images/I/abc.jpg"]},
    {"images": ["https://m.media-amazon.com@127.0.0.1/images/I/abc.jpg"]},
    {"images": ["https://m.media-amazon.com/images/I/%2e%2e%2fconfig.jpg"]},
    {"images": [PHOTO + "?q=1"]},
])
def test_extension_rejects_invalid_payload(patch):
    with pytest.raises(ValidationError):
        ExtensionScrapeReq(**{**DETAIL, **patch})


@pytest.mark.parametrize("conflict", ["asin", "marketplace", "scrape", "broken"])
def test_extension_conflict_never_overwrites_data(project, conflict):
    original = "{" if conflict == "broken" else '{"title":"原始标题"}'
    common.update_project(project, scrape_data=original)
    payload = dict(DETAIL)
    if conflict == "scrape":
        with closing(common._db()) as conn, conn:
            conn.execute("INSERT INTO listing_jobs (id,project_id,kind,status) VALUES ('job',?,'scrape','running')",
                         (project,))
    elif conflict == "asin":
        payload["asin"] = "B0DEMO0002"
    elif conflict == "marketplace":
        payload["marketplace"] = "CA"
    with pytest.raises(ServiceError) as exc:
        save_extension_scrape(project, ExtensionScrapeReq(**payload))
    assert exc.value.status_code == 409
    assert common.project_row(project)["scrape_data"] == original


def test_deleted_project_is_not_recreated(project):
    with pytest.raises(ServiceError) as exc:
        save_extension_scrape("deleted", ExtensionScrapeReq(**DETAIL))
    assert exc.value.status_code == 404
