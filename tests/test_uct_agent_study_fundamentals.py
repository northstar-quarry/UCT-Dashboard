"""Company results by fiscal period: fundamentals.quarterly / fundamentals.annual, `read_periods`, `period_change`.

A variation of "compare a company's revenue growth, margins and earnings growth over the last eight quarters" runs end
to end on INVENTED fixtures (ticker AAA, round synthetic figures; no real company and no market value):
  * financial statements: the REAL `financial_statements._build_licensed` over a fake `financial_history.get_history`,
    placed in the service's own process cache (or its disk store), which is exactly what the held-only read reads;
  * SEC filings: the PIT held answer shape (`serving_held.held_series`: points [effective, value, period_end, method]),
    served through the loader's one seam.
Covered: fields derived from the stores' own schemas; licensing class per source (FMP LA, SEC A, Yahoo U refused);
restatements (latest filed wins, flagged); missing quarters (no change, never the wrong comparison); fiscal-year
offsets (52/53-week years, January and September year ends); negative and zero bases; reuse of S3 `stats`;
D1 (door census over the new modules), D2 (cross-user handle), D3 (taint), 0 vendor calls, value-free logs, bounded
reads, and source mutants of the pure functions (each must fail a vector).
"""
from __future__ import annotations

import inspect
import re
import socket
import threading
import time
from datetime import datetime, timezone

import pytest

from api.services import financial_statements as fs
from api.services.cache import cache
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog, exec as X, kinds as skinds, periods as PR, plan as P
from api.services.uct_agent.study import policy, present, today as T
from api.services.uct_agent.study.datasets import fundamentals as F
from api.services.uct_agent.study.ops import periods as OP
from api.services.uct_agent.study.store import STORE

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

NOW = datetime(2026, 11, 25, 18, 0, tzinfo=T.ET)
SYM = "AAA"

# ── invented statements (fiscal year ends in January, like a late-January filer) ──────────────────────────────
#: quarter ends, oldest first; 2025-04-30 is ABSENT (a missing quarter)
Q_ENDS = ["2023-07-31", "2023-10-31", "2024-01-31", "2024-04-30", "2024-07-31", "2024-10-31", "2025-01-31",
          "2025-07-31", "2025-10-31", "2026-01-31", "2026-04-30", "2026-07-31", "2026-10-31"]
A_ENDS = ["2021-01-31", "2022-01-31", "2023-01-31", "2024-01-31", "2025-01-31", "2026-01-31"]


def _rev(i):
    return 1000.0 + 100.0 * i


def _ni(i):
    return -50.0 + 40.0 * i          # negative early: a negative base for growth


def _history(ends, scale=1.0, eps_zero_at=None):
    n = len(ends)
    rev = [_rev(i) * scale for i in range(n)]
    gp = [r * 0.5 for r in rev]
    oi = [r * 0.2 for r in rev]
    ni = [_ni(i) * scale for i in range(n)]
    eps = [0.0 if i == eps_zero_at else v / 100.0 for i, v in enumerate(ni)]
    fcf = [r * 0.1 for r in rev]
    # the FMP reader is newest first
    rv = lambda xs: list(reversed(xs))  # noqa: E731
    return {"dates": rv(list(ends)), "currency": "USD",
            "series": {"revenue": rv(rev), "gross_profit": rv(gp), "operating_income": rv(oi), "net_income": rv(ni),
                       "eps_diluted": rv(eps), "free_cash_flow": rv(fcf), "operating_cash_flow": rv(fcf),
                       "total_assets": rv([r * 3 for r in rev])}}


def build_statements(monkeypatch, q_ends=Q_ENDS, a_ends=A_ENDS, **kw):
    """The REAL licensed builder over invented reader answers (no provider: the reader is patched)."""
    from api.services.research import financial_history
    hq, ha = _history(q_ends, **kw), _history(a_ends, scale=4.0)
    monkeypatch.setattr(financial_history, "get_history",
                        lambda sym, period="quarter", full=True: hq if period == "quarter" else ha)
    payload, state = fs._build_licensed(SYM)
    assert state == "ok", state
    return payload


# ── invented SEC filings (52/53-week fiscal year; one restatement; one missing quarter) ───────────────────────

def _ts(day: str) -> float:
    return datetime.fromisoformat(day + "T21:00:00").replace(tzinfo=timezone.utc).timestamp()


#: period ends 13 weeks apart, a 52/53-week calendar (a 53-week year makes one year gap 371 days)
SEC_ENDS = ["2024-01-28", "2024-04-28", "2024-07-28", "2024-10-27", "2025-01-26", "2025-04-27", "2025-07-27",
            "2025-10-26", "2026-02-01", "2026-05-03", "2026-08-02", "2026-11-01"]
SEC_MISSING = "2025-04-27"          # no filing held for this quarter
RESTATED = "2025-07-27"             # first filed one value, a later filing another


def _filed(end: str) -> str:
    from datetime import date, timedelta
    return (date.fromisoformat(end) + timedelta(days=30)).isoformat()


def sec_answer(ends=SEC_ENDS, missing=(SEC_MISSING,), restated=RESTATED, withheld=False):
    m: dict = {"revenue_q": [], "gross_margin_ttm": [], "eps_diluted_q": [], "net_margin_ttm": []}
    for i, e in enumerate(ends):
        if e in missing:
            continue
        f = _filed(e)
        m["revenue_q"].append([_ts(f), _rev(i), e, "direct"])
        m["gross_margin_ttm"].append([_ts(f), 40.0 + i, e, "derived"])
        m["net_margin_ttm"].append([_ts(f), 10.0 + 0.5 * i, e, "derived"])
        m["eps_diluted_q"].append([_ts(f), _ni(i) / 100.0, e, "reported"])
    if restated:
        i = ends.index(restated)
        later = _filed(ends[i + 4]) if i + 4 < len(ends) else _filed(ends[-1])
        m["revenue_q"].append([_ts(later), _rev(i) + 7.0, restated, "direct"])
    return {"symbol": SYM, "metrics": {k: v for k, v in m.items() if v}, "missing": [], "withheld_split_sensitive": withheld}


class World:
    def __init__(self):
        self.sec = sec_answer()
        self.sec_how = "held"
        self.sec_calls: list = []
        self.sec_delay = 0.0
        # a GATED read (test_the_read_is_bounded): the read starts, then waits for the test to open the gate, so whether
        # the study waited for it is a fact about WORK (the read still in flight), never about the wall clock
        self.sec_gate = None
        self.sec_started = threading.Event()
        self.sec_finished = threading.Event()


#: how long a gated read waits for its gate at most: an UNBOUNDED wait in the study then returns the finished read ("ok")
#: after this long, so the test still fails on that mutant instead of hanging
GATE_MAX_S = 5.0

ENVS = (gw.DATA_ENV, gw.KINDS_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, skinds.STUDY_ENV, skinds.STUDY_USERS_ENV,
        PR.PIT_ENABLED_ENV, catalog.DATASETS_ENV)


@pytest.fixture()
def world(monkeypatch):
    w = World()
    for name in ENVS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(catalog.DATASETS_ENV, f"{F.QUARTERLY},{F.ANNUAL}")     # the list fails closed (2026-12-01)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, f"fundamentals,{skinds.RUN_KIND}")      # the datasets inherit `fundamentals`
    monkeypatch.setenv(PR.PIT_ENABLED_ENV, "1")
    monkeypatch.setattr(T, "now_et", lambda: NOW)

    def held_sec(sym, series):
        w.sec_calls.append((sym, tuple(series)))
        if w.sec_gate is not None:
            w.sec_started.set()
            w.sec_gate.wait(GATE_MAX_S)
            w.sec_finished.set()
        if w.sec_delay:
            time.sleep(w.sec_delay)
        if w.sec_how != "held":
            return None, w.sec_how
        return ({**w.sec, "metrics": {k: v for k, v in w.sec["metrics"].items() if k in series},
                 "missing": [s for s in series if s not in w.sec["metrics"]]}, "held")
    monkeypatch.setattr(PR, "held_sec", held_sec)
    # the statements service must never build or refresh from here (a provider path)
    for name in ("get_statements", "_build_first", "_schedule_refresh", "_build"):
        monkeypatch.setattr(fs, name, _forbidden(name))
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()
    w.payload = build_statements(monkeypatch)
    cache.set(f"{fs._KIND}::{SYM}", w.payload, 600)
    yield w
    cache.delete_prefix(f"{fs._KIND}::{SYM}")
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()


def _forbidden(name):
    def f(*_a, **_k):
        raise AssertionError(f"financial_statements.{name} was called: the study read must be held-only")
    return f


def _run(plan, turn="t-f", user=7):
    norm, why = P.validate(plan)
    assert why is None, why
    return norm, X.run(norm, user_id=user, turn_id=turn)


SEC_FIELDS = ["sec.revenue_q", "sec.gross_margin_ttm", "sec.net_margin_ttm", "sec.eps_diluted_q"]
ST_FIELDS = ["revenue", "gross_margin", "operating_margin", "net_margin", "eps_diluted"]


def eight_quarters(fields, ds=F.QUARTERLY, symbols=(SYM,), summary="period_change.v1", basis="yoy", last=8):
    return {"v": 1, "nodes": [
        {"id": "n1", "op": "read_periods", "args": {"ds": ds, "symbols": list(symbols), "fields": fields, "last": last + 4}},
        {"id": "n2", "op": "period_change", "in": {"t": "$n1"}, "args": {"fields": fields, "basis": basis, "last": last}}],
        "show": {"tables": ["$n2"], "summary": summary}}


# ── fields are DERIVED from the stores' own schemas ──────────────────────────────────────────────────────────

def test_fields_are_derived_from_the_stores_own_schemas(monkeypatch):
    from api.services.fundamentals_pit import catalog as C
    q = [f.key for f in catalog.registry().get(F.QUARTERLY).fields()]
    a = [f.key for f in catalog.registry().get(F.ANNUAL).fields()]
    stmt = []
    for _s, attr in (("i", "_LICENSED_INCOME"), ("b", "_LICENSED_BALANCE"), ("c", "_LICENSED_CASHFLOW")):
        stmt += [k for k, _src in getattr(fs, attr) if k not in stmt]
    sec = [F.SEC_PREFIX + m.series for m in C.V1 if m.status == "READY" and m.source == "sec_xbrl"
           and m.cadence == "quarterly" and m.series]
    assert q == stmt + list(F.MARGINS) + sec
    assert a == stmt + list(F.MARGINS)
    # the margins are exactly the ones the statements payload says the client calculates (minus yoy / cagr,
    # which period_change computes generically), and each is built from payload keys
    payload = build_statements(monkeypatch)
    assert set(F.MARGINS) == set(payload["meta"]["calculated_in_client"]) - {"yoy", "cagr"}
    assert all(n in stmt and d in stmt for n, d in F.MARGINS.values())
    # SEC labels / units are the PIT catalogue's own
    by = {f.key: f for f in catalog.registry().get(F.QUARTERLY).fields()}
    for m in C.V1:
        k = F.SEC_PREFIX + (m.series or "")
        if k in by:
            assert (by[k].label, by[k].unit, by[k].group) == (m.name, m.unit, m.category)
    # the two sources never share a key (cash / equity exist in both)
    assert len(q) == len(set(q)) and {"cash", "sec.cash", "equity", "sec.equity"} <= set(q)


def test_the_dataset_records_period_type_depth_freshness_and_units():
    for ds, ptype in ((F.QUARTERLY, "quarterly"), (F.ANNUAL, "annual")):
        s = catalog.registry().get(ds)
        v = catalog.dataset_view(s)
        assert F.PERIOD_TYPE[ds] == ptype and ptype in s.cadence
        assert s.limits["max_last"] == F.MAX_LAST[ds] and "held" in s.cadence
        assert v["freshness"] == {"md1": "periodic", "basis": "final"} and v["alignment"] == "as_of"
        assert all(f.get("unit") for f in v["fields"])
        assert s.loader == "api.services.uct_agent.study.periods.load"
    sec = [f for f in catalog.dataset_view(catalog.registry().get(F.QUARTERLY))["fields"] if f["key"].startswith("sec.")]
    assert sec and all(f["since_year"] == 2009 for f in sec)


# ── licensing per source; ai_use none ────────────────────────────────────────────────────────────────────────

def test_licensing_class_per_source_and_ai_use_values():
    from api.services import provider_licensing_class as plc
    assert plc.licensing_class_for("fmp", "fundamentals") == "LA" and plc.entry_for("fmp", "fundamentals").register_row == "T-33"
    assert plc.licensing_class_for("sec_edgar", "fundamentals") == "A" and plc.entry_for("sec_edgar", "fundamentals").register_row == "T-83"
    assert plc.licensing_class_for("yahoo", "fundamentals") == "U"
    out = policy.project_for_model("catalog.describe", catalog.describe([F.QUARTERLY]))
    by_src = {}
    for f in catalog.dataset_view(catalog.registry().get(F.QUARTERLY))["fields"]:
        by_src.setdefault(tuple(f["_source"]), set()).add(catalog.licensing_class(f["_source"]))
    assert by_src == {F.STATEMENTS_SOURCE: {"LA"}, F.SEC_SOURCE: {"A"}}
    assert all(f["display"] is True for d in out["datasets"] for f in d["fields"])
    # the first per-source AI_USE PR (ADR-005 amendment 2026-11-29): both fundamentals sources are `values`
    assert all(f["model"] == "values" for d in out["datasets"] for f in d["fields"])
    assert policy.level_of(F.STATEMENTS_SOURCE) == policy.level_of(F.SEC_SOURCE) == "values"
    assert policy.level_of(("yahoo", "fundamentals")) == "none"            # default-deny: no entry


def test_a_yahoo_built_stored_copy_is_refused_never_shown(world, monkeypatch):
    yahoo = {**world.payload, "meta": {**world.payload["meta"], "source": fs.SOURCE_FALLBACK}}
    cache.set(f"{fs._KIND}::{SYM}", yahoo, 600)
    _n, res = _run(eight_quarters(ST_FIELDS), "t-yahoo")
    n1 = res["nodes"][0]
    assert (n1["status"], n1["code"]) == ("unavailable", "not_licensed") and "n1" not in res["tables"]
    assert res["nodes"][1]["code"] == "dependency"


_ABSENT = object()


def _with_source(payload, source):
    meta = {k: v for k, v in payload["meta"].items() if k != "source"}
    if source is not _ABSENT:
        meta["source"] = source
    return {**payload, "meta": meta}


@pytest.mark.parametrize("source", [_ABSENT, "", "Other Vendor"], ids=["absent", "empty", "other_vendor"])
def test_a_statements_copy_with_no_recognized_source_is_refused(world, source):
    """AUDIT 71aaec03ea: an unrecognized `meta.source` is never assumed to be the licensed vendor."""
    cache.set(f"{fs._KIND}::{SYM}", _with_source(world.payload, source), 600)
    _n, res = _run(eight_quarters(ST_FIELDS), f"t-src-{source if isinstance(source, str) else 'absent'}")
    n1 = res["nodes"][0]
    assert (n1["status"], n1["code"]) == ("unavailable", "not_licensed") and "n1" not in res["tables"]
    assert res["nodes"][1]["code"] == "dependency"
    rec, err = PR._read(F.QUARTERLY, SYM, ["revenue"], NOW)
    assert rec is None and err["code"] == "not_licensed"


@pytest.mark.parametrize("source", [_ABSENT, "", "Other Vendor"], ids=["absent", "empty", "other_vendor"])
def test_mutant_unknown_source_assumed_licensed_is_caught(world, source):
    ns = _mutant(PR, '("unknown", "fundamentals"))', "F.STATEMENTS_SOURCE)")
    cache.set(f"{fs._KIND}::{SYM}", _with_source(world.payload, source), 600)
    rec, err = ns["_read"](F.QUARTERLY, SYM, ["revenue"], NOW)
    assert err is None and rec["served"] == F.STATEMENTS_SOURCE        # the mutant would show it
    assert PR._read(F.QUARTERLY, SYM, ["revenue"], NOW)[1]["code"] == "not_licensed"


# ── the example family, end to end ───────────────────────────────────────────────────────────────────────────

def test_eight_quarters_from_sec_filings_end_to_end(world):
    norm, res = _run(eight_quarters(SEC_FIELDS))
    assert [(n["status"], n.get("code")) for n in res["nodes"]] == [("ok", None), ("ok", None)]
    t = res["tables"]["n2"]
    held = [e for e in SEC_ENDS if e != SEC_MISSING]
    assert [r["period_end"] for r in t.rows] == held[-8:]
    by = {r["period_end"]: r for r in t.rows}
    # revenue growth yoy, by period-end distance: 2026-11-01 vs 2025-10-26 (index 11 vs 7)
    assert by["2026-11-01"]["sec.revenue_q.yoy"] == pytest.approx((_rev(11) - _rev(7)) / _rev(7) * 100)
    # a 53-week year: 2026-02-01 vs 2025-01-26 is 371 days, still the same fiscal quarter
    assert by["2026-02-01"]["sec.revenue_q.yoy"] == pytest.approx((_rev(8) - _rev(4)) / _rev(4) * 100)
    # margins change in percentage points
    assert by["2026-11-01"]["sec.gross_margin_ttm.yoy"] == pytest.approx(4.0)
    assert t.column("sec.gross_margin_ttm.yoy")["unit"] == "percentage_points"
    assert t.column("sec.revenue_q.yoy")["unit"] == "percent"
    # the restated period: the latest filed figure, flagged, its later filing date
    assert by[RESTATED]["restated"] is True and by[RESTATED]["sec.revenue_q"] == _rev(SEC_ENDS.index(RESTATED)) + 7.0
    # the missing quarter's successor a year on has no comparable period: blank and counted
    assert by["2026-05-03"]["sec.revenue_q.yoy"] is None
    ans = present.for_member(res, norm, res["tables"])["answer"]
    text = "\n".join(ans["text"])
    assert f"AAA: 8 fiscal quarters, from the period ended {held[-8]} to the period ended 2026-11-01." in text
    assert "Source: UCT fundamentals from SEC filings." in text
    assert f"the newest figure here was filed on {_filed('2026-11-01')}" in text
    assert "restated by a later filing" in text and "no comparable earlier period" in text
    assert "Change year over year" in text and ans["text"][-1].endswith("Descriptive, not predictive.")
    assert not re.search(r"\{|\}", text)
    assert f"UCT fundamentals from SEC filings: latest quarter ended 2026-11-01, filed {_filed('2026-11-01')}." in ans["header"]


def test_eight_quarters_from_financial_statements_end_to_end(world):
    norm, res = _run(eight_quarters(ST_FIELDS))
    assert all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    t = res["tables"]["n2"]
    ends = [r["period_end"] for r in t.rows]
    assert ends == Q_ENDS[-8:]
    by = {r["period_end"]: r for r in t.rows}
    i = Q_ENDS.index("2026-10-31")
    assert by["2026-10-31"]["gross_margin"] == pytest.approx(50.0)
    assert by["2026-10-31"]["revenue.yoy"] == pytest.approx((_rev(i) - _rev(i - 4)) / _rev(i - 4) * 100)
    # fiscal labels from the company's own year end (January): October is Q3 of the year ending next January
    assert by["2026-10-31"]["fiscal_period"] == "FY2027 Q3" and by["2026-01-31"]["fiscal_period"] == "FY2026 Q4"
    # 2025-04-30 is missing: its successor's qoq has no prior (91 days back is absent), never the wrong quarter
    _n, res2 = _run(eight_quarters(["revenue"], basis="qoq"), "t-qoq")
    by2 = {r["period_end"]: r for r in res2["tables"]["n2"].rows}
    assert by2["2025-07-31"]["revenue.qoq"] is None
    assert by2["2025-10-31"]["revenue.qoq"] == pytest.approx((_rev(8) - _rev(7)) / _rev(7) * 100)
    ans = present.for_member(res, norm, res["tables"])["answer"]
    text = "\n".join(ans["text"])
    assert "Source: UCT financial statements." in text and "the source gives no filing dates" in text
    assert "UCT financial statements: latest quarter ended 2026-10-31." in ans["header"]
    assert any("no filing date" in x for x in ans["notes"])
    assert "FMP" not in text + ans["header"] + " ".join(ans["notes"])       # no vendor named (T-46)


def test_annual_periods_yoy_and_no_quarter_over_quarter(world):
    _n, res = _run(eight_quarters(["revenue", "net_margin"], ds=F.ANNUAL, last=3), "t-a")
    t = res["tables"]["n2"]
    assert [r["period_end"] for r in t.rows] == A_ENDS[-3:]
    assert {r["fiscal_period"] for r in t.rows} == {"FY2024", "FY2025", "FY2026"}
    assert t.rows[-1]["revenue.yoy"] == pytest.approx((_rev(5) - _rev(4)) / _rev(4) * 100)
    _n, res = _run(eight_quarters(["revenue"], ds=F.ANNUAL, basis="qoq", last=3), "t-a2")
    assert (res["nodes"][1]["status"], res["nodes"][1]["code"]) == ("refused", "qoq_annual")
    # SEC fields are quarterly only
    assert P.validate(eight_quarters(["sec.revenue_q"], ds=F.ANNUAL, last=3))[1]["code"] == "bad_args"


def test_two_companies_and_summary_stats_reuse_s3(world):
    world.sec = sec_answer()
    plan = eight_quarters(["sec.revenue_q"])
    plan["nodes"].append({"id": "n3", "op": "stats", "in": {"t": "$n2"}, "args": {"of": "sec.revenue_q.yoy"}})
    plan["show"] = {"tables": ["$n2", "$n3"], "summary": "stats.v1"}
    _n, res = _run(plan, "t-stats")
    st = res["tables"]["n3"]
    vals = [r["sec.revenue_q.yoy"] for r in res["tables"]["n2"].rows if r["sec.revenue_q.yoy"] is not None]
    assert st.rows[0]["n"] == len(vals) and st.rows[0]["unknown"] == 8 - len(vals)
    assert st.rows[0]["column"] == "sec.revenue_q.yoy"
    from api.services.uct_agent.study.ops import outcomes
    assert "summarize" in inspect.getsource(outcomes) and "def _stats" not in inspect.getsource(OP)


# ── restatements, missing quarters, fiscal offsets, negative bases (pure vectors) ────────────────────────────

def test_restatement_vectors():
    pts = {"revenue_q": [[_ts("2025-08-27"), 100.0, "2025-07-27", "direct"],
                         [_ts("2026-08-30"), 104.0, "2025-07-27", "direct"],
                         [_ts("2025-11-26"), 110.0, "2025-10-26", "direct"],
                         [_ts("2026-02-25"), 110.0, "2025-10-26", "direct"]]}     # refiled, unchanged
    rows = PR.sec_periods(pts, ["sec.revenue_q"])
    assert [(r["period_end"], r["values"]["sec.revenue_q"], r["restated"], r["filed"]) for r in rows] == [
        ("2025-07-27", 104.0, True, "2026-08-30"), ("2025-10-26", 110.0, False, "2026-02-25")]
    # a point with no effective time or no period end is never used
    assert PR.sec_periods({"revenue_q": [[0, 5.0, "2025-07-27"], [_ts("2025-08-27"), 5.0, None]]}, ["sec.revenue_q"]) == []


def test_fiscal_year_offset_vectors():
    assert OP.prior_index(["2024-10-27", "2025-10-26"], 1, (350, 380)) == 0      # 52 weeks
    assert OP.prior_index(["2025-01-26", "2026-02-01"], 1, (350, 380)) == 0      # 53 weeks
    assert OP.prior_index(["2024-04-28", "2025-10-26"], 1, (350, 380)) is None   # a year and a half: no prior
    # the closest to a year wins when two periods fit
    assert OP.prior_index(["2024-10-20", "2024-10-31", "2025-10-31"], 2, (350, 380)) == 1
    assert OP.prior_index(["2025-04-30", "2025-10-31"], 1, (75, 125)) is None    # a missing quarter between
    assert PR.fiscal_label("2025-10-31", "01-31", "quarterly") == "FY2026 Q3"
    assert PR.fiscal_label("2025-12-31", "09-30", "quarterly") == "FY2026 Q1"
    assert PR.fiscal_label("2025-09-30", "09-30", "quarterly") == "FY2025 Q4"
    assert PR.fiscal_label("2025-06-30", "12-31", "quarterly") == "FY2025 Q2"
    assert PR.fiscal_label("2025-09-30", "09-30", "annual") == "FY2025"
    assert PR.fiscal_label("2025-06-30", "09-30", "annual") is None
    assert PR.fiscal_label("2025-06-30", None, "quarterly") is None               # never guessed


@pytest.mark.parametrize("mode,now,prior,want", [
    ("growth", 120.0, 100.0, (20.0, None)), ("growth", 50.0, -100.0, (None, "negative_base")),
    ("growth", 50.0, 0.0, (None, "negative_base")), ("growth", None, 100.0, (None, "unknown")),
    ("growth", 50.0, float("nan"), (None, "unknown")),
    ("change", 50.0, -100.0, (150.0, None)), ("change", 12.5, 10.0, (2.5, None))])
def test_negative_and_zero_base_vectors(mode, now, prior, want):
    v, why = OP.measure(mode, now, prior)
    assert (v if v is None else pytest.approx(v), why) == (want[0] if want[0] is None else pytest.approx(want[0]), want[1])


def test_negative_bases_in_a_plan_are_blank_and_counted(world):
    plan = eight_quarters(["sec.eps_diluted_q"], last=10)
    _n, res = _run(plan, "t-neg")
    c = res["nodes"][1]["counts"]
    assert "negative_base_note" in c
    rows = res["tables"]["n2"].rows
    neg = [r for r in rows if r["sec.eps_diluted_q.yoy"] is None]
    assert neg
    # change mode states the difference even on a negative base
    plan["nodes"][1]["args"]["as"] = "change"
    _n, res = _run(plan, "t-neg2")
    assert all(r["sec.eps_diluted_q.yoy"] is not None for r in res["tables"]["n2"].rows
               if r["period_end"] not in ("2026-05-03",) and r["period_end"] >= "2025-01-26")


# ── honest refusals; validator ────────────────────────────────────────────────────────────────────────────────

def test_validator_bounds(world, monkeypatch):
    def why(**args):
        base = {"ds": F.QUARTERLY, "symbols": [SYM], "fields": ["revenue"], "last": 8}
        plan = {"v": 1, "nodes": [{"id": "n1", "op": "read_periods", "args": {**base, **args}}], "show": {"tables": ["$n1"]}}
        r = P.validate(plan)[1]
        return r and r["detail"]
    assert why() is None
    assert "separate steps" in why(fields=["revenue", "sec.revenue_q"])
    assert "no field" in why(fields=["revenu"])
    assert "one to 4" in why(symbols=["A", "B", "C", "D", "E"])
    assert "valid ticker" in why(symbols=["not a ticker!"])
    assert "1 to 24" in why(last=25) and "1 to 12" in why(ds=F.ANNUAL, last=13)
    # 2026-12-01 (AUDIT-1): an UNLISTED dataset is refused by the access check before its ops are looked at
    assert "isn't available for studies" in why(ds="price.daily")
    monkeypatch.setenv(catalog.DATASETS_ENV, f"{F.QUARTERLY},{F.ANNUAL},price.daily")
    assert "unknown period dataset" in why(ds="price.daily")
    plan = eight_quarters(["revenue"])
    plan["nodes"][1]["args"]["basis"] = "mom"
    assert P.validate(plan)[1]["code"] == "bad_args"


def test_unavailable_when_the_kind_is_off_and_sec_when_its_switch_is_off(world, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, skinds.RUN_KIND)
    gw._reset_for_test(None)
    assert "isn't available" in P.validate(eight_quarters(["revenue"]))[1]["detail"]
    monkeypatch.setenv(gw.KINDS_ENV, f"fundamentals,{skinds.RUN_KIND}")
    monkeypatch.setenv(PR.PIT_ENABLED_ENV, "0")
    gw._reset_for_test(None)
    _n, res = _run(eight_quarters(SEC_FIELDS), "t-off")
    assert res["nodes"][0]["code"] == "switched_off" and world.sec_calls == []


@pytest.mark.parametrize("how,code", [("not_held", "not_held"), ("no_data", "no_data")])
def test_not_held_is_said_never_fetched(world, how, code):
    world.sec_how = how
    _n, res = _run(eight_quarters(SEC_FIELDS), f"t-{how}")
    n1 = res["nodes"][0]
    assert (n1["status"], n1["code"], n1["outcome"]) == ("unavailable", code, "unsupported")
    cache.set(f"{fs._KIND}::{SYM}", None, 1)
    from api.services import fundamentals_snapshot_store as snap
    snap_get = snap.get
    try:
        snap.get = lambda kind, t, now=None: None
        _n, res = _run(eight_quarters(ST_FIELDS), f"t-st-{how}")
    finally:
        snap.get = snap_get
    assert res["nodes"][0]["code"] == "not_held" and "never fetches" in res["nodes"][0]["detail"]


def test_a_stored_copy_past_its_refresh_window_is_served_labelled_not_refreshed(world, monkeypatch):
    from api.services import fundamentals_snapshot_store as snap
    cache.set(f"{fs._KIND}::{SYM}", None, 1)
    monkeypatch.setattr(snap, "get", lambda kind, t, now=None: (world.payload, 9e6, 86400) if t == SYM else None)
    norm, res = _run(eight_quarters(["revenue"]), "t-disk")
    assert res["nodes"][0]["status"] == "ok"
    assert PR.NOTE_REFRESH_DUE in present.for_member(res, norm, res["tables"])["answer"]["notes"]


def test_one_company_missing_is_stated_the_other_is_answered(world, monkeypatch):
    orig = PR.held_statements
    monkeypatch.setattr(PR, "held_statements", lambda s: orig(s) if s == SYM else None)
    _n, res = _run(eight_quarters(["revenue"], symbols=(SYM, "BBB")), "t-two")
    assert res["nodes"][0]["status"] == "ok"
    assert {r["symbol"] for r in res["tables"]["n1"].rows} == {SYM}
    assert res["nodes"][0]["counts"]["missing_note"] == "not read: BBB (not_held)"


def test_the_read_is_bounded(world, monkeypatch):
    """The study waits for a company read at most LOAD_TIMEOUT_S (periods.load: `fut.result(timeout=…)`), then answers
    `warming`. Measured as WORK, not wall time (the old `elapsed < 0.4 s` flaked on loaded CI runners): the read is GATED
    shut, so a bounded study returns `warming` while that one read is still in flight; an unbounded wait would sit until
    the gate times out (GATE_MAX_S) and return the finished read instead."""
    from api.services.uct_agent.study import series as S
    from tests._study_fixtures import WaitSpyPool
    world.sec_gate = threading.Event()
    monkeypatch.setattr(S, "LOAD_TIMEOUT_S", 0.05)
    pool = WaitSpyPool(S._pool)
    monkeypatch.setattr(S, "_pool", pool)
    try:
        _n, res = _run(eight_quarters(SEC_FIELDS), "t-slow")
        assert res["nodes"][0]["code"] == "warming", res["nodes"][0]
        # the wait HONOURS LOAD_TIMEOUT_S (read at call time): never no bound, never a fixed bound of its own (AUDIT-2 F3p)
        assert pool.waits == [S.LOAD_TIMEOUT_S], pool.waits
        # the read WAS dispatched (however slowly the pool picked it up) and had NOT finished when the study answered
        assert world.sec_started.wait(GATE_MAX_S)
        assert not world.sec_finished.is_set()
        assert len(world.sec_calls) == 1
    finally:
        world.sec_gate.set()                                 # let the pooled read finish (no thread left waiting)
        world.sec_finished.wait(GATE_MAX_S)


# ── AUDIT D1 / D2 / D3, 0 vendor calls, value-free logs ───────────────────────────────────────────────────────

def test_d1_the_door_census_covers_the_new_modules():
    from tests import test_uct_agent_study_catalog as cat
    files = {p.name for p in cat._study_files()}
    assert {"periods.py", "fundamentals.py"} <= files
    for p in cat._study_files():
        if p.name in ("periods.py", "fundamentals.py"):
            assert cat._census(p, p.read_text(encoding="utf-8")) == [], p
    # a mutant that builds model-facing text in the new op module fails the census
    src = (cat.STUDY_DIR / "ops" / "periods.py").read_text(encoding="utf-8")
    mutant = src + "\nfrom api.services.uct_agent.turn_v2 import ISOLATED_NOTE\n"
    assert cat._census(cat.STUDY_DIR / "ops" / "periods.py", mutant)


def test_d2_user_b_cannot_read_user_a_handle(world):
    _n, res = _run(eight_quarters(SEC_FIELDS), "t-shared", user=7)
    ref = res["nodes"][1]["handle"]["ref"]
    assert STORE.get(7, ref) is not None
    assert STORE.get(8, ref) is None and STORE.describe(8, ref) is None


def test_d3_lineage_every_handle_follows_the_sources_that_shaped_it_and_a_ranking_taints(world, monkeypatch):
    plan = eight_quarters(["revenue"], symbols=(SYM,), last=4, basis="qoq")
    plan["nodes"] += [{"id": "n3", "op": "rank", "in": {"t": "$n2"}, "args": {"by": "revenue.qoq", "dir": "desc"}},
                      {"id": "n4", "op": "top", "in": {"t": "$n3"}, "args": {"n": 2}}]
    _n, res = _run(plan, "t-taint")
    assert [n["status"] for n in res["nodes"]] == ["ok"] * 4, res["nodes"]
    # the fundamentals source is cleared for the model (values), but the period columns and the rank (unsourced) keep
    # every table that HOLDS them at none: default-deny over every column it carries
    assert policy.level_of(F.STATEMENTS_SOURCE) == "values"
    # LINEAGE (AUDIT-1 ruling 2026-11-29): the period columns carry the served records' source, the rank column carries
    # its key's (revenue.qoq: the fundamentals source's own), and a first-N adds the source of the order it READ. Every
    # table here is shaped by the authorized fundamentals source alone, so every handle is `values`.
    from api.services.uct_agent.study.ops import IDENTITY_KEYS, UNKNOWN_LINEAGE
    assert [n["handle"]["level"] for n in res["nodes"]] == ["values"] * 4
    for nid in ("n1", "n2", "n3", "n4"):                                    # no column of unknown lineage anywhere
        t = res["tables"][nid]
        assert all(c.get("source") for c in t.columns if c["key"] not in IDENTITY_KEYS), (nid, t.columns)
        assert UNKNOWN_LINEAGE not in t.sources and t.sources == {F.STATEMENTS_SOURCE}, (nid, t.sources)
    # ⚠ the original finding: n4 (top 2 by revenue growth) holds only `symbol`. It stays `values` ONLY because its rank
    # input, revenue.qoq, is authorized: the rank column and the order a first-N takes bring their inputs' sources, so
    # switching that source off makes n4 `none` though n4 holds no fundamentals column at all
    assert res["tables"]["n4"].keys() == ["symbol"]
    assert res["tables"]["n3"].column("rank")["source"] == F.STATEMENTS_SOURCE
    monkeypatch.setitem(policy.AI_USE, F.STATEMENTS_SOURCE, "none")
    assert X.model_level(res["tables"]["n4"]) == "none"
    assert [X.model_level(res["tables"][nid]) for nid in ("n1", "n2", "n3")] == ["none"] * 3
    # the SEC source is authorized too (public domain): its study is `values`, still with no row value in a handle
    _n, res = _run(eight_quarters(["sec.revenue_q"]), "t-taint2")
    assert X.model_level(res["tables"]["n2"]) == "values"
    for n in res["nodes"]:
        d = STORE.describe(7, n["handle"]["ref"], for_model=True)
        assert set(d) == {"type", "columns", "rowCount"} and d["type"] == "table"
    monkeypatch.setitem(policy.AI_USE, F.SEC_SOURCE, "none")
    assert X.model_level(res["tables"]["n2"]) == "none"
    for n in res["nodes"]:
        assert STORE.describe(7, n["handle"]["ref"], for_model=True) == {"type": "table"}


def test_the_model_sees_only_handles_through_the_isolated_kind(world, monkeypatch):
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, "7")
    gw._reset_for_test(None)
    role = {"role": "admin"} if "role" in inspect.signature(gw.read).parameters else {}
    out = gw.read(skinds.RUN_KIND, eight_quarters(SEC_FIELDS), user_id=7, turn_id="t-model", purpose="answer", **role)
    assert out["status"] == "ok" and out["isolated"] is True
    note = P.request_note(P.validate(eight_quarters(SEC_FIELDS))[0])
    assert not re.search(r"\d", note) and SYM not in note


def test_zero_vendor_calls(world, monkeypatch):
    attempts = []
    monkeypatch.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
    monkeypatch.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
    from api.services.research import financial_history
    monkeypatch.setattr(financial_history, "get_history", _forbidden("get_history"))
    for plan in (eight_quarters(SEC_FIELDS), eight_quarters(ST_FIELDS), eight_quarters(["revenue"], ds=F.ANNUAL, last=3)):
        _n, res = _run(plan, f"t-net-{len(attempts)}-{plan['nodes'][0]['args']['ds']}-{plan['nodes'][0]['args']['fields'][0]}")
        assert res["provider_calls"] == 0 and all(n["status"] == "ok" for n in res["nodes"]), res["nodes"]
    assert attempts == []


def test_logs_are_value_free(world, caplog):
    caplog.set_level("DEBUG")
    _run(eight_quarters(SEC_FIELDS), "t-log")
    _run(eight_quarters(ST_FIELDS), "t-log2")
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert SYM not in text
    for v in ("1100", "1000.0", "40.0", "-0.5", "104"):
        assert v not in text
    assert all(re.fullmatch(r"uct_agent\.study op=\S+ status=\S+ ms=\d+", r.getMessage())
               for r in caplog.records if r.name == "uct_agent.study")


# ── mutants of the pure functions: each must fail a vector above ──────────────────────────────────────────────

def _mutant(module, old, new) -> dict:
    src = inspect.getsource(module).replace("register_op(OpSpec(", "(lambda *a, **k: None)(OpSpec(")
    assert src.count(old) == 1, old
    ns: dict = {"__name__": module.__name__ + "_mutant"}
    exec(compile(src.replace(old, new), module.__name__ + "_mutant.py", "exec"), ns)  # noqa: S102 — our own module
    return ns


def test_mutant_growth_on_a_negative_base_is_caught():
    ns = _mutant(OP, "    if prior <= 0:\n        return None, \"negative_base\"\n", "")
    assert ns["measure"]("growth", 50.0, -100.0) != (None, "negative_base")
    assert OP.measure("growth", 50.0, -100.0) == (None, "negative_base")


def test_mutant_prior_by_row_position_is_caught():
    ns = _mutant(OP, "    return best[0] if best else None\n", "    return i - 1 if i else None\n")
    assert ns["prior_index"](["2025-04-30", "2025-10-31"], 1, (75, 125)) is not None     # wrong comparison
    assert OP.prior_index(["2025-04-30", "2025-10-31"], 1, (75, 125)) is None


def test_mutant_first_filed_wins_is_caught():
    ns = _mutant(PR, "            last = vs[-1]\n", "            last = vs[0]\n")
    pts = {"revenue_q": [[_ts("2025-08-27"), 100.0, "2025-07-27"], [_ts("2026-08-30"), 104.0, "2025-07-27"]]}
    assert ns["sec_periods"](pts, ["sec.revenue_q"])[0]["values"]["sec.revenue_q"] == 100.0
    assert PR.sec_periods(pts, ["sec.revenue_q"])[0]["values"]["sec.revenue_q"] == 104.0


def test_mutant_margin_on_zero_revenue_is_caught(world):
    ns = _mutant(PR, "den is None or den == 0", "den is None")
    payload = {"income": {"quarterly": [{"period": "2026-10-31", "reported_period": "2026-10-31",
                                         "values": {"gross_profit": 5.0, "revenue": 0.0}}]}, "meta": {}}
    with pytest.raises(ZeroDivisionError):
        ns["_statement_periods"](payload, ["gross_margin"], "quarterly")
    assert PR._statement_periods(payload, ["gross_margin"], "quarterly")[0][0]["values"]["gross_margin"] is None


def test_held_sec_without_the_wave_sixteen_reader_is_not_held(monkeypatch):
    import builtins
    real = builtins.__import__

    def imp(name, *a, **k):
        if name.endswith("fundamentals_pit") and a and a[2] and "serving_held" in a[2]:
            raise ModuleNotFoundError(name="api.services.fundamentals_pit.serving_held")
        return real(name, *a, **k)
    monkeypatch.setattr(builtins, "__import__", imp)
    assert PR.held_sec(SYM, ["revenue_q"]) == (None, "not_held")
