"""The door's check reads the figures only the chart reads as the chart draws them (`door_chart_reads`): the chart's own
JavaScript (`pineFinancial.js`) is run on the same reports and bars, value by value."""
import json
import math
import shutil
import subprocess
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import ast_data_supply as ads
from api.services import door_chart_reads as der
from api.services import door_self_verify as dsv
from api.services import pine_financial_uct as pfu
from api.services.rth_calendar import is_trading_day

ROOT = Path(__file__).resolve().parents[1]
ENGINE = (ROOT / "app/src/components/chart/engine/pineFinancial.js").as_uri()
AFTER_CLOSE, BEFORE_OPEN, NO_HOUR = "2026-01-29", "2026-04-30", "2026-07-30"     # three Thursdays
SERIES = {"EV-FRD-D0": ("UCT_EARNINGS_DAYS_SINCE", "report_day", "daysSince"),
          "EV-FRL-D0": ("UCT_LATEST_EARNINGS_DAYS_SINCE", "latest_report_day", "daysSince"),
          "EV-FRG-D0": ("UCT_EARNINGS_GAP_PCT", "report_gap", "gap"),
          "EV-FRA-D0": ("UCT_EARNINGS_EPS_ACTUAL", "report_eps_actual", None)}
#: a figure in force for a session only, with a hole, and one carried (the next report's days, an analyst rating)
OTHERS = {"EV-FNE-D0": ("UCT_NEXT_EARNINGS_DAYS", [{"knownFrom": "2026-06-01", "v": 12, "staleFrom": "2026-06-02"},
                                                   {"knownFrom": "2026-08-03", "v": 88, "staleFrom": "2026-08-05"}]),
          "EV-FAR-D0": ("UCT_ANALYST_RATING", [{"knownFrom": "2026-01-05", "v": 4}, {"knownFrom": "2026-03-02", "v": None},
                                               {"knownFrom": "2026-03-20", "v": 2}])}


def _bars(first="2025-12-01", last="2026-09-30", without=()):
    out, d = [], date.fromisoformat(first)
    while d.isoformat() <= last:
        if is_trading_day(d) and d.isoformat() not in without:
            k = len(out)
            o = 100 + k * 0.5 + (7 if k % 11 == 0 else 0)
            out.append({"t": d.isoformat(), "o": o, "h": o + 2, "l": o - 2, "c": o + 1, "v": 1000 + k})
        d += timedelta(days=1)
    return out


def _doc(symbol="ACME"):
    rows = [{"date": d, "epsActual": e, "eps": e} for d, e in ((AFTER_CLOSE, 1.1), (BEFORE_OPEN, 1.3), (NO_HOUR, 1.2))]
    hours = {AFTER_CLOSE: "amc", BEFORE_OPEN: "bmo"}
    fields = {}
    for field, series, _ in SERIES.values():
        points = pfu.report_points(series, {"state": "ok", "rows": rows}, hours)
        fields[f"{field}:D"] = {"state": "ok", "points": points}
    fields.update({f"{field}:D": {"state": "ok", "points": points} for field, points in OTHERS.values()})
    return {"state": "ready", "familyState": "ok", "symbol": symbol, "fields": fields}


#: ⛔ (2026-12-12) the CI lanes run Node 20, which has no synchronous `registerHooks`: the async `register` (Node 20.6+)
HOOK = """
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('.') && ctx.parentURL) {
    const u = new URL(spec, ctx.parentURL).href
    for (const x of ['', '.js', '/index.js']) if (/\\.\\w+$/.test(u + x) && existsSync(fileURLToPath(u + x)))
      return { url: u + x, shortCircuit: true, importAttributes: (u + x).endsWith('.json') ? { type: 'json' } : {} }
  }
  try { return await next(spec, ctx) } catch (e) {   // a formula parser this box has not installed: never called here
    return { url: 'data:text/javascript,export default new Proxy(function () {}, { get: () => () => {} })', shortCircuit: true }
  }
}
"""
NODE = """
import { register } from 'node:module'
register('data:text/javascript,' + encodeURIComponent(""" + json.dumps(HOOK) + """))
let said = ''
for await (const c of process.stdin) said += c
const asked = JSON.parse(said)
const f = await import(asked.engine)
const out = asked.cases.map(({ field, bars, derive, latestOnly }) => {
  const placed = f.placeFinancial(false, derive ? f.deriveReportField(field, bars, derive) : field, bars, 'D', { latestOnly })
  if (derive === 'daysSince') f.deriveDaysSince(placed.series)
  const at = new Map(placed.series.map((r) => [r.t, r.c]))
  return bars.map((b) => { const v = at.get(b.t); return Number.isFinite(v) ? v : null })
})
process.stdout.write(JSON.stringify(out))
"""

BARS = {"whole": _bars(), "a hole on the session after a report": _bars(without=("2026-01-30",)),
        "a hole before one": _bars(without=("2026-04-29",)), "starts after the first report": _bars(first="2026-02-17"),
        "ends on the report day": _bars(last=BEFORE_OPEN), "ends on an after-close day": _bars(last=AFTER_CLOSE)}


@pytest.mark.skipif(shutil.which("node") is None, reason="node not on PATH")
def test_EVERY_VALUE_is_the_one_the_chart_places():
    doc, cases, names = _doc(), [], []
    for which, bars in BARS.items():
        for did, (field, series, derive) in [*SERIES.items(), *((d, (f, "", None)) for d, (f, _) in OTHERS.items())]:
            names.append((which, did))
            cases.append({"field": doc["fields"][f"{field}:D"], "bars": bars, "derive": derive,
                          "latestOnly": series == "latest_report_day"})
    ran = subprocess.run([shutil.which("node"), "--input-type=module", "-e", NODE], capture_output=True, text=True,
                         input=json.dumps({"engine": ENGINE, "cases": cases}), timeout=120, cwd=ROOT)
    assert ran.returncode == 0, ran.stderr[-1500:]
    drawn, values = json.loads(ran.stdout), 0
    for (which, did), chart in zip(names, drawn):
        ours = der.column(der.read_of(did), BARS[which], doc, "ACME")
        assert len(ours) == len(chart)
        for bar, a, b in zip(BARS[which], ours, chart):
            assert (a is None) == (b is None) and (a is None or math.isclose(a, b, abs_tol=1e-9)), (which, did, bar["t"], a, b)
            values += a is not None
    assert values > 1000                                                                          # CONTROL: not all blank


def _on(did, day):
    bars = BARS["whole"]
    return dict(zip((b["t"] for b in bars), der.column(der.read_of(did), bars, _doc(), "ACME")))[day]


def test_THE_REPORT_DAY_after_the_close_waits_a_session_before_the_open_does_not():
    assert _on("EV-FRD-D0", AFTER_CLOSE) is None and _on("EV-FRD-D0", "2026-01-30") == 1
    assert _on("EV-FRD-D0", "2026-04-29") == 90 and _on("EV-FRD-D0", BEFORE_OPEN) == 0
    assert _on("EV-FRD-D0", NO_HOUR) == 91 and _on("EV-FRD-D0", "2026-07-31") == 1                # no hour given: waits


def test_THE_GAP_is_the_first_open_after_over_the_last_close_before():
    at = {b["t"]: b for b in BARS["whole"]}
    assert math.isclose(_on("EV-FRG-D0", "2026-01-30"), (at["2026-01-30"]["o"] / at["2026-01-28"]["c"] - 1) * 100)


def test_ONLY_the_symbols_own_reads_the_alert_lane_does_not_answer():
    assert all(der.read_of(d) for d in [*SERIES, *OTHERS, "EV-FLS-D0"])
    assert [d for d in ("EV-FRD-D0@NVDA", "EV-FRA-DB1", "FRED:DGS10", "US:A50", "EV-FIV-D0", "") if der.read_of(d)] == []


@pytest.mark.parametrize("change", [{"state": "pending"}, {"familyState": "refused"}, {"symbol": "OTHER"}, {"fields": {}}])
def test_NOT_IN_HAND_is_said_never_a_blank_column(change):
    with pytest.raises(der.NotSupplied):
        der.column(der.read_of("EV-FRD-D0"), BARS["whole"], {**_doc(), **change}, "ACME")


JS = ("indicator({ name: 'r', inputs: {}, data: ['EV-FRD-D0'],\n  outputs: { x: { type: 'line' } },\n"
      "  compute(bar) { return { x: bar.data('EV-FRD-D0') } } })")


def test_THE_CHECK_is_handed_them_on_a_daily_chart_and_the_alert_lane_keeps_its_rule(monkeypatch):
    monkeypatch.setattr(ads, "financial_document", lambda sym: _doc(sym))
    column = dsv.js_supply(JS, "ACME", "D")(BARS["whole"])["data_columns"]["EV-FRD-D0"]
    assert column[-1] == 62 and column[0] is None
    assert dsv.js_supply(JS, "ACME", "60") is None                                                # another chart: as before
    assert ads.lane_refusal("EV-FRD-D0")[0] == ads.NOT_ON_SERVER                                  # alerts, scans: unchanged


def test_A_DOCUMENT_STILL_ON_ITS_WAY_skips_the_check_by_name(monkeypatch):
    from api.services import script_server_lane as ssl
    ran = []
    monkeypatch.setattr(ssl, "available", lambda: True)
    monkeypatch.setattr(ssl, "run", lambda *a, **k: ran.append(1))
    monkeypatch.setattr(ads, "financial_document", lambda sym: {"state": "pending"})
    v = dsv.verify_js(JS, "days since earnings", {"sym": "ACME", "tf": "D"}, BARS["whole"])
    assert (v.ran, v.skipped, ran) == (False, "supply-missing", [])


# ── (2026-12-19) the chart symbol's figures are asked for when the turn starts ──────────────────────────────────────
def test_THE_FINDING_a_turn_asks_for_the_chart_symbol_s_figures_once(monkeypatch):
    asked = []
    monkeypatch.delenv("DOOR_WARM_FIGURES", raising=False)
    monkeypatch.setattr(ads, "financial_document", lambda sym: asked.append(sym) or {"state": "pending"})
    assert der.warm({"sym": " aapl ", "tf": "D"}) is True
    assert asked == ["AAPL"]


def test_CONTROL_no_symbol_a_switch_off_or_a_failing_read_asks_nothing_and_never_raises(monkeypatch):
    asked = []
    monkeypatch.setattr(ads, "financial_document", lambda sym: asked.append(sym))
    for chart in (None, {}, {"sym": ""}, {"sym": 7}, "AAPL"):
        assert der.warm(chart) is False
    monkeypatch.setenv("DOOR_WARM_FIGURES", "0")
    assert der.warm({"sym": "AAPL"}) is False and asked == []
    monkeypatch.delenv("DOOR_WARM_FIGURES")

    def boom(sym):
        raise RuntimeError("store down")
    monkeypatch.setattr(ads, "financial_document", boom)
    assert der.warm({"sym": "AAPL"}) is False


def test_the_door_s_turn_warms_before_any_lane_runs():
    import inspect
    from api.services import definition_conversation as dconv
    body = inspect.getsource(dconv.converse)
    code = "\n".join(line.split("#")[0] for line in body.split('"""', 2)[2].splitlines())
    assert code.index("door_chart_reads.warm(chart)") < code.index("_converse_kept(")

