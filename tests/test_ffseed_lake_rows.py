"""The history lake's rows as the page draws them (api/services/ffseed_lake_rows.py, read by ffseed_left_out).

What is pinned here (each proven able to fail):
  P  the page's own fixtures (app/src/data/historyLake/__fixtures__, deviceStore: pieces, indexes, prices, and the numbers
     the page's suites must draw from them) give the same rows here, and the two languages' constants are one
  W  which pieces: the newest first and no more than needed; an entry's own window and owner; one session or both
  F  what cannot be read gives no row: a missing, another's or a torn piece, pieces that overlap, a lake that is down
  J  when the lake's rows may stand below the server's: they share its first bar, and one price scale
"""
import base64
import json
import re
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import bars_fetch, extended_session, ffseed, ffseed_lake_rows as lr
from tests.test_ffseed_served import DAYS, _five
from tools.history_lake import bucketing, intraday_truth, piece as P

JS = Path(__file__).resolve().parents[1] / "app" / "src" / "data"
FIX = JS / "historyLake" / "__fixtures__"
ET = ZoneInfo("America/New_York")


# ---- a lake in memory ---------------------------------------------------------------------------------------

class Tree:
    """The published tree, as `bars_lake_parity.Lake` reads it: {ticker: its index} and {(series, the ticker a piece is
    stored under, period): its bytes}. An exception in place of either is raised. `asked`: every read, in order."""

    def __init__(self, indexes=None, blobs=None):
        self.indexes, self.blobs, self.asked = dict(indexes or {}), dict(blobs or {}), []

    def index(self, sym):
        self.asked.append(sym)
        got = self.indexes.get(sym)
        if isinstance(got, Exception):
            raise got
        return {"symbol": sym, **got} if isinstance(got, dict) else got

    def piece(self, sym, series, period, index):
        key = (series, index["series"][series][period].get("sym") or sym, period)
        self.asked.append(key)
        got = self.blobs.get(key)
        if isinstance(got, Exception):
            raise got
        return None if got is None else P.decode_piece(got)

    def put(self, sym, series, rows, *, owner=None, splits=None, **window):
        """`rows` (raw) as the lake publishes them under `sym`: a piece a period, stored under `owner`, and the index's
        entries, each with `window` (`from`, `until`)."""
        doc = self.indexes.setdefault(sym, {"v": 1, "series": {}, "splits": []})
        if splits is not None:
            doc["splits"] = [list(s) for s in splits]
        parts = {}
        for r in rows:
            parts.setdefault(P.period_of(series, bucketing.et_date_of(r["t"])), []).append(r)
        for period, part in parts.items():
            blob = P.encode_piece(owner or sym, series, period, P.bars_from_floats(
                *([r[k] for r in part] for k in "tohlcv"), [1] * len(part)), quality=1)
            self.blobs[(series, owner or sym, period)] = blob
            doc["series"].setdefault(series, {})[period] = {
                "bars": len(part), "bytes": len(blob), "crc": P.read_header(blob)["crc"], "first": part[0]["t"],
                "last": part[-1]["t"], "off": 0, **({"sym": owner} if owner else {}), **window}
        return self

    def lake(self, **kw):
        return lr.LakeIndex(lambda: self, **kw)

    def pieces(self):
        """The pieces read so far, as `series/period`, each read counted."""
        return [f"{k[0]}/{k[2]}" for k in self.asked if isinstance(k, tuple)]


def older(tree, sym, series, before=2 ** 40, count=10 ** 6, **kw):
    return lr.lake_older(sym, series, before, count, lake=tree.lake(), **kw)


def _ts(d, h, m=0):
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


def _bar(t, px=10.0, v=100.0):
    return {"t": t, "o": px, "h": px + 0.5, "l": px - 0.5, "c": px + 0.25, "v": v}


def _daily_minute(first, last, h=10, **kw):
    """One 1m bar at `h`:00 ET of each trading day from `first` to `last`."""
    out, d = [], first
    while d <= last:
        if extended_session.inside(_ts(d, h)):
            out.append(_bar(_ts(d, h), **kw))
        d = date.fromordinal(d.toordinal() + 1)
    return out


def _as_served(rows):
    return [{**r, "v": int(r["v"])} for r in rows]


# ---- P: the page's own fixtures -----------------------------------------------------------------------------

def _fixture(name):
    fx = json.loads((FIX / name).read_text(encoding="ascii"))
    return fx, Tree({fx["symbol"]: fx["index"]},
                    {(p["series"], fx["symbol"], p["period"]): base64.b64decode(p["b64"]) for p in fx["pieces"]})


@pytest.mark.parametrize("series, bars", [("5", 215), ("60", 21), ("60e", 48)])
def test_P1_the_source_fixtures_bars_are_the_pages(series, bars):
    """source.json: raw pieces, a 4:1 and a 1:2 split between them; the adjusted columns are the ones source.test.js must
    get. The page then puts them at the server's grain (historyFeed.js lakeBar): the server's own functions here."""
    fx, tree = _fixture("source.json")
    t, adj = fx["expected"][series]["raw"]["t"], fx["expected"][series]["adjusted"]
    raw_from = _ts(date.fromisoformat(fx["index"]["splits"][-1][0]), 0)

    def px(x, at):
        return intraday_truth.price4_float(round(x * 1e6)) if at >= raw_from else bars_fetch._px(x)
    want = [{"t": at, **{k: px(adj[k][i], at) for k in "ohlc"}, "v": bars_fetch._safe_volume(adj["v"][i])}
            for i, at in enumerate(t) if extended_session.inside(at)]
    assert len(t) == bars and len(want) >= bars - 1 and any(at < raw_from for at in t) and any(at >= raw_from for at in t)
    got = older(tree, fx["symbol"], series)
    assert got == lr.LakeRows(want, True, want[0]["t"], [])
    # cut anywhere: the rows before, and the lake's own rows from there on
    for i in (1, len(want) // 2, len(want) - 1):
        cut = lr.lake_older("mu-lt", series, want[i]["t"], 7, lake=tree.lake())        # (the app's spelling of MU.LT)
        assert cut.rows == want[max(0, i - 7):i] and cut.beside[:20] == want[i:i + 20]
        assert cut.to_start is (i <= 7)


@pytest.mark.parametrize("series", ["30", "60", "60e"])
def test_P2_a_split_adjusted_volume_is_the_sum_of_its_15m_bars_whole_shares(series):
    """rollup.json: bars-api's volumes (tests/test_history_lake_rollup_fixture.py proves they are); `old`: the bar's own
    raw volume times the factor, which stays where the lake has no 15m to read."""
    fx, tree = _fixture("rollup.json")

    def vols(got):
        return {str(b["t"]): b["v"] for b in got.rows}

    def inside(table):
        return {t: v for t, v in table.items() if extended_session.inside(int(t))}
    want, old = inside(fx["expected"][series]), inside(fx["old"][series])
    assert vols(older(tree, "RLUP", series)) == want and want != old and len(want) >= 60
    assert vols(older(tree, "RLUP", "15")) == inside(fx["expected"]["15"])
    # a 15m piece that cannot be read leaves the bars their own volume and costs no row (source.js loadBars)
    for key in [k for k in tree.blobs if k[0] == "15"]:
        tree.blobs[key] = ConnectionError("down")
    assert vols(older(tree, "RLUP", series)) == old
    del tree.indexes["RLUP"]["series"]["15"]
    assert vols(older(tree, "RLUP", series)) == old


def test_P3_the_split_factors_are_the_fixtures():
    cases = json.loads((FIX / "adjust.json").read_text(encoding="utf-8"))["cases"]
    assert len(cases) == 9
    for c in cases:
        table = lr.split_table({"splits": c["table"]})
        f = lr._factors(np.array(c["t"], dtype=np.int64), table)
        for k in "ohlc":
            assert (np.array(c["raw"][k]) / f).tolist() == c["adjusted"][k], (c["name"], k)
        assert (np.array(c["raw"]["v"]) * f).tolist() == c["adjusted"]["v"], c["name"]
    # a row that is no split is not one (adjust.js cleanSplitTable), and the dates are put in order
    odd = [["2026-07-01", 2], ["2026-1-1", 2.0], ["2026-06-01", 0], ["2026-06-01", -2.0], ["2026-06-02", 1.0], "x", None,
           ["2026-06-03", float("inf")], ["2026-06-04", True], ["2026-06-05", "3"], ["2026-06-06"], ["2026-05-01", 0.5]]
    assert lr.split_table({"splits": odd}) == [("2026-05-01", 0.5), ("2026-07-01", 2.0)]
    assert lr.split_table({}) == lr.split_table(None) == lr.split_table({"splits": "no"}) == []
    # the split counts from 00:00 New York on its date, that second included (adjust.js segmentFactors: `t < before`)
    at = lr._midnight("2026-07-01")
    assert lr._factors(np.array([at - 1, at], dtype=np.int64), [("2026-07-01", 2.0)]).tolist() == [2.0, 1.0]


def test_P4_the_prices_and_volumes_are_the_servers():
    """deviceStore/truthPrice.cases.json (a raw price) and __fixtures__/server_price.json (an adjusted one, a volume):
    the cases both languages' own suites read."""
    cases = json.loads((JS / "deviceStore/truthPrice.cases.json").read_text(encoding="utf-8"))["cases"]
    x = np.array([c["raw"] / 1e6 for c in cases])
    assert lr._price(x, np.ones(x.size, dtype=bool)) == [c["halfup"] / 1e4 for c in cases]
    assert lr._price(x, np.zeros(x.size, dtype=bool)) == [c["python_round"] / 1e4 for c in cases]
    assert any(c["halfup"] != c["python_round"] for c in cases)
    doc = json.loads((JS / "deviceStore/__fixtures__/server_price.json").read_text(encoding="utf-8"))
    pairs = [p for p in doc["cases"] if p[0] is not None and p[0] > 0]
    x = np.array([p[0] for p in pairs])
    assert len(pairs) > 1000 and lr._price(x, np.zeros(x.size, dtype=bool)) == [p[1] for p in pairs]
    # a raw price off the 1e-6 grid has no exact integer to round: the server's rule (truthPrice's own guard), not 0.7002
    assert lr._price(np.array([0.70014999999]), np.array([True])) == [0.7001] == [round(0.70014999999, 4)]
    vols = [p for p in doc["volumes"] if isinstance(p[0], (int, float))]
    assert len(vols) > 10 and lr._shares(np.array([float(p[0]) for p in vols])).tolist() == [p[1] for p in vols]


def test_P4b_a_bar_after_the_last_split_is_raw_and_one_before_it_adjusted():
    """1.00105 is a decimal half that a float holds from below: the vendor's own price goes up (truthPrice), an adjusted
    one as Python rounds it (serverPrice): the two bars differ by the last decimal on the page, so here too."""
    rows = [_bar(_ts(DAYS[0], 10), 2.0021), _bar(_ts(DAYS[1], 10), 1.00105)]
    got = older(Tree().put("X", "5", rows, splits=[(DAYS[1].isoformat(), 2.0)]), "X", "5")
    assert [b["o"] for b in got.rows] == [1.001, 1.0011] and [b["v"] for b in got.rows] == [200, 100]


def test_P5_the_constants_are_the_pages():
    reducer = (JS / "barStore/reducer.js").read_text(encoding="utf-8")
    for name in ("BASIS_EPS", "BASIS_VOL_TOL", "BASIS_MAX_PAIRS"):
        assert float(re.search(rf"^(?:export )?const {name} = ([\d.]+)", reducer, re.M).group(1)) == getattr(lr, name), name
    adjust = (JS / "historyLake/adjust.js").read_text(encoding="utf-8")
    spans = re.search(r"ROLLED_SPAN = Object\.freeze\(\{([^}]*)\}\)", adjust).group(1)
    assert {k: int(v) for k, v in re.findall(r"'(\w+)': (\d+)", spans)} == lr.ROLLED_SPAN
    assert re.search(r"ROLL_BASE = '(\w+)'", adjust).group(1) == lr.ROLL_BASE


# ---- W: which pieces ----------------------------------------------------------------------------------------

def test_W1_the_newest_pieces_first_and_no_more_than_needed():
    rows = _daily_minute(date(2026, 3, 2), date(2026, 11, 18))                    # nine monthly pieces of 13 to 23 bars
    end = rows[-1]["t"] + 60
    want = _as_served(rows)

    def read(count, **kw):
        tree = Tree().put("X", "1", rows)
        got = older(tree, "X", "1", end, count, **kw)
        return got, sorted(tree.pieces())
    got, pieces = read(30)
    assert got == lr.LakeRows(want[-30:], False, want[-30]["t"], []) and pieces == ["1/2026-10", "1/2026-11"]
    got, pieces = read(len(rows))
    assert got == lr.LakeRows(want, True, want[0]["t"], []) and len(pieces) == len(set(pieces)) == 9
    got, pieces = read(len(rows) - 1)                       # every piece read, one row of them over: older ones exist
    assert got.rows == want[1:] and got.to_start is False and len(pieces) == 9
    # rows a caller does not want do not count: the reading goes on until enough of the others are held
    even = {r["t"] for r in rows[::2]}
    got, pieces = read(30, keep=lambda t: t in even)
    assert got.rows == [r for r in want if r["t"] in even][-30:] and got.to_start is False and 3 <= len(pieces) < 9
    # the two pieces hold exactly the rows asked for: that is no proof that the lake holds none older
    n = sum(1 for r in rows if r["t"] >= _ts(date(2026, 10, 1), 0))
    got, pieces = read(n)
    assert got.rows == want[-n:] and got.to_start is False and len(pieces) == 2
    assert read(0)[0].rows == [] and older(Tree().put("X", "1", rows), "X", "1", rows[0]["t"], 5) == ([], True, None, [])


def test_W2_an_entry_counts_its_own_window_and_names_the_ticker_its_piece_is_stored_under():
    """A renamed ticker's index points at the old one's pieces; `from` is inclusive and `until` exclusive."""
    rows = _five()
    a, b = rows[100]["t"], rows[900]["t"]
    tree = Tree().put("NEW", "5", rows, owner="OLD", **{"from": a, "until": b})
    got = older(tree, "NEW", "5")
    assert got.rows == rows[100:900] and got.to_start is True and got.first_t == a
    assert tree.asked == ["NEW", ("5", "OLD", "2026Q4")]
    assert [e[:3] for e in lr.periods(tree.index("NEW"), "5")] == [(a, b - 1, "2026Q4")]
    assert older(tree, "NEW", "5", a) == ([], True, None, [])                       # nothing of this ticker before it


def test_W3_a_row_outside_its_days_session_is_no_row_and_keep_chooses_among_the_others():
    day, holiday, half = date(2026, 11, 18), date(2026, 11, 26), date(2026, 11, 27)
    rows = [_bar(_ts(day, 3, 55)), _bar(_ts(day, 4)), _bar(_ts(day, 9, 30)), _bar(_ts(day, 19, 55)), _bar(_ts(day, 20)),
            _bar(_ts(date(2026, 11, 21), 10)), _bar(_ts(holiday, 10)), _bar(_ts(half, 16, 55)), _bar(_ts(half, 17))]
    tree = Tree().put("X", "5", rows)
    good = _as_served([rows[i] for i in (1, 2, 3, 7)])
    assert older(tree, "X", "5") == lr.LakeRows(good, True, good[0]["t"], [])
    got = older(tree, "X", "5", keep=ffseed.is_rth_bar)
    # `first_t` is of either session: the day the lake begins, which is what the server's own first row is held against
    assert got == lr.LakeRows([good[1]], True, good[0]["t"], [])
    assert older(tree, "X", "5", rows[3]["t"], keep=ffseed.is_rth_bar).beside == [good[2], good[3]]     # both sessions


def test_W4_enough_rows_stand_beside_the_answer_to_compare_with():
    """A piece that ends just after the answer's first bar proves little: the next one is read too."""
    rows = _daily_minute(date(2026, 3, 2), date(2026, 11, 18))
    want = _as_served(rows)
    at = next(i for i, r in enumerate(rows) if r["t"] >= _ts(date(2026, 4, 29), 0))        # two bars of April from here on
    tree = Tree().put("X", "1", rows)
    got = older(tree, "X", "1", rows[at]["t"], 5)
    assert got.rows == want[at - 5:at] and got.beside[:lr.BASIS_MAX_PAIRS] == want[at:at + lr.BASIS_MAX_PAIRS]
    assert "1/2026-08" not in tree.pieces() and "1/2026-07" in tree.pieces()               # 64 of them, no whole history


# ---- F: what cannot be read ---------------------------------------------------------------------------------

def test_F1_a_missing_another_or_a_torn_piece_gives_no_row_and_ends_nothing():
    rows = [_bar(_ts(date(2026, 9, 30), 10))] + _five(days=DAYS[:1])                      # a piece in each of two quarters

    def tree():
        return Tree().put("X", "5", rows)
    assert len(older(tree(), "X", "5").rows) == len(rows)
    first, last = ("5", "X", "2026Q3"), ("5", "X", "2026Q4")
    other = Tree().put("Y", "5", rows)
    for spoil in (lambda t: t.blobs.pop(first), lambda t: t.blobs.update({first: b"torn"}),
                  lambda t: t.blobs.update({first: t.blobs[first][:-3]}),
                  lambda t: t.blobs.update({first: other.blobs[("5", "Y", "2026Q3")]}),           # another ticker's
                  lambda t: t.indexes["X"]["series"]["5"]["2026Q3"].update(crc=1)):               # not the index's
        t = tree()
        spoil(t)
        lake = t.lake()
        assert lr.lake_older("X", "5", 2 ** 40, 10 ** 6, lake=lake) is None
        t.blobs[first] = tree().blobs[first]
        t.indexes["X"]["series"]["5"]["2026Q3"]["crc"] = P.read_header(t.blobs[first])["crc"]
        assert len(lr.lake_older("X", "5", 2 ** 40, 10 ** 6, lake=t.lake()).rows) == len(rows) and last in t.asked


def test_F2_pieces_that_do_not_follow_each_other_in_time_are_no_series():
    rows = [_bar(_ts(date(2026, 9, 30), 10))] + _five(days=DAYS[:1])
    tree = Tree().put("X", "5", rows)
    assert len(older(tree, "X", "5").rows) == len(rows)
    tree.indexes["X"]["series"]["5"]["2026Q4"]["first"] = 5            # (the index now takes the newer piece for the older)
    assert older(tree, "X", "5") is None


def test_F3_no_index_or_no_such_series_is_no_answer_not_an_empty_one():
    tree = Tree({"NONE": None, "Z": {"symbol": "ZZ", "series": {}}}).put("X", "5", _five(days=[DAYS[0]]))
    assert older(tree, "GONE", "5") is None and older(tree, "NONE", "5") is None and older(tree, "X", "1") is None
    assert tree.pieces() == [] and tree.lake().index("Z") is None                         # another ticker's index


def test_F4_a_lake_that_is_down_is_left_alone_and_one_names_fault_is_not_an_outage(caplog):
    tree = Tree({"DOWN": ConnectionError("no route")}).put("X", "5", _five(days=[DAYS[0]]))
    lake = tree.lake()
    tree.blobs[("5", "X", "2026Q4")] = b"torn"
    for _ in range(2 * lr.FAILS_MAX):
        assert lr.lake_older("X", "5", 2 ** 40, 9, lake=lake) is None
    assert lake.failed == 0                                          # a piece that does not decode: that name's own fault
    for _ in range(2 * lr.FAILS_MAX):
        assert lake.index("DOWN") is None
    assert lake.failed == lr.FAILS_MAX and tree.asked.count("DOWN") == lr.FAILS_MAX and lake.index("NEW") is None
    assert sum("history lake cannot be read" in r.getMessage() for r in caplog.records) == 1


# ---- J: may the two be joined? ------------------------------------------------------------------------------

def _beside(rows):
    return lr.LakeRows([], True, None, rows)


def test_J1_the_basis_verdict_is_the_pages():
    rows = _five(days=[DAYS[0]])[:40]

    def scaled(px, vol, n=40):
        return [{**{k: r[k] * px for k in "ohlc"}, "t": r["t"], "v": r["v"] * vol} for r in rows[:n]] + rows[n:]
    assert lr.basis_verdict(rows, rows) == "same"
    assert lr.basis_verdict(rows, scaled(2, 0.5)) == "changed" and lr.basis_verdict(rows, scaled(2, 1)) == "changed"
    assert lr.basis_verdict(rows, scaled(2, 0.5, n=2)) == "changed"             # two rescaled rows are enough
    assert lr.basis_verdict(rows, scaled(2, 0.5, n=1)) == "same"                # one is not
    assert lr.basis_verdict(rows, scaled(2, 7)) == "unknown"                    # the volume says something else happened
    assert lr.basis_verdict(rows, [dict(r, h=r["h"] * 3) for r in rows]) == "unknown"          # no ONE rescale of a row
    assert lr.basis_verdict(rows, []) == lr.basis_verdict([], rows) == "unknown"
    assert lr.basis_verdict([dict(r, o=0) for r in rows], rows) == "unknown"
    # the oldest 64 shared rows decide
    more = _five(days=DAYS[:2])
    late = more[:lr.BASIS_MAX_PAIRS] + [{**{k: r[k] * 2 for k in "ohlc"}, "t": r["t"], "v": r["v"]}
                                        for r in more[lr.BASIS_MAX_PAIRS:]]
    assert lr.basis_verdict(more, late) == "same" and lr.basis_verdict(more[1:], late) == "same"
    assert lr.basis_verdict(more[2:], late) == "changed"


def test_J2_the_lake_must_hold_the_answers_first_bar():
    rows = _five(days=[DAYS[0]])[:40]
    assert lr.join_fault(rows, _beside(rows)) is None
    assert lr.join_fault(rows, _beside(rows[1:])) == "lake_gap"                 # days may lie between the two
    assert lr.join_fault(rows, _beside([])) == lr.join_fault([], _beside(rows)) == "lake_gap"


def test_J2b_the_oldest_bar_both_hold_is_the_seam_where_the_pages_own_measure_is_asked_for():
    """(`past_first`) Many an extended answer of a thin name begins with a bar the lake never has (a volume of 0), and the
    page joins on any shared bar that agrees (reducer.js applyLocal, `heldBasisProof`)."""
    rows = _five(days=[DAYS[0]])[:44]

    def times(by, which):
        return [{**r, **({k: r[k] * by for k in "ohlc"} if i in which else {})} for i, r in enumerate(rows)][5:]
    assert lr.join_fault(rows, _beside(rows[5:])) == "lake_gap", "NON-VACUITY: refused for the first bar alone"
    assert lr.join_fault(rows, _beside(rows[5:]), past_first=True) is None
    assert lr.join_fault(rows, _beside(rows), past_first=True) is None
    assert lr.join_fault(rows, _beside([]), past_first=True) == "lake_gap", "the lake ends before the answer begins"
    assert lr.join_fault([], _beside(rows), past_first=True) == "lake_gap"
    assert lr.join_fault(rows, _beside(times(1.02, [5])), past_first=True) == "lake_basis", "the seam itself"
    assert lr.join_fault(rows, _beside(times(2.0, range(44))), past_first=True) == "lake_basis", "a split"
    for off, want in (((9, 17, 25), None), ((9, 17, 25, 33), "lake_basis")):                    # (one close in eleven, no more)
        odd = [dict(r, c=r["c"] * 1.02) if i in off else r for i, r in enumerate(rows)][5:]
        assert lr.join_fault(rows, _beside(odd), past_first=True) == want, off


def test_J3_and_be_on_the_answers_price_scale():
    rows = _five(days=[DAYS[0]])[:44]

    def off(which, by=1.02):
        return [{**r, **({k: r[k] * by for k in "ohlc"} if i in which else {})} for i, r in enumerate(rows)]
    assert lr.join_fault(rows, _beside(off(range(44), 2.0))) == "lake_basis"                    # a split
    assert lr.join_fault(rows, _beside(off([0]))) == "lake_basis"                               # the seam itself
    assert lr.join_fault(rows, _beside(off([0], 1.004))) is None                                # inside the page's 0.5%
    assert lr.join_fault(rows, _beside(off([3, 4], 2.0))) == "lake_basis"            # two rows of one rescale (basisVerdict)
    # one shared close in eleven may be off by more, not two (reducer.js _basisProven's measure)
    odd = [dict(r, c=r["c"] * 1.02) if i % 11 == 5 else r for i, r in enumerate(rows)]
    assert lr.join_fault(rows, _beside(odd)) is None
    assert lr.join_fault(rows, _beside([dict(r, c=r["c"] * 1.02) if i == 1 else r for i, r in enumerate(odd)])) == "lake_basis"
