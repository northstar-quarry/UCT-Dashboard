"""The global history pre-warm (api/services/history_prewarm.py) really warms (2026-11-18).

Its boundary read went out without the service token after `/api/bars-history` became paid, was
refused (401) on every pass, and the sweep warmed nothing for weeks while logging "complete".
"""
import logging

import pytest

from api.services import history_prewarm as HP

AUTH = {"Authorization": "Bearer s3cret"}


class _Resp:
    def __init__(self, status, body=None, cf="MISS"):
        self.status_code, self._body, self.headers = status, body or {}, {"cf-cache-status": cf}

    def json(self):
        return self._body


class _Client:
    """The edge as the sweep sees it: every bars-history read needs the service token."""

    def __init__(self):
        self.calls = []

    def get(self, url, headers=None):
        self.calls.append((url, dict(headers or {})))
        if (headers or {}).get("Authorization") != AUTH["Authorization"]:
            return _Resp(401, {"detail": "Not authenticated"})
        return _Resp(200, {"last_sealed": "2026-11-17"})

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture()
def edge(monkeypatch):
    c = _Client()
    monkeypatch.setattr(HP, "_svc_headers", lambda: dict(AUTH))
    monkeypatch.setattr(HP, "_client", lambda: c)
    monkeypatch.setattr(HP, "_universe", lambda: ["AAA", "BBB"])
    monkeypatch.setattr(HP, "_PACE", 0)
    monkeypatch.setattr(HP.time, "sleep", lambda s: None)
    from api.routers import bars as _B
    monkeypatch.setattr(_B, "calendar_last_sealed_day", lambda: "2026-11-17")   # D is stamped by the calendar
    return c


def test_the_boundary_read_carries_the_service_token(edge):
    assert HP._market_last_sealed(edge, "W") == "2026-11-17"   # W/M are read from a reference symbol
    assert edge.calls[0][1] == AUTH


def test_a_pass_warms_every_symbol_and_timeframe_on_the_browser_s_url(edge):
    stats = HP.prewarm_pass()
    assert stats["requests"] == 6 and stats["ok"] == 6 and stats["err"] == 0
    warmed = [u for u, h in edge.calls if "&d=" in u]
    # (2026-12-09) with the URL revision the browser sends too (`&r=`, since 8809c783ff): this line predated it
    assert f"https://uctintelligence.com/api/bars-history/AAA?tf=D&bars=12500&d=2026-11-17&r={HP.URL_REV}" in warmed
    assert all(h == AUTH for _u, h in edge.calls)


def test_a_pass_that_warms_nothing_is_an_error_not_complete(edge, monkeypatch, caplog):
    monkeypatch.setattr(HP, "_svc_headers", lambda: {})          # the token missing: every read refused
    with caplog.at_level(logging.INFO, logger="history_prewarm"):
        stats = HP.prewarm_pass()
    assert stats["ok"] == 0                                    # D is still asked (calendar), and refused
    assert any(r.levelno == logging.ERROR and "warmed NOTHING" in r.getMessage() for r in caplog.records)
    assert not any("sweep complete" in r.getMessage() for r in caplog.records)


# ── when a pass runs: on the daily rollover, not 24 h after boot (2026-11-19) ──────────────────────

def test_a_pass_is_due_when_the_daily_boundary_moves():
    t = 1_000_000.0
    assert HP.pass_due("2026-11-17", "", 0.0, t)                       # the first pass after a boot
    assert not HP.pass_due("2026-11-17", "2026-11-17", t, t + 600)     # warmed, nothing moved
    assert HP.pass_due("2026-11-18", "2026-11-17", t, t + 600)         # midnight ET: every daily URL is new
    assert not HP.pass_due("", "2026-11-17", t, t + 600)               # an unreadable boundary decides nothing


def test_the_interval_is_only_a_backstop():
    t = 1_000_000.0
    assert HP.pass_due("2026-11-17", "2026-11-17", t, t + 24 * 3600, interval=24 * 3600)
    assert not HP.pass_due("", "", 0.0, t, interval=24 * 3600)         # never warmed and blind: wait


# ── the warmed URL is the URL the browser asks for (2026-11-28 cloud sweep) ──────────────────────────────────────
def test_the_warmed_depth_IS_the_chart_s_fullBarsFor_for_every_sealed_tf():
    """`bars=` is part of the cached URL, so a depth that differs from the client's warms a URL nobody requests.
    ⚰️ M was restated as 2000 while the client asks 1200: no monthly history was ever warmed (edge M: 23 MISS / 3 HIT).
    Parsed from the client source, never restated here (a copy in the test would be a third authority)."""
    import pathlib
    import re
    src = (pathlib.Path(HP.__file__).resolve().parents[2] / "app" / "src" / "utils" / "barsBackfill.js"
           ).read_text(encoding="utf-8")
    body = re.search(r"export function fullBarsFor\(tf\)\s*\{(.*?)\n\}", src, re.S).group(1)
    client = {tf: int(n) for tf, n in re.findall(r"case '([A-Z0-9]+)':\s*return (\d+)", body)}
    for tf in HP._TFS:
        assert HP._FULL[tf] == client[tf], f"pre-warm asks {tf} bars={HP._FULL[tf]}, the chart asks bars={client[tf]}"


def test_the_warmed_depth_has_ONE_server_authority():
    from api.services import deep_history_warm
    assert HP._FULL is deep_history_warm._DEEP_TARGET


# ── the edge half of the credential (2026-11-29, bars_history.js) ──────────────────────────────────

def test_the_sweep_carries_a_SERVICE_edge_token_so_it_stocks_the_cache(monkeypatch):
    """The route runs the Worker now, and only an entitled read meets the zone's cache: a bearer alone reaches the
    origin uncached, so the sweep would answer 200 and stock nothing. The edge token must be a valid SERVICE token."""
    from api import chart_edge_token as cet
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    monkeypatch.setenv("CHART_EDGE_SECRET", "edge-secret")
    h = HP._svc_headers()
    assert h["Authorization"] == "Bearer s3cret"
    assert cet.verify(h["X-Chart-Edge-Token"], expect=cet.ENTITLEMENT_SERVICE)[0] == "VALID"


def test_no_edge_secret_means_no_edge_token_and_nothing_else_changes(monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    monkeypatch.delenv("CHART_EDGE_SECRET", raising=False)
    assert HP._svc_headers() == {"Authorization": "Bearer s3cret"}
