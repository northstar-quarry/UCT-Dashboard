"""Chart IQ v6 state table: one compact row per (ticker, session), read from the nightly v6 pack (roadmap item 5).

The nightly builder (tools/chart_iq_nightly_v6.py) runs v6 over the universe after the close and, for every chart, keeps
the FULL payload for the latest session (pack_v6 `reads`) plus one compact STATE ROW per ticker per session (`state`, with
history). The state row is what the cross-sectional features read: the "at a trigger" list (item 6), "what changed
overnight" (item 7) and state alerts (item 8). It carries facts and the chart's own levels only: no score, no odds.

Row (columns, so a scan is one indexed SELECT; `extra` holds the words and the rest as JSON):
  ticker, asof, version                       who, which session, which engine build
  close, atr, atr_pct, adr_pct                the plan's numbers
  trend, trend_tone, cycle, cycle_tone        trend_state.label / tone, cycle_now.phase / tone
  candle_id                                   candle_now.id (the event the now-chip names)
  pattern, pattern_id, pattern_stage          the current base (pattern area shape, detail.current): name, mark id,
  pivot, base_low                             detail.state (forming / retest / fired / open ...), pivot and base low
  trigger, trigger_src, trigger_state,        plan.trigger: price, source (pivot / day high / setup / trigger level /
  trigger_dist_pct, trigger_dist_atr,         candle), waiting / fired, distance over the close, its mark id
  trigger_id
  fails_below                                 plan.fails_below.price
  stop_tight, stop_tight_pct                  plan.stops kind tight
  stop_struct, stop_struct_pct, stop_struct_id  plan.stops kind structure (the structural stop)
  support, support_id, support_dist_atr       the nearest drawn S/R support at or under the close (near edge)
  resistance, resistance_id, resistance_dist_atr  the nearest drawn S/R resistance at or over the close
  room_pct                                    plan.room.pct
  plan_status                                 "trigger" / "no trigger"
  rs_rating, rs_new_high, group_rank, er_days context strip numbers (held reads; NULL when not held)
  focus_ids                                   JSON list: the Focus view's mark ids (compose.focus_marks)
  gaps                                        JSON list: the key unfilled gaps (near the close or detail.key)
  extra                                       JSON: read_line, candle text / confirm / cancel, cycle line, the plan
                                              summary, the context numbers

Read API (all never raise; `db` = a path or an open sqlite3 connection, default the installed v6 pack):
  latest(ticker, db=None) -> row | None                 the newest session's row for one ticker
  history(ticker, n=20, db=None) -> [row, ...]          newest first
  sessions(n=20, db=None) -> ["YYYY-MM-DD", ...]        the sessions the table holds, newest first
  diff(day_a, day_b, tickers=None, db=None) -> [transition, ...]
        what changed from session A to session B per ticker, as typed transitions (see TRANSITIONS)
  scan(asof=None, at_trigger=True, max_dist_atr=0.5, ..., db=None) -> [row, ...]
        the "at a trigger" list: rows whose live trigger sits within max_dist_atr ATR over the close, sorted by the
        tight stop's distance (tightest first), never by a score
The member-facing daily loop (items 6 and 7: pivot / key gap edge / structural S/R triggers, the size at the member's
risk %, "what changed overnight" with 2-session persistence) is daily.py, over these same reads.
"""
from __future__ import annotations

import json
import sqlite3
from typing import Iterable, Optional

FOCUS_GAP_ATR = 2.0          # compose.FOCUS_GAP_ATR: a gap this close to the close is a key gap ...
KEY_GAPS_MAX = 4             # ... at most this many, nearest first (plus any the gap area marked detail.key)
CANDLE_TEXT_MAX = 200
SCAN_LIMIT = 500

COLUMNS = (
    ("ticker", "TEXT NOT NULL"), ("asof", "TEXT NOT NULL"), ("version", "TEXT"),
    ("close", "REAL"), ("atr", "REAL"), ("atr_pct", "REAL"), ("adr_pct", "REAL"),
    ("trend", "TEXT"), ("trend_tone", "TEXT"), ("cycle", "TEXT"), ("cycle_tone", "TEXT"), ("candle_id", "TEXT"),
    ("pattern", "TEXT"), ("pattern_id", "TEXT"), ("pattern_stage", "TEXT"), ("pivot", "REAL"), ("base_low", "REAL"),
    ("trigger", "REAL"), ("trigger_src", "TEXT"), ("trigger_state", "TEXT"), ("trigger_dist_pct", "REAL"),
    ("trigger_dist_atr", "REAL"), ("trigger_id", "TEXT"),
    ("fails_below", "REAL"),
    ("stop_tight", "REAL"), ("stop_tight_pct", "REAL"),
    ("stop_struct", "REAL"), ("stop_struct_pct", "REAL"), ("stop_struct_id", "TEXT"),
    ("support", "REAL"), ("support_id", "TEXT"), ("support_dist_atr", "REAL"),
    ("resistance", "REAL"), ("resistance_id", "TEXT"), ("resistance_dist_atr", "REAL"),
    ("room_pct", "REAL"), ("plan_status", "TEXT"),
    ("rs_rating", "INTEGER"), ("rs_new_high", "INTEGER"), ("group_rank", "INTEGER"), ("er_days", "INTEGER"),
    ("focus_ids", "TEXT"), ("gaps", "TEXT"), ("extra", "TEXT"),
)
COLUMN_NAMES = tuple(c for c, _ in COLUMNS)
JSON_COLUMNS = ("focus_ids", "gaps", "extra")

SCHEMA = (
    "CREATE TABLE IF NOT EXISTS state (%s, PRIMARY KEY (ticker, asof))" % ", ".join("%s %s" % c for c in COLUMNS),
    "CREATE INDEX IF NOT EXISTS state_asof ON state (asof)",
)

# diff() transition kinds, in the order a ticker's transitions are listed
TRANSITIONS = (
    "pattern_new",        # a current base appeared (B has one, A had none or another)
    "pattern_gone",       # A's current base is no longer current in B
    "pattern_stage",      # the same base changed stage (forming -> fired, ...)
    "trigger_new",        # B has a live trigger and A had none (or a different one)
    "trigger_fired",      # the trigger state went waiting -> fired, or the close crossed A's trigger
    "trigger_gone",       # A's trigger is gone in B
    "support_lost",       # B's close is under A's nearest support (A closed at or over it)
    "resistance_cleared", # B's close is over A's nearest resistance (A closed at or under it)
    "gap_filled",         # a key gap in A is not a key gap in B and B's close is through it
    "trend_change",       # trend label changed
    "cycle_change",       # cycle phase changed
)


def ensure_schema(conn: sqlite3.Connection) -> None:
    for s in SCHEMA:
        conn.execute(s)


# ------------------------------------------------------------------------------------------- row from a payload

def _num(x) -> Optional[float]:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or x != x:
        return None
    return float(x)


def _r(x, nd=4) -> Optional[float]:
    v = _num(x)
    return None if v is None else round(v, nd)


def row_from_payload(p: dict) -> Optional[dict]:
    """The compact state row of one v6 payload (contract shape; the payload is not modified). None for an error payload
    or one without bars. Pure: reads only the payload."""
    if not isinstance(p, dict) or "error" in p or not p.get("bars"):
        return None
    from api.services.chart_iq.v6 import compose as K
    areas = K.default_areas(p.get("areas"))       # v6.13: the default sensitivity level's marks (every gap, as before)
    plan = p.get("plan") or {}
    ctx = p.get("context") or {}
    bars = p["bars"]
    close = _num(plan.get("close"))
    if close is None:
        close = _num(bars[-1].get("c"))
    atr = _num(plan.get("atr")) or K._payload_atr(p) or None
    row = {c: None for c in COLUMN_NAMES}
    row.update(ticker=str(p.get("ticker") or "").upper(), asof=p.get("asof"), version=p.get("version"),
               close=_r(close), atr=_r(atr), atr_pct=_r(plan.get("atr_pct"), 2), adr_pct=_r(plan.get("adr_pct"), 2))
    ts, cy, cn = p.get("trend_state") or {}, p.get("cycle_now") or {}, p.get("candle_now") or {}
    row.update(trend=ts.get("label"), trend_tone=ts.get("tone"), cycle=cy.get("phase"), cycle_tone=cy.get("tone"),
               candle_id=cn.get("id"))

    shapes = [m for m in areas.get("pattern") or [] if m.get("type") in K.SHAPES and m.get("role") == "bull"
              and (m.get("detail") or {}).get("current", True)]
    if shapes:
        s = shapes[0]
        d = s.get("detail") or {}
        row.update(pattern=d.get("name") or s.get("label"), pattern_id=s.get("id"),
                   pattern_stage=d.get("state") or s.get("status"), pivot=_r(d.get("pivot")), base_low=_r(d.get("low")))

    trig = plan.get("trigger") or {}
    if trig:
        row.update(trigger=_r(trig.get("price")), trigger_src=trig.get("source"), trigger_state=trig.get("state"),
                   trigger_dist_pct=_r(trig.get("dist_pct"), 2), trigger_dist_atr=_r(trig.get("dist_atr"), 2),
                   trigger_id=trig.get("mark_id"))
    row["fails_below"] = _r((plan.get("fails_below") or {}).get("price"))
    for st in plan.get("stops") or []:
        if st.get("kind") == "tight":
            row.update(stop_tight=_r(st.get("price")), stop_tight_pct=_r(st.get("pct"), 2))
        elif st.get("kind") == "structure":
            row.update(stop_struct=_r(st.get("price")), stop_struct_pct=_r(st.get("pct"), 2),
                       stop_struct_id=st.get("mark_id"))
    row["room_pct"] = _r((plan.get("room") or {}).get("pct"), 2)
    row["plan_status"] = plan.get("status")

    sup = res = None
    if close is not None:
        for m in areas.get("sr") or []:
            np_ = K.near_price(m)
            iv = K.interval(m)
            if np_ is None or iv is None:
                continue
            if m.get("role") == "support" and (np_ <= close or iv[0] <= close <= iv[1]):
                if sup is None or np_ > K.near_price(sup):
                    sup = m
            elif m.get("role") == "resistance" and (np_ >= close or iv[0] <= close <= iv[1]):
                if res is None or np_ < K.near_price(res):
                    res = m
        if sup is not None:
            sp = K.near_price(sup)
            row.update(support=_r(sp), support_id=sup.get("id"),
                       support_dist_atr=_r((close - sp) / atr, 2) if atr else None)
        if res is not None:
            rp = K.near_price(res)
            row.update(resistance=_r(rp), resistance_id=res.get("id"),
                       resistance_dist_atr=_r((rp - close) / atr, 2) if atr else None)

    rs = ctx.get("rs_rating") or {}
    row["rs_rating"] = int(rs["rating"]) if isinstance(rs, dict) and _num(rs.get("rating")) is not None else None
    rl = ctx.get("rs_line") or {}
    row["rs_new_high"] = (1 if rl.get("new_high") else 0) if isinstance(rl, dict) and rl else None
    grp = ctx.get("group") or {}
    row["group_rank"] = int(grp["rank"]) if isinstance(grp, dict) and _num(grp.get("rank")) is not None else None
    er = ctx.get("earnings") or {}
    row["er_days"] = int(er["days"]) if isinstance(er, dict) and _num(er.get("days")) is not None else None

    try:
        focus = [m["id"] for m in K.focus_marks(p)]
    except Exception:  # noqa: BLE001  the row is still useful without the Focus ids
        focus = []
    gaps = []
    if close is not None:
        for m in areas.get("gap") or []:
            d = m.get("detail") or {}
            if m.get("lo") is None or m.get("hi") is None or d.get("sliver") or m.get("status") == "filled":
                continue
            dist = K._gap_dist(m, close)
            if d.get("key") or (atr and dist <= FOCUS_GAP_ATR * atr):
                gaps.append((dist, {"id": m["id"], "lo": m["lo"], "hi": m["hi"], "dir": d.get("dir"),
                                    "label": m.get("label"), "status": m.get("status"), "state": d.get("state"),
                                    "event": d.get("event"), "tagged": bool(d.get("tagged")) if "tagged" in d else None,
                                    "dist_atr": _r(dist / atr, 2) if atr else None}))
        gaps = [g for _, g in sorted(gaps, key=lambda x: x[0])[:KEY_GAPS_MAX]]
    row["focus_ids"] = focus
    row["gaps"] = gaps
    last = bars[-1] if isinstance(bars[-1], dict) else {}
    row["extra"] = {
        "read_line": p.get("read_line"),
        # the as-of bar's range (daily.py: a gap tagged today; the trigger-day-low stop of a gap / S/R trigger)
        "bar": {"h": _r(last.get("h")), "l": _r(last.get("l"))},
        # the structural kind sr.tag_structural gave the nearest support / resistance (hold / reclaim / pressing /
        # breakout / base-floor / gap-low / hve), None when the level is not a structural one (daily.py's S/R reclaim)
        "sr_kind": {"support": ((sup or {}).get("detail") or {}).get("structural"),
                    "resistance": ((res or {}).get("detail") or {}).get("structural")},
        "candle": {"text": (cn.get("text") or "")[:CANDLE_TEXT_MAX], "confirm": cn.get("confirm"),
                   "cancel": cn.get("cancel")} if cn else None,
        "cycle_line": cy.get("line"),
        "plan": {k: plan.get(k) for k in ("status", "note", "trigger", "fails_below", "stops", "room", "structure_note",
                                          "room_note", "anatomy")} if plan else None,
        "context": {k: ctx.get(k) for k in ("rs_rating", "rs_line", "group", "earnings", "stretch", "dollar_volume",
                                            "line")} if ctx else None,
    }
    return row


def to_db(row: dict) -> tuple:
    return tuple(json.dumps(row.get(c), separators=(",", ":")) if c in JSON_COLUMNS else row.get(c)
                 for c in COLUMN_NAMES)


def write_rows(conn: sqlite3.Connection, rows: Iterable[dict]) -> int:
    ensure_schema(conn)
    n = 0
    sql = "INSERT OR REPLACE INTO state (%s) VALUES (%s)" % (",".join(COLUMN_NAMES), ",".join("?" * len(COLUMN_NAMES)))
    for r in rows:
        if r and r.get("ticker") and r.get("asof"):
            conn.execute(sql, to_db(r))
            n += 1
    return n


def prune(conn: sqlite3.Connection, keep_sessions: int) -> int:
    """Keep the newest `keep_sessions` sessions; returns rows removed."""
    days = [d for (d,) in conn.execute("SELECT DISTINCT asof FROM state ORDER BY asof DESC")]
    if len(days) <= keep_sessions:
        return 0
    cut = days[keep_sessions - 1]
    return conn.execute("DELETE FROM state WHERE asof < ?", (cut,)).rowcount


# ------------------------------------------------------------------------------------------------------ reading

def _open(db):
    """(connection, owned). `db`: an open connection, a path, or None (the installed v6 pack's reader)."""
    if isinstance(db, sqlite3.Connection):
        return db, False
    if db is None:
        from api.services.chart_iq import pack_v6
        if not pack_v6.enabled():
            return None, False
        return pack_v6._reader(), False
    return sqlite3.connect("file:%s?mode=ro" % str(db).replace("\\", "/"), uri=True, timeout=5), True


def _row(cur, r) -> dict:
    out = dict(zip([d[0] for d in cur.description], r))
    for c in JSON_COLUMNS:
        if isinstance(out.get(c), str):
            try:
                out[c] = json.loads(out[c])
            except ValueError:
                pass
    return out


def _query(db, sql: str, args=()) -> list:
    try:
        conn, owned = _open(db)
        if conn is None:
            return []
        try:
            cur = conn.execute(sql, args)
            return [_row(cur, r) for r in cur.fetchall()]
        finally:
            if owned:
                conn.close()
    except Exception:  # noqa: BLE001  a missing table / file is "nothing held"
        return []


def latest(ticker: str, db=None) -> Optional[dict]:
    rows = _query(db, "SELECT * FROM state WHERE ticker=? ORDER BY asof DESC LIMIT 1", (str(ticker).upper(),))
    return rows[0] if rows else None


def history(ticker: str, n: int = 20, db=None) -> list:
    return _query(db, "SELECT * FROM state WHERE ticker=? ORDER BY asof DESC LIMIT ?", (str(ticker).upper(), int(n)))


def sessions(n: int = 20, db=None) -> list:
    return [r["asof"] for r in _query(db, "SELECT DISTINCT asof FROM state ORDER BY asof DESC LIMIT ?", (int(n),))]


def _crossed_down(close, level) -> bool:
    return close is not None and level is not None and close < level


def _crossed_up(close, level) -> bool:
    return close is not None and level is not None and close > level


def transitions(a: Optional[dict], b: Optional[dict]) -> list:
    """The typed transitions of one ticker from row A (earlier session) to row B (later). Pure."""
    out = []
    if not b:
        return out
    a = a or {}
    tk = b.get("ticker")

    def add(kind, before, after, text):
        out.append({"ticker": tk, "kind": kind, "from": a.get("asof"), "to": b.get("asof"), "before": before,
                    "after": after, "text": text})

    if b.get("pattern_id") and b.get("pattern_id") != a.get("pattern_id"):
        add("pattern_new", a.get("pattern"), b.get("pattern"),
            "New %s (%s), pivot %s" % (b.get("pattern"), b.get("pattern_stage"), b.get("pivot")))
    if a.get("pattern_id") and a.get("pattern_id") != b.get("pattern_id"):
        add("pattern_gone", a.get("pattern"), b.get("pattern"), "%s no longer current" % a.get("pattern"))
    if a.get("pattern_id") and a.get("pattern_id") == b.get("pattern_id") and a.get("pattern_stage") != b.get("pattern_stage"):
        add("pattern_stage", a.get("pattern_stage"), b.get("pattern_stage"),
            "%s: %s -> %s" % (b.get("pattern"), a.get("pattern_stage"), b.get("pattern_stage")))
    fired = (a.get("trigger") is not None and a.get("trigger_state") == "waiting"
             and not _crossed_up(a.get("close"), a.get("trigger"))
             and (b.get("trigger_state") == "fired" or _crossed_up(b.get("close"), a.get("trigger"))))
    if fired:
        add("trigger_fired", a.get("trigger"), b.get("close"), "Closed over the trigger %s" % a.get("trigger"))
    elif b.get("trigger") is not None and (a.get("trigger") is None or a.get("trigger_id") != b.get("trigger_id")):
        add("trigger_new", a.get("trigger"), b.get("trigger"),
            "Trigger %s (%s)" % (b.get("trigger"), b.get("trigger_src")))
    elif a.get("trigger") is not None and b.get("trigger") is None:
        add("trigger_gone", a.get("trigger"), None, "Trigger %s gone" % a.get("trigger"))
    # a level counts as lost / cleared only when A closed on its own side of it (a close inside a band, under its near
    # edge, is not a new loss the next day)
    if not _crossed_down(a.get("close"), a.get("support")) and _crossed_down(b.get("close"), a.get("support")):
        add("support_lost", a.get("support"), b.get("close"), "Lost support %s" % a.get("support"))
    if not _crossed_up(a.get("close"), a.get("resistance")) and _crossed_up(b.get("close"), a.get("resistance")):
        add("resistance_cleared", a.get("resistance"), b.get("close"), "Closed over resistance %s" % a.get("resistance"))
    b_gaps = {g.get("id") for g in b.get("gaps") or []}
    for g in a.get("gaps") or []:
        if g.get("id") in b_gaps or b.get("close") is None:
            continue
        through = (g.get("dir") == "up" and b["close"] < (g.get("lo") or 0)) or \
                  (g.get("dir") == "down" and b["close"] > (g.get("hi") or float("inf")))
        if through:
            add("gap_filled", g.get("label"), b.get("close"), "%s filled" % g.get("label"))
    if a.get("trend") and b.get("trend") and a["trend"] != b["trend"]:
        add("trend_change", a["trend"], b["trend"], "%s -> %s" % (a["trend"], b["trend"]))
    if a.get("cycle") and b.get("cycle") and a["cycle"] != b["cycle"]:
        add("cycle_change", a["cycle"], b["cycle"], "%s -> %s" % (a["cycle"], b["cycle"]))
    order = {k: i for i, k in enumerate(TRANSITIONS)}
    return sorted(out, key=lambda t: order.get(t["kind"], 99))


def diff(day_a: str, day_b: str, tickers: Optional[Iterable[str]] = None, db=None) -> list:
    """Every typed transition from session `day_a` to session `day_b` (A earlier), over `tickers` (default: every ticker
    held on day B). A ticker with no row on A gets only the "new" transitions of B."""
    want = sorted({str(t).upper() for t in tickers}) if tickers is not None else None
    sql = "SELECT * FROM state WHERE asof=?"
    args_b: tuple = (day_b,)
    if want is not None:
        if not want:
            return []
        sql += " AND ticker IN (%s)" % ",".join("?" * len(want))
        args_b += tuple(want)
    rows_b = _query(db, sql, args_b)
    rows_a = {r["ticker"]: r for r in _query(db, sql, (day_a,) + args_b[1:])}
    out = []
    for b in sorted(rows_b, key=lambda r: r["ticker"]):
        out += transitions(rows_a.get(b["ticker"]), b)
    return out


def scan(asof: Optional[str] = None, at_trigger: bool = True, max_dist_atr: float = 0.5,
         trigger_src: Optional[Iterable[str]] = None, pattern: Optional[str] = None, min_rs: Optional[int] = None,
         max_atr_pct: Optional[float] = None, min_er_days: Optional[int] = None, exclude_downtrend: bool = True,
         limit: int = SCAN_LIMIT, db=None) -> list:
    """The "at a trigger" list for one session (default the newest held): rows with a WAITING trigger within
    `max_dist_atr` ATR over the close (at_trigger=True), filtered by trigger source / pattern name / RS floor / ATR%
    ceiling / sessions to earnings, sorted by the tight stop's distance in % (tightest first), then ticker. Facts only:
    never sorted or filtered by a score."""
    if asof is None:
        s = sessions(1, db=db)
        if not s:
            return []
        asof = s[0]
    where, args = ["asof=?"], [asof]
    if at_trigger:
        where += ["trigger IS NOT NULL", "trigger_state='waiting'", "trigger_dist_atr IS NOT NULL",
                  "trigger_dist_atr>=0", "trigger_dist_atr<=?"]
        args.append(float(max_dist_atr))
    if trigger_src:
        srcs = list(trigger_src)
        where.append("trigger_src IN (%s)" % ",".join("?" * len(srcs)))
        args += srcs
    if pattern:
        where.append("lower(pattern)=lower(?)")
        args.append(pattern)
    if min_rs is not None:
        where.append("rs_rating>=?")
        args.append(int(min_rs))
    if max_atr_pct is not None:
        where.append("atr_pct<=?")
        args.append(float(max_atr_pct))
    if min_er_days is not None:
        where.append("(er_days IS NULL OR er_days>=?)")
        args.append(int(min_er_days))
    if exclude_downtrend:
        where.append("(trend_tone IS NULL OR trend_tone!='down')")
    sql = ("SELECT * FROM state WHERE %s ORDER BY (stop_tight_pct IS NULL), stop_tight_pct, ticker LIMIT ?"
           % " AND ".join(where))
    args.append(int(limit))
    return _query(db, sql, tuple(args))
