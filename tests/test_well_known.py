"""`/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` (api/routers/well_known.py).

Apple and Google read these files to trust the iOS/Android app with uctintelligence.com links
and saved passwords. Before the router the SPA catch-all answered both with index.html and 200.

Mutation proof (each turns a test RED):
    1. answer 200 `{}` while APPLE_TEAM_ID is unset   -> test_inert_until_the_team_id_is_set
    2. drop "/pricing*" from IOS_EXCLUDED_PATHS        -> test_purchase_and_marketing_pages_stay_in_the_browser
    3. put the `/*` component first                    -> test_the_catch_all_component_is_last
    4. media_type="text/html"                          -> test_aasa_is_json_with_no_redirect
    5. drop the router's include from api/main.py      -> test_main_serves_the_router_ahead_of_the_spa_shell
    6. drop the PROXY_PATHS rows from front_app        -> test_the_front_door_passes_both_paths_to_web
"""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from fastapi.testclient import TestClient

from api import front_app
from api.routers import well_known

AASA = "/.well-known/apple-app-site-association"
ASSETLINKS = "/.well-known/assetlinks.json"
TEAM = "AB12CD34EF"
CERT = ":".join(["A1"] * 32)


@pytest.fixture
def client(monkeypatch):
    for name in ("APPLE_TEAM_ID", "IOS_BUNDLE_ID", "ANDROID_PACKAGE_NAME", "ANDROID_CERT_SHA256"):
        monkeypatch.delenv(name, raising=False)
    app = FastAPI()
    app.include_router(well_known.router)

    # the SPA catch-all, as api/main.py registers it LAST
    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"])
    def spa(full_path: str):
        return HTMLResponse("<!doctype html><title>shell</title>")

    return TestClient(app, follow_redirects=False)


def test_inert_until_the_team_id_is_set(client):
    for path in (AASA, ASSETLINKS):
        r = client.get(path)
        assert r.status_code == 404, path
        assert "shell" not in r.text


def test_a_malformed_team_id_is_still_404(client, monkeypatch):
    monkeypatch.setenv("APPLE_TEAM_ID", "not-a-team")
    assert client.get(AASA).status_code == 404


def test_aasa_is_json_with_no_redirect(client, monkeypatch):
    monkeypatch.setenv("APPLE_TEAM_ID", TEAM.lower())
    r = client.get(AASA)
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/json"
    assert r.headers["cache-control"] == "public, max-age=3600"
    body = r.json()
    app_id = f"{TEAM}.com.uctintelligence.app"
    assert body["applinks"]["details"][0]["appIDs"] == [app_id]
    assert body["webcredentials"] == {"apps": [app_id]}
    head = client.head(AASA)
    assert head.status_code == 200 and head.headers["content-type"] == "application/json"


def test_the_bundle_id_knob_overrides_the_default(client, monkeypatch):
    monkeypatch.setenv("APPLE_TEAM_ID", TEAM)
    monkeypatch.setenv("IOS_BUNDLE_ID", "com.uctintelligence.beta")
    assert client.get(AASA).json()["webcredentials"]["apps"] == [f"{TEAM}.com.uctintelligence.beta"]


def test_purchase_and_marketing_pages_stay_in_the_browser(client, monkeypatch):
    monkeypatch.setenv("APPLE_TEAM_ID", TEAM)
    comps = client.get(AASA).json()["applinks"]["details"][0]["components"]
    excluded = {c["/"] for c in comps if c.get("exclude")}
    for path in ("/api/*", "/pricing*", "/subscribe*", "/compare*", "/landing*",
                 "/live-trading-room*", "/assets/*", "/.well-known/*"):
        assert path in excluded, path


def test_the_catch_all_component_is_last(client, monkeypatch):
    monkeypatch.setenv("APPLE_TEAM_ID", TEAM)
    comps = client.get(AASA).json()["applinks"]["details"][0]["components"]
    assert comps[-1] == {"/": "/*"}
    assert all(c.get("exclude") for c in comps[:-1])


def test_assetlinks_needs_package_and_a_valid_cert(client, monkeypatch):
    monkeypatch.setenv("ANDROID_PACKAGE_NAME", "com.uctintelligence.app")
    assert client.get(ASSETLINKS).status_code == 404  # no cert
    monkeypatch.setenv("ANDROID_CERT_SHA256", "nonsense")
    assert client.get(ASSETLINKS).status_code == 404
    monkeypatch.setenv("ANDROID_CERT_SHA256", f" {CERT.lower()} , {CERT.replace('A1', 'B2')}")
    r = client.get(ASSETLINKS)
    assert r.status_code == 200 and r.headers["content-type"] == "application/json"
    (stmt,) = r.json()
    assert stmt["target"]["package_name"] == "com.uctintelligence.app"
    assert stmt["target"]["sha256_cert_fingerprints"] == [CERT, CERT.replace("A1", "B2")]
    assert "delegate_permission/common.handle_all_urls" in stmt["relation"]
    assert "delegate_permission/common.get_login_creds" in stmt["relation"]


def test_the_front_door_passes_both_paths_to_web():
    assert AASA in front_app.PROXY_PATHS
    assert ASSETLINKS in front_app.PROXY_PATHS


def test_main_serves_the_router_ahead_of_the_spa_shell():
    from api import main

    paths = [getattr(r, "path", None) for r in main.app.routes]
    assert AASA in paths and ASSETLINKS in paths
    if "/{full_path:path}" in paths:
        shell = paths.index("/{full_path:path}")
        assert paths.index(AASA) < shell and paths.index(ASSETLINKS) < shell


def test_the_ledger_records_every_knob():
    from pathlib import Path

    ledger = json.loads((Path(__file__).resolve().parents[1] / "docs" / "feature_flags.json")
                        .read_text(encoding="utf-8"))
    for name in ("APPLE_TEAM_ID", "IOS_BUNDLE_ID", "ANDROID_PACKAGE_NAME", "ANDROID_CERT_SHA256"):
        assert name in ledger["knobs"], name


def test_assetlinks_answers_directly_with_head_and_a_cache_header(client, monkeypatch):
    """Google's verifier (and Android 12+ at install) fetches it with no redirect allowed."""
    monkeypatch.setenv("ANDROID_PACKAGE_NAME", "com.uctintelligence.app")
    monkeypatch.setenv("ANDROID_CERT_SHA256", CERT)
    r = client.get(ASSETLINKS)
    assert r.status_code == 200 and not r.is_redirect and "location" not in r.headers
    assert r.headers["content-type"] == "application/json"
    assert r.headers["cache-control"] == "public, max-age=3600"
    assert isinstance(r.json(), list)
    head = client.head(ASSETLINKS)
    assert head.status_code == 200 and head.headers["content-type"] == "application/json"


def test_assetlinks_unset_is_a_clean_uncached_404_never_the_spa_shell(client, monkeypatch):
    for env in ({}, {"ANDROID_PACKAGE_NAME": "com.uctintelligence.app"}, {"ANDROID_CERT_SHA256": CERT}):
        for k in ("ANDROID_PACKAGE_NAME", "ANDROID_CERT_SHA256"):
            monkeypatch.delenv(k, raising=False)
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        r = client.get(ASSETLINKS)
        assert r.status_code == 404 and r.content == b"", env
        assert r.headers["cache-control"] == "no-store"      # a cached 404 would outlive the fix


def test_android_keeps_the_same_paths_in_the_browser_as_the_iphone(monkeypatch):
    """X7: Android 15+ Dynamic App Links mirror the AASA's exclusions (purchase stays in the browser), catch-all last."""
    monkeypatch.setenv("ANDROID_PACKAGE_NAME", "com.uctintelligence.app")
    monkeypatch.setenv("ANDROID_CERT_SHA256", CERT)
    stmt = well_known.android_asset_links()[0]
    comps = stmt["relation_extensions"]["delegate_permission/common.handle_all_urls"]["dynamic_app_link_components"]
    assert comps[-1] == {"/": "*"}
    assert [c["/"] for c in comps[:-1]] == list(well_known.IOS_EXCLUDED_PATHS)
    assert all(c.get("exclude") is True for c in comps[:-1])
    assert {"/": "/pricing*", "exclude": True} in comps and {"/": "/checkout*", "exclude": True} in comps
