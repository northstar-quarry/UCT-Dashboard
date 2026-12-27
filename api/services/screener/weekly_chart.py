"""The weekly chart as Screener columns (2026-12-27): the 10-, 30- and 40-week lines, weekly RSI, and what the last
finished weeks did. Everything comes from the ticker's own daily bars, resampled by the site's one weekly resampler
(`rs_columns._weekly` -> `bars_fetch._resample_weekly_iso`), so a week here is the week on the chart.

TWO CLOCKS, AND EACH COLUMN HAS ONE:
  * the LINES and the RSI read the week to date, as a weekly chart draws them: the current week's bar counts, at the
    newest close (`LINE_COLUMNS`; the live tier restates the three distances against the live price);
  * what a week DID (closes in a row, tight closes, volume, where it closed) reads FINISHED weeks only
    (`WEEK_COLUMNS`), so it changes once a week and a Tuesday is never judged as a week.
A value that cannot be worked out is None, never 0. No vendor call, no store: pure functions of the bars.
"""
from __future__ import annotations

from . import rs_columns, technicals

LINE_COLUMNS = ("pct_vs_10wk", "pct_vs_30wk", "pct_vs_40wk", "rsi14_weekly")
WEEK_COLUMNS = ("weeks_up", "weekly_tight_pct", "weekly_vol_ratio", "weekly_close_pos")
COLUMNS = LINE_COLUMNS + WEEK_COLUMNS

#: Two years of sessions: the 40-week line, and a Wilder RSI 14 whose start no longer shows (its first average carries
#: under 0.2% of the weight after 90 weeks).
DAILY_TAIL = 520
#: The closes that must sit close together: three, as in "three weeks tight".
TIGHT_WEEKS = 3
#: The weeks a week's volume is measured against, and the daily bars that hold them (with the week in progress).
VOLUME_WEEKS = 10
VOLUME_TAIL = 70


def weekly_fields(bars) -> dict:
    """The :data:`COLUMNS` for one ticker's daily bars (oldest first), every key present."""
    out = dict.fromkeys(COLUMNS)
    win = list(bars or [])[-DAILY_TAIL:]
    weeks = rs_columns._weekly(win) if win else []
    if not weeks:
        return out
    closes = [w["c"] for w in weeks]
    for key, n in (("pct_vs_10wk", 10), ("pct_vs_30wk", 30), ("pct_vs_40wk", 40)):
        line = technicals._sma(closes, n)
        out[key] = technicals._pct(closes[-1], line) if line else None
    rsi = technicals._rsi(closes)
    out["rsi14_weekly"] = None if rsi is None else round(rsi, 1)

    over = rs_columns._week_over(weeks[-1]["t"], win[-1].get("t"))
    if over is None:                       # the exchange calendar cannot say whether the week is finished
        return out
    done = weeks if over else weeks[:-1]
    if len(done) >= 2:
        up = 0
        for i in range(len(done) - 1, 0, -1):
            if not done[i]["c"] > done[i - 1]["c"]:
                break
            up += 1
        out["weeks_up"] = up
    if len(done) >= TIGHT_WEEKS:
        last = [w["c"] for w in done[-TIGHT_WEEKS:]]
        out["weekly_tight_pct"] = technicals._pct(max(last), min(last))
    if done and done[-1]["h"] > done[-1]["l"]:
        w = done[-1]
        out["weekly_close_pos"] = round((w["c"] - w["l"]) / (w["h"] - w["l"]) * 100, 1)
    out["weekly_vol_ratio"] = _volume_ratio(win, done)
    return out


def _volume_ratio(win, done):
    """The last finished week's AVERAGE DAY against the average day of the ten weeks before it, so a week with a
    holiday is not read as a quiet one. The sessions of a week are counted by the same resampler (volume 1 a day)."""
    if len(done) < VOLUME_WEEKS + 1:
        return None
    days = {w["t"]: w["v"] for w in rs_columns._weekly([{**b, "v": 1} for b in win[-VOLUME_TAIL:]])}
    span = done[-(VOLUME_WEEKS + 1):]
    if any(not w["v"] or not days.get(w["t"]) for w in span):
        return None
    *before, week = span
    usual = sum(w["v"] for w in before) / sum(days[w["t"]] for w in before)
    return round(week["v"] / days[week["t"]] / usual, 2)
