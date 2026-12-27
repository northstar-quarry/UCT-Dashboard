"""Monitor custom columns: the HISTORY BACKFILL (owner 2026-12-06: "fills in a full daily history as far back as the
official breadth history does").

Runs on the breadth runner (`breadth-v2-runner`, env BREADTH_CUSTOM_BACKFILL=1), next to the data it needs — the
UCT point-in-time rebuild's inputs under /data/_audit/uct_pit (tools/breadth/uct_pit/README.md):

  grouped/<date>.json.gz   the provider's day flat files, [o, h, l, c, v] for EVERY ticker that traded that day
                           (survivorship-free: delisted names included), 2006-09 → …
  splits.json.gz           split events (prices before an execution date ÷ ratio, volume × ratio)
  the V2 dividend table    ratio r = 1 − cash / prior raw close, applied before the ex-session (compute.py)

Membership on each past day is the official history's own:
  UCT       the rebuilt point-in-time ledger (2008 →), then the collector's stored lists (pit-export, 2026 →)
  US        traded that day AND a common stock / ADR (the reference record active that day) on a US venue
  S&P 500, Nasdaq 100, Dow 30   today's members walked back through the index's recorded changes (`index_history`),
            traded that day; a day on which too few of them can be matched to a ticker is left blank
  NYSE / Nasdaq   the same, on that venue (the reference record's venue; the Exchange V1 venue ledger is finer —
                  a stock that moved exchanges is counted on its recorded venue here)

It talks to the website over the producer's own service credential (PUSH_SECRET): it reads the queue of metrics
waiting for a history and today's categories, computes a year at a time with the live engine's formulas
(`breadth_custom_daily`), and posts each year back. Prints counts only, never a market value.
"""
from __future__ import annotations

import gzip
import json
import os
import threading
import time
import urllib.request
from datetime import date, timedelta
from typing import Optional

import numpy as np

from api.services import breadth_custom as bc
from api.services import breadth_custom_daily as bcd
from api.services import index_history

ROOT = os.environ.get("BREADTH_CUSTOM_PIT_ROOT", "/data/_audit/uct_pit")
CHUNK = 250
#: The cube path's window (sessions per block; each block also reads WARMUP sessions before it).
CHUNK_FAST = int(os.environ.get("BREADTH_CUSTOM_BACKFILL_CHUNK", "1000"))
#: (owner 2026-12-08, "start filling … as fast as we can") the newest windows come first and small, so the rows on
#: screen (the last quarter, then the last year) land in seconds; the rest goes in CHUNK_FAST blocks.
FIRST_WINDOWS = (63, 250)


def _windows(first: int, n: int, chunk: int, lead: tuple = FIRST_WINDOWS) -> list:
    """[(start, end)] over sessions [first, n), newest first: the `lead` sizes, then `chunk` each."""
    out, e, sizes = [], n, list(lead)
    while e > first:
        size = sizes.pop(0) if sizes else chunk
        s = max(first, e - size)
        out.append((s, e))
        e = s
    return out
#: The website holds the runner's queue request open this long and answers the moment a column is queued (so a new
#: column starts within a second). POLL_S only paces a website that answers at once (an older deploy).
WAIT_S = int(os.environ.get("BREADTH_CUSTOM_BACKFILL_WAIT_S", "25"))
POLL_S = int(os.environ.get("BREADTH_CUSTOM_BACKFILL_POLL_S", "30"))
#: The official history's first session per universe (breadth_authority / breadth_exchange_authority).
START = {"uct": "2008-01-02", "us": "2008-01-02", "nyse": "2009-06-11", "nasdaq": "2008-01-02",
         "sp500": "2008-01-02", "ndx": "2008-01-02", "dow": "2008-02-19"}


def enabled() -> bool:
    return os.environ.get("BREADTH_CUSTOM_BACKFILL") == "1"


def norm(t: str) -> str:
    return str(t).replace("-", ".").replace("/", ".").upper()


# ── the website (service credential) ────────────────────────────────────────────────────────────────

def _why(e: Exception) -> str:
    """(owner 2026-12-08) an error the log can act on: the HTTP status and the start of the website's reply, not
    just the type ("HTTPError" an hour apart all night said nothing). Never the request (it carries the secret)."""
    code = getattr(e, "code", None)
    if code is None:
        return f"{type(e).__name__}: {str(e)[:120]}"
    try:
        body = e.read()[:160].decode("utf-8", "replace").replace("\n", " ")   # type: ignore[attr-defined]
    except Exception:                              # noqa: BLE001
        body = ""
    return f"HTTP {code} {getattr(e, 'reason', '')} {body}".strip()


def _call(path: str, body: Optional[dict] = None, timeout: int = 120) -> dict:
    url = (os.environ.get("DASHBOARD_URL") or "").rstrip("/") + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET", headers={
        "Authorization": "Bearer " + os.environ.get("PUSH_SECRET", ""), "User-Agent": "uct-breadth-custom-backfill",
        **({"Content-Type": "application/json"} if data else {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


# ── the data on this volume ─────────────────────────────────────────────────────────────────────────

class Source:
    """The point-in-time daily files, adjusted like the UCT rebuild (compute.build_frame), and membership."""

    def __init__(self, root: str = ROOT, collector_lists: Optional[dict] = None, ref_map: Optional[dict] = None,
                 index_lists: Optional[dict] = None):
        self.root = root
        self._index_lists = index_lists       # {"sp500": {"now": [...], "changes": [[date, added, removed], …]}, …}
        self._index_walks: dict = {}
        self._days: dict = {}
        self._splits = None
        self._divs = None
        self._ledger = None
        self._collector = collector_lists
        self._ref = ref_map
        self._mem: dict = {}                  # (universe, date) → frozenset, computed once (and kept on disk)
        self._mem_dirty = False

    def sessions(self) -> list:
        g = os.path.join(self.root, "grouped")
        return sorted(f[:10] for f in os.listdir(g) if f.endswith(".json.gz")) if os.path.isdir(g) else []

    def read_day(self, d: str) -> dict:
        """One session's day file, {TICKER: [o, h, l, c, v, …]} (tickers normalized), not kept."""
        with gzip.open(os.path.join(self.root, "grouped", f"{d}.json.gz"), "rt") as fh:
            return {norm(k): v for k, v in json.load(fh).items()}

    def day(self, d: str) -> dict:
        if d not in self._days:
            if len(self._days) > CHUNK + bcd.WARMUP + 10:
                self._days.pop(next(iter(self._days)))
            self._days[d] = self.read_day(d)
        return self._days[d]

    def splits(self) -> dict:
        if self._splits is None:
            self._splits = {}
            seen = set()
            for name in ("splits.json.gz", "custom_splits_extra.json.gz"):      # the rebuild's, then the top-ups
                p = os.path.join(self.root, name)
                if not os.path.exists(p):
                    continue
                with gzip.open(p, "rt") as fh:
                    rows = json.load(fh)
                for s in rows:
                    ident = (s.get("ticker"), s.get("execution_date"), s.get("split_from"), s.get("split_to"))
                    if ident in seen:
                        continue
                    seen.add(ident)
                    try:
                        r = float(s["split_to"]) / float(s["split_from"])
                    except Exception:              # noqa: BLE001
                        continue
                    if r > 0:
                        self._splits.setdefault(norm(s["ticker"]), []).append((s["execution_date"], r))
        return self._splits

    def dividends(self) -> dict:
        if self._divs is None:
            import glob
            # the newest vintage's table; the pattern is an env read's DEFAULT (2026-12-21) so the test sandbox's
            # shared-root census pins it and a local run never globs the live producer folder
            path = os.environ.get("DIV_TABLE") or next(iter(sorted(glob.glob(os.environ.get(
                "BREADTH_CUSTOM_DIV_TABLE_GLOB",
                "/data/breadth_v2_producer/vintages/*/inputs_*/dividend_basis_table.json")), reverse=True)), None)
            self._divs = {}
            if path and os.path.exists(path):
                with open(path) as fh:
                    self._divs = {norm(t): evs for t, evs in (json.load(fh).get("applied") or {}).items()}
        return self._divs

    def ledger_path(self) -> Optional[str]:
        import glob
        return os.environ.get("BREADTH_CUSTOM_UCT_LEDGER") or next(iter(sorted(
            glob.glob(os.path.join(self.root, "*ledger*.json")), key=os.path.getmtime, reverse=True)), None)

    def uct_ledger(self) -> dict:
        if self._ledger is None:
            path = self.ledger_path()
            self._ledger = {}
            if path and os.path.exists(path):
                with open(path) as fh:
                    raw = json.load(fh)
                dates = raw.get("dates", raw) if isinstance(raw, dict) else {}
                self._ledger = {d: {norm(t) for t in (v.get("tickers") if isinstance(v, dict) else v) or ()}
                                for d, v in dates.items()}
        return self._ledger

    def ref(self) -> dict:
        if self._ref is None:
            from api.services import breadth_pit_frame as pf
            self._ref = {norm(k): v for k, v in (pf.reference_map() or {}).items()}
        return self._ref

    def has_index(self, universe: str) -> bool:
        return bool((self._index_lists or {}).get(universe))

    def index_members(self, universe: str, d: str, traded) -> Optional[set]:
        """The index's members on session d that traded, or None when too few of the list can be matched (a ticker the
        change record spells differently): a share of half an index is worse than a blank."""
        walk = self._index_walks.get(universe)
        if walk is None:
            walk = self._index_walks[universe] = index_history.Walk((self._index_lists or {}).get(universe))
        return walk.members(d, traded)

    def _mem_path(self, universe: str) -> str:
        return os.path.join(self.root, f"custom_members_{universe}.json.gz")

    def _load_mem(self, universe: str) -> None:
        if ("__loaded__", universe) in self._mem:
            return
        self._mem[("__loaded__", universe)] = True
        p = self._mem_path(universe)
        if os.path.exists(p) and universe != "uct":
            try:
                with gzip.open(p, "rt") as fh:
                    for d, tk in json.load(fh).items():
                        self._mem[(universe, d)] = frozenset(tk)
            except Exception:                          # noqa: BLE001 - recomputed
                pass

    def save_members(self) -> None:
        """Keep the US / NYSE / Nasdaq membership worked out so far (the next metric reads it, not the reference)."""
        if not self._mem_dirty:
            return
        for u in ("us", "nyse", "nasdaq"):
            days = {d: sorted(v) for (uu, d), v in self._mem.items() if uu == u}
            if days:
                tmp = self._mem_path(u) + ".tmp"
                with gzip.open(tmp, "wt") as fh:
                    json.dump(days, fh)
                os.replace(tmp, self._mem_path(u))
        self._mem_dirty = False

    def members(self, universe: str, d: str, traded: set) -> Optional[set]:
        """Who was in `universe` on session d (None = not known for that day: the value is left blank)."""
        if universe in bcd.INDEX_UNIVERSES:
            return self.index_members(universe, d, traded)
        if universe != "uct":
            self._load_mem(universe)
            got = self._mem.get((universe, d))
            if got is not None:
                return set(got)
        if universe == "uct":
            got = self.uct_ledger().get(d)
            if got is None and self._collector is not None:
                got = self._collector.get(d)
            return None if got is None else (got & traded)
        from api.services import breadth_pit_frame as pf
        from api.services import breadth_universes as bu
        venues = bu.venues(universe)
        ref = self.ref()
        out = set()
        for t in traded:
            rec = pf.resolve(ref.get(t), d)
            if rec and rec.get("type") in pf.COMMON_TYPES and (rec.get("primary_exchange") or "").upper() in venues:
                out.add(t)
        self._mem[(universe, d)] = frozenset(out)
        self._mem_dirty = True
        return out


# ── keeping the daily files current (the rebuild's files end where it ran) ─────────────────────────

TOPUP_EVERY_S = 3600
_TOPUP: dict = {"at": 0.0}


def top_up(root: str = ROOT, today: Optional[date] = None) -> dict:
    """Fetch each finished session missing after the newest day file (the provider's S3 day flat file, the same
    format and source as tools/breadth/uct_pit/acquire.grouped_s3), and the splits executed since the newest day file
    (kept beside the rebuild's own splits file). Hourly at most; never raises. Counts only."""
    out = {"days": 0, "splits": 0}
    if time.time() - _TOPUP["at"] < TOPUP_EVERY_S:
        return out
    _TOPUP["at"] = time.time()
    g = os.path.join(root, "grouped")
    have = sorted(f[:10] for f in os.listdir(g) if f.endswith(".json.gz")) if os.path.isdir(g) else []
    if not have:
        return out
    from api.services import breadth_live as live
    today = today or live._now_et().date()
    d = date.fromisoformat(have[-1]) + timedelta(days=1)
    try:
        import boto3
        import csv
        import io
        s3 = boto3.client("s3", aws_access_key_id=os.environ.get("MASSIVE_S3_ACCESS_KEY") or os.environ.get("MASSIVE_ACCESS_KEY"),
                          aws_secret_access_key=os.environ.get("MASSIVE_S3_SECRET") or os.environ.get("MASSIVE_SECRET_KEY"),
                          endpoint_url=os.environ.get("MASSIVE_S3_ENDPOINT") or "https://files.massive.com")
        while d < today:
            if d.weekday() < 5:
                key = f"us_stocks_sip/day_aggs_v1/{d:%Y}/{d:%m}/{d}.csv.gz"
                try:
                    body = s3.get_object(Bucket="flatfiles", Key=key)["Body"].read()
                except Exception as e:                  # noqa: BLE001 - a holiday (no file) or not published yet
                    if "NoSuchKey" not in str(e) and "404" not in str(e):
                        print(f"[custom-backfill] day file {d}: {type(e).__name__}", flush=True)
                    d += timedelta(days=1)
                    continue
                rows = {}
                for r in csv.DictReader(io.StringIO(gzip.decompress(body).decode())):
                    def f(k, r=r):
                        return float(r[k]) if r.get(k) not in (None, "") else None
                    rows[r["ticker"]] = [f("open"), f("high"), f("low"), f("close"), f("volume"), None]
                p = os.path.join(g, f"{d}.json.gz")
                with gzip.open(p + ".tmp", "wt") as fh:
                    json.dump(rows, fh)
                os.replace(p + ".tmp", p)
                out["days"] += 1
            d += timedelta(days=1)
    except Exception as e:                              # noqa: BLE001
        print(f"[custom-backfill] day top-up stopped: {type(e).__name__}", flush=True)
    try:
        key = os.environ.get("MASSIVE_API_KEY")
        if key:
            url = f"https://api.polygon.io/v3/reference/splits?execution_date.gte={have[-1]}&limit=1000"
            got = []
            while url:
                with urllib.request.urlopen(url + ("&" if "?" in url else "?") + f"apiKey={key}", timeout=60) as r:
                    j = json.load(r)
                got += j.get("results") or []
                url = j.get("next_url")
            p = os.path.join(root, "custom_splits_extra.json.gz")
            old = []
            if os.path.exists(p):
                with gzip.open(p, "rt") as fh:
                    old = json.load(fh)
            with gzip.open(p + ".tmp", "wt") as fh:
                json.dump(old + got, fh)
            os.replace(p + ".tmp", p)
            out["splits"] = len(got)
    except Exception as e:                              # noqa: BLE001
        print(f"[custom-backfill] splits top-up failed: {type(e).__name__}", flush=True)
    if out["days"] or out["splits"]:
        print(f"[custom-backfill] topped up {out['days']} day files, {out['splits']} splits", flush=True)
    return out


def _adjust(src: Source, days: list, pos: dict, field: str, a: np.ndarray) -> np.ndarray:
    """Split- and dividend-adjust one RAW field (stocks × days) in place, the way the UCT rebuild's compute.py does:
    prices before a split's execution date ÷ ratio (volume × ratio), then prices × the dividend ratio before its
    ex-session. ⭐ (2026-12-26) EVERY price, not the closes alone: a rule compares the day's high, low or open with closes
    (`high_52w`, `atr`, "closed in the top half of its range"), and a high left on another basis than the closes read as
    a new high on most past days (the rebuild compares highs only with highs, so it never met this).
    Per stock, events in their stored order (the same arithmetic whichever path read the prices)."""
    import bisect
    m = len(days)
    splits = src.splits()
    for t, i in pos.items():
        for ex, r in splits.get(t) or ():
            j = bisect.bisect_left(days, ex)
            if 0 < j <= m:
                if field == "v":
                    a[i, :j] *= r
                else:
                    a[i, :j] /= r
    if field != "v":
        divs = src.dividends()
        for t, i in pos.items():
            for sess, r in divs.get(t) or ():
                j = bisect.bisect_left(days, sess)
                if 0 < j <= m and 0 < r <= 1:
                    a[i, :j] *= r
    return a


def _frame(src: Source, days: list, tickers: list) -> tuple:
    """(o, h, l, c, v, traded) stocks × days, split- and dividend-adjusted, read from the day files (the reference
    path); `traded` = the volume as it was that day."""
    pos = {t: i for i, t in enumerate(tickers)}
    n, m = len(tickers), len(days)
    o, h, lo, c, v = (np.full((n, m), np.nan) for _ in range(5))
    for j, d in enumerate(days):
        for t, b in src.day(d).items():
            i = pos.get(t)
            if i is None or not b or b[3] is None:
                continue
            o[i, j], c[i, j] = b[0] if b[0] is not None else np.nan, b[3]
            v[i, j] = b[4] if b[4] is not None else np.nan
            if b[1] is not None and b[2] is not None:
                h[i, j], lo[i, j] = b[1], b[2]
    traded = v.copy()
    for f, a in zip(("o", "h", "l", "c", "v"), (o, h, lo, c, v)):
        _adjust(src, days, pos, f, a)
    return o, h, lo, c, v, traded


def _meta_rows(meta: Optional[dict], pos: dict, n: int) -> tuple:
    vocab = (meta or {}).get("vocab") or {}
    codes_of = {k: {name: i for i, name in enumerate(vocab.get(k) or [])} for k in bc.CATEGORIES}
    rows = (meta or {}).get("rows") or {}
    out = {}
    for k in bc.CATEGORIES:
        col = np.full(n, np.nan)
        for t, i in pos.items():
            name = rows.get(t, {}).get(k)
            if name in codes_of[k]:
                col[i] = codes_of[k][name]
        out[f"{k}_code"] = col
    return vocab, out


SCAN_THREADS = int(os.environ.get("BREADTH_CUSTOM_SCAN_THREADS", "8"))


class ScanDays:
    """(owner 2026-12-09: "the number of stocks each day that fill out that scan") a member's saved scan re-run on
    each past session from the scanner's daily archive (`asof_scan.passing_on`): which stocks passed, per day. A
    session the archive lacks, or one missing a column the scan reads, is None (that day has no value)."""

    def __init__(self, scan: dict):
        from api.services.screener import asof_archive
        self.spec, self.statics = scan["spec"], scan.get("statics") or {}
        self.avail = asof_archive.available_sessions()

    def passing(self, days: list) -> list:
        from concurrent.futures import ThreadPoolExecutor
        from api.services.screener import asof_scan

        def one(d):
            try:
                got = asof_scan.passing_on(self.spec, int(d.replace("-", "")), self.statics, self.avail)
            except Exception as e:                 # noqa: BLE001 - one day without a value, never the column
                print(f"[custom-backfill] scan on {d} failed: {type(e).__name__}: {e}", flush=True)
                return None
            return None if got is None else {norm(t) for t in got}
        with _timed("scan"), ThreadPoolExecutor(max(1, SCAN_THREADS)) as ex:
            return list(ex.map(one, days))

    def mask(self, names: list, days: list) -> tuple:
        """(stocks × days bool: passed that day, [day has a value])."""
        sets = self.passing(days)
        pos = {t: i for i, t in enumerate(names)}
        m = np.zeros((len(names), len(days)), dtype=bool)
        for j, got in enumerate(sets):
            for t in got or ():
                i = pos.get(t)
                if i is not None:
                    m[i, j] = True
        return m, [g is not None for g in sets]


def history_cube(rule: dict, cube, meta: Optional[dict] = None, on_chunk=None, chunk: Optional[int] = None,
                 scan: Optional["ScanDays"] = None, after: Optional[str] = None) -> list:
    """`history`, read from the price cube (breadth_custom_cube): the same windows, membership, adjustment and
    formulas, without re-reading the day files. Newest window first, so a column's recent years arrive first.
    `after` = only the sessions after that day (a column whose history is already held)."""
    u = rule.get("universe") or "uct"
    if u not in START:
        raise ValueError(f"no point-in-time history for universe {u}")
    chunk = chunk or CHUNK_FAST
    sessions = cube.sessions()
    first = next((i for i, d in enumerate(sessions) if d >= START[u] and (after is None or d > after)), None)
    if first is None:
        return []
    out: list = []
    _timing().clear()
    for s, e in _windows(first, len(sessions), chunk):
        b = _cube_block(rule, cube, s, e, meta, scan=scan)
        if b is None:
            continue
        with _timed("math"):
            vals = bcd.values(rule, b["fr"], b["lv"], b["vocab"], tickers=b["names"])
        rows = [(d, val) for d, val, k in zip(b["target"], vals, b["known"]) if k and val is not None]
        out += rows
        if on_chunk:
            with _timed("send"):
                on_chunk(rows)
    out.sort()
    return out


#: (owner 2026-12-08, "do 2 and 3") where a history's time goes, per phase, for the log line after each one. "math"
#: is timed around the engine, which reads o / h / l / v lazily; those reads are also counted under "lazy" and
#: `timing_line` takes them back out, so the phases add up.
_TL = threading.local()


def _timing() -> dict:
    """This thread's phase times (the day-list thread builds blocks too: its times never mix in)."""
    if not hasattr(_TL, "t"):
        _TL.t = {}
    return _TL.t


class _timed:
    def __init__(self, phase: str):
        self.phase = phase

    def __enter__(self):
        self.t0 = time.perf_counter()

    def __exit__(self, *exc):
        t = _timing()
        t[self.phase] = t.get(self.phase, 0.0) + time.perf_counter() - self.t0


def timing_line() -> str:
    t = dict(_timing())
    lazy = t.pop("lazy", 0.0)
    if "math" in t:
        t["math"] = max(0.0, t["math"] - lazy)
    return ", ".join(f"{k} {v:.1f}s" for k, v in sorted(t.items(), key=lambda kv: -kv[1]))


def _cube_block(rule: dict, cube, s: int, e: int, meta: Optional[dict] = None,
                scan: Optional[ScanDays] = None) -> Optional[dict]:
    """Sessions [s, e) of the cube as the daily engine's block (with WARMUP sessions before it for the levels):
    {"target", "known", "names", "fr", "lv", "vocab"}, or None when the universe had no members then. Shared by the
    history and a day's stock list, so a list always matches its number."""
    u = rule.get("universe") or "uct"
    src = cube.src
    sessions = cube.sessions()
    lo_i = max(0, s - bcd.WARMUP)
    days = sessions[lo_i:e]
    target = sessions[s:e]
    with _timed("members"):
        names, mask_t, known = cube.members(u, s, e, getattr(src, "_collector", None))
    if not names:
        return None
    if scan is not None:                         # only the stocks that passed the member's scan that day
        passed, has = scan.mask(names, target)
        mask_t = np.asarray(mask_t, dtype=bool) & passed
        known = [k and h for k, h in zip(known, has)]
    pos = {t: i for i, t in enumerate(names)}
    mask = np.zeros((len(names), len(days)), dtype=bool)
    mask[:, s - lo_i:] = mask_t

    def load(f, lazy=True, as_traded=False):
        def go():
            t0 = time.perf_counter()
            with _timed("read"):
                a = cube.field(f, names, lo_i, e)
            if not as_traded:
                with _timed("adjust"):
                    a = _adjust(src, days, pos, f, a)
            if lazy:                                  # read inside the engine's "math": counted once, here
                t = _timing()
                t["lazy"] = t.get("lazy", 0.0) + time.perf_counter() - t0
            return a
        return go
    with _timed("meta"):
        vocab, meta_rows = _meta_rows(meta, pos, len(names))
    c = load("c", lazy=False)()
    fr, lv = bcd.block(load("o"), load("h"), load("l"), c, load("v"), len(days) - len(target), {u: mask},
                       meta_rows, traded=load("v", as_traded=True))
    return {"target": target, "known": known, "names": names, "fr": fr, "lv": lv, "vocab": vocab}


#: a day's list is capped (the Monitor's lists are read, not exported); the total is always the full count
DRILL_MAX = 2000


def drill_day(rule: dict, cube, date: str, meta: Optional[dict] = None) -> dict:
    """(owner 2026-12-08: "that cell is clickable to view all the stocks that meet the criteria that day") the
    stocks behind one session's value, from the same block and masks as its number: {"items": [{t, pct, c, v}],
    "total": n}, biggest volume first. A day outside the universe's history is empty with a reason."""
    u = rule.get("universe") or "uct"
    sessions = cube.sessions()
    if u not in START or date < START[u] or date not in sessions:
        return {"items": [], "total": 0, "reason": "No history for that day."}
    i = sessions.index(date)
    b = _cube_block(rule, cube, i, i + 1, meta)
    if b is None or not b["known"][0]:
        return {"items": [], "total": 0, "reason": "No membership recorded for that day."}
    return bcd.day_items(rule, b["fr"], b["lv"], b["names"], b["vocab"], DRILL_MAX)


def history(rule: dict, src: Source, meta: Optional[dict] = None, on_chunk=None) -> list:
    """[(date, value)] over the official history's sessions for the rule's universe. `on_chunk(rows)` gets each
    year as it is done. `meta` = {"vocab": {cat: [names]}, "rows": {ticker: {cat: name}}} (today's categories)."""
    u = rule.get("universe") or "uct"
    if u not in START:
        raise ValueError(f"no point-in-time history for universe {u}")
    sessions = src.sessions()
    first = next((i for i, d in enumerate(sessions) if d >= START[u]), None)
    if first is None:
        return []
    vocab = (meta or {}).get("vocab") or {}
    codes_of = {k: {name: i for i, name in enumerate(vocab.get(k) or [])} for k in bc.CATEGORIES}
    out: list = []
    for s in range(first, len(sessions), CHUNK):
        lo_i = max(0, s - bcd.WARMUP)
        days = sessions[lo_i:s + CHUNK]
        target = sessions[s:s + CHUNK]
        mem_by_day = {}
        for d in target:
            mem_by_day[d] = src.members(u, d, set(src.day(d)))
        tickers = sorted(set().union(*[x for x in mem_by_day.values() if x]))
        if not tickers:
            continue
        o, h, lo, c, v, traded = _frame(src, days, tickers)
        pos = {t: i for i, t in enumerate(tickers)}
        mask = np.zeros((len(tickers), len(days)), dtype=bool)
        for j, d in enumerate(days):
            got = mem_by_day.get(d)
            if got:
                mask[[pos[t] for t in got], j] = True
        meta_rows = {}
        for k in bc.CATEGORIES:
            col = np.full(len(tickers), np.nan)
            for t, i in pos.items():
                name = ((meta or {}).get("rows") or {}).get(t, {}).get(k)
                if name in codes_of[k]:
                    col[i] = codes_of[k][name]
            meta_rows[f"{k}_code"] = col
        fr, lv = bcd.block(o, h, lo, c, v, len(days) - len(target), {u: mask}, meta_rows,
                           traded=traded)
        vals = bcd.values(rule, fr, lv, vocab, tickers=tickers)
        rows = [(d, val) for d, val in zip(target, vals) if mem_by_day.get(d) is not None and val is not None]
        out += rows
        if on_chunk:
            on_chunk(rows)
    return out


# ── the loop ────────────────────────────────────────────────────────────────────────────────────────

_SRC: dict = {"src": None, "at": 0.0}
_STATUS: dict = {"started": None, "last_poll": None, "done": 0, "failed": 0, "current": None, "last_queue": 0}


def _source() -> Source:
    """The day files plus the collector's UCT lists (2026 →), kept 6 hours."""
    if _SRC.get("src") is not None and time.time() - _SRC["at"] < 6 * 3600:
        return _SRC["src"]
    collector = None
    try:
        exp = _call("/api/breadth-monitor/pit-export?since=2026-01-01", timeout=300).get("sessions") or {}
        collector = {d: {norm(t) for t in (e.get("tickers") or [])} for d, e in exp.items()}
    except Exception as e:                         # noqa: BLE001 - UCT after the ledger reads blank
        print(f"[custom-backfill] collector lists unavailable: {type(e).__name__}", flush=True)
    index_lists = None
    try:
        index_lists = _call("/api/breadth-monitor/custom/internal/index-members", timeout=120).get("indexes")
    except Exception as e:                         # noqa: BLE001 - an index column reads blank until it answers
        print(f"[custom-backfill] index members unavailable: {type(e).__name__}", flush=True)
    src = Source(collector_lists=collector, index_lists=index_lists)
    _SRC.update(src=src, at=time.time())
    return src


_CUBE: dict = {"cube": None}
_CUBE_LOCK = threading.Lock()


def cube_enabled() -> bool:
    return os.environ.get("BREADTH_CUSTOM_BACKFILL_CUBE", "1") != "0"


def _cube(src: Source):
    """The price cube over `src`'s day files, brought up to date (None = read the day files instead)."""
    if not cube_enabled():
        return None
    from api.services import breadth_custom_cube as cm
    try:
        cube = _CUBE.get("cube")
        if cube is None or cube.src.root != src.root:
            cube = _CUBE["cube"] = cm.Cube(src)
        cube.src = src
        t0 = time.time()
        with _CUBE_LOCK:                           # a day's list reads the cube from the other thread
            got = cube.refresh(log=lambda m: print(m, flush=True))
        if got["built"] or got["uct"]:
            print(f"[custom-backfill] cube ready: {len(got['built'])} years built, {len(got['uct'])} membership "
                  f"refreshed in {time.time() - t0:.0f}s", flush=True)
        return cube if cube.ready() else None
    except Exception as e:                         # noqa: BLE001 - the day files still answer
        print(f"[custom-backfill] cube unavailable: {type(e).__name__}: {e}", flush=True)
        return None


def run_once(src: Optional[Source] = None, wait: int = 0) -> int:
    """Backfill every queued metric (oldest first). Returns how many finished. `wait` = seconds the website may hold
    the request open until something is queued."""
    if src is None:
        if top_up().get("days"):
            _HOUSE["due"] = True
            if _SRC.get("src") is not None:
                _cube(_SRC["src"])                     # the new sessions into the cube now, not on the next column
        if _SRC.get("src") is not None:
            _SRC["src"]._splits = None                 # re-read: a top-up may have added splits
    q = _call(f"/api/breadth-monitor/custom/internal/queue?meta=1{f'&wait={wait}' if wait else ''}",
              timeout=wait + 120)
    queued = q.get("rules") or []
    _STATUS["last_queue"] = len(queued)
    if not queued:
        if src is None:
            house_once()                               # nobody is waiting: the site's own columns get their new days
        return 0
    explicit = src is not None
    t_src = time.time()
    src = src or _source()
    t_cube = time.time()
    cube = _cube(src) if not explicit else None
    if not explicit and time.time() - t_src > 2:   # (owner 2026-12-08) the wait before a column even starts
        print(f"[custom-backfill] ready to start in {time.time() - t_src:.1f}s (membership lists "
              f"{t_cube - t_src:.1f}s, cube refresh {time.time() - t_cube:.1f}s)", flush=True)
    meta = q.get("meta") or {}
    finished = 0
    for item in queued:
        key, rule = item["key"], item["rule"]
        _STATUS["current"] = key
        ok, why = bcd.history_support(rule)
        scan = None
        if ok and (rule.get("within") or {}).get("scan"):
            try:
                scan = ScanDays(item["scan"]) if item.get("scan") else None
            except Exception as e:                 # noqa: BLE001 - no archive reachable: the column starts today
                print(f"[custom-backfill] {key}: scan archive unavailable: {type(e).__name__}: {e}", flush=True)
            if scan is None or cube is None:
                ok, why = False, "That scan's past days could not be read, so this column starts today."
        if not ok or (rule.get("universe") or "uct") not in START:
            _call("/api/breadth-monitor/custom/internal/history",
                  {"key": key, "state": "today", "reason": why or "No point-in-time history for this universe yet, "
                                                                   "so this column starts today."})
            continue
        try:
            _call("/api/breadth-monitor/custom/internal/history", {"key": key, "state": "running"})
            t0 = time.time()
            n = [0]

            def push(rows):
                n[0] += len(rows)
                if rows:
                    _call("/api/breadth-monitor/custom/internal/history",
                          {"key": key, "state": "running", "rows": [[d, _wire(v)] for d, v in rows]})
            if rule.get("universe") in bcd.INDEX_UNIVERSES and not src.has_index(rule["universe"]):
                raise RuntimeError("the index's past members could not be read")     # tried again, never "done" empty
            got = history_cube(rule, cube, meta, on_chunk=push, scan=scan) if cube is not None else history(
                rule, src, meta, on_chunk=push)
            _call("/api/breadth-monitor/custom/internal/history",
                  {"key": key, "state": "done", "first": got[0][0] if got else None,
                   "last": got[-1][0] if got else None})
            finished += 1
            _STATUS["done"] += 1
            try:
                src.save_members()
            except Exception:                      # noqa: BLE001 - only a cache
                pass
            print(f"[custom-backfill] {key}: {n[0]} sessions in {time.time() - t0:.1f}s "
                  f"({'cube' if cube is not None else 'day files'}; {timing_line()})", flush=True)
        except Exception as e:                     # noqa: BLE001 - one metric never stops the rest
            _STATUS["failed"] += 1
            print(f"[custom-backfill] {key} failed: {type(e).__name__}: {e}", flush=True)
            try:
                _call("/api/breadth-monitor/custom/internal/history",
                      {"key": key, "state": "failed", "reason": "The history could not be built. It will be retried."})
            except Exception:                      # noqa: BLE001
                pass
    _STATUS["current"] = None
    return finished


#: The site's own columns (`breadth_house`) carry on from the day files: due at the start and after each new day file.
_HOUSE: dict = {"due": True, "at": 0.0}
HOUSE_RETRY_S = 900


def house_once() -> int:
    """Each of the site's own columns, its sessions after the last one held. Returns how many got new days. A member's
    column never waits for this: it runs only when the queue is empty, one column a pass."""
    if not _HOUSE["due"] or time.time() - _HOUSE["at"] < HOUSE_RETRY_S:
        return 0
    done = 0
    try:
        q = _call("/api/breadth-monitor/custom/internal/house")
        rows = q.get("rules") or []
        src = _source() if rows else None
        cube = _cube(src) if rows else None
        if rows and cube is None:
            _HOUSE["at"] = time.time()
            return 0
        for r in rows:
            got = history_cube(r["rule"], cube, q.get("meta") or {}, after=r["last"])
            if got:
                _call("/api/breadth-monitor/custom/internal/history",
                      {"key": r["key"], "state": "done", "rows": [[d, _wire(v)] for d, v in got],
                       "last": got[-1][0]})
                done += 1
        _HOUSE["due"] = False
        if done:
            print(f"[custom-backfill] {done} of the site's own columns brought up to date", flush=True)
    except Exception as e:                         # noqa: BLE001 - tried again later
        _HOUSE["at"] = time.time()
        print(f"[custom-backfill] the site's own columns wait: {_why(e)}", flush=True)
    return done


def _wire(v):
    """A value as posted: a number as a float, a name answer ("the top theme", owner 2026-12-09) as its text."""
    return v if isinstance(v, str) else float(v)


def loop() -> None:
    _STATUS["started"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    try:                                           # build the cube before anyone asks (minutes once, then a year)
        top_up()
        _cube(_source())
    except Exception as e:                         # noqa: BLE001
        print(f"[custom-backfill] cube warm failed: {type(e).__name__}", flush=True)
    while True:
        _STATUS["last_poll"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        t0 = time.time()
        try:
            run_once(wait=WAIT_S)
        except Exception as e:                     # noqa: BLE001 - the website may be redeploying: next poll
            print(f"[custom-backfill] poll failed: {_why(e)}", flush=True)
            time.sleep(10)
            continue
        if not _STATUS.get("last_queue") and time.time() - t0 < 2:   # nothing, at once: a website without the wait
            time.sleep(POLL_S)


def drill_once(wait: int = 0) -> int:
    """(owner 2026-12-08) answer the website's day-list requests (a Monitor cell clicked on an older day) from the
    cube. Its own thread, so a click never waits behind a history. Returns how many were answered."""
    q = _call(f"/api/breadth-monitor/custom/internal/drill-queue?meta=1{f'&wait={wait}' if wait else ''}",
              timeout=wait + 60)
    reqs = q.get("requests") or []
    cube = _CUBE.get("cube")
    if not reqs or cube is None:
        return 0                                   # no cube yet: the website asks again once its request goes stale
    done = 0
    for r in reqs:
        t0 = time.time()
        try:
            with _CUBE_LOCK:
                if not cube.ready():
                    return done
                ans = drill_day(r["rule"], cube, r["date"], q.get("meta"))
        except Exception as e:                     # noqa: BLE001 - one bad request never stops the rest
            print(f"[custom-drill] {r.get('key')} {r.get('date')} failed: {type(e).__name__}: {e}", flush=True)
            ans = {"items": [], "total": 0, "reason": "The list for that day could not be worked out."}
        _call("/api/breadth-monitor/custom/internal/drill", {"key": r["key"], "date": r["date"], **ans})
        done += 1
        print(f"[custom-drill] {r['key']} {r['date']}: {ans.get('total', 0)} stocks in {time.time() - t0:.1f}s",
              flush=True)
    return done


def drill_loop() -> None:
    while True:
        t0 = time.time()
        try:
            n = drill_once(wait=WAIT_S)
        except Exception as e:                     # noqa: BLE001 - the website may be redeploying
            print(f"[custom-drill] poll failed: {_why(e)}", flush=True)
            time.sleep(10)
            continue
        # (owner 2026-12-08) pace only an empty answer that came back at once (an older website, or no cube yet):
        # after real work it asks again straight away (the next click, the days either side)
        if not n and time.time() - t0 < 2:
            time.sleep(5)


def start_thread() -> Optional[threading.Thread]:
    if not enabled():
        return None
    th = threading.Thread(target=loop, name="breadth-custom-backfill", daemon=True)
    th.start()
    threading.Thread(target=drill_loop, name="breadth-custom-drill", daemon=True).start()
    return th


def status() -> dict:
    return {"enabled": enabled(), **_STATUS}
