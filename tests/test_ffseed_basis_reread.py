"""The worker's vendor re-read of the symbols a build left out as `basis` (2026-12-15, ffseed_basis_reread).

#5199 keeps a symbol whose stored intraday window holds a declared split as a cliff out of the packs; nothing on the
worker ever rewrote such a series (the split heal writes only on the serve path, which the worker never runs), so SITM
stayed out night after night. FFSEED_BASIS_REREAD=dry names the symbols; =1 re-reads them from the vendor over the pack
depth, writes through the normal door with the undo log, asks THE detector again, and the next build packs what cleared."""
import time
from datetime import datetime

import pytest

from api.services import bars_sanitize, ffseed, ffseed_basis_reread as br, ffseed_format as fmt
from tests.test_ffseed import _ALL, _eth_day, _fake_read, _offline_split_sources  # noqa: F401
from tests.test_ffseed_split_basis import ASOF, CLIFF, DAYS, ROWS, SPLIT, _times

NOW = datetime(2026, 11, 18, 23, 0, tzinfo=ffseed.ET)        # the as-of evening, after the build
ROLES = (("5", "15"), ("30", "60"), "15")                    # bars_fetch's split (BARS_DERIVE_FROM_BASE off)


@pytest.fixture(autouse=True)
def _private(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("FFSEED_BASIS_REREAD", raising=False)
    monkeypatch.delenv("FFSEED_DEPTH_15", raising=False)
    monkeypatch.setattr(bars_sanitize, "_meta_cached",
                        lambda t: {"ipo": None, "splits": [(SPLIT.isoformat(), 3.0)], "spinoffs": []})


class Store:
    """The worker's store as the re-read sees it: read (the build's), held / store (the write door), the undo log."""

    def __init__(self, table):
        self.table = {k: [dict(b) for b in v] for k, v in table.items()}
        self.undo, self.fetched = [], []
        self.read = _fake_read(self.table)

    def held(self, sym, tf, lo):
        return [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in self.table.get((sym, tf), []) if b["t"] >= lo]

    def store(self, sym, tf, rows, checked):
        assert self.undo and self.undo[-1][:2] == (sym, tf), "the pre-image is logged BEFORE the write"
        by_t = {b["t"]: b for b in self.table.get((sym, tf), [])}
        by_t.update({b["t"]: dict(b) for b in rows})
        self.table[(sym, tf)] = [by_t[t] for t in sorted(by_t)]
        return len(rows)

    def log_undo(self, sym, tf, before, keys, reason):
        self.undo.append((sym, tf, list(keys), reason))
        return len(keys)

    def vendor(self, answer):
        def fetch(sym, tf, frm, to):
            self.fetched.append((sym, tf, frm, to))
            return [dict(b) for b in answer]
        return fetch

    def run(self, answer=ROWS, **kw):
        return br.run_due(NOW, fetch=self.vendor(answer), store=self.store, derive=lambda *a: [], held=self.held,
                          undo=self.log_undo, read=self.read, pace=lambda: None, roles=ROLES, **kw)


def build(store, tf="15", syms=("AAA", "BBB")):
    data, st = ffseed.build_tf(tf, list(syms), ASOF, "B", depth=300, read=store.read, complete=_ALL)
    return set(fmt.read_trailer(data)["symbols"]), st


def _noted(monkeypatch, mode, basis=None):
    monkeypatch.setenv("FFSEED_BASIS_REREAD", mode)
    br.note_build("B1", ASOF, {"AAA": ["15"]} if basis is None else basis)


# ---- the build names them ------------------------------------------------------------------------------------------

def test_the_build_names_each_symbol_it_leaves_out_as_basis_and_hands_them_over_outside_the_manifest():
    s = Store({("AAA", "15"): CLIFF, ("BBB", "15"): ROWS, ("AAA", "1"): CLIFF, ("BBB", "1"): ROWS})
    packed, st = build(s)
    assert packed == {"BBB"} and st["basis"] == 1 and st["basis_names"] == ["AAA"]
    built = ffseed.build(tfs=["1", "15"], symbols=["AAA", "BBB"], asof=ASOF, read=s.read, min_symbols=1,
                         complete=_ALL, ext_symbols=[], now=datetime(2026, 11, 19, 1, 31, tzinfo=ffseed.ET))
    assert built["basis"] == {"AAA": ["1", "15"]}
    assert "basis_names" not in str(built["manifest"]), "devices are never sent the names"


def test_the_nightly_publish_records_them_and_the_seed_loop_re_reads_before_the_spike_share(monkeypatch):
    from api.services import data_sync, one_writer, pack_reconcile, settle_share, spike_share
    monkeypatch.setenv("FFSEED_BASIS_REREAD", "dry")
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    s = Store({("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    m = ffseed.build_and_publish(tfs=["15"], symbols=["AAA", "BBB"], asof=ASOF, read=s.read, min_symbols=1,
                                 complete=_ALL, ext_symbols=[])
    assert br._read_json(br._CANDIDATES_FILE) == {"build": m["build"], "asof": ASOF.isoformat(),
                                                  "symbols": {"AAA": ["15"]}}
    order = []
    for mod in (pack_reconcile, settle_share, spike_share, br):
        monkeypatch.setattr(mod, "run_due", lambda *a, _n=mod.__name__.rsplit(".", 1)[-1], **k: order.append(_n))
    monkeypatch.setattr(one_writer, "reread_due", lambda *a, **k: order.append("one_writer"))
    ffseed.share_steps()
    assert order == ["pack_reconcile", "settle_share", "one_writer", "ffseed_basis_reread", "spike_share"]


# ---- off / dry -----------------------------------------------------------------------------------------------------

def test_off_records_nothing_and_reads_nothing(tmp_path):
    br.note_build("B1", ASOF, {"AAA": ["15"]})
    s = Store({("AAA", "15"): CLIFF})
    assert s.run() is None and s.fetched == [] and list(tmp_path.iterdir()) == []


def test_dry_names_the_cliffed_symbol_and_writes_nothing(monkeypatch, caplog):
    _noted(monkeypatch, "dry", {"AAA": ["15"], "BBB": ["15"]})
    s = Store({("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})      # BBB healed since the build: not named
    caplog.set_level("WARNING", logger="api.services.ffseed")
    st = s.run()
    assert st["listed"] == 1 and st["already_clean"] == 1 and st["reread"] == 0
    assert s.fetched == [] and s.undo == [] and s.table[("AAA", "15")] == CLIFF
    said = [r.getMessage() for r in caplog.records if "dry: would re-read" in r.getMessage()]
    assert len(said) == 1 and "AAA 15" in said[0] and "BBB" not in said[0]
    assert s.run() is None, "once per build"


# ---- 1: re-read, verified, packed ----------------------------------------------------------------------------------

def test_one_re_reads_the_pack_depth_and_the_next_build_packs_it(monkeypatch):
    s = Store({("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    assert build(s)[0] == {"BBB"}
    _noted(monkeypatch, "1")
    st = s.run()
    assert st["reread"] == st["cleared"] == 1 and st["still"] == 0
    # one 15m read, back as far as a 1000-row 15m pack reaches (39 sessions of 26 rows, + 2)
    from api.services import ffseed_onemin
    assert s.fetched == [("AAA", "15", ffseed_onemin.sessions_back(ASOF, 41), ASOF)]
    pre = sum(1 for b in CLIFF if b not in ROWS)
    assert s.undo == [("AAA", "15", [b["t"] for b in CLIFF if b not in ROWS], "basis-reread")] and pre > 0, \
        "only the rows that differ are logged and written"
    assert st["written"] == {"15": pre, "30": 0, "60": 0}
    assert s.table[("AAA", "15")] == ROWS
    packed, nst = build(s)
    assert packed == {"AAA", "BBB"} and nst["basis"] == 0
    assert s.run() is None, "once per build"


def test_a_row_the_vendor_does_not_answer_is_put_on_the_vendors_basis_by_the_detectors_ratio(monkeypatch):
    """(2026-12-18) The vendor does not answer the stored last close before the split (a row only the stream wrote).
    Its close sits on the vendor's price of that day times the split's ratio as THE detector reported it (3:1): it is
    divided by it (`scale_bar`, the one rounding), its pre-image logged first, and the series is on one basis. A row
    the vendor does not answer that is already on the vendor's basis is left as it is."""
    last = ffseed.last_rth_bucket_ts("15", DAYS[7])
    after = ffseed.last_rth_bucket_ts("15", DAYS[9])
    holed = [b for b in ROWS if b["t"] not in (last, after)]
    s = Store({("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    _noted(monkeypatch, "1")
    st = s.run(answer=holed)
    assert st["reread"] == st["cleared"] == 1 and st["still"] == 0 and st["rescaled"] == 1
    want = next(b for b in ROWS if b["t"] == last)
    got = next(b for b in s.table[("AAA", "15")] if b["t"] == last)
    assert {k: got[k] for k in "ohlc"} == {k: want[k] for k in "ohlc"} and got["v"] == want["v"] * 3
    assert [b for b in s.table[("AAA", "15")] if b["t"] == after] == [b for b in CLIFF if b["t"] == after]
    assert last in s.undo[0][2] and after not in s.undo[0][2]
    assert build(s)[0] == {"AAA", "BBB"}


def test_a_series_still_cliffed_after_the_re_read_stays_out_and_says_why(monkeypatch, caplog):
    """The vendor answers nothing of the last session before the split (rows only the stream wrote): no price of the
    vendor's judges them, so they stay on the old basis, THE detector still sees the step, and the symbol stays out."""
    day = {b["t"] for b in ROWS if ffseed._et(b["t"]).date() == DAYS[7]}
    holed = [b for b in ROWS if b["t"] not in day]
    s = Store({("AAA", "15"): CLIFF, ("BBB", "15"): ROWS})
    _noted(monkeypatch, "1")
    caplog.set_level("WARNING", logger="api.services.ffseed")
    st = s.run(answer=holed)
    assert st["reread"] == st["still"] == 1 and st["cleared"] == 0 and st["rescaled"] == 0
    assert [b for b in s.table[("AAA", "15")] if b["t"] in day] == [b for b in CLIFF if b["t"] in day]
    why = [r.getMessage() for r in caplog.records if "AAA 15: still on two bases" in r.getMessage()]
    assert len(why) == 1 and f"{len(day)} stored row(s)" in why[0] and "(0 put on the split's basis)" in why[0]
    assert "left out of the packs" in why[0]
    packed, nst = build(s)
    assert packed == {"BBB"} and nst["basis_names"] == ["AAA"]
    # the next build names it again: it waits out its cooldown, never re-read every night
    br.note_build("B2", ASOF, {"AAA": ["15"]})
    assert s.run()["cooldown"] == 1 and len(s.fetched) == 1


def test_a_thin_series_is_read_back_to_the_first_session_of_its_window(monkeypatch):
    """(2026-12-18, build 20261218T0250Z: 13 of 20 still on two bases) A full session's count of 1m rows (5 sessions
    for a 1000-row pack) reaches only the split's own session, but a thin series' window spans every stored day: the
    read starts at the window's first session, so every row before the split is the vendor's again."""
    from api.services import ffseed_onemin
    thin = [b for d in DAYS for b in _eth_day(d, 30)]          # 1m rows, 13 a regular session
    s = Store({("AAA", "1"): _times(thin, 3.0)})
    _noted(monkeypatch, "1", {"AAA": ["1"]})

    def vendor(sym, tf, frm, to):                               # the vendor answers the days it is asked for
        s.fetched.append((sym, tf, frm, to))
        return [dict(b) for b in thin if frm <= ffseed._et(b["t"]).date() <= to]

    assert ffseed_onemin.sessions_back(ASOF, br.plan_reads(["1"], ROLES)["1"]) == SPLIT
    st = br.run_due(NOW, fetch=vendor, store=s.store, derive=lambda *a: [], held=s.held, undo=s.log_undo,
                    read=s.read, pace=lambda: None, roles=ROLES)
    assert s.fetched == [("AAA", "1", DAYS[0], ASOF)]
    assert st["cleared"] == 1 and st["still"] == 0 and s.table[("AAA", "1")] == thin


def test_a_symbol_the_first_ledger_holds_is_due_again(monkeypatch):
    """The first ledger's cooldowns were earned by reads that could not reach the window: they are not this one's."""
    br._write_json("ffseed_basis_reread_ledger.json", {"AAA": time.time()})
    s = Store({("AAA", "15"): CLIFF})
    _noted(monkeypatch, "1")
    st = s.run()
    assert st["cooldown"] == 0 and st["reread"] == st["cleared"] == 1


def test_an_empty_answer_writes_nothing():
    s = Store({("AAA", "15"): CLIFF})
    res = br.reread_symbol("AAA", ["15"], ASOF, fetch=s.vendor([]), store=s.store, derive=lambda *a: [],
                           held=s.held, undo=s.log_undo, read=s.read, roles=ROLES)
    assert res["status"] == "empty" and s.undo == [] and s.table[("AAA", "15")] == CLIFF


def test_the_cap_and_the_hours(monkeypatch):
    monkeypatch.setenv("FFSEED_BASIS_REREAD_MAX", "1")
    _noted(monkeypatch, "1", {"AAA": ["15"], "CCC": ["15"]})
    s = Store({("AAA", "15"): CLIFF, ("CCC", "15"): CLIFF})
    # the next morning: the build of the 18th is still the newest, but from 04:00 ET the store is the day's
    assert br.due(ASOF, datetime(2026, 11, 19, 3, 30, tzinfo=ffseed.ET))
    assert not br.due(ASOF, datetime(2026, 11, 19, 5, 0, tzinfo=ffseed.ET)), "never in the session's hours"
    assert br.run_due(datetime(2026, 11, 19, 5, 0, tzinfo=ffseed.ET), fetch=s.vendor(ROWS)) is None
    assert not br.due(ASOF, datetime(2026, 11, 20, 3, 30, tzinfo=ffseed.ET)), "a newer session's build is due instead"
    st = s.run()
    assert st["reread"] == 1 and st["over_budget"] == 1 and [f[0] for f in s.fetched] == ["AAA"]


def test_the_reads_reach_each_timeframes_pack_through_its_base():
    from api.services import ffseed_intraday
    assert br.plan_reads(["60"], ROLES) == {"15": 1000 // 7 + 1 + 2}, "60m is derived: its 15m, 143 sessions + 2"
    assert br.plan_reads(["5", "30", "1"], ROLES) == {"5": 15, "15": 79, "1": 5}
    on = (("5",), ("15", "30", "60"), "5")                    # BARS_DERIVE_FROM_BASE=1: everything from the 5m
    assert br.plan_reads(["15", "60"], on) == {"5": 145}
    assert ffseed_intraday.tf_roles() == ROLES


# ---- on a real store: the write door and the undo log ---------------------------------------------------------------

@pytest.fixture
def sq(tmp_path, monkeypatch):
    from api.services import bars_sqlite
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    yield bars_sqlite
    bars_sqlite.bump_db_epoch()


def _prices(sq, sym, tf):
    return [(int(r[0]), round(float(r[1]), 4), round(float(r[4]), 4)) for r in sq.get_bars(sym, tf, 100000)]


def test_on_a_real_store_the_rows_are_rewritten_and_the_undo_log_puts_them_back(sq):
    from api.services import reseal_backfill

    def read(sym, tf, n):
        rows = sq.get_bars(sym, tf, n)
        return [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]} for r in rows], len(rows)

    sq.put_bars("AAA", "15", CLIFF)
    cliff = _prices(sq, "AAA", "15")
    assert br.cliffed("AAA", "15", ASOF, read)
    t0 = time.time()
    res = br.reread_symbol("AAA", ["15"], ASOF, fetch=lambda *a: [dict(b) for b in ROWS], derive=lambda *a: [],
                           read=read, roles=(("5", "15"), (), "15"))
    assert res["status"] == "cleared" and res["written"]["15"] == res["logged"] > 0
    assert _prices(sq, "AAA", "15") == [(b["t"], b["o"], b["c"]) for b in ROWS]
    logged = sq._conn().execute("SELECT COUNT(*), MIN(reason), MAX(reason) FROM reseal_changes WHERE sym='AAA'").fetchone()
    assert logged == (res["logged"], "basis-reread", "basis-reread")
    assert reseal_backfill.restore_changes("AAA", since=t0)["restored"] == {"15": res["logged"]}
    assert _prices(sq, "AAA", "15") == cliff
