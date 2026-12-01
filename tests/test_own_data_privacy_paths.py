"""G14 / I4 PRIVACY AUDIT (2026-11-30): every path that copies an indicator, a chart or a layout to ANOTHER member or to
a public page, and what happens to a member's own journal series (``MY:OWN_*``) or their own data series (``MY:<NAME>``,
a vendor-keyed one included) on it. One member's journal values never reach another member or a public page.

THE PATHS, each with its verdict and the test that holds it:

  * indicator share link, library listing, preview, install (``user_definitions.share/publish/resolve_share/
    install_share``)                                   REFUSED by name -- tests/test_member_own_data.py
  * the public library page (``public_library``), a listing made BEFORE that refusal
                                                       REFUSED (never listed)   -- test_a_listing_made_before_...
  * a shared chart LAYOUT (``charts_layout_service.share`` / ``resolve_share``) and an admin PREBUILT template
                                                       REFUSED by name when it names an own series; a layout's
                                                       indicators are REFERENCES the viewer resolves against their
                                                       OWN definitions            -- test_a_layout_...
  * a NOTEBOOK chart embed on a shared link, a published page, the gallery or an example
                                                       NEUTRAL LINE whatever the vendor verdict, when it draws the
                                                       member's own indicators or series -- test_a_chart_embed_...
  * ``/api/bars/MY:*`` (what every copy, a ``/r/chart?userdefs=`` render, a layout and the house chart read)
                                                       RESOLVES TO THE VIEWER; logged out reads nothing
                                                                                  -- test_own_data_resolves_...
  * a member web series fetched with a member-held vendor key (I4)
                                                       RESOLVES TO THE VIEWER (rows and keys are keyed by the
                                                       asking member)             -- test_a_keyed_member_series_...
  * server lanes (alerts, scans, backtests, find-more, indicator columns) REFUSED by name (``ast_interpret``)
                                                                                  -- tests/test_member_own_data.py
Not applicable (no definition or value leaves the member): G13's Pine export (browser only, the member's own copy to
their own clipboard, and it refuses every ``sym`` read), fork (owner-scoped), "uses" composition (copies inside the
member's own store; a later share is caught by the whole-document read), bar comments (text only), the agent and
personal APIs (session- or token-scoped to the caller; the personal token only WRITES the caller's own series).
"""
from __future__ import annotations

import copy
import uuid

import pytest
from fastapi.testclient import TestClient

from api.services import charts_layout_service as layouts
from api.services import member_own_data as own
from api.services import member_series as ms
from tests.test_member_own_data import _definition, defstore  # noqa: F401 -- fixture by name

A, B = "member-a", "member-b"


# ── the public library: a listing made before the refusal ───────────────────────────────────────────────────────

def test_a_listing_made_before_the_refusal_never_reaches_the_library_page(defstore, monkeypatch):
    from tests.test_definition_library import defn
    svc = defstore
    svc.save(A, "u_000000000001", defn(name="Trend filter", def_id="u_000000000001"))
    svc.publish(A, "u_000000000001")
    mine = svc.new_def_id()
    svc.save(A, mine, _definition(svc, mine))
    real = own.definition_refusal
    own.definition_refusal = lambda d: None                                 # as it was before G14
    try:
        svc.publish(A, mine)
        assert len(svc.public_library()["entries"]) == 2                   # control: both listed before the rule
    finally:
        own.definition_refusal = real
    page = svc.public_library()
    assert [e["name"] for e in page["entries"]] == ["Trend filter"]
    assert "MY:OWN" not in str(page) and "My entries" not in str(page)


# ── chart layouts ────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def layout_db(tmp_path, monkeypatch):
    monkeypatch.setattr(layouts, "_DB_PATH", str(tmp_path / "charts_layouts.db"))
    layouts._init_db()


def _client(user: dict):
    from api.main import app
    from api.middleware.auth_middleware import get_current_user
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app), app


def _board(*, own_symbol: bool = False) -> dict:
    """A board as the workspace saves it: indicator INSTANCES by reference (`defId`), never the definition."""
    chart = {"id": "c1", "type": "chart", "opts": {"tf": "D", "settings": {"indicatorInstances": [
        {"instanceId": "i1", "defId": "u_0123abcd", "inputs": {}}]}}}
    if own_symbol:
        chart["opts"]["sym"] = "MY:OWN_AVG_R"
    return {"widgets": [chart], "cols": 12}


def test_a_layout_naming_an_own_series_is_refused_by_name_and_one_with_references_is_not(layout_db):
    owner = str(uuid.uuid4())
    client, app = _client({"id": owner, "role": "user", "email": "o@test"})
    try:
        plain = layouts.upsert("user", owner, "Refs only", _board(), {"A": "NVDA"}, "o")
        r = client.post(f"/api/charts/layouts/{plain['id']}/share")
        assert r.status_code == 200 and r.json()["token"].startswith("cl_")
        mine = layouts.upsert("user", owner, "My R", _board(own_symbol=True), {"A": "NVDA"}, "o")
        r = client.post(f"/api/charts/layouts/{mine['id']}/share")
        assert r.status_code == 403
        assert r.json()["detail"]["reason"] == "own-data" and "MY:OWN_AVG_R" in r.json()["detail"]["why"]
    finally:
        app.dependency_overrides.clear()


def test_a_layout_shared_before_it_named_an_own_series_is_refused_when_opened(layout_db):
    owner, viewer = str(uuid.uuid4()), str(uuid.uuid4())
    row = layouts.upsert("user", owner, "Board", _board(), None, "o")
    token = layouts.share(owner, row["id"])["token"]
    client, app = _client({"id": viewer, "role": "user", "email": "v@test"})
    try:
        got = client.get(f"/api/charts/layouts/shared/{token}")
        assert got.status_code == 200
        # ⭐ what the viewer receives is a REFERENCE: no definition document, no value; their board resolves `u_...`
        # against their own definitions, and `/api/bars/MY:*` answers only them
        inst = got.json()["layout"]["widgets"][0]["opts"]["settings"]["indicatorInstances"][0]
        assert set(inst) == {"instanceId", "defId", "inputs"} and "definition" not in str(got.json())
        layouts.upsert("user", owner, "Board", _board(own_symbol=True), None, "o")   # edited after the link
        r = client.get(f"/api/charts/layouts/shared/{token}")
        assert r.status_code == 403 and r.json()["detail"]["reason"] == "own-data"
    finally:
        app.dependency_overrides.clear()


def test_a_prebuilt_template_naming_an_own_series_is_refused(layout_db):
    admin = str(uuid.uuid4())
    client, app = _client({"id": admin, "role": "admin", "email": "a@test"})
    try:
        r = client.post("/api/charts/layouts", json={"name": "House", "layout": _board(own_symbol=True), "scope": "global"})
        assert r.status_code == 403 and r.json()["detail"]["reason"] == "own-data"
        ok = client.post("/api/charts/layouts", json={"name": "House", "layout": _board(), "scope": "global"})
        assert ok.status_code == 200
    finally:
        app.dependency_overrides.clear()


def test_the_layout_refusal_reads_the_whole_document():
    assert layouts.own_data_refusal({"layout": {"deep": [{"x": "my:own_exits"}]}}) is not None
    assert layouts.own_data_refusal({"groups": {"A": "MY:OWN_SHARES"}}) is not None
    assert layouts.own_data_refusal({"layout": _board(), "groups": {"A": "NVDA"}}) is None
    assert layouts.own_data_refusal(None) is None


# ── notebook chart embeds on public pages ────────────────────────────────────────────────────────────────────────

def _chart_embed(settings: dict) -> dict:
    return {"type": "doc", "content": [{"type": "widgetEmbed", "attrs": {
        "v": 1, "widgetId": "chart", "mode": "snapshot", "capturedAt": "2026-11-30T12:00:00Z",
        "params": {"symbol": "AAPL", "tf": "D", "settings": settings},
        "fallback": {"url": "/api/j2/notes/n1/att/inline/w.png", "w": 900, "h": 500}}}]}


def _reduce(body: dict, mode: str) -> dict:
    from api.services.journal_two import public_note_payload as pnp
    return pnp.reduce(copy.deepcopy(body), mode=mode, owner_id="o1", note_id="n1",
                      attachment_base="/api/j2/shared/TOKEN/att/")


def _embeds(d) -> list:
    out = []
    if isinstance(d, dict):
        if d.get("type") == "widgetEmbed":
            out.append(d)
        for c in d.get("content") or []:
            out.extend(_embeds(c))
    return out


@pytest.mark.parametrize("mode", ["share", "publish"])
def test_a_chart_embed_drawing_the_members_own_data_is_never_public_whatever_the_vendor_verdict(monkeypatch, mode):
    from api.services.journal_two import public_note_payload as pnp
    # the one line that would loosen Massive (charts): flipped, so ONLY the privacy rule can hold the chart back
    monkeypatch.setitem(pnp.VENDOR_VERDICT, "massive", pnp.SHOWN)
    plain = _chart_embed({"indicatorInstances": [{"instanceId": "i1", "defId": "rsi", "inputs": {}}]})
    assert _embeds(_reduce(plain, mode)), "control: a chart of native indicators shows once Massive is loosened"
    mine = _chart_embed({"indicatorInstances": [{"instanceId": "i1", "defId": "u_0123abcd", "inputs": {}}]})
    assert _embeds(_reduce(mine, mode)) == [] and "w.png" not in str(_reduce(mine, mode))
    series = _chart_embed({"secondary": "MY:OWN_ENTRIES"})
    assert _embeds(_reduce(series, mode)) == []
    keyed = _chart_embed({"secondary": "MY:VIX_TERM"})                     # I4: a member series, keyed or not
    assert _embeds(_reduce(keyed, mode)) == []


# ── /api/bars/MY:*: the viewer's own account, never the author's ─────────────────────────────────────────────────

def test_own_data_resolves_to_the_viewer_and_a_logged_out_render_reads_nothing(monkeypatch):
    asked = []
    monkeypatch.setattr(own, "journal_rows", lambda u, conn=None: asked.append(u) or ([], []))
    monkeypatch.setattr(own, "alert_fires", lambda u: asked.append(u) or [])
    ms.build_bars(B, "MY:OWN_ENTRIES@AAPL")            # B opened A's copy, layout or render: B's journal answers
    ms.build_bars(B, "MY:OWN_ALERTS@AAPL")
    ms.build_bars(None, "MY:OWN_AVG_R")                # a logged-out render (`/r/chart`, Discord): nobody's
    assert asked == [B, B]


def test_a_keyed_member_series_resolves_to_the_viewer(monkeypatch, tmp_path):
    monkeypatch.setenv("MEMBER_SERIES_DB_PATH", str(tmp_path / "ms.db"))
    asked = []
    real = ms._series_row
    monkeypatch.setattr(ms, "_series_row", lambda conn, u, name: asked.append((u, name)) or real(conn, u, name))
    assert ms.build_bars(B, "MY:VIX_TERM")["bars"] == []           # A's series and A's key are never read for B
    assert ms.build_bars(None, "MY:VIX_TERM")["bars"] == []
    assert asked == [(B, "VIX_TERM")]
