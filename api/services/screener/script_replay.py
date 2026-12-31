"""A stored JavaScript indicator replayed as a screen over past sessions: the screen backtest's program lane
(``POST /api/screener/backtest`` with the ``def_id`` of a program).

⚰️ (2026-12-29) Before this the door answered every program "carries no `compute.ast` tree to replay": a formula's screen
and a pasted Pine indicator's could be backtested, a program's could not.

WHAT IS REPLAYED IS WHAT THE SCREEN RUNS. The door is the scan's own (`scan_script.script_scan_spec`: one output, a
true / false condition, daily bars), the run is the alert lane's own value function (`alert_user_series.
_make_script_value_fn`, the chart's prelude under QuickJS), and the receipt is filed under the screen's own handle
(`scan_script.handle`). One run per symbol over the bars the backtest read, so a bar's answer is computed from that bar
and the bars before it. A plot that reads where the chart ends (`bar.isLast`, `bar.count`) would answer differently on a
past bar than it did that day: the lane measures it on these bars and refuses it by name (`script:chart-end`).

REFUSED BY NAME, NEVER AN EMPTY RECEIPT (a refusal that reads as "the screen never matched" is the defect):
  * a program that is not a screen: the scan's own sentence (`script:replay-screen`);
  * one that reads a UCT series this server does not serve just now (`script:replay-reads`);
  * one whose benchmark holds no bar in the window at all (`script:replay-benchmark`);
  * a plot holding a number that is not 0 / 1 (`script:replay-condition`);
  * a run a symbol's bars stop (the lane's own guard, with the symbol);
  * more work than the budget (`script:replay-budget`): a backtest has no partial answer.

A BENCHMARK IS READ OVER THE SAME PAST BARS (2026-12-29). A screen may read the sweep's declared benchmarks (SPY, QQQ, the
sector funds; the scan's own door refuses any other symbol), and "stronger than SPY" is the first thing a screen is
backtested for. The benchmark's bars come from the backtest's own reader up to the same end, never the store's newest
(`alert_user_series.symbol_supply`). A day the stock traded and the benchmark has no bar of is NO ANSWER, counted as not
computable: handed no value a program answers "no", which would be tallied as a day the screen did not match.

UCT DATA IS READ AS A FORMULA'S BACKTEST READS IT (2026-12-29): the scan's own supply (`scan_script.ScanData`), a market
series placed by date over its whole history and a stock's own figure placed on that stock's bars from the session it was
public. A stock UCT holds no figure for is not tested, in the receipt's own count (``column`` answers None), and a day UCT
cannot vouch for a read is not computable, never a "no". A saved program it uses is handed the same columns.
"""
from __future__ import annotations

import contextlib
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence

from api.services import definition_uses, scan_definition
from api.services.screener import scan_script
from api.services.screener.backtest import LATER_BARS_DETAIL

GUARD_SCREEN = "script:replay-screen"
GUARD_READS = "script:replay-reads"
GUARD_CONDITION = "script:replay-condition"
GUARD_BUDGET = "script:replay-budget"
GUARD_BENCHMARK = "script:replay-benchmark"
GUARD_LATER = "script:replay-later-bars"

#: The bars read before the window so the program's own state (an average, a running count) is warm by its first bar:
#: a trading year, which a 200-bar average fits inside. A program has no tree to measure a lookback from, so the lead is
#: fixed. ⚠️ NOT the 500 a pasted Pine indicator's replay is handed: the door's memory ceiling is symbols x bars
#: (`screener_backtest.max_cells`, 1.2M by default), and at 500 a symbol no window at all fits the whole universe
#: (3,742 x 541 = 2.0M), so the default study would refuse every program. A program that needs more history than this
#: answers nothing until it has it, and those bars are counted as not computable, never as "no".
HISTORY_LEAD = 250

#: Seconds of running the whole replay may spend. MEASURED 2026-12-29 (QuickJS, a three-average condition): 30 ms a
#: symbol at 750 bars, 41 ms at 1,500, 68 ms at 3,000, so the whole universe at the bars the ceiling allows it (about
#: 320 a symbol) is roughly 100 s. The door runs one background replay at a time (`screener_backtest._POOL`), the engine
#: releases Python's lock while a program runs (measured: a Python loop beside a running eval kept its full speed), and
#: a finished receipt is reused by job id.
BUDGET_S = 180.0


class ReplayRefused(Exception):
    """The whole replay cannot honestly proceed: ``guard`` (a name a caller branches on) and the member's sentence."""

    def __init__(self, guard: str, sentence: str) -> None:
        super().__init__(f"{guard}: {sentence}")
        self.guard = guard
        self.sentence = sentence


def spec(definition: Any) -> dict:
    """``{"handle", "plot"}`` of a program a backtest can replay, or ``ReplayRefused``. Pure: it runs nothing."""
    try:
        screen = scan_script.script_scan_spec(definition)
    except scan_definition.ScanRefused as exc:
        raise ReplayRefused(GUARD_SCREEN, f"a backtest replays a screen, and this is not one: {exc}") from exc
    # (UCT data no scan can read is refused by the screen's own door, above, in its words)
    # ⭐⭐ (2026-12-30) a program sees no bar after its own, but the column of a formula it USES is computed whole and
    # handed to it: one that marks a pivot tells the program two bars early
    ahead = definition_uses.used_ahead(definition_uses.script_uses_of(definition))
    if ahead:
        raise ReplayRefused(GUARD_LATER, f"this JavaScript indicator uses {ahead[0]}, and a backtest cannot use it "
                                         + LATER_BARS_DETAIL.format(reach=ahead[1]))
    return {"handle": screen["def_hash"], "plot": screen["plot"]}


def store_key(t: Any) -> Any:
    """A daily bar's ``t`` as the bar store keys it (``20240102``), from the ``"2024-01-02"`` a backtest reads: the
    spelling the alert lane's own bars carry, so the program is handed the times it is handed everywhere else. Anything
    else is returned unchanged."""
    if isinstance(t, str) and len(t) >= 10 and t[4] == "-" and t[7] == "-":
        try:
            return int(t[0:4]) * 10_000 + int(t[5:7]) * 100 + int(t[8:10])
        except ValueError:
            return t
    return t


class Replay:
    """One program's columns for a backtest, a symbol at a time. ``column(sym, bars)`` is that symbol's plot, one value
    per bar (``None`` where the program answered nothing); None for a symbol UCT holds no figure of that it reads
    (``data`` keeps the account); or ``ReplayRefused``."""

    def __init__(self, definition: Mapping[str, Any], handle: str, plot: str, tf: str, *,
                 benchmark_bars: Optional[Callable[[str], Sequence[Mapping[str, Any]]]] = None,
                 window: Optional[tuple] = None, clock: Callable[[], float] = time.monotonic) -> None:
        """``benchmark_bars``: the backtest's own reader of a benchmark's bars up to the window's end; ``window``: its
        first and last session (``20240102``), asked only of a program that reads a benchmark."""
        from api.services import alert_user_series as aus
        from api.services import script_server_lane as ssl
        self.plot, self.tf, self._clock = plot, tf, clock
        self._fn = aus._make_script_value_fn(handle, plot, definition)
        self.spent = 0.0
        self.symbols = 0
        #: each benchmark it reads -> its bars, oldest first, keyed as the store keys them (read once for the replay)
        self._bench: Dict[str, list] = {}
        for name in ssl.script_reads(definition)[0]:
            held = [{**b, "t": store_key(b.get("t"))}
                    for b in ((benchmark_bars(aus.store_ticker(name)) if benchmark_bars else None) or [])]
            if not any(window is None or window[0] <= b["t"] <= window[1] for b in held if isinstance(b["t"], int)):
                raise ReplayRefused(
                    GUARD_BENCHMARK,
                    f"this JavaScript indicator reads {name}, and this server holds no daily bar of {name} in the window "
                    "being replayed, so nothing could be compared with it. Nothing is replayed.")
            self._bench[aus.store_ticker(name)] = held
        self._bench_days = [{b["t"] for b in held} for held in self._bench.values()]
        ids = scan_script.data_ids(definition)
        #: its UCT data reads, from the scan's own supply (None: it reads none)
        self.data: Optional[scan_script.ScanData] = scan_script.ScanData(ids, tf) if ids else None
        if self.data is not None and self.data.market_why is not None:
            raise ReplayRefused(GUARD_READS, f"{self.data.market_why[1]}. Nothing is replayed.")

    def _benchmark(self, ticker: str, oldest: Any) -> list:
        """One benchmark's bars from ``oldest`` (the stock's first bar) on: what the program reads beside its own."""
        return [b for b in self._bench.get(ticker, []) if not isinstance(oldest, int) or b["t"] >= oldest]

    def column(self, sym: str, bars: Sequence[Mapping[str, Any]]) -> Optional[List[Optional[float]]]:
        from api.services import alert_user_series as aus
        from api.services import script_server_lane as ssl
        if not bars:
            return []
        if self.spent >= BUDGET_S:
            raise ReplayRefused(
                GUARD_BUDGET,
                "replaying this JavaScript indicator took more than %.0f s (%d symbols done before %s). A backtest has "
                "no partial answer, so nothing is reported. Narrow the universe or shorten the window."
                % (BUDGET_S, self.symbols, sym))
        rows = [{**b, "t": store_key(b.get("t"))} for b in bars]
        began = self._clock()
        vouched: dict = {}
        try:
            data = None
            if self.data is not None:
                data, vouched, why = self.data.placed(sym, rows)
                if why is not None:
                    return None
            with aus.symbol_supply(lambda ticker: self._benchmark(ticker, rows[0]["t"])), \
                    (self.data.supplying() if self.data is not None else contextlib.nullcontext()):
                column = list(self._fn.column(rows, None, self.tf, sym, data=data))
        except ssl.ScriptRefused as exc:
            raise ReplayRefused(exc.guard, f"on {sym}: {exc.sentence}") from exc
        except AssertionError as exc:
            raise ReplayRefused(ssl.GUARD_RUN, f"on {sym}: {exc}") from exc
        finally:
            self.spent += self._clock() - began
        odd = next((x for x in column if x is not None and x not in (0.0, 1.0)), None)
        if odd is not None:
            raise ReplayRefused(
                GUARD_CONDITION,
                f"plot `{self.plot}` is not a true / false condition (it holds {odd!r} on {sym}). A backtest replays a "
                "screen: return a comparison, like `bar.close > average`.")
        self.symbols += 1
        # a day the stock traded and a benchmark did not, or one a data read is not vouched for, is no answer (the
        # module's header), whatever the program said
        return [v if all(r["t"] in days for days in self._bench_days) and all(ok[i] for ok in vouched.values()) else None
                for i, (r, v) in enumerate(zip(rows, column))]
