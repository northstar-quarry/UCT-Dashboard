"""The global history pre-warm (api/services/history_prewarm.py) really warms (2026-11-18).

Its boundary read went out without the service token after `/api/bars-history` became paid, was
refused (401) on every pass, and the sweep warmed nothing for weeks while logging "complete".
"""
import logging

import pytest

from api.services import history_prewarm as HP

AUTH = {"Authorization": "Bearer s3cret", "X-Chart-Edge-Token": "v1.edge.tok"}


class _Resp:
    def __init__(self, status, body=None, cf="MISS", edge="history-cache"):
        self.status_code, self._body, self.headers = status, body or {}, {"cf-cache-status": cf, "x-bars-edge": edge}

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
    monkeypatch.setattr(HP, "_svc_headers", lambda: {"X-Chart-Edge-Token": "t"})   # the bearer missing: every read refused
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


# ── 2026-12-11: the sweep stocked nothing for days, and re-read the boundary before every symbol ──────────────────

def test_no_edge_token_means_no_sweep_at_all(edge, monkeypatch, caplog):
    """Without the edge token the Worker sends every read to the origin with the cache bypassed (Cloudflare: DYNAMIC,
    ~65k reads a day, CHART_EDGE_SECRET unset on the worker service): a pass that can only load the origin is skipped,
    and says so as an ERROR."""
    monkeypatch.setattr(HP, "_svc_headers", lambda: dict(Authorization="Bearer s3cret"))
    with caplog.at_level(logging.INFO, logger="history_prewarm"):
        stats = HP.prewarm_pass()
    assert edge.calls == [] and stats["requests"] == 0 and stats["skipped"] == "no_edge_token"
    assert any(r.levelno == logging.ERROR and "SKIPPED" in r.getMessage() for r in caplog.records)


def test_a_pass_the_edge_did_not_take_as_entitled_is_an_error(edge, monkeypatch, caplog):
    """A token the Worker cannot verify (a CHART_EDGE_SECRET that differs from the Worker's) is answered by the origin
    (`X-Bars-Edge: history-origin`): 200s that stock nothing are an ERROR, never "complete"."""
    monkeypatch.setattr(_Client, "get", lambda self, url, headers=None: (
        self.calls.append((url, dict(headers or {}))) or _Resp(200, {"last_sealed": "2026-11-17"}, cf="DYNAMIC",
                                                              edge="history-origin")))
    with caplog.at_level(logging.INFO, logger="history_prewarm"):
        stats = HP.prewarm_pass()
    assert stats["ok"] == 6 and stats["stocked"] == 0 and stats["dynamic"] == 6
    assert any(r.levelno == logging.ERROR and "stocked NOTHING" in r.getMessage() for r in caplog.records)
    assert not any("sweep complete" in r.getMessage() for r in caplog.records)


def test_a_stocked_pass_counts_what_met_the_cache(edge, caplog):
    with caplog.at_level(logging.INFO, logger="history_prewarm"):
        stats = HP.prewarm_pass()
    assert stats["stocked"] == 6 and stats["dynamic"] == 0
    assert any("sweep complete" in r.getMessage() for r in caplog.records)


def test_no_running_build_is_not_a_wait_even_on_a_moving_clock():
    """⛔ `clock() - t0` is a few microseconds when no build runs, never 0, and the sweep read it as a wait (29caf87fc5):
    a moving clock, as in production, must still say "did not wait"."""
    ticks = iter(range(10_000))
    assert HP._wait_for_seed_build(sleep=lambda s: None, clock=lambda: next(ticks) * 1e-6, max_wait=3600) == 0.0


def test_the_boundary_is_read_once_per_timeframe_when_no_build_runs(edge, monkeypatch):
    """The production shape of the bug: with no build running, the W/M boundary (an uncached SPY read each) was read
    again before EVERY symbol. With the real wait helper on a clock that always moves (Linux's monotonic clock does
    between two reads; Windows' 15.6 ms tick often does not, which is why the rail supplies its own) it is read once per
    timeframe."""
    import functools
    import itertools
    from api.services import ffseed
    monkeypatch.setattr(ffseed, "building", lambda: False)
    ticks = itertools.count()
    monkeypatch.setattr(HP, "_wait_for_seed_build",
                        functools.partial(HP._wait_for_seed_build, clock=lambda: next(ticks) * 1e-6))
    monkeypatch.setattr(HP, "_universe", lambda: ["AAA", "BBB", "CCC", "DDD"])
    HP.prewarm_pass()
    boundary_reads = [u for u, _h in edge.calls if "&d=" not in u]
    assert len(boundary_reads) == 2, boundary_reads          # W and M once each (D comes from the calendar)
    assert len([u for u, _h in edge.calls if "&d=" in u]) == 12


# ── (2026-12-11) a token the Worker rejects stops the pass, not 11k reads later ──────────────────────────────────────

_RAISE = object()


def _edge_answers(monkeypatch, edges, then=None):
    """Every SWEEP read (`&d=`) answered 200 with the next `X-Bars-Edge` from `edges` (cycled, or `then` forever once
    they are used up when given); `_RAISE` makes that read raise. Boundary reads take nothing from the sequence
    (review of #4847, L4)."""
    import itertools
    seq = itertools.chain(edges, itertools.repeat(then)) if then else itertools.cycle(edges)

    def get(self, url, headers=None):
        self.calls.append((url, dict(headers or {})))
        if "&d=" not in url:
            return _Resp(200, {"last_sealed": "2026-11-17"})
        e = next(seq)
        if e is _RAISE:
            raise OSError("connection reset")
        r = _Resp(200, {"last_sealed": "2026-11-17"}, edge=e)
        r.headers["cf-ray"] = "8f00test-ORD"
        return r
    monkeypatch.setattr(_Client, "get", get)


def test_a_pass_stops_after_twenty_answers_in_a_row_the_edge_did_not_cache(edge, monkeypatch, caplog):
    _edge_answers(monkeypatch, ["history-origin"])
    monkeypatch.setattr(HP, "_universe", lambda: [f"S{i}" for i in range(100)])
    with caplog.at_level(logging.INFO, logger="history_prewarm"):
        stats = HP.prewarm_pass()
    assert HP._ABORT_AFTER_UNSTOCKED == 20
    assert stats["requests"] == 20 and stats["aborted"] == "edge_not_caching"
    assert len([u for u, _h in edge.calls if "&d=" in u]) == 20              # not one read after the stop, any tf
    errors = [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR]
    assert len(errors) == 1 and "ABORTED" in errors[0], errors                 # ONE error line (L3)
    assert "HTTP 200" in errors[0] and "8f00test-ORD" in errors[0]              # what it saw, and where (L2)
    assert not any("sweep complete" in r.getMessage() for r in caplog.records)


def test_a_stocked_answer_resets_the_count(edge, monkeypatch):
    _edge_answers(monkeypatch, ["history-origin"] * 19 + ["history-cache"])
    monkeypatch.setattr(HP, "_universe", lambda: [f"S{i}" for i in range(50)])
    stats = HP.prewarm_pass()
    assert "aborted" not in stats and stats["requests"] == 150


def test_a_failed_read_is_neutral_it_neither_counts_nor_resets(edge, monkeypatch):
    """A network failure says nothing about the token: 10 unstocked, a failure, 10 unstocked is 20 in a row."""
    _edge_answers(monkeypatch, ["history-origin"] * 10 + [_RAISE] + ["history-origin"] * 10, then="history-cache")
    monkeypatch.setattr(HP, "_universe", lambda: [f"S{i}" for i in range(100)])
    stats = HP.prewarm_pass()
    assert stats["aborted"] == "edge_not_caching" and stats["requests"] == 20 and stats["err"] == 1


def test_an_aborted_pass_never_marks_the_boundary_warmed():
    """(L1) An abort after stocking some is likely transient: the next check runs the pass again."""
    assert HP.pass_warmed({"ok": 6, "stocked": 6})
    assert not HP.pass_warmed({"ok": 40, "stocked": 15, "aborted": "edge_not_caching"})
    assert not HP.pass_warmed({"ok": 0})
