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
made up each side; `eth_session`: each side in regular hours and in the extended session);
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
    screen (computed now from perf_beacon's store, read only), and a second one: by how the chart shown had been waiting.
ONE WEB PROCESS SAYS EACH: web runs several processes, each with this beat, so "once" is decided by the exclusive
create of a small mark file beside the store (`_claim`; one file per kind, the older one removed). Built only from what a
digest holds: names from perf_beacon's fixed lists and whole numbers. No ticker, no id, nothing per member exists there
to print. A failure here is printed and never reaches the digest (`_say_more`).
"""
from __future__ import annotations

import json
import os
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
        "eth_reports": pb.eth_report_counts(counters), "eth_session": eth_session,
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
            _say([today_line(dg, now), today_rest_line(dg, now)])
    except Exception as e:  # noqa: BLE001 - a log line never costs the digest
        print(f"[field-digest] breakdown lines failed (non-fatal): {type(e).__name__}")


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
