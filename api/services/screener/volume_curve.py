"""The market-wide TIME-OF-DAY VOLUME CURVE behind "volume vs usual by now".

Design: ``docs/superpowers/specs/2026-10-15-screener-live-relative-volume-design.md``
(approach A, approved 2026-10-15).

ONE SENTENCE: each night, from the 5-minute bars already stored for the most liquid
names, learn what share of a regular session's volume is typically done by each minute
after the open, so that intraday

    rvol_live = today_vol / (avg_volume_30d * share(minute_now))

reads about 3x for a name trading three times its usual pace at 10:00, at 13:00 and at
the close alike. Today's volume over a full-day average (approach C) reads ~0.8x at
10:00 for that same name, which is the failure this exists to remove.

WHAT THE CURVE IS, PRECISELY
----------------------------
* ``curve[m]`` for ``m = 0..390`` is the median, over (ticker, session) samples, of the
  cumulative share of that session's REGULAR-SESSION volume done by minute ``m`` after
  09:30 ET. Knots are the 5-minute bar boundaries (a bar stamped 09:30 is done by minute
  5); minutes between knots are linear.
* Forced monotonic (a running maximum: medians of cumulative shares can dip by a hair
  across slots) and pinned ``curve[0] = 0.0``, ``curve[390] = 1.0``.
* Built from FULL sessions only. A half-day, a holiday or a session missing any of its
  78 regular-session 5-minute bars contributes nothing; today's developing session is
  never read (the anchor contract, ``live_tier`` module docstring).

⚠️ KNOWN APPROXIMATIONS, stated rather than hidden. The share is of the regular-session
5-minute bars; the denominator ``avg_volume_30d`` is a daily-bar mean, and the live
numerator ``today_vol`` comes from the full-market snapshot. Premarket prints and the
closing cross sit on different sides of that line, so a name with heavy premarket
volume reads a little high early and the last minutes read a little high before the
cross prints. One U-shaped curve for every stock is approach A's stated weakness;
APPROACH B (built 2026-10-15) answers it for the names with the history: the same
nightly also stores, for each liquid ticker with ``PER_TICKER_MIN_SESSIONS`` full
sessions, its OWN 79-knot curve (blended toward the market's while the sample is
short), in ``screener_volume_curve_ticker`` keyed by the market build id. The live
tier, the chart header and the watchlist all read the ticker's own share when there
is one and the market share otherwise.

STORAGE: one small side table in ``screener.db``, created on first write (the
``snapshot_db.record_build_run`` pattern), newest ``KEEP`` rows kept. A night that
cannot assemble ``MIN_SAMPLES`` samples writes NOTHING and the previous curve stands.
"""
from __future__ import annotations

import json
import logging
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services.screener import snapshot_db

log = logging.getLogger(__name__)

ET = ZoneInfo("America/New_York")

TABLE = "screener_volume_curve"
KEEP = 30

#: A regular session's length in minutes, and the 5-minute bars inside it.
FULL_SESSION_MIN = 390
BAR_MIN = 5
BARS_PER_SESSION = FULL_SESSION_MIN // BAR_MIN          # 78

#: How many completed full sessions the nightly reads back.
SESSIONS = 20
#: How many of the most liquid snapshot names are sampled (those with 5-min history).
TOP_N = 300
#: ⛔ Below this many (ticker, session) samples the night REFUSES and keeps the previous
#: curve. 50 names x 10 sessions: a median over fewer is a number about a handful of days.
MIN_SAMPLES = 500

#: ⭐ The first 15 minutes are suppressed: the curve's share there is a few percent and
#: the ratio swings wildly, so the column reads blank ("too early") rather than 40x.
SUPPRESS_FIRST_MIN = 15

#: ⭐ APPROACH B — PER-STOCK CURVES. A liquid name with at least this many full
#: sessions of complete 5-minute bars also gets its OWN curve, stored as its 79 knot
#: shares (not 391 minutes) keyed by the market curve's build id. Below it, the name
#: reads the market curve. Between it and ``SESSIONS`` the ticker's knots are blended
#: toward the market's (``blend_knots``, weight ``sessions / SESSIONS``).
PER_TICKER_MIN_SESSIONS = 15
TICKER_TABLE = "screener_volume_curve_ticker"

#: ⭐ RVOL ONE DEFINITION (2026-11-30). The level RVOL divides by: each ticker's mean FULL regular-hours
#: volume (the sum of its 78 5m bars) over up to this many completed full sessions, in a sibling table keyed
#: by the market build id. The numerator is the same quantity so far today (bars-api ``/internal/rth-volume``)
#: and the share is the curve above, so all three are regular-hours 5m volume:
#:
#:     rvol = rth_cum(through) / (avg_rth_total_30 * share(m_through))
#:
#: ⚰️ The level was ``avg_volume_30d`` (a DAILY-bar mean) over the snapshot's ``day.v`` (closing cross and
#: special prints included); the vendor's 5m bars sum to 80-88% of its daily, so it read ~17-30% low.
RTH_AVG_SESSIONS = 30
RTH_AVG_TABLE = "screener_volume_rth_avg"

_SQL = f"""
CREATE TABLE IF NOT EXISTS {TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    built_at REAL NOT NULL,
    first_session INTEGER, last_session INTEGER,
    sessions INTEGER, tickers INTEGER, samples INTEGER,
    curve TEXT NOT NULL
)"""

_RTH_AVG_SQL = f"""
CREATE TABLE IF NOT EXISTS {RTH_AVG_TABLE} (
    build_id INTEGER NOT NULL,
    ticker TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    avg_rth_total REAL NOT NULL,
    PRIMARY KEY (build_id, ticker)
)"""

_TICKER_SQL = f"""
CREATE TABLE IF NOT EXISTS {TICKER_TABLE} (
    build_id INTEGER NOT NULL,
    ticker TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    knots TEXT NOT NULL,
    PRIMARY KEY (build_id, ticker)
)"""


# --------------------------------------------------------------------------- #
# pure arithmetic
# --------------------------------------------------------------------------- #

def _median(xs: list) -> float:
    s = sorted(xs)
    n = len(s)
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2.0


def session_shares(volumes: list) -> list | None:
    """The cumulative share at each 5-minute knot (``0..78``) for ONE full session's 78
    bar volumes, or ``None`` when the session traded nothing (no share to take)."""
    if len(volumes) != BARS_PER_SESSION:
        return None
    total = float(sum(volumes))
    if not total > 0:
        return None
    out, run = [0.0], 0.0
    for v in volumes:
        run += float(v)
        out.append(run / total)
    return out


def build_knots(samples: list) -> list | None:
    """The ``79`` knot shares (one per 5-minute boundary, ``0..78``) from per-session
    knot lists: median per knot, then a running maximum (monotonic), pinned to 0 at the
    open and 1 at the close. ``None`` for no samples. ⭐ The ONE place the market curve
    and every per-ticker curve (approach B) are shaped, so the two cannot drift."""
    if not samples:
        return None
    knots = [_median([s[k] for s in samples]) for k in range(BARS_PER_SESSION + 1)]
    mono, hi = [], 0.0
    for v in knots:
        hi = max(hi, min(1.0, max(0.0, v)))
        mono.append(hi)
    mono[0], mono[-1] = 0.0, 1.0
    return mono


def build_curve(samples: list) -> list | None:
    """Minute-resolution curve (``391`` floats) from per-session knot lists.

    :func:`build_knots`, then linear between knots. ``None`` for no samples."""
    mono = build_knots(samples)
    if mono is None:
        return None
    return knots_to_curve(mono)


def knots_to_curve(mono: list) -> list:
    """Expand ``79`` knots to the ``391``-minute curve (linear between knots)."""
    curve = []
    for m in range(FULL_SESSION_MIN + 1):
        k, r = divmod(m, BAR_MIN)
        if k >= BARS_PER_SESSION:
            curve.append(1.0)
            continue
        a, b = mono[k], mono[k + 1]
        curve.append(round(a + (b - a) * r / BAR_MIN, 6))
    return curve


def share_at(curve, minutes_elapsed: float, session_minutes: int = FULL_SESSION_MIN):
    """The usual share of the day's volume done ``minutes_elapsed`` after the open.

    ⭐ AN EARLY-CLOSE DAY SCALES TO ITS OWN LENGTH: minute ``m`` of a 210-minute session
    reads the curve at ``m * 390 / 210``, so the share still reaches 1.0 at that day's
    close. ``None`` before ``SUPPRESS_FIRST_MIN``, for an unusable curve, or a
    non-positive share — a blank, never a guess."""
    if not curve or len(curve) != FULL_SESSION_MIN + 1:
        return None
    x = _scaled_minute(minutes_elapsed, session_minutes)
    return None if x is None else _interp(curve, x)


def knot_share_at(knots, minutes_elapsed: float,
                  session_minutes: int = FULL_SESSION_MIN):
    """:func:`share_at` for a ``79``-knot per-ticker curve (approach B). The same
    suppression, the same early-close scaling (:func:`_scaled_minute`), read at knot
    position ``minute / 5``. Equal to ``share_at(knots_to_curve(knots), ...)`` up to the
    6 dp the expanded curve is rounded to."""
    if not knots or len(knots) != BARS_PER_SESSION + 1:
        return None
    x = _scaled_minute(minutes_elapsed, session_minutes)
    return None if x is None else _interp(knots, x / BAR_MIN)


def _scaled_minute(minutes_elapsed, session_minutes):
    """The full-session minute to read for ``minutes_elapsed`` into a session of
    ``session_minutes``, or ``None`` before :data:`SUPPRESS_FIRST_MIN`."""
    if not session_minutes:
        return None
    if minutes_elapsed is None or minutes_elapsed < SUPPRESS_FIRST_MIN:
        return None
    m = min(float(minutes_elapsed), float(session_minutes))
    return m * FULL_SESSION_MIN / float(session_minutes)


def _interp(points, x: float):
    """Linear read of ``points`` at fractional index ``x``; ``None`` for non-positive."""
    last = len(points) - 1
    i = int(x)
    if i >= last:
        v = float(points[last])
    else:
        v = float(points[i]) + (float(points[i + 1]) - float(points[i])) * (x - i)
    return v if v > 0 else None


def _session_volumes(bars, sessions: list) -> list:
    """Per session in ``sessions``, the list of its 78 regular-session 5m volumes, or None when any bar is
    missing on the grid (a gap, a halt): the one grid walk both the shares and the totals read."""
    by_ts = {}
    for b in bars or ():
        try:
            by_ts[int(b[0])] = float(b[5] or 0)
        except (TypeError, ValueError, IndexError):
            continue
    out = []
    for d in sessions:
        t0 = _rth_open_epoch(d)
        vols = []
        for k in range(BARS_PER_SESSION):
            v = by_ts.get(t0 + k * BAR_MIN * 60)
            if v is None:
                vols = None
                break
            vols.append(v)
        out.append(vols)
    return out


def rth_totals_from_bars(bars, sessions: list) -> list:
    """The full regular-hours total of each session in ``sessions`` that holds at least one regular-hours 5m
    bar: the sum of the bars present on the 78-bucket grid.

    ⭐ A MISSING BUCKET IS ZERO VOLUME, exactly as it is in the numerator (bars-api's ``/internal/rth-volume``
    sums the rows present; the live stream writes a bucket only when it traded). Requiring all 78 bars, as the
    SHARE curves rightly do, dropped every thin name's quiet sessions and left 39% of the live universe with no
    level (measured 2026-11-30 on bars-api: 2,235 of 3,643 covered names; 3,587 with this rule). A session with
    no bar at all is not counted (a halt or a store hole is not a zero-volume day). The same rule as
    ``rth_volume.levels``."""
    by_ts = {}
    for b in bars or ():
        try:
            by_ts[int(b[0])] = float(b[5] or 0)
        except (TypeError, ValueError, IndexError):
            continue
    out = []
    for d in sessions:
        t0 = _rth_open_epoch(d)
        got = [by_ts[t] for t in range(t0, t0 + BARS_PER_SESSION * BAR_MIN * 60, BAR_MIN * 60) if t in by_ts]
        if got:
            out.append(float(sum(got)))
    return out


def rth_avg_from_totals(totals: list, min_sessions: int | None = None):
    """``(sessions, mean)`` of the totals, or None below ``PER_TICKER_MIN_SESSIONS`` sessions or a
    non-positive mean (a level of zero is not "infinitely heavy")."""
    floor = PER_TICKER_MIN_SESSIONS if min_sessions is None else min_sessions
    if len(totals) < floor:
        return None
    mean = sum(totals) / len(totals)
    return (len(totals), mean) if mean > 0 else None


def blend_knots(ticker_knots: list, market_knots: list, sessions: int,
                full_weight_sessions: int = None) -> list:
    """⭐ A THIN SAMPLE LEANS ON THE MARKET. ``w = min(1, sessions / SESSIONS)`` of the
    ticker's own knots plus ``1 - w`` of the market's, so one odd day in a short
    history cannot dominate. Both inputs are monotonic and pinned 0..1, so their
    convex mix is too."""
    full = full_weight_sessions or SESSIONS
    w = max(0.0, min(1.0, float(sessions) / float(full)))
    return [round(w * float(t) + (1.0 - w) * float(m), 6)
            for t, m in zip(ticker_knots, market_knots)]


def rvol_rth(rth_cum, avg_rth_total, share):
    """THE formula: ``rth_cum / (avg_rth_total * share)``, 2 dp, or ``None`` when the level or the share is
    missing or non-positive (before 09:30, inside the suppressed first minutes, no curve): never a division
    by nothing. A covered name that has not traded yet reads ``0.0``: its zero is proven by the stream."""
    try:
        cum, av, sh = float(rth_cum), float(avg_rth_total), float(share)
    except (TypeError, ValueError):
        return None
    if not (cum >= 0 and av > 0 and sh > 0):
        return None
    return round(cum / (av * sh), 2)


def rvol(today_vol, avg_volume_30d, share):
    """``today_vol / (avg_volume_30d * share)``, 2 dp, or ``None`` when any input is
    missing or non-positive. ⛔ A zero average is not "infinitely heavy"."""
    try:
        tv, av, sh = float(today_vol), float(avg_volume_30d), float(share)
    except (TypeError, ValueError):
        return None
    if not (tv > 0 and av > 0 and sh > 0):
        return None
    return round(tv / (av * sh), 2)


# --------------------------------------------------------------------------- #
# the session clock — the repo's calendar, never a second one
# --------------------------------------------------------------------------- #

def session_window(d: date):
    """``(open_min, close_min)`` minutes-of-day ET for trading day ``d``, or ``None``.
    Derived from ``session_calendar`` (13:00 on a half-day)."""
    from api.services import session_calendar as sc
    if not sc.is_trading_day(d):
        return None
    cal = sc.calendar()
    close = sc.close_time(d)
    if close is None:
        return None
    return cal.open_min, close.hour * 60 + close.minute


def live_share(now_et: datetime, curve) -> float | None:
    """The share to divide by at instant ``now_et``, or ``None`` (not a session day,
    before 09:45 ET, no curve)."""
    if curve is None:
        return None
    clock = session_clock(now_et)
    if clock is None:
        return None
    return share_at(curve, clock[0], clock[1])


def session_clock(now_et: datetime):
    """``(minutes_elapsed, session_minutes)`` at instant ``now_et``, or ``None`` (not
    a session day, before the open). The ONE clock both the market share and every
    per-ticker share read, so the two cannot disagree about "now"."""
    if now_et is None:
        return None
    et = now_et.astimezone(ET) if now_et.tzinfo else now_et.replace(tzinfo=ET)
    win = session_window(et.date())
    if win is None:
        return None
    open_min, close_min = win
    elapsed = et.hour * 60 + et.minute + et.second / 60.0 - open_min
    if elapsed < 0:
        return None
    return elapsed, close_min - open_min


def through_clock(through_ts):
    """:func:`session_clock` at the END of the last closed bucket (``through_ts``, unix s): the minute RVOL's
    share is read at, so the numerator and the share cover the same minutes. None for no bucket."""
    if not through_ts:
        return None
    return session_clock(datetime.fromtimestamp(int(through_ts), ET))


def shares_at_clock(clock, curve, knots: dict) -> tuple:
    """``(market_share, {ticker: share})`` at ``clock`` (``(elapsed, session_minutes)``), or ``(None, {})``.
    The SAME suppression and early-close scaling as the live read (``share_at`` / ``knot_share_at``)."""
    if clock is None or curve is None:
        return None, {}
    market = share_at(curve, clock[0], clock[1])
    if market is None:
        return None, {}
    own = {}
    for t, k in (knots or {}).items():
        sh = knot_share_at(k, clock[0], clock[1])
        if sh is not None:
            own[t] = sh
    return market, own


def ticker_live_shares(now_et: datetime) -> dict:
    """``{ticker: share}`` at instant ``now_et`` from the per-ticker curves (approach
    B) of the NEWEST market build, or ``{}`` (before 09:45 ET, not a session day, no
    per-ticker curves). ⭐ ONE query (:func:`ticker_knots`) for the whole universe —
    the live tier calls this once per sweep and looks rows up in the dict, never a
    per-row read. Never raises."""
    # Suppression is `knot_share_at`'s (via `_scaled_minute`), the SAME guard the market
    # read uses: one guard, never a second copy here.
    clock = session_clock(now_et)
    if clock is None:
        return {}
    out = {}
    for t, knots in ticker_knots().items():
        sh = knot_share_at(knots, clock[0], clock[1])
        if sh is not None:
            out[t] = sh
    return out


def full_sessions_before(today: date, n: int = SESSIONS) -> list:
    """The ``n`` most recent FULL trading days strictly before ``today``, oldest first.
    ⛔ Half-days and holidays are skipped, never scaled into the sample."""
    from api.services import session_calendar as sc
    out, d = [], today - timedelta(days=1)
    guard = 0
    while len(out) < n and guard < n * 3 + 30:
        if sc.is_trading_day(d) and not sc.is_half_day(d):
            out.append(d)
        d -= timedelta(days=1)
        guard += 1
    return sorted(out)


def _rth_open_epoch(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET).timestamp())


def samples_from_bars(bars, sessions: list) -> list:
    """Per-session knot lists from ONE ticker's 5-minute bars ``(ts, o, h, l, c, v)``.

    ``ts`` is unix seconds at the bar's START (``bars_sqlite`` docstring). A session
    counts only when all 78 regular-session bars are present on the 5-minute grid —
    a partial session (a gap in the store, a halt) is dropped, never padded."""
    if not bars or not sessions:
        return []
    out = []
    for vols in _session_volumes(bars, sessions):
        shares = session_shares(vols) if vols is not None else None
        if shares is not None:
            out.append(shares)
    return out


# --------------------------------------------------------------------------- #
# storage
# --------------------------------------------------------------------------- #

def store(curve: list, *, first_session: int, last_session: int, sessions: int,
          tickers: int, samples: int, built_at: float | None = None,
          ticker_curves: list | None = None, rth_avgs: list | None = None) -> int:
    """Store tonight's market curve and, in the SAME transaction, its per-ticker
    curves ``[(ticker, sessions, knots79), ...]`` keyed by the new build id. Returns
    the build id. Only the newest build's per-ticker rows are kept (a few hundred
    rows); a reader keys on the newest market build, so a night that stores a market
    curve with no per-ticker rows makes every name read the market curve."""
    with snapshot_db.connect() as conn:
        conn.execute(_SQL)
        conn.execute(_TICKER_SQL)
        conn.execute(_RTH_AVG_SQL)
        cur = conn.execute(
            f"INSERT INTO {TABLE} (built_at, first_session, last_session, sessions, "
            "tickers, samples, curve) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (time.time() if built_at is None else built_at, first_session,
             last_session, sessions, tickers, samples, json.dumps(curve)))
        build_id = int(cur.lastrowid)
        if ticker_curves:
            conn.executemany(
                f"INSERT OR REPLACE INTO {TICKER_TABLE} (build_id, ticker, sessions, "
                "knots) VALUES (?, ?, ?, ?)",
                [(build_id, str(t), int(n), json.dumps([round(float(x), 6) for x in k]))
                 for t, n, k in ticker_curves])
        if rth_avgs:
            conn.executemany(
                f"INSERT OR REPLACE INTO {RTH_AVG_TABLE} (build_id, ticker, sessions, "
                "avg_rth_total) VALUES (?, ?, ?, ?)",
                [(build_id, str(t).upper(), int(n), float(a)) for t, n, a in rth_avgs])
        conn.execute(f"DELETE FROM {TICKER_TABLE} WHERE build_id < ?", (build_id,))
        conn.execute(f"DELETE FROM {RTH_AVG_TABLE} WHERE build_id < ?", (build_id,))
        conn.execute(
            f"DELETE FROM {TABLE} WHERE id NOT IN (SELECT id FROM {TABLE} "
            "ORDER BY id DESC LIMIT ?)", (KEEP,))
        conn.commit()
    return build_id


def ticker_knots() -> dict:
    """``{ticker: knots79}`` for the NEWEST market build, in ONE query, or ``{}``.
    Never raises: no table yet, or a malformed row, reads as "no per-ticker curve"
    and the market curve stands."""
    try:
        with snapshot_db.connect() as conn:
            rows = conn.execute(
                f"SELECT ticker, knots FROM {TICKER_TABLE} WHERE build_id = "
                f"(SELECT MAX(id) FROM {TABLE})").fetchall()
    except Exception:                                       # noqa: BLE001
        return {}
    out = {}
    for r in rows:
        try:
            k = json.loads(r["knots"])
        except (TypeError, ValueError):
            continue
        if isinstance(k, list) and len(k) == BARS_PER_SESSION + 1:
            out[str(r["ticker"]).upper()] = [float(x) for x in k]
    return out


def ticker_rth_levels() -> dict:
    """``{ticker: (sessions, avg_rth_total)}`` for the NEWEST market build, or ``{}``. Never raises."""
    try:
        with snapshot_db.connect() as conn:
            rows = conn.execute(
                f"SELECT ticker, sessions, avg_rth_total FROM {RTH_AVG_TABLE} WHERE build_id = "
                f"(SELECT MAX(id) FROM {TABLE})").fetchall()
    except Exception:                                       # noqa: BLE001
        return {}
    out = {}
    for r in rows:
        try:
            n, v = int(r["sessions"]), float(r["avg_rth_total"])
        except (TypeError, ValueError):
            continue
        if v > 0:
            out[str(r["ticker"]).upper()] = (n, v)
    return out


def ticker_rth_avgs() -> dict:
    """``{ticker: avg_rth_total}`` (the 30-session mean full regular-hours volume) for the NEWEST market
    build, in ONE query, or ``{}``. Never raises: no table yet reads as "no level", and the caller falls
    back to the old, approximate formula for that name."""
    try:
        with snapshot_db.connect() as conn:
            rows = conn.execute(
                f"SELECT ticker, avg_rth_total FROM {RTH_AVG_TABLE} WHERE build_id = "
                f"(SELECT MAX(id) FROM {TABLE})").fetchall()
    except Exception:                                       # noqa: BLE001
        return {}
    out = {}
    for r in rows:
        try:
            v = float(r["avg_rth_total"])
        except (TypeError, ValueError):
            continue
        if v > 0:
            out[str(r["ticker"]).upper()] = v
    return out


def latest() -> dict | None:
    """The newest stored curve with its provenance, or ``None``. Never raises.
    Read-only: no table yet (no night has stored one) reads as ``None``."""
    try:
        with snapshot_db.connect() as conn:
            r = conn.execute(
                f"SELECT * FROM {TABLE} ORDER BY id DESC LIMIT 1").fetchone()
    except Exception:                                       # noqa: BLE001
        return None
    if r is None:
        return None
    d = dict(r)
    try:
        curve = json.loads(d.get("curve") or "null")
    except (TypeError, ValueError):
        return None
    if not isinstance(curve, list) or len(curve) != FULL_SESSION_MIN + 1:
        return None
    d["curve"] = [float(x) for x in curve]
    return d


def latest_curve() -> list | None:
    rec = latest()
    return rec["curve"] if rec else None


#: (key, expires_at, payload) of the one cached client payload. Keyed by the DB path
#: and the ET date so a new session's window, or a new night's curve within the TTL
#: of a pod that just rebuilt, is never served for long.
_PAYLOAD_CACHE: list = []
PAYLOAD_TTL_S = 600


#: The most symbols one payload request may ask per-ticker curves for (a watchlist's
#: batch). Past it the rest read the market curve, which is still a right answer.
MAX_PAYLOAD_TICKERS = 500


def client_payload(now_et: datetime | None = None, tickers=None) -> dict:
    """What the chart header and the watchlist need to compute the same ``rvol_live``
    the screener shows: the stored market curve (4 dp), its provenance, today's ET
    session window, the suppression constant, and — approach B — ``ticker_knots``,
    the 79 knot shares of each REQUESTED symbol that has its own curve (absent ⇒
    that symbol reads the market curve). One request per chart symbol, one per
    watchlist (a batch), never one per tick or per row.

    ``curve`` is ``None`` when no night has stored one, and ``session`` is ``None`` on
    a non-trading day; either makes the header read blank, which is the agreed
    behaviour."""
    base, knots, avgs = _cached_payload(now_et)
    want = []
    for t in (tickers or [])[:MAX_PAYLOAD_TICKERS]:
        s = str(t or "").strip().upper()
        if s and s not in want:
            want.append(s)
    out = dict(base)
    out["ticker_knots"] = {t: knots[t] for t in want if t in knots}
    # RVOL ONE DEFINITION: each asked symbol's 30-session mean regular-hours total, the level the client
    # divides `rth_vol` (from /api/live-prices) by. Absent => that symbol reads the old, approximate formula.
    out["ticker_rth_avg"] = {t: avgs[t] for t in want if t in avgs}
    return out


def _cached_payload(now_et):
    now_et = now_et or datetime.now(ET)
    d = now_et.astimezone(ET).date() if now_et.tzinfo else now_et.date()
    key = (snapshot_db.get_db_path(), d.isoformat())
    if _PAYLOAD_CACHE and _PAYLOAD_CACHE[0] == key and _PAYLOAD_CACHE[1] > time.time():
        return _PAYLOAD_CACHE[2], _PAYLOAD_CACHE[3], _PAYLOAD_CACHE[4]
    rec = latest()
    # Read beside the market curve and cached with it, so the two always come from the
    # same build for the life of the cache entry.
    knots = ({t: [round(x, 4) for x in k] for t, k in ticker_knots().items()}
             if rec else {})   # no market curve => blank everywhere, never a half answer
    avgs = ({t: round(v) for t, v in ticker_rth_avgs().items()} if rec else {})
    win = session_window(d)
    out = {
        "curve": [round(x, 4) for x in rec["curve"]] if rec else None,
        "first_session": rec.get("first_session") if rec else None,
        "last_session": rec.get("last_session") if rec else None,
        "samples": rec.get("samples") if rec else None,
        "tickers": rec.get("tickers") if rec else None,
        "built_at": rec.get("built_at") if rec else None,
        "session": ({"date": d.isoformat(), "open_min": win[0], "close_min": win[1]}
                    if win else None),
        "suppress_first_min": SUPPRESS_FIRST_MIN,
        "full_session_min": FULL_SESSION_MIN,
        "bar_min": BAR_MIN,
        "build_id": rec.get("id") if rec else None,
    }
    _PAYLOAD_CACHE[:] = [key, time.time() + PAYLOAD_TTL_S, out, knots, avgs]
    return out, knots, avgs


# --------------------------------------------------------------------------- #
# the nightly
# --------------------------------------------------------------------------- #

def liquid_tickers(limit: int = TOP_N) -> list:
    """The most liquid non-ETF names in the snapshot, by 30-day dollar volume."""
    with snapshot_db.connect() as conn:
        rows = conn.execute(
            "SELECT ticker FROM screener_rows WHERE dollar_vol_30d > 0 "
            "AND COALESCE(is_etf, 0) = 0 ORDER BY dollar_vol_30d DESC LIMIT ?",
            (int(limit),)).fetchall()
    return [r["ticker"] for r in rows]


def build_nightly(today: date | None = None, tickers: list | None = None,
                  get_bars_since=None, get_rth_levels=None) -> dict:
    """Build and store tonight's curve. Returns a receipt; never raises for a data
    condition. ⛔ Too few samples ⇒ ``stored=False`` and the previous curve stands."""
    t0 = time.time()
    today = today or datetime.now(ET).date()
    # The curve reads the newest SESSIONS full sessions (unchanged); the RTH level reads up to
    # RTH_AVG_SESSIONS, so the bars are fetched from the older window's first session.
    sessions_avg = full_sessions_before(today, max(SESSIONS, RTH_AVG_SESSIONS))
    sessions = sessions_avg[-SESSIONS:]
    receipt = {"stored": False, "reason": None, "sessions": len(sessions),
               "first_session": None, "last_session": None, "tickers_considered": 0,
               "tickers_sampled": 0, "samples": 0, "duration_ms": 0.0}
    if not sessions:
        receipt["reason"] = "no_sessions"
        return receipt
    receipt["first_session"] = int(sessions[0].strftime("%Y%m%d"))
    receipt["last_session"] = int(sessions[-1].strftime("%Y%m%d"))
    if get_bars_since is None:
        from api.services import bars_sqlite
        get_bars_since = bars_sqlite.get_bars_since
    names = tickers if tickers is not None else liquid_tickers()
    receipt["tickers_considered"] = len(names)
    since = _rth_open_epoch(sessions_avg[0]) - 1
    samples, sampled = [], 0
    per_ticker = {}
    rth_avgs = []
    for t in names:
        try:
            bars = get_bars_since(t, "5", since) or []
        except Exception:                                   # noqa: BLE001
            continue
        got = samples_from_bars(bars, sessions)
        avg = rth_avg_from_totals(rth_totals_from_bars(bars, sessions_avg))
        if avg is not None:
            rth_avgs.append((str(t).upper(), avg[0], avg[1]))
        if got:
            sampled += 1
            samples.extend(got)
            per_ticker[str(t).upper()] = got
    receipt["tickers_sampled"] = sampled
    receipt["ticker_curves"] = 0
    receipt["rth_avgs"] = 0
    receipt["rth_avgs_from_bars_api"] = 0
    receipt["rth_levels_carried"] = 0
    receipt["rth_levels_ms"] = 0.0
    receipt["samples"] = len(samples)
    if len(samples) < MIN_SAMPLES:
        receipt["reason"] = f"too_few_samples<{MIN_SAMPLES}"
    else:
        market_knots = build_knots(samples)
        curve = knots_to_curve(market_knots)
        rows = ticker_curves_from_samples(per_ticker, market_knots)
        # ⭐ EVERY COVERED NAME GETS A LEVEL (2026-11-30, review of #3520). The loop above reads the liquid
        # TOP_N only; bars-api holds the 5m bars of the whole live universe (`covered5`, ~3,700 names) and
        # answers the same mean-of-complete-78-bar-sessions for all of them in ONE read-only SQL on a follower
        # (`/internal/rth-avg`). Its levels win; this night's own fill a name it did not answer, so a bars-api
        # outage leaves the liquid names exact and the rest approximate, never a blank.
        t_lv = time.time()
        fetch_levels = get_rth_levels
        if fetch_levels is None:
            from api.services import rth_volume_feed
            fetch_levels = rth_volume_feed.fetch_levels
        try:
            remote = fetch_levels(sessions_avg) or {}
        except Exception as e:                              # noqa: BLE001
            log.warning("[screener] rth levels from bars-api failed: %s: %s", type(e).__name__, e)
            remote = {}
        merged = {t: (int(n), float(a)) for t, (n, a) in remote.items() if n >= PER_TICKER_MIN_SESSIONS}
        receipt["rth_avgs_from_bars_api"] = len(merged)
        for t, n, a in rth_avgs:
            merged.setdefault(t, (n, a))
        if not remote:
            # bars-api refused (a resume build that finished inside the session window: the level read never runs
            # in session, rth_volume.levels_refused) or failed: CARRY the previous build's levels forward for the
            # names tonight's own loop did not compute. A day-old 30-session mean beats an approximate RVOL.
            prev = ticker_rth_levels()
            for t, (n, a) in prev.items():
                if t not in merged:
                    merged[t] = (n, a)
                    receipt["rth_levels_carried"] += 1
        receipt["rth_levels_ms"] = round((time.time() - t_lv) * 1000, 1)
        rth_avgs = [(t, n, a) for t, (n, a) in sorted(merged.items())]
        receipt["build_id"] = store(
            curve, first_session=receipt["first_session"],
            last_session=receipt["last_session"], sessions=len(sessions),
            tickers=sampled, samples=len(samples), ticker_curves=rows, rth_avgs=rth_avgs)
        receipt["stored"] = True
        receipt["ticker_curves"] = len(rows)
        receipt["rth_avgs"] = len(rth_avgs)
        receipt["share_at_10_00"] = curve[30]
        receipt["share_at_12_00"] = curve[150]
        receipt["share_at_15_00"] = curve[330]
    receipt["duration_ms"] = round((time.time() - t0) * 1000, 1)
    return receipt


def ticker_curves_from_samples(per_ticker: dict, market_knots: list,
                               min_sessions: int | None = None) -> list:
    """``[(ticker, sessions, knots79), ...]`` for every ticker with at least
    ``PER_TICKER_MIN_SESSIONS`` complete sessions: the SAME :func:`build_knots`
    (median, monotonic, pinned) the market curve uses, then :func:`blend_knots`
    toward the market by ``sessions / SESSIONS``. A thinner ticker gets no row and
    reads the market curve."""
    floor = PER_TICKER_MIN_SESSIONS if min_sessions is None else min_sessions
    out = []
    for t in sorted(per_ticker):
        got = per_ticker[t]
        if len(got) < floor:
            continue
        own = build_knots(got)
        if own is None:
            continue
        out.append((t, len(got), blend_knots(own, market_knots, len(got))))
    return out


def nightly_job() -> dict:
    """The scheduled entry point (after the snapshot build). Logs its receipt and never
    raises: a curve that cannot be built must not cost the build it follows."""
    try:
        r = build_nightly()
    except Exception as e:                                  # noqa: BLE001
        log.warning("[screener] volume curve build failed: %s: %s", type(e).__name__, e)
        return {"stored": False, "reason": f"error: {type(e).__name__}: {e}"}
    if r.get("stored"):
        log.info("[screener] volume curve stored: %s", r)
    else:
        log.warning("[screener] volume curve NOT stored (previous curve kept): %s", r)
    return r
