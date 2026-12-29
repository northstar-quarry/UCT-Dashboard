"""THE WORKER'S OLD DAILIES ON ANOTHER SCALE, TAKEN FROM THE ROWS MEMBERS ARE SERVED (2026-12-29). REVIEWED LIST ONLY.

One switch: BARS_D_BASIS_SERVED = "dry" (DEFAULT: reads, plans, one line `[d-basis-served] (dry) {...}` a night; writes
nothing) | "1" | "undo" | "0".

WHY. The device's daily pack and `/api/bars-history` carry the WORKER's stored daily. Read against what `/api/bars`
(bars-api) serves, whole history, on 2026-12-29, the worker's old rows of the tickers in LIST_FILE sit on another scale.
Two old causes, both closed in code, neither ever cleaned up on this store:
  * A DECLARED SPIN-OFF OR SPLIT APPLIED AGAIN AND AGAIN (O, LH, GAB, IHG, CRESY ...: a flat stretch, then a ramp of about
    14 sessions). The store's split repair rescaled every row before a step it took for the split, once per session of the
    declared date's window. Closed 2026-12-01: only a vendor-proven plan is ever written (`bars_split_repair`), and a
    spin-off is never applied (`bars_sanitize.price_splits`). bars-api was rewritten; the worker was not.
  * THE OLDER VENDOR'S ROWS JOINED WITHOUT THEIR SCALE (MRVL x0.25, TD x0.5, IEX x0.667 ...: everything before 2003-09-10, or
    before the ticker's change of name). Closed 2026-11-21 by the proven join (`bars_fetch._yf_join_factor`); the re-graft
    that mended the stores (`bars_regraft`) has a door on web and on bars-api, none on the worker.
WHY NOT `bars_d_basis_repair`. Its reference is the vendor, which holds nothing before 2003-09-10 (nor before a change of
name), and it moves only runs of 3 sessions at one ratio: LH would keep 3,379 days at x0.16 beside a repaired 2003 (a
cliff of 6x) and its ramp. It also leaves a whole ticker for one corrections-ledger entry, and 23 of these have one.

THE RULE, per listed ticker. ALL OF IT OR NOTHING OF IT.
  * WHERE: only the reviewed stretch [first, last] of stored sessions, never the store's newest one.
  * WHICH: every session of it whose close is off the served close by more than BASIS_PCT. The stretch must be SOLID: at
    most MIXED of its sessions already on the served scale. A lone day off elsewhere is a print, not a scale: left.
  * WHAT: the served bar itself, so the device and the server hold the same row (a price squeezed to 0.0175 has lost its
    digits: no division brings them back). A session with a corrections-ledger entry takes the vendor's own bar, or its
    own row divided, never the served one: a correction is applied where bars are read and must not be baked into a row.
  * THE PROOF, or the ticker is refused and named:
      served-not-vendor  the vendor's adjusted daily holds the session and the served close is not on it (more than
                         VENDOR_OFF of the sessions both hold)
      changed            the served closes of the stretch's first and last sessions are not the reviewed ones: the served
                         series is not the one that was reviewed (a split since: review it again)
      join               the store and the served rows do not agree on the session after the stretch
      lacks              the served rows lack a stored session of the stretch (it would stay on the old scale)
      mixed              the stretch is not solid
      count              the rows to write, with those an interrupted night already wrote, are not the reviewed number
                         (`rows`, within COUNT_TOL)
      left-over          more than LONE_MAX sessions outside the stretch are off on all four prices: another stretch
      rebuilt, split_pending, gone (nothing stored there), clean (nothing to do), *-unread (asked again the next night)
    The vendor can only speak for sessions it holds, and an empty answer is no proof: an ok ticker of which it holds under
    PROVEN of the stretch's sessions since VENDOR_FROM is named in the line (`unproven`: [held, sessions]), not refused.
    ⛔ `join` and `changed` cannot see a jump that is in BOTH stores (IEP +72% on 2012-03-13): there the worker's older rows
    can be the right ones. The list is where that is decided (its _doc names the ten left out for it), never this pass.
THE WRITE is `bars_d_basis_repair.apply_symbol`: compare-and-set per row, the other repairs' post-images carried, pre /
post image in `d_basis_undo` in the same transaction, history_rev moved once. "undo" puts back every row that table logs (on
the worker that is this pass's: `bars_d_basis_repair` has only ever been dry there).
A ticker over 2,000 rows is written in parts and announced (history_rev) after the last one: when an earlier night was cut
between two parts, the next one announces the whole stretch, also when nothing is left to write. Rows that changed under the
write (`raced`) are in the line, and the ticker is asked again. FAILS_IN_A_ROW failed reads end the night's pass (the unread
tickers are asked last the next night); a read counts as failed after three tries, the vendor's 10 and 30 s apart.
WHEN. The worker, once per ticker, mode and list, in its nightly build before the packs (`ffseed._nightly`), in the quiet
hours, at most BUDGET_S seconds a night, ahead of `bars_d_basis_repair` (keep that one dry on the worker: it would move the
half of a listed ticker it can prove). State: DATA_DIR/d_basis_served.json. Adding a ticker = a reviewed change of the list, never at run time.
"""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import sqlite3
import time
import urllib.parse
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
TAG = "d-basis-served"
ENV = "BARS_D_BASIS_SERVED"
#: {TICKER: [first YYYYMMDD, last YYYYMMDD, rows, first close, last close]}: the reviewed stretch, how many rows it
#: moves, and the SERVED closes of its first and last sessions
LIST_FILE = Path(__file__).resolve().parent.parent / "data" / "d_basis_served.json"
STATE_FILE = "d_basis_served.json"
VENDOR_OFF = 0.01        # the served close may be off the vendor's on this share of the sessions both hold (a mended print)
MIXED = 0.01             # sessions of the stretch already on the served scale: at most this share
COUNT_TOL = 0.01         # the rows to write: within this share of the reviewed number (or COUNT_MIN rows)
COUNT_MIN = 5
LONE_MAX = 5             # days off on all four prices outside the stretch that are read as prints
BUDGET_S = 900.0
GAP_S = 1.0              # between two reads of the served rows
READ_TRIES = 3
VENDOR_WAIT_S = (10.0, 30.0)   # the vendor is asked again after these pauses: one refusal is not an outage
FAILS_IN_A_ROW = 3       # this many tickers unread one after the other: somebody is down, the rest is the next night's
VENDOR_FROM = 20030910   # the vendor's first day
PROVEN = 0.9             # an ok ticker the vendor holds a smaller share of (of its sessions since then) is named
FAILED = frozenset({"served-unread", "vendor-unread", "failed"})
ASK_AGAIN = FAILED | {"split_pending"}                                                 # not a verdict: asked the next night


def mode() -> str:
    """"dry" (the default) | "on" | "undo" | "off"."""
    v = os.environ.get(ENV, "dry").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry", "": "dry", "undo": "undo", "0": "off", "off": "off",
            "false": "off"}.get(v, "dry")


def listed() -> Dict[str, list]:
    """The reviewed list, {} when it cannot be read (then nothing is planned or written)."""
    try:
        d = json.loads(LIST_FILE.read_text(encoding="utf-8"))
        return {str(k).upper(): v for k, v in d["tickers"].items()}
    except (OSError, ValueError, KeyError, AttributeError):
        _log.warning("[%s] the reviewed list cannot be read: nothing is done", TAG)
        return {}


def _digest(entries: Dict[str, list]) -> str:
    return hashlib.sha1(json.dumps(entries, sort_keys=True).encode()).hexdigest()[:12]


# ---- the served rows ------------------------------------------------------------------------------------------------

def served_days(sym: str, today: Optional[date] = None, fetch: Optional[Callable] = None,
                sleep: Callable[[float], None] = time.sleep) -> Optional[Dict[int, tuple]]:
    """{YYYYMMDD: (o, h, l, c, v)}: the whole daily bars-api serves, or None. `to=` is what keeps it a plain read of the
    stored rows: without it a series whose depth is unconfirmed is downloaded from the vendors again."""
    from api.services import ffseed_served as door
    fetch = fetch or door._http_get
    to = (today or datetime.now(_ET).date()).isoformat()
    path = f"/api/bars/{urllib.parse.quote(sym, safe='')}?tf=D&bars=60000&warm=1&to={to}"
    for n in range(READ_TRIES):
        if door.in_market_hours(datetime.now(timezone.utc)):
            return None
        if n:
            sleep(door.BACKOFF_S[n - 1])
        try:
            status, headers, body = fetch(path)
        except Exception:  # noqa: BLE001 - a network error is a failed try
            continue
        # only bars-api's own store: the edge's other answers are web's rows
        if status != 200 or not (door.door()[1] or str(headers.get("x-bars-edge") or "").strip().lower() == "tier"):
            continue
        try:
            rows = json.loads(body).get("bars")
            return {int(str(b["t"])[:10].replace("-", "")):
                    (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b.get("v") or 0)) for b in rows} or None
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    return None


# ---- the rule -------------------------------------------------------------------------------------------------------

def _off(a, b) -> bool:
    """Is price `a` off price `b` by more than BASIS_PCT?"""
    from api.services.bars_d_basis_repair import BASIS_PCT
    return abs(float(a) / float(b) - 1) > BASIS_PCT / 100


def off_scale(row, ref) -> bool:
    """Do all four prices of `row` sit on the same side of `ref`'s by more than BASIS_PCT?"""
    return all(_off(a, b) for a, b in zip(row[:4], ref[:4])) and len({a > b for a, b in zip(row[:4], ref[:4])}) == 1


def _dropped(row, entries) -> bool:
    """Does a corrections-ledger entry drop exactly this stored row?"""
    from api.services.bars_corrections import same_value
    return any(e[0] == "drop" and all(same_value(a or 0, b or 0) for a, b in zip(row, e[1])) for e in entries)


def _written_before(sym: str, lo: int, hi: int) -> int:
    """Rows of the stretch an earlier night of this repair wrote and nothing put back (a restart between two batches)."""
    from api.services import bars_sqlite as bs
    try:
        return int(bs._conn().execute("SELECT COUNT(DISTINCT ts) FROM d_basis_undo WHERE ticker=? AND tf='D' AND ts>=? "
                                      "AND ts<=? AND reverted IS NULL", (sym, lo, hi)).fetchone()[0])
    except sqlite3.OperationalError:                 # no repair ever wrote here: no table yet
        return 0


def _logged(sym: str) -> int:
    """The most rows of this ticker's daily any older repair's undo log holds: each row written searches them, under the
    store's write lock (review of #6775: 10,000 cost 3 s a ticker, 120,000 cost 37 s)."""
    from api.services import bars_d_basis_repair as db, bars_sqlite as bs
    most = 0
    for table, _at in db.HOLDERS:
        try:
            most = max(most, int(bs._conn().execute(f"SELECT COUNT(*) FROM {table} WHERE ticker=? AND tf='D'",
                                                    (sym,)).fetchone()[0]))
        except sqlite3.OperationalError:
            pass
    return most


def plan(sym: str, entry: list, *, vendor: Callable, served: Callable) -> Tuple[List[tuple], str, dict]:
    """([(ts, stored, new)], "ok" or why not, facts). READ ONLY but for the two reads."""
    from api.services import bars_corrections, bars_d_basis_repair as db, bars_rebuild, bars_sqlite as bs
    lo, hi, want = (int(x) for x in entry[:3])
    first, last = float(entry[3]), float(entry[4])
    if bars_rebuild.active(sym):
        return [], "rebuilt", {}
    stored = db._stored(sym)
    keys = sorted(stored)[:-1]                       # the newest session may still be settling: never judged
    inside = [t for t in keys if lo <= t <= hi]
    after = next((t for t in sorted(stored) if t > hi), None)
    if not inside or after is None:
        return [], "gone", {}
    B = served(sym)
    if not B:
        return [], "served-unread", {}
    B = {t: r for t, r in B.items() if all(math.isfinite(x) and x > 0 for x in r[:4])}
    fixed = bars_corrections.entries_for(sym, "D", "store")
    # (a bar the ledger drops is served by neither side: its stored row stays as the entry knows it)
    inside = [t for t in inside if t in B or not _dropped(stored[t], fixed.get(db._iso(t)) or ())]
    lacks = sum(1 for t in inside if t not in B)
    if lacks:
        return [], "lacks", {"lacks": lacks}
    moving = [t for t in inside if _off(stored[t][3], B[t][3])]
    facts = {"rows": len(moving), "mixed": len(inside) - len(moving), "before": _written_before(sym, lo, hi)}
    if not moving:
        return [], "clean", facts
    if lo not in B or hi not in B or _off(B[lo][3], first) or _off(B[hi][3], last):
        return [], "changed", facts
    if after not in B or _off(stored[after][3], B[after][3]):
        return [], "join", facts
    V = vendor(sym, inside[0], keys[-1])
    if V is None:
        return [], "vendor-unread", facts
    both = [t for t in inside if t in V]
    facts.update(vendor=len(both), vendor_off=sum(1 for t in both if _off(B[t][3], V[t][3])),
                 since=sum(1 for t in inside if t >= VENDOR_FROM), logged=_logged(sym))
    if facts["vendor_off"] > VENDOR_OFF * len(both):
        return [], "served-not-vendor", facts
    # (the rows an interrupted night wrote are on the served scale already: the rest of the stretch is still owed)
    if facts["mixed"] - facts["before"] > MIXED * len(inside):
        return [], "mixed", facts
    if abs(len(moving) + facts["before"] - want) > max(COUNT_MIN, COUNT_TOL * want):
        return [], "count", facts
    facts["lone"] = sum(1 for t in keys if not lo <= t <= hi and t in B and off_scale(stored[t], B[t]))
    if facts["lone"] > LONE_MAX:
        return [], "left-over", facts
    out = []
    for t in moving:
        new = B[t]
        if db._iso(t) in fixed:                      # the door corrects this session: its RAW row goes in, never the served
            own = db.moved(stored[t], stored[t][3] / B[t][3])
            new = (*V[t][:4], own[4]) if t in V else own
            facts["ledger"] = facts.get("ledger", 0) + 1
        new = (*(bs._grain_px(x) for x in new[:4]), int(new[4] or 0))
        if not all(x is not None and x > 0 for x in new[:4]):
            return [], "zero", facts
        out.append((t, stored[t], new))
    return out, "ok", facts


# ---- the night ------------------------------------------------------------------------------------------------------

def before_build(asof: date, now: Optional[datetime] = None, clock: Optional[Callable[[], datetime]] = None):
    """The worker: before the night's packs are built (`ffseed._nightly`). Never raises."""
    try:
        from api.services import bars_vendor_check as vc
        if mode() == "off" or vc._must_stop(now or datetime.now(_ET)):
            return None
        return run(int(asof.strftime("%Y%m%d")), clock=clock)
    except Exception as e:  # noqa: BLE001
        _log.warning("[%s] the pass failed (the packs are built as the store is): %s", TAG, type(e).__name__)
        return None


def run(night: int, *, clock: Optional[Callable[[], datetime]] = None, vendor: Optional[Callable] = None,
        served: Optional[Callable] = None, sleep: Callable[[float], None] = time.sleep) -> Optional[dict]:
    """The listed tickers this mode and list have no verdict for yet. None: nothing is owed."""
    from api.services import bars_d_basis_repair as db, bars_regrain, bars_sqlite as bs, bars_vendor_check as vc
    from api.services import intraday_split_heal as ish, split_auto
    how, entries = mode(), listed()
    if how == "off" or not entries:
        return None
    clock = clock or (lambda: datetime.now(_ET))
    ask, served = vendor or db.vendor_days, served or served_days

    def vendor(*a):
        """The vendor's answer, or None once every try failed (or the quiet hours are over)."""
        V = ask(*a)
        for wait in VENDOR_WAIT_S:
            if V is not None:
                break
            sleep(wait)
            if vc._must_stop(clock()):
                break
            V = ask(*a)
        return V
    key = [how, _digest(entries)]
    st = db._load(STATE_FILE)
    if st.get("key") != key:
        # `told`: the tickers whose whole write was announced, kept over a change of the list
        st = {"key": key, "verdicts": {}, "written": 0, "told": st.get("told") or []}
    unread = set(st.get("unread") or ())
    owed = sorted((s for s in entries if s not in st["verdicts"]), key=lambda s: (s in unread, s))
    if not owed:
        return None
    if how == "undo":
        st["written"] = db.undo()
        st.update(verdicts={s: "undone" for s in entries}, told=[])
        db._save(STATE_FILE, st)
        return _say(how, night, st, {}, {}, "done", 0.0)
    pending = bars_regrain._split_pending()
    tonight: Dict[str, str] = {}
    facts: Dict[str, dict] = {}
    t0, ended, fails = time.monotonic(), "done", 0
    if pending is None:
        owed, ended = [], "the split check's record is unreadable"
    for sym in owed:
        if vc._must_stop(clock()):
            ended = "out of time"
            break
        if time.monotonic() - t0 >= BUDGET_S:
            ended = "tonight's seconds are spent"
            break
        try:
            if split_auto._norm(sym) in pending:
                why = "split_pending"
            else:
                rows, why, facts[sym] = plan(sym, entries[sym], vendor=vendor, served=served)
                sleep(GAP_S)
                if rows and how == "on":
                    wrote, raced, _held = db.apply_symbol(sym, rows)
                    st["written"] += wrote
                    facts[sym].update(written=wrote, raced=raced)
                cut = how == "on" and facts[sym].get("before") and sym not in st["told"]
                if cut:                              # a night cut between two parts told nobody about the first ones
                    bs.bump_history_once({"hist": {(sym, "D"): int(entries[sym][0])}})
                if how == "on" and (rows or cut):
                    st["told"] = sorted({*st["told"], sym})
                    ish._invalidate_served_caches(sym, ["D"])
        except Exception as e:  # noqa: BLE001 - one ticker never ends the pass
            why = "failed"
            _log.warning("[%s] %s: %s", TAG, sym, type(e).__name__)
        tonight[sym] = why
        if why not in ASK_AGAIN and not (facts.get(sym) or {}).get("raced"):
            st["verdicts"][sym] = why
        fails = fails + 1 if why in FAILED else 0
        st["unread"] = sorted((unread | {sym}) if why in FAILED else unread - {sym})
        unread = set(st["unread"])
        db._save(STATE_FILE, st)
        if fails >= FAILS_IN_A_ROW:
            ended = f"{fails} failed reads in a row"
            break
    return _say(how, night, st, tonight, facts, ended, time.monotonic() - t0)


def _say(how: str, night: int, st: dict, tonight: Dict[str, str], facts: Dict[str, dict], ended: str, took: float) -> dict:
    by: Dict[str, int] = {}
    for w in tonight.values():
        by[w] = by.get(w, 0) + 1
    ok = [facts.get(s) or {} for s, w in tonight.items() if w == "ok"]
    # "vendor": sessions of the ok tickers held against the vendor's own bar, how many differ, ok tickers it holds none of;
    # "unproven": the ok tickers it holds too little of; "undo_log": the most rows an older repair's log holds of one ticker
    thin = {}
    for s in sorted(s for s, w in tonight.items() if w == "ok"):
        f = facts.get(s) or {}
        if f.get("vendor", 0) < PROVEN * f.get("since", 0):
            thin[s] = [f.get("vendor", 0), f["since"]]
    res = {"mode": how, "night": int(night), "ended": ended, "tickers": by, "list": st["key"][1],
           "rows": sum(f.get("rows", 0) for f in ok), "written": st["written"], "ledger": sum(f.get("ledger", 0) for f in ok),
           "vendor": [sum(f.get("vendor", 0) for f in ok), sum(f.get("vendor_off", 0) for f in ok),
                      sum(1 for f in ok if not f.get("vendor"))],
           "unproven": thin, "raced": sum(f.get("raced", 0) for f in ok),
           "undo_log": max((f.get("logged", 0) for f in ok), default=0),
           "refused": {s: [w, facts.get(s) or {}] for s, w in sorted(tonight.items()) if w not in ("ok", "clean")},
           "seconds": round(took, 1)}
    _log.warning("[%s]%s %s", TAG, "" if how == "on" else f" ({how})", json.dumps(res, sort_keys=True))
    return res


def status() -> dict:
    from api.services import bars_d_basis_repair as db
    return {"mode": mode(), "listed": len(listed()), "pass": db._load(STATE_FILE)}
