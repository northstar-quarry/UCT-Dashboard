"""⭐⭐ THE SERVER LANES READ COMPANY FILINGS, AND GET THE CHART'S NUMBERS (2026-11-30).

A saved indicator that reads a company's filings (``sym('EV-FED-Q0', close) / sym('EV-FED-QB4', close) - 1``: diluted EPS
growth on the year) is evaluated by the alert lane with the series ``ast_data_supply`` places, which is now the chart's
placement for filing figures too: each figure lands on the first session whose close is at or after its FILING's public
instant, and a lag form (``QB1..QB8``, ``YB1..YB3``) reads the period k back AS UCT HELD IT on that bar
(``ast_data_supply.lag_financial_field``, the port of ``pineFinancial.js::lagFinancialField``).

Held here, on the REAL filings of #3491 (``tests/fundamentals_pit/fixtures/depth_*.json``, AAPL / MSFT / NVDA, run
through the store's own derivation and the door's ``build_fields``: nothing re-implemented):

  1. THE FIXTURE THE CHART IS HELD TO IS TODAY'S SERVER: ``app/src/components/chart/engine/serverFilingsParity.json``
     is recomputed here (the door's points, the bars, and every column this lane computes, run-length encoded), so it
     cannot go stale; ``serverFilingsParity.test.js`` computes the same formulas through the chart's member path
     (``applyPatch`` + ``computeFor`` with the same document) and asserts the chart's column IS this one, bar for bar.
     Write it with ``SERVER_FILINGS_PARITY_WRITE=1``.
  2. THE NUMBERS ARE THE FILINGS': on hand-checked bars the server's EPS / revenue growth is the filed figures' ratio
     (NVIDIA 10-Qs, named), never a number this engine produced; a bar before a filing's session still reads the
     older quarter (the 16:42 ET 10-K lands the NEXT session).
  3. THE ALERT LANE IS THIS COLUMN: ``alert_user_series`` admits the read, evaluates the same column on the store's
     ``YYYYMMDD`` bars, and an alert on EPS growth fires from the bar the filing made it true (and not the bar before).
  4. THE REFUSALS ARE THE CHART'S, BY NAME: a sweep (scans, screen backtests) reads filings per symbol from the copy
     UCT holds (tests/test_sweep_reads_everything.py); a weekly chart is refused here; a company with no filings, a withheld per-share figure, a document still gathering
     each answer nothing, never a number.
"""
from __future__ import annotations

import json
import math
import os
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_data_supply as fds
from api.services import ast_interpret
from tests.fundamentals_pit import _depth as D

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "app" / "src" / "components" / "chart" / "engine" / "serverFilingsParity.json"
CLOSE = {"type": "series", "name": "close"}
ISSUERS = ("AAPL", "MSFT", "NVDA")
FIELDS = ("EARNINGS_PER_SHARE_DILUTED:FQ", "EARNINGS_PER_SHARE_DILUTED:FY", "TOTAL_REVENUE:FQ")
FIRST, LAST = date(2023, 1, 2), date(2026, 11, 27)


def _sym(t):
    return {"type": "sym", "value": t, "args": [CLOSE]}


def _op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def _num(v):
    return {"type": "num", "value": v}


def _q(code, k):
    return "EV-F%s-Q0" % code if k == 0 else "EV-F%s-QB%d" % (code, k)


def _growth(code, k):
    """The year-over-year growth of the quarter k back: Q(k) / Q(k+4) - 1."""
    return _op("-", _op("/", _sym(_q(code, k)), _sym(_q(code, k + 4))), _num(1))


#: key -> tree: the four quarters of EPS and of sales growth (the L20 table's eight numbers), the raw quarter, and the
#: fiscal year with the one before it (``YB1`` steps a YEAR over the FY field).
FORMULAS = dict(
    [("epsGrowth%d" % k, _growth("ED", k)) for k in range(4)]
    + [("salesGrowth%d" % k, _growth("RV", k)) for k in range(4)]
    + [("eps", _sym("EV-FED-Q0")), ("epsFy", _sym("EV-FED-Y0")), ("epsFyBack1", _sym("EV-FED-YB1"))])


def bars():
    """Every weekday from FIRST to LAST (a session per day: the daily placement reads each bar's own day)."""
    out, d, i = [], FIRST, 0
    while d <= LAST:
        if d.weekday() < 5:
            out.append({"t": d.isoformat(), "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0, "v": 1000.0 + i})
            i += 1
        d += timedelta(days=1)
    return out


def document(sym):
    """What ``pine_financial.read`` hands for the fixture issuer (the door's own fields, only the three read here)."""
    served = D.served(sym)
    return {"schema": "uct.pine-financial/v1", "symbol": sym, "family": "financial", "familyState": "ok",
            "state": "ready", "refreshedAt": 1, "fields": {k: served[k] for k in FIELDS}}


def _plain(col):
    return [None if (v is None or (isinstance(v, float) and not math.isfinite(v))) else float(v) for v in col]


def _tickers(tree):
    out, stack = set(), [tree]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            if n.get("type") == "sym":
                out.add(str(n["value"]))
            stack.extend(n.get("args") or [])
    return sorted(out)


@pytest.fixture
def door(monkeypatch):
    """``pine_financial.read`` answers the fixture issuer's document (or ``state["doc"]`` when a case sets one)."""
    state = {"doc": None}
    monkeypatch.setattr("api.services.pine_financial.read",
                        lambda s, now=None: state["doc"] if state["doc"] is not None else document(s))
    monkeypatch.setattr("api.services.pine_financial.stage", lambda: "admins")
    fds.clear_cache()
    yield state
    fds.clear_cache()


def server_column(tree, chart, sym):
    symbols, refused = fds.supply(_tickers(tree), chart, tf="D", symbol=sym)
    assert refused == {}, refused
    return _plain(ast_interpret.interpret(tree, chart, opts={"tf": "D", "symbols": symbols}))


def rle(col):
    out = []
    for v in col:
        if out and out[-1][0] == v:
            out[-1][1] += 1
        else:
            out.append([v, 1])
    return out


def unrle(runs):
    return [v for v, n in runs for _ in range(n)]


def build():
    chart = bars()
    cases = []
    for sym in ISSUERS:
        for key, tree in FORMULAS.items():
            cases.append({"id": "%s %s" % (sym, key), "symbol": sym, "key": key, "tree": tree,
                          "expect": rle(server_column(tree, chart, sym))})
    return {"why": "tests/test_ast_data_supply_filings.py: the SERVER's columns (ast_data_supply + ast_interpret) for "
                   "company filing reads on real SEC filings; serverFilingsParity.test.js holds the chart's member "
                   "path to them, bar for bar. Write with SERVER_FILINGS_PARITY_WRITE=1.",
            "first": FIRST.isoformat(), "last": LAST.isoformat(),
            "documents": {sym: document(sym) for sym in ISSUERS}, "cases": cases}


# ═══ 1. the fixture the chart is held to is today's server ══════════════════════════════════════════════════════════

def test_the_parity_fixture_is_the_servers_columns_today(door):
    doc = json.loads(json.dumps(build()))
    if os.environ.get("SERVER_FILINGS_PARITY_WRITE") == "1":
        tmp = OUT.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
        os.replace(tmp, OUT)
    committed = json.loads(OUT.read_text(encoding="utf-8"))
    assert committed == doc, "serverFilingsParity.json is stale: rerun with SERVER_FILINGS_PARITY_WRITE=1"


def test_the_fixture_is_not_vacuous(door):
    """Every column has values and withheld bars, and each growth column changes value at filings (a step function)."""
    doc = build()
    n = len(bars())
    for c in doc["cases"]:
        col = unrle(c["expect"])
        assert len(col) == n
        assert any(v is not None for v in col), c["id"]
        assert len({v for v in col if v is not None}) >= (3 if c["key"] != "epsFyBack1" else 2), c["id"]
    # before the first quarter a year back is known, a growth bar is withheld, never `na` read as a number
    first = next(c for c in doc["cases"] if c["id"] == "NVDA epsGrowth3")
    assert unrle(first["expect"])[0] is None


# ═══ 2. the numbers are the filings' ════════════════════════════════════════════════════════════════════════════════

def _at(sym, key, period_end):
    return [p for p in D.served(sym)[key]["points"] if p["periodEnd"] == period_end][-1]["v"]


def test_nvidia_eps_and_sales_growth_are_the_filed_figures_ratio(door):
    """NVIDIA's Q3 FY2026 10-Q (quarter ended 2025-10-26): diluted EPS 1.30 against 0.78 a year earlier, revenue 57,006M
    against the Q3 FY2025 quarter (ended 2024-10-27). The quarter before (Q2 FY2026, ended 2025-07-27) is growth k=1."""
    chart = bars()
    days = [b["t"] for b in chart]
    eps = server_column(FORMULAS["epsGrowth0"], chart, "NVDA")
    eps1 = server_column(FORMULAS["epsGrowth1"], chart, "NVDA")
    sales = server_column(FORMULAS["salesGrowth0"], chart, "NVDA")
    want_eps = _at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-10-26") / _at(
        "NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2024-10-27") - 1
    want_sales = _at("NVDA", "TOTAL_REVENUE:FQ", "2025-10-26") / _at("NVDA", "TOTAL_REVENUE:FQ", "2024-10-27") - 1
    assert _at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-10-26") == pytest.approx(1.30)
    assert _at("NVDA", "TOTAL_REVENUE:FQ", "2025-10-26") == pytest.approx(57_006e6)
    i = days.index("2025-12-01")      # between the Q3 10-Q (2025-11-19) and the FY2026 10-K (2026-02-25)
    assert eps[i] == want_eps and sales[i] == want_sales
    want_eps1 = _at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-07-27") / _at(
        "NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2024-07-28") - 1
    assert eps1[i] == want_eps1


def test_the_after_close_10k_lands_on_the_next_session_on_the_server_too(door):
    """NVIDIA's FY2026 10-K was accepted 2026-02-25 16:42 ET: 2026-02-25 still reads Q3 as the latest quarter, 2026-02-26
    reads Q4 FY2026 (ended 2026-01-25) against Q4 FY2025."""
    chart = bars()
    days = [b["t"] for b in chart]
    eps = server_column(FORMULAS["epsGrowth0"], chart, "NVDA")
    q3 = _at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-10-26") / _at(
        "NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2024-10-27") - 1
    q4 = _at("NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2026-01-25") / _at(
        "NVDA", "EARNINGS_PER_SHARE_DILUTED:FQ", "2025-01-26") - 1
    assert eps[days.index("2026-02-25")] == q3
    assert eps[days.index("2026-02-26")] == q4
    assert q3 != q4


def test_the_lag_port_is_matched_by_period_end_and_a_restatement_never_reaches_back():
    """``lag_financial_field``: an amended filing for an OLD period, published later, is never read by an earlier point."""
    eps = D.served("NVDA")["EARNINGS_PER_SHARE_DILUTED:FQ"]
    last = eps["points"][-1]
    before = [p for p in fds.lag_financial_field(eps, 8, 3)["points"] if p["periodEnd"] == last["periodEnd"]][-1]["v"]
    assert before == pytest.approx(0.67)          # Q2 FY2025 (ended 2024-07-28), eight quarters before 2026-07-26
    amended = dict(eps, points=eps["points"] + [dict(last, publicAt=last["publicAt"] + 86400 * 30, knownFrom="2026-09-28",
                                                     v=9.99, periodEnd="2024-07-28", method="direct")])
    lagged = fds.lag_financial_field(amended, 8, 3)["points"]
    assert [p for p in lagged if p["periodEnd"] == last["periodEnd"]][-1]["v"] == before
    assert fds.lag_financial_field(eps, 8, 3)["points"][0]["v"] is None       # held no quarter that far back: a gap


# ═══ 3. the alert lane is this column ═══════════════════════════════════════════════════════════════════════════════

def _definition(tree):
    return {"id": "u_00000000f301", "name": "eps", "version": 1, "meta": {"semantics": 2},
            "plots": [{"key": "value", "style": "line"}],
            "compute": {"kind": "ast", "fn": "u_00000000f301", "source": "x", "ast": tree}}


def _ints(chart):
    return [dict(b, t=int(b["t"].replace("-", ""))) for b in chart]


def test_the_alert_lane_admits_eps_growth_and_computes_the_charts_column(door):
    tree = FORMULAS["epsGrowth0"]
    fn = aus._make_value_fn("u_00000000f301", "value", _definition(tree))
    assert set(fn.reads_data) == {"EV-FED-Q0", "EV-FED-QB4"} and fn.reads_symbols == ()
    chart = bars()
    col = _plain(fn.column(_ints(chart), {}, "D", "NVDA"))
    assert col == server_column(tree, chart, "NVDA")
    assert col == unrle(next(c for c in build()["cases"] if c["id"] == "NVDA epsGrowth0")["expect"])


def test_an_alert_on_eps_growth_fires_from_the_filing_that_made_it_true(door, monkeypatch):
    """`EPS growth > 0.9` on NVIDIA: Q3 FY2026 (+67%) does not hold it; the FY2026 10-K (Q4 1.76 / 0.90, +96%) does, from
    2026-02-26 (its session), never on 2026-02-25."""
    from api.services import indicator_alert_evaluator as iae
    fn = aus._make_value_fn("u_00000000f301", "value", _definition(FORMULAS["epsGrowth0"]))
    monkeypatch.setattr(iae, "_user_value_function", lambda alert, b=None: fn)
    alert = {"id": 1, "sym": "NVDA", "tf": "D", "indicator": "u_00000000f301.value", "condition": "above",
             "threshold": 0.9, "params": "{}"}
    chart = _ints(bars())
    upto = lambda day: [b for b in chart if b["t"] <= day]  # noqa: E731
    value, fired, _ = iae._evaluate_one_closed(alert, upto(20260225), now_epoch=1_800_000_000)
    assert fired is False and value is not None and value < 0.9
    value, fired, _ = iae._evaluate_one_closed(alert, upto(20260226), now_epoch=1_800_000_000)
    assert fired is True and value > 0.9


# ═══ 4. the refusals are the chart's, by name ═══════════════════════════════════════════════════════════════════════

def test_a_sweep_admits_a_filing_read_and_another_timeframe_refuses_it_by_name():
    """⭐⭐ (2026-11-30) a sweep reads a company's filings per symbol (``SweepSupply``, tests/test_sweep_reads_everything.py);
    a symbol's daily options document stays refused in a sweep, and a weekly chart refuses both."""
    for t in ("EV-FED-Q0", "EV-FED-QB4", "EV-FRV-QB7", "EV-FED-Y0", "EV-FED-YB1", "EV-FED-T0"):
        assert fds.is_server_read(t), t
        assert fds.lane_refusal(t, "D") is None, t
        assert fds.lane_refusal(t, "D", sweep=True) is None, t
        assert fds.per_symbol_sweep_kind(t) == "filings", t
        assert fds.lane_refusal(t, "W")[0] == fds.TIMEFRAME, t
    from api.services import scan_definition
    assert scan_definition.formula_data_sweep_refusal(_sym("EV-FED-QB4")) is None
    why = scan_definition.formula_data_sweep_refusal(_sym("EV-FIV-D0"))
    assert why and "EV-FIV-D0" in why
    # the gaps-on spelling, a refused id, a period the field is not served for: not reads the server supplies
    assert fds.financial_read_of("EV-FED-Q1") is None and fds.financial_read_of("EV-FEQ-YB1") is None
    assert fds.financial_read_of("EV-FED-QB4") == {"field": "EARNINGS_PER_SHARE_DILUTED", "period": "FQ", "gaps": False,
                                                    "store": fds.FILINGS_STORE, "lag": 4, "lagMonths": 3,
                                                    "reportLag": None, "derive": None, "latestOnly": False}
    assert fds.financial_read_of("EV-FED-YB2")["lagMonths"] == 12
    assert fds.financial_read_of("EV-FIV-D0")["lag"] is None                  # a UCT store's daily read is unchanged


@pytest.mark.parametrize("doc,words", [
    ({"symbol": "SPY", "state": "ready", "familyState": "none", "fields": {}}, "holds no figures from company filings"),
    ({"symbol": "NVDA", "state": "ready", "familyState": "ok",
      "fields": {"EARNINGS_PER_SHARE_DILUTED:FQ": {"state": "withheld"}}}, "split history could not be verified"),
    ({"symbol": "NVDA", "state": "pending"}, "gathering"),
    ({"symbol": "NVDA", "state": "ready", "familyState": "ok",
      "fields": {"EARNINGS_PER_SHARE_DILUTED:FQ": {"state": "missing"}}}, "holds no"),
])
def test_a_document_that_cannot_answer_answers_nothing_by_name(door, doc, words):
    door["doc"] = doc
    got = fds.financial_series("EV-FED-Q0", bars()[:30], doc["symbol"])
    assert isinstance(got, tuple) and got[0] == fds.UNAVAILABLE and words in got[1], got
    # and the alert lane answers no number on any bar
    fn = aus._make_value_fn("u_00000000f301", "value", _definition(_sym("EV-FED-Q0")))
    assert set(_plain(fn.column(_ints(bars()[:30]), {}, "D", doc["symbol"]))) == {None}
