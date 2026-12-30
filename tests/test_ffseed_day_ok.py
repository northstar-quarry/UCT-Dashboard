"""THE DAILY MARK `day_ok` (api/services/ffseed_day_ok.py): a quiet ticker's daily copy is named only when the newest row the
SERVER holds is the newest row of the copy.

Pinned: the copies our own proof got wrong (KAZR, LVWR: the server held a row of the missing day) are never named; an answer
bars-api did not make sure of says nothing; a rebuild is marked from the answers held, by value; the list lives on the D
entry its pack is named by, and nothing else of the manifest changes; off, dry, the hours it may read in.
"""
import hashlib
import json
import logging
import re
import threading
from datetime import date, datetime, timedelta, timezone
from urllib.parse import parse_qs, unquote, urlsplit
from zoneinfo import ZoneInfo

import pytest

from api.services import data_sync, ffseed, ffseed_day_ok as dk, ffseed_dfirst, ffseed_format as fmt, ffseed_served as sv

ET = ZoneInfo("America/New_York")
WED = date(2026, 11, 18)
B1, B2 = "20261119T0344Z", "20261119T0830Z"
NIGHT = datetime(2026, 11, 18, 22, 50, tzinfo=ET).timestamp()          # the packs of Wednesday's session are out
OPEN = datetime(2026, 11, 19, 4, 0, tzinfo=ET).timestamp()             # the next session's extended hours begin


def _day(n, asof=WED):
    """The session `n` before `asof` (0: that day)."""
    d = asof
    while n:
        d -= timedelta(days=1)
        n -= d.weekday() < 5
    return d.isoformat()


def _row(day, c=10.0, v=1200):
    return {"t": day, "o": c, "h": round(c + 0.25, 2), "l": round(c - 0.25, 2), "c": round(c + 0.1, 2), "v": v}


def _series(ends, n=30, asof=WED, c=10.0):
    """`n` daily rows, the newest `ends` sessions before `asof`."""
    return [_row(_day(k, asof), round(c + 0.01 * k, 2), 1000 + k) for k in range(ends + n - 1, ends - 1, -1)]


#: main: 13 copies that end on the session, three that end before it; the wider list: four and one
MAIN = {**{f"A{i:02d}": _series(0, c=20.0 + i) for i in range(13)},
        "QADR": _series(1, c=5.0), "PSET": _series(2, c=6.0), "LIMI": _series(4, c=7.0)}
WIDER = {**{f"Z{i:02d}": _series(0) for i in range(4)}, "WENNW": _series(3, c=2.0)}


class Clock:
    def __init__(self, at):
        self.t = at

    def now(self):
        return self.t

    def mono(self):
        return self.t - 1000.0

    def sleep(self, s):
        self.t += max(0.0, s)


class Door:
    """The public door: {symbol: the daily the server holds}, and the layer each answer names. Any request that is not the
    one plain daily read fails the test."""

    def __init__(self, clock, rows):
        self.clock, self.rows, self.calls, self.layer, self.script = clock, dict(rows), [], "fetch", {}
        self.took = 0.4

    def fetch(self, path):
        u = urlsplit(path)
        sym = unquote(u.path.rsplit("/", 1)[1])
        assert u.path.startswith("/api/bars/") and parse_qs(u.query) == {"tf": ["D"], "bars": ["9"]}, path
        self.calls.append((self.clock.t, sym))
        self.clock.sleep(self.took)
        todo = self.script.get(sym)
        if todo:
            got = todo.pop(0)
            if isinstance(got, tuple):
                return got
            return self.answer(sym, layer=got)
        return self.answer(sym)

    def answer(self, sym, layer="", edge="tier"):
        layer = self.layer if layer == "" else layer
        rows = self.rows.get(sym) or []
        head = {"x-bars-edge": edge}
        if layer:
            head["server-timing"] = f'total;dur=12.1, bars;desc="{layer}"'
        return 200, head, json.dumps({"ticker": sym, "tf": "D", "bars": rows[-9:], "history_rev": 7,
                                      **({} if rows else {"no_data": True})}).encode()

    def asked(self):
        return [s for _t, s in self.calls]


def _pack(table, build, asof=WED):
    pb = fmt.PackBuilder("D", asof=asof.isoformat(), build=build, depth=350)
    for sym, rows in table.items():
        pb.add_served(sym, rows)
    return pb.finish()


def _publish(store, build=B1, main=None, wider=None, asof=WED, v2=False):
    """A build's packs and its manifest in the bucket: `latest.json` as `ffseed` writes it."""
    m = {"v": 1, "kind": "ffseed", "build": build, "asof": asof.isoformat(), "tfs": {}, "ext": {}, "splits": {"session": "x"}}
    todo = [("tfs", f"ffseed/{build}/D.ffs", main or MAIN, m), ("ext", f"ffseed/{build}/ext/D.ffs", wider or WIDER, m)]
    if v2:
        m["v2"] = {"tfs": {}}
        todo.append(("tfs", f"ffseed/{build}/v2/D.ffs", {**(main or MAIN), "OLD": _series(1, c=3.0)}, m["v2"]))
    for side, key, table, into in todo:
        data = _pack(table, build, asof)
        store[key] = data
        into[side]["D"] = {"key": key, "url": "/" + key, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                           "symbols": len(table), "delta": {"base": "20261118T0344Z", "bytes": 5}}
    m["tfs"]["5"] = {"key": f"ffseed/{build}/5.ffs", "sha256": "5" * 64}
    store["ffseed/latest.json"] = json.dumps(m, sort_keys=True, separators=(",", ":")).encode()
    return m


class Inline(threading.Thread):
    """`threading.Thread`, run where it is started."""
    made = []

    def start(self):
        Inline.made.append(self)
        self.run()


@pytest.fixture
def world(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("FFSEED_DAY_OK", "1")
    for name in ("FFSEED_SERVED_DOOR", "FFSEED_SERVED_BASE"):
        monkeypatch.delenv(name, raising=False)
    store, puts, gets = {}, [], []
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: gets.append(key) or store.get(key))
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.append(k) or store.__setitem__(k, b) or True)
    clock = Clock(NIGHT)
    door = Door(clock, {**MAIN, **WIDER})
    real = dk._reader
    monkeypatch.setattr(dk, "_reader", lambda until, seen, **kw: real(
        until, seen, **{"fetch": door.fetch, "now": clock.now, "mono": clock.mono, "sleep": clock.sleep, **kw}))
    monkeypatch.setattr(dk, "_wall", clock.now)
    monkeypatch.setattr(dk.threading, "Thread", Inline)
    Inline.made = []

    class World:
        pass
    w = World()
    w.store, w.puts, w.gets, w.clock, w.door, w.path = store, puts, gets, clock, door, tmp_path / "ffseed_day_ok.json"
    w.manifest = lambda: json.loads(store["ffseed/latest.json"])
    w.lists = lambda m=None: ((m or w.manifest())["tfs"]["D"].get("day_ok"), (m or w.manifest())["ext"]["D"].get("day_ok"))

    def restart():
        dk._held = None
        dk._quiet.clear()
        dk._busy.clear()
    w.restart, w.reader = restart, real
    restart()
    yield w
    restart()


def _check(caplog):
    """The check's lines of the log: ({ticker: the newest row of its copy}, [part, parts] of each line)."""
    got, parts = {}, []
    for r in caplog.records:
        m = re.fullmatch(r"\[ffseed-dayok\] check as-of 2026-11-18 (\d+)/(\d+): (\{.*\})", r.getMessage())
        if m:
            got.update(json.loads(m[3]))
            parts.append((int(m[1]), int(m[2])))
    caplog.clear()
    return got, parts


# ---- the mark -------------------------------------------------------------------------------------------------

def test_a_quiet_copy_the_server_holds_nothing_newer_than_is_named_on_its_own_packs_entry(world, caplog):
    before = _publish(world.store)
    packs = {k: v for k, v in world.store.items() if k.endswith(".ffs")}
    with caplog.at_level(logging.WARNING):
        t = dk.run_due()
    assert t is Inline.made[0] and t.daemon and t.name == "ffseed-dayok" and len(Inline.made) == 1
    m = world.manifest()
    assert world.lists(m) == (["LIMI", "PSET", "QADR"], ["WENNW"])
    # nothing else of the manifest changed, no pack was written, and one upload did it
    m["tfs"]["D"].pop("day_ok"), m["ext"]["D"].pop("day_ok")
    assert m == before and world.puts == ["ffseed/latest.json"]
    assert {k: v for k, v in world.store.items() if k.endswith(".ffs")} == packs
    # asked: each copy that ends before the session, once, four seconds apart; never one that ends on it
    assert world.door.asked() == ["LIMI", "PSET", "QADR", "WENNW"]
    at = [t for t, _s in world.door.calls]
    assert [round(b - a, 1) for a, b in zip(at, at[1:])] == [4.0] * 3
    line = next(r.getMessage() for r in caplog.records if "quiet daily copies" in r.getMessage())
    assert 'asked 4 quiet daily copies' in line and 'named {"main": 3, "wider": 1} of {"main": 3, "wider": 1}' in line
    # the next turn has nothing to ask and nothing to write
    assert dk.run_due() is None and len(world.door.calls) == 4 and len(world.puts) == 1


def test_the_list_is_on_the_entry_a_reader_of_today_takes(world):
    """Two versions of the pack are published: today's reader lays the version 2 entry over the first (engine v2Overlay)."""
    _publish(world.store, v2=True)
    world.door.rows["OLD"] = _series(1, c=3.0)                             # (a copy only version 2 can hold)
    dk.run_due()
    m = world.manifest()
    assert m["v2"]["tfs"]["D"]["day_ok"] == ["LIMI", "OLD", "PSET", "QADR"]
    assert "day_ok" not in m["tfs"]["D"] and m["ext"]["D"]["day_ok"] == ["WENNW"]


def _changed(rows, **kw):
    return [*rows[:-1], {**rows[-1], **kw}]


Q = MAIN["QADR"]


@pytest.mark.parametrize("served, why", [
    ([*Q, _row(_day(0), 5.0)], "newer"),                                  # KAZR, LVWR: the server holds the missing day
    ([*Q, {**_row(_day(0), 5.0), "v": 0}], "newer"),                      # ...or a flat row with no volume
    (_changed(Q, v=Q[-1]["v"] + 1), "differs"),
    *[(_changed(Q, **{k: round(Q[-1][k] + 0.01, 2)}), "differs") for k in "ohlc"],
    (Q[:-1], "older"),
    ([], "no_rows"),
])
def test_a_copy_that_is_not_the_servers_is_never_named(world, caplog, served, why):
    _publish(world.store)
    world.door.rows["QADR"] = served
    with caplog.at_level(logging.WARNING):
        dk.run_due()
    assert world.lists() == (["LIMI", "PSET"], ["WENNW"])
    assert any(f'not named: {{"{why}": [1, ["QADR"]]}}' in r.getMessage() for r in caplog.records)


def test_a_copy_one_session_short_of_the_servers_is_never_named(world):
    """The copy ends two sessions before the pack's day, the server's one: both before it, and the copy lacks a bar."""
    _publish(world.store)
    world.door.rows["PSET"] = [*MAIN["PSET"], _row(_day(1), 6.0)]
    dk.run_due()
    assert world.lists() == (["LIMI", "QADR"], ["WENNW"])


@pytest.mark.parametrize("layer", ["stale-swr", "delta-deadline", "mem", "inflight-wait", "cold-bg", None])
def test_an_answer_the_server_did_not_make_sure_of_says_nothing(world, layer):
    """Its rows are the copy's, and a refresh may still be on its way behind it."""
    _publish(world.store)
    world.door.script["QADR"] = [layer, layer]
    dk.run_due()
    assert world.lists() == (["LIMI", "PSET"], ["WENNW"])
    at = [t for t, s in world.door.calls if s == "QADR"]
    assert len(at) == 2 and at[1] - at[0] >= dk.AGAIN_S, "asked once more, after the server let a cut refresh go"
    assert dk.run_due() is None and len(world.door.calls) == 5, "then not again that night"


@pytest.mark.parametrize("layer", ["fetch", "sqlite"])
def test_the_two_layers_that_are_its_word(world, layer):
    _publish(world.store)
    world.door.layer = layer
    dk.run_due()
    assert world.lists() == (["LIMI", "PSET", "QADR"], ["WENNW"])


def test_a_second_answer_that_is_sure_counts_and_one_from_elsewhere_never_does(world):
    _publish(world.store)
    world.door.script["QADR"] = ["stale-swr"]
    world.door.script["PSET"] = [world.door.answer("PSET", edge="web")] * 20      # the edge answered from the web pod
    dk.run_due()
    assert world.lists() == (["LIMI", "QADR"], ["WENNW"])


# ---- a rebuild --------------------------------------------------------------------------------------------------

def test_a_rebuild_of_the_session_is_marked_by_value_without_a_read(world):
    _publish(world.store)
    world.door.rows["LIMI"] = [*MAIN["LIMI"], _row(_day(2), 7.0)]                 # a bar the copy lacked
    dk.run_due()
    assert world.lists()[0] == ["PSET", "QADR"]
    # the pre-open pass publishes the packs again: LIMI's copy has the bar now, PSET's last one was changed
    main = {**MAIN, "LIMI": [*MAIN["LIMI"], _row(_day(2), 7.0)], "PSET": _changed(MAIN["PSET"], v=5)}
    _publish(world.store, B2, main=main)
    assert world.lists() == (None, None)
    n = len(world.door.calls)
    assert dk.run_due() is None and len(world.door.calls) == n, "nothing is asked again"
    assert world.lists() == (["LIMI", "QADR"], ["WENNW"])


def test_an_entry_that_was_replaced_while_it_was_asked_about_is_left_alone(world, caplog):
    _publish(world.store)
    first = world.door.fetch

    def fetch(path):
        if not world.door.calls:
            _publish(world.store, B2, main={**MAIN, "QADR": _series(0, c=5.0)})
        return first(path)
    world.door.fetch = fetch
    with caplog.at_level(logging.WARNING):
        dk.run_due()
        assert world.manifest()["build"] == B2 and world.lists() == (None, None) and world.puts == []
        assert _check(caplog) == ({}, []), "QADR's copy of the old pack is nobody's any more: not to be checked"
        dk.run_due()
        assert world.lists() == (["LIMI", "PSET"], ["WENNW"]), "the next turn judges the new packs"
        assert sorted(_check(caplog)[0]) == ["LIMI", "PSET", "WENNW"]


def test_a_new_session_begins_with_no_answer(world):
    _publish(world.store)
    dk.run_due()
    thu = date(2026, 11, 19)
    world.clock.t = datetime(2026, 11, 19, 22, 50, tzinfo=ET).timestamp()
    main = {**{s: _series(0, asof=thu) for s in "ABCDEFGHI"}, "QADR": MAIN["QADR"]}
    _publish(world.store, "20261120T0344Z", main=main, wider={**{s: _series(0, asof=thu) for s in "JKLM"}, "WENNW": WIDER["WENNW"]},
             asof=thu)
    world.door.calls.clear()
    world.door.rows["QADR"] = [*MAIN["QADR"], _row(thu.isoformat(), 5.0)]
    dk.run_due()
    assert world.door.asked() == ["QADR", "WENNW"] and world.lists() == (None, ["WENNW"])


# ---- off, dry -----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("value", [None, "0", "", "yes"])
def test_off_reads_nothing_and_writes_nothing(world, monkeypatch, value):
    _publish(world.store)
    monkeypatch.delenv("FFSEED_DAY_OK") if value is None else monkeypatch.setenv("FFSEED_DAY_OK", value)
    assert dk.mode() == "off" and dk.run_due() is None
    assert world.gets == world.puts == world.door.calls == [] and not world.path.exists()


def test_dry_asks_and_says_and_changes_no_byte(world, monkeypatch, caplog):
    _publish(world.store)
    monkeypatch.setenv("FFSEED_DAY_OK", "dry")
    was = world.store["ffseed/latest.json"]
    with caplog.at_level(logging.WARNING):
        dk.run_due()
    assert len(world.door.calls) == 4 and world.puts == [] and world.store["ffseed/latest.json"] == was
    assert any("dry as-of 2026-11-18" in r.getMessage() and '"main": 3' in r.getMessage() for r in caplog.records)


def test_a_published_list_is_taken_back_when_the_switch_leaves_1(world, monkeypatch, caplog):
    before = _publish(world.store)
    dk.run_due()
    monkeypatch.setenv("FFSEED_DAY_OK", "dry")
    with caplog.at_level(logging.WARNING):
        _check(caplog)
        dk.run_due()
        assert _check(caplog) == ({}, []), "a list taken back is none to check"
    assert world.manifest() == before, "dry"
    monkeypatch.setenv("FFSEED_DAY_OK", "1")
    dk.run_due()
    assert world.lists()[0] and len(world.door.calls) == 4, "on again: from the answers held"
    monkeypatch.setenv("FFSEED_DAY_OK", "0")
    # an upload that fails is tried again at the next turn
    with monkeypatch.context() as c:
        c.setattr(data_sync, "put_bytes", lambda *a: False)
        dk.run_due()
        assert world.lists()[0] and world.path.exists()
    dk.run_due()
    assert world.manifest() == before and not world.path.exists()
    n = len(world.gets)
    assert dk.run_due() is None and len(world.gets) == n, "then nothing is read"


# ---- the hours ----------------------------------------------------------------------------------------------------

def test_nothing_is_asked_at_the_next_sessions_extended_open_or_after_it_nor_in_market_hours(world):
    _publish(world.store)
    for at in (OPEN, OPEN + 3600.0, datetime(2026, 11, 19, 11, 0, tzinfo=ET).timestamp()):
        world.clock.t = at
        assert dk.run_due() is None and world.door.calls == [], at
    # (a pack published late on a day whose session is running: the programme's hours)
    fri = date(2026, 11, 27)                                                  # a half day: 13:00 ET; next Monday
    _publish(world.store, "20261127T1900Z", main={**{s: _series(0, asof=fri) for s in "ABCDE"}, "QADR": _series(1, asof=fri)},
             wider={"J": _series(0, asof=fri)}, asof=fri)
    world.clock.t = datetime(2026, 11, 27, 19, 30, tzinfo=timezone.utc).timestamp()
    assert dk.run_due() is None and world.door.calls == []


def test_reads_the_open_cuts_leave_the_rest_unasked_and_what_was_answered_stands(world, caplog):
    _publish(world.store)
    world.clock.t = OPEN - 5.5
    with caplog.at_level(logging.WARNING):
        dk.run_due()
    assert world.door.asked() == ["LIMI", "PSET"] and world.lists() == (["LIMI", "PSET"], None)
    assert any("stopped: deadline" in r.getMessage() and '"not-asked": [2, ["QADR", "WENNW"]]' in r.getMessage() for r in caplog.records)
    assert sorted(json.loads(world.path.read_text())["rows"]) == ["LIMI", "PSET"]


def test_a_ticker_the_second_round_did_not_come_to_is_not_filed_as_asked(world, caplog):
    """Every answer of the first round is unsure; the hour comes behind the first one of the second. The three that were not
    asked again are asked at the next turn, not in 12 hours."""
    _publish(world.store)
    world.door.layer = "mem"
    world.door.script = {"LIMI": ["mem", "fetch"]}
    real = world.door.answer

    def answer(*a, **k):
        if len(world.door.calls) == 5:
            world.clock.t = OPEN
        return real(*a, **k)
    world.door.answer = answer
    with caplog.at_level(logging.WARNING):
        dk.run_due()
    assert world.door.asked() == ["LIMI", "PSET", "QADR", "WENNW", "LIMI"] and world.lists() == (["LIMI"], None)
    assert sorted(json.loads(world.path.read_text())["rows"]) == ["LIMI"]
    assert any('"not-asked": [3, ["PSET", "QADR", "WENNW"]]' in r.getMessage() for r in caplog.records)


def test_a_slow_answer_costs_a_short_rest(world):
    """An answer that waited for the vendor takes seconds, and nearly all of them do: the store read's rest of 30 s behind each
    would keep 950 tickers from being asked in one night."""
    _publish(world.store)
    world.door.took = 3.0
    dk.run_due()
    at = [t for t, _s in world.door.calls]
    assert [round(b - a, 1) for a, b in zip(at, at[1:])] == [8.0] * 3, "the answer's 3 seconds and a rest of 5"
    assert world.lists() == (["LIMI", "PSET", "QADR"], ["WENNW"])


def test_a_restart_goes_on_from_the_answers_on_disk(world):
    _publish(world.store)
    world.clock.t = OPEN - 5.5
    dk.run_due()
    world.restart()
    world.clock.t = NIGHT
    dk.run_due()
    assert world.door.asked() == ["LIMI", "PSET", "QADR", "WENNW"] and world.lists() == (["LIMI", "PSET", "QADR"], ["WENNW"])
    # a file that is no such record is none
    for junk in ("{", "[]", '{"rows": 3}'):
        world.restart()
        world.path.write_text(junk)
        world.door.calls.clear()
        dk.run_due()
        assert len(world.door.calls) == 4, junk


def test_over_a_weekend_they_are_asked_again_and_a_late_bar_takes_the_mark_back(world):
    fri = date(2026, 11, 20)
    main = {**{s: _series(0, asof=fri) for s in "ABCDEFGHI"}, "QADR": _series(1, asof=fri), "PSET": _series(2, asof=fri)}
    wider = {**{s: _series(0, asof=fri) for s in "JKLM"}, "WENNW": _series(1, asof=fri)}
    world.door.rows.update({s: rows for t in (main, wider) for s, rows in t.items()})
    _publish(world.store, "20261121T0344Z", main=main, wider=wider, asof=fri)
    world.clock.t = datetime(2026, 11, 20, 22, 50, tzinfo=ET).timestamp()
    dk.run_due()
    assert world.lists() == (["PSET", "QADR"], ["WENNW"])
    world.door.rows["QADR"] = [*main["QADR"], _row("2026-11-20", 5.0)]          # the fallback vendor's row, on Saturday
    world.clock.t += dk.RECHECK_S - 60.0
    assert dk.run_due() is None and world.lists()[0] == ["PSET", "QADR"]
    world.clock.t += 120.0
    dk.run_due()
    assert world.lists() == (["PSET"], ["WENNW"]) and len(world.door.calls) == 6


def test_a_weekend_is_two_rounds_of_reads_not_five(world):
    """Behind each read bars-api downloads the ticker's whole daily history from Yahoo: a look every hour from Friday
    evening to Monday 04:00 ET asks each quiet ticker twice."""
    fri = date(2026, 11, 20)
    main = {**{s: _series(0, asof=fri) for s in "ABCDEFGHI"}, "QADR": _series(1, asof=fri)}
    wider = {**{s: _series(0, asof=fri) for s in "JKLM"}, "WENNW": _series(1, asof=fri)}
    world.door.rows.update({s: rows for t in (main, wider) for s, rows in t.items()})
    _publish(world.store, "20261121T0344Z", main=main, wider=wider, asof=fri)
    world.clock.t = datetime(2026, 11, 20, 22, 50, tzinfo=ET).timestamp()
    while world.clock.t < datetime(2026, 11, 23, 4, 0, tzinfo=ET).timestamp():
        dk.run_due()
        world.clock.t += 3600.0
    assert sorted(world.door.asked()) == ["QADR", "QADR", "WENNW", "WENNW"]


# ---- what can go wrong -----------------------------------------------------------------------------------------------

def _last(rows):
    return [rows[-1]["t"], *(rows[-1][k] for k in "ohlcv")]


def test_each_published_list_is_said_with_the_rows_a_check_from_outside_compares(world, monkeypatch, caplog):
    _publish(world.store)
    world.door.rows["LIMI"] = [*MAIN["LIMI"], _row(_day(2), 7.0)]                 # (not named)
    with caplog.at_level(logging.WARNING):
        dk.run_due()
        assert _check(caplog) == ({s: _last(t[s]) for t, s in ((MAIN, "PSET"), (MAIN, "QADR"), (WIDER, "WENNW"))}, [(1, 1)])
        dk.run_due()
        assert _check(caplog) == ({}, []), "nothing was published"
        # a rebuild: PSET trades in it, LIMI's copy has the bar now
        main = {**MAIN, "LIMI": world.door.rows["LIMI"], "PSET": _series(0, c=6.0)}
        _publish(world.store, B2, main=main)
        dk.run_due()
        assert _check(caplog)[0] == {"LIMI": _last(main["LIMI"]), "QADR": _last(MAIN["QADR"]), "WENNW": _last(WIDER["WENNW"])}
        monkeypatch.setenv("FFSEED_DAY_OK", "0")                                  # taken back: nothing to check
        dk.run_due()
        assert _check(caplog) == ({}, [])
        monkeypatch.setenv("FFSEED_DAY_OK", "dry")                                # dry: what it would name
        dk.run_due()
        assert sorted(_check(caplog)[0]) == ["LIMI", "QADR", "WENNW"] and world.lists() == (None, None)


@pytest.mark.parametrize("main, wider, want", [(80, 800, (50, 50)), (30, 800, (30, 70)), (300, 20, (80, 20)), (10, 5, (10, 5)), (0, 0, (0, 0))])
def test_the_check_is_of_a_hundred_at_most_spread_over_both_lists(world, caplog, main, wider, want):
    rows = {s: [_day(1), 1.0, 2.0, 0.5, 1.5, k] for k, s in enumerate([f"M{i:03d}" for i in range(main)] + [f"W{i:03d}" for i in range(wider)])}
    dk._held = {"asof": "2026-11-18", "rows": {s: [NIGHT, r, "fetch"] for s, r in rows.items()}}
    dk._quiet.update({x: {"asof": "2026-11-18", "symbols": 5000, "main": x == "m", "rows": {s: r for s, r in rows.items() if s[0].lower() == x}}
                      for x in "mw"})
    with caplog.at_level(logging.WARNING):
        dk._say_named("2026-11-18")
    got, parts = _check(caplog)
    assert (sum(s[0] == "M" for s in got), sum(s[0] == "W" for s in got)) == want
    assert got == {s: rows[s] for s in got} and parts == [(k + 1, len(parts)) for k in range(-(-sum(want) // 25))]
    if want[1] < wider:                                                            # spread: from the whole alphabet
        ws = [int(s[1:]) for s in sorted(got) if s[0] == "W"]
        assert ws[0] == 0 and ws[-1] >= wider - 2 * wider // want[1] and max(b - a for a, b in zip(ws, ws[1:])) <= wider // want[1] + 1


def test_a_pack_with_too_many_early_ends_is_a_fault_and_no_ticker_of_it_is_marked(world, caplog):
    main = {**{s: _series(0) for s in "ABC"}, "D": _series(1), "E": _series(1)}
    _publish(world.store, main=main)
    world.door.rows.update(main)
    with caplog.at_level(logging.ERROR):
        dk.run_due()
    assert world.door.asked() == ["WENNW"] and world.lists() == (None, ["WENNW"])
    assert any("2 of the 5 copies of the main D pack" in r.getMessage() for r in caplog.records)


def test_a_pack_that_cannot_be_read_and_a_failure_cost_nothing(world, monkeypatch, caplog):
    m = _publish(world.store)
    world.store[m["tfs"]["D"]["key"]] = b"not the pack"
    dk.run_due()
    assert world.lists() == (None, ["WENNW"]), "its sha256 is not the entry's: never used"
    with monkeypatch.context() as c, caplog.at_level(logging.ERROR):
        c.setattr(ffseed, "_read_published_manifest", lambda: 1 / 0)
        assert dk.run_due() is None
    with monkeypatch.context() as c, caplog.at_level(logging.ERROR):
        c.setattr(dk, "gather", lambda *a, **k: 1 / 0)
        dk._held = {"asof": WED.isoformat(), "rows": {}}
        dk.run_due()
    assert not dk._busy.is_set() and sum("no ticker is marked by this turn" in r.getMessage() for r in caplog.records) == 2
    monkeypatch.setattr(Inline, "start", lambda self: 1 / 0)                      # a thread that cannot start
    dk._held = {"asof": WED.isoformat(), "rows": {}}
    assert dk.run_due() is None and not dk._busy.is_set()


def test_a_list_whose_pack_cannot_be_read_now_stays_as_it_is(world):
    m = _publish(world.store)
    dk.run_due()
    assert world.lists() == (["LIMI", "PSET", "QADR"], ["WENNW"])
    world.restart()                                         # the worker restarts, and the bucket does not hand one pack over
    world.store.pop(m["ext"]["D"]["key"])
    puts = len(world.puts)
    assert dk.run_due() is None
    assert world.lists() == (["LIMI", "PSET", "QADR"], ["WENNW"]) and len(world.puts) == puts


def test_an_answer_about_another_session_says_nothing_of_this_one():
    """A ticker that stopped trading has the same newest row in both sessions' packs; the server may have a newer one since."""
    row = ["2026-11-10", 5.0, 5.25, 4.75, 5.1, 1004]
    q = {"asof": WED.isoformat(), "symbols": 9, "rows": {"QADR": row}}
    held = {"asof": "2026-11-17", "rows": {"QADR": [1.0, row, "fetch"]}}
    assert dk.marked(q, held) == [] and dk.marked(q, {**held, "asof": q["asof"]}) == ["QADR"]


def test_one_run_of_reads_at_a_time(world):
    _publish(world.store)
    dk._busy.set()
    assert dk.run_due() is None and world.gets == [] and world.door.calls == []


def test_the_answers_are_kept_as_they_come(world, monkeypatch):
    monkeypatch.setattr(dk, "SAVE_EVERY", 2)
    _publish(world.store)
    seen, real = [], dk._save
    monkeypatch.setattr(dk, "_save", lambda: (real(), seen.append(len(json.loads(world.path.read_text())["rows"]))))
    dk.run_due()
    assert seen == [2, 4, 4]


def test_the_answers_file_is_what_the_next_build_reads(world, monkeypatch):
    """The left-out step of the next D build reads it by name: a ticker the server is AHEAD on is asked again whole. Its
    fields, `dry` too, a null row for an answer that was none, and a session's rows stand until the packs of the next one."""
    monkeypatch.setenv("FFSEED_DAY_OK", "dry")
    _publish(world.store)
    ahead = _row(_day(1), 6.0)
    world.door.rows["PSET"] = [*MAIN["PSET"], ahead]
    world.door.script["QADR"] = ["stale-swr", "stale-swr"]
    dk.run_due()
    path = world.path.parent / "ffseed_day_ok.json"
    got = json.loads(path.read_text())
    assert set(got) == {"asof", "rows"} and got["asof"] == "2026-11-18" and sorted(got["rows"]) == ["LIMI", "PSET", "QADR", "WENNW"]
    at, row, layer = got["rows"]["PSET"]
    assert NIGHT <= at <= NIGHT + 60 and row == [_day(1), *(ahead[k] for k in "ohlcv")] and layer == "fetch"
    assert row[0] > MAIN["PSET"][-1]["t"], "the server is ahead of the copy"
    assert got["rows"]["QADR"][1:] == [None, "stale-swr"]
    # the next session, before its packs: they stand, and nothing is asked
    world.clock.t = datetime(2026, 11, 19, 21, 0, tzinfo=ET).timestamp()
    assert dk.run_due() is None and json.loads(path.read_text()) == got
    # its packs are out: the file is that session's
    thu = date(2026, 11, 19)
    _publish(world.store, "20261120T0344Z", main={**{s: _series(0, asof=thu) for s in "ABCDE"}, "QADR": _series(1, asof=thu)},
             wider={"J": _series(0, asof=thu)}, asof=thu)
    dk.run_due()
    assert json.loads(path.read_text())["asof"] == "2026-11-19"


def test_the_builders_loop_looks_after_its_builds_and_after_the_pre_open_pass(monkeypatch):
    from api.services import ffseed_eth, ffseed_preopen, one_writer
    order = []

    class Stop(Exception):
        pass

    def sleep(s):
        if order:
            raise Stop
    monkeypatch.setattr(ffseed.time, "sleep", sleep)
    monkeypatch.setattr(ffseed, "_loop_once", lambda: order.append("build"))
    monkeypatch.setattr(dk, "run_due", lambda: order.append("day_ok"))
    monkeypatch.setattr(ffseed_eth, "run_due", lambda: order.append("eth"))
    monkeypatch.setattr(ffseed_preopen, "run_due", lambda: order.append("preopen"))
    monkeypatch.setattr(one_writer, "publish_eth_due", lambda: order.append("one writer"))
    monkeypatch.setattr(ffseed, "share_steps", lambda: order.append("share"))
    monkeypatch.setattr(ffseed, "drain_due", lambda: None)
    with pytest.raises(Stop):
        ffseed._loop()
    assert order == ["build", "day_ok", "eth", "preopen", "day_ok", "one writer", "share"]


def test_a_step_of_a_delta_chain_never_carries_the_list():
    prior = {"key": f"ffseed/{B1}/D.ffs", "sha256": "a" * 64, "delta": {"base": "20261118T0344Z", "bytes": 5}, "day_ok": ["QADR"]}
    entry = {"key": f"ffseed/{B2}/D.ffs", "delta": {"base": B1, "bytes": 3}}
    step = ffseed.chain_published("D", entry, {"build": B1, "tfs": {"D": prior}})
    assert step == {k: v for k, v in dict(prior, build=B1).items() if k != "day_ok"} and entry["chain"] == [step]
    e = ffseed_dfirst._evening_entry({"key": "new", "delta": {"base": B1}}, B2, prior, B1, None)
    assert e["chain"] == [step]


def test_the_newest_row_of_a_series_from_before_1970_is_its_own_day():
    """(such a record's times are stored from another zero: `t_base`)"""
    old = [{**_row("1969-12-30"), "v": 1}, *_series(1)]
    q = dk.quiet_rows(_pack({"OLD": old, "NEW": _series(0)}, B1))
    assert q == {"asof": "2026-11-18", "symbols": 2, "rows": {"OLD": [_day(1), *(old[-1][k] for k in "ohlcv")]}}


def test_the_clock_is_asked_when_it_is_needed(monkeypatch):
    """The builder's loop imports the module late, in the middle of another file's test: a clock taken at import was that
    test's own, for every file after it in the same process."""
    monkeypatch.setattr(dk.time, "time", lambda: 1234.5)
    assert dk._wall() == 1234.5


def test_the_reads_go_through_the_builds_own_plain_door_one_in_four_seconds(world, monkeypatch):
    """`ffseed_served._http_get`: no cookie, no login, its own name; and that reader's rules (the hours, the breaker)."""
    monkeypatch.setattr(sv, "_http_get", world.door.fetch)
    seen = {"layer": None}
    r = world.reader(OPEN, seen, now=world.clock.now, mono=world.clock.mono, sleep=world.clock.sleep)
    assert isinstance(r, sv.Reader) and r.pace() == 0.25 == dk.PACE and r._deadline == OPEN
    assert dk.ask(r, seen, "QADR") == ([_day(1), *(MAIN["QADR"][-1][k] for k in "ohlcv")], "fetch")
    assert world.door.asked() == ["QADR"]
    r._factor = 0.5
    assert r.pace() == 0.125, "a door that fails is asked less often"
    # an answer that waited for the vendor rests the reads for a moment, not for the half minute of a slow store
    slow = world.clock.t
    r._slow()
    r._slot()
    assert world.clock.t - slow == pytest.approx(dk.SLOW_REST_S)
