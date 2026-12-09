"""Notebook widgets wave 8 -- the ONE module that defines every measure the widget builder offers.

Each measure is a label, a theme, a one-line meaning, a unit, a kind, its own minimum sample
(`min_n`), the per-trade fields it needs (`needs`), the sources it reads, and a pure function over
plain row dicts. Rows are the closed-trades rows Task 8.5 builds:

    {"net", "gross", "fees", "result", "r", "hold_days", "day"}  (plus an optional "id")

where `net` is `pnl_dollar - fees`, `r` is the effective R (`analytics._effective_r_map`: stop-R,
else True R, else None) and `day` is the ET trading day (`filters._DAY`).

PARITY: the 16 `metrics_registry.VOCABULARY_KEYS` are defined here exactly as
`metrics_registry.build_vocabulary` defines them, so a builder card and an analytics card agree.
The one deliberate difference is `profit_factor`, capped at `PF_CAP` and given a value (the cap)
when there are wins and no losses, where the registry has none.

Every value passes `notebook_widgets._num`: a NaN or an infinity anywhere in the figures a measure
reads makes that measure's value None ("no data"), never NaN and never a silent 0.

Pure: no I/O, no clock.
"""
from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Callable, Iterable, Literal, NamedTuple

from api.services.journal_two.metrics_registry import _MIN_DECISIVE
from api.services.journal_two.notebook_widgets import _num

#: Profit factor is capped here and displayed "5+" at the cap.
PF_CAP = 5.0
#: Below this many units a `rate`/`average` measure wears the "small sample" badge (spec §5.6).
SMALL_SAMPLE_N = 20
#: The default per-measure minimum; under it the value is replaced by "Not enough trades yet".
DEFAULT_MIN_N = 5
#: `payoff`'s own minimum IS `metrics_registry._MIN_DECISIVE` (its payoff_kelly gate), imported
#: rather than restated so the two can never disagree.
PAYOFF_MIN_N = _MIN_DECISIVE

_SOURCES = frozenset({"closed_trades"})
#: Trading-days rows are one per ET session `{day, net}`, `net` being the day net incl. options.
_DAYS_SOURCE = frozenset({"trading_days"})
#: Kept for metrics_registry parity only; no data choice offers it (ruling R-10: it is the same
#: number as `expectancy_r`, and one source must never list two measures with one function).
_NO_SOURCE: frozenset[str] = frozenset()

Theme = Literal["results", "winloss", "risk", "time", "process"]
Unit = Literal["trades", "decisive", "days", "entries", "positions"]  # positions: 8.5 adapter
Kind = Literal["sum", "count", "rate", "average", "extreme"]


class MeasureValue(NamedTuple):
    """`value` is a finite float or None. `n` counts the measure's own unit (trades, decisive
    trades, or days with trades). `have` is the number of rows carrying every `needs` field, and
    None when the measure needs nothing."""
    value: float | None
    n: int
    have: int | None


@dataclass(frozen=True)
class Measure:
    key: str
    label: str
    theme: Theme
    meaning: str
    unit: Unit
    kind: Kind
    min_n: int
    needs: tuple[str, ...]
    sources: frozenset[str]
    fn: Callable[[list[dict]], MeasureValue]


def small_sample(m: Measure, mv: MeasureValue) -> Literal["", "small", "hide"]:
    """"hide" under the measure's `min_n`, "small" under 20, else "". Only a `rate` or an
    `average` is ever badged or hidden; sums, counts and extremes always show with their count.
    A measure with `needs` is counted in the rows that carry them (`have`), else in `n`."""
    if m.kind not in ("rate", "average"):
        return ""
    count = (mv.have or 0) if m.needs else mv.n
    if count < m.min_n:
        return "hide"
    if count < SMALL_SAMPLE_N:
        return "small"
    return ""


# ── helpers ─────────────────────────────────────────────────────────────────────────────────────

def _f(v) -> float:
    """A row figure as a float. A missing figure counts as 0 (the registry's `or 0`); a NaN or an
    infinity passes through so `_poisoned` can see it."""
    if v is None or isinstance(v, bool):
        return 0.0
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _poisoned(rows: Iterable[dict], fields: Iterable[str]) -> bool:
    fields = tuple(fields)
    for row in rows:
        for k in fields:
            v = row.get(k)
            if isinstance(v, float) and not math.isfinite(v):
                return True
    return False


def _has(row: dict, field: str) -> bool:
    return _num(row.get(field)) is not None


def _wins(rows):
    return [_f(r.get("net")) for r in rows if r.get("result") == "Win"]


def _losses(rows):
    return [_f(r.get("net")) for r in rows if r.get("result") == "Loss"]


def _daily(rows) -> list[tuple[str, float]]:
    """Net P&L per ET day, days with trades only, in day order (`metrics_registry._daily_net`)."""
    by: dict[str, float] = {}
    for r in rows:
        d = r.get("day")
        if d:
            d = str(d)[:10]
            by[d] = by.get(d, 0.0) + _f(r.get("net"))
    return sorted(by.items())


def _ordered(rows) -> list[dict]:
    """Day, then id (the scan's tiebreak); stable on input order where both are absent."""
    return sorted(rows, key=lambda r: (str(r.get("day") or "")[:10], str(r.get("id") or "")))


def _mv(value, n: int, have: int | None = None) -> MeasureValue:
    return MeasureValue(_num(value), int(n), have)


def _div(a: float, b: float):
    return a / b if b else None


# ── the measure functions ──────────────────────────────────────────────────────────────────────
# Each mirrors `metrics_registry.build_vocabulary` where the key is one of its 16.

def _net_pnl(rows):
    if _poisoned(rows, ("net",)):
        return _mv(None, len(rows))
    return _mv(round(sum(_f(r.get("net")) for r in rows), 2), len(rows))


def _gross_pnl(rows):
    if _poisoned(rows, ("gross",)):
        return _mv(None, len(rows))
    return _mv(round(sum(_f(r.get("gross")) for r in rows), 2), len(rows))


def _fees(rows):
    if _poisoned(rows, ("fees",)):
        return _mv(None, len(rows))
    return _mv(round(sum(_f(r.get("fees")) for r in rows), 2), len(rows))


def _trades(rows):
    return _mv(float(len(rows)), len(rows))


def _wins_count(rows):
    return _mv(float(len(_wins(rows))), len(rows))


def _losses_count(rows):
    return _mv(float(len(_losses(rows))), len(rows))


def _win_rate(rows):
    w, l = len(_wins(rows)), len(_losses(rows))
    return _mv(_div(w, w + l), w + l)


def _avg_win(rows):
    w = _wins(rows)
    if _poisoned(rows, ("net",)):
        return _mv(None, len(w))
    return _mv(_div(sum(w), len(w)) if w else None, len(w))


def _avg_loss(rows):
    lo = _losses(rows)
    if _poisoned(rows, ("net",)):
        return _mv(None, len(lo))
    return _mv((abs(sum(lo)) / len(lo)) if lo else None, len(lo))


def _payoff(rows):
    w, lo = _wins(rows), _losses(rows)
    n = len(w) + len(lo)
    if _poisoned(rows, ("net",)):
        return _mv(None, n)
    if not (w and lo and abs(sum(lo)) > 1e-9):
        return _mv(None, n)
    return _mv((sum(w) / len(w)) / (abs(sum(lo)) / len(lo)), n)


def _profit_factor(rows):
    """Net profit factor, capped at PF_CAP; PF_CAP when there are wins and no losses."""
    if _poisoned(rows, ("net",)):
        return _mv(None, len(rows))
    sum_w = sum(p for p in _wins(rows) if p > 0)
    sum_l = abs(sum(p for p in _losses(rows) if p < 0))
    if sum_l <= 1e-9:
        return _mv(PF_CAP if sum_w > 0 else None, len(rows))
    return _mv(min(sum_w / sum_l, PF_CAP), len(rows))


def _expectancy(rows):
    if _poisoned(rows, ("net",)):
        return _mv(None, len(rows))
    return _mv(_div(sum(_f(r.get("net")) for r in rows), len(rows)), len(rows))


#: The two-sided 95% point of the normal curve: the expectancy range is mean +/- Z95 standard errors.
Z95 = 1.96


def _expectancy_end(sign):
    """One end of the 95% range around expectancy: the average net per trade, plus or minus
    Z95 x (sample standard deviation / sqrt(trades)). None under two trades."""
    def fn(rows):
        n = len(rows)
        if n < 2 or _poisoned(rows, ("net",)):
            return _mv(None, n)
        nets = [_f(r.get("net")) for r in rows]
        mean = sum(nets) / n
        sd = math.sqrt(sum((x - mean) ** 2 for x in nets) / (n - 1))
        return _mv(mean + sign * Z95 * sd / math.sqrt(n), n)
    return fn


#: The "what could the next stretch look like" measures replay your own closed trades: SIM_RUNS
#: runs of SIM_TRADES trades, each trade drawn at random (with replacement) from the ones read.
#: Under SIM_MIN trades there is too little to draw from and the measure is blank.
SIM_TRADES = 100
SIM_RUNS = 400
SIM_MIN = 20


def _sim_runs(nets):
    """(total, deepest drop from a running high) of each replayed run. The draw is seeded from the
    trades themselves, so the same trades always give the same answer."""
    nets = sorted(nets)                 # the answer never depends on the order they were read in
    rng = random.Random(f"{len(nets)}|{sum(nets):.2f}")
    out = []
    for _ in range(SIM_RUNS):
        total = peak = drop = 0.0
        for x in rng.choices(nets, k=SIM_TRADES):
            total += x
            if total > peak:
                peak = total
            elif peak - total > drop:
                drop = peak - total
        out.append((total, drop))
    return out


def _sim(pick):
    def fn(rows):
        n = len(rows)
        if n < SIM_MIN or _poisoned(rows, ("net",)):
            return _mv(None, n)
        return _mv(pick(_sim_runs([_f(r.get("net")) for r in rows])), n)
    return fn


def _sim_loss_chance(runs):
    return sum(1 for total, _d in runs if total < 0) / len(runs)


def _sim_drop_at(q):
    """The drop that `q` of the runs stayed within (0.5: the typical run; 0.95: a bad one), as a
    negative amount, the way Max drawdown is written."""
    def pick(runs):
        drops = sorted(d for _t, d in runs)
        return -drops[min(len(drops) - 1, int(q * len(drops)))] or 0.0
    return pick


def _days_traded(rows):
    d = _daily(rows)
    return _mv(float(len(d)), len(d))


def _profitable_days(rows):
    d = _daily(rows)
    if _poisoned(rows, ("net",)):
        return _mv(None, len(d))
    return _mv(float(sum(1 for _d, p in d if p > 0)), len(d))


def _profitable_days_pct(rows):
    d = _daily(rows)
    if _poisoned(rows, ("net",)):
        return _mv(None, len(d))
    return _mv(_div(sum(1 for _d, p in d if p > 0), len(d)), len(d))


def _avg_day_pnl(rows):
    d = _daily(rows)
    if _poisoned(rows, ("net",)):
        return _mv(None, len(d))
    return _mv(_div(sum(p for _d, p in d), len(d)), len(d))


def _day_spread(rows):
    """Sample standard deviation (n - 1) of the net P&L of days with trades. None under two days."""
    d = [p for _d, p in _daily(rows)]
    if _poisoned(rows, ("net",)) or len(d) < 2:
        return _mv(None, len(d))
    mean = sum(d) / len(d)
    return _mv(math.sqrt(sum((p - mean) ** 2 for p in d) / (len(d) - 1)), len(d))


def _day_sharpe(rows):
    """Average day P&L divided by the day spread. Per trading day: not annualised, and no
    risk-free rate, because the journal has no capital base to turn dollars into a return."""
    d = [p for _d, p in _daily(rows)]
    sd = _day_spread(rows).value
    if not sd or sd < 1e-9:
        return _mv(None, len(d))
    return _mv((sum(d) / len(d)) / sd, len(d))


def _day_sortino(rows):
    """Average day P&L divided by the downside deviation: the root of the average squared loss
    over ALL days with trades (a green day counts as zero). None with no red day."""
    d = [p for _d, p in _daily(rows)]
    if _poisoned(rows, ("net",)) or len(d) < 2:
        return _mv(None, len(d))
    down = math.sqrt(sum(min(p, 0.0) ** 2 for p in d) / len(d))
    if down < 1e-9:
        return _mv(None, len(d))
    return _mv((sum(d) / len(d)) / down, len(d))


def _risk_variation(rows):
    """How much the money at risk varies from trade to trade: its sample standard deviation
    as a share of its average. None under two trades with a stop."""
    vs = [float(r["risk_dollars"]) for r in rows if _has(r, "risk_dollars")]
    if len(vs) < 2:
        return _mv(None, len(rows), len(vs))
    mean = sum(vs) / len(vs)
    if abs(mean) < 1e-9:
        return _mv(None, len(rows), len(vs))
    sd = math.sqrt(sum((x - mean) ** 2 for x in vs) / (len(vs) - 1))
    return _mv(sd / abs(mean), len(rows), len(vs))


def _r_values(rows) -> list[float]:
    return [float(r["r"]) for r in rows if _has(r, "r")]


def _avg_r(rows):
    rs = _r_values(rows)
    return _mv(_div(sum(rs), len(rs)), len(rows), len(rs))


def _total_r(rows):
    rs = _r_values(rows)
    return _mv(sum(rs) if rs else None, len(rows), len(rs))


#: A recovery is a return to the peak; float noise on an equal sum does not hold one back.
_RECOVERY_EPS = 1e-9


@dataclass(frozen=True)
class DrawdownSpan:
    """Where the max drawdown happened, as ET days (ISO) or None. `peak` is the last day the
    running net stood at the peak the fall started from (None: the fall started from the range's
    start, the peak floor of 0); `trough` the deepest day; `recovered` the first day after it
    back at that peak (None: not recovered yet). All three are None when there is no drawdown."""
    peak: str | None
    trough: str | None
    recovered: str | None


_NO_SPAN = DrawdownSpan(None, None, None)


def _drawdown_walk(rows) -> tuple[float, DrawdownSpan]:
    """The ONE walk of the cumulative daily net curve (`_daily`) from its running peak (floor 0):
    the deepest fall, and where it happened. `_max_drawdown` and `drawdown_span` both read this,
    so the span can never describe a different curve from the number."""
    curve = _daily(rows)
    run = peak = max_dd = 0.0
    peak_day: str | None = None
    worst: tuple[str | None, str | None, float] = (None, None, 0.0)   # peak day, trough, peak
    totals: list[tuple[str, float]] = []
    for d, p in curve:
        run += p
        totals.append((d, run))
        if run >= peak:
            peak, peak_day = run, d
        if run - peak < max_dd:
            max_dd = run - peak
            worst = (peak_day, d, peak)
    if round(max_dd, 2) == 0:
        return max_dd, _NO_SPAN
    top_day, trough, top = worst
    recovered = next((d for d, t in totals if d > trough and t >= top - _RECOVERY_EPS), None)
    return max_dd, DrawdownSpan(top_day, trough, recovered)


def drawdown_span(rows) -> DrawdownSpan:
    """The days of `rows`' max drawdown (see `DrawdownSpan`), over the same `_daily` curve
    `_max_drawdown` walks. A poisoned figure (NaN, infinity) gives no span, as it gives no value."""
    if _poisoned(rows, ("net",)):
        return _NO_SPAN
    return _drawdown_walk(rows)[1]


def _max_drawdown(rows):
    """Deepest fall of the cumulative daily net curve from its running peak, starting at 0."""
    if _poisoned(rows, ("net",)):
        return _mv(None, len(rows))
    return _mv(round(_drawdown_walk(rows)[0], 2), len(rows))


def _best_trade(rows):
    if _poisoned(rows, ("net",)) or not rows:
        return _mv(None, len(rows))
    return _mv(max(_f(r.get("net")) for r in rows), len(rows))


def _worst_trade(rows):
    if _poisoned(rows, ("net",)) or not rows:
        return _mv(None, len(rows))
    return _mv(min(_f(r.get("net")) for r in rows), len(rows))


def _avg_hold_days(rows):
    hv = [float(r["hold_days"]) for r in rows if _has(r, "hold_days")]
    return _mv(_div(sum(hv), len(hv)), len(rows), len(hv))


def _avg_of(field):
    """The plain average of one numeric field over the rows that carry it."""
    def fn(rows):
        vs = [float(r[field]) for r in rows if _has(r, field)]
        return _mv(_div(sum(vs), len(vs)), len(rows), len(vs))
    return fn


def _r_spread(rows):
    """Sample standard deviation of R (n - 1). None under two trades with an R."""
    rs = _r_values(rows)
    if len(rs) < 2:
        return _mv(None, len(rows), len(rs))
    mean = sum(rs) / len(rs)
    return _mv(math.sqrt(sum((x - mean) ** 2 for x in rs) / (len(rs) - 1)), len(rows), len(rs))


def _sqn(rows):
    """System quality number: mean R / standard deviation of R x sqrt(trades with an R).
    None under two such trades or when every R is the same."""
    rs = _r_values(rows)
    sd = _r_spread(rows).value
    if len(rs) < 2 or not sd or sd < 1e-9:
        return _mv(None, len(rows), len(rs))
    return _mv((sum(rs) / len(rs)) / sd * math.sqrt(len(rs)), len(rows), len(rs))


def _breakeven_win_rate(rows):
    """The win rate at which this payoff ratio breaks even: 1 / (1 + payoff)."""
    p = _payoff(rows)
    return _mv(None if p.value is None else 1.0 / (1.0 + p.value), p.n)


def _kelly(rows):
    """Kelly fraction: W - (1 - W) / payoff, W over decisive trades. Negative means no edge."""
    p = _payoff(rows)
    w, lo = _wins(rows), _losses(rows)
    if p.value is None or p.value <= 0:
        return _mv(None, p.n)
    wr = len(w) / (len(w) + len(lo))
    return _mv(wr - (1.0 - wr) / p.value, p.n)


def _recovery_factor(rows):
    """Net P&L divided by the max drawdown. None when there was no drawdown."""
    if _poisoned(rows, ("net",)):
        return _mv(None, len(rows))
    dd = _drawdown_walk(rows)[0]
    if not rows or abs(dd) < 1e-9:
        return _mv(None, len(rows))
    return _mv(sum(_f(r.get("net")) for r in rows) / abs(dd), len(rows))


def _top_win_share(rows):
    """The single best winner as a share of everything the winners made."""
    if _poisoned(rows, ("net",)):
        return _mv(None, len(rows))
    w = [p for p in _wins(rows) if p > 0]
    return _mv(_div(max(w), sum(w)) if w else None, len(rows))


def _runs(rows) -> list[tuple[str, int]]:
    """Consecutive (result, length) runs in day-then-id order. A breakeven (or any result other
    than Win/Loss) ends the run it interrupts and starts none."""
    out: list[tuple[str, int]] = []
    for r in _ordered(rows):
        res = r.get("result")
        if res not in ("Win", "Loss"):
            out.append(("", 0))
            continue
        if out and out[-1][0] == res:
            out[-1] = (res, out[-1][1] + 1)
        else:
            out.append((res, 1))
    return out


def _decisive(rows) -> bool:
    return any(r.get("result") in ("Win", "Loss") for r in rows)


def _max_win_streak(rows):
    runs = _runs(rows)
    return _mv(max((float(k) for res, k in runs if res == "Win"), default=0.0)
               if _decisive(rows) else None, len(rows))


def _max_loss_streak(rows):
    runs = _runs(rows)
    return _mv(max((float(k) for res, k in runs if res == "Loss"), default=0.0)
               if _decisive(rows) else None, len(rows))


def _current_streak(rows):
    """Signed: +n for n wins in a row at the newest end, -n for n losses. None when the newest
    trade is not a win or a loss (no run is open), never a 0."""
    runs = _runs(rows)
    if not runs or runs[-1][0] == "":
        return _mv(None, len(rows))
    res, k = runs[-1]
    return _mv(float(k if res == "Win" else -k), len(rows))


# ── the catalog ────────────────────────────────────────────────────────────────────────────────

def _m(key, label, theme, meaning, unit, kind, fn, *, min_n=DEFAULT_MIN_N, needs=(),
       sources=_SOURCES):
    return Measure(key, label, theme, meaning, unit, kind, min_n, tuple(needs),
                   frozenset(sources), fn)


MEASURES: dict[str, Measure] = {m.key: m for m in [
    # The 16 metrics_registry.VOCABULARY_KEYS.
    _m("net_pnl", "Net P&L", "results", "Money made or lost after fees.",
       "trades", "sum", _net_pnl),
    _m("gross_pnl", "Gross P&L", "results", "Money made or lost before fees.",
       "trades", "sum", _gross_pnl),
    _m("fees", "Fees", "process", "Commissions and fees paid.",
       "trades", "sum", _fees),
    _m("trades", "Trades", "results", "How many closed trades.",
       "trades", "count", _trades),
    _m("wins", "Wins", "winloss", "How many trades closed as wins.",
       "trades", "count", _wins_count),
    _m("losses", "Losses", "winloss", "How many trades closed as losses.",
       "trades", "count", _losses_count),
    _m("win_rate", "Win rate", "winloss",
       "Share of wins among wins and losses. Breakeven trades are left out.",
       "decisive", "rate", _win_rate),
    _m("avg_win", "Average win", "winloss", "Average net P&L of a winning trade.",
       "trades", "average", _avg_win),
    _m("avg_loss", "Average loss", "winloss", "Average size of a losing trade, after fees.",
       "trades", "average", _avg_loss),
    _m("payoff", "Payoff ratio", "winloss", "Average win divided by average loss.",
       "decisive", "rate", _payoff, min_n=PAYOFF_MIN_N),
    _m("profit_factor", "Profit factor", "winloss",
       "Money won divided by money lost, after fees. Shown as 5+ at 5.",
       "trades", "rate", _profit_factor),
    _m("expectancy", "Expectancy", "results",
       "Average net P&L per trade, breakeven trades included.",
       "trades", "average", _expectancy),
    _m("days_traded", "Days traded", "time", "Days with at least one closed trade.",
       "days", "count", _days_traded),
    _m("profitable_days", "Profitable days", "time",
       "Days whose closed trades made money in total.",
       "days", "count", _profitable_days),
    _m("avg_true_r", "Average R", "risk",
       "Average result in R, over the trades whose R is known.",
       "trades", "average", _avg_r, needs=("r",), sources=_NO_SOURCE),
    _m("max_drawdown", "Max drawdown", "risk",
       "Deepest drop of your running P&L from its high, by day.",
       "trades", "extreme", _max_drawdown),
    # The new measures (spec §5.6).
    _m("expectancy_r", "Expectancy (R)", "risk",
       "Average R per trade, over the trades whose R is known.",
       "trades", "average", _avg_r, needs=("r",)),
    _m("total_r", "Total R", "risk", "R added up over the trades whose R is known.",
       "trades", "sum", _total_r, needs=("r",)),
    _m("best_trade", "Best trade", "results", "The largest net P&L on one trade.",
       "trades", "extreme", _best_trade),
    _m("worst_trade", "Worst trade", "results", "The smallest net P&L on one trade.",
       "trades", "extreme", _worst_trade),
    _m("avg_hold_days", "Average hold (days)", "time", "Average days a trade was held.",
       "trades", "average", _avg_hold_days, needs=("hold_days",)),
    _m("profitable_days_pct", "Profitable days %", "time",
       "Share of days with trades that made money in total.",
       "days", "rate", _profitable_days_pct),
    _m("max_win_streak", "Longest win streak", "winloss",
       "Most wins in a row. A breakeven trade ends a run.",
       "trades", "extreme", _max_win_streak),
    _m("max_loss_streak", "Longest loss streak", "winloss",
       "Most losses in a row. A breakeven trade ends a run.",
       "trades", "extreme", _max_loss_streak),
    _m("current_streak", "Current streak", "winloss",
       "Wins (+) or losses (-) in a row up to your latest trade.",
       "trades", "extreme", _current_streak),
    # The Journal workspace (2026-12-08): excursions, plan adherence, risk and edge quality.
    _m("avg_mfe_r", "Average best point (R)", "risk",
       "How far the average trade ran in your favour, in R. Trades with no price path are left out.",
       "trades", "average", _avg_of("mfe_r"), needs=("mfe_r",)),
    _m("avg_mae_r", "Average worst point (R)", "risk",
       "How far the average trade went against you, in R. Trades with no price path are left out.",
       "trades", "average", _avg_of("mae_r"), needs=("mae_r",)),
    _m("avg_exit_efficiency", "Exit efficiency", "process",
       "Share of a trade's best point you kept at the exit, on average.",
       "trades", "average", _avg_of("exit_efficiency"), needs=("exit_efficiency",)),
    _m("avg_adherence", "Rules followed %", "process",
       "Average share of your rules followed. Trades with no rules checked are left out.",
       "trades", "average", _avg_of("adherence_pct"), needs=("adherence_pct",)),
    _m("avg_risk", "Average risk", "risk",
       "Average money at risk to the original stop. Trades with no stop are left out.",
       "trades", "average", _avg_of("risk_dollars"), needs=("risk_dollars",)),
    _m("avg_return_pct", "Average return %", "results",
       "Average percent made or lost per trade.",
       "trades", "average", _avg_of("pct_return"), needs=("pct_return",)),
    _m("r_spread", "R spread", "risk",
       "How much your results vary from trade to trade, in R (standard deviation).",
       "trades", "average", _r_spread, needs=("r",)),
    _m("sqn", "System quality (SQN)", "results",
       "Average R divided by how much R varies, times the square root of the trade count.",
       "trades", "average", _sqn, needs=("r",)),
    _m("breakeven_win_rate", "Breakeven win rate", "winloss",
       "The win rate at which your payoff ratio breaks even.",
       "decisive", "rate", _breakeven_win_rate),
    _m("kelly", "Kelly size", "risk",
       "The share of capital the Kelly formula gives your win rate and payoff. Below zero means no edge.",
       "decisive", "rate", _kelly),
    _m("recovery_factor", "Recovery factor", "risk",
       "Net P&L divided by your max drawdown.",
       "trades", "extreme", _recovery_factor),
    _m("top_win_share", "Profit from the best trade", "results",
       "The single best winner as a share of everything your winners made.",
       "trades", "extreme", _top_win_share),
    _m("avg_day_pnl", "Average day P&L", "time",
       "Average net P&L of a day with trades.",
       "days", "average", _avg_day_pnl, sources=_DAYS_SOURCE),
    _m("green_day_pct", "Green day %", "time",
       "Share of days with trades that ended green.",
       "days", "rate", _profitable_days_pct, sources=_DAYS_SOURCE),
    _m("expectancy_low", "Expectancy, low end", "results",
       "The low end of the range your true average per trade likely sits in (95 in 100).",
       "trades", "average", _expectancy_end(-1)),
    _m("expectancy_high", "Expectancy, high end", "results",
       "The high end of the range your true average per trade likely sits in (95 in 100).",
       "trades", "average", _expectancy_end(1)),
    _m("sim_loss_chance", "Chance of a losing 100 trades", "risk",
       "Replaying your own trades at random: how often the next 100 trades end in a loss.",
       "trades", "rate", _sim(_sim_loss_chance)),
    _m("sim_drawdown", "Drawdown to expect", "risk",
       "Replaying your own trades at random: the drop from a high that a typical 100 trades holds.",
       "trades", "extreme", _sim(_sim_drop_at(0.5))),
    _m("sim_drawdown_bad", "Drawdown in a bad stretch", "risk",
       "Replaying your own trades at random: the drop that only 1 run in 20 goes beyond in 100 trades.",
       "trades", "extreme", _sim(_sim_drop_at(0.95))),
    _m("day_spread", "Day-to-day swing", "risk",
       "How much the net P&L of your trading days varies (standard deviation).",
       "days", "extreme", _day_spread),
    _m("day_sharpe", "Sharpe ratio (per day)", "risk",
       "Average day P&L divided by the day-to-day swing. Per trading day, not annualised.",
       "days", "average", _day_sharpe),
    _m("day_sortino", "Sortino ratio (per day)", "risk",
       "Average day P&L divided by the swing of red days only. Per trading day, not annualised.",
       "days", "average", _day_sortino),
    _m("risk_variation", "Risk variation", "risk",
       "How much your money at risk varies from trade to trade, as a share of its average. "
       "Trades with no stop are left out.",
       "trades", "average", _risk_variation, needs=("risk_dollars",)),
]}
