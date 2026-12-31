"""THE DAILY FIELD DIGEST OF REAL MEMBERS' CHART SWITCHES (2026-12-12; docs/charts/ROADMAP-100.md section 4, P1).
FLAG: CHART_FIELD_DIGEST_ENABLED = 0 (the default: nothing is written, no alert) | 1.

WHY. The field-switches read (`GET /api/admin/perf/field-switches`) answers "how fast were members' switches" only when
someone opens it. P1 asks for the answer every trading day without anyone running anything, and for a day under target
to RAISE AN ALERT with its slowest switches.

WHAT A DAY'S DIGEST IS. Read only from what perf_beacon already stores for that ET day (members only: the rig's reports
are in no `perf_switch_days` row): the share of switches under GOAL_MS (press to every chart of the group drawn with
bars; the store's buckets split AT 60 ms with 60 itself above, the same share the field-switches page shows) in total
and by client (browser / desktop), trigger, timeframe class, route, device store on / off, in-session / extended and
(2026-12-29) the SCREEN the press was made on (perf_beacon SWITCH_SCREEN; `unknown` = the switches no report put on a
screen, a page from before the list: the day's histogram less the named screens), how the chart shown had been WAITING
(perf_beacon SWITCH_REST: none / awake / resting, `unknown` likewise) and whether the EXTENDED-HOURS COPIES
are switched on for the device (perf_beacon SWITCH_ETH: on / off among device-store pages, no-store, unknown likewise;
`eth_ds`: the device-store states each side's reports recorded, for the "no room" words; `eth_reports`: how many reports
made up each side; `eth_session`: each side in regular hours and in the extended session; `eth_from`: of each side, the
charts that show extended hours by what they were drawn from, perf_beacon SWITCH_ETHP); and (2026-12-30) `live`, per session
the presses of charts whose price is moving: the time to the picture AND its current candle beside the picture's alone, in all
and by kind of press (perf_beacon SWITCH_LIVE);
the SLOWEST_N slowest switches; the switches counted under the device store's `held:no-room` state (#5113); and the day's
no-sample counters.
  * THE SLOWEST. Nothing per switch is stored (perf_beacon keeps merged histograms only), so the slowest switches are
    read from the top of the histogram down: groups of switches in one bucket (`lo_ms`..`hi_ms`) and one combination
    (client, tf, store, trigger, route, rth), until SLOWEST_N switches are covered. Each group carries the causes
    recorded beside it: the device-store states (`ds`) the same client and timeframe class recorded in THAT bucket that
    day, and for a `daily-hold` route the hold rules recorded for that trigger with their switches over GOAL_MS. These are
    the causes in the same bucket, not a per-switch join (none exists).
  * NO ROOM. `ds` is counted per switch, so the digest counts SWITCHES made while their device stood in `held:no-room`
    (and of them over GOAL_MS). Devices are not counted: no report carries a device id, by design (perf_beacon's
    docstring), so a device count does not exist to read.
  * TARGET. CHART_FIELD_DIGEST_TARGET_PCT (default 100: ROADMAP-100 section 1, every switch). A day with fewer than
    CHART_FIELD_DIGEST_MIN_SWITCHES switches (default 50) is `insufficient`: digested, never alerted.

WHEN. `step()` from perf_beacon's housekeeping beat (every HOUSEKEEP_EVERY_S, one thread per web process): with the flag
on, every TRADING day of the last DAYS_BACK days that is over (ET) and not yet digested is digested and stored
(`chart_field_digest.json` in DATA_DIR, the newest KEEP_DAYS days, replaced atomically). A day under target raises ONE
alert through the ops alert sink (`chart_health_alerts.emit`, key `chart_field_digest_under_target:<day>`, severity
WARNING, email off): it lands in the admin alert feed (`GET /api/admin/bars/alerts`). ⛔ A warning never pages: that
sink pages its webhook and emails ONLY a critical, so nothing here reaches Discord, email or any member-facing channel.
The feed is in memory per process, so the alert is ALSO kept in the stored digest (`alert`), which is the durable copy:
`GET /api/admin/charts/daily` reads it. `read()` gives the same digests for days not stored (computed now, `stored`
false, `alert` as it WOULD be, not sent) and today so far. Aggregate counts only. Never raises.

THE LOG LINES (2026-12-28; the same flag, PRINTING ONLY: nothing stored, alerted or answered changes). The digest could
be read only through the admin routes, so a fall in the day's share came with no way to see where it was. `step()` now
also prints, every line prefixed `[field-digest]` and at most MAX_LINE characters:
  * when a day is digested, after its one-line share: `lines()` of that digest (total with the no-sample counters and
    held:no-room, then the share and count by client, trigger, tf, route, screen, eth copies, store and session, the
    device-store states that carry switches over GOAL_MS with how many of the day's such switches they cover (0: no
    page sent `ds` rows,
    and the line says that held:no-room is then no measurement), and the slowest groups with their sender counts);
  * once per deploy, the same lines for the newest PRINT_DAYS days still stored (a deploy's log starts empty);
  * once per clock hour (ET) while the regular session is open and for the hour after its close, one `today so far`
    line: the share, the count, and the split by device store, by in-session / extended, by eth copies and by
    screen (computed now from perf_beacon's store, read only), and a second one: by how the chart shown had been waiting;
    then, for each session that has any, one of the picture and its current candle (`live_lines`), as in a day's lines.
ONE WEB PROCESS SAYS EACH: web runs several processes, each with this beat, so "once" is decided by the exclusive
create of a small mark file beside the store (`_claim`; one file per kind, the older one removed). Built only from what a
digest holds: names from perf_beacon's fixed lists and whole numbers. No ticker, no id, nothing per member exists there
to print. A failure here is printed and never reaches the digest (`_say_more`).

THE PRESSES BY DEVICE (2026-12-30; the same flag, PRINTING ONLY, `_say_presses`). Is there a member on a slow computer,
and what does a press feel like there? perf_beacon has kept the answer since 2026-12-01 (`perf_interaction_days`: the
page's class of processor cores and of memory beside every press); only an admin read showed it. Once the newest trading
day is over (ET), the first beat that finds it unsaid prints, by cores and by memory: the share of presses within 60 ms,
the count and the bucket the median press is in, for that day and for the PRESS_SPAN calendar days up to it, and for that
span also by cores and kind of press.
  * A PRESS is a list key, a click on a row, a typed ticker or a timeframe (PRESSES). Both measures are said:
    `content` = press to every chart of the group drawn with bars, the one that means "until the new chart is there";
    `input` = the browser's own Event Timing, press to the next paint, only where the browser has it. A key typed into
    ANY text field is `typed` there, so `input` is said without that kind.
  * WITHIN 60 ms, 60 itself included: this table files a sample AT an edge in the bucket below it (the switches above
    file it in the one above).
  * COMPUTERS ONLY. A phone says 4 to 8 cores and little or no memory, just as a small laptop does, so phones and tablets
    have a line of their own: the ios and android apps, and any browser window up to 1024 px wide (a narrow window on a
    computer goes with them, a tablet wider than that does not: the page says no more). A window of the desktop app is a
    computer's whatever its width.
  * AUTOMATED BROWSERS (the cohort's `rig` bit) are in none of these numbers either and have a line of their own.
  * PRESSES, NOT MEMBERS: no report carries a member or a device id, so one busy member can be a whole class; `on N days`
    says on how many days of the span a class was seen. The classes are what the browser says: some say nothing
    (`unknown`), some round or cap the number (memory is never said to be over 8 GB).
  * BOUNDED: one grouped read of the span through the table's key (it begins with the day; the table holds at most
    MAX_INTERACTION_ROWS), on a connection that cannot write, given up after PRESS_READ_MAX_S. A day is asked for once: a
    read that failed is printed as such and the next trading day's lines cover the span again.

THE PREPARED CHART (2026-12-30; the same flag, PRINTING ONLY, `_say_prepared`). A press is fast when the next chart is
drawn already, on the hidden layer: of 965 switches of that day 96% with such a chart were within 60 ms and 55% without,
and those were a fifth of the switches and 82 of the 116 late ones. perf_beacon has counted since 2026-12-02 what became
of it at each press (`buf:<kind of press>:<outcome>`); only an admin read showed it. Said per kind of press (PRESSES): the
share of charts whose prepared one was shown, and for the rest the page's own reason, the most frequent first.
  * PER CHART, not per press: every chart of a press decides for itself, so the counts are higher than the switches above.
  * A chart that prepares nothing (a cell of a grid, the ticker popup) decides nothing and is in none of these counts; its
    presses are in the switches above, by waiting chart, as `none`.
  * WHEN: each trading day that is over once, the PRINT_DAYS calendar days up to it once per deploy, and today so far with
    the hourly lines. Automated browsers are stored under a name of their own and are not in it.
"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from api.services import perf_beacon as pb

FLAG = "CHART_FIELD_DIGEST_ENABLED"
TARGET_FLAG = "CHART_FIELD_DIGEST_TARGET_PCT"
MIN_FLAG = "CHART_FIELD_DIGEST_MIN_SWITCHES"
TARGET_PCT_DEFAULT = 100.0
MIN_SWITCHES_DEFAULT = 50
STORE_FILE = "chart_field_digest.json"
VERSION = 1
KEEP_DAYS = 90
DAYS_BACK = 7
SLOWEST_N = 20
ALERT_KEY = "chart_field_digest_under_target"
NO_ROOM = "held:no-room"
NO_QUOTA = "no-quota"
#: the log lines (module doc): no line longer than this, and the newest stored days said once per deploy
MAX_LINE = 900
PRINT_DAYS = 7
PREFIX = "[field-digest] "
MARK_SUFFIX = ".said"
AFTER_CLOSE_MIN = 60
#: the presses by device (module doc): the kinds that ask for a chart, the days said together, the read's time limit
PRESSES = ("flip-key", "flip-click", "typed", "tf")
PRESS_SPAN = 14
PRESS_READ_MAX_S = 5.0

_NB = len(pb.SWITCH_BUCKET_EDGES_MS) + 1
_GOAL = pb.SWITCH_BUCKET_EDGES_MS.index(pb.GOAL_MS) + 1
_lock = threading.Lock()


def enabled() -> bool:
    return (os.environ.get(FLAG) or "").strip() == "1"


def target_pct() -> float:
    try:
        v = float(os.environ.get(TARGET_FLAG) or TARGET_PCT_DEFAULT)
        return v if 0.0 <= v <= 100.0 else TARGET_PCT_DEFAULT
    except ValueError:
        return TARGET_PCT_DEFAULT


def min_switches() -> int:
    try:
        return max(1, int(os.environ.get(MIN_FLAG) or MIN_SWITCHES_DEFAULT))
    except ValueError:
        return MIN_SWITCHES_DEFAULT


def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR") or "/data", STORE_FILE)


def _bounds(i: int) -> tuple:
    edges = pb.SWITCH_BUCKET_EDGES_MS
    return (0 if i == 0 else edges[i - 1]), (edges[i] if i < len(edges) else None)


def _share(counts: List[int]) -> Dict[str, Any]:
    total, goal = sum(counts), sum(counts[:_GOAL])
    return {"switches": total, "under_60": goal, "over_60": total - goal,
            "under_60_pct": round(100 * goal / total, 1) if total else None}


def _add(acc: Dict[str, List[int]], key: str, counts: List[int]) -> None:
    cur = acc.setdefault(key, [0] * _NB)
    for i, n in enumerate(counts):
        cur[i] += n


#: the second share of the picture and its current candle: what still feels at once (an edge of the buckets, as GOAL_MS)
LIVE_SOON_MS = 250
_LIVE_SOON = pb.SWITCH_BUCKET_EDGES_MS.index(LIVE_SOON_MS) + 1


def _live_time(counts: List[int]) -> Dict[str, Any]:
    """One histogram of `live`: how many, the shares under GOAL_MS and under LIVE_SOON_MS, and the upper edge of the bucket
    the middle press and the ninth of ten are in (None: the last one, with no upper edge)."""
    n = sum(counts)

    def edge(q: float) -> Optional[int]:
        i = next(i for i in range(_NB) if sum(counts[:i + 1]) >= q * n)
        return pb.SWITCH_BUCKET_EDGES_MS[i] if i < _NB - 1 else None
    if not n:
        return {"presses": 0, "under_60_pct": None, "under_250_pct": None, "middle_under_ms": None, "nine_in_ten_under_ms": None}
    return {"presses": n, "under_60_pct": round(100 * sum(counts[:_GOAL]) / n, 1),
            "under_250_pct": round(100 * sum(counts[:_LIVE_SOON]) / n, 1),
            "middle_under_ms": edge(0.5), "nine_in_ten_under_ms": edge(0.9)}


def _live_floor(candle: List[int], left: List[int]) -> Optional[float]:
    """The share under GOAL_MS with every press that was LEFT counted as late: its candle had not come yet. `candle`'s own share
    leaves those out, and the slowest presses are the likeliest to be left: the true share lies between the two."""
    n = sum(candle) + sum(left)
    return round(100 * sum(candle[:_GOAL]) / n, 1) if n else None


def _live_of(counters: Dict[str, int]) -> Dict[str, Dict[str, dict]]:
    """(2026-12-30) {session: {`all` or a kind of press: {`candle` and `picture` (`_live_time`), `quiet`, `left`, `floor_60_pct`
    (`_live_floor`)}}} of a day's `live:` counters (perf_beacon SWITCH_LIVE); a session with none of them is not in it."""
    acc: Dict[str, Dict[str, Dict[str, List[int]]]] = {}
    for name, hist in pb.named_counts(counters, pb.SWITCH_LIVE_PREFIX, pb.SWITCH_LIVE_KEYS).items():
        trig, what, ses = name.split(":")
        for kind in ("all", trig):
            _add(acc.setdefault(ses, {}).setdefault(kind, {}), what, hist)
    none = [0] * _NB
    return {ses: {kind: {"candle": _live_time(got.get("candle", none)), "picture": _live_time(got.get("picture", none)),
                         "quiet": sum(got.get("quiet", none)), "left": sum(got.get("left", none)),
                         "floor_60_pct": _live_floor(got.get("candle", none), got.get("left", none))}
                  for kind, got in kinds.items()} for ses, kinds in acc.items()}


def build_day(day: str, *, conn=None) -> Dict[str, Any]:
    """The digest of ET day `day` (YYYY-MM-DD) from perf_beacon's store. READ ONLY."""
    own = conn is None
    c = pb._connect() if own else conn
    try:
        rows = c.execute(
            f"SELECT client, tf, dev_store, trig, route, rth, {', '.join(f'b{i}' for i in range(_NB))}, reports, senders"
            " FROM perf_switch_days WHERE day = ?", (day,)).fetchall()
        counters = {name: int(n) for name, n in c.execute(
            "SELECT name, SUM(n) FROM perf_switch_counters WHERE day = ? GROUP BY name", (day,)).fetchall()}
        ds_rows = [r for r in pb._ds_read(c, day)["members"] if r["day"] == day]
    finally:
        if own:
            c.close()
    total = [0] * _NB
    dims: Dict[str, Dict[str, List[int]]] = {d: {} for d in ("client", "trigger", "tf", "route", "store", "session",
                                                             "screen", "rest", "eth")}
    cells, reports, senders = [], 0, 0
    for client, tf, store, trig, route, rth, *rest in rows:
        counts = [int(x) for x in rest[:_NB]]
        reports += int(rest[_NB])
        senders += int(rest[_NB + 1])
        cell = {"client": client, "tf": pb.SWITCH_TF[tf], "store": bool(store), "trigger": pb.SWITCH_TRIGGER[trig],
                "route": pb.SWITCH_ROUTE[route], "rth": bool(rth), "senders": int(rest[_NB + 1]), "n": counts}
        cells.append(cell)
        for i, n in enumerate(counts):
            total[i] += n
        _add(dims["client"], client, counts)
        _add(dims["trigger"], cell["trigger"], counts)
        _add(dims["tf"], cell["tf"], counts)
        _add(dims["route"], cell["route"], counts)
        _add(dims["store"], "on" if store else "off", counts)
        _add(dims["session"], "rth" if rth else "extended", counts)
    # (2026-12-29) the screens: what reports named, and `unknown` for the rest of the day's switches, bucket by bucket
    # (a report's screens never hold more than its cells in any bucket: perf_beacon._validate_split)
    # ...the same for how the chart shown had been waiting, and for the extended-hours copies' switch (a report says it
    # once, for all its samples)
    named_by = {}
    for dim, prefix, names in (("screen", pb.SWITCH_SCREEN_PREFIX, pb.SWITCH_SCREEN), ("rest", pb.SWITCH_REST_PREFIX, pb.SWITCH_REST),
                               ("eth", pb.SWITCH_ETH_PREFIX, pb.SWITCH_ETH)):
        named = named_by[dim] = pb.named_counts(counters, prefix, names)
        rest = [max(0, total[i] - sum(h[i] for h in named.values())) for i in range(_NB)]
        for name, hist in named.items():
            _add(dims[dim], name, hist)
        if any(rest):
            _add(dims[dim], "unknown", rest)
    # (review of #6721) each side of that switch by SESSION, for the comparison of the two: the copies change nothing in
    # regular hours. `extended` is what the reports filed apart (`ethx:`); `rth` is the rest of the side.
    eth_ext = pb.named_counts(counters, pb.SWITCH_ETH_EXT_PREFIX, pb.SWITCH_ETH)
    eth_session = {}
    for side, hist in sorted(named_by["eth"].items()):
        ext = eth_ext.get(side) or [0] * _NB
        eth_session[side] = {"rth": _share([max(0, a - b) for a, b in zip(hist, ext)]), "extended": _share(ext)}
    # (2026-12-29) ...and of each side the charts that show extended hours, by what they were drawn from: the share of the
    # presses an extended-hours copy answered, beside the same charts on the devices without the copies
    eth_from: Dict[str, dict] = {}
    for name, hist in pb.named_counts(counters, pb.SWITCH_ETHP_PREFIX, pb.SWITCH_ETHP_KEYS).items():
        side, frm, ses = name.split(":")
        eth_from.setdefault(side, {}).setdefault(ses, {})[frm] = _share(hist)
    ds_at: Dict[tuple, Dict[str, int]] = {}
    for r in ds_rows:
        for i, n in enumerate(r["n"]):
            if n:
                ds_at.setdefault((r["client"], r["tf"], i), {})[r["ds"]] = ds_at.get((r["client"], r["tf"], i), {}).get(r["ds"], 0) + n
    holds = pb._holds_of(counters)

    def causes(cell: dict, i: int) -> dict:
        got = ds_at.get((cell["client"], cell["tf"], i), {})
        out: Dict[str, Any] = {"ds": [{"ds": k, "switches": v} for k, v in sorted(got.items(), key=lambda kv: (-kv[1], kv[0]))]}
        if cell["route"] == "daily-hold":
            out["hold"] = [{"rule": k.split(":", 1)[1], "over_60": v["all"] - v["under60"]}
                           for k, v in sorted(holds.items()) if k.split(":", 1)[0] == cell["trigger"]
                           and v["all"] - v["under60"] > 0]
        return out

    slowest, left = [], SLOWEST_N
    for i in range(_NB - 1, -1, -1):
        if left <= 0:
            break
        for cell in sorted((x for x in cells if x["n"][i]), key=lambda x: -x["n"][i]):
            if left <= 0:
                break
            k = min(left, cell["n"][i])
            lo, hi = _bounds(i)
            slowest.append({"lo_ms": lo, "hi_ms": hi, "switches": k,
                            **{f: cell[f] for f in ("client", "tf", "store", "trigger", "route", "rth", "senders")},
                            **causes(cell, i)})
            left -= k
    ds_over = sorted(({"client": r["client"], "tf": r["tf"], "ds": r["ds"], "switches": r["switches"],
                       "over_60": r["switches"] - r["under_60"]} for r in ds_rows),
                     key=lambda x: (-x["over_60"], x["client"], x["tf"], x["ds"]))
    no_room = [x for x in ds_over if x["ds"] == NO_ROOM]
    share = _share(total)
    tgt, floor = target_pct(), min_switches()
    insufficient = share["switches"] < floor
    under = (not insufficient) and share["under_60_pct"] is not None and share["under_60_pct"] < tgt
    return {
        "v": VERSION, "day": day, "trading_day": _trading(day), "goal_ms": pb.GOAL_MS, "target_pct": tgt,
        "min_switches": floor, **share, "reports": reports, "senders_at_most": senders,
        "by": {d: {k: _share(v) for k, v in sorted(acc.items())} for d, acc in dims.items()},
        "slowest": slowest, "ds_over_60": [x for x in ds_over if x["over_60"]][:40],
        "eth_ds": pb.eth_ds_counts(counters),
        "eth_reports": pb.eth_report_counts(counters), "eth_session": eth_session, "eth_from": eth_from,
        "live": _live_of(counters),
        "no_room": {"switches": sum(x["switches"] for x in no_room), "over_60": sum(x["over_60"] for x in no_room),
                    "by_client_tf": no_room, "devices": None},
        "counters": {k: counters.get(k, 0) for k in pb.SWITCH_COUNTERS},
        "insufficient": insufficient, "under_target": under,
        "alert": _alert_text(day, share, tgt, slowest) if under else None,
    }


def _trading(day: str) -> bool:
    from api.services.rth_calendar import is_trading_day
    try:
        return is_trading_day(date.fromisoformat(day))
    except ValueError:
        return False


def _alert_text(day: str, share: dict, tgt: float, slowest: List[dict]) -> Dict[str, Any]:
    top = "; ".join(
        f"{g['switches']}x {g['lo_ms']}{'+' if g['hi_ms'] is None else '-' + str(g['hi_ms'])} ms {g['client']} "
        f"{g['tf']} {g['trigger']} route={g['route']} store={'on' if g['store'] else 'off'}"
        + (f" ds={','.join(d['ds'] for d in g['ds'][:3])}" if g.get("ds") else "")
        + (f" hold={','.join(h['rule'] for h in g['hold'])}" if g.get("hold") else "")
        for g in slowest[:5])
    msg = (f"Chart field digest {day}: {share['under_60_pct']}% of {share['switches']} member switches under "
           f"{pb.GOAL_MS} ms (target {tgt:g}%), {share['over_60']} over. Slowest: {top}")
    return {"key": f"{ALERT_KEY}:{day}", "severity": "warning", "message": msg[:1500], "sent": False, "at": None}


def stored() -> Dict[str, dict]:
    try:
        with open(_path(), encoding="ascii") as f:
            got = json.load(f)
        days = got.get("days") if isinstance(got, dict) else None
        return days if isinstance(days, dict) else {}
    except Exception:  # noqa: BLE001 - absent or unreadable: nothing stored
        return {}


def _write(days: Dict[str, dict]) -> None:
    path = _path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = f"{path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp, "w", encoding="ascii") as f:
        json.dump({"v": VERSION, "days": dict(sorted(days.items())[-KEEP_DAYS:])}, f, sort_keys=True)
    os.replace(tmp, path)


def _send(alert: Dict[str, Any], digest: Dict[str, Any], now: float) -> bool:
    """The ops alert sink, WARNING only (never pages: see the module doc), email off."""
    from api.services import chart_health_alerts
    return bool(chart_health_alerts.emit(
        alert["key"], "warning", alert["message"],
        {"day": digest["day"], "under_60_pct": digest["under_60_pct"], "switches": digest["switches"],
         "target_pct": digest["target_pct"]}, email=False))


def _due_days(now: float) -> List[str]:
    today = datetime.fromtimestamp(now, pb._ET).date()
    return [d.isoformat() for d in (today - timedelta(days=k) for k in range(DAYS_BACK, 0, -1)) if _trading(d.isoformat())]


def step(now: Optional[float] = None) -> List[str]:
    """perf_beacon's housekeeping beat. The days digested and stored by this call (oldest first). Off: nothing."""
    try:
        if not enabled():
            return []
        now = time.time() if now is None else now
        with _lock:
            days = stored()
            todo = [d for d in _due_days(now) if d not in days]
            for d in todo:
                dg = build_day(d)
                if dg["alert"] is not None:
                    dg["alert"]["sent"] = _send(dg["alert"], dg, now)
                    dg["alert"]["at"] = round(now, 1)
                dg["stored_at"] = round(now, 1)
                days[d] = dg
            if todo:
                _write(days)
        for d in todo:
            a = days[d].get("alert")
            print(f"[field-digest] {d}: {days[d]['under_60_pct']}% of {days[d]['switches']} under {pb.GOAL_MS} ms"
                  f"{' UNDER TARGET (alert raised)' if a else ''}")
        _say_more(days, todo, now)
        _say_presses(now)
        _say_prepared(now)
        return todo
    except Exception as e:  # noqa: BLE001 - a measurement's digest never takes the housekeeping thread down
        print(f"[field-digest] step failed (non-fatal): {type(e).__name__}")
        return []


# -- the log lines (module doc "THE LOG LINES"): printing only --------------------------------------------------------

def _part(sh: Dict[str, Any]) -> str:
    return f"{sh.get('under_60_pct')}% of {sh.get('switches', 0)} ({sh.get('over_60', 0)} over)"


def _whole(dg: Dict[str, Any]) -> str:
    if not dg.get("switches"):
        return "no switches"
    return f"{dg['under_60_pct']}% of {dg['switches']} under {dg.get('goal_ms', pb.GOAL_MS)} ms ({dg.get('over_60', 0)} over)"


def _dim(dg: Dict[str, Any], key: str) -> str:
    acc = (dg.get("by") or {}).get(key) or {}
    return " | ".join(f"{k} {_part(acc[k])}" for k in sorted(acc, key=lambda k: (-acc[k].get("switches", 0), k))) or "none"


def _eth_dim(dg: Dict[str, Any]) -> str:
    """`by eth copies`: each side's share as `_dim` says it, and for a side reports made up, how many of them: one busy
    member can be a whole side (`unknown` has no count of its own: it is the reports that did not say)."""
    acc = (dg.get("by") or {}).get("eth") or {}
    said = dg.get("eth_reports") or {}

    def one(k: str) -> str:
        n = said.get(k)
        return f"{k} {_part(acc[k])}" + (f" in {n} report{'' if n == 1 else 's'}" if n else "")
    return " | ".join(one(k) for k in sorted(acc, key=lambda k: (-acc[k].get("switches", 0), k))) or "none"


def _eth_sessions(dg: Dict[str, Any]) -> str:
    """The two sides of the switch, each in regular hours and in the extended session: '' when neither side reported."""
    by = dg.get("eth_session") or {}
    parts = [f"{side} {name} {_part(by[side][key])}" for side in ("on", "off") if side in by
             for key, name in (("rth", "rth"), ("extended", "extended")) if by[side][key].get("switches")]
    return " | ".join(parts)


def _eth_from(dg: Dict[str, Any]) -> str:
    """The charts that show extended hours, each side by session and by what they were drawn from ('' when none reported):
    `copy` an extended-hours copy answered alone, `joined` one with a server answer on it by then, `none` no such copy."""
    got = dg.get("eth_from") or {}
    parts = []
    for side in ("on", "off"):
        for key, name in (("ext", "extended"), ("rth", "rth")):
            by = (got.get(side) or {}).get(key) or {}
            said = [f"{frm} {_part(by[frm])}" for frm in reversed(pb.SWITCH_ETHP) if (by.get(frm) or {}).get("switches")]
            if said:
                parts.append(f"{side} {name}: {', '.join(said)}")
    return " | ".join(parts)


def _live_words(t: Dict[str, Any]) -> str:
    if not t.get("presses"):
        return "none"
    middle, nine = (f"under {ms} ms" if ms else f"{pb.SWITCH_BUCKET_EDGES_MS[-1]} ms or more" for ms in (t["middle_under_ms"], t["nine_in_ten_under_ms"]))
    return (f"{t['under_60_pct']}% under {pb.GOAL_MS} ms, {t['under_250_pct']}% under {LIVE_SOON_MS} ms, middle {middle},"
            f" 9 in 10 {nine} ({t['presses']})")


def live_lines(dg: Dict[str, Any], head: str) -> List[str]:
    """(2026-12-30) THE PICTURE AND ITS CURRENT CANDLE, a line for each session that has any press of a moving chart: all of them,
    the same presses' pictures alone, each kind of press (the most used first), and how many had no candle to wait for
    (nothing traded) or were left before it came, with the share under GOAL_MS if those count as late (`_live_floor`). A digest
    without them ([]): a day from before, or none that day."""
    out = []
    for ses, name in (("rth", "regular hours"), ("ext", "extended hours")):
        by = (dg.get("live") or {}).get(ses) or {}
        if "all" not in by:
            continue
        kinds = sorted((k for k in by if k != "all" and by[k]["candle"]["presses"]), key=lambda k: (-by[k]["candle"]["presses"], k))
        said = " | ".join(f"{k} {_live_words(by[k]['candle'])}" for k in kinds)
        left = f"left before it {by['all']['left']}"
        if by["all"]["left"] and by["all"]["candle"]["presses"]:
            left += f" (if late: {by['all']['floor_60_pct']}%)"
        out.append(f"{head} press to picture AND current candle, {name}: {_live_words(by['all']['candle'])}; those pictures alone:"
                   f" {_live_words(by['all']['picture'])}; nothing traded {by['all']['quiet']}, {left}"
                   f"; by press: {said or 'none'}")
    return [s[:MAX_LINE - len(PREFIX)] for s in out]


def _no_room_words(dg: Dict[str, Any]) -> str:
    """The "no room" states each side of the extended-hours copies' switch recorded, or '' when neither recorded any."""
    said = []
    for side in ("on", "off"):
        got = (dg.get("eth_ds") or {}).get(side) or {}
        words = [f"{ds} {got[ds]['switches']} ({got[ds]['over_60']} over)"
                 for ds in (NO_ROOM, NO_QUOTA) if got.get(ds, {}).get("switches")]
        if words:
            said.append(f"{side} {', '.join(words)}")
    return f"; no room: {' | '.join(said)}" if said else ""


def _group(g: Dict[str, Any]) -> str:
    return (f"{g['switches']}x {g['lo_ms']}{'+' if g['hi_ms'] is None else '-' + str(g['hi_ms'])} ms {g['client']} {g['tf']}"
            f" {g['trigger']} route={g['route']} store={'on' if g['store'] else 'off'} {'rth' if g['rth'] else 'extended'}"
            f" senders={g.get('senders')}"
            + (f" ds={','.join(d['ds'] for d in g['ds'][:3])}" if g.get("ds") else "")
            + (f" hold={','.join(h['rule'] for h in g['hold'])}" if g.get("hold") else ""))


def lines(dg: Dict[str, Any]) -> List[str]:
    """One digest as log lines WITHOUT the prefix, each at most MAX_LINE - len(PREFIX) characters: the total, the share
    and count by each dimension, the device-store states with switches over GOAL_MS, and the slowest groups. A day
    with no switch is its total line alone. Pure."""
    day, room = dg["day"], MAX_LINE - len(PREFIX)
    c, nr = dg.get("counters") or {}, dg.get("no_room") or {}
    verdict = "insufficient" if dg.get("insufficient") else "UNDER" if dg.get("under_target") else "met"
    total = (f"{day} total: {_whole(dg)}; target {dg.get('target_pct', 0):g}%: {verdict}; reports {dg.get('reports', 0)};"
             f" senders at most {dg.get('senders_at_most', 0)}; {NO_ROOM} {nr.get('switches', 0)} switches"
             f" ({nr.get('over_60', 0)} over); no sample: " + (", ".join(f"{k} {n}" for k, n in c.items() if n) or "none"))
    if not dg.get("switches"):
        return [total[:room]]
    out = [
        total,
        f"{day} by client: {_dim(dg, 'client')}",
        f"{day} by trigger: {_dim(dg, 'trigger')}",
        f"{day} by tf: {_dim(dg, 'tf')}",
        f"{day} by route: {_dim(dg, 'route')}",
        f"{day} by store: {_dim(dg, 'store')}; by session: {_dim(dg, 'session')}",
    ]
    if "screen" in (dg.get("by") or {}):            # (2026-12-29) a day digested before the screens has no such line
        out.insert(5, f"{day} by screen: {_dim(dg, 'screen')}")
    if "eth" in (dg.get("by") or {}):               # ...nor this one: the extended-hours copies' switch
        out.insert(6, f"{day} by eth copies: {_eth_dim(dg)}{_no_room_words(dg)}")
        if _eth_sessions(dg):                       # ...and, once a side has reported, each side by session
            out.insert(7, f"{day} by eth copies and session: {_eth_sessions(dg)}")
            if _eth_from(dg):                       # ...and what its extended charts were drawn from
                out.insert(8, f"{day} extended charts drawn from: {_eth_from(dg)}")
    states: Dict[str, List[int]] = {}
    for r in dg.get("ds_over_60") or []:
        cur = states.setdefault(r["ds"], [0, 0])
        cur[0] += r["over_60"]
        cur[1] += r["switches"]
    # ...and how many of the day's switches over GOAL_MS they cover: a page that sends no `ds` rows leaves this at 0, and
    # then "none" and the held:no-room count above would read like a finding (the stored digest keeps at most 40 rows)
    carried, over = sum(v[0] for v in states.values()), dg.get("over_60", 0)
    said_states = " | ".join(f"{k} {v[0]} over of {v[1]}" for k, v in sorted(states.items(), key=lambda kv: (-kv[1][0], kv[0])))
    out.append(f"{day} ds states with switches over {pb.GOAL_MS} ms: " + (
        f"none (no switch over {pb.GOAL_MS} ms)" if not over else
        f"{said_states} ({carried} of {over} switches over {pb.GOAL_MS} ms carry a ds)" if carried else
        f"NONE RECORDED: 0 of {over} switches over {pb.GOAL_MS} ms carry a ds, so {NO_ROOM} above is not a measurement"))
    head, said, groups = f"{day} slowest: ", [], dg.get("slowest") or []
    for g in groups:
        more = f" (+{len(groups) - len(said) - 1} more groups)"
        if len(head) + len("; ".join(said + [_group(g)])) + len(more) > room:
            break
        said.append(_group(g))
    left = len(groups) - len(said)
    out.append(head + ("; ".join(said) or "none") + (f" (+{left} more groups)" if left else ""))
    if "rest" in (dg.get("by") or {}):              # (2026-12-29) a day digested before this split has no such line
        out.append(f"{day} by waiting chart: {_dim(dg, 'rest')}")
    out += live_lines(dg, day)                      # (2026-12-30) the picture and its current candle: none before that day
    return [s[:room] for s in out]


def _today(dg: Dict[str, Any], now: float) -> str:
    return f"today so far {dg['day']} {datetime.fromtimestamp(now, pb._ET).strftime('%H:%M')} ET"


def today_rest_line(dg: Dict[str, Any], now: float) -> str:
    """...and by how the chart shown had been waiting, on a line of its own: `today_line` already fills its room."""
    return f"{_today(dg, now)} by waiting chart: {_dim(dg, 'rest')}"


def today_line(dg: Dict[str, Any], now: float) -> str:
    """Today so far as ONE line without the prefix: the share and count, by device store and by session."""
    return (f"{_today(dg, now)}: {_whole(dg)}; by store: {_dim(dg, 'store')};"
            f" by session: {_dim(dg, 'session')}; by eth copies: {_eth_dim(dg)};"
            + (f" by eth copies and session: {_eth_sessions(dg)};" if _eth_sessions(dg) else "") +
            f" by screen: {_dim(dg, 'screen')}")[:MAX_LINE - len(PREFIX)]     # (the long one last: a cut costs its tail)


def _say(rows: List[str]) -> None:
    for s in rows:
        print((PREFIX + s)[:MAX_LINE])


_claimed: set = set()


def _claim(kind: str, tag: str) -> bool:
    """True for ONE caller per (kind, tag) among the web processes that share DATA_DIR: the exclusive create of the mark
    file `<store>.<kind>.<tag>.said` decides, and the winner removes the kind's older marks (one small file per kind).
    A process asks once per (kind, tag). Marks that cannot be written: once per process."""
    if (kind, tag) in _claimed:
        return False
    _claimed.add((kind, tag))
    folder, base = os.path.dirname(_path()) or ".", f"{STORE_FILE}.{kind}."
    mine = base + "".join(ch for ch in tag if ch.isalnum() or ch in "-_")[:64] + MARK_SUFFIX
    try:
        os.close(os.open(os.path.join(folder, mine), os.O_CREAT | os.O_EXCL | os.O_WRONLY))
    except FileExistsError:
        return False
    except OSError:
        return True
    try:
        for name in os.listdir(folder):
            if name.startswith(base) and name.endswith(MARK_SUFFIX) and name != mine:
                os.remove(os.path.join(folder, name))
    except OSError:
        pass
    return True


def _session_hour(now: float) -> Optional[str]:
    """`<ET day>T<hour>` from the open of a trading day's regular session to AFTER_CLOSE_MIN past its close (13:00 on
    an early close; the hour after it says the whole session), else None."""
    from api.services.rth_calendar import RTH_OPEN_MIN, rth_close_min
    t = datetime.fromtimestamp(now, pb._ET)
    if not _trading(t.date().isoformat()):
        return None
    minute, close = t.hour * 60 + t.minute, rth_close_min(int(t.strftime("%Y%m%d")))
    return f"{t.date().isoformat()}T{t.hour:02d}" if RTH_OPEN_MIN <= minute < close + AFTER_CLOSE_MIN else None


def _say_more(days: Dict[str, dict], todo: List[str], now: float) -> None:
    """The breakdown lines of `step()` (module doc "THE LOG LINES"). Prints; changes nothing; never raises."""
    try:
        for d in todo:
            _say(lines(days[d]))
        if _claim("deploy", os.environ.get("RAILWAY_DEPLOYMENT_ID") or "no-deployment-id"):
            rest = [d for d in sorted(days)[-PRINT_DAYS:] if d not in todo]
            if rest:
                _say([f"stored days, said once per deploy: {rest[0]} to {rest[-1]} ({len(rest)} of {len(days)} stored)"])
            for d in rest:
                _say(lines(days[d]))
        # ⛔ NOT UNDER `_lock`, ON PURPOSE: that lock is this module's own, for the read-change-write of the digest file,
        # which this line never touches. `build_day` reads perf_beacon's store through a connection of its own (WAL: a
        # reader beside the one writer), as the admin reads do, and takes none of perf_beacon's locks. The one moment a
        # read can wait out is the store's one-time rebuild after a boot (perf_beacon.migrate), so the line is not
        # asked for then: the hour is left unclaimed and the next beat says it.
        hour = None if pb._migrating.is_set() else _session_hour(now)
        if hour and _claim("hour", hour):
            dg = build_day(hour[:10])
            _say([today_line(dg, now), today_rest_line(dg, now), *live_lines(dg, _today(dg, now))])
            _say(prepared_lines(prepared_rows(dg["day"], dg["day"]).get(dg["day"], {}), _today(dg, now)))   # (last: a read of its own)
    except Exception as e:  # noqa: BLE001 - a log line never costs the digest
        print(f"[field-digest] breakdown lines failed (non-fatal): {type(e).__name__}")


# -- the presses by device (module doc "THE PRESSES BY DEVICE"): printing only ----------------------------------------

_PRESS_TYPES = tuple(pb.RUM_TYPES.index(p) for p in PRESSES)
_NRB = len(pb.RUM_BUCKET_EDGES_MS) + 1
_WITHIN = pb.RUM_BUCKET_EDGES_MS.index(pb.GOAL_MS) + 1      # the buckets a sample of 60 ms or less is in
#: (measure, its words, the kinds of press it is said for)
_PRESS_MEASURES = (
    (pb.RUM_MEASURES.index("content"), "press to chart drawn (content)", _PRESS_TYPES),
    (pb.RUM_MEASURES.index("input"), "press to next paint (input, without typed)",
     tuple(t for t in _PRESS_TYPES if pb.RUM_TYPES[t] != "typed")),
)
#: left out of the classes, each with a line of its own (0: a member's computer)
_RIG, _SMALL = 1, 2
_SMALL_VW = ", ".join(str(pb.RUM_VW.index(w)) for w in ("<=640", "<=1024"))
_PRESS_SQL = (f"SELECT day, measure, itype, cores, mem, CASE WHEN (cohort & {pb._RIG_BIT}) != 0 THEN {_RIG}"
              f" WHEN client IN ('ios', 'android') OR (client != 'desktop' AND vw IN ({_SMALL_VW})) THEN {_SMALL} ELSE 0 END AS apart,"
              f" {', '.join(f'SUM(b{i})' for i in range(_NRB))} FROM perf_interaction_days WHERE day >= ? AND day <= ?"
              f" AND itype IN ({', '.join(str(t) for t in _PRESS_TYPES)}) GROUP BY day, measure, itype, cores, mem, apart")


def press_rows(first: str, last: str) -> tuple:
    """(the presses of ET days `first` to `last`, one row per (day, measure, type, cores, memory, apart) and its
    counts per bucket; how many rows the table holds). READ ONLY; raises when it takes longer than PRESS_READ_MAX_S."""
    conn = pb._connect()
    try:
        conn.execute("PRAGMA query_only=ON")
        stop = time.monotonic() + PRESS_READ_MAX_S
        conn.set_progress_handler(lambda: time.monotonic() >= stop, 10_000)
        return (conn.execute(_PRESS_SQL, (first, last)).fetchall(),
                conn.execute("SELECT COUNT(*) FROM perf_interaction_days").fetchone()[0])
    finally:
        conn.close()


def _press_part(rows: List[tuple], span: bool) -> str:
    """One class's presses: the share within GOAL_MS, the count, the bucket of the median press (of an even number the
    lower one of the middle two)."""
    counts = [sum(int(r[6 + i]) for r in rows) for i in range(_NRB)]
    n = sum(counts)
    if not n:
        return "none"
    i, seen = 0, counts[0]
    while seen < (n + 1) // 2:
        i += 1
        seen += counts[i]
    edges = pb.RUM_BUCKET_EDGES_MS
    median = f"to {edges[0]}" if i == 0 else f"over {edges[-1]}" if i == len(edges) else f"{edges[i - 1]}-{edges[i]}"
    days = len({r[0] for r in rows if any(r[6:])})
    good = sum(counts[:_WITHIN])
    return (f"{round(100 * good / n, 1)}% of {n}" + (f" on {days} day{'' if days == 1 else 's'}" if span else "")
            + f" ({n - good} over, median {median} ms)")


def _packed(head: str, parts: List[str]) -> List[str]:
    """`head` and as many whole parts as a line holds, then `head` again with the next ones: nothing is cut."""
    out: List[str] = []
    for p in parts:
        if out and len(out[-1]) + 3 + len(p) <= MAX_LINE - len(PREFIX):
            out[-1] += f" | {p}"
        else:
            out.append(head + p)
    return out


def press_lines(rows: List[tuple], held: int, first: str, day: str) -> List[str]:
    """`press_rows` of the span `first` to `day` as log lines without the prefix: `day` alone, then the span. Pure."""
    if not rows:
        return [f"{first} to {day} presses by cores and memory: none recorded"]
    out: List[str] = []
    core_order = [*range(1, len(pb.RUM_CORES)), 0]                           # (`unknown` is the first name: said last)
    for name, got, span in ((day, [r for r in rows if r[0] == day], False), (f"{first} to {day}", rows, True)):
        if not got:
            out.append(f"{name} presses by cores and memory: none recorded")
            continue
        for dim, at, names in (("cores", 3, pb.RUM_CORES), ("memory in GB", 4, pb.RUM_MEM)):
            for measure, words, types in _PRESS_MEASURES:
                mine = [r for r in got if r[1] == measure and r[2] in types and not r[5]]
                out += _packed(f"{name} by {dim}, within {pb.GOAL_MS} ms from {words}: ",
                               [f"{names[k]} {_press_part([r for r in mine if r[at] == k], span)}"
                                for k in [*range(1, len(names)), 0]])
        if span:
            measure, words, types = _PRESS_MEASURES[0]
            parts = []
            for k in core_order:
                kinds = [(pb.RUM_TYPES[t], [r for r in got if r[1] == measure and r[2] == t and r[3] == k and not r[5]])
                         for t in types]
                said = ", ".join(f"{kind} {_press_part(rs, False)}" for kind, rs in kinds if any(any(r[6:]) for r in rs))
                parts.append(f"{pb.RUM_CORES[k]} {said or 'none'}")
            out += _packed(f"{name} by cores and press, within {pb.GOAL_MS} ms from {words}: ", parts)
        def left_out(which: int) -> List[List[tuple]]:
            return [[r for r in got if r[1] == m and r[2] in types and r[5] == which] for m, _, types in _PRESS_MEASURES]
        small, rig = left_out(_SMALL), [sum(sum(r[6:]) for r in rs) for rs in left_out(_RIG)]
        out.append(f"{name} phones, tablets and browser windows up to 1024 px, left out above, within {pb.GOAL_MS} ms:"
                   f" content {_press_part(small[0], span)} | input {_press_part(small[1], span)}")
        out.append(f"{name} automated browsers, left out above: {rig[0]} presses (content), {rig[1]} (input)"
                   # (at its ceiling the store drops new reports, and the counts above are then too small)
                   + (f"; the table holds {held} of at most {pb.MAX_INTERACTION_ROWS} rows" if span else ""))
    return out


def _say_presses(now: float) -> None:
    """The newest trading day that is over and the span up to it, once per such day by one web process. Never raises."""
    try:
        due = _due_days(now)
        # (while the store's one-time rebuild runs the day is left unclaimed and the next beat says it, as in _say_more)
        if not due or pb._migrating.is_set() or not _claim("presses", due[-1]):
            return
        first = (date.fromisoformat(due[-1]) - timedelta(days=PRESS_SPAN - 1)).isoformat()
        _say(press_lines(*press_rows(first, due[-1]), first, due[-1]))
    except Exception as e:  # noqa: BLE001 - a log line never costs the digest or the beat
        print(f"[field-digest] press lines failed (non-fatal): {type(e).__name__}"
              + (f" ({e})" if isinstance(e, sqlite3.Error) else ""))      # ("interrupted" = PRESS_READ_MAX_S was over)


# -- what became of the prepared chart (module doc "THE PREPARED CHART"): printing only ---------------------------------

_SHOWN = "flip"      # of perf_beacon RUM_BUFFER: it was shown; every other outcome is the reason it was not
_WHY_N = 12          # the reasons said by name per kind of press


def prepared_rows(first: str, last: str) -> Dict[str, Dict[str, Dict[str, int]]]:
    """{ET day: {kind of press: {outcome: charts}}} of the days `first` to `last`, summed over the clients. READ ONLY."""
    conn = pb._connect()
    try:
        conn.execute("PRAGMA query_only=ON")
        out: Dict[str, Dict[str, Dict[str, int]]] = {}
        for day, name, n in conn.execute(
                "SELECT day, name, SUM(n) FROM perf_switch_counters WHERE day >= ? AND day <= ? AND substr(name, 1, ?) = ?"
                " GROUP BY day, name", (first, last, len(pb.BUFFER_PREFIX), pb.BUFFER_PREFIX)):
            kind, _, why = name[len(pb.BUFFER_PREFIX):].partition(":")
            if kind in PRESSES and why in pb.RUM_BUFFER and n > 0:
                out.setdefault(day, {}).setdefault(kind, {})[why] = int(n)
        return out
    finally:
        conn.close()


def _prepared_part(words: str, by: Dict[str, int]) -> str:
    """One kind of press: the share of its charts shown from the hidden layer, the count, and why the others were not."""
    n, shown = sum(by.values()), by.get(_SHOWN, 0)
    why = sorted(((k, v) for k, v in by.items() if k != _SHOWN), key=lambda kv: (-kv[1], kv[0]))
    said = [f"{k} {v}" for k, v in why[:_WHY_N]]
    if why[_WHY_N:]:
        said.append(f"{len(why) - _WHY_N} more reasons {sum(v for _, v in why[_WHY_N:])}")
    return f"{words} {round(100 * shown / n, 1)}% of {n}" + (f" (not: {', '.join(said)})" if said else "")


def prepared_lines(got: Dict[str, Dict[str, int]], day: str) -> List[str]:
    """One day of `prepared_rows` as log lines without the prefix: all presses together, then each kind. Pure."""
    head = f"{day} prepared chart shown, per chart"
    if not got:
        return [f"{head}: none recorded"]
    whole: Dict[str, int] = {}
    for by in got.values():
        for why, n in by.items():
            whole[why] = whole.get(why, 0) + n
    return _packed(f"{head}: ", [_prepared_part("all", whole), *(_prepared_part(k, got[k]) for k in PRESSES if k in got)])


def _say_prepared(now: float) -> None:
    """The newest trading day that is over, once; and once per deploy the PRINT_DAYS calendar days up to it. One web
    process says each. Never raises."""
    try:
        due = _due_days(now)
        if not due or pb._migrating.is_set():                 # (the store's one-time rebuild: the next beat says it)
            return
        last = date.fromisoformat(due[-1])
        new_day = _claim("prepared", due[-1])
        if _claim("prepared-deploy", os.environ.get("RAILWAY_DEPLOYMENT_ID") or "no-deployment-id"):
            days = [(last - timedelta(days=i)).isoformat() for i in range(PRINT_DAYS - 1, -1, -1)]
        elif new_day:
            days = [due[-1]]
        else:
            return
        got = prepared_rows(days[0], days[-1])
        _say([s for d in days if d in got or _trading(d) for s in prepared_lines(got.get(d, {}), d)])
    except Exception as e:  # noqa: BLE001 - a log line never costs the digest or the beat
        print(f"[field-digest] prepared chart lines failed (non-fatal): {type(e).__name__}")


def read(days: int = 14, now: Optional[float] = None) -> Dict[str, Any]:
    """The admin read: per trading day of the last `days` (newest first) the stored digest, or one computed now
    (`stored` false; its `alert` is what WOULD be raised, never sent), and today so far. READ ONLY."""
    now = time.time() if now is None else now
    n = max(1, min(int(days), pb.SWITCH_RETENTION_DAYS))
    st = stored()
    today = datetime.fromtimestamp(now, pb._ET).date()
    out = []
    conn = pb._connect()
    try:
        for k in range(1, n + 1):
            d = (today - timedelta(days=k)).isoformat()
            if d in st:
                out.append({**st[d], "stored": True})
            elif _trading(d):
                out.append({**build_day(d, conn=conn), "stored": False})
        cur = {**build_day(today.isoformat(), conn=conn), "stored": False, "partial": True}
    finally:
        conn.close()
    return {"enabled": enabled(), "target_pct": target_pct(), "min_switches": min_switches(), "goal_ms": pb.GOAL_MS,
            "today": cur, "days": out, "alerts": [{"day": x["day"], **x["alert"]} for x in out if x.get("alert")],
            "legend": LEGEND}


LEGEND: Dict[str, str] = {
    "under_60": "members' switches UNDER 60 ms, press to every chart of the group drawn with bars (the store's buckets "
                "split at 60 with 60 itself above: the field-switches page's share)",
    "by": "the same share by client, trigger, timeframe class, route, device store (on/off), session (rth/extended) and "
          "screen (2026-12-29 onward: the screen the press was made on, GET /api/admin/perf/field-switches `legend.screens`; "
          "`unknown` = the day's switches no report put on a screen), rest (2026-12-29 onward: how the chart the press showed "
          "had been waiting: none = every chart was drawn for the press, awake = one drawn ahead was shown, resting = one shown "
          "had gone to rest (visibility: hidden), so its whole subtree was restyled in the press's frame; `unknown` "
          "likewise) and eth (the extended-hours copies switched on for "
          "the device: on / off among device-store pages, no-store, unknown = reports that did not say)",
    "eth_reports": "how many reports made up each side of that switch (on / off / no-store): one busy member can be a whole side",
    "eth_session": "each side's share in regular hours (`rth`) and in the extended session (`extended`): the copies change "
                   "nothing in regular hours",
    "eth_ds": "the device-store states recorded by reports that said the extended-hours copies are on / off for the device: "
              "{side: {ds: {switches, over_60}}}; a state is per report's `ds` rows (client and timeframe class summed)",
    "slowest": "the slowest switches read from the top of the merged histogram down, grouped by bucket and combination "
               "until 20 are covered; ds / hold are the causes recorded for the same client + timeframe class in that "
               "bucket (ds) and the trigger's hold rules with switches over 60 ms (daily-hold route). Not a per-switch "
               "join: nothing per switch is stored",
    "no_room": "switches made while the device store stood in held:no-room (#5113). devices: null, because no report "
               "carries a device id",
    "alert": "a day under target_pct with at least min_switches switches: one WARNING in the admin alert feed "
             "(GET /api/admin/bars/alerts; never paged or emailed) and kept here. stored false: computed now, not sent",
    "days": "trading days only; today is so far (partial) and never alerted",
}
