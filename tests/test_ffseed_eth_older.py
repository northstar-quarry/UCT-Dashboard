"""The server's own page under the extended device packs (api/services/ffseed_eth_older.py, FFSEED_ETH_OLDER).

What is pinned here (each proven able to fail):
  S  the switch: only its exact values arm it; off reads nothing and changes no byte; dry changes no pack; the loop's place
  P  the page kept: the chart's own first answer through the last closed session, the lake's rows under a short one, whole
     only by both sources, and what is never kept
  C  the copy: the page alone in its own session's build, the worker's later rows on it after that, and every case in
     which the page is left out of a build (counted, the worker's rows alone)
  B  the build: what the manifest says of it, a split no copy may show unapplied, a file that cannot be read, the children
  F  the files: whole or none, a pass that died goes on, nothing left behind
  R  the reads: the blocks, their pace, THE STOP RULE, the rest, the deadline
  T  the starts: when a pass may begin, what it reads, once each
  E  the main list's pages, from the e packs ONE SOURCE published
  D  the dry comparison
"""
import ast
import inspect
import json
import os
import shutil
import sqlite3
import textwrap
from collections import namedtuple
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from api.routers import bars as route          # noqa: F401 - imported before any test patches what it imports
from api.services import ffseed, ffseed_eth as eth, ffseed_eth_older as older, ffseed_format as fmt
from api.services import ffseed_known_wrong, ffseed_lake_rows as lake_rows, ffseed_left_out as lo, ffseed_served as sv
from api.services import one_writer
from tests.test_ffseed_eth import ASOF, ET, NOW, YES, _fake_read
from tests.test_ffseed_lake_rows import Tree
from tests.test_ffseed_served_eth import EthDoor, _built, _dicts, _night, _server, on    # noqa: F401 - `on`: a fixture

REPO = Path(__file__).resolve().parents[1]
PAGE = date(2026, 11, 16)                       # the session the kept pages end with; the worker has 11-17 and 11-18 on top
FLOOR = date(2026, 11, 13)                      # ...and its own rows from this session on (THE JUNK FLOOR)
BEFORE_FLOOR = older.end_of(date(2026, 11, 12))
SYMS = ("AAA", "BBB", "CCC")
TFS = older.ORDER


@pytest.fixture(autouse=True)
def _offline(monkeypatch, tmp_path):
    """No test here reaches a vendor, R2, the lake, the door or a real data folder; the switch and its knobs start unset."""
    def _no_vendor(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _no_vendor)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)

    def _no_door(path):
        raise AssertionError(f"a test reached the real door: {path}")

    def _no_lake():
        raise AssertionError("a test reached the real lake")
    monkeypatch.setattr(sv, "_http_get", _no_door)
    monkeypatch.setattr(lake_rows, "_r2_tree", _no_lake)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for k in ("FFSEED_ETH_OLDER", "FFSEED_ETH_OLDER_READ", "FFSEED_ETH_OLDER_REST", "FFSEED_ETH_OLDER_DROP", "FFSEED_SERVED",
              "FFSEED_SERVED_TFS", "FFSEED_SERVED_PACKS", "FFSEED_SERVED_PACE", "FFSEED_SERVED_DOOR", "FFSEED_SERVED_BUDGET_S", "FFSEED_ETH_DEPTH",
              "FFSEED_SERVED_VENDOR_SLOW_S",
              "FFSEED_ETH_ENABLED", "FFSEED_ETH_EXT", "FFSEED_ETH_1M_PARTS"):
        monkeypatch.setenv(k, "")                       # (so that whatever a test writes there goes with the test)
        monkeypatch.delenv(k)
    monkeypatch.setenv("FFSEED_ETH_FLOOR", FLOOR.isoformat())
    monkeypatch.setenv("FFSEED_ETH_SYMBOLS", "0")
    monkeypatch.setattr(sv, "_wall", lambda: NOW.timestamp())
    monkeypatch.setattr(eth, "_wall", lambda: NOW.timestamp())
    monkeypatch.setattr(older, "_said", set())
    yield
    sv.confirm_end()                                    # (no test leaves reads parked for the next one)


# ---- a stand-in server, worker and lake --------------------------------------------------------------------

class Server(EthDoor):
    """`/api/bars` for an extended chart, with what an answer states of itself: `held_from` (the first row the server
    holds) and `tail_status`, unless `say` tells another."""

    def __init__(self, **kw):
        super().__init__(**kw)
        self.say = {}

    def fetch(self, path):
        status, headers, body = super().fetch(path)
        _at, sym, tf, _path = self.calls[-1]
        if status == 200:
            j = json.loads(body)
            if j.get("bars"):
                rows = self.rows.get((sym, tf)) or j["bars"]
                j = {"held_from": rows[0]["t"], "tail_status": "verified", **j, **self.say.get((sym, tf), {})}
                body = json.dumps(j).encode()
        return status, headers, body


def _sessions(last, n):
    """The `n` trading days that end with `last`."""
    out, d = [], last
    while len(out) < n:
        if ffseed.is_trading_day(d):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]


def _series(days, every=25):
    """The stored series of a thin name that trades one minute in `every`, 04:00 to 20:00 ET of `days`: each timeframe's
    rows are its minutes', so every proof the build makes of them holds. (t, o, h, l, c, v) as `_fake_read` takes them."""
    ones = []
    for i, d in enumerate(days):
        for m in range(240, 1200, every):
            p = round(50 + i / 100 + m / 10000, 4)
            t = int(datetime(d.year, d.month, d.day, m // 60, m % 60, tzinfo=ET).timestamp())
            ones.append((t, p, round(p + 0.02, 4), round(p - 0.02, 4), round(p + 0.01, 4), 700 + m))
    out = {}
    for tf in ("1", "5", "15", "30"):
        by = {}
        for r in ones:
            by.setdefault(r[0] // (int(tf) * 60) * int(tf) * 60, []).append(r)
        out[tf] = [(t, p[0][1], max(r[2] for r in p), min(r[3] for r in p), p[-1][4], sum(r[5] for r in p))
                   for t, p in by.items()]
    return out


def _table(syms=SYMS, n_days=40, last=ASOF, **kw):
    return {(s, tf): rows for s in syms for tf, rows in _series(_sessions(last, n_days), **kw).items()}


def _door(table, upto=None, at=NOW):
    """The server: the worker's series, every volume one higher (so a row says whose it is), and its own extended hours;
    `upto`: as it was after that session."""
    door = Server(at=at)
    door.rows = _server(table)
    if upto is not None:
        door.rows = {k: [b for b in rows if b["t"] < older.end_of(upto)] for k, rows in door.rows.items()}
    return door


def _reads(door, **kw):
    return older.TimedReads(fetch=door.fetch, now=door.now, mono=door.mono, sleep=door.sleep, **kw)


def _read(store, door, syms=SYMS, tfs=TFS, tree=None, pass_="a pass", reads=None, end=None, depth=1000):
    return older.read_pages(store, [(s, tfs) for s in syms], depth, pass_, reads=reads or _reads(door),
                            lake=(tree or Tree()).lake, end=door.t + 9e9 if end is None else end, now=door.now,
                            sleep=door.sleep, threads=1)


def _kept(table, session=PAGE, syms=SYMS, tfs=TFS, tree=None, layer="", door=None):
    """The file of pages read after `session`, finished; the server it was read from."""
    door = door or _door(table, upto=session)
    store = older.Store(older.path_of(session, layer), session, write=True)
    assert _read(store, door, syms, tfs, tree) is None
    store.close()
    return door


def _judge(door, sym="AAA", tf="5", session=PAGE, tree=None, depth=1000):
    """What is kept of one answer of `door`."""
    key = f"eth/{tf}"
    ctx = lo.Ctx(session, key, depth, lake=tree if isinstance(tree, lake_rows.LakeIndex) else (tree or Tree()).lake())
    return lo.read_judge(key, [sym], ctx, older.RULE, budget_s=9e9, reads=_reads(door), again=())[sym]


def _of(packs, tf, sym="AAA"):
    return fmt.read_served(packs[tf], sym)


def _page(door, sym, tf):
    return door.rows[(sym, tf)][-sv.ETH_PAGE[tf]:]


def _later(table, sym, tf, session=PAGE):
    """The worker's rows after `session`, as a pack holds them."""
    rows = eth.eth_hours(_dicts(table[(sym, "15")]), False) if tf == "60" else _dicts(table[(sym, tf)])
    return [b for b in rows if b["t"] >= older.end_of(session)]


def _lines(caplog, word):
    return [r.getMessage() for r in caplog.records if "[ffseed-eth-older]" in r.getMessage() and word in r.getMessage()]


# ---- S: the switch ------------------------------------------------------------------------------------------

@pytest.mark.parametrize("value, want", [(None, "off"), ("", "off"), ("0", "off"), ("1", "on"), (" 1 ", "on"), ("DRY", "dry"),
                                         ("dry", "dry"), ("true", "off"), ("on", "off"), ("2", "off")])
def test_S1_only_the_exact_values_arm_the_switch(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv("FFSEED_ETH_OLDER", value)
    assert older.mode() == want


def test_S2_off_or_dry_no_byte_of_a_pack_changes_whatever_files_lie_there(monkeypatch):
    table = _table()
    before = _built(table)
    assert set(before[1]) == set(TFS) and all("older" not in e and "served" not in e for e in before[0]["tfs"].values())
    assert not [k for k in before[0]["counts"] if "older" in k or k == "basis"], "the manifest as it was"
    _kept(table)
    for value in (None, "0", "dry", "true"):
        monkeypatch.setenv("FFSEED_ETH_OLDER", value) if value else monkeypatch.delenv("FFSEED_ETH_OLDER", raising=False)
        assert older.for_build(ASOF, 1000, FLOOR) is None and _built(table) == before, value
    monkeypatch.setenv("FFSEED_ETH_OLDER", "1")
    assert _built(table)[1] != before[1], "NON-VACUITY: those files change a build with the switch on"


def test_S3_off_the_loops_three_calls_read_and_start_nothing(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2026-11-19T01:00Z/all")
    for name in ("starts", "keep_e", "run_read", "dry_run"):
        monkeypatch.setattr(older, name, lambda *a, _n=name, **k: pytest.fail(f"{_n} was called"))
    assert older.run_due() is None and older.start_dry() is None and older.use_cut_pass() is None


def test_S4_the_loop_reads_the_pages_last_and_begins_the_comparison_once_before_its_turns():
    fn = ast.parse(textwrap.dedent(inspect.getsource(ffseed._loop))).body[0]
    turns = next(n for n in fn.body if isinstance(n, ast.While))

    def calls(node):
        return [ast.unparse(n.func) + (f"({ast.unparse(n.args[0])})" if n.args else "") for n in ast.walk(node)
                if isinstance(n, ast.Call)]
    body = [c for stmt in turns.body for c in calls(stmt)]
    assert body[-4:] == ["drain_due", "ffseed_eth_older.run_due", "_pinned(ffseed_eth.run_ext_again)", "_rest(_SLEEP_SECONDS)"], (
        "behind every step of the turn, and the packs made of them behind the pages")
    assert "ffseed_eth_older.start_dry" not in body
    before = [c for stmt in fn.body[:fn.body.index(turns)] for c in calls(stmt)]
    assert before[-2:] == ["ffseed_eth_older.use_cut_pass", "ffseed_eth_older.start_dry"]
    assert "ffseed_eth_older.use_cut_pass" not in body


def test_S5_the_flag_ledger_names_the_switch_with_its_values():
    row = json.loads((REPO / "docs/feature_flags.json").read_text(encoding="utf-8"))["knobs"]["FFSEED_ETH_OLDER"]
    default, values = older.OLDER_MODE_FLAGS["FFSEED_ETH_OLDER"]
    assert row["values"] == list(values) and default == "0" and row["status"] == "dark" and row["kind"] == "mode"
    assert all(name in row["note"] for name in (older.READ_ENV, older.REST_ENV))


# ---- P: the page kept -----------------------------------------------------------------------------------------

def test_P1_the_kept_page_is_the_charts_own_first_answer_through_the_session():
    table = _table()
    door = _door(table)                                                 # (the server already holds the two later sessions)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    assert _read(store, door, ("AAA",)) is None
    asked = [sv.url_for("AAA", tf, eth=True) for tf in older.READ_FIRST]
    assert [c[3] for c in door.calls] == asked, "one read a page, the chart's own"
    pages = store.pages("AAA")
    assert set(pages) == set(TFS)
    for tf, p in pages.items():
        answer = _page(door, "AAA", tf)
        want = [b for b in answer if b["t"] < older.end_of(PAGE)]
        assert p.rows() == want and len(want) < len(answer) == sv.ETH_PAGE[tf], tf
        assert not p.whole and p.record()[2] is None, "a full page says nothing of what is older than it"
        assert store.rev("AAA", tf) == 7


@pytest.mark.parametrize("hurt, why", [
    (dict(filling=True), "filling"),
    (dict(tail_status="unverified"), "unverified"),
    (dict(tail_status=None), "unverified"),
])
def test_P2_an_answer_that_is_not_settled_is_not_kept(hurt, why):
    door = _door(_table(("AAA",)), PAGE)
    door.say[("AAA", "5")] = hurt
    assert _judge(door) == why and why in older.UNSETTLED, "...and it is asked again by the session's next pass"
    door.say[("AAA", "5")] = {"tail_status": "current"}
    assert isinstance(_judge(door), lo.Take), "the other proven end"


def test_P3_what_no_pack_may_hold_is_not_kept(monkeypatch):
    door = _door(_table(("AAA",)), PAGE)
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, rows: [("2026-11-02", 2.0)] if len(rows) == 960 else [])
    assert _judge(door) == "basis"
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, rows: [])
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, rows: len(rows) == 960)
    assert _judge(door) == "known_wrong"
    monkeypatch.setattr(sv, "known_wrong", lambda sym, tf, rows: False)
    assert isinstance(_judge(door), lo.Take)
    monkeypatch.setattr(sv, "raw_fault", lambda tf, final, raw, eth=False: "a bar differs" if eth else None)
    assert _judge(door) == "record_fault" and "record_fault" in older.UNSETTLED


@pytest.mark.parametrize("price, why", [("n/a", "unencodable"), (50.123456789123, "unencodable"), (50.12345, "off_grain")])
def test_P3b_a_price_no_pack_can_hold(price, why):
    door = _door(_table(("AAA",)), PAGE)
    door.rows[("AAA", "5")][-1] = dict(door.rows[("AAA", "5")][-1], c=price)
    assert _judge(door) == why and why not in older.UNSETTLED


def test_P3c_an_answer_without_a_row_of_the_session_or_an_earlier_one():
    door = _door(_table(("AAA",)))
    door.rows[("AAA", "5")] = _later(_table(("AAA",)), "AAA", "5")      # its first trade was after the session
    assert _judge(door) == "no_rows"


YOUNG = 6                                                               # sessions of a name whose page is short of the 960


def _young(syms=("AAA",), n_days=YOUNG):
    return _table(syms, n_days)


def _lake(table, days, sym="AAA", dv=1, last=ASOF, less=()):
    """The history lake: `sym`'s series of `days` more sessions than `table` holds, on the server's own scale, but for the
    bars at the times `less`."""
    tree, n = Tree(), len({datetime.fromtimestamp(r[0], ET).date() for r in table[(sym, "30")]})
    rows = _series(_sessions(last, n + days))
    offset = days / 100                                                 # (`_series` prices rise a cent a session)
    assert [r[0] for r in rows["5"] if r[0] >= table[(sym, "5")][0][0]] == [r[0] for r in table[(sym, "5")]]
    for tf, series in rows.items():
        out = [dict(b, **{k: round(b[k] - offset, 4) for k in "ohlc"}) for b in _dicts(series, dv)]
        tree.put(sym, tf, [b for b in out if b["t"] not in less])
        if tf == "15":
            tree.put(sym, "60e", [b for b in eth.eth_hours(out, False) if b["t"] not in less])
    return tree


def test_P4_a_short_page_is_whole_only_where_nothing_older_exists_by_both_sources():
    table = _young()
    door = _door(table, PAGE)
    for tf in TFS:
        page = _page(door, "AAA", tf)
        assert 0 < len(page) < 600, "NON-VACUITY: a chart of it paints at once only when it is whole"
        got = _judge(door, tf=tf, tree=_lake(table, 0))
        assert got.rows == page and got.lake == 0 and got.marks["page"].whole, tf
        assert got.marks["page"].record()[2] == page[0]["t"], "the pack's `series_from`"
        # the lake has no index of the name: nothing is known of what is older
        got = _judge(door, tf=tf)
        assert got.rows == page and not got.marks["page"].whole, tf
        # the server holds older rows than it answered
        door.say[("AAA", tf)] = {"held_from": page[0]["t"] - 86400}
        assert not _judge(door, tf=tf, tree=_lake(table, 0)).marks["page"].whole, tf
        door.say[("AAA", tf)] = {"held_from": None}
        assert not _judge(door, tf=tf, tree=_lake(table, 0)).marks["page"].whole, tf
        door.say.clear()


def test_P5_the_lakes_older_rows_go_under_a_short_page_up_to_the_length_the_chart_asks():
    table = _young()
    door = _door(table, PAGE)
    for tf in TFS:
        page = _page(door, "AAA", tf)
        got = _judge(door, tf=tf, tree=_lake(table, 60))
        assert len(got.rows) == sv.ETH_PAGE[tf] and got.rows[got.lake:] == page and got.lake == len(got.rows) - len(page), tf
        assert not got.marks["page"].whole, "the lake holds more"
        assert got.rows[got.lake - 1]["t"] < page[0]["t"] and got.marks["page"].rows() == got.rows
        # a lake that begins a little before: every row of it, and with the server's own statement the page is whole
        got = _judge(door, tf=tf, tree=_lake(table, 3))
        assert 0 < got.lake < 200 and len(got.rows) < sv.ETH_PAGE[tf] and got.marks["page"].whole, tf
        door.say[("AAA", tf)] = {"held_from": got.rows[0]["t"] - 5 * 86400}      # ...the server holds older ones than the lake
        got = _judge(door, tf=tf, tree=_lake(table, 3))
        assert got.lake and not got.marks["page"].whole, tf
        door.say.clear()


def test_P5b_the_lakes_rows_in_the_record_are_checked_as_the_servers_are(monkeypatch):
    table = _young()
    door, tree = _door(table, PAGE), _lake(table, 60)
    assert _judge(door, tree=tree).lake > 100
    real = older.Page.rows
    monkeypatch.setattr(older.Page, "rows", lambda self: [dict(real(self)[0], c=1.0)] + real(self)[1:])
    assert _judge(door, tree=tree) == "record_fault"


def test_P6_the_lakes_rows_are_never_joined_where_the_two_do_not_meet_on_one_scale():
    table = _young()
    door = _door(table, PAGE)
    page = _page(door, "AAA", "5")
    assert _judge(door, tree=_lake(table, 60)).lake, "NON-VACUITY"
    gap = Tree().put("AAA", "5", [dict(b, t=b["t"] - 90 * 86400) for b in page[:40]])          # it ends weeks before the page
    twice = _lake(table, 60)
    twice.indexes["AAA"]["splits"] = [[PAGE.isoformat(), 2.0]]                                  # a split the server has not
    for tree in (gap, twice):
        got = _judge(door, tree=tree)
        assert got.rows == page and got.lake == 0 and not got.marks["page"].whole


def test_P6b_a_page_whose_first_bars_the_lake_has_not_is_joined_as_the_page_joins_it():
    """(2027-01-02) The first bar of a thin name's answer is often one of no volume, which the lake never holds."""
    table = _young()
    door = _door(table, PAGE)
    for tf in TFS:
        page = _page(door, "AAA", tf)
        for n in (1, 3):
            less = {b["t"] for b in page[:n]}
            got = _judge(door, tf=tf, tree=_lake(table, 60, less=less))
            assert got.lake and got.rows == _judge(door, tf=tf, tree=_lake(table, 60)).rows, (tf, n)
            got = _judge(door, tf=tf, tree=_lake(table, 3, less=less))
            assert got.lake and got.rows[got.lake:] == page and got.marks["page"].whole, (tf, n)


def test_P7_a_lake_that_cannot_be_read_leaves_the_name_for_the_next_pass():
    table = _young()
    door = _door(table, PAGE)
    down = Tree({"AAA": ConnectionError("down")})
    assert _judge(door, tree=down) == "lake_unread" and "lake_unread" in older.UNSETTLED
    torn = _lake(table, 60)
    torn.blobs = {k: ConnectionError("down") for k in torn.blobs}
    assert _judge(door, tree=torn) == "lake_unread", "its index says older rows exist, and they cannot be read"
    full = _door(_table(("AAA",)), PAGE)
    assert isinstance(_judge(full, tree=down), lo.Take), "a full page asks the lake nothing"


# ---- C: the copy ------------------------------------------------------------------------------------------------

@pytest.fixture
def armed(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_OLDER", "1")


def test_C1_in_its_own_sessions_build_a_copy_is_the_page_byte_for_byte_and_no_worker_row_is_read(armed):
    table = _table()
    door = _kept(table, session=ASOF)
    store = older.Store(older.path_of(ASOF), ASOF)

    def boom(sym, tf, n):
        raise AssertionError(f"the worker's rows were read: {sym} {tf}")
    m, packs = eth.build(ASOF, read=boom, symbols=list(SYMS), complete=lambda *a: False, series_from=lambda *a: None,
                         floor=lambda tf: 1, now=NOW)
    assert set(packs) == set(TFS)
    for tf in TFS:
        for s in SYMS:
            e = dict(zip(fmt.ENTRY_FIELDS, fmt.read_trailer(packs[tf])["symbols"][s]))
            p = store.pages(s)[tf]
            assert packs[tf][e["off"]:e["off"] + e["len"]] == p.blob and _of(packs, tf, s) == _page(door, s, tf), (tf, s)
        assert m["tfs"][tf]["older"] == {ASOF.isoformat(): 3}
        assert m["tfs"][tf]["served"] == {"records": 3, "replaced": 3, "of": 3, "older": True}
    assert m["counts"]["older"] == 15 and m["counts"]["not_reached"] == m["counts"]["error"] == 0


def test_C2_a_later_sessions_copy_is_the_page_and_the_workers_later_rows(armed):
    table = _table()
    door = _kept(table)
    m, packs = _built(table)
    for tf in TFS:
        both, asked = _page(door, "BBB", tf) + _later(table, "BBB", tf), older.served.ETH_PAGE[tf]
        want = both[-asked:]
        assert _of(packs, tf, "BBB") == want, tf
        assert len(both) > asked == len(want), "as long as a chart asks for first: below it a chart draws the lake's rows"
        assert len(want) >= 600 and want[-1]["t"] >= older.end_of(date(2026, 11, 17)), "NON-VACUITY: it paints at once"
        assert m["tfs"][tf]["older"] == {PAGE.isoformat(): 3} and "served" not in m["tfs"][tf], \
            "no stand-down: the worker's rows of the as-of session are the pack's"
        assert "series_from" not in fmt.read_trailer(packs[tf])
    assert m["counts"]["older"] == 15 and "older_left" not in m["counts"]
    off = _off(table)[1]
    assert max(len(_of(off, tf, "BBB")) for tf in TFS) < 200, "NON-VACUITY: without the pages no copy of it is long enough"


def _off(table, **kw):
    """The build without this module."""
    was = os.environ.pop("FFSEED_ETH_OLDER", None)
    try:
        return _built(table, **kw)
    finally:
        if was is not None:
            os.environ["FFSEED_ETH_OLDER"] = was


def test_C3_a_whole_page_makes_a_whole_copy_until_its_first_row_is_cut_off(armed, monkeypatch):
    table = _young()
    _kept(table, syms=("AAA",), tree=_lake(table, 0))
    _m, packs = _built(table, ("AAA",))
    for tf in TFS:
        assert fmt.read_trailer(packs[tf])["series_from"] == {"AAA": _of(packs, tf)[0]["t"]}, tf
    n = {tf: len(_of(packs, tf)) for tf in TFS}
    path = older.path_of(PAGE)                                          # (a depth `for_build` itself refuses)
    monkeypatch.setattr(older, "for_build", lambda asof, depth, floor: older.Kept(asof, [older.Store(path, PAGE)], floor))
    monkeypatch.setenv("FFSEED_ETH_DEPTH", str(n["5"] - 1))
    _m, packs = _built(table, ("AAA",))
    assert len(_of(packs, "5")) == n["5"] - 1 and "series_from" not in fmt.read_trailer(packs["5"])


def _left(table, why, syms=("AAA",), tfs=TFS, **kw):
    """Each of `tfs` left its page out for `why`, and the copies are the worker's rows alone."""
    m, packs = _built(table, syms, **kw)
    off = _off(table, syms=syms, **kw)[1]
    n = len(tfs)
    assert {k: v for k, v in m["counts"].items() if k.startswith("older_left")} == {"older_left": n, f"older_left_{why}": n}
    for tf in tfs:
        assert _of(packs, tf) == _of(off, tf), tf
    return m


def test_C4_no_copy_where_a_session_between_the_two_could_be_missing(armed):
    table = _table(("AAA",))
    _kept(table, syms=("AAA",))
    late = {k: [r for r in rows if r[0] >= older.end_of(PAGE)] for k, rows in table.items()}      # its store begins later
    _left(late, "apart")
    # its older rows are there and the junk floor cut them, but the page has rows since the floor that it lacks: a hole
    hole = {k: [r for r in rows if r[0] >= older.end_of(PAGE) or r[0] < BEFORE_FLOOR] for k, rows in table.items()}
    _left(hole, "apart")
    # rows beside the page of which the page holds none
    odd = [dict(b, t=b["t"] - 60) if b["t"] < older.end_of(PAGE) else b for b in _dicts(table[("AAA", "5")])[-120:]]
    page = older.Store(older.path_of(PAGE), PAGE).pages("AAA")["5"]
    assert older.Kept(ASOF, [], FLOOR).lay("AAA", page, odd, True, 1000) == (None, "apart")


def test_C4b_both_say_the_name_did_not_trade_from_the_junk_floor_to_the_pages_end(armed):
    """The worker holds older rows (the floor cut them) and nothing beside the page; the page ends before the floor too."""
    table = {k: [r for r in rows if r[0] >= older.end_of(PAGE) or r[0] < BEFORE_FLOOR]
             for k, rows in _table(("AAA",)).items()}
    door = _kept(table, syms=("AAA",))
    m, packs = _built(table, ("AAA",))
    assert m["counts"]["older"] == 5 and "older_left" not in m["counts"]
    for tf in TFS:
        assert _of(packs, tf) == (_page(door, "AAA", tf) + _later(table, "AAA", tf))[-older.served.ETH_PAGE[tf]:], tf
    page = older.Store(older.path_of(PAGE), PAGE).pages("AAA")["5"]
    rows = _later(table, "AAA", "5")
    assert older.Kept(ASOF, [], FLOOR).lay("AAA", page, rows, True, 1000)[1] == "", "NON-VACUITY"
    assert older.Kept(ASOF, [], FLOOR).lay("AAA", page, rows, False, 1000) == (None, "apart"), "not all it holds since"
    assert older.Kept(ASOF, []).lay("AAA", page, rows, True, 1000) == (None, "apart"), "no floor: nothing was cut"
    more = _dicts(_table(("AAA",))[("AAA", "5")])                       # (the name with the two sessions 11-13 and 11-16)
    assert older.Kept(ASOF, [], FLOOR).lay("AAA", page, [b for b in more if b["t"] >= older.end_of(FLOOR)], True, 1000) == (
        None, "apart"), "the worker has rows before the page's end that the page lacks"
    on_floor = older.Page("5", *older.record_of("5", "AAA", [b for b in more if b["t"] < older.end_of(FLOOR)][-900:], 1000),
                          False, PAGE)
    assert older.Kept(ASOF, [], FLOOR).lay("AAA", on_floor, rows, True, 1000) == (None, "apart"), "one on the floor's own day"
    # and a store that begins after the page: no floor cut it, so nothing says that it holds every row since
    _left({k: [r for r in rows if r[0] >= older.end_of(PAGE)] for k, rows in table.items()}, "apart")


def test_C5_a_page_dies_with_its_scale(armed, monkeypatch):
    table = _table(("AAA",))
    _kept(table, syms=("AAA",))
    halved = {k: [(r[0], *(round(x / 2, 4) for x in r[1:5]), r[5] * 2) for r in rows] for k, rows in table.items()}
    _left(halved, "scale")
    paid = {k: [(r[0], *(round(x * 0.97, 4) for x in r[1:5]), r[5]) for r in rows] for k, rows in table.items()}
    _left(paid, "scale")                                                # (a special dividend of 3%)
    # the worker's rows of the page's own sessions are on the page's scale and the later ones are not: undeclared
    tail = {k: [r if r[0] < older.end_of(PAGE) else h for r, h in zip(rows, halved[k])] for k, rows in table.items()}
    _left(tail, "step")
    near = {k: [r if r[0] < older.end_of(PAGE) else (r[0], *(round(x * 1.39, 4) for x in r[1:5]), r[5]) for r in rows]
            for k, rows in table.items()}
    assert _built(near, ("AAA",))[0]["counts"]["older"] == 5, "a price that jumps 39% overnight is no split"
    # declared: for the first day after the page, through the as-of one, and for no other
    from api.services import bars_sanitize
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, rows: [])
    for day, gone in (("2026-11-16", False), ("2026-11-17", True), ("2026-11-18", True), ("2026-11-19", False)):
        monkeypatch.setattr(bars_sanitize, "_serve_splits", lambda sym, meta, _d=day: [(_d, 3.0)])
        if gone:
            _left(table, "split")
        else:
            assert _built(table, ("AAA",))[0]["counts"]["older"] == 5, day
    monkeypatch.setattr(bars_sanitize, "_serve_splits", lambda sym, meta: [])
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, rows: [("2026-11-02", 2.0)] if len(rows) > 300 else [])
    _left(table, "split")


def test_C6_a_joined_copy_no_pack_can_hold_and_a_page_that_breaks_cost_the_page_alone(armed, monkeypatch, caplog):
    table = _table(("AAA",))
    _kept(table, syms=("AAA",))
    monkeypatch.setattr(ffseed_known_wrong, "checked", lambda sym, tf, rows: None if len(rows) > 300 else rows)
    _left(table, "known_wrong")
    monkeypatch.setattr(ffseed_known_wrong, "checked", lambda sym, tf, rows: rows)

    def refuse(tf, sym, rows, depth):
        raise fmt.InexactError("not exact")
    real = older.record_of
    monkeypatch.setattr(older, "record_of", refuse)
    _left(table, "unencodable")
    monkeypatch.setattr(older, "record_of", real)
    for err in (ZeroDivisionError, RuntimeError):
        def breaks(*_a, _err=err):
            raise _err("broken")
        monkeypatch.setattr(older.Kept, "_split_since", breaks)
        _left(table, "error")
        assert err.__name__ in caplog.text


def test_C7_when_the_workers_later_rows_fill_the_copy_the_page_is_not_needed_and_not_counted(armed, monkeypatch):
    table = _table(("AAA",), n_days=8, every=5)                         # 192 five-minute bars a session
    first = date(2026, 11, 9)
    _kept(table, session=first, syms=("AAA",))
    monkeypatch.setenv("FFSEED_ETH_FLOOR", first.isoformat())
    m, packs = _built(table, ("AAA",))
    assert _of(packs, "5") == _dicts(table[("AAA", "5")])[-1000:] and "older" not in m["tfs"]["5"]
    assert m["tfs"]["30"]["older"] == {first.isoformat(): 1}, "NON-VACUITY: 32 a session at 30m do not fill it"
    assert "older_left" not in m["counts"]


def test_C8_a_name_that_did_not_trade_since_keeps_its_page_only_on_proof(armed, monkeypatch):
    table = _table(("AAA",))
    door = _kept(table, syms=("AAA",))
    still = {k: [r for r in rows if r[0] < older.end_of(PAGE)] for k, rows in table.items()}
    kw = {"quiet": lambda sym: PAGE}
    m, packs = _built(still, ("AAA",), **kw)
    for tf in TFS:
        assert _of(packs, tf) == _page(door, "AAA", tf), tf
    assert m["counts"]["older"] == 5 and "older_quiet" not in m["counts"], "the worker's own rows stand beside it"
    # the worker holds not one row since the junk floor: the proof alone speaks
    gone = {k: [r for r in rows if r[0] < BEFORE_FLOOR] for k, rows in table.items()}
    m, packs = _built(gone, ("AAA",), **kw)
    assert m["counts"]["older_quiet"] == 5 and _of(packs, "60") == _page(door, "AAA", "60")
    for bad in ({}, {"quiet": lambda sym: None}, {"quiet": lambda sym: date(2026, 11, 17)}):
        m, packs = _built(gone, ("AAA",), **bad)
        assert packs == {} and "older" not in m["counts"], "unproven, or a trade since: no copy, as before"
    from api.services import bars_sanitize
    with monkeypatch.context() as mp:
        mp.setattr(bars_sanitize, "_serve_splits", lambda sym, meta: [("2026-11-17", 2.0)])
        assert _built(gone, ("AAA",), **kw)[1] == {}, "a split since: the server's rows are on another scale now"
    asked = []

    def complete(sym, tf):
        asked.append(tf)
        return tf != "15"
    m, packs = eth.build(ASOF, read=_fake_read(gone), symbols=["AAA"], complete=complete, series_from=lambda *a: None,
                         floor=lambda tf: 1, now=NOW, **kw)
    assert set(packs) == {"1", "5", "30"} and set(asked) == {"5", "15", "30"}, "the 60m is the 15m's, the 1m the 5m's"


def test_C9_a_proof_of_silence_that_breaks_costs_that_page_alone(armed, monkeypatch, caplog):
    table = _table(("AAA",))
    _kept(table, syms=("AAA",), tfs=("5",))
    _kept(table, session=ASOF, syms=("AAA",), tfs=("30",), layer=".e")
    gone = {k: [r for r in rows if r[0] < BEFORE_FLOOR] for k, rows in table.items()}
    monkeypatch.setattr(older.Kept, "_split_since", lambda *a: [][0])
    m, packs = _built(gone, ("AAA",), quiet=lambda sym: PAGE)
    assert set(packs) == {"30"} and m["counts"]["error"] == 0 and m["counts"]["older_left_error"] == 1
    assert "IndexError" in caplog.text


# ---- B: the build -------------------------------------------------------------------------------------------------

def test_B1_a_name_without_a_page_is_built_as_before(armed):
    table = _table()
    _kept(table, syms=("AAA",))
    m, packs = _built(table)
    off = _off(table)[1]
    for tf in TFS:
        assert all(_of(packs, tf, s) == _of(off, tf, s) for s in ("BBB", "CCC")) and _of(packs, tf) != _of(off, tf), tf
        assert m["tfs"][tf]["older"] == {PAGE.isoformat(): 1} and m["tfs"][tf]["symbols"] == 3


def test_B2_a_pack_stands_down_only_when_half_of_it_is_the_servers_rows_of_its_session(armed):
    table = _table(("AAA", "BBB", "CCC", "DDD"))
    _kept(table, session=ASOF, syms=("AAA",))
    m, _packs = _built(table, ("AAA", "BBB", "CCC", "DDD"))
    for e in m["tfs"].values():
        assert e["older"] == {ASOF.isoformat(): 1} and "served" not in e and not one_writer.stood_down(e), "1 of 4"
    os.remove(older.path_of(ASOF))
    _kept(table, session=ASOF, syms=("AAA", "BBB"))
    m, _packs = _built(table, ("AAA", "BBB", "CCC", "DDD"))
    for e in m["tfs"].values():
        assert e["served"] == {"records": 2, "replaced": 2, "of": 4, "older": True} and one_writer.stood_down(e), "2 of 4"


def test_B3_no_copy_of_the_workers_rows_may_show_a_split_unapplied_whatever_the_switch_says(monkeypatch):
    table = _table()
    monkeypatch.setattr(ffseed, "unapplied_splits", lambda sym, rows: [("2026-11-02", 2.0)] if sym == "BBB" else [])
    m, packs = _built(table)
    assert m["counts"]["basis"] == 5
    for tf in TFS:
        assert sorted(fmt.read_trailer(packs[tf])["symbols"]) == ["AAA", "CCC"], tf


def test_B4_a_file_that_cannot_be_read_costs_its_pages_and_no_name(armed, caplog):
    table = _table()
    os.makedirs(older._dir())
    Path(older.path_of(PAGE)).write_bytes(b"not a database, but a file of some length" * 40)
    m, packs = _built(table)
    assert packs == _off(table)[1] and m["counts"]["error"] == 0
    assert len(_lines(caplog, "cannot be read")) == 1, "said once, not once a name"
    Path(older.path_of(PAGE)).unlink()
    os.makedirs(older.path_of(PAGE))                                    # (it cannot even be opened)
    assert _built(table)[1] == packs


def test_B5_which_file_a_build_uses(armed, caplog):
    table = _table(("AAA",))
    for d in (date(2026, 11, 12), PAGE, date(2026, 11, 19)):
        _kept(table, session=d, syms=("AAA",), tfs=("30",))
    _kept(table, session=date(2026, 11, 13), syms=("AAA",), tfs=("30",), layer=".e")

    def used(*a):
        k = older.for_build(*a)
        out = [s.session for s in k.stores] if k else None
        if k:
            k.close()
        return out
    assert used(ASOF, 1000, None) == [date(2026, 11, 13), PAGE], "of each kind the newest that is not of a later session"
    assert used(date(2026, 11, 10), 1000, None) is None
    assert used(ASOF, 959, None) is None, "the pages are 960 rows deep"
    assert used(ASOF, 1000, date(2026, 11, 13)) == [date(2026, 11, 13), PAGE]
    assert used(ASOF, 1000, PAGE) is None and _lines(caplog, "are not used"), "a junk floor behind the end of a page"
    last = date(2026, 11, 19)
    assert not _lines(caplog, "read them again")
    assert used(last + timedelta(days=older.KEPT_DAYS), 1000, None) == [last], "the e packs' file is older than that"
    assert len(_lines(caplog, "the pages of 2026-11-13.e are not used: older than 21 days, read them again")) == 1
    assert used(last + timedelta(days=older.KEPT_DAYS + 1), 1000, None) is None


def test_B6_of_two_pages_the_later_sessions_is_used_then_the_longer_one():
    table = _table(("AAA",))
    rows = _dicts(table[("AAA", "5")])

    def store(name, session, n):
        s = older.Store(os.path.join(older._dir(), name), session, write=True)
        upto = [b for b in rows if b["t"] < older.end_of(session)][-n:]
        s.put("AAA", older.Page("5", *older.record_of("5", "AAA", upto, 1000), False, session))
        return s
    a, b, c = store("a", PAGE, 300), store("b", PAGE, 700), store("c", ASOF, 50)

    def pick(*stores):
        p = older.Kept(ASOF, stores).pages("aaa")["5"]
        return p.session, p.facts["bars"]
    assert pick(a, b) == pick(b, a) == (PAGE, 700), "the lake's rows are under it"
    assert pick(a, b, c) == pick(c, a, b) == (ASOF, 50)


def test_B9_a_build_closes_the_files_it_opened(armed, monkeypatch):
    _kept(_table(("AAA",)), syms=("AAA",))
    opened, closed = [], []
    init, close = older.Store.__init__, older.Store.close
    monkeypatch.setattr(older.Store, "__init__", lambda self, *a, **k: (opened.append(self), init(self, *a, **k))[1])
    monkeypatch.setattr(older.Store, "close", lambda self: (closed.append(self), close(self))[1])
    assert _built(_table(("AAA",)), ("AAA",))[0]["counts"]["older"] == 5
    assert opened and {id(s) for s in opened} == {id(s) for s in closed}


def test_B8_both_files_in_one_build_and_a_name_with_a_page_at_one_timeframe_only(armed):
    table = _table()
    early = _kept(table, syms=("AAA",), layer=".e")
    now = _kept(table, session=ASOF, syms=("BBB",), tfs=("30",))
    m, packs = _built(table)
    off = _off(table)[1]
    assert _of(packs, "30", "BBB") == _page(now, "BBB", "30") != _of(off, "30", "BBB")
    assert m["tfs"]["30"]["older"] == {PAGE.isoformat(): 1, ASOF.isoformat(): 1}
    for tf in TFS:
        assert _of(packs, tf) == (_page(early, "AAA", tf) + _later(table, "AAA", tf))[-older.served.ETH_PAGE[tf]:], tf
        assert _of(packs, tf, "CCC") == _of(off, tf, "CCC") and "served" not in m["tfs"][tf], tf
        if tf != "30":
            assert _of(packs, tf, "BBB") == _of(off, tf, "BBB"), tf


def test_B7_clean_child_processes_build_the_very_packs_this_process_does(armed, monkeypatch, tmp_path):
    """Each child opens the file itself: the switch, the folder and the depth reach it through its environment."""
    from api.services import bars_sqlite, ffseed_intraday
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.init_db()
    table = _table()
    _kept(table, syms=("AAA", "BBB"))
    led = ffseed_intraday._empty(ASOF)
    try:
        for (sym, tf), rows in table.items():
            bars_sqlite.put_bars(sym, tf, _dicts(rows))
            if tf != "1":
                led["tfs"][tf][sym] = [ffseed_intraday._store_rev(sym, tf), ASOF.isoformat(), 0]
        ffseed_intraday.save_ledger(led)
        kw = {"symbols": list(SYMS), "now": NOW, "floor": lambda tf: 1}
        here = eth.build(ASOF, children=1, **kw)
        theirs = eth.build(ASOF, children=2, **kw)
    finally:
        bars_sqlite._drop_local_conn()
    assert set(here[1]) == set(TFS) and here[0]["counts"]["older"] == 10 and here[0]["tfs"]["5"]["symbols"] == 3
    assert theirs[1] == here[1] and theirs[0]["counts"] == here[0]["counts"] and theirs[0]["tfs"] == here[0]["tfs"]


# ---- F: the files ---------------------------------------------------------------------------------------------------

SAT = datetime(2026, 11, 21, 6, 0, tzinfo=timezone.utc)                 # 01:00 ET of a Saturday: the last session is Friday's
FRI = date(2026, 11, 20)


def _start(raw="2026-11-21T06:00Z/all"):
    os.environ["FFSEED_ETH_OLDER_READ"] = raw
    return older.starts()[-1]


@pytest.fixture
def weekend(monkeypatch, armed):
    """The Saturday after the session FRI: the door holds SYMS through it, and they are all that is asked."""
    door = _door(_table(last=FRI), at=SAT)
    monkeypatch.setattr(older, "wanted", lambda session: [(s, TFS) for s in SYMS])
    monkeypatch.setattr(older, "keep_e", lambda: None)
    return door


def _pass(door, s=None, reads=None, session=FRI, tree=None):
    return older.run_read(s or _start(), session, reads=reads or _reads(door), lake=(tree or Tree()).lake, now=door.now,
                          sleep=door.sleep, threads=1)


def _have():
    return sorted(os.listdir(older._dir())) if os.path.isdir(older._dir()) else []


def test_F1_a_pass_writes_its_file_whole_and_takes_the_older_one_away(weekend, caplog):
    _kept(_table(("AAA",)), syms=("AAA",), tfs=("30",))
    _kept(_table(("AAA",)), syms=("AAA",), tfs=("30",), layer=".e")
    Path(older._dir(), "2026-11-13.db.part").write_bytes(b"a pass that died a week ago")
    Path(older._dir(), "2026-11-13.db.part-journal").write_bytes(b"its journal")
    out = _pass(weekend)
    assert _have() == [f"{PAGE}.e.db", f"{FRI}.db"], "the other kind's file is not its business"
    assert (out["kept"], out["asked"], out["stopped"], out["refused"]) == (15, 15, None, {})
    s = older.Store(older.path_of(FRI), FRI)
    assert s.pages("CCC")["60"].rows() == _page(weekend, "CCC", "60") and s.meta("ended") >= SAT.timestamp()
    line = _lines(caplog, "READ ENDED")[-1]
    assert f"READ ENDED through {FRI}: 15 of 15 pages, stopped: no;" in line


def test_F2_a_pass_the_process_did_not_live_through_goes_on_where_it_stopped(weekend, monkeypatch):
    monkeypatch.setattr(older, "BLOCK_READS", 3)
    real, n = older.Store.commit, [0]

    def dies(self):
        real(self)
        n[0] += 1
        if n[0] == 2:
            raise KeyboardInterrupt                                     # (nothing of this module catches it)
    monkeypatch.setattr(older.Store, "commit", dies)
    weekend.say = {("AAA", "60"): {"filling": True}}
    with pytest.raises(KeyboardInterrupt):
        _pass(weekend)
    assert _have() == [f"{FRI}.db.part"] and older.for_build(FRI, 1000, None) is None, "no build sees half a pass"
    monkeypatch.setattr(older.Store, "commit", real)
    asked = len(weekend.calls)
    out = _pass(weekend)
    assert _have() == [f"{FRI}.db"] and out["kept"] == 14 and out["refused"] == {"filling": 1}
    assert {c[2] for c in weekend.calls[asked:]} == set(older.READ_FIRST[2:]), "nothing of its two blocks is asked again"


def test_F3_a_pass_that_had_to_stop_leaves_the_older_file_in_use_and_the_next_one_finishes_it(weekend, caplog):
    _kept(_table(("AAA",)), syms=("AAA",), tfs=("30",))
    out = _pass(weekend, reads=_reads(weekend, deadline=weekend.t + 1.0))
    assert out["stopped"] == "deadline" and 0 < out["kept"] < 15
    assert _have() == [f"{PAGE}.db", f"{FRI}.db.part"] and "stays in use" in _lines(caplog, "READ ENDED")[-1]
    out = _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert out["kept"] == 15 and _have() == [f"{FRI}.db"]


def test_F3b_what_a_stopped_pass_kept_is_used_where_there_is_no_older_file(weekend, caplog):
    out = _pass(weekend, reads=_reads(weekend, deadline=weekend.t + 1.0))
    assert out["stopped"] == "deadline" and _have() == [f"{FRI}.db"]
    assert "stopped: deadline;" in _lines(caplog, "READ ENDED")[-1] and "in use from here" in _lines(caplog, "READ ENDED")[-1]
    k = older.for_build(FRI, 1000, None)
    assert sum(len(k.pages(s)) for s in SYMS) == out["kept"] and 0 < out["kept"] < 15
    k.close()


@pytest.fixture
def cut(weekend, monkeypatch):
    """A pass whose process ended when two of its five blocks were kept."""
    monkeypatch.setattr(older, "BLOCK_READS", 3)
    real, n = older.Store.commit, [0]

    def dies(self):
        real(self)
        n[0] += 1
        if n[0] == 2:
            raise KeyboardInterrupt                                     # (nothing of this module catches it)
    monkeypatch.setattr(older.Store, "commit", dies)
    with pytest.raises(KeyboardInterrupt):
        _pass(weekend)
    monkeypatch.setattr(older.Store, "commit", real)
    assert _have() == [f"{FRI}.db.part"]
    return weekend


def _used(session=FRI):
    """{name: the timeframes of the pages a build of `session` would use}, or None: it finds no file."""
    k = older.for_build(session, 1000, None)
    if k is None:
        return None
    try:
        return {s: sorted(k.pages(s)) for s in SYMS if k.pages(s)}
    finally:
        k.close()


def test_F9_what_a_cut_pass_had_kept_is_in_use_from_the_loops_next_start_on(cut, monkeypatch, caplog):
    assert older.use_cut_pass(now=cut.now) is None and _have() == [f"{FRI}.db.part"], "its start is due: the pass goes on"
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "0")
    for value in ("dry", "0"):
        monkeypatch.setenv("FFSEED_ETH_OLDER", value)
        assert older.use_cut_pass(now=cut.now) is None and _have() == [f"{FRI}.db.part"]
    monkeypatch.setenv("FFSEED_ETH_OLDER", "1")
    assert _used() is None, "NON-VACUITY: a build finds nothing before"
    out = older.use_cut_pass(now=cut.now)
    assert out["kept"] == 6 and _have() == [f"{FRI}.db"]
    assert _used() == {s: sorted(older.READ_FIRST[:2]) for s in SYMS}
    s = older.Store(older.path_of(FRI), FRI)
    assert s.pages("CCC")["60"].rows() == _page(cut, "CCC", "60") and s.meta("stopped") == "cut"
    s.close()
    assert "the 6 pages it had kept are in use from here" in _lines(caplog, "was cut with its process")[-1]
    assert older.use_cut_pass(now=cut.now) is None and _have() == [f"{FRI}.db"], "once"
    asked = len(cut.calls)
    out = _pass(cut, _start("2026-11-21T07:00Z/again"))
    assert {c[2] for c in cut.calls[asked:]} == set(older.READ_FIRST[2:]) and out["kept"] == 15 and _have() == [f"{FRI}.db"]


def test_F9b_a_start_still_to_come_does_not_hold_the_pages_back(cut, monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2026-11-23T06:00Z/all")
    assert older.use_cut_pass(now=cut.now)["kept"] == 6 and _have() == [f"{FRI}.db"]


def test_F9c_an_older_reads_file_stays_in_use_as_after_a_pass_that_had_to_stop(cut, monkeypatch):
    _kept(_table(("AAA",)), syms=("AAA",), tfs=("30",))
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "0")
    assert older.use_cut_pass(now=cut.now) is None and _have() == [f"{PAGE}.db", f"{FRI}.db.part"]


def test_F9d_a_block_the_process_had_not_committed_is_taken_back_first(cut, monkeypatch, tmp_path):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "0")
    part, left = older.path_of(FRI) + ".part", tmp_path / "left"
    before = Path(part).read_bytes()
    left.mkdir()
    c = sqlite3.connect(part)
    c.execute("PRAGMA cache_size = 2")                                  # (rows reach the file before their commit)
    c.execute("UPDATE page SET blob = x'00'")
    c.executemany("INSERT INTO page VALUES (?, '5', ?, '{}', 0, 0, 'null')", [(f"T{i}", bytes(4000)) for i in range(300)])
    for x in (part, part + "-journal"):
        shutil.copyfile(x, left / Path(x).name)                         # (the files as a killed process leaves them)
    c.rollback()
    c.close()
    for x in (part, part + "-journal"):
        shutil.copyfile(left / Path(x).name, x)
    assert Path(part).read_bytes() != before and os.path.getsize(part + "-journal") > 0, "NON-VACUITY: half a block is in it"
    assert older.use_cut_pass(now=cut.now)["kept"] == 6 and _have() == [f"{FRI}.db"]
    assert _used() == {s: sorted(older.READ_FIRST[:2]) for s in SYMS}
    s = older.Store(older.path_of(FRI), FRI)
    assert s._q("PRAGMA integrity_check") == [("ok",)] and s.pages("BBB")["60"].rows() == _page(cut, "BBB", "60")
    s.close()


@pytest.mark.parametrize("content", [b"", b"no file of pages at all" * 400], ids=["empty", "broken"])
def test_F9e_a_cut_file_without_a_page_or_that_cannot_be_read_changes_nothing_and_stops_nothing(armed, monkeypatch, content):
    os.makedirs(older._dir(), exist_ok=True)
    Path(older.path_of(FRI) + ".part").write_bytes(content)
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "0")
    assert older.use_cut_pass(now=SAT.timestamp) is None and _have() == [f"{FRI}.db.part"] and _used() is None


def test_F4_a_second_pass_asks_again_only_what_the_first_could_not_settle(weekend):
    weekend.say = {("AAA", "5"): {"filling": True}, ("BBB", "15"): {"tail_status": "unverified"}}
    del weekend.rows[("CCC", "1")]                                      # (answered, and it has no row)
    out = _pass(weekend)
    assert out["kept"] == 12 and out["refused"] == {"filling": 1, "no_rows": 1, "unverified": 1}
    weekend.say, asked = {}, len(weekend.calls)
    out = _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert sorted(c[1:3] for c in weekend.calls[asked:]) == [("AAA", "5"), ("BBB", "15")]
    assert out["kept"] == 14 and out["refused"] == {"no_rows": 1}, "a kept page is no refusal any more"
    s = older.Store(older.path_of(FRI), FRI)
    assert s.pages("AAA")["5"].rows() == _page(weekend, "AAA", "5") and set(s.pages("CCC")) == set(TFS) - {"1"}


def test_F4b_a_stale_mark_is_an_answer_only_where_the_end_is_proven(weekend):
    fetch = weekend.fetch

    def marked(path):                                                   # (as bars-api does, short series, closed day)
        status, headers, body = fetch(path)
        return status, {**headers, "server-timing": 'bars;desc="stale-swr";dur=2'}, body
    weekend.fetch = marked
    weekend.say = {("AAA", "5"): {"tail_status": "unverified"}}
    out = _pass(weekend)
    assert out["kept"] == 14 and out["refused"] == {"stale": 1} and out["vendor"] == 15
    s = older.Store(older.path_of(FRI), FRI)
    assert s.pages("CCC")["15"].rows() == _page(weekend, "CCC", "15")
    s.close()
    weekend.say, asked = {}, len(weekend.calls)
    out = _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert [c[1:3] for c in weekend.calls[asked:]] == [("AAA", "5")] and out["kept"] == 15, "it is asked again"


def _thin(weekend, *names):
    """`names` trade for a few sessions only: their pages are short at every timeframe. Their series."""
    table = _table(names, YOUNG, FRI)
    weekend.rows.update(_door(table).rows)
    return table


def _pages(sym):
    s = older.Store(older.path_of(FRI), FRI)
    try:
        return s.pages(sym)
    finally:
        s.close()


def _asked(weekend, since):
    return sorted(c[1:3] for c in weekend.calls[since:])


def test_F10_a_later_pass_asks_once_more_for_the_short_pages_that_are_not_whole_and_for_no_other(weekend, caplog):
    table = _thin(weekend, "AAA", "BBB")
    out = _pass(weekend, tree=_lake(table, 0, "BBB", last=FRI))           # (the lake knows where BBB begins, and nothing of AAA)
    assert (out["kept"], out["whole"]) == (15, 5) and not _lines(caplog, "once more"), "a first pass has none to ask again"
    assert all(0 < p.facts["bars"] < lo.COVER_ROWS and not p.whole for p in _pages("AAA").values()), "NON-VACUITY"
    since = len(weekend.calls)
    out = _pass(weekend, _start("2026-11-21T07:00Z/again"), tree=_lake(table, 60, last=FRI))
    assert _asked(weekend, since) == sorted(("AAA", tf) for tf in TFS), "no whole page and no long one"
    assert (out["kept"], out["refused"], out["with_lake_rows"], out["whole"]) == (15, {}, 5, 5)
    assert all(p.facts["bars"] == sv.ETH_PAGE[tf] for tf, p in _pages("AAA").items())
    assert "2026-11-21T07:00Z/again asks 5 kept pages once more" in _lines(caplog, "once more")[0]
    since = len(weekend.calls)
    _pass(weekend, _start("2026-11-21T08:00Z/again"))
    assert len(weekend.calls) == since and len(_lines(caplog, "once more")) == 1, "long enough now"


def test_F10b_a_short_page_stays_in_use_until_its_new_one_is_kept(weekend):
    _thin(weekend, "AAA")
    _pass(weekend)
    was = _pages("AAA")
    weekend.say, gone = {("AAA", "5"): {"filling": True}}, weekend.rows.pop(("AAA", "15"))
    out = _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert (out["kept"], out["refused"]) == (15, {"filling": 1, "no_rows": 1}) and _pages("AAA") == was
    weekend.say, weekend.rows[("AAA", "15")], since = {}, gone, len(weekend.calls)
    out = _pass(weekend, _start("2026-11-21T08:00Z/again"))
    assert _asked(weekend, since) == sorted(("AAA", tf) for tf in TFS) and out["refused"] == {}, "every further start asks once"


def test_F10c_a_pass_that_died_behind_the_mark_does_not_ask_twice(weekend, monkeypatch):
    _thin(weekend, "AAA")
    _pass(weekend)
    real, n = older.Store.commit, []

    def dies(self):
        real(self)
        n.append(1)
        if len(n) == 2:                                                   # (the mark, then the first timeframe)
            raise KeyboardInterrupt
    monkeypatch.setattr(older.Store, "commit", dies)
    again, since = _start("2026-11-21T07:00Z/again"), len(weekend.calls)
    with pytest.raises(KeyboardInterrupt):
        _pass(weekend, again)
    assert _asked(weekend, since) == [("AAA", older.READ_FIRST[0])]
    monkeypatch.setattr(older.Store, "commit", real)
    since = len(weekend.calls)
    assert _pass(weekend, again)["kept"] == 15
    assert _asked(weekend, since) == sorted(("AAA", tf) for tf in older.READ_FIRST[1:])


def test_F5_a_trial_reads_its_names_evenly_over_the_list_and_keeps_nothing(weekend, monkeypatch, caplog):
    monkeypatch.setattr(older, "wanted", lambda session: [(s, ("5",)) for s in ("AAA", "X1", "BBB", "X2", "CCC", "X3")])
    older.Store(older.path_of(FRI) + ".part", FRI, write=True).close()
    out = _pass(weekend, _start("2026-11-21T06:00Z/3"))
    assert [c[1] for c in weekend.calls] == ["AAA", "BBB", "CCC"] and out["kept"] == out["asked"] == 3
    assert _have() == [f"{FRI}.db.part"], "its file is gone, and a pass that has not ended keeps its own"
    assert "a trial: its file is dropped" in _lines(caplog, "READ ENDED")[-1]


def test_F8_names_whose_rows_the_server_took_back_are_read_again_once(weekend, monkeypatch, caplog):
    away = {k: weekend.rows.pop(k) for k in [("CCC", "1"), *(("BBB", tf) for tf in TFS)]}
    assert _pass(weekend)["refused"] == {"no_rows": 6}                    # (refused for good: nothing of BBB is kept)
    weekend.rows.update(away)
    del weekend.rows[("CCC", "60")][-40]                                 # (a repair of that name is undone)
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "BBB,CCC,ZZZ")
    asked = len(weekend.calls)
    out = _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert sorted(c[1:3] for c in weekend.calls[asked:]) == [(s, tf) for s in ("BBB", "CCC") for tf in sorted(TFS)], "no other"
    assert (out["kept"], out["refused"]) == (15, {})
    s = older.Store(older.path_of(FRI), FRI)
    assert s.pages("CCC")["60"].rows() == _page(weekend, "CCC", "60")
    s.close()
    line, = _lines(caplog, "DROPPED")
    assert "DROPPED before 2026-11-21T07:00Z/again: 4 pages of 1 names (FFSEED_ETH_OLDER_DROP); it held none of BBB, ZZZ" in line
    asked = len(weekend.calls)
    _pass(weekend, _start("2026-11-21T08:00Z/again"))
    assert len(weekend.calls) == asked and len(_lines(caplog, "DROPPED")) == 1, "the same list is used once a file"
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "CCC,all,ZZZ")            # (as long as the first list, and another one)
    out = _pass(weekend, _start("2026-11-21T09:00Z/again"))
    assert len(weekend.calls) == asked + 15 and out["kept"] == 15 and "15 pages of 3 names" in _lines(caplog, "DROPPED")[-1]


def test_F8b_nothing_else_drops_a_page(weekend, monkeypatch, caplog):
    _pass(weekend)
    asked = len(weekend.calls)
    for k, value in enumerate(("", " ", "0", "ALL")):                         # (ALL is a ticker, and this file holds none of it)
        monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", value)
        assert _pass(weekend, _start(f"2026-11-21T0{k + 6}:30Z/again"))["kept"] == 15
    assert len(weekend.calls) == asked and len(_lines(caplog, "DROPPED")) == 1
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "all")
    _pass(weekend, _start("2026-11-21T12:00Z/2"))
    assert len(_lines(caplog, "DROPPED")) == 1, "a trial has a file of its own"
    k = older.for_build(FRI, 1000, None)
    assert sum(len(k.pages(s)) for s in SYMS) == 15
    k.close()


def test_F8c_a_pass_that_died_behind_the_drop_keeps_what_it_has_read_since(weekend, monkeypatch):
    monkeypatch.setattr(older, "BLOCK_READS", 3)
    _pass(weekend)
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "all")
    real = older.Store.commit

    def dies(self):
        real(self)
        raise KeyboardInterrupt
    monkeypatch.setattr(older.Store, "commit", dies)                     # (behind the first timeframe)
    again = _start("2026-11-21T07:00Z/again")
    with pytest.raises(KeyboardInterrupt):
        _pass(weekend, again)
    monkeypatch.setattr(older.Store, "commit", real)
    asked = len(weekend.calls)
    assert _pass(weekend, again)["kept"] == 15
    assert {c[2] for c in weekend.calls[asked:]} == set(older.READ_FIRST[1:])


def test_F8d_the_list_is_used_by_whichever_start_goes_first_behind_the_restart(weekend, monkeypatch, caplog):
    cut = "2026-11-21T06:00Z/again"
    monkeypatch.setenv("FFSEED_ETH_OLDER", "dry")                         # (the weekend's value, before the copies use the pages)
    _pass(weekend, _start("2026-11-21T05:00Z/all"))
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", cut)
    real = older.read_pages

    def dies(*_a, **_k):
        raise KeyboardInterrupt
    monkeypatch.setattr(older, "read_pages", dies)
    with pytest.raises(KeyboardInterrupt):                               # (begun by the process that knew no list, and cut)
        _due(weekend)
    monkeypatch.setattr(older, "read_pages", real)
    assert older._state() == {cut: {"starts": 1, "done": False}} and f"{FRI}.db.part" in _have()
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", cut + " 2026-11-21T05:56Z/again")
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "CCC")
    asked = len(weekend.calls)
    assert _due(weekend)["kept"] == 15
    assert sorted(c[1:3] for c in weekend.calls[asked:]) == sorted(("CCC", tf) for tf in TFS), "read again, and once"
    line, = _lines(caplog, "DROPPED")
    assert f"DROPPED before {cut}: 5 pages of 1 names" in line
    assert [x["done"] for x in older._state().values()] == [True, True]


def test_F8e_the_page_out_of_the_e_packs_goes_too(weekend, monkeypatch, caplog):
    names = ("AAA", "BBB", "DDD")                                        # (DDD: a main name no pass asks for)
    _pass(weekend)
    _kept(_table(names, last=FRI), session=FRI, syms=names, layer=".e")
    for rows in (weekend.rows[("AAA", tf)] for tf in TFS):
        del rows[-40]
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "AAA,DDD")
    _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert _lines(caplog, "DROPPED")[-1].endswith("15 pages of 2 names (FFSEED_ETH_OLDER_DROP)")
    k = older.for_build(FRI, 1000, None)
    assert {tf: p.rows() for tf, p in k.pages("AAA").items()} == {tf: _page(weekend, "AAA", tf) for tf in TFS}
    k.close()
    e = older.Store(older.path_of(FRI, ".e"), FRI)
    assert e.pages("AAA") == e.pages("DDD") == {} and set(e.pages("BBB")) == set(TFS)
    e.close()
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "all")
    _pass(weekend, _start("2026-11-21T08:00Z/again"))
    e = older.Store(older.path_of(FRI, ".e"), FRI)
    assert e.counts()["kept"] == 0 and "20 pages of 3 names" in _lines(caplog, "DROPPED")[-1]
    e.close()


def test_F8f_no_build_meets_half_a_file_of_the_e_packs(weekend, monkeypatch):
    _pass(weekend)
    _kept(_table(last=FRI), session=FRI, layer=".e")
    whole, seen, real = Path(older.path_of(FRI, ".e")), [], older.Store.commit
    before = whole.read_bytes()

    def commit(self):
        if ".e.db" in self.path:
            seen.append((whole.read_bytes() == before, os.path.exists(f"{whole}-journal")))
        real(self)
    monkeypatch.setattr(older.Store, "commit", commit)
    monkeypatch.setenv("FFSEED_ETH_OLDER_DROP", "AAA")
    _pass(weekend, _start("2026-11-21T07:00Z/again"))
    assert seen == [(True, False)] and whole.read_bytes() != before
    assert _have() == [f"{FRI}.db", f"{FRI}.e.db"]


def test_F7_no_pass_reaches_into_the_hour_before_the_next_session(weekend):
    edge = datetime(2026, 11, 23, 8, 0, tzinfo=timezone.utc).timestamp()            # Monday 03:00 ET, pre-market at 04:00
    weekend.t = edge - 1.0
    out = _pass(weekend)
    assert out["stopped"] == "deadline" and 0 < out["kept"] < 15 and weekend.t < edge + 2


def test_F6_no_pass_on_a_volume_that_is_nearly_full(weekend, monkeypatch, caplog):
    space = namedtuple("space", "total used free")
    need = 2 * 15 * older.PAGE_BYTES + older.DISK_SPARE
    monkeypatch.setattr(older.shutil, "disk_usage", lambda p: space(0, 0, need - 1))
    assert _pass(weekend) == {"stopped": "no room on the volume"} and weekend.calls == [] and _have() == []
    assert _lines(caplog, "not begun")
    monkeypatch.setattr(older.shutil, "disk_usage", lambda p: space(0, 0, need))
    assert _pass(weekend)["kept"] == 15


# ---- R: the reads ------------------------------------------------------------------------------------------------------

def _blocks(caplog):
    return _lines(caplog, "] block ")


def _many(n, tf="5"):
    """`n` names with one short series each, and a door that answers them."""
    rows = _dicts(_series(_sessions(PAGE, 2))["5"])
    door = Server(at=NOW)
    names = [f"N{i:04d}" for i in range(n)]
    door.rows = {(s, tf): rows for s in names}
    return names, door


def _answers(door, names, layer, secs):
    """From here on `door` takes `secs` seconds for an answer to one of `names`, and says `layer` of it."""
    fetch, names = door.fetch, set(names)

    def answer(path):
        if path.split("/api/bars/")[1].split("?")[0] not in names:
            return fetch(path)
        was, door.latency = door.latency, secs
        try:
            status, headers, body = fetch(path)
        finally:
            door.latency = was
        return status, {**headers, "server-timing": f'bars;desc="{layer}";dur=9'}, body
    door.fetch = answer


def test_R1_the_whole_list_at_one_timeframe_after_the_other_each_block_kept_and_named_in_one_line(caplog, monkeypatch):
    monkeypatch.setattr(older, "BLOCK_READS", 2)
    door = _door(_table(), PAGE)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    commits = []
    monkeypatch.setattr(older.Store, "commit", lambda self: commits.append(len(door.calls)) or self._c.commit())
    assert _read(store, door) is None
    assert sorted(older.READ_FIRST) == sorted(TFS) and older.READ_FIRST[0] == "60"
    assert [c[1:3] for c in door.calls] == [(s, tf) for tf in older.READ_FIRST for s in SYMS]
    assert commits == [2, 3, 5, 6, 8, 9, 11, 12, 14, 15]
    lines = _blocks(caplog)
    assert "block 1 of 10, 60m, AAA to BBB: 2 reads, 2 pages kept, not kept {}, 0 failed" in lines[0]
    assert "block 2 of 10, 60m, CCC to CCC: 1 reads, 1 pages kept" in lines[1] and len(lines) == 10
    assert "0 rests" in lines[0]


def test_R1b_a_pass_that_ends_early_has_the_whole_list_at_60m():
    names = [f"N{i:02d}" for i in range(12)]
    door = _door(_table(names), PAGE)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    assert _read(store, door, names, end=door.t + 3.5) == "deadline"
    kept = {(s, tf) for s in names for tf in store.pages(s)}
    assert {s for s, tf in kept if tf == "60"} == set(names) and 12 < len(kept) < 24


def test_R2_five_reads_a_second_the_ones_that_ask_the_vendor_among_them():
    names, door = _many(60)
    fetch = door.fetch

    def vendor(path):                                                   # (bars-api asks the vendor behind each of them)
        status, headers, body = fetch(path)
        return status, {**headers, "server-timing": 'bars;desc="fetch";dur=190'}, body
    door.fetch = vendor
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    reads = _reads(door)
    _read(store, door, names, ("5",), reads=reads)
    assert reads.fetches == 60 == len(door.calls)
    assert door.calls[-1][0] - door.calls[0][0] == pytest.approx(59 / 5.0, abs=0.3)


def _bad_try():
    return 503, {"x-bars-edge": "tier"}, b"{}"


def test_R3_the_stop_rule_failed_reads_half_the_pace_then_end_the_pass(caplog, monkeypatch):
    monkeypatch.setattr(sv, "BREAKER_FAILS", 10 ** 6)                   # (the Reader's own breaker is not what is asked here)
    monkeypatch.setattr(older, "BLOCK_READS", 100)
    names, door = _many(400)
    for s in names[100:106] + names[300:306]:                           # six names of the second block, six of the fourth
        door.script[(s, "5")] = [_bad_try()]                            # ...each answered at its second try
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    reads, halves = _reads(door), []
    real = reads.half
    monkeypatch.setattr(reads, "half", lambda: halves.append(len(door.calls)) or real())
    why = _read(store, door, names, ("5",), reads=reads)
    lines = _blocks(caplog)
    assert why == "the stop rule at half the pace: 6 of 106 reads failed" and len(lines) == 4
    assert halves == [206] and "6 of 106 reads failed: half the pace from here" in lines[1]
    assert "ENDED: the stop rule" in lines[3] and store.counts()["kept"] == 400, "what was read stays"

    def pace(a, b):
        at = [c[0] for c in door.calls if c[1] in names[a:b]]
        return (len(at) - 1) / (at[-1] - at[0])
    assert 4.5 < pace(0, 100) <= 5.05 and 2.2 < pace(200, 300) <= 2.55
    # a pass that goes on after a restart is at half the pace already: the same again ends it
    door.rows.update({(s, "15"): _dicts(_series(_sessions(PAGE, 2))["15"]) for s in names[:100]})
    for s in names[:6]:
        door.script[(s, "15")] = [_bad_try()]
    asked = len(door.calls)
    assert _read(store, door, names[:100], ("15",)) == "the stop rule at half the pace: 6 of 106 reads failed"
    at = [c[0] for c in door.calls[asked:]][20:]                        # (behind the failed ones and their pauses)
    assert 2.2 < (len(at) - 1) / (at[-1] - at[0]) <= 2.55


def test_R4_five_failed_reads_in_a_block_are_no_reason_and_one_name_that_never_answers_is_one(monkeypatch, caplog):
    monkeypatch.setattr(sv, "BREAKER_FAILS", 10 ** 6)
    names, door = _many(100)
    for s in names[:5]:
        door.script[(s, "5")] = [_bad_try()] * sv.ATTEMPTS
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    reads = _reads(door)
    assert _read(store, door, names, ("5",), reads=reads) is None and reads.failed == 5
    assert reads.gets == 95 + 5 * sv.ATTEMPTS
    assert store.counts() == {"kept": 95, "whole": 0, "with_lake_rows": 0, "refused": {"http": 5}}
    assert "half the pace" not in caplog.text


@pytest.mark.parametrize("first, later, slow", [(0.2, 0.41, True), (0.2, 0.39, False), (0.05, 0.29, False),
                                                (0.05, 0.31, True)])
def test_R5_the_stop_rule_a_median_answer_twice_the_first_blocks(monkeypatch, caplog, first, later, slow):
    monkeypatch.setattr(older, "BLOCK_READS", 100)
    names, door = _many(300)
    door.latency = first
    fetch = door.fetch

    def slower(path):
        door.latency = later if int(path.split("/N")[1][:4]) >= 100 else first
        return fetch(path)
    door.fetch = slower
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    why = _read(store, door, names, ("5",))
    lines = _blocks(caplog)
    if slow:
        assert why.startswith("the stop rule at half the pace: the median answer took") and len(lines) == 3
        assert f"took {later:.2f} s, the first block's {first:.2f} s: half the pace from here" in lines[1]
    else:
        assert why is None and "half the pace" not in caplog.text
    assert store.meta("first a pass") == pytest.approx(first, abs=0.01), "a pass that goes on is held to the same first block"


@pytest.mark.parametrize("own, ends", [(0.06, False), (0.7, True)])
def test_R5b_the_median_is_that_of_bars_apis_own_answers(monkeypatch, caplog, own, ends):
    """A block of which seven in ten wait 1.2 s for the vendor is no slow server; with slow answers of its own it is one."""
    monkeypatch.setattr(older, "BLOCK_READS", 200)
    names, door = _many(600)
    _answers(door, [s for i, s in enumerate(names) if i >= 200 and i % 10 < 7], "fetch", 1.2)
    _answers(door, [s for i, s in enumerate(names) if i >= 200 and i % 10 >= 7], "sqlite", own)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    why = _read(store, door, names, ("5",))
    lines = _blocks(caplog)
    assert len(lines) == 3 and "140 with a vendor read behind them" in lines[1]
    if ends:
        assert why == "the stop rule at half the pace: the median answer took 0.70 s, the first block's 0.05 s"
        assert "half the pace from here" in lines[1]
    else:
        assert why is None and "half the pace" not in caplog.text and f"median {own:.2f} s" in lines[2]


def test_R6_no_read_begins_while_bars_api_restarts(monkeypatch, caplog):
    monkeypatch.setenv("FFSEED_ETH_OLDER_REST", "01:31-02:15")
    door = _door(_table(("AAA",)), PAGE)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    _read(store, door, ("AAA",))
    assert door.calls[0][0] - 5000.0 == pytest.approx(44 * 60) and len(_lines(caplog, "rest until 02:15 UTC")) == 1
    for i, value in enumerate(("", "01:00-01:31", "01:32-02:15", "nonsense")):      # over, not begun, no window
        monkeypatch.setenv("FFSEED_ETH_OLDER_REST", value)
        door = _door(_table(("AAA",)), PAGE)
        _read(older.Store(os.path.join(older._dir(), f"x{i}"), PAGE, write=True), door, ("AAA",))
        assert door.calls[0][0] == 5000.0, value


def test_R7_the_reads_end_at_their_deadline_and_a_name_not_reached_is_not_noted(caplog):
    names, door = _many(300)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    assert _read(store, door, names, ("5",), end=door.t + 30.0) == "deadline"
    n = store.counts()
    assert 100 < n["kept"] < 200 and n["refused"] == {} and "ENDED: deadline" in _blocks(caplog)[-1]
    # market hours: the Reader's own stop
    names, door = _many(5)
    door.t = datetime(2026, 11, 18, 15, 0, tzinfo=timezone.utc).timestamp()
    store = older.Store(older.path_of(ASOF), ASOF, write=True)
    assert _read(store, door, names, ("5",)) == "market_hours" and door.calls == [] and store.counts()["refused"] == {}


def test_R8_a_lake_that_failed_is_opened_anew_by_the_next_block(monkeypatch):
    monkeypatch.setattr(older, "BLOCK_READS", 1)
    table = _young(("AAA", "BBB", "CCC"))
    good, made = _lake(table, 0, "BBB"), []
    good.indexes["CCC"] = good.indexes["BBB"]

    def lake():
        made.append(1)
        return (Tree({"AAA": ConnectionError("down")}) if len(made) == 1 else good).lake()
    door = _door(table, PAGE)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    older.read_pages(store, [(s, ("5",)) for s in SYMS], 1000, "p", reads=_reads(door), lake=lake, end=9e12, now=door.now,
                     sleep=door.sleep, threads=1)
    assert len(made) == 2 and store.counts()["refused"] == {"lake_unread": 1} and store.pages("BBB")["5"].whole


@pytest.mark.parametrize("layer, secs, setting, rests", [
    ("sd-deadline", 2.3, None, False),                                  # bars-api gave the vendor up after 2.0 s
    ("fetch", 4.9, None, False), ("fetch", 5.1, None, True),            # ...and VENDOR_SLOW_S is the end of that
    ("sqlite", 2.3, None, True), ("stale-swr", 2.3, None, True),        # from its own rows: bars-api itself is slow
    ("sd-deadline", 2.3, "2", True),                                    # the way back: every answer over 2 s
    ("sd-deadline", 5.1, "8", False), ("sqlite", 2.3, "8", True)])
def test_R9_an_answer_that_waited_for_the_vendor_does_not_rest_the_reads(monkeypatch, caplog, layer, secs, setting, rests):
    if setting:
        monkeypatch.setenv("FFSEED_SERVED_VENDOR_SLOW_S", setting)
    names, door = _many(4)
    _answers(door, names, layer, secs)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    assert _read(store, door, names, ("5",)) is None and store.counts()["kept"] == 4
    at = [c[0] for c in door.calls]
    assert [round(b - a - secs, 3) for a, b in zip(at, at[1:])] == ([30.0, 120.0, 120.0] if rests else [0.0] * 3)
    assert f"{4 if rests else 0} rests" in _blocks(caplog)[0]


def test_R10_a_server_that_is_slow_itself_slows_the_reads_and_ends_them(monkeypatch, caplog):
    """Overloaded from the second block on: each answer of its own takes 2.5 s, those that ask the vendor too."""
    monkeypatch.setattr(older, "BLOCK_READS", 80)
    names, door = _many(320)
    _answers(door, [s for i, s in enumerate(names) if i >= 80 and i % 4], "sqlite", 2.5)
    _answers(door, [s for i, s in enumerate(names) if i >= 80 and not i % 4], "fetch", 4.5)
    store = older.Store(older.path_of(PAGE), PAGE, write=True)
    reads = _reads(door)
    assert _read(store, door, names, ("5",), reads=reads) == \
        "the stop rule at half the pace: the median answer took 2.50 s, the first block's 0.05 s"
    lines = _blocks(caplog)
    assert len(lines) == 3 and "60 rests" in lines[1] and "half the pace from here" in lines[1]
    assert reads.gets == 240 and store.counts()["kept"] == 240, "what was read stays, the fourth block is never asked"
    at = {c[1]: c[0] for c in door.calls}
    assert at["N0082"] - at["N0081"] == pytest.approx(2.5 + 30.0) and at["N0083"] - at["N0082"] == pytest.approx(122.5)


def test_R11_a_pass_has_eight_reads_in_flight(weekend, monkeypatch):
    """(5 a second, and at 5m and 1m two answers in three wait for the vendor, up to 2.3 s)"""
    seen, real = set(), older.lo.read_judge

    def read_judge(*a, threads, **kw):
        seen.add(threads)
        return real(*a, threads=1, **kw)
    monkeypatch.setattr(older.lo, "read_judge", read_judge)
    older.run_read(_start(), FRI, reads=_reads(weekend), lake=Tree().lake, now=weekend.now, sleep=weekend.sleep)
    assert seen == {8}


# ---- T: the starts --------------------------------------------------------------------------------------------------------

def _at(text):
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc).astimezone(ET)


def test_T1_the_starts_as_they_are_written(monkeypatch, caplog):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2027-01-01T01:30Z/200 2027-01-02T00:10Z/all, 2027-01-02T05:15Z/again")
    assert [(datetime.fromtimestamp(s.at, timezone.utc).isoformat(), s.names) for s in older.starts()] == [
        ("2027-01-01T01:30:00+00:00", 200), ("2027-01-02T00:10:00+00:00", 0), ("2027-01-02T05:15:00+00:00", 0)]
    for bad in ("2027-01-01/all", "2027-01-01T01:30Z", "2027-01-01T01:30Z/0", "2027-01-01T01:30Z/501",
                "2027-01-01T01:30Z/some", "2027-01-01T01:30/all"):
        monkeypatch.setenv("FFSEED_ETH_OLDER_READ", bad)
        assert older.starts() == [] == older.starts(), bad
        assert len(_lines(caplog, repr(bad))) == 1, "said once"


def test_T2_everything_is_read_on_a_closed_day_only_and_never_close_to_a_session(monkeypatch, caplog):
    def due(raw, at):
        monkeypatch.setenv("FFSEED_ETH_OLDER_READ", raw)
        got = older.due(_at(at))
        return got and (got[0].raw, got[1])
    al = "2026-11-21T06:00Z/all"
    assert due(al, "2026-11-21T06:00") == (al, FRI) == due(al, "2026-11-21T17:59")
    assert due(al, "2026-11-21T05:59") is None and due(al, "2026-11-21T18:00") is None, "not before it, nor 12 h late"
    # a session that day, although it is over or has not begun
    assert due("2026-11-19T02:00Z/all", "2026-11-19T02:00") is None and "a session today" in caplog.text
    assert due("2026-11-19T02:00Z/200", "2026-11-19T02:00") == ("2026-11-19T02:00Z/200", ASOF), "a trial may"
    assert due("2026-11-18T23:00Z/200", "2026-11-18T23:00") is None, "its post-market is not over (18:00 ET)"
    assert due("2026-11-18T16:00Z/200", "2026-11-18T16:00") is None, "market hours"
    turkey = "2026-11-26T16:00Z/all"
    assert due(turkey, "2026-11-26T16:00") is None and "market hours" in caplog.text, "a holiday: the reads rest then too"
    assert due(turkey, "2026-11-26T21:05") == (turkey, date(2026, 11, 25))
    # the next session opens Monday 04:00 ET, 09:00Z: a pass ends an hour before it and needs its room
    late = "2026-11-23T04:00Z/all"
    monkeypatch.setattr(older, "_session_day", lambda at: False)
    assert due(late, "2026-11-23T07:30") == (late, FRI) and due(late, "2026-11-23T07:31") is None
    trial = "2026-11-23T04:00Z/200"
    assert due(trial, "2026-11-23T07:45") == (trial, FRI) and due(trial, "2026-11-23T07:46") is None
    assert "the next session is too near" in caplog.text


def test_T2b_an_all_start_waits_for_the_nights_pre_open_pass_and_a_trial_does_not(monkeypatch):
    from api.services import ffseed_onemin, ffseed_preopen
    monkeypatch.setattr(ffseed_preopen, "enabled", lambda: True)
    monkeypatch.setattr(ffseed_onemin, "_published", lambda asof: True)
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"asof": "2026-12-31"})
    monkeypatch.setattr(ffseed_preopen, "_runs", {})
    al, trial = "2027-01-01T05:10Z/all", "2027-01-01T05:10Z/200"

    def due(at, raw=al):
        monkeypatch.setenv("FFSEED_ETH_OLDER_READ", raw)
        return older.due(_at(at)) is not None
    # 2027-01-01 is a holiday; the pass of 12-31 begins at 01:30 ET (06:30Z)
    assert not due("2027-01-01T06:00") and due("2027-01-01T06:00", trial), "its hour is to come"
    assert not due("2027-01-01T06:40"), "it is due"
    assert ffseed_preopen.save_state({"asof": "2026-12-31", "tries": 1, "done": True})
    assert due("2027-01-01T06:40") and due("2027-01-02T00:10", "2027-01-02T00:10Z/all")


def test_T3_a_start_is_used_once_and_taken_up_again_five_times_at_most(monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2026-11-21T06:00Z/all 2026-11-21T06:30Z/again")
    first, second = older.starts()
    at = _at("2026-11-21T07:00")
    for n in range(older.STARTS_MAX):
        assert older.due(at)[0] == first, n
        older._note_start(first.raw)                                    # (begun, and the process died in it)
    assert older.due(at)[0] == second, "a pass that kills the process does not do it for ever"
    older._note_start(second.raw)
    older._note_start(second.raw, done=True)
    assert older.due(at) is None
    assert older._state() == {first.raw: {"starts": 5, "done": False}, second.raw: {"starts": 1, "done": True}}
    Path(older._state_path()).write_text("torn", encoding="ascii")
    assert older._state() == {} and older.due(at)[0] == first


def _due(door, **kw):
    return older.run_due(now=door.now, sleep=door.sleep, reads=_reads(door), lake=Tree().lake, threads=1, **kw)


def test_T4_the_loops_turn_runs_every_start_that_is_due_and_waits_for_a_near_one(weekend, monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2026-11-21T06:20Z/all 2026-11-21T06:50Z/again")
    weekend.say = {("AAA", "5"): {"filling": True}}
    calls, real = [], older.run_read

    def run(s, session, **kw):
        calls.append((s.raw, round((weekend.t - SAT.timestamp()) / 60)))
        out = real(s, session, **kw)
        weekend.say = {}
        return out
    monkeypatch.setattr(older, "run_read", run)
    assert _due(weekend)["kept"] == 15
    assert calls == [("2026-11-21T06:20Z/all", 20), ("2026-11-21T06:50Z/again", 50)], "both, each at its hour"
    assert _due(weekend) is None and len(calls) == 2


def test_T4b_a_read_has_ended_only_when_its_start_is_done_and_its_whole_file_is_in_use(weekend, monkeypatch):
    raw = "2026-11-21T06:20Z/all"
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", raw)
    assert older.read_ended(raw, FRI) == f"the read {raw!r} has not ended"
    assert _due(weekend)["kept"] == 15
    assert older.read_ended(raw, FRI) is None
    assert "has not ended" in older.read_ended("2026-11-21T07:00Z/again", FRI), "another start's"
    assert "no finished pages through 2026-11-19" in older.read_ended(raw, FRI - timedelta(days=1)), "another session's"
    part = Path(older.path_of(FRI) + ".part")
    part.write_bytes(b"")                                                 # (a pass that has begun and not ended)
    assert "no finished pages" in older.read_ended(raw, FRI)
    part.unlink()
    s = older.Store(older.path_of(FRI), FRI, write=True)
    s.note(stopped="deadline")
    s.commit()
    s.close()
    assert older.read_ended(raw, FRI) == "the last read of them stopped before its end: deadline"
    monkeypatch.setenv("FFSEED_ETH_OLDER", "dry")
    assert older.read_ended(raw, FRI) == "FFSEED_ETH_OLDER is not 1"


def test_T5_no_turn_waits_for_a_far_start_a_trial_or_on_a_session_day(weekend, monkeypatch):
    for raw, at in (("2026-11-21T06:36Z/all", SAT), ("2026-11-21T06:20Z/200", SAT),
                    ("2026-11-19T02:00Z/all", datetime(2026, 11, 19, 1, 31, tzinfo=timezone.utc))):
        monkeypatch.setenv("FFSEED_ETH_OLDER_READ", raw)
        weekend.t = at.timestamp()
        assert _due(weekend) is None and weekend.t == at.timestamp() and weekend.calls == [], raw


def test_T6_a_pass_that_breaks_costs_the_loop_nothing_and_goes_on_at_the_next_turn(weekend, monkeypatch, caplog):
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2026-11-21T06:00Z/all")
    real = older.read_pages
    monkeypatch.setattr(older, "read_pages", lambda *a, **k: 1 / 0)
    assert _due(weekend) is None and "the pass failed" in caplog.text
    assert older._state() == {"2026-11-21T06:00Z/all": {"starts": 1, "done": False}}
    monkeypatch.setattr(older, "read_pages", real)
    assert _due(weekend)["kept"] == 15
    monkeypatch.setattr(older, "keep_e", lambda: 1 / 0)
    assert _due(weekend) is None


def test_T7_in_dry_the_passes_run_and_the_e_packs_are_left(weekend, monkeypatch):
    monkeypatch.setenv("FFSEED_ETH_OLDER", "dry")
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "2026-11-21T06:00Z/all")
    monkeypatch.setattr(older, "keep_e", lambda: pytest.fail("dry harvests nothing"))
    assert _due(weekend)["kept"] == 15 and _have() == [f"{FRI}.db", "starts.json"]
    assert older.for_build(FRI, 1000, None) is None, "...and no build uses the file"


def test_T8_the_pages_asked_the_short_main_names_and_every_name_of_the_wider_list(monkeypatch, caplog):
    monkeypatch.setattr(eth, "universe", lambda asof: ["long", "SHORT", "GONE"])
    monkeypatch.setattr(eth, "ext_universe", lambda asof: ["WIDE", "LONG", "THIN"])
    door, packs = _door(_table(("AAA",))), {}
    for tf in TFS:
        pb = fmt.PackBuilder(tf, asof=ASOF.isoformat(), build="B", depth=1000)
        pb.add_served("LONG", door.rows[("AAA", tf)][-600:])
        pb.add_served("SHORT", door.rows[("AAA", tf)][-600 if tf == "5" else -599:])
        packs[tf] = pb.finish()
    monkeypatch.setattr(ffseed, "_read_published_manifest", lambda: {"build": "B", "asof": ASOF.isoformat(), "tfs": {
        tf: {"key": tf} for tf in TFS}})
    monkeypatch.setattr(ffseed, "_base_pack", lambda entry, build, tf: packs[tf] if tf != "1" else None)
    wide = [("WIDE", TFS), ("THIN", TFS)]
    assert older.wanted(ASOF) == [("SHORT", ("60", "15", "30")), ("GONE", ("5", "60", "15", "30"))] + wide
    assert len(_lines(caplog, "no regular 1 pack")) == 1
    assert older.wanted(PAGE) == wide, "the published packs are of another session"
    assert older._spread(list(range(10)), 4) == [0, 2, 5, 7] and older._spread([1, 2], 4) == [1, 2]


# ---- E: the main list's pages -----------------------------------------------------------------------------------------------

def test_E1_the_records_one_source_took_become_the_next_sessions_pages(on, armed, monkeypatch, caplog):    # noqa: F811
    monkeypatch.setenv("FFSEED_ETH_OLDER", "0")
    table, rows, m, packs = _night(on, monkeypatch)
    monkeypatch.setenv("FFSEED_ETH_OLDER", "1")
    # CCC's 5m stayed the worker's record: it is no page
    side = sv.side_path(m["build"], "eth/5")
    doc = json.loads(Path(side).read_text())
    del doc["records"]["CCC"]
    Path(side).write_text(json.dumps(doc))
    assert older.keep_e() == {tf: 3 - (tf == "5") for tf in TFS} and _have() == [f"{ASOF}.e.db"]
    assert _lines(caplog, "e pages kept from build")
    s = older.Store(older.path_of(ASOF, ".e"), ASOF)
    assert set(s.pages("CCC")) == set(TFS) - {"5"} and s.rev("AAA", "60") == 7
    for tf in TFS:
        assert s.pages("AAA")[tf].rows() == _of(packs, tf) == rows[("AAA", tf)][-sv.ETH_PAGE[tf]:], tf
    s.close()
    assert older.keep_e() is None, "once a build"
    # the next session's build stands on them
    monkeypatch.setattr(eth, "_held", lambda: None)
    nxt = date(2026, 11, 19)
    k = older.for_build(nxt, 1000, FLOOR)
    assert [x.session for x in k.stores] == [ASOF] and k.pages("BBB")["15"].session == ASOF
    k.close()


def test_E2_a_newer_builds_records_replace_the_file_and_nothing_else_does(on, armed, monkeypatch):    # noqa: F811
    monkeypatch.setenv("FFSEED_ETH_OLDER", "0")
    _t, _rows, m, _packs = _night(on, monkeypatch)
    monkeypatch.setenv("FFSEED_ETH_OLDER", "1")
    _kept(_table(("AAA",)), syms=("AAA",), tfs=("30",), layer=".e")     # (another session's)
    _kept(_table(("AAA",)), syms=("AAA",), tfs=("30",))
    assert older.keep_e() and _have() == [f"{PAGE}.db", f"{ASOF}.e.db"], "the reads' file is not its business"
    before = Path(older.path_of(ASOF, ".e")).read_bytes()
    # packs marked by this module's own pages, packs of the worker's rows, no pack
    ours = {tf: {**e, "served": {**e["served"], "older": True}} for tf, e in m["tfs"].items()}
    plain = {tf: {k: v for k, v in e.items() if k != "served"} for tf, e in m["tfs"].items()}
    for held in ({**m, "build": "N", "tfs": ours}, {**m, "build": "N", "tfs": plain}, None):
        monkeypatch.setattr(eth, "_held", lambda _h=held: _h)
        with monkeypatch.context() as mp:
            mp.setattr(older.served, "load_keep", lambda *a: pytest.fail("a turn of the loop reads no copy for these"))
            assert older.keep_e() is None
    # another build whose copies this worker does not hold
    monkeypatch.setattr(eth, "_held", lambda: {**m, "build": "20261119T0900Z"})
    assert older.keep_e() is None
    assert Path(older.path_of(ASOF, ".e")).read_bytes() == before and _have() == [f"{PAGE}.db", f"{ASOF}.e.db"]


def test_E3_a_kept_record_states_its_whole_series_only_where_the_pack_did(on, armed, monkeypatch):    # noqa: F811
    monkeypatch.setenv("FFSEED_ETH_OLDER", "0")
    monkeypatch.setenv("FFSEED_ETH_FLOOR", "0")
    from tests import test_ffseed_served_eth as se
    table = se._table(("AAA", "BBB"))
    first = table[("AAA", "30")][0][0]                                  # (22 sessions at 30m: all of it is in the page)
    m, packs = eth.build(ASOF, read=_fake_read(table), symbols=["AAA", "BBB"], complete=YES, now=NOW, floor=lambda tf: 1,
                         series_from=lambda s, tf, n: first + 1800 * (s == "BBB") if tf == "30" else None)
    on(se._door(table))
    sv.eth_step(ASOF, m, packs)
    monkeypatch.setattr(eth, "_held", lambda: m)
    assert fmt.read_trailer(packs["30"])["series_from"] == {"AAA": first, "BBB": first + 1800}, "NON-VACUITY"
    monkeypatch.setenv("FFSEED_ETH_OLDER", "1")
    assert older.keep_e()["30"] == 2
    kept = older.Store(older.path_of(ASOF, ".e"), ASOF)
    assert {(sym, tf) for sym in ("AAA", "BBB") for tf, p in kept.pages(sym).items() if p.whole} == {("AAA", "30")}


# ---- D: the dry comparison ------------------------------------------------------------------------------------

@pytest.fixture
def dry(monkeypatch):
    """The worker and the server after ASOF: AAA and BBB main, CCC wider; `run(door)` is the comparison."""
    from api.services import ffseed_intraday
    table = _table()
    monkeypatch.setenv("FFSEED_ETH_OLDER", "dry")
    monkeypatch.setattr(eth, "universe", lambda asof: ["AAA", "BBB"])
    monkeypatch.setattr(eth, "ext_universe", lambda asof: ["CCC"])
    monkeypatch.setattr(ffseed_intraday, "quiet_day", lambda asof, complete=None: (lambda sym: None))
    real = eth.read_part
    monkeypatch.setattr(eth, "read_part", lambda *a, **k: real(*a, read=_fake_read(table), series_from=lambda *x: None, **k))
    door = _door(table)

    def run(tree=None):
        return older.dry_run(reads=_reads(door), lake=(tree or Tree()).lake, now=door.now, sleep=door.sleep, threads=1)
    return table, door, run


def test_D1_no_candle_differs_and_nothing_is_kept(dry, caplog):
    table, door, run = dry
    out = run()
    assert out["differ"] == [] and out["asof"] == ASOF.isoformat() and out["names"] == 3 and out["stopped"] is None
    assert out["copies"] == [15, 15] and out["alone"] == 3 * sum(len(_page(door, "AAA", tf)) for tf in TFS)
    cut = sum(len([b for b in _page(door, "AAA", tf) if b["t"] < older.end_of(PAGE)]) for tf in TFS)
    assert out["cut"] == 3 * cut and 0 < cut * 3 < out["alone"], "two sessions back, the worker's rows on them"
    later = 3 * sum(len(_later(table, "AAA", tf)) for tf in TFS)
    assert out["later"] == out["later_differ"] == later, "the worker's own volumes: counted apart, never as a difference"
    line = _lines(caplog, "DRY through")
    want = f"DRY through {ASOF}, 3 names: 0 candles differ of {out['alone'] + out['cut']} compared"
    assert len(line) == 1 and want in line[0] and "stopped: no" in line[0]
    assert _have() == [] and not _lines(caplog, "DRY differs")


def test_D2_a_candle_that_differs_is_counted_and_listed(dry, caplog, monkeypatch):
    table, door, run = dry
    fetch, seen = door.fetch, []

    def moved(path, rev=7):
        status, headers, body = fetch(path)
        if "/BBB?tf=15&" in path:
            seen.append(path)
            if len(seen) == 2:                                          # (the second read of it)
                j = json.loads(body)
                j["bars"][500]["c"] += 0.01
                j["history_rev"] = rev
                body = json.dumps(j).encode()
        return status, headers, body
    door.fetch = moved
    out = run()
    assert len(out["differ"]) == 2 and {d[:3] for d in out["differ"]} == {("BBB", "15", "alone"), ("BBB", "15", "cut")}
    assert len(_lines(caplog, "DRY differs: BBB 15")) == 2 and "2 candles differ of" in _lines(caplog, "DRY through")[0]
    # the server wrote that series between the two reads: told apart from a fault
    seen.clear()
    door.fetch = lambda path: moved(path, rev=8)
    out = run()
    assert out["differ"] == [] and out["rewritten"] == 2


def test_D6_it_reads_through_the_last_session_whose_post_market_is_over(dry):
    _table_, door, run = dry
    door.t = datetime(2026, 11, 19, 21, 5, tzinfo=timezone.utc).timestamp()         # 16:05 ET of the next session's day
    assert run()["asof"] == ASOF.isoformat()


def test_D3_a_copy_that_lost_a_bar_differs(dry, monkeypatch):
    table, door, run = dry
    real = older.Page.rows
    monkeypatch.setattr(older.Page, "rows",
                        lambda self: real(self)[:-1] if (self.tf, self.session) == ("5", PAGE) else real(self))
    out = run()
    assert len(out["differ"]) == 3 and all(x[1:3] == ("5", "cut") and x[4] is None for x in out["differ"])


def test_D4_the_comparison_begins_once_in_dry_only_and_gives_way_to_a_pass(monkeypatch, caplog):
    ran = []
    monkeypatch.setattr(older, "dry_run", lambda: ran.append(1))
    monkeypatch.setattr(sv, "in_market_hours", lambda now: False)
    for value, n in (("0", 0), ("1", 0), ("dry", 1)):
        monkeypatch.setenv("FFSEED_ETH_OLDER", value)
        t = older.start_dry()
        assert (t is not None) == bool(n)
        if t is not None:
            t.join(10)
        assert len(ran) == n, value
    soon = datetime.now(timezone.utc) + timedelta(minutes=30)
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", soon.strftime("%Y-%m-%dT%H:%MZ/200"))
    older.start_dry().join(10)
    assert len(ran) == 1 and _lines(caplog, "DRY: not made, a pass is due")
    monkeypatch.setenv("FFSEED_ETH_OLDER_READ", "")
    monkeypatch.setattr(older, "dry_run", lambda: 1 / 0)
    older.start_dry().join(10)
    assert "DRY failed" in caplog.text
    from api.services import bars_cpu_pin
    monkeypatch.setattr(bars_cpu_pin, "background_thread", lambda *a, **k: 1 / 0)
    assert older.start_dry() is None, "the builder loop goes on without it"


def test_D5_it_waits_for_the_end_of_market_hours(monkeypatch):
    waits, ran = [], []
    monkeypatch.setenv("FFSEED_ETH_OLDER", "dry")
    monkeypatch.setattr(older, "dry_run", lambda: ran.append(len(waits)))
    monkeypatch.setattr(sv, "in_market_hours", lambda now: len(waits) < 3)
    monkeypatch.setattr(older.time, "sleep", waits.append)
    older.start_dry().join(10)
    assert ran == [3] and waits[:3] == [300] * 3
