"""THE SPLIT CHECK (2026-12-10): every split the vendor lists is applied to the stored history, by itself, and anything it
cannot apply raises an alert.

WHY. A split is applied by the vendor to its own answers, so rows we stored BEFORE it stay on the old scale until
something rewrites them, and nothing did: the intraday heal only reports, the daily sweep is off by default, the nightly
settle and the reseal skip a ticker with a split. On 2026-12-09, 155 of the 199 tickers that split since 11-01 drew a
wrong-scale bar on some timeframe (SMU: 2.15, then 12.25).

THE PROOF. ⛔ A split is NEVER inferred from a price step: no listed split, nothing happens.
  * the vendor lists the split, and its own adjusted bars carry it (a listed split can still be called off);
  * each stored row before it is compared with the vendor's adjusted bar of the same key: stored / vendor is 1 (already
    right) or a listed factor (on the old scale). At least PROVEN_OF_HELD of the rows the vendor holds, and half of all
    the rows, must be one or the other, in every stretch judged, and so must half of the rows it would CHANGE; otherwise
    the ticker is refused;
  * the few others (a thin after-hours print the vendor does not hold) take the one factor that continues the proven
    rows beside them, and are counted as inferred. More than UNRESOLVED_SHARE left unplaced refuses the ticker.
    BRACKETED (2026-12-23): one whose nearest proven row BEFORE it and nearest proven row AFTER it, each on its own and
    within BRACKET_DAYS, name the same factor counts as proven for the two halves (of all the rows, and of the rows it
    would CHANGE). Once the rows the vendor holds are right, the stray prints it does not hold are ALL that is left to
    change, and a thin ETF has more of them than of the others: those two rules refused such a series every night for
    good (67 intraday series on bars-api, charts that jump by the split's factor and back). PROVEN_OF_HELD stands.
  * THE PRICE RAN ON ACROSS IT (`never_made`): the vendor can list, and adjust for, a split that never happened (LAB's
    2-for-1 of 2026-12-07: 21.19 the day before, 20.34 that day). The vendor's own adjusted closes must not jump by
    anything like the split's factor; a jump part of the way, on a day of real news, is refused too, for a person to look
    at. Before the first trade since the split there is no jump to judge: it is applied, and the evening judges it. What
    was written by then stands (after a wild first day it may be right) and the alert says so, unless the price jumped by
    the split's WHOLE factor (`NOT_MADE`): then the split was not made that day, and what was written for it is put back.
    CALLED OFF after it was applied, and out of the vendor's list: put back too (`take_back_called_off`).
    (IRE's 1-for-30, listed for 2026-12-22 and made on 12-23: the rows rescaled for the 22nd stood, the 22nd itself was
    on the old scale, and on the 23rd /api/bars multiplied them all by 30 once more. 17.77 was drawn as 533.)
  * ALL OF A TICKER OR NOTHING: one timeframe refused and nothing of it is written, or its chart would change scale from
    one timeframe to the next. EXCEPT (2026-12-19, BARS_SPLIT_AUTO_ALONE): a PROVEN daily is not held back by another
    timeframe's refusal. The W/M seam audit of 12-19 (PR #5486's scratch) found 42 thin names with a 2026 split applied in
    one store and missing from the other's D and W; the dry check of that night proved the daily of every one of them but
    AEI, and refused 12 whole: 8 for an intraday 15m / 30m / 60m stretch it could not prove (CBRX, INLF, LEUX, ONDU, SMTK,
    SMU, XNDX; ARCX on bars-api), 4 for a W or M on another basis than its own daily (GMHS, INEO, VIVK; PARA's W and M).
    Holding the daily back keeps every timeframe of such a ticker wrong instead of one. With ALONE on, a ticker whose
    daily is proven (refused: neither D, nor the split, the cap or a write) has every timeframe that IS proven written,
    and the refused ones left as stored, named, the ticker still "refused" (alerted, re-read every pass).
  * A DAILY OLDER THAN THE VENDOR'S (`older`): a company that changed its ticker, or a ticker that was another company's.
    The proof is asked of the days the vendor holds. The days before them take, one by one and backwards, the factor that
    continues the day after; where that breaks (a gap of more than GAP_DAYS, or ODD_RUN days in a row that fit none)
    that day and all before it are left as stored. (2026-12-23) FIRST they are asked of a second source, whose days are
    joined to the vendor's on one proven ratio (`_older_days`): a violent day is no longer taken for a split.
It changes SCALE only (prices / factor, volume x factor), only before the split. No row is added, removed or re-read.
W and M are judged by the repaired daily (periods older than it as a daily older than the vendor's: `older`); what
cannot be repaired is refused BY NAME, never skipped in silence.

WHEN. 20:00 to 04:00 ET only, in two passes: the EVENING (from 20:00; the worker's packs wait for it, `finish_first`) and
the MORNING (from 00:05: the splits of the new day). Every RETRY_S until every ticker is read. A finished one is checked
again for RECHECK_DAYS and once after its month closes, since a late re-read can put old rows back. Never beside the
settle or the night fill. BATCH rows at a time, so the write lock is held briefly. Each tier checks its OWN store:
bars-api (what /api/bars serves) and the worker (what the device packs are built from).

SWITCHES: BARS_SPLIT_AUTO = "0" (default, off) | "dry" (reads, counts, logs; writes nothing) | "1".
BARS_SPLIT_AUTO_ALONE = "dry" (default: the line names what would be written alone, nothing of a refused ticker is) |
"1" (the proven timeframes of a ticker with a proven daily are written) | "0" (all of a ticker or nothing, as before).
It acts only where BARS_SPLIT_AUTO writes ("1").
BARS_SPLIT_ONLY = "SNDK,SMU": only those tickers; empty or unset = all.

BY HAND, on the pod (`python -m api.services.split_auto ...`):
  report                    the last verdict on every ticker, one line each (dry mode's log says the same)
  undo ALL | SYM ...        put back everything it wrote, newest first, and leave those tickers alone from now on
  leave SYM ... | resume SYM ...    mark a ticker to be left alone, or let the check have it again
"""
from __future__ import annotations

import json
import logging
import math
import os
import time
from datetime import date, datetime, timedelta
from typing import Optional, Sequence
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

WINDOW_DAYS = max(1, int(os.environ.get("BARS_SPLIT_AUTO_DAYS", "120")))
RECHECK_DAYS, RECHECK_AGAIN = 5, 33
RECHECK_GAP_S = 12 * 3600.0                   # a ticker read this recently is not read again (the morning after an evening)
MAX_ROWS = max(1, int(os.environ.get("BARS_SPLIT_AUTO_MAX_ROWS", "3000000")))     # rows rescaled per pass
BATCH, PAUSE_S = 2000, 0.05                   # rows per write transaction, and the rest between two
RETRY_S = 1800.0
BREAKER = 10
PACK_WAIT_S = 1500.0
#: a stored close over the vendor's is a factor, to this much
TOL = 0.02
#: ...and to this much in a COARSE stretch (`_intraday_plan`), where the factors are at least COARSE_APART times apart
COARSE, COARSE_APART = 0.15, 1.5
PROVEN_OF_HELD, PROVEN_OF_ALL = 0.75, 0.5
#: continuity with the proven rows beside it: the best factor within this log distance, and this much better than the next
NEAR, CLEAR = 0.35, 0.2
UNRESOLVED_SHARE = 0.01
#: a move is a split's factor, for `_steps`, to this much of its log
STEP_TOL = 0.1
#: how far, in days, the proven rows on the two sides of a guessed one may be and still prove it (`_bracketed`)
BRACKET_DAYS = 7
#: a ticker still wrong for the same reason is named again after this many days, not every night
TELL_AGAIN_DAYS = 7
#: how far back the last day before a split is looked for: a company is often HALTED for the two weeks before its reverse
#: split. At 12 days AZTR (13 days), DDC (14) and ITP (13) were refused every night, "the vendor has no bar before its
#: split", and their dailies stayed 8 to 40x too low in the store (2026-12-23). Also:
#: the days older than the vendor's: where their chain back from its first day breaks, and how far a day may be from the
#: day after it where no other factor comes within as much again (an 8-for-1 is never a day's move; a 2-for-1 can be)
GAP_DAYS, ODD_RUN, WILD = 45, 5, 1.0
INTRADAY = ("1", "5", "15", "30", "60")
#: how far, in log, a price of a bar may be outside its own day's range (`_mixed`: hours outside the session count too)
MIXED_ROOM = 0.25
#: calendar days of one vendor read, about one 50k-row page
_SPAN = {"1": 25, "5": 120, "15": 360}
_FILE = "split_auto.json"
_DDL = ("CREATE TABLE IF NOT EXISTS split_auto_log (at_ms INTEGER NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
        "rows INTEGER NOT NULL, undone REAL, PRIMARY KEY (at_ms, ticker, tf)) WITHOUT ROWID",
        "CREATE TABLE IF NOT EXISTS split_auto_leave (ticker TEXT PRIMARY KEY, at REAL NOT NULL) WITHOUT ROWID")
_status: dict = {"running": False, "loop": False, "ended": None}


class NotYet(RuntimeError):
    """The vendor lists the split and its own bars do not carry it yet."""


class OutOfTime(RuntimeError):
    """The night ended, or the settle began, between two batches."""


def mode() -> str:
    """"off" | "dry" | "on"."""
    v = os.environ.get("BARS_SPLIT_AUTO", "0").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "dry" if v == "dry" else "off"


def _norm(sym: str) -> str:
    return sym.strip().upper().replace(".", "-")


def alone() -> str:
    """BARS_SPLIT_AUTO_ALONE: "off" | "dry" (default) | "on". May a proven daily be written while another timeframe of
    its ticker is refused?"""
    v = os.environ.get("BARS_SPLIT_AUTO_ALONE", "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


#: refusals that leave nothing to write alone: a split not to be believed, tonight's cap, a failed write (a refused or
#: absent daily is `check`'s `proven_daily`)
_NEVER_ALONE = ("split", "all", "write")


def only() -> set:
    """The tickers BARS_SPLIT_ONLY names; empty = every ticker."""
    return {_norm(s) for s in os.environ.get("BARS_SPLIT_ONLY", "").replace(",", " ").split()}


# ---- the vendor's facts ------------------------------------------------------------------------------------------

def listed(today: date) -> dict:
    """{ticker: newest split date} of every price split the vendor lists over WINDOW_DAYS to `today`. RAISES unless the
    whole answer came: an unread list is never "no split"."""
    from api.services import reference_corp_actions as rca
    out: dict = {}
    lo = today - timedelta(days=WINDOW_DAYS)
    while lo <= today:
        hi = min(today, lo + timedelta(days=89))
        for r in rca.fetch_confirmed_splits_strict(lo.isoformat(), hi.isoformat(), timeout=20.0):
            d = str(r["execution_date"])[:10]
            if _price_split(r) and d > out.get(r["ticker"], ""):
                out[r["ticker"]] = d
        lo = hi + timedelta(days=1)
    return out


def _ratio(r: dict) -> float:
    try:
        x = float(r["split_to"]) / float(r["split_from"])
        return x if x > 0 and math.isfinite(x) else 1.0
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return 1.0


def _price_split(r: dict) -> bool:
    """Large enough to be told from an ordinary price difference (a 5% stock dividend is not)."""
    from api.services import bars_sanitize
    return bars_sanitize.adjudicable(_ratio(r))


def _events(sym: str, today: date) -> list:
    """[(date, ratio)] of every price split of `sym` the vendor lists up to `today`, oldest first."""
    from api.services import bars_fetch
    from api.services import reference_corp_actions as rca
    rows = rca.fetch_ticker_splits(bars_fetch.to_polygon_symbol(sym), lte=today.isoformat())
    return sorted({(r["execution_date"], _ratio(r)) for r in rows if _price_split(r)})


def _take() -> None:
    from api.services import reseal_backfill
    reseal_backfill._take()


def _daily(sym: str, frm: str, to: str, adjusted: bool = True) -> dict:
    """{YYYYMMDD: close} from the vendor's daily bars. RAISES on a failed page."""
    from api.services import bars_fetch
    cli = bars_fetch._get_client()
    url = (f"{bars_fetch._REST_BASE}/v2/aggs/ticker/{bars_fetch.to_polygon_symbol(sym)}/range/1/day/{frm}/{to}"
           f"?adjusted={'true' if adjusted else 'false'}&sort=asc&limit=50000&apiKey={cli._api_key}")
    out: dict = {}
    for _ in range(5):
        _take()
        data = cli._get(url)
        for b in data.get("results") or []:
            if b.get("c"):
                out[int(datetime.fromtimestamp(int(b["t"]) / 1000 + 43200, _ET).strftime("%Y%m%d"))] = float(b["c"])
        nxt = data.get("next_url")
        if not nxt:
            return out
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={cli._api_key}"
    raise RuntimeError("the vendor's daily answer is longer than five pages")


def _minutes(sym: str, tf: str, frm: str, to: str) -> list:
    """The vendor's adjusted `tf` bars of [frm, to] (tf 1, 5 or 15). RAISES on a failed page."""
    from api.services import bars_fetch
    _take()
    return bars_fetch._fetch_intraday_range(sym, tf, frm, to, raise_errors=True)


def _iso(ymd: int) -> str:
    s = str(int(ymd))
    return f"{s[:4]}-{s[4:6]}-{s[6:8]}"


def require_applied(sym: str, events: Sequence, today: date) -> None:
    """The vendor's ADJUSTED bars carry its newest split: just before it, unadjusted / adjusted is the split's ratio.
    Raises NotYet while they do not. Asked only of a split of the last few days."""
    ex, ratio = date.fromisoformat(events[-1][0]), events[-1][1]
    if (today - ex).days > 4:
        return
    frm, to = (ex - timedelta(days=GAP_DAYS)).isoformat(), (ex - timedelta(days=1)).isoformat()
    raw, adj = _daily(sym, frm, to, False), _daily(sym, frm, to, True)
    both = sorted(set(raw) & set(adj))
    if not both or abs(raw[both[-1]] / adj[both[-1]] / ratio - 1.0) > TOL:
        raise NotYet(f"{sym}: the vendor's bars do not carry its split of {ex} yet")


#: The vendor's adjusted close on a split's day over the one before it, in logs, as a share of the split's own ratio: 0 =
#: the price ran on, 1 = the split was never made, -1 = it was adjusted for twice. (The 405 splits of 2026-08-12 to
#: 12-10: 389 within 0.2; -0.34 to 0.37 the real ones on wild days; beyond: LAB 0.94, GCTK -1.0, and NXTC, ENVX, SMX.)
RAN_ON = (-0.6, 0.4)

#: ... and this near 1 there is no doubt: not made that day (called off, or put off). Asked only of a factor of NOT_MADE_BY
#: or more: a small one (a 10% stock dividend) is an ordinary day's move.
NOT_MADE = (0.85, 1.15)
NOT_MADE_BY = 1.8


def never_made(sym: str, events: Sequence, today: date) -> Optional[tuple]:
    """(date, why, whether that is beyond doubt) of a split of `sym` in the window that is not to be believed, or None.
    One vendor read."""
    first = (today - timedelta(days=WINDOW_DAYS)).isoformat()
    recent = [e for e in events if e[0] >= first]
    if not recent:
        return None
    close = _daily(sym, (date.fromisoformat(recent[0][0]) - timedelta(days=GAP_DAYS)).isoformat(), today.isoformat())
    for ex, ratio in recent:
        k = int(ex.replace("-", ""))
        before, after = [d for d in close if d < k], [d for d in close if d >= k]
        if not after:
            continue                                       # not traded since: there is nothing to judge yet
        if not before:
            return ex, f"the vendor has no bar before its split of {ex}", False
        a, b = close[max(before)], close[min(after)]
        share = math.log(b / a) / math.log(ratio)
        if not RAN_ON[0] <= share <= RAN_ON[1]:
            sure = NOT_MADE[0] <= share <= NOT_MADE[1] and abs(math.log(ratio)) >= math.log(NOT_MADE_BY)
            return ex, f"the split of {ex} (x{ratio:g}): the vendor's own adjusted closes go from {a:g} to {b:g} across it", sure
    return None


# ---- the judgement -----------------------------------------------------------------------------------------------

def _continues(close: float, ref: float, cands: Sequence) -> Optional[float]:
    """The one factor of `cands` that puts `close` beside the price `ref` (today's scale), or None: too far, or two do."""
    d = sorted((abs(math.log(close / f / ref)), f) for f in cands)
    return d[0][1] if d[0][0] <= NEAR and (len(d) == 1 or d[1][0] - d[0][0] >= CLEAR) else None


def _bracketed(rows: Sequence, out: Sequence, seen: set, cands: Sequence, todo: Sequence) -> int:
    """How many of the rows `todo` have the factor given them (`out`) named by BOTH the nearest proven row (`seen`)
    before them and the nearest one after, each on its own, neither more than BRACKET_DAYS away."""
    want, sides = set(todo), {i: 0 for i in todo}
    for order in (range(len(rows)), range(len(rows) - 1, -1, -1)):
        at = None
        for i in order:
            if i in seen:
                at = i
            elif i in want and at is not None:
                far = abs((date.fromisoformat(rows[i][0]) - date.fromisoformat(rows[at][0])).days)
                if far <= BRACKET_DAYS and _continues(rows[i][2], rows[at][2] / out[at], cands[i]) == out[i]:
                    sides[i] += 1
    return sum(1 for n in sides.values() if n == 2)


def judge(rows: Sequence, vendor: dict, events: Sequence, tol: float = TOL) -> tuple:
    """([factor of each row], rows the vendor proved, rows inferred). `rows` = [(session iso, key, close)], oldest first;
    `vendor` = {key: adjusted close}. Raises ValueError when the proof is not good enough to write anything."""
    from api.services import split_heal_rows as shr
    n = len(rows)
    cands = []
    memo: dict = {}
    for s, _k, _c in rows:
        if s not in memo:
            memo[s] = sorted({float(f"{f:.10g}") for f in shr.candidates(s, events)})
        cands.append(memo[s])
    out: list = [None] * n
    held = 0
    for i, (_s, k, c) in enumerate(rows):
        if cands[i] == [1.0]:
            out[i] = 1.0
            continue
        v = vendor.get(k)
        held += 1 if v else 0
        hit = [f for f in cands[i] if abs(c / v / f - 1.0) <= tol] if v else []
        if len(hit) == 1:
            out[i] = hit[0]
    old = [i for i in range(n) if cands[i] != [1.0]]
    if not old:
        return out, 0, 0
    seen = {i for i in old if out[i] is not None}
    proven = len(seen)
    weak = (f"{proven} of the {held} rows the vendor holds agree, of {len(old)} stored "
            f"({rows[old[0]][0]}..{rows[old[-1]][0]})")
    if not proven or proven < PROVEN_OF_HELD * held:
        raise ValueError(weak)

    def settle(order, step):
        for i in order:
            j = i + step
            if out[i] is not None or not 0 <= j < n or out[j] is None:
                continue
            out[i] = _continues(rows[i][2], rows[j][2] / out[j], cands[i])
    settle(range(n), -1)                                  # from the proven row before it, then from the one after
    settle(range(n - 1, -1, -1), 1)
    left = [i for i in old if out[i] is None]
    if proven < PROVEN_OF_ALL * len(old):                 # (fewer than half are the vendor's: a thin name)
        beside = _bracketed(rows, out, seen, cands, [i for i in old if i not in seen and out[i] is not None])
        if proven + beside < PROVEN_OF_ALL * len(old):
            raise ValueError(weak)
    if len(left) > max(2, UNRESOLVED_SHARE * len(old)):
        raise ValueError(f"{len(left)} of {len(old)} rows could not be placed ({rows[left[0]][0]}..{rows[left[-1]][0]})")
    for i in left:                                        # a stray few: the factor of the row before, else as stored
        out[i] = out[i - 1] if i and out[i - 1] in cands[i] else 1.0
    changed = [i for i in old if out[i] != 1.0]
    sure = sum(1 for i in changed if i in seen)
    if sure < PROVEN_OF_ALL * len(changed):
        sure += _bracketed(rows, out, seen, cands, [i for i in changed if i not in seen])
    if sure < PROVEN_OF_ALL * len(changed):
        raise ValueError(f"{sure} of the {len(changed)} rows it would change are proven "
                         f"({rows[changed[0]][0]}..{rows[changed[-1]][0]})")
    return out, proven, len(old) - proven


def older(rows: Sequence, after: tuple, events: Sequence, wide_only: bool = False) -> list:
    """[the factor of each row] of the `rows` [(session iso, key, close)] (oldest first) older than the vendor's first, the
    row `after` them being (session iso, close, factor): see "A DAILY OLDER THAN THE VENDOR'S". 1.0 = left as stored.

    `wide_only` (W and M, review of #4756): a step is taken only under the wide-move rule (the best factor within WILD
    and the next at least WILD further), and the first row that is not ends the chain, it and all before it left as
    stored (no stray row takes the period after's factor). A month moves far more than a day: one real -50% month makes
    a wrong 2-for-1 fit as well as the right 1.0 does."""
    from api.services import split_heal_rows as shr
    out = [1.0] * len(rows)
    day, ref, last = date.fromisoformat(after[0]), after[1] / after[2], after[2]
    odd = 0
    for i in range(len(rows) - 1, -1, -1):
        s, _k, c = rows[i]
        if (day - date.fromisoformat(s)).days > GAP_DAYS:
            break
        day = date.fromisoformat(s)
        d = sorted((abs(math.log(c / f / ref)), f) for f in {float(f"{f:.10g}") for f in shr.candidates(s, events)})
        apart = d[1][0] - d[0][0]                          # (always two: these days are before a split)
        wide = d[0][0] <= WILD <= apart
        if odd and d[0][1] != last and not _stepped([r[2] for r in rows[i:i + odd + 1]] + [
                rows[i + odd + 1][2] if i + odd + 1 < len(rows) else after[1]], d[0][1] / last):
            wide = False                                   # days apart, and no day of them moved by it: one more odd one
        elif not wide_only and d[0][0] <= NEAR and apart >= CLEAR:
            wide = True
        if wide:
            out[i] = last = d[0][1]
            ref, odd = c / last, 0
            continue
        if wide_only:
            break
        odd += 1
        if odd >= ODD_RUN:
            out[i:i + odd] = [1.0] * odd                   # this one and the odd ones after it
            break
        out[i] = last                                      # a stray one: the day after's
    return out


def _stepped(closes: Sequence, change: float) -> bool:
    """Whether one day of the consecutive `closes` moves by about `change`: nearer to it, in log, than to no move.

    ⛔ WHY (2026-12-24). `older` measures a day against the last one it placed, and passes over up to ODD_RUN days that fit
    nothing. BRTX fell 184, 56, 40, 24 over 2020-08-07..04: real days, the first two "odd", and 24 against 184 (days
    apart) fitted its 1-for-20 of 2026. 148 days of a right daily were multiplied by 20 on both servers."""
    want = math.log(change)
    moves = [math.log(a / b) for a, b in zip(closes, closes[1:]) if a > 0 and b > 0]
    return any(abs(m - want) < abs(m) for m in moves)


def _far_apart(rows: Sequence, events: Sequence) -> bool:
    """Every two factors a row of `rows` could be on are COARSE_APART times apart: COARSE cannot take one for another."""
    from api.services import split_heal_rows as shr
    for s in {r[0] for r in rows}:
        c = sorted({float(f"{f:.10g}") for f in shr.candidates(s, events)})
        if any(b / a < COARSE_APART for a, b in zip(c, c[1:])):
            return False
    return True


def spans(rows: Sequence, factors: Sequence) -> list:
    """[(first key, last key + 1, factor, rows)] of the runs of rows on an old scale, at most BATCH rows each."""
    out: list = []
    running = False
    for (_s, k, _c), f in zip(rows, factors):
        if abs(f - 1.0) < 1e-9:
            running = False
        elif running and out[-1][2] == f and out[-1][3] < BATCH:
            out[-1][1], out[-1][3] = k + 1, out[-1][3] + 1
        else:
            out.append([k, k + 1, f, 1])
            running = True
    return [tuple(x) for x in out]


def batches(runs: Sequence) -> list:
    """`spans` grouped into writes of at most BATCH rows."""
    out: list = []
    held = 0
    for r in runs:
        if not out or held + r[3] > BATCH:
            out.append([])
            held = 0
        out[-1].append(r[:3])
        held += r[3]
    return out


class _Facts:
    """What the check found in one series, for the log: how many rows, from when to when, and the bar at the boundary."""

    def __init__(self):
        self.rows = self.proven = self.inferred = 0
        self.first = self.last = self.old = self.new = self.next = None

    def found(self, day: str, old: float, new: float) -> None:
        self.rows += 1
        self.first = self.first or day
        self.last, self.old, self.new = day, old, new

    def add(self, rows, factors, proven, inferred) -> None:
        self.proven += proven
        self.inferred += inferred
        for (s, _k, c), f in zip(rows, factors):
            if abs(f - 1.0) >= 1e-9:
                self.found(s, c, c / f)

    def text(self) -> str:
        after = "nothing stored after it" if self.next is None else f"then {self.next:.6g}"
        return (f"{self.rows} rows {self.first}..{self.last}, the last {self.old:.6g} -> {self.new:.6g} ({after}), "
                f"{self.proven} proven {self.inferred} inferred")


# ---- one ticker --------------------------------------------------------------------------------------------------

class _Vendor:
    """One ticker's vendor bars before its split, read once (a series raced by a write is judged again for free)."""

    def __init__(self, sym: str, ex: str):
        self.sym, self.ex = sym, ex
        self._base, self._m = None, {}

    def closes(self, tf: str, bucket: int) -> dict:
        """{bar start: close} of `tf` over the `bucket`-th read of its series."""
        from api.services import bars_fetch
        base = tf if tf in ("1", "5") else "15"
        if base != self._base:
            self._base, self._m = base, {}                 # (one timeframe's bars held at a time)
        if bucket not in self._m:
            span = _SPAN[base]
            to = min(date.fromordinal((bucket + 1) * span - 1), date.fromisoformat(self.ex) - timedelta(days=1))
            got = _minutes(self.sym, base, date.fromordinal(bucket * span).isoformat(), to.isoformat())
            self._m[bucket] = {t: {int(b["t"]): float(b["c"]) for b in (
                got if t == base else bars_fetch._resample_derived(t, got)) if b.get("c")}
                for t in ((base,) if base != "15" else ("15", "30", "60"))}
        return self._m[bucket][tf]


def _session(ts: int) -> str:
    return datetime.fromtimestamp(int(ts), _ET).date().isoformat()


def _intraday_plan(sym: str, tf: str, events: Sequence, vendor: _Vendor) -> tuple:
    """(the series' rev when read, its spans, its _Facts).

    A COARSE STRETCH (2026-12-23). The oldest rows of a series can come from another source (whole cents, no volume, a few
    percent beside the vendor's bar of the same minute). At TOL they prove nothing, and that one stretch refused the whole
    series every night: INVZ's 1m (26% of the rows of its first stretch within 2%, 90% within 15%) and MDXH's 5m stood 20x
    too low for good. A stretch refused at TOL is judged once more at COARSE, by the same rules, and ONLY where the factors
    are so far apart that COARSE cannot take one for another and the stretch right AFTER it is proven at TOL."""
    from api.services import bars_sqlite
    rev = int(bars_sqlite.series_meta(sym, tf)["rev"])
    cut = datetime.fromisoformat(events[-1][0]).replace(tzinfo=_ET).timestamp()
    span = _SPAN[tf if tf in ("1", "5") else "15"]
    out: list = []
    window: list = []
    facts = _Facts()
    at, memo = None, {}

    refused: list = []                                    # the stretch just refused at TOL: (rows, vendor's, why)

    def flush() -> None:
        held = vendor.closes(tf, at)
        try:
            got = [(window, judge(window, held, events))]
        except ValueError as e:
            if refused or not _far_apart(window, events):
                raise refused[0][2] if refused else e
            refused.append((window, held, e))
            return
        if refused:
            old, theirs, why = refused.pop()
            try:
                got.insert(0, (old, judge(old, theirs, events, COARSE)))
            except ValueError:
                raise why from None
        for w, (f, proven, inferred) in got:
            out.extend(spans(w, f))
            facts.add(w, f, proven, inferred)
    for ts, c in bars_sqlite.iter_ts_close(sym, tf):
        if not c or c <= 0:
            continue
        if ts >= cut:
            facts.next = float(c)
            break
        day = memo.get(int(ts) // 3600) or memo.setdefault(int(ts) // 3600, _session(ts))
        b = date.fromisoformat(day).toordinal() // span
        if at is not None and b != at:
            flush()
            window = []
        at = b
        window.append((day, int(ts), float(c)))
    if window:
        flush()
    if refused:
        raise refused[0][2]
    return rev, out, facts


def _rows_of(sym: str, tf: str) -> list:
    from api.services import bars_split_repair as bsr
    return [b for b in bsr._read_series(sym, tf) if b["c"] and b["c"] > 0]


def _scaled(rows: list, factors: Sequence) -> list:
    from api.services import bars_sanitize
    return [bars_sanitize.scale_bar(dict(b), f) for b, f in zip(rows, factors) if abs(f - 1.0) >= 1e-9]


def _second_source(sym: str, before: int) -> dict:
    """{YYYYMMDD: close} of `sym`'s days older than the vendor's first (`before`), on the vendor's scale: the app's own
    deep history, where the second source joins the vendor's on ONE proven ratio (`bars_fetch._yf_join_factor`). Its
    `AddOnlyBar`s are not taken: an unproven join, or days older than a split it misses (`bars_fetch._miss_a_split`).
    {} when there is none or it cannot be read: `older` judges alone."""
    from api.services import bars_fetch, bars_sqlite
    try:
        _take()
        full = bars_fetch._fetch_daily(sym, 12500, deep=True)
        return {k: float(b["c"]) for b in full for k in [int(str(b["t"]).replace("-", ""))]
                if k < before and b.get("c") and not isinstance(b, bars_sqlite.AddOnlyBar)}
    except Exception as e:  # noqa: BLE001 - a second opinion: without it the check is what it was
        _log.info("[split-auto] %s: no second source for its older days: %s", sym, type(e).__name__)
        return {}


def _older_days(sym: str, rows: Sequence, after: tuple, events: Sequence) -> tuple:
    """([the factor of each day older than the vendor's first], how many of them are proven).

    BY A SECOND SOURCE (2026-12-23). `older` alone goes back day by day and cannot tell a violent day from a split: at
    OPNW's -73% of 2010-05-21, ZNB's -68% of 2025-08-13 and eight more it stopped, and everything before that day was
    left on the old scale under a daily written as repaired: a jump by the split's factor in the middle of the chart, and
    a right W or M refused night after night for not agreeing with it. The second source holds those very days, on the
    vendor's scale: they are judged by it exactly as the others are by the vendor. Not proven by it, or older than what
    it holds whole: `older`, as before."""
    theirs = _second_source(sym, rows[-1][1] + 1)
    n = next((i for i, r in enumerate(rows) if r[1] in theirs), len(rows))
    if n < len(rows):
        try:
            f, proven, _inferred = judge(rows[n:], theirs, events)
            return older(rows[:n], (rows[n][0], rows[n][2], f[0]), events) + f, proven
        except ValueError as e:
            _log.info("[split-auto] %s: the second source does not prove its older days: %s", sym, e)
    return older(rows, after, events), 0


def _daily_plan(sym: str, events: Sequence) -> tuple:
    """(the D rows to rewrite, the _Facts, the whole D series once they are)."""
    ex = int(events[-1][0].replace("-", ""))
    stored = _rows_of(sym, "D")
    old = [b for b in stored if int(b["t"]) < ex]
    facts = _Facts()
    if not old:
        return [], facts, stored
    if len(old) < len(stored):
        facts.next = float(stored[len(old)]["c"])
    rows = [(_iso(b["t"]), int(b["t"]), float(b["c"])) for b in old]
    vendor = _daily(sym, rows[0][0], rows[-1][0])
    if not any(r[1] in vendor for r in rows) and _runs_on(rows, stored[len(old):], events):
        return [], facts, stored
    n = next((i for i, r in enumerate(rows) if r[1] in vendor), 0)      # the vendor's first day of ours
    f, proven, inferred = judge(rows[n:], vendor, events)
    if n:
        early, sure = _older_days(sym, rows[:n], (rows[n][0], rows[n][2], f[0]), events)
        proven, inferred = proven + sure, inferred + n - sure
        f = early + f
    facts.add(rows, f, proven, inferred)
    fixed = _scaled(old, f)
    by = {int(b["t"]): b for b in fixed}
    return fixed, facts, [by.get(int(b["t"]), b) for b in stored]


def _runs_on(rows: Sequence, after: Sequence, events: Sequence) -> bool:
    """A daily the vendor holds no day of before the split (a mutual fund: its days come from another provider) that is
    on today's scale already: from the first stored day after the split back, every close continues the next at factor
    1.0 and at no other. Nothing of it is changed; it is what its W and M are judged by. A step anywhere: no."""
    if not rows or not after:
        return False
    ref, day = float(after[0]["c"]), date.fromisoformat(_iso(after[0]["t"]))
    from api.services import split_heal_rows as shr
    for s, _k, c in reversed(rows):
        cands = {float(f"{f:.10g}") for f in shr.candidates(s, events)}
        if (day - date.fromisoformat(s)).days > BRACKET_DAYS or _continues(c, ref, cands) != 1.0:
            return False
        ref, day = c, date.fromisoformat(s)
    return True


def _period_plan(sym: str, tf: str, events: Sequence, days: list) -> tuple:
    """(the W or M rows to rewrite, the _Facts, what could not be repaired or None), judged against the repaired daily:
    a period that ended before the split by its own last daily close (one older than the daily by the periods beside it);
    the one the split falls in, whose high and low can be on two scales, rebuilt from the daily, ended or not."""
    from api.services import bars_fetch
    ex = int(events[-1][0].replace("-", ""))
    stored = _rows_of(sym, tf)
    ended = {int(b["t"]): bars_fetch._wm_period_end_ymd(tf, int(b["t"])) for b in stored}
    old = [b for b in stored if ended[int(b["t"])] < ex]
    facts = _Facts()
    if len(old) < len(stored):
        facts.next = float(stored[len(old)]["c"])
    out: list = []
    if old:
        close = {bars_fetch._wm_key_of(tf, int(b["t"])): float(b["c"]) for b in days}
        rows = [(_iso(ended[int(b["t"])]), int(b["t"]), float(b["c"])) for b in old]
        # (review of #4743) periods OLDER than the daily, as a daily older than the vendor's: judged on the periods the
        # daily holds, the ones before take the factor that continues them (`older`). SMU's 4 monthly rows of
        # 2003-09..12 kept the whole ticker refused.
        n = next((i for i, r in enumerate(rows) if r[1] in close), 0)
        f, proven, inferred = judge(rows[n:], close, events)
        if n:
            f = older(rows[:n], (rows[n][0], rows[n][2], f[0]), events, wide_only=True) + list(f)
            inferred += n
        facts.add(rows, f, proven, inferred)
        out = _scaled(old, f)
    short = None
    for b in stored:
        k = int(b["t"])
        start = bars_fetch._wm_period_start(tf, k)
        if not start < ex <= ended[k]:
            continue
        own, last = [x for x in days if start <= int(x["t"]) <= ended[k]], int(days[-1]["t"])
        new = _period_bar(sym, tf, k, own, last) or _thin_period_bar(sym, tf, k, own, start, min(ended[k], last))
        if new is None:
            short = f"{_iso(k)}, the period of the split: the daily does not hold all of it"
        elif any(abs(float(b[x]) / float(new[x]) - 1.0) > 0.1 for x in "ohlc"):
            out.append(new)
            facts.found(_iso(k), float(b["o"]), float(new["o"]))
    return out, facts, short


def _period_bar(sym: str, tf: str, k: int, own: list, last: int) -> Optional[dict]:
    """The W or M bar `k` its daily rows `own` make, or None: the daily (to `last`) lacks a session of it."""
    from api.services import bars_fetch
    if not own or not bars_fetch._wm_period_rows_complete(tf, k, [(int(b["t"]),) for b in own], last):
        return None
    return _made_of(sym, tf, k, own)


def _thin_period_bar(sym: str, tf: str, k: int, own: list, start: int, end: int) -> Optional[dict]:
    """The same for a ticker that did not trade every session of it (a fund, a thin name): complete when the daily holds
    every day of `start`..`end` that the VENDOR has a bar for, and it has one."""
    if not own:
        return None
    held = {d for d in _daily(sym, _iso(start), _iso(end)) if start <= d <= end}
    return _made_of(sym, tf, k, own) if held and held <= {int(b["t"]) for b in own} else None


def _made_of(sym: str, tf: str, k: int, own: list) -> Optional[dict]:
    """The W or M bar `k` of the daily rows `own`."""
    from api.services import bars_fetch
    iso = [{"t": _iso(b["t"]), **{x: b[x] for x in "ohlc"}, "v": b["v"] or 0} for b in own]
    made = (bars_fetch._resample_weekly_iso if tf == "W" else bars_fetch._resample_monthly_iso)(iso, sym)
    return next(({"t": k, **{x: float(p[x]) for x in "ohlc"}, "v": int(p["v"] or 0)} for p in made
                 if int(p["t"].replace("-", "")) == k), None)


def _steps(sym: str, tf: str, events: Sequence, since: str) -> int:
    """How many times the stored `tf` moves, from one close to the next, by the factor of a split since `since`: the jump
    a member sees. (It repairs nothing: it says which of the refused tickers DRAW a wrong scale, for the alert.)"""
    from api.services import bars_sqlite
    want = [abs(math.log(r)) for d, r in events if d >= since]
    closes = bars_sqlite.iter_ts_close(sym, tf) if tf in INTRADAY else ((b["t"], b["c"]) for b in _rows_of(sym, tf))
    n, last = 0, None
    for _t, c in closes:
        if not c or c <= 0:
            continue
        if last is not None:
            move = abs(math.log(c / last))
            n += any(abs(move - w) <= STEP_TOL * max(1.0, w) for w in want)
        last = c
    return n


def _mixed(sym: str, tf: str, events: Sequence, days: dict) -> list:
    """The bars of one intraday series that are on TWO scales inside, as the vendor has them.

    ⛔ WHY (2026-12-23). A 30m or 60m bar made of smaller bars while only some of those were converted opens on one scale
    and closes on the other (BOLD 12-21 19:45: 0.4112, 12.54, 0.411, 12.54). The check judges closes, so it moved such a
    bar whole or called it right: 1,200 bars of 49 tickers on the chart server showed a wick to a tenth of the price.
    A bar is one when its close is in its own day's range (`days`, the proven daily) and another of its prices is not,
    but would be on a listed split's factor; and it is replaced only by a vendor's bar of that minute with the SAME CLOSE
    whose every price is in the range. A real spike is the vendor's too, and stays."""
    from api.services import bars_fetch, bars_sqlite
    wide = [f for f in {r for _d, r in events} | {math.prod(r for _d, r in events[i:]) for i in range(len(events))}
            if abs(math.log(f)) > MIXED_ROOM * 1.5]
    if not wide:
        return []
    ex = date.fromisoformat(events[-1][0])
    lo, hi = (datetime(d.year, d.month, d.day, tzinfo=_ET).timestamp()
              for d in (ex - timedelta(days=WINDOW_DAYS), ex + timedelta(days=1)))

    def within(p: float, day: dict) -> bool:
        return math.log(day["l"]) - MIXED_ROOM <= math.log(p) <= math.log(day["h"]) + MIXED_ROOM
    found: dict = {}
    for ts, *px, _v in bars_sqlite._conn().execute(
            "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? AND l>0 AND h>l*1.25",
            (sym.upper(), tf, int(lo), int(hi))).fetchall():
        day = days.get(_session(ts))
        if day and within(px[3], day):
            off = [p for p in px[:3] if not within(p, day)]
            if off and all(any(within(p * f, day) or within(p / f, day) for f in wide) for p in off):
                found[int(ts)] = (_session(ts), px[3])
    base = tf if tf in ("1", "5") else "15"
    out, left = [], sorted({d for d, _c in found.values()})
    while left:
        end = (date.fromisoformat(left[0]) + timedelta(days=_SPAN[base])).isoformat()
        some, left = [d for d in left if d < end], [d for d in left if d >= end]
        got = _minutes(sym, base, some[0], some[-1])
        for b in got if tf == base else bars_fetch._resample_derived(tf, got) if got else ():
            day, close = found.get(int(b["t"]), (None, None))
            if day and abs(float(b["c"]) / close - 1.0) <= TOL and all(within(float(b[k]), days[day]) for k in "ohl"):
                out.append(b)
    return out


def _unmix(sym: str, today: date, res: dict, *, write: bool, stop=None) -> None:
    """`_mixed` over every intraday series of a ticker whose daily is proven, after its rows were put on one scale."""
    from api.services import bars_sqlite
    from api.services import intraday_split_heal as ish
    events = _events(sym, today)
    if not events or any(x in res["refused"] for x in ("D", *_NEVER_ALONE)) or (res["refused"] and alone() != "on"):
        return
    days = {_iso(b["t"]): b for b in _rows_of(sym, "D") if b["l"] and b["l"] > 0}
    for tf in (x for x in INTRADAY if x not in res["refused"]):
        for _attempt in range(4):
            rev = int(bars_sqlite.series_meta(sym, tf)["rev"])
            rows = _mixed(sym, tf, events, days)
            if not rows:
                break
            if write and stop is not None and stop():
                raise OutOfTime(sym)
            got = {"status": "applied"} if not write else bars_sqlite.apply_split_basis(
                sym, {tf: {"rev": rev, "adj_events": None, "rows": rows}})["by_tf"][tf]
            if got["status"] != "applied":
                continue                                   # a bar landed meanwhile: judged again
            if write:
                _logged(sym, tf, got["at_ms"], got["rows"])
                ish._invalidate_served_caches(sym, [tf])
            res["rows"][tf] = res["rows"].get(tf, 0) + len(rows)
            said = f"{len(rows)} bars held two scales, now the vendor's"
            res["facts"][tf] = f"{res['facts'][tf]}; {said}" if tf in res["facts"] else said
            break


def check(sym: str, today: date, *, write: bool, room: int = MAX_ROWS, stop=None) -> dict:
    """`_check`, then `_unmix`, and for a refused ticker "steps": {tf: how many times it still moves by a split's factor}."""
    res = _check(sym, today, write=write, room=room, stop=stop)
    _unmix(sym, today, res, write=write, stop=stop)
    if res["refused"]:
        held = [tf for tf in ("D", "W", "M") + INTRADAY
                if tf in res["refused"] or any(x in res["refused"] for x in _NEVER_ALONE)]
        since, events = (today - timedelta(days=WINDOW_DAYS)).isoformat(), _events(sym, today)
        res["steps"] = {tf: n for tf in held if (n := _steps(sym, tf, events, since))}
    return res


def _check(sym: str, today: date, *, write: bool, room: int = MAX_ROWS, stop=None) -> dict:
    """One ticker: {"rows": {tf: rows on the old scale}, "refused": {tf: why}, "facts": {tf: in words}, "split": [[date,
    ratio]]}. With `write` they are rescaled, unless any timeframe is refused: all of a ticker or nothing. `stop()` is
    asked before the first write; true raises OutOfTime (a ticker begun is finished)."""
    from api.services import bars_sqlite
    from api.services import intraday_split_heal as ish
    res: dict = {"rows": {}, "refused": {}, "facts": {}, "split": []}
    events = _events(sym, today)
    if not events:
        return res
    res["split"] = [[d, float(f"{r:.6g}")] for d, r in events if d >= (today - timedelta(days=WINDOW_DAYS)).isoformat()]
    require_applied(sym, events, today)
    wrong = never_made(sym, events, today)
    if wrong:
        res["refused"]["split"] = wrong[1]
        stands = _written(sym, wrong[0])
        if stands and wrong[2] and write and not (stop is not None and stop()):
            got = _put_back(_log_rows(sym, wrong[0]))      # (not `undo`: the ticker is still ours when the split is made)
            stands = _written(sym, wrong[0])
            res["refused"]["split"] += f"; {got['restored']} rows rescaled for it were put back" + (
                f", {got['kept']} written since are as they were" if got["kept"] else "")
        if stands:
            res["refused"]["split"] += f"; the {stands} rows already rescaled for it stand (undo {sym})"
        return res
    vendor = _Vendor(sym, events[-1][0])
    plans: dict = {}                                       # {tf: its D / W / M rows, or its intraday (rev, spans)}
    days: Optional[list] = None
    for tf in ("D", "W", "M"):
        try:
            if tf == "D":
                rows, facts, days = _daily_plan(sym, events)
            elif days:
                rows, facts, short = _period_plan(sym, tf, events, days)
                if short:
                    res["refused"][tf] = short
            elif _rows_of(sym, tf):
                raise ValueError("there is no proven daily to judge it by")
            else:
                continue
        except ValueError as e:
            res["refused"][tf] = str(e)
            continue
        if rows:
            plans[tf], res["rows"][tf], res["facts"][tf] = rows, len(rows), facts.text()
    # (refused already: not worth the vendor's reads, unless a proven daily may be written alone)
    # (`days` is set only when the daily was proven: `_daily_plan` raises otherwise; and an empty store proves nothing)
    proven_daily = bool(days)
    for tf in INTRADAY if not res["refused"] or (alone() != "off" and proven_daily) else ():
        if bars_sqlite.get_first_ts(sym, tf) is None:
            continue
        try:
            rev, runs, facts = _intraday_plan(sym, tf, events, vendor)
        except ValueError as e:
            res["refused"][tf] = str(e)
            continue
        if runs:
            plans[tf], res["rows"][tf], res["facts"][tf] = (rev, runs), facts.rows, facts.text()
    for tf in res["refused"]:                              # (a W / M refused for its open period still planned rows)
        plans.pop(tf, None)
        res["rows"].pop(tf, None)
    if sum(res["rows"].values()) > room:
        res["refused"]["all"] = f"{sum(res['rows'].values())} rows is past tonight's cap"
    if res["refused"]:
        how = alone()
        if how == "off" or not proven_daily or not plans or any(x in res["refused"] for x in _NEVER_ALONE):
            res["rows"] = {}
            return res
        # ⭐ BARS_SPLIT_AUTO_ALONE: the daily is proven; every proven timeframe is written, the refused ones are left
        res["alone"] = {"mode": how, "tfs": [tf for tf in ("D", "W", "M") + INTRADAY if tf in plans]}
        if how != "on":
            res["rows"] = {}
            return res
    if not write or not plans:
        return res
    if stop is not None and stop():
        raise OutOfTime(sym)
    mine: list = []                                        # [(at_ms, ticker, tf)] as written, newest last
    try:
        for tf, plan in plans.items():
            if tf in INTRADAY:
                _write_intraday(sym, tf, events, vendor, plan, mine)
            else:
                _write_dated(sym, tf, events, plan, mine)
    except BaseException as e:
        got = _put_back(mine[::-1])                        # all of a ticker or nothing
        if not isinstance(e, ValueError):
            raise
        res["refused"]["write"] = f"{e}; {'put back' if not got['kept'] and not got['failed'] else f'LEFT MIXED: {got}'}"
        res["rows"] = {}
    finally:
        if mine:
            ish._invalidate_served_caches(sym, sorted({tf for _a, _s, tf in mine}))
    return res


def _write_dated(sym, tf, events, rows, mine) -> None:
    """The D, W or M rows, BATCH at a time, each batch's old rows logged first (`bars_split_repair.repair_ticker`)."""
    from api.services import bars_split_repair as bsr
    for i in range(0, len(rows), BATCH):
        some = rows[i:i + BATCH]
        s = bsr.repair_ticker(sym, tf, apply=True, plan={"boundaries": [events[-1]], "rows": some, "scanned": len(some)})
        if not s.get("written"):
            raise ValueError(f"{tf} not written: {s.get('skipped') or 'the store refused'}")
        mine.append((s["undo_at_ms"], sym, tf))
        _logged(sym, tf, s["undo_at_ms"], len(some))


def _write_intraday(sym, tf, events, vendor, plan, mine) -> None:
    """One intraday series' spans rescaled, BATCH rows at a time; judged again where a bar landed meanwhile."""
    from api.services import bars_sqlite
    rev, runs = plan
    for _attempt in range(4):
        for some in batches(runs):
            got = bars_sqlite.apply_split_basis(sym, {tf: {"rev": rev, "adj_events": None, "rescale": some}})["by_tf"][tf]
            if got["status"] != "applied":
                break                                      # a bar landed meanwhile: judged again, what is done stays done
            rev = got["rev"]
            mine.append((got["at_ms"], sym, tf))
            _logged(sym, tf, got["at_ms"], got["rows"])
        else:
            return
        rev, runs, _facts = _intraday_plan(sym, tf, events, vendor)
    raise ValueError(f"{tf} kept being written")


# ---- what it wrote, taking it back, and leaving a ticker alone ----------------------------------------------------

def _db(fn):
    """`fn(connection)` under the store's write lock, committed."""
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        for ddl in _DDL:
            c.execute(ddl)
        out = fn(c)
        c.commit()
        return out


def _logged(sym: str, tf: str, at_ms: int, rows: int) -> None:
    _db(lambda c: c.execute("INSERT OR REPLACE INTO split_auto_log VALUES (?, ?, ?, ?, NULL)", (at_ms, sym, tf, rows)))
    time.sleep(PAUSE_S)                                    # (also what keeps two batches' undo stamps apart)


def left_alone() -> set:
    from api.services import bars_sqlite
    try:
        return {r[0] for r in bars_sqlite._conn().execute("SELECT ticker FROM split_auto_leave")}
    except Exception:  # noqa: BLE001 - no table yet: nobody asked
        return set()


def leave(syms: Sequence[str]) -> None:
    _db(lambda c: c.executemany("INSERT OR REPLACE INTO split_auto_leave VALUES (?, ?)",
                                [(_norm(s), time.time()) for s in syms]))


def resume(syms: Sequence[str]) -> None:
    _db(lambda c: c.executemany("DELETE FROM split_auto_leave WHERE ticker=?", [(_norm(s),) for s in syms]))


def undo(syms: Sequence[str] = ()) -> dict:
    """Put back everything the check wrote (to `syms`, or to every ticker), newest first, each row only while it is still
    exactly as written, and LEAVE THOSE TICKERS ALONE from now on (`resume` ends that)."""
    want = {_norm(s) for s in syms}
    rows = [r for r in _db(lambda c: c.execute(
        "SELECT at_ms, ticker, tf FROM split_auto_log WHERE undone IS NULL ORDER BY at_ms DESC").fetchall())
        if not want or _norm(r[1]) in want]
    leave(sorted(want | {_norm(r[1]) for r in rows}))                  # first: a check running now passes them by
    return _put_back(rows)


def _log_rows(sym: str, since: str) -> list:
    """[(at_ms, ticker, tf)] the check wrote of `sym` from the day before `since` on and nobody undid, newest first."""
    from api.services import bars_sqlite
    ms = int((datetime.fromisoformat(since).replace(tzinfo=_ET) - timedelta(days=1)).timestamp() * 1000)
    return bars_sqlite._conn().execute("SELECT at_ms, ticker, tf FROM split_auto_log WHERE undone IS NULL AND ticker=? AND "
                                       "at_ms>=? ORDER BY at_ms DESC", (sym, ms)).fetchall()


def _written(sym: str, since: str) -> int:
    """How many rows that is. Writes nothing."""
    from api.services import bars_sqlite
    ms = int((datetime.fromisoformat(since).replace(tzinfo=_ET) - timedelta(days=1)).timestamp() * 1000)
    try:
        return int(bars_sqlite._conn().execute("SELECT COALESCE(SUM(rows), 0) FROM split_auto_log WHERE undone IS NULL AND "
                                               "ticker=? AND at_ms>=?", (sym, ms)).fetchone()[0])
    except Exception:  # noqa: BLE001 - no table yet: it never wrote
        return 0


def _put_back(rows: Sequence) -> dict:
    from api.services import bars_split_repair as bsr
    from api.services import bars_sqlite
    from api.services import intraday_split_heal as ish
    out: dict = {"tickers": sorted({r[1] for r in rows}), "restored": 0, "kept": 0, "failed": []}
    for at_ms, sym, tf in rows:
        got = bsr.undo_repair(sym, tf, at_ms) if tf in ("D", "W", "M") else bars_sqlite.undo_split_basis(sym, tf, at_ms)
        if got["status"] not in ("reverted", "already-reverted"):
            out["failed"].append(f"{sym}:{tf}:{got['status']}")
            continue
        out["restored"] += got["restored"]
        out["kept"] += got["skipped"]
        _db(lambda c, k=(time.time(), at_ms, sym, tf): c.execute(
            "UPDATE split_auto_log SET undone=? WHERE at_ms=? AND ticker=? AND tf=?", k))
    for sym in out["tickers"]:
        ish._invalidate_served_caches(sym, sorted({r[2] for r in rows if r[1] == sym}))
    return out


def _written_for(sym: str) -> Optional[tuple]:
    """(date, ratio) of the split the newest D, W or M write of `sym` that still stands was made for, or None."""
    from api.services import bars_sqlite
    r = bars_sqlite._conn().execute(
        "SELECT l.boundaries FROM split_repair_log l JOIN split_auto_log a ON a.ticker=l.ticker AND a.tf=l.tf AND "
        "a.at_ms=l.at_ms WHERE a.ticker=? AND a.undone IS NULL AND l.reverted_at_ms IS NULL ORDER BY l.at_ms DESC LIMIT 1",
        (sym,)).fetchone()
    b = json.loads(r[0]) if r and r[0] else []
    return (str(b[-1][0]), float(b[-1][1])) if b else None


def _off_the_list(named: dict, today: date) -> list:
    """The tickers rescaled in the last RECHECK_AGAIN days for a split that is not the one `named` gives them, and is young
    enough to be listed still. Reads the store only."""
    from api.services import bars_sqlite
    ms = int((time.time() - RECHECK_AGAIN * 86400.0) * 1000)
    try:
        syms = [r[0] for r in bars_sqlite._conn().execute(
            "SELECT DISTINCT ticker FROM split_auto_log WHERE undone IS NULL AND at_ms>=?", (ms,)).fetchall()]
    except Exception:  # noqa: BLE001 - no table yet: it never wrote
        return []
    mine, first = {_norm(s): d for s, d in named.items()}, (today - timedelta(days=WINDOW_DAYS)).isoformat()
    skip, names = left_alone(), only()
    out = []
    for s in syms:
        if _norm(s) in skip or (names and _norm(s) not in names):
            continue
        w = _written_for(s)
        if w and w[0] > first and mine.get(_norm(s)) != w[0]:
            out.append((s, *w))
    return sorted(out)


def take_back_called_off(sym: str, ex: str, ratio: float, today: date) -> Optional[dict]:
    """Put back what was written for the split of `ex` when the vendor no longer lists it, or None: it does, or the stored
    daily is not off by exactly that split.

    ⛔ WHY (2026-12-24). JZ's 1-for-15 was listed for 12-24, applied at 00:05 that morning, and called off: the vendor took
    it out of its list. `never_made` asks only of a split that IS listed, and a ticker off the list was forgotten, so
    15 times the price stood on every timeframe before that day and nothing would ever have looked again.
    THE PROOF: no listed split of that date, and the stored closes before it are the vendor's over the ratio."""
    if any(d == ex for d, _r in _events(sym, today)):
        return None
    day = date.fromisoformat(ex)
    theirs = _daily(sym, (day - timedelta(days=GAP_DAYS)).isoformat(), (day - timedelta(days=1)).isoformat())
    ours = {int(b["t"]): float(b["c"]) for b in _rows_of(sym, "D")}
    both = [k for k in theirs if ours.get(k) and theirs[k]]
    off = sum(1 for k in both if abs(ours[k] * ratio / theirs[k] - 1.0) <= TOL)
    if not both or off < PROVEN_OF_HELD * len(both):
        return None
    return _put_back(_log_rows(sym, ex))


# ---- the night ---------------------------------------------------------------------------------------------------

def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def _load() -> dict:
    """{"pass", "done", "attempts", "last_at", "rows", "told", "tickers": {SYM: {...}}}; the tickers outlive the pass."""
    st = {}
    try:
        with open(_path(), encoding="utf-8") as f:
            st = json.load(f)
    except (OSError, ValueError):
        pass
    return st if isinstance(st, dict) else {}


def _save(st: dict) -> None:
    try:
        with open(_path() + ".tmp", "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(_path() + ".tmp", _path())
    except OSError as e:
        _log.warning("[split-auto] the record could not be saved: %s", type(e).__name__)


def which_pass(now: datetime) -> Optional[str]:
    """"2026-12-10 evening" (20:00 to midnight ET), "2026-12-11 morning" (00:05 to 04:00), or None: not at night."""
    d = now.astimezone(_ET)
    m = d.hour * 60 + d.minute
    if m >= 20 * 60:
        return f"{d.date().isoformat()} evening"
    return f"{d.date().isoformat()} morning" if 5 <= m < 4 * 60 else None


def _quiet(now: datetime) -> bool:
    """At night, and neither the settle (running or about to) nor the night fill is at work."""
    from api.services import bars_live_store as bls
    from api.services import bars_night_fill
    return (which_pass(now) is not None and not bls._settle.get("running") and not bls._settle_due(now)
            and not bars_night_fill._state.get("running"))


def _open(st: dict, now: datetime) -> dict:
    """`st` for the pass of `now`: a new pass, mode or list starts over (the tickers' own records stay)."""
    key = [which_pass(now), mode(), sorted(only())]
    if st.get("pass") != key:
        told = (st.get("told") or []) if str(key[0]).endswith("morning") else []      # the evening's alert covers the night
        st.update({"pass": key, "done": False, "attempts": 0, "last_at": 0.0, "rows": 0, "told": told})
    st.setdefault("tickers", {})
    return st


def pending(now: datetime) -> bool:
    """A pass to run now. The vendor check stops at its next ticker for it, and does not start (`_must_stop` there)."""
    if mode() == "off" or not _quiet(now):
        return False
    st = _open(_load(), now)
    return not st["done"] and time.time() - st["last_at"] >= RETRY_S


def due(now: datetime) -> bool:
    from api.services import bars_vendor_check
    return not bars_vendor_check._state.get("running") and pending(now)


def _wanted(st: dict, splits: dict, today: date, how: str) -> list:
    """The tickers to read now, newest split first: not yet right, or right but still inside its RECHECK_DAYS."""
    out = []
    names = only()
    for sym, ex in splits.items():
        if names and _norm(sym) not in names:
            continue
        t = st["tickers"].get(sym)
        if t and t["ex"] == ex and t["mode"] == how and t["state"] not in ("failed", "waiting"):
            if time.time() - t["checked"] < RECHECK_GAP_S:
                continue
            soon, again = ((date.fromisoformat(ex) + timedelta(days=n)).isoformat() for n in (RECHECK_DAYS, RECHECK_AGAIN))
            if t["state"] == "right" and t["day"] > soon and not t["day"] < again <= today.isoformat():
                continue
        out.append(sym)
    return sorted(out, key=lambda s: (splits[s], s), reverse=True)


def _held(sym: str) -> Optional[str]:
    """The store's spelling of the vendor's ticker, or None."""
    from api.services import bars_sqlite
    for s in (_norm(sym), sym):
        if any(bars_sqlite.get_first_ts(s, tf) is not None for tf in ("D", "W", "M") + INTRADAY):
            return s
    return None


def line(sym: str, t: dict) -> str:
    """One ticker's verdict, in words."""
    parts = [f"{tf} {x}" for tf, x in (t.get("facts") or {}).items()]
    parts += [f"{tf} REFUSED ({why})" for tf, why in (t.get("refused") or {}).items()]
    if t.get("alone"):
        a = t["alone"]
        done = "written" if a["mode"] == "on" and t["mode"] == "on" else "would be written"
        parts += [f"{' '.join(a['tfs'])} {done} alone (BARS_SPLIT_AUTO_ALONE={a['mode']}), the refused left as stored"]
    parts += [t["error"]] if t.get("error") else []
    ratios = ", ".join(f"{d} x{r:g}" for d, r in t.get("split") or []) or t["ex"]
    said = t["state"] + (" (dry: would be)" if t["mode"] == "dry" and t["state"] == "repaired" else "")
    return f"{sym} split {ratios}: {said}{' | ' if parts else ''}{' | '.join(parts)}"


def run(now: Optional[datetime] = None, *, splits=None, one=None, clock=None) -> dict:
    """One attempt at this pass. `done` only when every listed ticker was read and no call failed."""
    clock = clock or (lambda: datetime.now(_ET))
    now = now or clock()
    today = now.astimezone(_ET).date()
    how = mode()
    st = _open(_load(), now)
    st["attempts"] += 1
    st["last_at"] = time.time()
    _save(st)
    _status.update(running=True, ended=None)
    ended, errors, open_ = "done", 0, False
    try:
        named = (splits or listed)(today)
    except Exception as e:  # noqa: BLE001 - an unread list is not "no split"
        _log.warning("[split-auto] the split list could not be read: %s", type(e).__name__)
        ended, named = "no split list", {}

    def stop() -> bool:
        return not _quiet(clock())
    for sym, ex, ratio in _off_the_list(named, today) if named and how == "on" else ():
        if stop():
            ended = "out of time"
            break
        try:
            got = take_back_called_off(sym, ex, ratio, today)
        except Exception as e:  # noqa: BLE001 - nothing is concluded: asked again
            open_ = True
            _log.warning("[split-auto] %s: is the split of %s still listed? not answered: %s", sym, ex, type(e).__name__)
            continue
        if got:
            _log.warning("[split-auto] %s: the split of %s (x%g) is no longer listed: %d rows rescaled for it were put "
                         "back, %d written since are as they were%s", sym, ex, ratio, got["restored"], got["kept"],
                         f", NOT PUT BACK: {got['failed']}" if got["failed"] else "")
    for vsym in _wanted(st, named, today, how) if ended == "done" else ():
        if stop():
            ended = "out of time"
            break
        if errors >= BREAKER:
            ended = "breaker"
            break
        sym = _held(vsym)
        if sym is None or _norm(sym) in left_alone():
            continue
        r: dict = {"rows": {}, "refused": {}}
        try:
            r = (one or check)(sym, today, write=how == "on", room=MAX_ROWS - st["rows"], stop=stop)
            errors = 0
            state = "refused" if r["refused"] else "repaired" if r["rows"] else "right"
        except OutOfTime:
            ended = "out of time"
            break
        except NotYet:
            state, open_ = "waiting", True
        except Exception as e:  # noqa: BLE001 - nothing is concluded; the ticker is asked again
            errors += 1
            state, open_ = "failed", True
            r["error"] = type(e).__name__
        if how == "on":
            st["rows"] += sum(r["rows"].values())
        t = st["tickers"][vsym] = {"ex": named[vsym], "day": today.isoformat(), "checked": time.time(), "mode": how,
                                   "state": state, **r}
        if r["rows"] and named[vsym] < today.isoformat():
            t["late"] = True                             # found wrong after its first day
        if state != "right":
            _log.warning("[split-auto] %s", line(vsym, t))
        _save(st)
    st["done"] = ended == "done" and not open_
    if named:                                            # (a split that aged out, or that the vendor took back)
        st["tickers"] = {s: t for s, t in st["tickers"].items() if named.get(s) == t["ex"]}
    _alert(st, now, ended)
    _save(st)
    _status.update(running=False, ended=ended)
    return {"ended": ended, "done": st["done"]}


def summary(st: Optional[dict] = None) -> dict:
    """What needs a person, by name, and what was found wrong late in the last half day."""
    st = st or _load()
    alone = left_alone()
    t = {s: x for s, x in (st.get("tickers") or {}).items() if _norm(s) not in alone}
    # (refused, and no timeframe of it moves by the split's factor: nothing wrong is drawn, it only cannot be PROVEN. An
    # entry of before 2026-12-23 has no "steps": it is counted as wrong, as it was)
    unproven = {s for s, x in t.items() if x["state"] == "refused" and x.get("steps") == {}}
    return {"pass": st.get("pass"), "attempts": st.get("attempts"), "done": st.get("done"),
            "unrepaired": sorted(s for s, x in t.items() if x["state"] in ("refused", "failed") and s not in unproven),
            "unproven": sorted(unproven),
            "waiting": sorted(s for s, x in t.items() if x["state"] == "waiting"),
            "late": sorted(s for s, x in t.items() if x.get("late") and time.time() - x["checked"] < RECHECK_GAP_S),
            "left_alone": sorted(alone)}


def _alert(st: dict, now: datetime, ended: str) -> None:
    """One alert a night, when the pass is done or in its last hour: the tickers still wrong (in the morning a vendor
    still waited for is not), those found wrong late, or an unreadable list. Dry mode's is a warning, which pages nobody.

    A ticker still wrong for the SAME reason is no news for TELL_AGAIN_DAYS (`known`): a split stays in the window for
    WINDOW_DAYS, and the same red names every night for four months hid the new one among them. Any news names them all."""
    hour = now.astimezone(_ET).hour
    s = summary(st)
    wrong = sorted(s["unrepaired"] + (s["waiting"] if hour >= 20 else []))
    unread = ["(the split list)"] if ended == "no split list" else []

    def why(x):
        t = st["tickers"][x]
        return [t.get("ex"), t["state"], sorted(t.get("refused") or {})]
    known = st["known"] = {x: k for x, k in (st.get("known") or {}).items()
                           if x in st["tickers"] and k["why"] == why(x)}
    fresh = [x for x in wrong if x not in known or now.timestamp() - known[x]["at"] >= TELL_AGAIN_DAYS * 86400 - 3600]
    news = sorted({*fresh, *s["late"], *unread} - set(st["told"]))
    if not news or not (st["done"] or hour in (23, 3)):
        return

    def names(xs):
        return f"{len(xs)} ({', '.join(xs[:12])}{', ...' if len(xs) > 12 else ''})"
    parts = [f"still on the old scale: {names(wrong)}"] if wrong else []
    if fresh and len(fresh) < len(wrong):
        parts.append(f"new or due again: {names(fresh)}")
    if wrong and s["unproven"]:
        parts.append(f"no jump on the chart but not provable: {len(s['unproven'])}")
    if s["late"]:
        parts.append(f"{'repaired' if mode() == 'on' else 'needs repair (dry run)'} late: {names(s['late'])}")
    if unread:
        parts.append("the vendor's split list could not be read")
    msg = f"Stock splits on {os.environ.get('RAILWAY_SERVICE_NAME') or 'this service'}: " + "; ".join(parts)
    _log.warning("[split-auto] ALERT %s", msg)
    try:
        from api.services import chart_health_alerts
        chart_health_alerts.emit(f"split_auto:{st['pass'][0]}", "critical" if mode() == "on" else "warning", msg, s)
        st["told"] = sorted({*st["told"], *news})
        known.update({x: {"why": why(x), "at": now.timestamp()} for x in wrong})
    except Exception as e:  # noqa: BLE001
        _log.warning("[split-auto] the alert could not be raised: %s", type(e).__name__)


def status() -> dict:
    return {**_status, **summary(), "mode": mode(), "only": sorted(only())}


def finish_first(limit_s: float = PACK_WAIT_S) -> None:
    """The worker's evening packs wait here for the pass that is running or due, at most `limit_s`. Never raises."""
    try:
        end = time.monotonic() + limit_s
        while (mode() == "on" and _status["loop"] and time.monotonic() < end
               and (_status["running"] or due(datetime.now(_ET)))):
            time.sleep(2.0)
    except Exception as e:  # noqa: BLE001
        _log.warning("[split-auto] the packs did not wait: %s", type(e).__name__)


def start() -> None:
    """The loop, on the process that writes this store. A follower never runs it."""
    from api.services import bars_api_roles, bars_cpu_pin
    if bars_api_roles.role() == "follower":
        return
    _status["loop"] = True

    def _loop():
        while True:
            time.sleep(20)
            try:
                now = datetime.now(_ET)
                if due(now):
                    run(now)
            except Exception as e:  # noqa: BLE001
                _status.update(running=False)
                _log.warning("[split-auto] loop error: %s", type(e).__name__)
    bars_cpu_pin.background_thread(_loop, "bars-split-auto").start()


def _cli(argv: Sequence[str]) -> int:
    cmd, syms = (argv[0], list(argv[1:])) if argv else ("", [])
    if cmd == "report":
        print("\n".join(line(s, t) for s, t in sorted((_load().get("tickers") or {}).items())))
    elif cmd == "undo" and syms:
        print(json.dumps(undo(() if syms == ["ALL"] else syms), indent=1))
    elif cmd in ("leave", "resume") and syms:
        (leave if cmd == "leave" else resume)(syms)
        print(json.dumps({"left_alone": sorted(left_alone())}))
    else:
        print((__doc__ or "").split("BY HAND", 1)[-1])
        return 2
    return 0


if __name__ == "__main__":
    import sys
    raise SystemExit(_cli(sys.argv[1:]))
