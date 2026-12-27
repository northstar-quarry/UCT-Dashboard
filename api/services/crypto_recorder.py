"""crypto_recorder.py: every listed coin's prices recorded all day, so a coin's FIRST chart waits on nobody.

WHY (owner, 2026-12-23: every crypto chart under 100 ms). A coin nobody was viewing had a disk copy 10-30 minutes old
and no price of its own, so its first answer either had a hole in front of the newest candle or waited on FMP (up to
`crypto_bars.FIRST_ANSWER_WAIT_S`). The candles since the copy can be built from prices, if somebody recorded them.

HOW
  * ONE daemon thread on the web LEADER (`api/main.py`), beside the preload it covers. Every `TICK_S` one FMP call
    prices every top pair (`/stable/batch-quote-short`: about 80 bytes a pair, ~50 ms for all of them), and every
    `FULL_EVERY_S` the full quote rides instead (the day's open, high, low, for the day candle).
  * The prices go where a viewed pair's prices go (`crypto_fmp_live.record` / `record_volume`), so the code that
    folds them into candles is the same and knows nothing of this module.
  * `covered(pair, since, max_hole_s)` says whether the record is unbroken: only then is a first answer built
    from it called complete (`crypto_bars.catching_up`). It is never assumed.
  * A deploy restarts web in about 15 s. Each read is appended to a small journal on the volume (two one-hour
    files), and a new process reads the last `REPLAY_S` back, so a restart is a short gap and not an empty record.

⛔ BANDWIDTH (FMP meters it; the account was cut off once, `fmp_response_cache`): about 300 MB a day for the short
   reads and 55 MB for the full ones (201 coins), counted in `status()` and capped at `DAY_BYTES`. It PAYS FOR ITSELF: with the
   gap covered, `crypto_preload` tops the disk copies up every 40 minutes, not every 10 (a 1-minute top-up is up to
   200 KB a pair), which saves more than this spends.
⛔ No env var: on whenever `CRYPTO_BARS_ENABLED` is on and FMP's key is set. Stocks never come here.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import deque
from typing import Deque, Dict, List, Optional, Tuple

logger = logging.getLogger(__name__)

#: Seconds between two reads of all the recorded pairs. (5, from 4, when the list grew from 150 coins to 201: the same bytes.)
TICK_S = 5.0
#: The full quote (the day's open / high / low) is read this often instead of the short one.
FULL_EVERY_S = 120.0
#: The slowest it reads after failures.
MAX_BACKOFF_S = 30.0
#: The list of pairs is asked for again this often.
PAIRS_EVERY_S = 600.0
#: ...and this often while the real list is not there yet (the first seconds of a process).
PAIRS_RETRY_S = 15.0
#: Fewer pairs than this is not the real list: the market list or FMP's pair list was still loading.
PAIRS_WHOLE = 100
#: The newest read is older than this: the record is not current, so it covers nothing.
CURRENT_S = 20.0
#: Two reads further apart than this are remembered as a hole.
HOLE_MIN_S = 15.0
#: A pair missing from FMP's answers for this long starts its record again.
MISSING_S = 60.0
#: How far back a new process reads the journal (longer than a disk copy gets old: `crypto_preload`).
REPLAY_S = 75 * 60
#: One journal file covers this long; the current one and the one before are kept.
SEGMENT_S = 3600
FMP_TIMEOUT_S = 4
SHORT_ROW_BYTES = 85
FULL_ROW_BYTES = 380
CALL_BYTES = 700
#: The day's reads stop here (the plan above spends about 355 MB; a full list of 250 coins 450): the charts then answer as they did before.
DAY_BYTES = 450 * 1024 * 1024

_now = time.time
_lock = threading.Lock()
_stop = threading.Event()
_since: Dict[str, float] = {}                     # pair -> when its unbroken record began (receive time)
_seen: Dict[str, float] = {}                      # pair -> the last read that priced it
_holes: Deque[Tuple[float, float]] = deque(maxlen=200)       # (from, to) between two reads of the whole list
_state: Dict[str, object] = {"started": False, "last_ok_at": None, "reads": 0, "failures": 0, "last_error": None,
                             "pairs": 0, "replayed": 0, "day": None, "day_bytes": 0, "full_at": None}


# ── what the record is worth ────────────────────────────────────────────────────────────

def recording(now: Optional[float] = None) -> bool:
    """Is the record current (a read landed within `CURRENT_S`)?"""
    t = _now() if now is None else now
    ok = _state["last_ok_at"]
    return ok is not None and t - float(ok) <= CURRENT_S


def holds(pair: str) -> bool:
    """Is `pair` priced by this record right now (its last read landed within `CURRENT_S`)? Never raises."""
    with _lock:
        seen = _seen.get(pair)
    return seen is not None and _now() - seen <= CURRENT_S


def covered(pair: str, since: float, max_hole_s: float = 45.0, now: Optional[float] = None) -> bool:
    """Has `pair` been recorded without a hole longer than `max_hole_s` from `since` to now? Never raises."""
    try:
        t = _now() if now is None else now
        with _lock:
            began, seen = _since.get(pair), _seen.get(pair)
            holes = [h for h in _holes if h[1] > since]
        if began is None or began > since or seen is None or t - seen > CURRENT_S:
            return False
        return all(b - a <= max_hole_s for a, b in holes)
    except Exception:                             # noqa: BLE001 - not known to be covered
        return False


def _note(pairs, received: float) -> None:
    """A read that priced `pairs` landed at `received`."""
    with _lock:
        last = _state["last_ok_at"]
        if last is not None and received - float(last) > HOLE_MIN_S:
            _holes.append((float(last), received))
        for p in pairs:
            seen = _seen.get(p)
            # a hole of the whole list is in `_holes`; a pair the answers left out starts again
            if seen is None or (received - seen > MISSING_S and last is not None and seen < float(last)):
                _since[p] = received
            _seen[p] = received
        _state["last_ok_at"] = received


# ── one read ────────────────────────────────────────────────────────────────────────────

def _charge(nbytes: int, now: float) -> None:
    day = time.strftime("%Y-%m-%d", time.gmtime(now))
    with _lock:
        if _state["day"] != day:
            _state["day"], _state["day_bytes"] = day, 0
        _state["day_bytes"] = int(_state["day_bytes"]) + nbytes


def _budget_left(now: float) -> bool:
    with _lock:
        return _state["day"] != time.strftime("%Y-%m-%d", time.gmtime(now)) or int(_state["day_bytes"]) < DAY_BYTES


def read_once(pairs: List[str], full: bool = False) -> bool:
    """One FMP call for `pairs` -> ticks, day volumes, (full) held quotes, the journal. False when it got nothing."""
    from api import crypto_bars
    from api.services import crypto_fmp_live as live
    from api.services import fmp_client
    pairs = [p for p in pairs if not crypto_bars.gecko_id(p)]       # (a remembered list may name one: FMP's is another coin)
    if not pairs:
        return False
    try:
        rows = fmp_client.get_crypto_quotes(pairs, short=not full, timeout=FMP_TIMEOUT_S).value
    except Exception as e:                        # noqa: BLE001 - type only, never the text
        with _lock:
            _state["failures"] = int(_state["failures"]) + 1
            _state["last_error"] = type(e).__name__
        return False
    rows = rows if isinstance(rows, list) else []
    rcv = _now()
    _charge(CALL_BYTES + (FULL_ROW_BYTES if full else SHORT_ROW_BYTES) * len(rows), rcv)
    kept = []
    for r in rows:
        got = live.accept_row(r, rcv, full=full)
        if not got:
            continue
        kept.append(got)
        if full:
            try:
                crypto_bars.accept_quote(got[0], r, rcv)
            except Exception as e:                # noqa: BLE001 - the tick is kept either way
                logger.warning("[crypto_recorder] quote hand-off failed: %s", type(e).__name__)
    if not kept:
        with _lock:
            _state["failures"] = int(_state["failures"]) + 1
            _state["last_error"] = "NoRows"
        return False
    _note([k[0] for k in kept], rcv)
    with _lock:
        _state["reads"] = int(_state["reads"]) + 1
        _state["last_error"] = None
        if full:
            _state["full_at"] = rcv
    _journal_append(rcv, kept)
    if full:
        from api.services import crypto_mirror
        crypto_mirror.publish(rcv, kept, [k[0] for k in kept], record=True)
    return True


# ── the journal ─────────────────────────────────────────────────────────────────────────

def _dir() -> Optional[str]:
    root = os.environ.get("DATA_DIR", "/data")
    return os.path.join(root, "crypto_bars_cache", "_ticks") if os.path.isdir(root) else None


def _segment(now: float) -> int:
    return int(now) // SEGMENT_S


def _journal_append(received: float, kept: List[tuple]) -> None:
    root = _dir()
    if not root:
        return
    seg = _segment(received)
    path = os.path.join(root, f"{seg}.jsonl")
    try:
        fresh = not os.path.exists(path)
        if fresh:
            os.makedirs(root, exist_ok=True)
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps([round(received, 3), kept], separators=(",", ":")) + "\n")
        if fresh:
            for name in os.listdir(root):
                stem = name.split(".")[0]
                if stem.isdigit() and int(stem) < seg - 1:
                    os.remove(os.path.join(root, name))
    except Exception as e:                        # noqa: BLE001 - memory still holds it
        logger.warning("[crypto_recorder] journal write failed: %s", type(e).__name__)


def replay(now: Optional[float] = None) -> int:
    """Read the journal's last `REPLAY_S` back into an EMPTY record. The number of reads replayed."""
    from api.services import crypto_fmp_live as live
    t = _now() if now is None else now
    root = _dir()
    if not root:
        return 0
    by_pair: Dict[str, List[tuple]] = {}
    reads = 0
    for seg in range(_segment(t - REPLAY_S), _segment(t) + 1):
        try:
            with open(os.path.join(root, f"{seg}.jsonl"), "r", encoding="utf-8") as fh:
                lines = fh.readlines()
        except FileNotFoundError:
            continue
        except Exception as e:                    # noqa: BLE001 - an unreadable hour is a hole, and says so
            logger.warning("[crypto_recorder] journal read failed: %s", type(e).__name__)
            continue
        for line in lines:
            try:
                rcv, kept = json.loads(line)
                rcv = float(rcv)
                if not t - REPLAY_S <= rcv <= t:
                    continue
                rows = [(str(p), float(at), float(px), None if v is None else float(v)) for p, at, px, v in kept]
            except (ValueError, TypeError):
                continue                          # a line cut short by the restart
            for p, at, px, v in rows:
                by_pair.setdefault(p, []).append((at, px, v, rcv))
            _note([r[0] for r in rows], rcv)
            reads += 1
    for p, rows in by_pair.items():
        live.seed_ticks(p, rows)
    with _lock:
        _state["replayed"] = reads
    return reads


# ── which pairs ─────────────────────────────────────────────────────────────────────────

def _pairs_path() -> Optional[str]:
    root = _dir()
    return os.path.join(root, "pairs.json") if root else None


def _remembered() -> List[str]:
    """The last whole list this recorder used, from its file."""
    try:
        with open(_pairs_path() or "", "r", encoding="utf-8") as fh:
            return [str(p) for p in json.load(fh) if isinstance(p, str)]
    except (OSError, ValueError, TypeError):
        return []


def remembered_pairs() -> List[str]:
    """The ~200 recorded coins, from the file: any process may ask (the news lane does, in the jobs process)."""
    return _remembered()


def pairs_to_record(held: List[str]) -> Tuple[List[str], bool]:
    """(the pairs to record, is that the real list?). ⭐ (2026-12-23, production) A process asks for the list in its first
    second, before the market list and FMP's pair list are read: it got ONE pair, kept it for ten minutes, and every
    other coin's record had a hole after every deploy. So a whole list is remembered on disk, a short answer never
    replaces it, and the caller asks again soon."""
    from api.services import crypto_preload
    got = list(crypto_preload.pairs()[0])
    if len(got) >= PAIRS_WHOLE:
        path = _pairs_path()
        if path and got != _remembered():
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path + ".tmp", "w", encoding="utf-8") as fh:
                    json.dump(got, fh)
                os.replace(path + ".tmp", path)
            except OSError as e:
                logger.warning("[crypto_recorder] pair list not remembered: %s", type(e).__name__)
        return got, True
    return max(held, _remembered(), got, key=len), False


# ── the thread ──────────────────────────────────────────────────────────────────────────

def _loop() -> None:
    from api.services import crypto_fmp_live
    try:
        replay()
    except Exception as e:                        # noqa: BLE001 - it records from now on
        logger.warning("[crypto_recorder] replay failed: %s", type(e).__name__)
    pairs: List[str] = []
    pairs_at = full_at = 0.0
    whole = False
    backoff = 0.0
    while not _stop.is_set():
        started = _now()
        wait = TICK_S
        try:
            if not crypto_fmp_live.active() or not _budget_left(started):
                wait = MAX_BACKOFF_S
            else:
                if not pairs or started - pairs_at >= (PAIRS_EVERY_S if whole else PAIRS_RETRY_S):
                    before = set(pairs)
                    (pairs, whole), pairs_at = pairs_to_record(pairs), started
                    if set(pairs) - before:
                        full_at = 0.0             # a new pair's day (open, high, low, volume) is read at once
                    with _lock:
                        _state["pairs"] = len(pairs)
                full = started - full_at >= FULL_EVERY_S
                ok = bool(pairs) and read_once(pairs, full)
                if ok and full:
                    full_at = started
                backoff = 0.0 if ok else min(MAX_BACKOFF_S, max(TICK_S, backoff * 2))
                wait = max(0.5, (backoff or TICK_S) - max(0.0, _now() - started))
        except Exception as e:                    # noqa: BLE001 - the thread never dies of one read
            logger.warning("[crypto_recorder] turn raised %s", type(e).__name__)
        _stop.wait(wait)


def start() -> bool:
    """Start the one recorder thread (idempotent). True when this call started it."""
    with _lock:
        if _state["started"]:
            return False
        _state["started"] = True
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), name="crypto-recorder", daemon=True).start()
    logger.info("[crypto_recorder] started (every %.0fs)", TICK_S)
    return True


def status() -> dict:
    """Counts and ages only: no key, no URL, no price."""
    now = _now()
    with _lock:
        out = {k: _state[k] for k in ("started", "reads", "failures", "last_error", "pairs", "replayed", "day_bytes")}
        ok, full = _state["last_ok_at"], _state["full_at"]
        out["holes"] = len(_holes)
        out["longest_hole_s"] = round(max((b - a for a, b in _holes), default=0.0), 1)
    out["last_ok_age_s"] = None if ok is None else round(now - float(ok), 1)
    out["full_age_s"] = None if full is None else round(now - float(full), 1)
    out["day_bytes_budget"] = DAY_BYTES
    return out


def _reset_for_tests() -> None:
    _stop.clear()
    with _lock:
        _since.clear()
        _seen.clear()
        _holes.clear()
        _state.update({"started": False, "last_ok_at": None, "reads": 0, "failures": 0, "last_error": None,
                       "pairs": 0, "replayed": 0, "day": None, "day_bytes": 0, "full_at": None})
