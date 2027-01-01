"""⭐⭐ (2026-11-30) A JAVASCRIPT INDICATOR AS A SCAN: the scan DOORS' side of a stored script document.

Light on purpose, as ``scan_runtime`` is for runtime documents: the list stamp (``assert_scannable``), My Scans, the
on-demand door and the sweep all ask the same question, "is this script document scannable, and what are its results
filed under" (``script_scan_spec``), and none of them may import the evaluator. The evaluation itself is
``scan_evaluator._evaluate_script``: each symbol's column is the ALERT LANE'S OWN
(``alert_user_series._make_script_value_fn``: the chart's prelude in QuickJS, ``script_server_lane.run``), so a scan
reads exactly what an alert on the same script reads.

* ⛔ ONE PLOT. A scan reads one 0/1 column; a script with several plots names none of them as its scan, so it is
  refused by name (gate ``tree``), as a runtime document is.
* ⛔ WHAT THE SERVER LANE REFUSES, THE DOOR REFUSES, BY NAME: no QuickJS on this host (``withheld``), a declaration the
  server cannot supply (``symbol``).
* ⭐ ITS UCT DATA READS (``compute.data``) ARE A FORMULA SCAN'S (2026-12-12): what no sweep reads is refused at the door by
  the formula scan's own reason (gate ``cadence``); what it reads is placed per symbol from what UCT already holds
  (``ScanData``), and a value not in hand is that symbol's named refusal, never a "no".
* ⛔ ANOTHER SYMBOL IS NOT SWEPT YET (gate ``symbol``): a declared ``compute.symbols`` would be read from the store once
  per universe symbol; the formula lane sweeps only its declared benchmarks, loaded once. Higher timeframes ARE swept
  (each the formula lane's read on the symbol's own bars, as in alerts).
* ⭐ THE HANDLE (``def_hash``) is ``script-scan:sha256:`` over the source, the plot, the declared inputs and the
  declared timeframes: what the column depends on, and a prefix no tree (``sha256:``) or runtime handle can collide with.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from typing import Any, Mapping, Optional, Sequence

from api.services import ast_data_supply, scan_definition, script_definitions

HANDLE_PREFIX = "script-scan:sha256:"
#: the version of what a handle covers; bumping it files every script scan's results under new handles
HANDLE_LANE = "script-scan/1"

#: ⛔⛔ THE WALL BUDGET OF ONE NIGHT'S SCRIPT DOCUMENTS (all of them together), and the guard a symbol it did not reach
#: is withheld under, BY NAME, in the scan's own envelope and the sweep's receipt. A script costs ~25 us per bar
#: (measured 2026-11-30, a three-indicator script: 11 ms on 400 bars, 27 ms on 1,000, 127 ms on 5,000), so a document
#: over the ~3,700-symbol universe on its full history is minutes, not the seconds a tree costs. A document the budget
#: stops part-way files NO receipt (a receipt describing part of the universe as all of it is the reading the sweep
#: exists to keep impossible) and leads the next night (`_resume_order`).
SWEEP_BUDGET_GUARD = "script:sweep-budget"
SWEEP_BUDGET_ENV = "SCAN_SCRIPT_SWEEP_BUDGET_S"
SWEEP_BUDGET_DEFAULT_S = 1200.0
#: one on-demand run's budget: under `scan_run.MAX_RUN_SECONDS` (60), so the run answers, naming what it did not reach
ON_DEMAND_BUDGET_S = 45.0


def sweep_budget_s() -> float:
    """The nightly budget, ``SCAN_SCRIPT_SWEEP_BUDGET_S`` (seconds) or the default; read per sweep. Never negative."""
    raw = os.environ.get(SWEEP_BUDGET_ENV, "").strip()
    try:
        return max(0.0, float(raw)) if raw else SWEEP_BUDGET_DEFAULT_S
    except ValueError:
        return SWEEP_BUDGET_DEFAULT_S


def is_script(definition: Any) -> bool:
    return script_definitions.is_script(definition)


def scan_plots(definition: Mapping[str, Any]) -> list:
    """The plots that hold a column (an ``hlines`` guide holds none)."""
    return [str(p.get("key")) for p in (definition.get("plots") or [])
            if isinstance(p, Mapping) and p.get("key") and p.get("style") != "hlines"]


def handle(definition: Mapping[str, Any], plot: str) -> str:
    compute = definition.get("compute") or {}
    body = {"lane": HANDLE_LANE, "source": str(compute.get("source") or ""), "plot": plot,
            "inputs": definition.get("inputs") or [],
            "timeframes": [str(t).strip().upper() for t in (compute.get("timeframes") or []) if str(t).strip()]}
    # (2026-12-29) what a program COMPUTES is its source and the saved indicators it copies (`compute.uses`), so each
    # copy's hash is part of the handle, as it is of the store's (`script_definitions.handle`). ⚰️ Two programs with one
    # text and different copies shared one handle, and so one night's hits. A program that uses none hashes as before.
    from api.services import definition_uses
    pins = [f"{u.get('alias')}={definition_uses.mark_of(u)}" for u in definition_uses.script_uses_of(definition)]
    if pins:
        body["uses"] = pins
    text = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return HANDLE_PREFIX + hashlib.sha256(text.encode("utf-8")).hexdigest()


def results_handle(definition: Any) -> Optional[str]:
    """The handle a script document's scan results are filed under (`script_scan_spec`'s ``def_hash``), or None for a
    document that is not a script with exactly one plot. Pure and cheap: the list stamps it on every scannable script row
    (`routers/user_definitions.py::_stamped`), because the browser cannot derive it (it is a hash of the stored document)."""
    if not is_script(definition):
        return None
    plots = scan_plots(definition)
    return handle(definition, plots[0]) if len(plots) == 1 else None


def data_ids(definition: Mapping[str, Any]) -> list:
    """The UCT data reads the script declares (``compute.data``), as it spells them, once each."""
    return sorted({str(d) for d in (definition.get("compute") or {}).get("data") or [] if str(d).strip()})


def data_refusal(ids: Sequence[str]) -> Optional[tuple]:
    """``(code, sentence)`` for the first declared read no scan can read, or None: the formula scan's own answer
    (``ast_data_supply.sweep_refusal``), and a name outside the vocabulary (another symbol's earnings), which a formula
    scan refuses as another symbol."""
    why = ast_data_supply.sweep_refusal(ids)
    if why is not None:
        return why
    unknown = [d for d in ids if ast_data_supply.read_of(d) is None]
    if unknown:
        return (ast_data_supply.NOT_ON_SERVER, "a scan holds no `%s`, so this would answer nothing for every symbol" % unknown[0])
    return None


class ScanData:
    """A script's UCT data reads over one scan, from the formula scan's own supplies: a market series loaded once, a
    per-stock figure placed on that stock's bars from what UCT already holds (``SweepSupply``: nothing is gathered)."""

    def __init__(self, ids: Sequence[str], tf: str):
        self.ids, self.tf = list(ids), tf
        self.per_symbol = ast_data_supply.SweepSupply(self.ids)
        market = [d for d in self.ids if _ticker(d) not in self.per_symbol.tickers]
        self.market, refused = ast_data_supply.supply(market, [{"t": 20000103}], tf=tf, sweep=True) if market else ({}, {})
        self.market_why = next(iter(refused.values()), None)
        self._series: dict = {}

    def columns(self, sym: str, rows: list) -> tuple:
        """``({id: [value|None per bar]}, None)`` or ``(None, (code, sentence))``: one read not in hand, or withheld on
        the scan's own bar (a late feed, a copy older than the bar), and the symbol is not computed, as in a formula
        scan; the script would read the hole as a value and answer "no"."""
        out, vouched, why = self.placed(sym, rows)
        if why is not None:
            return None, why
        for did in self.ids:
            if not vouched[did] or not vouched[did][-1]:
                late = ast_data_supply.late_sentence(self._series.get(_ticker(did)), rows)
                return None, (ast_data_supply.UNAVAILABLE, late or "`%s` holds no value UCT can vouch for on this scan's session" % did)
        return out, None

    def placed(self, sym: str, rows: list) -> tuple:
        """``({id: [value|None per bar]}, {id: [vouched per bar]}, None)`` or ``(None, None, (code, sentence))``: each read
        on EVERY one of these bars. ``vouched`` is False on a bar UCT cannot say what the read held (a late feed, a bar
        before the record begins): there a program that reads it has no answer, whatever it returns (a backtest)."""
        if not self.ids:
            return {}, {}, None
        if self.market_why is not None:
            return None, None, self.market_why
        from api.services import ast_interpret
        got, why = self.per_symbol.for_symbol(sym, rows) if self.per_symbol else ({}, None)
        if why is not None:
            return None, None, why
        self._series = {**self.market, **got}
        opts = {"tf": self.tf, "symbols": self._series, "semantics": 2}
        out: dict = {}
        vouched: dict = {}
        for did in self.ids:
            read = {"type": "sym", "value": _ticker(did), "args": [{"type": "series", "name": "close"}]}
            # a comparison answers 0 on a bar the series says holds no value, and nothing on a withheld one
            asked = ast_interpret.interpret({"type": "op", "name": ">", "args": [read, {"type": "num", "value": 0}]},
                                            rows, opts=opts)
            vouched[did] = [_number(v) for v in asked or []]
            out[did] = [v if _number(v) else None for v in ast_interpret.interpret(read, rows, opts=opts)]
        return out, vouched, None

    def supplying(self):
        """What the program computes inside reads the series last placed here: the saved indicators it uses too."""
        return ast_data_supply.placed_series(self._series)

    def summary(self) -> dict:
        return self.per_symbol.summary()

    def close(self) -> None:
        self.per_symbol.close()


def _ticker(did: str) -> str:
    return did.strip().upper()


def _number(v: Any) -> bool:
    return isinstance(v, (int, float)) and math.isfinite(v)


def script_scan_spec(definition: Any) -> dict:
    """``{"def_hash", "plot", "yields", "scalars"}`` for a scannable script document, or ``ScanRefused`` by gate.
    Pure: it runs no script (the list stamp asks it of every row)."""
    if not is_script(definition):
        raise scan_definition.ScanRefused("kind", "this is not a stored JavaScript indicator")
    from api.services import script_server_lane as ssl
    plots = scan_plots(definition)
    if len(plots) != 1:
        raise scan_definition.ScanRefused(
            "tree",
            f"a scan reads ONE plot and this JavaScript indicator returns {len(plots)} "
            f"({', '.join(plots) or 'none'}); only an indicator returning exactly one output (a true / false "
            "condition) is scannable")
    why: Optional[Any] = ssl.refusal_of(definition)
    if why is not None:
        gate = "withheld" if why.guard == ssl.GUARD_UNAVAILABLE else "symbol"
        raise scan_definition.ScanRefused(gate, f"{why.guard}: {why.sentence}")
    data_why = data_refusal(data_ids(definition))
    if data_why is not None:
        raise scan_definition.ScanRefused(
            "cadence", "this JavaScript indicator reads UCT data a saved scan does not read yet: " + data_why[1]
            + ". The same indicator works on a chart.", passing=data_why[0] == ast_data_supply.UNAVAILABLE)
    symbols, timeframes = ssl.script_reads(definition)
    from api.services import ast_interpret
    below = [t for t in timeframes if t == ast_interpret.DAILY_READ or t in ast_interpret.INTRADAY_HTF_CODES
             or t in ssl.intrabar_minutes()]      # (2026-12-31) the 1-minute code too: `bar.intrabars('1', ...)`
    if below:
        raise scan_definition.ScanRefused(
            "cadence",
            "this JavaScript indicator reads %s, which only a chart holds. A saved scan is run on daily bars, "
            "so it would answer nothing for every symbol. On a daily scan read the bar itself (`bar.close`); the same "
            "indicator works on a chart." % " and ".join("the bars of timeframe '%s'" % t for t in below))
    # ⭐⭐ (2026-12-29) A SCAN MAY READ A DECLARED BENCHMARK, as a formula's scan may (`scan_definition.assert_scannable`):
    # the sweep's own list (`ast_table.benchmarks`), read and never typed here. Each is another symbol's bars from the store
    # the scan itself reads (`alert_user_series._symbol_bars`, held a few seconds, so once for a run of the universe), and
    # the run is the alert lane's own (`_evaluate_script`). ⚰️ Every other symbol was refused, SPY and QQQ included: a
    # program could not be a "stronger than the market" screen. Any symbol outside the list is still refused, by name.
    if symbols:
        from api.services import ast_table
        allowed = ast_table.benchmarks()
        unknown = [t for t in symbols if t not in allowed]
        if unknown:
            raise scan_definition.ScanRefused(
                "symbol",
                "this JavaScript indicator reads %s. A saved scan can read %s, and no other symbol: it is run against the "
                "whole universe, so the instruments it compares against are a declared set the sweep loads once. The "
                "indicator still draws on a chart and alerts on it work."
                % (", ".join(unknown), ", ".join(sorted(allowed))))
    return {"def_hash": handle(definition, plots[0]), "plot": plots[0], "yields": "bool", "scalars": []}
