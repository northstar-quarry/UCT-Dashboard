"""
Release 4: the status board on the Support page can turn a light again.

Until now four of the five probes in api/routers/support_status.py called a function its module does not have
(`get_status`, `get_wire_data`), the `except` beside each call answered "operational", and so no light on the
board could ever turn. Pinned here:

- "Chart bars" turns "degraded" when the reconciler found, and repaired, twelve or more distinct chart series
  within its last two cycles; old drift, daily detect-only drift, a reconciler that is off or has not run, and a
  state that cannot be read leave it green;
- "Fundamentals" counts the LIST of flagged symbols (more than five);
- what a member reads beside a degraded light is plain words: none of our own terms, no symbol, no count;
- every function a probe calls on a module of api.services exists on that module (read from the source);
- the route answers the same shape, order and 30 second cache as before, with the owner's notice for
  members after them (2026-12-26: api/services/support_member_notice.py; None when there is none);
- every light on the board can turn (2026-12-26). Morning Wire, Stock Catalysts and Compass voice had nothing to
  read and always answered "operational"; they are gone, and the summary names the two parts that are measured
  where it used to say "All systems operational".

No network and no database: the two states are handed in.
"""
from __future__ import annotations

import ast
import importlib
import re
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import support_status
from api.services import bars_reconciliation, fundamentals_monitor, support_member_notice
from api.services.cache import cache

REPO = Path(__file__).resolve().parents[1]
SOURCE = (REPO / "api" / "routers" / "support_status.py").read_text("utf-8")
NOW = datetime(2026, 12, 23, 17, 0, tzinfo=timezone.utc).timestamp()
CYCLE = 1800                                             # the reconciler's cycle, in seconds
SERIES = ["NVDA", "AAPL", "MSFT", "AMD", "TSLA", "META", "AMZN", "GOOG", "NFLX", "AVGO", "CRM", "ORCL", "INTC"]
BARS_DETAIL = "We are re-checking some chart bars against our data provider. A few may update shortly."
FUNDAMENTALS_DETAIL = "Company figures for a few symbols are being refreshed."
GREEN = ("operational", None)


def _at(seconds_ago):
    """The stamp the reconciler writes: naive UTC, ISO, with a Z."""
    return datetime.fromtimestamp(NOW - seconds_ago, tz=timezone.utc).replace(tzinfo=None).isoformat() + "Z"


def _drift(ticker, tf="5", seconds_ago=60, fail_count=3):
    return {"ticker": ticker, "tf": tf, "fail_count": fail_count, "warn_count": 0, "healed_rows": fail_count,
            "at": _at(seconds_ago)}


def _state(drifts, **over):
    return {"enabled": True, "cycle_seconds": CYCLE, "cycles_completed": 9, "last_cycle_at": _at(30),
            "last_drift": list(drifts), "last_detect_drift": [], **over}


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    monkeypatch.setattr(support_status, "_now", lambda: NOW)
    cache.invalidate(support_status._cache_key())
    yield
    cache.invalidate(support_status._cache_key())


def test_bars_light_turns_on_twelve_fresh_drifting_series(monkeypatch):
    twelve = _state([_drift(sym) for sym in SERIES[:12]])
    assert support_status.BARS_DEGRADED_PAIRS == 12
    assert support_status._bars_light(twelve, NOW) == ("degraded", BARS_DETAIL)
    # A series is a symbol AND a timeframe: six symbols on two timeframes are twelve.
    assert support_status._bars_light(
        _state([_drift(sym, tf) for sym in SERIES[:6] for tf in ("5", "30")]), NOW) == ("degraded", BARS_DETAIL)
    # Within two cycles of now, to the second.
    edge = _state([_drift(sym, seconds_ago=2 * CYCLE) for sym in SERIES[:12]])
    assert support_status._bars_light(edge, NOW) == ("degraded", BARS_DETAIL)

    # The probe reads the reconciler's real function. raising=True: if that function is renamed, this fails.
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: twelve, raising=True)
    assert support_status._probe_bars() == {"name": "Chart bars", "status": "degraded", "detail": BARS_DETAIL}


def test_the_real_reconciler_state_has_the_keys_the_light_reads():
    real = bars_reconciliation.get_state()
    assert {"enabled", "cycle_seconds", "last_drift", "last_detect_drift"} <= set(real)
    assert isinstance(real["last_drift"], list) and float(real["cycle_seconds"]) > 0
    # And a drift it records carries the four fields counted, with the stamp in the form read here.
    before = {name: list(value) if isinstance(value, list) else value
              for name, value in bars_reconciliation.get_state().items()}
    try:
        bars_reconciliation._record_drift("ZZTEST", "5", 2, 0, 2)
        entry = bars_reconciliation.get_state()["last_drift"][-1]
    finally:
        with bars_reconciliation._state_lock:
            bars_reconciliation._state.update(
                last_drift=before["last_drift"], drift_detected_count=before["drift_detected_count"],
                rows_healed_total=before["rows_healed_total"])
    assert {"ticker", "tf", "fail_count", "at"} <= set(entry)
    age = datetime.now(timezone.utc).timestamp() - support_status._utc_seconds(entry["at"])
    assert -5 < age < 60                                                 # read as UTC, not as local time


def test_bars_light_stays_green_below_the_line_for_old_drift_and_for_daily_detect_only():
    light = support_status._bars_light
    assert light(_state([_drift(sym) for sym in SERIES[:11]]), NOW) == GREEN                      # eleven
    # Thirty entries, eleven series: the same series drifting again is still one series.
    assert light(_state([_drift(sym) for sym in SERIES[:11] * 3][:30]), NOW) == GREEN
    assert light(_state([_drift(sym.lower() if n % 2 else sym) for n, sym in enumerate(SERIES[:11] * 2)]), NOW) == GREEN
    # Older than two cycles, by one second.
    assert light(_state([_drift(sym, seconds_ago=2 * CYCLE + 1) for sym in SERIES]), NOW) == GREEN
    # Twelve, one of them old.
    assert light(_state([_drift(sym) for sym in SERIES[:11]] + [_drift("INTC", seconds_ago=3 * CYCLE)]), NOW) == GREEN
    # Looked at and found clean (warnings only): not drift.
    assert light(_state([_drift(sym, fail_count=0) for sym in SERIES]), NOW) == GREEN
    # Daily bars that were flagged and never repaired linger for days: they are not counted.
    assert light(_state([], last_detect_drift=[_drift(sym, "D") for sym in SERIES]), NOW) == GREEN
    # An entry whose time cannot be read is not counted either (and breaks nothing).
    for stamp in (None, "", "yesterday", 1766500000, "2026-12-23T16:59:00", "2026-12-23T16:59:00+00:00"):
        unread = _state([{**_drift(sym), "at": stamp} for sym in SERIES])
        assert light(unread, NOW) == GREEN, stamp


def test_bars_light_is_green_when_the_reconciler_is_off_or_new(monkeypatch):
    light = support_status._bars_light
    many = [_drift(sym) for sym in SERIES]
    assert light(_state(many), NOW)[0] == "degraded"                     # the control: these would turn it
    assert light(_state(many, enabled=False), NOW) == GREEN              # off (the default on a web server)
    assert light(_state([], cycles_completed=0, last_cycle_at=None), NOW) == GREEN      # on, never ran
    for unreadable in (None, {}, [], "state", _state(many, cycle_seconds=None), _state(many, cycle_seconds=0),
                       _state(many, cycle_seconds="soon"), _state("not a list"), _state([None, 5, "x"]),
                       _state([{**_drift("NVDA"), "fail_count": "many"}] * 12)):
        assert light(unreadable, NOW) == GREEN, unreadable

    def broken():
        raise RuntimeError("no state")
    monkeypatch.setattr(bars_reconciliation, "get_state", broken, raising=True)
    assert support_status._probe_bars() == {"name": "Chart bars", "status": "operational", "detail": None}


def test_fundamentals_light_counts_the_flagged_list(monkeypatch):
    light = support_status._fundamentals_light
    assert light({"flagged_current": SERIES[:6]}) == ("degraded", FUNDAMENTALS_DETAIL)
    assert light({"flagged_current": SERIES[:5]}) == GREEN               # five is not "more than five"
    assert light({"flagged_current": []}) == GREEN
    # The old probe compared the list itself with 5. A number, or anything that is no list, turns nothing.
    for unreadable in (None, {}, {"flagged_current": 9}, {"flagged_current": None}, {"flagged_current": "NVDAAAPL"},
                       {"flagged": SERIES}):
        assert light(unreadable) == GREEN, unreadable

    assert isinstance(fundamentals_monitor.get_state()["flagged_current"], list)       # what the real one holds
    monkeypatch.setattr(fundamentals_monitor, "get_state", lambda: {"flagged_current": SERIES[:6]}, raising=True)
    assert support_status._probe_fundamentals() == {
        "name": "Fundamentals", "status": "degraded", "detail": FUNDAMENTALS_DETAIL}

    def broken():
        raise RuntimeError("no state")
    monkeypatch.setattr(fundamentals_monitor, "get_state", broken, raising=True)
    assert support_status._probe_fundamentals() == {"name": "Fundamentals", "status": "operational", "detail": None}


def test_degraded_details_are_plain_words():
    bars = support_status._bars_light(_state([_drift(sym) for sym in SERIES]), NOW)[1]
    figures = support_status._fundamentals_light({"flagged_current": SERIES})[1]
    assert (bars, figures) == (BARS_DETAIL, FUNDAMENTALS_DETAIL)
    for detail in (bars, figures):
        assert not re.search(r"reconcil|cells?\b|cycle|drift|heal|flagged|audit", detail, re.I), detail
        assert not any(sym in detail for sym in SERIES), detail          # no symbol of the state it was made from
        assert not re.search(r"\d", detail), detail                      # and no count of ours
        assert chr(0x2014) not in detail and len(detail) < 100
        assert detail[0].isupper() and detail.endswith(".")


def test_every_light_on_the_board_can_turn(monkeypatch):
    # A light with nothing behind it answered "operational" through an outage of the thing it named.
    probes = {name: value for name, value in vars(support_status).items()
              if name.startswith("_probe_") and callable(value)}
    assert list(support_status.PROBES) == [support_status._probe_bars, support_status._probe_fundamentals]
    assert set(probes.values()) == set(support_status.PROBES)             # no probe is left beside the board
    for gone in ("Morning Wire", "Stock Catalysts", "Compass voice"):
        assert f'"{gone}"' not in SOURCE, gone                            # (the note saying why they went may name them)

    # Each one reads a state of a service (a probe that reads nothing can only ever say "operational")...
    functions = [node for node in ast.parse(SOURCE).body
                 if isinstance(node, ast.FunctionDef) and node.name in probes]
    assert len(functions) == len(probes)
    for function in functions:
        assert _calls_on_service_modules(ast.get_source_segment(SOURCE, function)), function.name
    assert not _calls_on_service_modules('def _probe_wire():\n    return {"status": "operational"}\n')   # the control
    # ...and that state turns it: green, then degraded, by name.
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: _state([]), raising=True)
    monkeypatch.setattr(fundamentals_monitor, "get_state", lambda: {"flagged_current": []}, raising=True)
    assert [(p["name"], p["status"]) for p in (probe() for probe in support_status.PROBES)] == [
        ("Chart bars", "operational"), ("Fundamentals", "operational")]
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: _state([_drift(sym) for sym in SERIES]))
    monkeypatch.setattr(fundamentals_monitor, "get_state", lambda: {"flagged_current": SERIES[:6]})
    assert [(p["name"], p["status"]) for p in (probe() for probe in support_status.PROBES)] == [
        ("Chart bars", "degraded"), ("Fundamentals", "degraded")]


def test_the_summary_claims_only_what_is_measured():
    labels = support_status.LABELS
    assert set(labels) == {"operational", "degraded", "outage"}
    assert labels["operational"] == "Charts and company figures are working"
    for label in labels.values():
        assert not re.search(r"all systems|everything", label, re.I), label
        assert chr(0x2014) not in label and chr(0x2013) not in label and len(label) < 50


def _calls_on_service_modules(source):
    """[(module, attribute)] for every call `alias.attribute(...)` where `alias` was imported from api.services."""
    tree = ast.parse(source)
    aliases = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and (node.module or "").startswith("api.services"):
            for alias in node.names:
                aliases[alias.asname or alias.name] = (node.module, alias.name)
    calls = []
    for node in ast.walk(tree):
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and isinstance(node.func.value, ast.Name) and node.func.value.id in aliases):
            calls.append((aliases[node.func.value.id], node.func.attr))
    return calls


def _missing(calls):
    gone = []
    for (module, name), attribute in calls:
        try:
            owner = importlib.import_module(f"{module}.{name}")          # from api.services import a_module
        except ModuleNotFoundError:
            owner = getattr(importlib.import_module(module), name)       # from api.services.x import an_object
        if not hasattr(owner, attribute):
            gone.append(f"{name}.{attribute}")
    return gone


def test_every_probe_reads_a_function_that_exists():
    calls = _calls_on_service_modules(SOURCE)
    assert {(name, attribute) for (_, name), attribute in calls} == {
        ("bars_reconciliation", "get_state"), ("fundamentals_monitor", "get_state"), ("cache", "get"), ("cache", "set"),
        # 2026-12-26: the owner's notice for members, and the cache dropped when he posts or takes one down
        ("support_member_notice", "get_notice"), ("cache", "invalidate")}
    assert _missing(calls) == []
    # The walker can say "missing": these are the calls this file made before Release 4.
    before = ("from api.services import bars_reconciliation, fundamentals_monitor\n"
              "from api.services import engine as eng\n"
              "def probe():\n"
              "    return bars_reconciliation.get_status(), fundamentals_monitor.get_status(), eng.get_wire_data()\n")
    assert _missing(_calls_on_service_modules(before)) == [
        "bars_reconciliation.get_status", "fundamentals_monitor.get_status", "engine.get_wire_data"]


def test_status_route_shape_is_unchanged(monkeypatch):
    app = FastAPI()
    app.include_router(support_status.router)
    client = TestClient(app)
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: _state([]), raising=True)
    monkeypatch.setattr(fundamentals_monitor, "get_state", lambda: {"flagged_current": []}, raising=True)
    monkeypatch.setattr(support_member_notice, "get_notice", lambda: None, raising=True)
    cache.invalidate(support_status._cache_key())

    answer = client.get("/api/support/status")                           # public: no session is sent
    assert answer.status_code == 200
    body = answer.json()
    assert list(body) == ["status", "label", "checked_at", "components", "notice"]
    assert body["notice"] is None
    assert (body["status"], body["label"], body["checked_at"]) == (
        "operational", "Charts and company figures are working", NOW)
    assert body["components"] == [
        {"name": name, "status": "operational", "detail": None} for name in ("Chart bars", "Fundamentals")]

    # Kept for 30 seconds: a change in the state is not read again within it.
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: _state([_drift(sym) for sym in SERIES]))
    assert client.get("/api/support/status").json() == body
    cache.invalidate(support_status._cache_key())
    turned = client.get("/api/support/status").json()
    assert (turned["status"], turned["label"]) == ("degraded", "Some services are degraded")
    assert turned["components"][0] == {"name": "Chart bars", "status": "degraded", "detail": BARS_DETAIL}
    assert [c["status"] for c in turned["components"][1:]] == ["operational"]
    entry = cache.entry(support_status._cache_key())
    assert entry is not None and entry[0] == turned


def test_the_notice_rides_the_status_and_never_fails_it(monkeypatch):
    """What the owner posted is handed to anyone who asks (the route needs no sign-in): its words and when it
    was posted, nothing else. A notice that cannot be read is no notice, and the board still answers."""
    held = {"text": "Charts are slow right now. We are on it.", "posted_at": "2026-12-26 03:00:00",
            "expires_at": "2026-12-27 03:00:00"}
    monkeypatch.setattr(support_member_notice, "get_notice", lambda: held, raising=True)
    assert support_status._notice() == {"text": held["text"], "posted_at": held["posted_at"]}

    monkeypatch.setattr(support_member_notice, "get_notice", lambda: None, raising=True)
    assert support_status._notice() is None

    def broken():
        raise RuntimeError("no store")
    monkeypatch.setattr(support_member_notice, "get_notice", broken, raising=True)
    assert support_status._notice() is None

    app = FastAPI()
    app.include_router(support_status.router)
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: _state([]), raising=True)
    monkeypatch.setattr(fundamentals_monitor, "get_state", lambda: {"flagged_current": []}, raising=True)
    cache.invalidate(support_status._cache_key())
    body = TestClient(app).get("/api/support/status").json()
    assert (body["status"], body["notice"]) == ("operational", None)
    cache.invalidate(support_status._cache_key())


def test_posting_or_clearing_a_notice_drops_the_cached_status(monkeypatch):
    """The board is kept for 30 seconds. A notice he posts must not wait those out, and one he takes down must
    not be read for 30 seconds more: forget_cached_status() is what the two routes call."""
    app = FastAPI()
    app.include_router(support_status.router)
    client = TestClient(app)
    monkeypatch.setattr(bars_reconciliation, "get_state", lambda: _state([]), raising=True)
    monkeypatch.setattr(fundamentals_monitor, "get_state", lambda: {"flagged_current": []}, raising=True)
    monkeypatch.setattr(support_member_notice, "get_notice", lambda: None, raising=True)
    cache.invalidate(support_status._cache_key())
    assert client.get("/api/support/status").json()["notice"] is None

    posted = {"text": "Alerts are delayed.", "posted_at": "2026-12-26 03:00:00", "expires_at": "2026-12-27 03:00:00"}
    monkeypatch.setattr(support_member_notice, "get_notice", lambda: posted, raising=True)
    assert client.get("/api/support/status").json()["notice"] is None             # still the kept answer
    support_status.forget_cached_status()
    assert client.get("/api/support/status").json()["notice"] == {
        "text": "Alerts are delayed.", "posted_at": "2026-12-26 03:00:00"}
    cache.invalidate(support_status._cache_key())
