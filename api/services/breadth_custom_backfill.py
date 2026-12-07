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

ROOT = os.environ.get("BREADTH_CUSTOM_PIT_ROOT", "/data/_audit/uct_pit")
CHUNK = 250
POLL_S = int(os.environ.get("BREADTH_CUSTOM_BACKFILL_POLL_S", "120"))
#: The official history's first session per universe (breadth_authority / breadth_exchange_authority).
START = {"uct": "2008-01-02", "us": "2008-01-02", "nyse": "2009-06-11", "nasdaq": "2008-01-02"}


def enabled() -> bool:
    return os.environ.get("BREADTH_CUSTOM_BACKFILL") == "1"


def norm(t: str) -> str:
    return str(t).replace("-", ".").replace("/", ".").upper()


# ── the website (service credential) ────────────────────────────────────────────────────────────────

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

    def __init__(self, root: str = ROOT, collector_lists: Optional[dict] = None, ref_map: Optional[dict] = None):
        self.root = root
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

    def day(self, d: str) -> dict:
        if d not in self._days:
            if len(self._days) > CHUNK + bcd.WARMUP + 10:
                self._days.pop(next(iter(self._days)))
            with gzip.open(os.path.join(self.root, "grouped", f"{d}.json.gz"), "rt") as fh:
                self._days[d] = {norm(k): v for k, v in json.load(fh).items()}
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
            path = os.environ.get("DIV_TABLE") or next(iter(sorted(glob.glob(
                "/data/breadth_v2_producer/vintages/*/inputs_*/dividend_basis_table.json"), reverse=True)), None)
            self._divs = {}
            if path and os.path.exists(path):
                with open(path) as fh:
                    self._divs = {norm(t): evs for t, evs in (json.load(fh).get("applied") or {}).items()}
        return self._divs

    def uct_ledger(self) -> dict:
        if self._ledger is None:
            import glob
            path = os.environ.get("BREADTH_CUSTOM_UCT_LEDGER") or next(iter(sorted(
                glob.glob(os.path.join(self.root, "*ledger*.json")), key=os.path.getmtime, reverse=True)), None)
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


def _frame(src: Source, days: list, tickers: list) -> tuple:
    """(o, h, l, c, v) stocks × days, split- and dividend-adjusted the way the UCT rebuild's compute.py does."""
    import bisect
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
    for t, evs in src.splits().items():
        i = pos.get(t)
        if i is None:
            continue
        for ex, r in evs:
            j = bisect.bisect_left(days, ex)
            if 0 < j <= m:
                o[i, :j] /= r
                h[i, :j] /= r
                lo[i, :j] /= r
                c[i, :j] /= r
                v[i, :j] *= r
    for t, evs in src.dividends().items():
        i = pos.get(t)
        if i is None:
            continue
        for sess, r in evs:
            j = bisect.bisect_left(days, sess)
            if 0 < j <= m and 0 < r <= 1:
                c[i, :j] *= r                         # closes only, as the official levels (compute.py)
    return o, h, lo, c, v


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
        o, h, lo, c, v = _frame(src, days, tickers)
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
        fr, lv = bcd.block(o, h, lo, c, v, len(days) - len(target), {u: mask}, meta_rows)
        vals = bcd.values(rule, fr, lv, vocab)
        rows = [(d, val) for d, val in zip(target, vals) if mem_by_day.get(d) is not None and val is not None]
        out += rows
        if on_chunk:
            on_chunk(rows)
    return out


# ── the loop ────────────────────────────────────────────────────────────────────────────────────────

_SRC: dict = {"src": None, "at": 0.0}
_STATUS: dict = {"started": None, "last_poll": None, "done": 0, "failed": 0, "current": None}


def run_once(src: Optional[Source] = None) -> int:
    """Backfill every queued metric (oldest first). Returns how many finished."""
    if src is None:
        top_up()
        if _SRC.get("src") is not None:
            _SRC["src"]._splits = None                 # re-read: a top-up may have added splits
    q = _call("/api/breadth-monitor/custom/internal/queue?meta=1")
    queued = q.get("rules") or []
    if not queued:
        return 0
    if src is None and _SRC.get("src") is not None and time.time() - _SRC["at"] < 6 * 3600:
        src = _SRC["src"]
    if src is None:
        collector = None
        try:
            exp = _call("/api/breadth-monitor/pit-export?since=2026-01-01", timeout=300).get("sessions") or {}
            collector = {d: {norm(t) for t in (e.get("tickers") or [])} for d, e in exp.items()}
        except Exception as e:                     # noqa: BLE001 - UCT after the ledger reads blank
            print(f"[custom-backfill] collector lists unavailable: {type(e).__name__}", flush=True)
        src = Source(collector_lists=collector)
        _SRC.update(src=src, at=time.time())
    meta = q.get("meta") or {}
    finished = 0
    for item in queued:
        key, rule = item["key"], item["rule"]
        _STATUS["current"] = key
        ok, why = bcd.history_support(rule)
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
                          {"key": key, "state": "running", "rows": [[d, float(v)] for d, v in rows]})
            got = history(rule, src, meta, on_chunk=push)
            _call("/api/breadth-monitor/custom/internal/history",
                  {"key": key, "state": "done", "first": got[0][0] if got else None,
                   "last": got[-1][0] if got else None})
            finished += 1
            _STATUS["done"] += 1
            try:
                src.save_members()
            except Exception:                      # noqa: BLE001 - only a cache
                pass
            print(f"[custom-backfill] {key}: {n[0]} sessions in {time.time() - t0:.0f}s", flush=True)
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


def loop() -> None:
    _STATUS["started"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    while True:
        _STATUS["last_poll"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        try:
            run_once()
        except Exception as e:                     # noqa: BLE001 - the website may be redeploying: next poll
            print(f"[custom-backfill] poll failed: {type(e).__name__}", flush=True)
        time.sleep(POLL_S)


def start_thread() -> Optional[threading.Thread]:
    if not enabled():
        return None
    th = threading.Thread(target=loop, name="breadth-custom-backfill", daemon=True)
    th.start()
    return th


def status() -> dict:
    return {"enabled": enabled(), **_STATUS}
