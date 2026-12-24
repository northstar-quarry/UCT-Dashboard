"""crypto_mirror.py: a coin's chart answered by ANY of web's processes, so a busy leader delays nobody's chart.

WHY (owner, 2026-12-23: every crypto chart under 100 ms). web runs one LEADER and several FOLLOWERS (`web_roles`), and a
coin was answered by the leader alone, because the live prices are in its memory. The leader also runs ~270 jobs under one
GIL: its event loop stood still for 0.5 to 4.6 s in EVERY five-minute window measured that day (`[cpu-probe]
loop-lag-max`), and a chart opened in such a moment waited it out. The answer itself costs 1 to 4 ms.

HOW
  * THE LEADER WRITES what it learns, once, to RAM (/dev/shm; a folder of the cache on a machine without one): every live
    read's prices and the full quotes (`publish`, one line a read). The recorder's own journal
    (`crypto_recorder`, every 4 s, the top 150) is already on the volume and is read from there.
  * A FOLLOWER READS both before it answers (`sync`: the lines added since, usually none or one) into the same stores
    the leader fills, so `crypto_bars.serve_bars` runs there unchanged and folds the same prices into the same candles.
    The bars are the leader's own files, read again when their time moves.
  * A FOLLOWER ASKS NO VENDOR AND STARTS NO JOB. What it would have started it names in a small file (`want`, `view`),
    and the leader reads those every second (`_leader_loop`): a coin viewed through a follower is live and kept fresh
    exactly as one viewed through the leader.
  * ⛔ FAIL CLOSED. `answer` / `quote` give None, and the request goes to the leader as before, unless everything the
    leader would have used is here: the feed current, a price for the pair, its file, and a copy that is recent or whose
    gap the record covers. A pair with no file is always the leader's, and so is a scroll-back (`to=`) that reaches past
    the oldest bar held: that one starts a deeper read. (2026-12-24) One the file covers is answered here: scrolling back
    on his /charts board waited 0.5 to 3.8 s on the busy leader for rows that were already in the file.

⛔ No env var: it is on wherever there are followers (`WEB_WORKERS` > 1). One process: nothing here writes, reads or runs.
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from typing import Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

#: One file of live reads covers this long; the current one and the one before are kept.
SEGMENT_S = 600
#: The newest line is older than this: the feed is not current here, so every answer is the leader's.
CURRENT_S = 12.0
#: The follower's own turn: reads what is new, writes what was viewed. Slower while nobody opens a coin.
TURN_S = 0.5
IDLE_TURN_S = 3.0
IDLE_AFTER_S = 60.0
#: The leader looks for what the followers want this often.
LEADER_TURN_S = 1.0
#: A view or a wish older than this is over.
WANT_S = 10.0
#: A daily answer is built here only on a quote this young (the recorder reads every pair's every two minutes).
DAY_QUOTE_S = 240.0
#: Daily series this process keeps whole in memory (an intraday one is bounded by `crypto_bars.INTRADAY_MEM_MAX`).
DAILY_KEPT = 12
#: The shape of a pair, for the middleware: decides WHERE a request is tried first, never WHAT answers it.
_SHAPE = re.compile(r"^[A-Za-z0-9]{3,20}[Uu][Ss][Dd]$")

_now = time.time
_lock = threading.Lock()                          # the stores of this module
_sync_lock = threading.Lock()                     # one reader of the files at a time
_stop = threading.Event()
_tails: Dict[str, "_Tail"] = {}
_mtimes: Dict[str, float] = {}                    # key -> the time of the file its copy in memory was read from
_daily_used: List[str] = []
_views: Dict[str, float] = {}                     # pair -> when a chart or header here last asked
_wants: Dict[str, float] = {}                     # key -> when a refresh was last due here
_done: Dict[str, float] = {}                      # (leader) view or wish -> the newest time already acted on
_state: Dict[str, object] = {"started": False, "ready": False, "seeded": False, "last_line_at": None, "last_ask_at": 0.0,
                             "dirty": False, "served": 0, "handed": 0, "lines": 0}


def shaped(path_symbol: str) -> bool:
    """Is this the shape of a pair (`BTCUSD`)? Asked for every request of the bars route on a follower."""
    return bool(_SHAPE.match(path_symbol or ""))


def _role() -> str:
    from api.services import web_roles
    return web_roles.role()


def on_follower() -> bool:
    return _role() == "follower"


def _root() -> str:
    if os.path.isdir("/dev/shm"):
        return "/dev/shm/uct-crypto-live"
    return os.path.join(os.environ.get("DATA_DIR", "/data"), "crypto_bars_cache", "_live")


def _segment_path(now: float) -> str:
    return os.path.join(_root(), f"{int(now) // SEGMENT_S}.jsonl")


# ── the leader's half: what it learned ──────────────────────────────────────────────────

def publish(received: float, kept: List[tuple], quotes: Optional[List[str]] = None, record: bool = False) -> None:
    """One read of the leader's, for the followers: the prices it `kept` (a recorder read, `record`, writes them to its
    own journal, so only its quotes come here) and the full quotes now held for `quotes`. Leader only. Never raises."""
    try:
        if _role() != "leader":
            return
        from api import crypto_bars
        held = {}
        if quotes:
            with crypto_bars._lock:
                held = {p: crypto_bars._quotes[p] for p in quotes if p in crypto_bars._quotes}
        rows = [] if record else kept
        if not rows and not held:
            return
        path = _segment_path(received)
        fresh = not os.path.exists(path)
        if fresh:
            os.makedirs(_root(), exist_ok=True)
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps([round(received, 3), rows, held], separators=(",", ":")) + "\n")
        if fresh:
            _sweep(received)
    except Exception as e:                        # noqa: BLE001 - the followers then hand their requests over
        logger.warning("[crypto_mirror] publish failed: %s", type(e).__name__)


def _clear_old() -> None:
    """A new leader begins with empty files: the prices of the process before it are not in its own memory, so a
    follower that read them would draw a candle the leader does not."""
    try:
        for name in os.listdir(_root()):
            if name.endswith((".jsonl", ".json", ".tmp")):
                os.remove(os.path.join(_root(), name))
    except OSError:
        pass


def _sweep(now: float) -> None:
    for name in os.listdir(_root()):
        stem = name.split(".")[0]
        if name.endswith(".jsonl") and stem.isdigit() and int(stem) < int(now) // SEGMENT_S - 1:
            os.remove(os.path.join(_root(), name))


# ── a follower's half: reading it ───────────────────────────────────────────────────────

class _Tail:
    """The whole lines added to one growing file since the last look."""

    def __init__(self, path: str, end: bool = False):
        self.path, self.at = path, 0
        if end:
            try:
                self.at = os.path.getsize(path)
            except OSError:
                pass

    def lines(self) -> List[str]:
        try:
            size = os.path.getsize(self.path)
            if size < self.at:
                self.at = 0                       # begun again by a new leader
            if size <= self.at:
                return []
            with open(self.path, "rb") as fh:
                fh.seek(self.at)
                data = fh.read()
        except OSError:
            return []
        end = data.rfind(b"\n") + 1               # a line still being written waits for its end
        self.at += end
        return data[:end].decode("utf-8", "replace").splitlines()


def _read_new(name: str, paths: List[str]) -> List[str]:
    """The new lines of `paths` (the older file first), each file read from where this process left it."""
    out: List[str] = []
    for p in paths:
        t = _tails.get(p)
        if t is None:
            t = _tails[p] = _Tail(p)
        out += t.lines()
    for p in [p for p, t in _tails.items() if p.startswith(name) and p not in paths]:
        _tails.pop(p, None)
    return out


def sync(now: Optional[float] = None) -> int:
    """Take in what the leader wrote since the last look. The number of reads taken."""
    from api import crypto_bars
    from api.services import crypto_fmp_live as live
    from api.services import crypto_recorder as rec
    t = _now() if now is None else now
    with _sync_lock:
        reads = []
        root = rec._dir()
        if root:
            seg = rec._segment(t)
            paths = [os.path.join(root, f"{s}.jsonl") for s in (seg - 1, seg)]
            if not _state["seeded"]:
                # the hour before this process: read back in one go, as the leader does, then only what is added
                _state["seeded"] = True
                for p in paths:
                    _tails[p] = _Tail(p, end=True)
                rec.replay(t)
            for line in _read_new(root, paths):
                try:
                    rcv, kept = json.loads(line)
                    reads.append((float(rcv), True, kept, {}))
                except (ValueError, TypeError):
                    continue
        live_seg = int(t) // SEGMENT_S
        for line in _read_new(_root(), [os.path.join(_root(), f"{s}.jsonl") for s in (live_seg - 1, live_seg)]):
            try:
                rcv, kept, quotes = json.loads(line)
                reads.append((float(rcv), False, kept, quotes))
            except (ValueError, TypeError):
                continue
        reads.sort(key=lambda r: r[0])
        for rcv, recorded, kept, quotes in reads:
            for p, at, px, v in kept:
                live.record(p, px, at, None, rcv)
                live.record_volume(p, v, at, rcv)
            if recorded:
                rec._note([k[0] for k in kept], rcv)
            if quotes:
                with crypto_bars._lock:
                    crypto_bars._quotes.update(quotes)
            if kept:
                with live._lock:
                    live._status["last_ok_at"] = rcv
        if reads:
            with _lock:
                _state["last_line_at"] = max(float(_state["last_line_at"] or 0.0), reads[-1][0])
                _state["lines"] = int(_state["lines"]) + len(reads)
        return len(reads)


def current(now: Optional[float] = None) -> bool:
    """Has this process read everything it needs, and is the leader's feed alive?"""
    t = _now() if now is None else now
    at = _state["last_line_at"]
    return bool(_state["ready"]) and at is not None and t - float(at) <= CURRENT_S


# ── what a follower asks the leader for ─────────────────────────────────────────────────

def view(pair: str) -> None:
    """A chart or a header here shows `pair`: the leader's live feed should carry it."""
    with _lock:
        _views[pair] = _now()
        _state["dirty"] = True


def want(key: str) -> None:
    """The copy of `key` (`BTCUSD`, `BTCUSD@5`) is due for a refresh: the leader's to make."""
    with _lock:
        _wants[key] = _now()
        _state["dirty"] = True


def _wish_path() -> str:
    return os.path.join(_root(), f"want-{os.getpid()}.json")


def _write_wishes() -> None:
    with _lock:
        if not _state["dirty"]:
            return
        _state["dirty"] = False
        cut = _now() - WANT_S
        for d in (_views, _wants):
            for k in [k for k, at in d.items() if at < cut]:
                d.pop(k, None)
        body = json.dumps({"views": _views, "wants": _wants}, separators=(",", ":"))
    os.makedirs(_root(), exist_ok=True)
    tmp = _wish_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(body)
    os.replace(tmp, _wish_path())


def take_wishes(now: Optional[float] = None) -> Tuple[List[str], List[str]]:
    """(pairs viewed, copies wanted) by the followers since the last look. Leader only."""
    t = _now() if now is None else now
    out: Tuple[List[str], List[str]] = ([], [])
    try:
        names = [n for n in os.listdir(_root()) if n.startswith("want-") and n.endswith(".json")]
    except OSError:
        return out
    for name in names:
        path = os.path.join(_root(), name)
        try:
            if t - os.path.getmtime(path) > 60 * WANT_S:
                os.remove(path)                    # a process that is gone
                continue
            with open(path, "r", encoding="utf-8") as fh:
                got = json.load(fh)
        except (OSError, ValueError):
            continue
        for i, kind in enumerate(("views", "wants")):
            for k, at in (got.get(kind) or {}).items():
                if t - float(at) <= WANT_S and float(at) > _done.get(kind + k, 0.0):
                    _done[kind + k] = float(at)
                    out[i].append(k)
    if len(_done) > 5000:
        _done.clear()
    return out


def serve_wishes(now: Optional[float] = None) -> int:
    """Do for the followers' viewers what the leader does for its own: mark the pair viewed, refresh a copy that is due."""
    from api import crypto_bars
    views, wants = take_wishes(now)
    for p in dict.fromkeys(views):
        if crypto_bars.is_pair(p):
            crypto_bars._live_watch(p)
    for k in dict.fromkeys(wants):
        crypto_bars.refresh_if_due(k)
    return len(views) + len(wants)


# ── the answers ─────────────────────────────────────────────────────────────────────────

def _handed() -> None:
    with _lock:
        _state["handed"] = int(_state["handed"]) + 1
    return None


def _file_copy(key: str) -> Optional[dict]:
    """The newest facts of `key`'s copy ({saved_at, series: its newest row or more}), read again when the leader
    rewrote its file. None: no file."""
    from api import crypto_bars as cb
    try:
        at = os.stat(cb._key_path(key)).st_mtime_ns
    except OSError:
        return None
    if _mtimes.get(key) != at:
        with cb._lock:
            cb._held.pop(key, None)
            cb._packed.pop(key, None)
        if not cb._load_packed_file(key):          # the whole file: 10 to 45 ms of the first answer
            entry = cb._read_disk_key(key)
            if entry is None:
                return None
            cb._pack(key, entry)
        _mtimes[key] = at
    return cb._unpack(key, 1) or cb._load_disk_key(key)


def _good(pair: str, tf: str, now: float) -> bool:
    """Is everything the leader would answer `pair` on `tf` with here?"""
    from api import crypto_bars as cb
    from api.services import crypto_fmp_live as live
    if live.latest(pair) is None:
        return False
    intraday = tf in cb.INTRADAY
    entry = _file_copy(cb._ikey(pair, tf) if intraday else pair)
    saved = cb._num((entry or {}).get("saved_at"))
    if saved is None:
        return False
    step = cb.INTRADAY[tf][1] if intraday else cb.DAY_S
    if not intraday:
        with cb._lock:
            q = cb._quotes.get(pair)
        if not q or now - float(q.get("fetched_at") or 0) > DAY_QUOTE_S:
            return False
    if now - saved > cb.BEHIND_S and int(saved) // step < int(now) // step:
        return intraday and cb._recorded_since(pair, entry["series"], saved, step)
    return True


def _ready_for(symbol) -> Optional[str]:
    """The pair, when this process may answer for it right now, else None."""
    from api import crypto_bars as cb
    with _lock:
        _state["last_ask_at"] = _now()
    if not _state["ready"]:
        return None
    sync()
    pair = cb.normalize(symbol)
    return pair if current() and cb.is_pair(pair) else None


def _holds_back(pair: str, tf: str, to: str, bars) -> bool:
    """Does the copy here hold all the leader would send for the `bars` rows ending at `to`, with no deeper read to start?"""
    from api import crypto_bars as cb
    if tf not in cb.INTRADAY:                     # the whole daily history is one copy: nothing older to ask for
        return cb._parse_to(to) is not None
    end = cb._ny_day_end(to)
    series = (cb._ientry(pair, tf) or {}).get("series") or []
    if end is None or not series:
        return False
    return len(series) >= cb.INTRADAY[tf][2] or sum(1 for b in series if b["t"] < end) >= max(1, int(bars))


def bars_ok(symbol, tf, to="", bars=200) -> bool:
    """May this follower answer the bars of `symbol` on `tf`? Every No sends the request to the leader. Never raises."""
    try:
        from api import crypto_bars as cb
        pair = _ready_for(symbol)
        if pair is None or tf not in cb.SERVED_TFS or not _good(pair, tf, _now()):
            return bool(_handed())
        if isinstance(to, str) and to.strip() and not _holds_back(pair, tf, to, bars):
            return bool(_handed())
        _keep_daily(pair if tf in cb.DAILY_TFS else None)
        with _lock:
            _state["served"] = int(_state["served"]) + 1
        return True
    except Exception as e:                        # noqa: BLE001 - the leader answers
        logger.warning("[crypto_mirror] not answered here: %s", type(e).__name__)
        return False


def quote_ok(symbol) -> bool:
    """May this follower answer the header quote of `symbol`: a full quote held, and a live price? Never raises."""
    try:
        from api import crypto_bars as cb
        from api.services import crypto_fmp_live as live
        pair = _ready_for(symbol)
        if pair is None or live.latest(pair) is None:
            return bool(_handed())
        with cb._lock:
            q = cb._quotes.get(pair)
        if not q or _now() - float(q.get("fetched_at") or 0) > DAY_QUOTE_S:
            return bool(_handed())
        with _lock:
            _state["served"] = int(_state["served"]) + 1
        return True
    except Exception as e:                        # noqa: BLE001
        logger.warning("[crypto_mirror] quote not answered here: %s", type(e).__name__)
        return False


def _keep_daily(pair: Optional[str]) -> None:
    if pair is None:
        return
    from api import crypto_bars as cb
    with cb._lock:
        if pair in _daily_used:
            _daily_used.remove(pair)
        _daily_used.append(pair)
        while len(_daily_used) > DAILY_KEPT:
            cb._held.pop(_daily_used.pop(0), None)


# ── the two threads ─────────────────────────────────────────────────────────────────────

def _follower_loop() -> None:
    from api import crypto_bars
    while not _stop.is_set():
        wait = TURN_S
        try:
            if not crypto_bars.enabled():
                wait = 30.0
            else:
                sync()
                _state["ready"] = True
                _write_wishes()
                if _now() - float(_state["last_ask_at"]) > IDLE_AFTER_S:
                    wait = IDLE_TURN_S
        except Exception as e:                    # noqa: BLE001 - the thread never dies of one turn
            logger.warning("[crypto_mirror] turn raised %s", type(e).__name__)
        _stop.wait(wait)


def _leader_loop() -> None:
    from api import crypto_bars
    while not _stop.is_set():
        wait = LEADER_TURN_S
        try:
            if not crypto_bars.enabled():
                wait = 30.0
            else:
                serve_wishes()
        except Exception as e:                    # noqa: BLE001
            logger.warning("[crypto_mirror] leader turn raised %s", type(e).__name__)
        _stop.wait(wait)


def start() -> bool:
    """Start this process's one thread (a follower reads, the leader serves the wishes; one process alone: neither).
    True when this call started it."""
    role = _role()
    if role not in ("leader", "follower"):
        return False
    with _lock:
        if _state["started"]:
            return False
        _state["started"] = True
    if role == "leader":
        _clear_old()
    from api.services import bars_cpu_pin as _cpu_pin
    loop = _leader_loop if role == "leader" else _follower_loop
    threading.Thread(target=_cpu_pin.bg(loop), name="crypto-mirror", daemon=True).start()
    return True


def status() -> dict:
    """Counts and ages only."""
    at = _state["last_line_at"]
    return {"role": _role(), "ready": bool(_state["ready"]), "lines": _state["lines"], "served": _state["served"],
            "handed": _state["handed"], "last_line_age_s": None if at is None else round(_now() - float(at), 1)}


def _reset_for_tests() -> None:
    _stop.clear()
    with _lock:
        for d in (_tails, _mtimes, _views, _wants, _done):
            d.clear()
        del _daily_used[:]
        _state.update({"started": False, "ready": False, "seeded": False, "last_line_at": None, "last_ask_at": 0.0, "dirty": False,
                       "served": 0, "handed": 0, "lines": 0})
