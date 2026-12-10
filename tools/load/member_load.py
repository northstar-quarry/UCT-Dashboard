"""Simulated members on the CHART PATH, ramped 50 -> 500 (infrastructure plan for scale 2026-12-08, Phase 1).

⛔ WHERE IT MAY RUN. `run` refuses every target that is not this machine (localhost, 127.0.0.1, [::1]) unless
`--allow-host <name>` names it (a later staging run is one flag), and refuses production ALWAYS, whatever is allowed:
uctintelligence.com and every *.uctintelligence.com, *.railway.app / *.up.railway.app, *.railway.internal
(`check_target`, tests/test_member_load_host_refusal.py). `seed` and `serve-local` refuse the production data roots
(C:/data, /data) the same way (`check_data_dir`).

ONE MEMBER (what a signed-in desktop browser on /charts does in a live session; the sources are the client's own numbers):
  streams held   /api/stream/prices  one pooled SSE for the list prices shown (lib/priceStreamManager.js, <=50 a connection)
                 /api/stream/bars    one pooled SSE: the chart's pair (`SYM:tf`; a D/W/M chart streams `SYM:1`, the 1m it
                                     folds: data/barStore/liveFeed.js streamTf) + up to 2 rows ahead as `ahead=`
                                     (lib/barsStreamManager.js AHEAD_MAX_PAIRS, prefetch NEIGHBOR_LIVE_ROWS), rebuilt 400 ms
                                     after a switch (REBUILD_DEBOUNCE_MS)
                 /api/stream/quotes  the pushed list prices: ON by default for every member since 2026-12-08
                                     (lib/quotePushGate.js `_defaultOn`); `--no-quotes-push` models a refused push
  polls          /api/live-prices    every 2 s on a desktop in a live session (hooks/livePriceStore.js _intervalMs; 4 s on
                                     a phone, 30 s with the market closed, 15 s while the quote push is healthy)
                 /api/bars tail      every 30 s for the shown intraday series, `since=` its last bar
                                     (utils/intradayTailPoll.js INTRADAY_POLL_MS); a D chart every 300 s
                                     (data/barStore/network.js DAILY_POLL_MS)
                 /api/auth/me        every 600 s while a stream is held (lib/edgeEntitlement.js EDGE_REFRESH_MS), and once
                                     at boot
  per switch     /api/bars/<sym>?tf=..&bars=<first paint>[&session=rth] (data/barStore/barsUrl.js; counts from
                 utils/barsBackfill.js: 5/15 -> 1152, 60 -> 1138, D -> 1000), a D chart also its sealed deep history
                 /api/bars-history/<sym>?tf=D&bars=12500&r=4 (network.js barsHistoryUrl), the chart's metadata
                 /api/ticker-meta/<sym>, /api/ticker-ipo/<sym>, /api/chart/markers/<sym>?days=36500
                 (components/chart/chartMetaStore.js), the side reads every chart page makes for its symbol
                 /api/delisted/<sym> (hooks/delistedKey.js), /api/research/snapshot/<sym>, /api/single-stock-etfs/<sym>,
                 --neighbors rows of the list prefetched (/api/bars of the next row) with --side-rows of the side reads,
                 and the bars stream rebuilt on the new pair.
                 Measured on production 2026-12-08 (owner board trace, 33 first-visit clicks, 3,006 responses): 10.3
                 ORIGIN requests a click; /api/delisted/* 61 of 61 at the origin (never edge-cached), /api/chart/* 64 of
                 66, /api/research/* 61 of 63: about 2 of each a click, hence --side-rows 2 (the shown row + the next).
In production /api/bars and /api/bars-history are answered at the edge or by bars-api, and /api/stream/bars and
/api/stream/quotes by stream-edge (edge/bars-edge-router); /api/live-prices, /api/stream/prices and /api/auth/me reach
web. A local run sends ALL of it to one process: the serving path's worst case. `--bars-target` / `--stream-target`
point those route families elsewhere (each target passes the same host check).

Recorded per step: p50/p95/p99/max and status codes per route, the stream opens (refused, dropped, first-frame latency),
the target process's CPU (cores) and RSS (psutil when installed, else the OS directly), and this generator's own
event-loop lag (a lagging generator reports its own slowness as the server's; read that column before the others).

Usage (this PC, see `serve-local` for the isolated backend):
  python tools/load/member_load.py seed --auth-db U:/data/auth.db --members 500 --out <scratch>/tokens.json
  python tools/load/member_load.py serve-local --data-dir U:/data --port 8000 --pid-file <scratch>/server.pid
  python tools/load/member_load.py run --target http://127.0.0.1:8000 --tokens <scratch>/tokens.json \
      --symbols <scratch>/syms.txt --server-pid <pid> --steps 50,100,200,300,400,500 --out <scratch>/results.json
Never prints a session token.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import re
import secrets
import sqlite3
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from http.cookiejar import CookieJar, DefaultCookiePolicy
from pathlib import Path
from urllib.parse import urlsplit

# ── WHERE IT MAY RUN ─────────────────────────────────────────────────────────────────────────────────────────────

LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
# Production, refused even when `--allow-host` names it. A name equal to or under any of these.
NEVER_HOSTS = ("uctintelligence.com", "railway.internal")
# Railway's public service domains. Production's live here (web-production-05cb6, bars-api-production-1052,
# stream-edge-production, web-front-production-...), and a STAGING environment's will too. A name under these is
# refused like production UNLESS `--allow-host` names it exactly AND its first label names a staging environment and
# no production one (`is_staging_label`): Railway builds a service domain from `<service>-<environment>`, so the
# staging copies the plan asks for are `web-staging...`, `bars-api-staging...`. A domain that says neither (a custom
# service domain) is refused: the harness cannot tell it from production.
RAILWAY_PUBLIC = ("railway.app",)
STAGING_WORD = "staging"


def is_staging_label(host: str) -> bool:
    """True iff the host's FIRST label says `staging` and says neither `production` nor the word `prod`."""
    label = host.split(".", 1)[0]
    return STAGING_WORD in label and "production" not in label and "prod" not in re.split(r"[^a-z0-9]+", label)


class TargetRefused(ValueError):
    """The target is not one this harness may load."""


def _norm_host(h: str) -> str:
    return (h or "").strip().lower().rstrip(".").strip("[]")


def check_target(url: str, allow_hosts=()) -> str:
    """Return `url` when it may be loaded, else raise TargetRefused.

    Allowed: this machine (localhost, 127.0.0.1, [::1]) and any host named in `allow_hosts`. Refused always:
    production (NEVER_HOSTS and every name under them), every Railway public domain that is not a named STAGING host
    (RAILWAY_PUBLIC, `is_staging_label`), URLs with credentials in them, any scheme but http(s)."""
    try:
        parts = urlsplit(str(url))
        host = _norm_host(parts.hostname or "")
        parts.port   # a malformed port raises here
    except ValueError as e:
        raise TargetRefused(f"refused: unparseable target {url!r} ({e})") from None
    if parts.scheme not in ("http", "https"):
        raise TargetRefused(f"refused: scheme {parts.scheme!r} (http or https only)")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise TargetRefused("refused: a target carrying credentials in its URL")
    if not host:
        raise TargetRefused(f"refused: no host in {url!r}")
    for never in NEVER_HOSTS:
        if host == never or host.endswith("." + never):
            raise TargetRefused(f"refused: {host} is production ({never}); this harness never loads it")
    if host in LOCAL_HOSTS:
        return url
    allowed = {_norm_host(h) for h in (allow_hosts or ()) if _norm_host(h)}
    for rw in RAILWAY_PUBLIC:
        if host == rw or host.endswith("." + rw):
            if host in allowed and is_staging_label(host):
                return url
            raise TargetRefused(f"refused: {host} is a Railway domain ({rw}) and not a named STAGING host; production "
                                f"lives there and this harness never loads it")
    if host in allowed:
        return url
    raise TargetRefused(f"refused: {host} is not this machine; name it with --allow-host to load it")


_PROD_DATA_ROOTS = ("C:/data", "/data")


def staging_environment() -> str | None:
    """The Railway environment this process runs in when it is a STAGING one (RAILWAY_ENVIRONMENT_NAME, set by
    Railway in every container), else None: unset (this PC), production, or a name that does not say staging."""
    name = (os.environ.get("RAILWAY_ENVIRONMENT_NAME") or "").strip().lower()
    return name if name and is_staging_label(name) else None


def check_data_dir(path, staging: bool = False) -> Path:
    """Return the resolved path unless it is (or is under) a production data root (C:/data, /data). The local data
    roots: `C:/data` is the PRODUCTION data on the production PC; `/data` is the Railway volume (and resolves to
    `<current drive>:/data` on Windows, so it is checked as written AND as resolved).

    `staging` (`seed --staging`, run INSIDE a staging container): `/data` is that environment's own volume, so it is
    allowed when, and only when, Railway says this container is a staging environment (`staging_environment`).
    `C:/data` never is."""
    p = Path(path).resolve()
    roots = _PROD_DATA_ROOTS
    if staging:
        if staging_environment() is None:
            raise TargetRefused("refused: --staging outside a Railway STAGING environment "
                                "(RAILWAY_ENVIRONMENT_NAME must name one)")
        roots = tuple(r for r in roots if r != "/data")
    for root in roots:
        try:
            r = Path(root).resolve()
        except OSError:
            continue
        if p == r or r in p.parents:
            raise TargetRefused(f"refused: {p} is the production data root {r} or under it")
    return p


# ── THE MEMBER MODEL (see the module docstring for each number's source) ─────────────────────────────────────────

LIVE_PRICES_POLL_S = 2.0
LIVE_PRICES_POLL_PUSH_S = 15.0
INTRADAY_TAIL_POLL_S = 30.0
DAILY_POLL_S = 300.0
EDGE_REFRESH_S = 600.0
STREAM_REBUILD_S = 0.4
FIRST_PAINT_BARS = {"D": 1000, "1": 1000, "5": 1152, "15": 1152, "60": 1138}   # 1m: max(1000, ceil(390 / RTH share))
DEEP_D_BARS = 12500
HISTORY_URL_REV = "4"
TF_MIX = (("D", 0.40), ("5", 0.25), ("60", 0.20), ("15", 0.15))
LIST_TICKERS = 40          # the list prices a chart page shows (watchlist rail + header)
AHEAD_ROWS = 2
# Per-symbol side reads of a chart switch: (path template, report row). The first three families are the ones the
# production trace measured at the origin about twice a click (shown row + the row ahead).
SIDE_READS = (("/api/delisted/{s}", "delisted"), ("/api/chart/markers/{s}?days=36500", "chart/markers"),
              ("/api/research/snapshot/{s}", "research/snapshot"))
META_READS = (("/api/ticker-meta/{s}", "ticker-meta"), ("/api/ticker-ipo/{s}", "ticker-ipo"),
              ("/api/single-stock-etfs/{s}", "single-stock-etfs"))
SIDE_PREFIXES = ("/api/ticker-meta/", "/api/ticker-ipo/", "/api/chart/markers/", "/api/delisted/",
                 "/api/research/snapshot/", "/api/single-stock-etfs/")


def bars_url(sym: str, tf: str, bars: int, since: int | None = None) -> str:
    sess = "&session=rth" if tf != "D" else ""
    u = f"/api/bars/{sym}?tf={tf}&bars={bars}{sess}"
    return u + (f"&since={since}" if since is not None else "")


def route_of(path: str) -> str:
    """The report's row for a request path (one row per route family, never per symbol)."""
    p = path.split("?")[0]
    q = path.split("?")[1] if "?" in path else ""
    if p.startswith("/api/bars-history/"):
        return "bars-history"
    if p.startswith("/api/bars/"):
        tf = (re.search(r"(?:^|&)tf=([^&]+)", q) or [None, "?"])[1]
        return "bars tail-poll" if "since=" in q else f"bars tf={tf}"
    for pre in SIDE_PREFIXES:
        if p.startswith(pre):
            return pre.strip("/").replace("api/", "")
    return p


# ── STATS ────────────────────────────────────────────────────────────────────────────────────────────────────────

def pct(v, q):
    if not v:
        return None
    v = sorted(v)
    return v[min(len(v) - 1, int(len(v) * q))]


class Stats:
    def __init__(self):
        self.open_now: dict = {}     # streams held open right now, by kind (a gauge: never reset by a step)
        self.reset()

    def reset(self):
        self.rows: dict = {}
        self.streams: dict = {}

    def add(self, route, status, ms, srv=None):
        r = self.rows.setdefault(route, {"ms": [], "srv": [], "st": {}})
        r["ms"].append(ms)
        r["st"][status] = r["st"].get(status, 0) + 1
        if srv is not None:
            r["srv"].append(srv)

    def stream(self, kind) -> dict:
        return self.streams.setdefault(kind, {"opened": 0, "refused": {}, "dropped": 0, "frames": 0, "first_ms": [], "open_ms": []})

    def take(self):
        out = (self.rows, self.streams)
        self.reset()
        return out


# A live-prices 503 whose body says the provider gave nothing (no quote source: every local run). Reported in its own
# column, not counted as a failure: the request was authenticated and served its answer path; only the quotes are absent.
NO_QUOTE_SOURCE = "503-no-quote-source"

_SRV = re.compile(r"app;dur=([\d.]+)")


# ── THE TARGET PROCESS (CPU and RSS) ─────────────────────────────────────────────────────────────────────────────

class ProcSampler:
    """CPU seconds and resident memory of one process: psutil when installed, else the OS directly."""

    def __init__(self, pid: int | None):
        self.pid = pid
        self._ps = None
        self._h = None
        if not pid:
            return
        try:
            import psutil  # noqa: PLC0415 - optional
            self._ps = psutil.Process(pid)
        except Exception:  # noqa: BLE001 - absent or refused: fall back
            self._ps = None
        if self._ps is None and sys.platform == "win32":
            import ctypes  # noqa: PLC0415
            self._k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            self._psapi = ctypes.WinDLL("psapi", use_last_error=True)
            self._k32.OpenProcess.restype = ctypes.c_void_p
            self._h = self._k32.OpenProcess(0x1000 | 0x0010, False, int(pid))   # QUERY_LIMITED_INFORMATION | VM_READ
            if not self._h:
                self._h = self._k32.OpenProcess(0x1000, False, int(pid))

    def read(self):
        """(cpu seconds, rss bytes) or (None, None)."""
        if self._ps is not None:
            try:
                t = self._ps.cpu_times()
                return t.user + t.system, self._ps.memory_info().rss
            except Exception:  # noqa: BLE001
                return None, None
        if self._h:
            import ctypes  # noqa: PLC0415
            from ctypes import wintypes  # noqa: PLC0415

            ft = [wintypes.FILETIME() for _ in range(4)]
            if not self._k32.GetProcessTimes(ctypes.c_void_p(self._h), *[ctypes.byref(f) for f in ft]):
                return None, None
            cpu = sum(((f.dwHighDateTime << 32) | f.dwLowDateTime) for f in ft[2:]) / 1e7

            class PMC(ctypes.Structure):
                _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
                    (n, ctypes.c_size_t) for n in ("PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage",
                                                   "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage",
                                                   "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage")]
            m = PMC()
            m.cb = ctypes.sizeof(PMC)
            ok = self._psapi.GetProcessMemoryInfo(ctypes.c_void_p(self._h), ctypes.byref(m), m.cb)
            return cpu, (m.WorkingSetSize if ok else None)
        if self.pid and os.path.exists(f"/proc/{self.pid}/stat"):
            try:
                f = open(f"/proc/{self.pid}/stat").read().rsplit(")", 1)[1].split()
                cpu = (int(f[11]) + int(f[12])) / os.sysconf("SC_CLK_TCK")
                rss = int(f[21]) * os.sysconf("SC_PAGE_SIZE")
                return cpu, rss
            except Exception:  # noqa: BLE001
                return None, None
        return None, None


async def sample_loop(sampler: ProcSampler, sink: list, stop: asyncio.Event, every=1.0):
    """Append (wall, cpu cores over the last interval, rss MB, generator loop lag ms) every `every` s."""
    last_wall, (last_cpu, _) = time.monotonic(), sampler.read()
    while not stop.is_set():
        t0 = time.monotonic()
        try:
            await asyncio.wait_for(stop.wait(), timeout=every)
        except asyncio.TimeoutError:
            pass
        now = time.monotonic()
        lag = max(0.0, (now - t0 - every) * 1000) if not stop.is_set() else 0.0
        cpu, rss = sampler.read()
        cores = (cpu - last_cpu) / (now - last_wall) if (cpu is not None and last_cpu is not None) else None
        sink.append((now, cores, rss / 2**20 if rss else None, lag))
        last_wall, last_cpu = now, cpu


# ── ONE MEMBER ───────────────────────────────────────────────────────────────────────────────────────────────────

class Targets:
    def __init__(self, web: str, bars: str, stream: str):
        self.web, self.bars, self.stream = web.rstrip("/"), bars.rstrip("/"), stream.rstrip("/")

    def base_for(self, path: str) -> str:
        if path.startswith(("/api/bars/", "/api/bars-history/")):
            return self.bars
        if path.startswith(("/api/stream/bars", "/api/stream/quotes")):
            return self.stream
        return self.web


EDGE_COOKIE = "uct_chart_edge"          # api/chart_edge_token.py COOKIE_NAME
_EDGE_SET_RE = re.compile(EDGE_COOKIE + r"=([^;]*)")


def cookie_header(token) -> str:
    """The member's Cookie header. `token` is the session token, or the member's {"session", "edge"} credentials: the
    signed edge cookie /api/auth/me hands a member (api/routers/auth.py) rides along once known, as it does in the
    browser. stream-edge admits a stream on it alone (api/stream_edge_main.py `edge_access`), so a run whose
    --stream-target is a stream-edge service needs it; a single local backend reads the session and ignores it."""
    if isinstance(token, dict):
        edge = token.get("edge")
        return f"uct_session={token['session']}" + (f"; {EDGE_COOKIE}={edge}" if edge else "")
    return f"uct_session={token}"


def take_edge_cookie(token, set_cookies) -> None:
    """Keep the newest edge cookie a response set (an empty value = revoked: forget it)."""
    if not isinstance(token, dict):
        return
    for sc in set_cookies or ():
        m = _EDGE_SET_RE.search(sc or "")
        if m:
            token["edge"] = m.group(1).strip().strip('"') or None   # Starlette deletes with `=""`


async def get(client, tg: Targets, token, path: str, stats: Stats, parse=False):
    t0 = time.monotonic()
    try:
        r = await client.get(tg.base_for(path) + path, headers={"Cookie": cookie_header(token)})
        body = r.content
        if path.startswith("/api/auth/me"):
            take_edge_cookie(token, r.headers.get_list("set-cookie"))
        m = _SRV.search(r.headers.get("server-timing", ""))
        status = r.status_code
        if status == 503 and path.startswith("/api/live-prices") and b"Pricing service unavailable" in body:
            status = NO_QUOTE_SOURCE   # the provider answered nothing and nothing was cached (a local run has no quote feed)
        stats.add(route_of(path), status, (time.monotonic() - t0) * 1000, float(m.group(1)) if m else None)
        if parse and r.status_code == 200:
            try:
                return json.loads(body)
            except ValueError:
                return None
        return r.status_code
    except Exception as e:  # noqa: BLE001 - recorded as the failure it is
        stats.add(route_of(path), type(e).__name__, (time.monotonic() - t0) * 1000)
        return None


async def hold_stream(client, tg: Targets, token: str, kind: str, path: str, stats: Stats, stop: asyncio.Event):
    """One SSE held until `stop`. Records the open (status), the first complete frame's latency and frames received.
    Never parses prices."""
    stats.stream(kind)   # looked up at EVERY record: a step boundary (Stats.take) replaces the dict
    t0 = time.monotonic()
    held = False
    try:
        async with client.stream("GET", tg.base_for(path) + path,
                                 headers={"Cookie": cookie_header(token), "Accept": "text/event-stream"}) as r:
            if r.status_code != 200:
                stats.stream(kind)["refused"][r.status_code] = stats.stream(kind)["refused"].get(r.status_code, 0) + 1
                await r.aread()
                return
            stats.stream(kind)["opened"] += 1
            stats.stream(kind)["open_ms"].append((time.monotonic() - t0) * 1000)
            stats.open_now[kind] = stats.open_now.get(kind, 0) + 1
            held = True
            first = True
            buf = b""
            it = r.aiter_raw().__aiter__()
            while not stop.is_set():
                nxt = asyncio.ensure_future(it.__anext__())
                stopper = asyncio.ensure_future(stop.wait())
                done, _ = await asyncio.wait({nxt, stopper}, return_when=asyncio.FIRST_COMPLETED)
                if nxt not in done:
                    nxt.cancel()
                    stopper.cancel()
                    break
                stopper.cancel()
                try:
                    chunk = nxt.result()
                except StopAsyncIteration:
                    if not stop.is_set():
                        stats.stream(kind)["dropped"] += 1
                    return
                buf += chunk
                n = buf.count(b"\n\n") + buf.count(b"\r\n\r\n")
                if n:
                    if first:
                        stats.stream(kind)["first_ms"].append((time.monotonic() - t0) * 1000)
                        first = False
                    stats.stream(kind)["frames"] += n
                    buf = buf[max(buf.rfind(b"\n\n"), buf.rfind(b"\r\n\r\n")) + 2:]
    except asyncio.CancelledError:
        raise
    except Exception as e:  # noqa: BLE001
        if not stop.is_set():
            if not held:
                stats.stream(kind)["refused"][type(e).__name__] = stats.stream(kind)["refused"].get(type(e).__name__, 0) + 1
            else:
                stats.stream(kind)["dropped"] += 1
    finally:
        if held:
            stats.open_now[kind] -= 1


# ── THE FIELD'S SWITCH MIX (`--field-mix`) ────────────────────────────────────────────────────────────────────────
# Members' own pages count every chart switch by trigger x timeframe class x in-session (app/src/lib/switchSpeed.js,
# sent by lib/perfBeacon.js; served by GET /api/admin/perf/field-switches, api/services/perf_beacon.py
# `field_switch_speed`, SWITCH_TRIGGER x SWITCH_TF). An admin saves that answer as JSON (tools/field_switch_speed.py
# reads the same file); `--field-mix <file>` replaces the model's TF_MIX and typed share with the field's IN-SESSION
# (rth) shares. The field's tf classes are coarser than the model: `intraday-other` keeps TF_MIX's own 5/15/60 split.
FIELD_TF = {"daily-plus": ("D",), "intraday-1m": ("1",), "intraday-other": ("5", "15", "60")}


def field_mix(data: dict) -> dict:
    """{tf_mix: ((tf, share), ...), typed: share, switches: n} from a saved field-switches answer's in-session cells.
    Raises ValueError when the file is not that answer or holds no in-session switch."""
    cells = data.get("cells") if isinstance(data, dict) else None
    if not isinstance(cells, list):
        raise ValueError("not a saved GET /api/admin/perf/field-switches answer (no `cells`)")
    by_tf: dict = {}
    by_trigger: dict = {}
    for c in cells:
        if not isinstance(c, dict) or not c.get("rth"):
            continue
        n = sum(int(x) for x in (c.get("n") or []) if isinstance(x, (int, float)))
        if n <= 0 or c.get("tf") not in FIELD_TF:
            continue
        by_tf[c["tf"]] = by_tf.get(c["tf"], 0) + n
        by_trigger[c.get("trigger")] = by_trigger.get(c.get("trigger"), 0) + n
    total = sum(by_tf.values())
    if total <= 0:
        raise ValueError("no in-session switch in the field answer")
    model = dict(TF_MIX)
    mix = []
    for cls, tfs in FIELD_TF.items():
        share = by_tf.get(cls, 0) / total
        inner = sum(model.get(tf, 0) for tf in tfs) or 1.0
        for tf in tfs:
            w = share * (model.get(tf, 0) / inner if len(tfs) > 1 else 1.0)
            if w > 0:
                mix.append((tf, round(w, 4)))
    return {"tf_mix": tuple(mix), "typed": round(by_trigger.get("typed", 0) / total, 4), "switches": total}


def pick_tf(rnd: random.Random, tf_mix=TF_MIX) -> str:
    x, acc = rnd.random(), 0.0
    for tf, w in tf_mix:
        acc += w
        if x < acc:
            return tf
    return tf_mix[-1][0]


async def _every(quit_all: asyncio.Event, first_s: float, period_s, fn):
    """Call `fn()` after `first_s`, then `period_s()` after each call COMPLETES (a closed loop, as the client's own
    timers are: the next poll is scheduled when the last one has answered, so a slow server slows the poll)."""
    wait = first_s
    while not quit_all.is_set():
        try:
            await asyncio.wait_for(quit_all.wait(), timeout=max(0.0, wait))
            return
        except asyncio.TimeoutError:
            pass
        await fn()
        wait = period_s()


async def member(i, client, tg: Targets, token, syms, stats, quit_all, a):
    rnd = random.Random(i)
    token = {"session": token, "edge": None}     # the edge cookie joins it at the first /api/auth/me (cookie_header)
    await asyncio.sleep(rnd.uniform(0, 1.0))
    lst = rnd.sample(syms, min(LIST_TICKERS, len(syms)))
    st = {"row": rnd.randrange(len(lst)), "sym": None, "tf": None, "last_t": None}
    streams: list[tuple[asyncio.Event, asyncio.Task]] = []

    def open_stream(kind, path):
        ev = asyncio.Event()
        streams[:] = [(e, t) for e, t in streams if not t.done()]
        streams.append((ev, asyncio.create_task(hold_stream(client, tg, token, kind, path, stats, ev))))
        return ev

    tf_mix = getattr(a, "tf_mix", None) or TF_MIX
    typed_share = getattr(a, "typed_share", 0.0) or 0.0

    async def switch():
        # A TYPED switch names a symbol from anywhere (not the list's next row): no row ahead, so no neighbour
        # prefetch and only its own side reads. A list switch moves to the next row, as before.
        typed = typed_share > 0 and rnd.random() < typed_share
        if typed:
            row, sym = st["row"], rnd.choice(syms)
        else:
            st["row"] = row = (st["row"] + 1) % len(lst)
            sym = lst[row]
        tf = pick_tf(rnd, tf_mix)
        reads = [get(client, tg, token, bars_url(sym, tf, FIRST_PAINT_BARS[tf]), stats, parse=True)]
        if tf == "D":
            reads.append(get(client, tg, token, f"/api/bars-history/{sym}?tf=D&bars={DEEP_D_BARS}&r={HISTORY_URL_REV}", stats))
        reads += [get(client, tg, token, t.format(s=sym), stats) for t, _ in META_READS]
        for k in range(1 if typed else max(1, a.side_rows)):
            s_k = sym if k == 0 else lst[(row + k) % len(lst)]
            reads += [get(client, tg, token, t.format(s=s_k), stats) for t, _ in SIDE_READS]
        for k in range(1, 0 if typed else a.neighbors + 1):
            reads.append(get(client, tg, token, bars_url(lst[(row + k) % len(lst)], tf, FIRST_PAINT_BARS[tf]), stats))
        body = (await asyncio.gather(*reads))[0]
        bars = body.get("bars") if isinstance(body, dict) else None
        st.update(sym=sym, tf=tf, last_t=bars[-1].get("t") if bars and isinstance(bars[-1], dict) else None)
        await asyncio.sleep(STREAM_REBUILD_S)
        if st.get("bars_stop") is not None:
            st["bars_stop"].set()
        pair_tf = "1" if tf == "D" else tf
        if typed:
            st["bars_stop"] = open_stream("stream/bars", f"/api/stream/bars?bars={sym}:{pair_tf}&v=2")
            return
        ahead = ",".join(f"{lst[(row + k) % len(lst)]}:{pair_tf}" for k in range(1, AHEAD_ROWS + 1))
        st["bars_stop"] = open_stream("stream/bars", f"/api/stream/bars?bars={sym}:{pair_tf}&ahead={ahead}&v=2")

    async def tail_poll():
        if st["sym"]:
            await get(client, tg, token, bars_url(st["sym"], st["tf"], FIRST_PAINT_BARS[st["tf"]], since=st["last_t"]), stats)

    poll_s = LIVE_PRICES_POLL_PUSH_S if a.quotes_push else a.poll_s
    await get(client, tg, token, "/api/auth/me", stats)
    open_stream("stream/prices", "/api/stream/prices?tickers=" + ",".join(lst[:50]))
    if a.quotes_push:
        open_stream("stream/quotes", "/api/stream/quotes?tickers=" + ",".join(lst) + "&v=2")
    loops = [
        _every(quit_all, 0, lambda: rnd.uniform(0.5, 1.5) * a.switch_s, switch),
        _every(quit_all, rnd.uniform(0, poll_s), lambda: poll_s,
               lambda: get(client, tg, token, "/api/live-prices?tickers=" + ",".join(lst), stats)),
        _every(quit_all, INTRADAY_TAIL_POLL_S, lambda: DAILY_POLL_S if st["tf"] == "D" else INTRADAY_TAIL_POLL_S, tail_poll),
        _every(quit_all, EDGE_REFRESH_S, lambda: EDGE_REFRESH_S, lambda: get(client, tg, token, "/api/auth/me", stats)),
    ]
    try:
        await asyncio.gather(*loops)
    finally:
        for ev, _ in streams:
            ev.set()
        await asyncio.gather(*(t for _, t in streams), return_exceptions=True)


# ── THE RAMP ─────────────────────────────────────────────────────────────────────────────────────────────────────

async def warm(client, tg: Targets, token: str, syms, budget_s: float, conc: int = 8) -> dict:
    """One unmeasured pass over every symbol's first-paint bars (each tf) and side reads, so the ramp measures a warm
    server (a production pod's caches are kept warm by its warmers and bars-api), bounded by `budget_s`."""
    paths = [bars_url(s, tf, FIRST_PAINT_BARS[tf]) for s in syms for tf, _ in TF_MIX]
    paths += [t.format(s=s) for s in syms for t, _ in SIDE_READS + META_READS]
    q: asyncio.Queue = asyncio.Queue()
    for p in paths:
        q.put_nowait(p)
    end = time.monotonic() + budget_s
    junk, done = Stats(), [0]

    async def worker():
        while time.monotonic() < end:
            try:
                p = q.get_nowait()
            except asyncio.QueueEmpty:
                return
            await get(client, tg, token, p, junk)
            done[0] += 1
    t0 = time.monotonic()
    await asyncio.gather(*(worker() for _ in range(conc)))
    return {"requests": done[0], "of": len(paths), "secs": round(time.monotonic() - t0, 1)}


def summarize(n, secs, rows, streams, samples, open_now=None):
    tot = sum(sum(r["st"].values()) for r in rows.values())
    bad = sum(v for r in rows.values() for k, v in r["st"].items()
              if not (isinstance(k, int) and k < 500) and k != NO_QUOTE_SOURCE)
    cores = [c for _, c, _, _ in samples if c is not None]
    rss = [m for _, _, m, _ in samples if m is not None]
    lag = [x for _, _, _, x in samples]
    out = {
        "members": n, "secs": round(secs, 1), "requests": tot, "rps": round(tot / max(secs, 1e-9), 1),
        "failed_or_5xx": bad, "failed_pct": round(100 * bad / max(tot, 1), 2),
        "server_cores_mean": round(sum(cores) / len(cores), 2) if cores else None,
        "server_cores_max": round(max(cores), 2) if cores else None,
        "server_rss_mb_max": round(max(rss)) if rss else None,
        "generator_lag_ms_p95": round(pct(lag, .95) or 0, 1),
        "routes": {}, "streams": {}, "streams_open_at_end": dict(open_now or {}),
    }
    for k, r in sorted(rows.items(), key=lambda kv: -len(kv[1]["ms"])):
        out["routes"][k] = {"n": len(r["ms"]), "p50": round(pct(r["ms"], .5), 1), "p95": round(pct(r["ms"], .95), 1),
                            "p99": round(pct(r["ms"], .99), 1), "max": round(max(r["ms"]), 1),
                            "srv_p95": round(pct(r["srv"], .95), 1) if r["srv"] else None,
                            "status": {str(c): v for c, v in r["st"].items()}}
    for k, s in streams.items():
        out["streams"][k] = {"opened": s["opened"], "refused": {str(c): v for c, v in s["refused"].items()},
                             "dropped": s["dropped"], "frames": s["frames"],
                             "open_p95": round(pct(s["open_ms"], .95), 1) if s["open_ms"] else None,
                             "first_frame_p50": round(pct(s["first_ms"], .5), 1) if s["first_ms"] else None,
                             "first_frame_p95": round(pct(s["first_ms"], .95), 1) if s["first_ms"] else None}
    return out


def print_step(s):
    print(f"\n== {s['members']} members, {s['secs']:.0f} s: {s['requests']} requests ({s['rps']}/s), failed/5xx "
          f"{s['failed_or_5xx']} ({s['failed_pct']}%) | server cores mean {s['server_cores_mean']} max "
          f"{s['server_cores_max']} rss {s['server_rss_mb_max']} MB | generator lag p95 {s['generator_lag_ms_p95']} ms"
          f" | streams open {s['streams_open_at_end']}",
          flush=True)
    for k, r in s["routes"].items():
        codes = " ".join(f"{c}:{v}" for c, v in sorted(r["status"].items()))
        print(f"   {r['n']:6d}  p50 {r['p50']:7.0f}  p95 {r['p95']:7.0f}  p99 {r['p99']:7.0f}  max {r['max']:7.0f} | {codes} | {k}",
              flush=True)
    for k, st in s["streams"].items():
        print(f"   stream {k}: opened {st['opened']} refused {st['refused']} dropped {st['dropped']} frames {st['frames']} "
              f"open p95 {st['open_p95']} first frame p50 {st['first_frame_p50']} p95 {st['first_frame_p95']} ms", flush=True)


def load_tokens(path) -> list[str]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    toks = data.get("tokens") if isinstance(data, dict) else data
    if not toks or not all(isinstance(t, str) and len(t) >= 32 for t in toks):
        raise SystemExit(f"no usable session tokens in {path}")
    return toks


async def run(a):
    import httpx  # noqa: PLC0415 - in requirements.txt

    allow = a.allow_host or []
    web = check_target(a.target, allow)
    tg = Targets(web, check_target(a.bars_target or web, allow), check_target(a.stream_target or web, allow))
    steps = [int(x) for x in a.steps.split(",") if x.strip()]
    tokens = load_tokens(a.tokens)
    if max(steps) > len(tokens):
        raise SystemExit(f"{max(steps)} members need {max(steps)} session tokens; {len(tokens)} in {a.tokens}")
    syms = [s.strip().upper() for s in Path(a.symbols).read_text(encoding="utf-8").replace("\n", ",").split(",") if s.strip()]
    if len(syms) < 4:
        raise SystemExit("need at least 4 symbols")
    mix = None
    if getattr(a, "field_mix", None):
        try:
            mix = field_mix(json.loads(Path(a.field_mix).read_text(encoding="utf-8-sig")))
        except ValueError as e:
            raise SystemExit(f"{a.field_mix}: {e}") from None
        a.tf_mix, a.typed_share = mix["tf_mix"], mix["typed"]
    deadline = time.monotonic() + a.max_minutes * 60
    jar = CookieJar(policy=DefaultCookiePolicy(allowed_domains=[]))   # never store a cookie: members share one client
    limits = httpx.Limits(max_connections=None, max_keepalive_connections=None, keepalive_expiry=30)
    timeout = httpx.Timeout(a.timeout_s, read=a.timeout_s)
    stats, quit_all, members, results = Stats(), asyncio.Event(), [], []
    samples: list = []
    stop_sampler = asyncio.Event()
    sampler = asyncio.create_task(sample_loop(ProcSampler(a.server_pid), samples, stop_sampler))
    meta = {"target": web, "bars_target": tg.bars, "stream_target": tg.stream, "steps": steps, "switch_s": a.switch_s,
            "poll_s": a.poll_s, "neighbors": a.neighbors, "side_rows": a.side_rows, "quotes_push": a.quotes_push, "symbols": len(syms),
            "tf_mix": list(getattr(a, "tf_mix", None) or TF_MIX), "typed_share": getattr(a, "typed_share", 0.0),
            "field_mix": ({"file": str(a.field_mix), "switches": mix["switches"]} if mix else None),
            "started": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    stop_reason = None
    async with httpx.AsyncClient(limits=limits, timeout=timeout, cookies=jar, http2=False,
                                 headers={"User-Agent": "uct-member-load/1"}) as client:
        try:
            if a.warm_s > 0:
                meta["warm"] = await warm(client, tg, tokens[0], syms, a.warm_s, a.warm_conc)
                print(f"warm pass: {meta['warm']}", flush=True)
                deadline = time.monotonic() + a.max_minutes * 60
            for n in steps:
                if time.monotonic() + a.ramp_s + a.settle_s + a.hold_s > deadline:
                    stop_reason = f"time budget ({a.max_minutes} min) reached before step {n}"
                    break
                add = n - len(members)
                for _ in range(max(0, add)):
                    i = len(members)
                    members.append(asyncio.create_task(member(i, client, tg, tokens[i], syms, stats, quit_all, a)))
                    await asyncio.sleep(a.ramp_s / max(add, 1))
                await asyncio.sleep(a.settle_s)
                stats.take()
                samples.clear()
                t0 = time.monotonic()
                await asyncio.sleep(a.hold_s)
                rows, streams = stats.take()
                s = summarize(n, time.monotonic() - t0, rows, streams, list(samples), stats.open_now)
                results.append(s)
                print_step(s)
                Path(a.out).write_text(json.dumps({"meta": meta, "steps": results}, indent=1), encoding="utf-8")
                if s["failed_pct"] > a.stop_fail_pct:
                    stop_reason = f"{s['failed_pct']}% failed at {n} members (limit {a.stop_fail_pct}%)"
                    break
        finally:
            quit_all.set()
            await asyncio.gather(*members, return_exceptions=True)
            stop_sampler.set()
            await sampler
    meta["stop_reason"] = stop_reason
    meta["finished"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    Path(a.out).write_text(json.dumps({"meta": meta, "steps": results}, indent=1), encoding="utf-8")
    print(f"\ndone{': STOPPED, ' + stop_reason if stop_reason else ''}; results in {a.out}", flush=True)


# ── SEED: load members in an ISOLATED auth.db (never production's) ────────────────────────────────────────────────

LOAD_EMAIL = "load-{:04d}@load.invalid"


def seed(a):
    db = check_data_dir(a.auth_db, staging=getattr(a, "staging", False))
    if not db.exists():
        raise SystemExit(f"{db} does not exist: start the isolated backend once so it creates its auth.db")
    c = sqlite3.connect(str(db), timeout=30)
    try:
        import bcrypt  # noqa: PLC0415 - in requirements.txt; one hash for every load member (nobody signs in)
        pw = bcrypt.hashpw(secrets.token_bytes(24), bcrypt.gensalt(rounds=4)).decode()
    except ImportError:
        pw = "!"
    now = datetime.now(timezone.utc)
    exp = (now + timedelta(days=2)).isoformat()
    created = now.strftime("%Y-%m-%d %H:%M:%S.%f")
    tokens = []
    for i in range(a.members):
        email = LOAD_EMAIL.format(i)
        row = c.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        uid = row[0] if row else str(uuid.uuid4())
        if not row:
            c.execute("INSERT INTO users (id, email, password_hash, display_name, created_at, email_verified) "
                      "VALUES (?, ?, ?, ?, ?, 1)", (uid, email, pw, f"load {i}", created))
        if not c.execute("SELECT 1 FROM subscriptions WHERE user_id = ?", (uid,)).fetchone():
            # a paying member's row (plan pro, active), so the chart-data gate admits them as it admits members
            c.execute("INSERT INTO subscriptions (id, user_id, plan, status) VALUES (?, ?, 'pro', 'active')",
                      (str(uuid.uuid4()), uid))
        c.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
        tok = secrets.token_urlsafe(48)
        c.execute("INSERT INTO sessions (token, user_id, expires_at, user_agent, ip_address, last_seen_at) "
                  "VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)", (tok, uid, exp, "uct-member-load/1", "127.0.0.1"))
        tokens.append(tok)
    c.commit()
    c.close()
    out = Path(a.out)
    out.write_text(json.dumps({"auth_db": str(db), "tokens": tokens}), encoding="utf-8")
    print(f"seeded {len(tokens)} load members in {db}; tokens written to {out} (never printed)")


# ── SERVE-LOCAL: the backend, isolated ───────────────────────────────────────────────────────────────────────────

# The ONLY variables the backend inherits from this shell: no key, token, webhook or path from the user's environment
# reaches it (this PC's user environment holds webhooks and a storage key a job would use).
ENV_PASSTHROUGH = ("PATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
                   "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "NUMBER_OF_PROCESSORS",
                   "PROCESSOR_ARCHITECTURE", "OS", "HOME", "LANG", "TZ")
LOCAL_ENV = {
    "LOCAL_LIGHT_MODE": "1",            # docs/local-dev.md: no warms, scheduler started PAUSED
    "WORKER_ENABLED": "0", "CATALYST_ENGINE_ENABLED": "0", "TWITTERAPI_IO_ENABLED": "0",     # run-local.ps1
    "BARS_PREWARM_DISABLED": "1", "TICKER_NAMES_PREWARM_DISABLED": "1", "COT_SEED_DISABLED": "1",
    "STREAM_BARS_ENABLED": "1",         # production serves the bars stream; off, every bars stream is a 503
    # NO OUTBOUND HTTP: every proxy-honouring client (requests, httpx, urllib) goes to a closed local port and fails at
    # once. A load backend has no business calling a vendor, and on a data copy whose bars are not current every chart
    # request would otherwise start a vendor top-up (bars_fetch `_bg_delta` -> yfinance), measuring Yahoo, not us.
    "HTTP_PROXY": "http://127.0.0.1:9", "HTTPS_PROXY": "http://127.0.0.1:9",
    "http_proxy": "http://127.0.0.1:9", "https_proxy": "http://127.0.0.1:9",
    "NO_PROXY": "127.0.0.1,localhost,::1", "no_proxy": "127.0.0.1,localhost,::1",
    "PYTHONIOENCODING": "utf-8",
}


def serve_env(data_dir: Path, extra=()) -> dict:
    env = {k: os.environ[k] for k in ENV_PASSTHROUGH if k in os.environ}
    env.update(LOCAL_ENV)
    env["DATA_DIR"] = str(data_dir)
    env["AUTH_DB_PATH"] = str(data_dir / "auth.db")
    for kv in extra:
        k, _, v = kv.partition("=")
        if k == "ALLOW_LOCAL_VENDOR_SOCKETS":
            raise TargetRefused("refused: ALLOW_LOCAL_VENDOR_SOCKETS is never set by this harness")
        env[k] = v
    return env


def _server_pid(pid: int) -> int:
    """The process that serves. A Windows venv's python.exe is a launcher that starts the base interpreter as its child:
    the launcher's own CPU and memory are ~0, so the sampler must read the child."""
    if sys.platform != "win32":
        return pid
    for _ in range(50):
        try:
            out = subprocess.run(["powershell", "-NoProfile", "-Command",
                                  f"(Get-CimInstance Win32_Process -Filter 'ParentProcessId={int(pid)}' | "
                                  "Where-Object Name -like 'python*').ProcessId"],
                                 capture_output=True, text=True, timeout=20).stdout.split()
            if out:
                return int(out[0])
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.2)
    return pid


def serve_local(a):
    check_data_dir(a.data_dir)          # resolved: a subst drive is followed to its folder, so U: -> C:\ is caught here
    data = Path(os.path.abspath(a.data_dir))   # as written: the drive the backend's `/data` will resolve against
    # Every default `/data/...` path in the backend resolves against the CURRENT DRIVE on Windows. Run from the data
    # dir's drive root, so `/data` IS this data dir: on Windows the data dir must be `<drive>:/data` (a `subst` drive).
    if sys.platform == "win32":
        if data.name.lower() != "data" or data.parent != Path(data.anchor) or data.drive.upper() == "C:":
            raise TargetRefused(f"refused: {data} must be <drive>:\\data on a drive of its own (subst X: <folder>), so the "
                                "backend's default /data paths land in it and not in C:\\data")
        cwd = data.anchor
    else:
        cwd = str(data.parent)
    repo = Path(a.app_dir or Path(__file__).resolve().parents[2])
    cmd = [a.python or sys.executable, "-m", "uvicorn", "api.main:app", "--app-dir", str(repo),
           "--host", "127.0.0.1", "--port", str(a.port), "--no-access-log"]
    env = serve_env(data, a.env or [])
    env["PYTHONPATH"] = str(repo)
    log = open(a.log, "ab") if a.log else subprocess.DEVNULL
    p = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT)
    pid = _server_pid(p.pid)
    if a.pid_file:
        Path(a.pid_file).write_text(str(pid), encoding="utf-8")
    print(f"backend pid {pid} (launched {p.pid}) on 127.0.0.1:{a.port}, data {data}, cwd {cwd}", flush=True)
    return p.wait()


# ── CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="ramp simulated members against a target")
    r.add_argument("--target", default="http://127.0.0.1:8000")
    r.add_argument("--bars-target", help="where /api/bars and /api/bars-history go (default: --target)")
    r.add_argument("--stream-target", help="where /api/stream/bars and /api/stream/quotes go (default: --target)")
    r.add_argument("--allow-host", action="append", help="a non-local host this run may load (never production)")
    r.add_argument("--tokens", required=True)
    r.add_argument("--symbols", required=True, help="a file of comma- or line-separated symbols (the cap list)")
    r.add_argument("--server-pid", type=int)
    r.add_argument("--steps", default="50,100,200,300,400,500")
    r.add_argument("--ramp-s", type=float, default=10)
    r.add_argument("--settle-s", type=float, default=10)
    r.add_argument("--hold-s", type=float, default=45)
    r.add_argument("--switch-s", type=float, default=20, help="mean seconds between a member's chart switches")
    r.add_argument("--poll-s", type=float, default=LIVE_PRICES_POLL_S)
    r.add_argument("--neighbors", type=int, default=1)
    r.add_argument("--side-rows", type=int, default=2, help="rows whose delisted/chart/research side reads a switch makes")
    r.add_argument("--quotes-push", action=argparse.BooleanOptionalAction, default=True,
                   help="hold the pushed list prices (/api/stream/quotes) and poll live-prices every 15 s, as every "
                        "member's client does since 2026-12-08; --no-quotes-push = the 2 s poll of a refused push")
    r.add_argument("--field-mix", help="a saved GET /api/admin/perf/field-switches answer (JSON): the members' "
                                       "in-session timeframe and typed shares replace the model's")
    r.add_argument("--timeout-s", type=float, default=30)
    r.add_argument("--stop-fail-pct", type=float, default=25)
    r.add_argument("--max-minutes", type=float, default=10, help="the ramp's budget (after the warm pass)")
    r.add_argument("--warm-s", type=float, default=0, help="an unmeasured warm pass of at most this many seconds first")
    r.add_argument("--warm-conc", type=int, default=2, help="the warm pass's concurrency (cold reads pile up past ~2)")
    r.add_argument("--out", required=True)
    s = sub.add_parser("seed", help="create load members + sessions in an ISOLATED auth.db")
    s.add_argument("--auth-db", required=True)
    s.add_argument("--staging", action="store_true",
                   help="run INSIDE a Railway staging container: its /data volume is allowed (never production's)")
    s.add_argument("--members", type=int, default=500)
    s.add_argument("--out", required=True)
    v = sub.add_parser("serve-local", help="start the backend on an isolated data dir with a scrubbed environment")
    v.add_argument("--data-dir", required=True)
    v.add_argument("--port", type=int, default=8000)
    v.add_argument("--app-dir")
    v.add_argument("--python")
    v.add_argument("--env", action="append", help="KEY=VALUE added to the backend's environment")
    v.add_argument("--pid-file")
    v.add_argument("--log")
    return ap


def main(argv=None):
    a = build_parser().parse_args(argv)
    try:
        if a.cmd == "run":
            asyncio.run(run(a))
        elif a.cmd == "seed":
            seed(a)
        else:
            return serve_local(a)
    except TargetRefused as e:
        print(str(e), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
