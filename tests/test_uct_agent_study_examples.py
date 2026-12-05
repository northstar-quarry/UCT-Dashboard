"""The owner's example questions as deterministic study plans, end to end, on INVENTED fixtures.

These are ILLUSTRATIVE CAPABILITY CHECKS, not hardcoded answers. Each example is written the way a model would write
it (a plan dict of steps), sent through the gateway's own entry (`gateway.read("study.run", plan, purpose="answer")`,
which validates, runs `study.exec` and builds the member answer), over the synthetic stores of the existing suites, and
its rows are checked against an INDEPENDENT computation written out in this file (never the operator's own helpers):

  E1  "SPY's -5% days, with breadth on those days and SPY's 30-day forward returns."
      find -> values_at -> forward (30 sessions) -> stats
  E2  "A company's revenue, margins and EPS over the last 8 quarters, with YoY growth."  (the invented ticker AAA
      stands in for the named company: the fundamentals fixture is keyed to it, and no real figure is used)
      read_periods -> period_change (yoy)
  E3  "The market environments most similar to today, and what happened next."
      similar (breadth.daily features, top 5, min_gap, weights) with forward horizons
  E4  "Run a scan from criteria, add a ratio of two fields, rank by it, top 10."
      scan.run (spec) -> metric -> rank -> top

For every example: the member text comes from a template (its id recorded, every line an instance of a template
line); the model-facing projection is `{type}` only per handle, plus the isolated note; the plan's request note
carries no value, ticker or date; 0 provider calls and 0 socket attempts; the handles' digests are identical across
two runs. No real market value appears here.
"""
from __future__ import annotations

import inspect
import math
import re
import socket
import statistics
from datetime import date

import pytest

from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import plan as P
from api.services.uct_agent.study import policy, present
from api.services.uct_agent.study import today as T
from api.services.uct_agent.study.store import STORE

from tests.test_uct_agent_study_series import (BREADTH, DROPS, SPY_CLOSE, SPY_DAY, _breadth_rows, _cal,  # noqa: F401
                                               _spy_bars, world)

#: UCT_AGENT_STUDY_DATASETS fails closed; this module studies other things, so every dataset is listed by name
from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

ME = 7
ROLE = {"role": "admin"} if "role" in inspect.signature(gw.read).parameters else {}
US_BREADTH = {"ds": "breadth.daily", "key": {"universe": "us"}, "field": BREADTH}


# ── the shared harness: the gateway entry, the model's view, the template check, sockets, digests ──────────────

def _arm(monkeypatch):
    import os
    kinds = [k for k in os.environ.get(gw.KINDS_ENV, "").split(",") if k]
    if skinds.RUN_KIND not in kinds:
        kinds.append(skinds.RUN_KIND)
    monkeypatch.setenv(gw.KINDS_ENV, ",".join(kinds))
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, str(ME))
    monkeypatch.setenv(gw.ISOLATED_ENV, "1")
    monkeypatch.setenv(gw.ISOLATED_KINDS_ENV, skinds.RUN_KIND)


def _ask(monkeypatch, plan: dict, turn: str) -> tuple:
    """(envelope, {node id: full Table}, socket attempts): one study through the gateway's own entry."""
    _arm(monkeypatch)
    attempts: list = []
    with monkeypatch.context() as m:
        m.setattr(socket.socket, "connect", lambda *a, **k: attempts.append(1))
        m.setattr(socket, "create_connection", lambda *a, **k: attempts.append(1))
        out = gw.read(skinds.RUN_KIND, plan, user_id=ME, turn_id=turn, purpose="answer", **ROLE)
    assert out["status"] in ("ok", "partial"), out
    tables = {n["id"]: STORE.get(ME, n["handle"]["ref"]) for n in out["data"]["nodes"] if n["status"] == "ok"}
    return out, tables, attempts


def _node(out: dict, nid: str) -> dict:
    return next(n for n in out["data"]["nodes"] if n["id"] == nid)


def _template_line_re(line: str) -> re.Pattern:
    parts = re.split(r"\{[a-z_]+(?:\.[1-9])?\.[a-z_]+\}", line)
    return re.compile("^" + "(.+?)".join(re.escape(p) for p in parts) + "$", re.S)


def _common(out: dict, plan: dict, attempts: list, template: str) -> list:
    """The checks every example makes; returns the member text lines."""
    # 0 provider calls, 0 sockets, every step answered
    assert out["provider_calls"] == 0 and attempts == []
    assert all(n["status"] == "ok" for n in out["data"]["nodes"]), [
        (n["id"], n["status"], n.get("code"), n.get("detail")) for n in out["data"]["nodes"] if n["status"] != "ok"]
    # the member answer is built from a template, and the template id is recorded
    ans = out["data"]["answer"]
    assert ans["template"] == template == P.validate(plan)[0]["show"]["summary"]
    lines = present.templates()[template]["lines"]
    assert ans["text"], "the template rendered no line"
    for x in ans["text"]:
        assert not re.search(r"[{}]", x), x
        assert any(_template_line_re(t).match(x) for t in lines), f"not an instance of a {template} line: {x!r}"
    # the model sees only {type} per handle, and the isolated note; the request note is value-free
    assert out["isolated"] is True and out["data"].get("isolated", True) is True
    for n in out["data"]["nodes"]:
        h = n["handle"]
        # LINEAGE (AUDIT-1, 2026-11-29): a handle is `values` only when EVERY source that shaped it is authorized (the
        # fundamentals pair today); anything else is `none`. Either way the handle carries no row value, and the
        # envelope itself stays model-isolated (above).
        assert h["level"] in ("none", "values")
        cols = [c["key"] for c in h["columns"]]
        want = {"type": h["type"]} if h["level"] == "none" else {"type": h["type"], "columns": cols, "rowCount": h["rowCount"]}
        assert STORE.describe(ME, h["ref"], for_model=True) == want
        assert policy.project_for_model("handle", {"type": h["type"], "rowCount": h["rowCount"], "columns": cols},
                                        level=h["level"]) == want
        if h["level"] == "values":
            from api.services.uct_agent.study import catalog
            t = STORE.get(ME, h["ref"])
            assert t.sources and all(catalog.ai_authority(src) for src in t.sources), t.sources
    note = P.request_note(P.validate(plan)[0])
    assert not re.search(r"\d", note), note
    assert not re.search(r"\b[A-Z]{2,5}\b", note.replace("UCT", "")), note
    assert policy.note_for_model("v2").startswith("[UCT showed the member")
    return ans["text"]


def _digests(out: dict) -> dict:
    return {n["id"]: n["handle"]["digest"] for n in out["data"]["nodes"]}


def _twice(monkeypatch, plan: dict, turn: str) -> tuple:
    a, ta, sa = _ask(monkeypatch, plan, f"{turn}-a")
    b, _tb, _sb = _ask(monkeypatch, plan, f"{turn}-b")
    assert _digests(a) == _digests(b)
    # an isolated study is refused for any purpose but answer: nothing is ever produced for the model to read
    assert gw.read(skinds.RUN_KIND, plan, user_id=ME, turn_id=f"{turn}-r", purpose="research", **ROLE)["status"] == "refused"
    return a, ta, sa


# ── independent helpers (plain arithmetic over the fixtures' own generators) ──────────────────────────────────

def _closes() -> tuple:
    bars = _spy_bars()
    return [b["t"] for b in bars], {b["t"]: b["c"] for b in bars}


def _breadth(field: str) -> dict:
    return dict(_breadth_rows(field))


def _add_months(d: str, n: int) -> str:
    x = date.fromisoformat(d)
    y, m = divmod(x.month - 1 + n, 12)
    y, m = x.year + y, m + 1
    last = [31, 29 if (y % 4 == 0 and (y % 100 or y % 400 == 0)) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
    return date(y, m, min(x.day, last)).isoformat()


def _ret(cal: list, close: dict, entry: str, *, sessions=None, months=None):
    """exit / entry - 1 in percent; None when the exit is past the last stored close (too recent)."""
    if sessions is not None:
        j = cal.index(entry) + sessions
        ex = cal[j] if j < len(cal) else None
    else:
        target = _add_months(entry, months)
        ex = next((d for d in cal if d >= target), None)
    if ex is None:
        return None
    return (close[ex] / close[entry] - 1.0) * 100.0


# ── E1: SPY's -5% days, breadth on those days, SPY 30 sessions later, stats ────────────────────────────────────

E1 = {"v": 1, "nodes": [
    {"id": "n1", "op": "find", "in": {"x": SPY_DAY}, "args": {"cond": {"s": "x", "op": "lte", "v": -5}, "episodes": "all"}},
    {"id": "n2", "op": "values_at", "in": {"s": US_BREADTH, "at": "$n1"}, "args": {}},
    {"id": "n3", "op": "forward", "in": {"s": SPY_CLOSE, "at": "$n1"},
     "args": {"horizons": [{"sessions": 30}], "kind": "return", "entry": "event_close"}},
    {"id": "n4", "op": "stats", "in": {"t": "$n3"}, "args": {"of": "close.30s"}}],
    "show": {"tables": ["$n2", "$n3", "$n4"], "summary": "stats.v1"}}


def test_e1_spy_drop_days_with_breadth_and_forward_returns(world, monkeypatch):
    out, t, socks = _twice(monkeypatch, E1, "t-e1")
    text = _common(out, E1, socks, "stats.v1")
    cal, close = _closes()
    # independent: every session whose close-to-close change is -5% or worse
    want_dates = [d for i, d in enumerate(cal) if i and (close[d] / close[cal[i - 1]] - 1) * 100 <= -5 + 1e-9]
    assert want_dates == DROPS                                   # the fixture plants exactly these
    assert [r["date"] for r in t["n1"].rows] == want_dates
    # breadth AS PUBLISHED BY each drop day's close (KNOWABILITY K1 / K3, 2026-12-05): UCT breadth comes out after the
    # close, so the value read at a price event is the session before's (every planted day's previous session is stored)
    by = {f: _breadth(f) for f in BREADTH}
    nyse = list(T.calendar_through(cal[-1]))
    for r in t["n2"].rows:
        prev = nyse[nyse.index(r["date"]) - 1]
        for f in BREADTH:
            assert r[f] == pytest.approx(by[f][prev], abs=1e-12) and r[f"{f}.date"] == prev
    assert _node(out, "n2")["counts"]["read_before_close"] == ["UCT breadth"]
    # forward 30 sessions: the last drop is too recent (its exit is after the newest stored close), counted
    fwd = {d: _ret(cal, close, d, sessions=30) for d in want_dates}
    recent = [d for d, v in fwd.items() if v is None]
    assert recent == ["2026-10-21"]
    for r in t["n3"].rows:
        if fwd[r["date"]] is None:
            assert r["close.30s"] is None
        else:
            assert r["close.30s"] == pytest.approx(fwd[r["date"]], abs=1e-9)
    c3 = _node(out, "n3")["counts"]
    assert c3["n"] == len(want_dates) - 1 and c3["incomplete_note"] == "1 too recent to measure"
    # stats over the measured returns
    vals = [v for v in fwd.values() if v is not None]
    s = t["n4"].rows[0]
    assert s["n"] == len(vals) and s["unknown"] == 1
    assert s["mean"] == pytest.approx(statistics.fmean(vals), abs=1e-9)
    assert s["median"] == pytest.approx(statistics.median(vals), abs=1e-9)
    assert (s["min"], s["max"]) == (pytest.approx(min(vals)), pytest.approx(max(vals)))
    assert s["hit"] == sum(1 for v in vals if v > 0)
    assert text[0].startswith(f"Close: return over the next 30 sessions: {len(vals)} values, median ")
    assert text[-1] == "Descriptive, not predictive."


# ── E2: eight quarters of revenue, margins and EPS, with YoY change ────────────────────────────────────────────

from tests import test_uct_agent_study_fundamentals as FX  # noqa: E402

E2_FIELDS = ["revenue", "gross_margin", "operating_margin", "net_margin", "eps_diluted"]
E2 = {"v": 1, "nodes": [
    {"id": "n1", "op": "read_periods",
     "args": {"ds": "fundamentals.quarterly", "symbols": [FX.SYM], "fields": E2_FIELDS, "last": 12}},
    {"id": "n2", "op": "period_change", "in": {"t": "$n1"}, "args": {"fields": E2_FIELDS, "basis": "yoy", "last": 8}}],
    "show": {"tables": ["$n2"], "summary": "period_change.v1"}}


@pytest.fixture()
def fund_world(monkeypatch):
    """The fundamentals suite's invented statements (ticker AAA, fiscal year ending in January, 2025-04-30 absent),
    built by the REAL licensed builder over a patched reader; the service is held-only (no build path)."""
    from api.services import financial_statements as fs
    from api.services.cache import cache
    from api.services.uct_agent.study import catalog, periods as PR
    for name in FX.ENVS:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(catalog.DATASETS_ENV, "fundamentals.quarterly,fundamentals.annual")   # the list fails closed (2026-12-01)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, f"fundamentals,{skinds.RUN_KIND}")
    monkeypatch.setenv(PR.PIT_ENABLED_ENV, "1")
    monkeypatch.setattr(T, "now_et", lambda: FX.NOW)
    sec = FX.sec_answer()
    monkeypatch.setattr(PR, "held_sec", lambda sym, series: (
        {**sec, "metrics": {k: v for k, v in sec["metrics"].items() if k in series},
         "missing": [s for s in series if s not in sec["metrics"]]}, "held"))
    for name in ("get_statements", "_build_first", "_schedule_refresh", "_build"):
        monkeypatch.setattr(fs, name, FX._forbidden(name))
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()
    payload = FX.build_statements(monkeypatch)
    cache.set(f"{fs._KIND}::{FX.SYM}", payload, 600)
    yield
    cache.delete_prefix(f"{fs._KIND}::{FX.SYM}")
    gw._reset_for_test(None)
    catalog._reset_for_test(None)
    STORE.clear()


def _e2_expected():
    """Independent: the invented quarter figures, the prior quarter found by period-END DISTANCE (350-380 days),
    growth in percent for amounts (blank on a zero or negative base), change in percentage points for margins."""
    ends = FX.Q_ENDS
    fig = {}
    for i, e in enumerate(ends):
        rev, ni = FX._rev(i), FX._ni(i)
        fig[e] = {"revenue": rev, "gross_margin": 50.0, "operating_margin": 20.0, "net_margin": ni / rev * 100.0,
                  "eps_diluted": ni / 100.0}
    held = ends[-12:]
    shown = held[-8:]
    out, no_prior, neg = {}, 0, 0
    for e in shown:
        d = date.fromisoformat(e)
        prior = [p for p in held if 350 <= (d - date.fromisoformat(p)).days <= 380]
        row = {}
        for f in E2_FIELDS:
            if not prior:
                row[f] = None
                no_prior += 1
                continue
            now, base = fig[e][f], fig[prior[0]][f]
            if f.endswith("_margin"):
                row[f] = now - base
            elif base <= 0:
                row[f] = None
                neg += 1
            else:
                row[f] = (now - base) / base * 100.0
        out[e] = row
    return shown, fig, out, no_prior, neg


def test_e2_eight_quarters_with_yoy_growth(fund_world, monkeypatch):
    out, t, socks = _twice(monkeypatch, E2, "t-e2")
    text = _common(out, E2, socks, "period_change.v1")
    shown, fig, want, no_prior, neg = _e2_expected()
    rows = t["n2"].rows
    assert [r["period_end"] for r in rows] == shown and len(rows) == 8
    assert "2025-04-30" not in shown                              # the missing quarter is not invented
    for r in rows:
        for f in E2_FIELDS:
            assert r[f] == pytest.approx(fig[r["period_end"]][f], abs=1e-9), (r["period_end"], f)
            w = want[r["period_end"]][f]
            assert (r[f"{f}.yoy"] is None) if w is None else r[f"{f}.yoy"] == pytest.approx(w, abs=1e-9), (r["period_end"], f)
    # the year after the missing quarter has no comparable period: blank, never the wrong quarter, and counted
    assert all(rows[shown.index("2026-04-30")][f"{f}.yoy"] is None for f in E2_FIELDS)
    assert no_prior == len(E2_FIELDS)
    c = _node(out, "n2")["counts"]
    assert c["no_prior_note"].startswith(f"{no_prior} change(s) have no comparable earlier period")
    assert (c.get("negative_base_note") or "").startswith(f"{neg} growth") if neg else "negative_base_note" not in c
    # margins change in percentage points; amounts as growth in percent
    for f in ("gross_margin", "operating_margin", "net_margin"):
        assert t["n2"].column(f"{f}.yoy")["unit"] == "percentage_points"
    for f in ("revenue", "eps_diluted"):
        assert t["n2"].column(f"{f}.yoy")["unit"] == "percent"
    joined = "\n".join(text)
    assert f"{FX.SYM}: 8 fiscal quarters, from the period ended {shown[0]} to the period ended {shown[-1]}." in joined
    assert "Margins and rates change in percentage points" in joined and "no comparable earlier period" in joined


# ── E3: the sessions most like today, and what followed ────────────────────────────────────────────────────────

E3_WEIGHTS = {"pct_above_50sma": 2.0, "net_new_high_low": 0.5}
E3 = {"v": 1, "nodes": [
    {"id": "n1", "op": "similar", "in": {"a": US_BREADTH, "fwd": SPY_CLOSE},
     "args": {"ref": "today", "top_n": 5, "min_gap": "10S", "lookback": 750, "weights": E3_WEIGHTS,
              "horizons": [{"sessions": 20}, {"months": 1}]}}],
    "show": {"tables": ["$n1"], "summary": "similar.v1"}}


def _e3_expected():
    """Independent: the z-scored weighted Euclidean distance written out (population mean and deviation per
    measure over the window, deviation floored at 0.01), candidates at least min_gap before the reference, ranked by
    distance (ties: the earlier), picked greedily at least min_gap apart."""
    win = _cal("2008-01-02", "2026-11-24")[-750:]
    vals = {f: _breadth(f) for f in BREADTH}
    w = [E3_WEIGHTS.get(f, 1.0) for f in BREADTH]
    stats = []
    for f in BREADTH:
        xs = [vals[f][d] for d in win]
        m = sum(xs) / len(xs)
        stats.append((m, max(math.sqrt(max(sum(x * x for x in xs) / len(xs) - m * m, 0.0)), 0.01)))
    ref = len(win) - 1

    def dist(a, b):
        num = sum(wj * ((vals[f][win[a]] - vals[f][win[b]]) / stats[j][1]) ** 2 for j, (f, wj) in enumerate(zip(BREADTH, w)))
        return math.sqrt(num / sum(w))
    cands = sorted(((dist(ref, i), i) for i in range(0, ref - 10 + 1)))
    picked = []
    for d, i in cands:
        if len(picked) == 5:
            break
        if all(abs(i - j) >= 10 for j, _d in picked):
            picked.append((i, d))
    return [(win[i], d) for i, d in picked]


def test_e3_most_similar_sessions_and_what_followed(world, monkeypatch):
    out, t, socks = _twice(monkeypatch, E3, "t-e3")
    text = _common(out, E3, socks, "similar.v1")
    want = _e3_expected()
    rows = t["n1"].rows
    assert [r["date"] for r in rows] == [d for d, _x in want]
    for r, (_d, dist) in zip(rows, want):
        assert r["distance"] == pytest.approx(dist, abs=6e-4)          # the table rounds to 3 places
    assert _node(out, "n1")["counts"]["ref"] == "2026-11-24"           # breadth's own today (one session behind)
    # the forward columns: SPY 20 sessions and one month after each analog; past the last close = too recent.
    # KNOWABILITY (2026-12-05): the analogs come from breadth (published after the close), so SPY's windows start at
    # the NEXT session's close
    cal, close = _closes()
    assert t["n1"].keys() == ["date", "distance", *BREADTH, "entry", "close.20s", "close.1m"]   # profile: the default
    for r in rows:
        entry = cal[cal.index(r["date"]) + 1]
        assert r["entry"] == entry
        for key, h in (("close.20s", {"sessions": 20}), ("close.1m", {"months": 1})):
            v = _ret(cal, close, entry, **h)
            assert (r[key] is None) if v is None else r[key] == pytest.approx(v, abs=1e-9), (r["date"], key)
    assert text[0] == f"The 5 sessions most like 2026-11-24, over 4 measures: {', '.join(d for d, _x in want)}."
    assert text[-1] == "A record of what followed similar sessions, not a forecast."


# ── E4: a scan from criteria -> a ratio metric -> rank -> top 10 ───────────────────────────────────────────────

N_SCAN = 40


def _scan_rows() -> list:
    base = {"company": "Co", "sector": "Technology", "chg_pct_1d": 1.0, "vol_ratio": 1.0, "rsi14": 50,
            "bars_asof": 20261124, "snapshot_date": "2026-11-25", "security_type": "Common Stock",
            "avg_dollar_vol_30d": 5e7}
    rows = []
    for i in range(N_SCAN):
        price = 10.0 + (i * 37) % 90 + i / 100.0              # distinct; about a third below 20
        cap = None if i in (11, 29) else 1e9 + ((i * 53) % 70) * 1e8 + i * 1e5
        rows.append(dict(base, ticker=f"S{i:02d}", price=price, market_cap=cap))
    return rows


@pytest.fixture()
def scan_world(tmp_path, monkeypatch):
    from api.services import auth_db
    from api.services.screener import saved_screens, snapshot_db
    for name in (gw.DATA_ENV, gw.SCAN_ENV, gw.ISOLATED_ENV, gw.ISOLATED_KINDS_ENV, gw.KINDS_ENV, skinds.STUDY_ENV,
                 skinds.STUDY_USERS_ENV, "UCT_AGENT_MEMBERS_ENABLED"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "screener.db"))
    snapshot_db.init_db()
    snapshot_db.upsert_rows(_scan_rows())
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    saved_screens.init()
    monkeypatch.setattr(saved_screens, "starters", lambda user=None: [])
    monkeypatch.setattr(T, "now_et", lambda: FX.NOW)
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.SCAN_ENV, "1")
    gw._reset_for_test(None)
    STORE.clear()
    yield
    gw._reset_for_test(None)
    STORE.clear()


E4_SPEC = {"filters": [{"key": "price", "op": "gte", "min": 20}]}


def _e4(expr="market_cap / price", columns=("market_cap", "price")):
    return {"v": 1, "nodes": [
        {"id": "n1", "op": "scan.run", "args": {"spec": E4_SPEC, "columns": list(columns)}},
        {"id": "n2", "op": "metric", "in": {"t": "$n1"}, "args": {"expr": expr, "name": "cap_per_price"}},
        {"id": "n3", "op": "rank", "in": {"t": "$n2"}, "args": {"by": "cap_per_price", "dir": "desc", "nulls": "last"}},
        {"id": "n4", "op": "top", "in": {"t": "$n3"}, "args": {"n": 10}}],
        "show": {"tables": ["$n3", "$n4"], "summary": "metric.v1"}}


def test_e4_scan_metric_rank_top(scan_world, monkeypatch):
    plan = _e4()
    out, t, socks = _twice(monkeypatch, plan, "t-e4")
    text = _common(out, plan, socks, "metric.v1")
    # independent: the criteria, the ratio of two same-unit columns, nulls last, the first ten
    rows = [r for r in _scan_rows() if r["price"] >= 20]
    assert sorted(r["symbol"] for r in t["n1"].rows) == sorted(r["ticker"] for r in rows)
    ratio = {r["ticker"]: (r["market_cap"] / r["price"] if r["market_cap"] is not None else None) for r in rows}
    known = sorted((v, k) for k, v in ratio.items() if v is not None)
    assert len({v for v, _k in known}) == len(known)                 # no ties: the order is the metric's alone
    want_order = [k for _v, k in reversed(known)]
    got = t["n3"].rows
    assert [r["symbol"] for r in got[:len(known)]] == want_order
    assert all(r["cap_per_price"] is None and r["rank"] is None for r in got[len(known):])
    for r in got[:len(known)]:
        assert r["cap_per_price"] == pytest.approx(ratio[r["symbol"]], rel=1e-12)
    assert [r["symbol"] for r in t["n4"].rows] == want_order[:10]
    nulls = sum(1 for v in ratio.values() if v is None)
    assert _node(out, "n2")["counts"]["null"] == nulls
    assert out["data"]["outputs"]["n4"]["symbols"] == want_order[:10]
    assert text[0] == "Added the metric cap_per_price to each row." and text[-1] == f"Top 10: {', '.join(want_order[:10])}."


def test_e4_the_units_rule_refuses_adding_a_unit_to_an_undeclared_column(scan_world, monkeypatch):
    """AUDIT S6 units rule: a ratio of same-unit columns is fine (above); + or - mixing a unit-bearing column
    (market_cap, $) with one that declares none (rsi14) is refused with a sentence naming the column."""
    _arm(monkeypatch)
    plan = _e4("market_cap + rsi14", ("market_cap", "price", "rsi14"))
    out = gw.read(skinds.RUN_KIND, plan, user_id=ME, turn_id="t-e4-units", purpose="answer", **ROLE)
    assert out["status"] == "partial" and out["provider_calls"] == 0
    n2 = _node(out, "n2")
    assert (n2["status"], n2["code"]) == ("refused", "bad_metric")
    assert "rsi14, which has no declared unit" in n2["detail"]
    assert [(_node(out, k)["status"], _node(out, k)["code"]) for k in ("n3", "n4")] == [("refused", "dependency")] * 2
    assert [x["id"] for x in out["data"]["answer"]["tables"]] == []        # nothing shown for the refused chain
