"""The nightly pre-warm of DILU (dilution watch) and PUBR (public records), gap audit R6 (2026-11-27).

WHY. Both panels read their sources (the SEC's filing index; USAspending.gov, ClinicalTrials.gov, openFDA and
LDA.gov) on the FIRST open of a stock, off the request but not instantly: the member sees `computing` for a
few seconds to a minute. Both modules hold the answer afterwards, in memory and (since this change) on this
server's disk. This job reads, once a night, the stocks members are most likely to open, so the first open
of the day is a held answer.

WHICH STOCKS (`universe`). The UCT 20 first (the wire's own order), then every stock in members' own
watchlists and Flagged lists ranked by how many members follow it (`member_interest.followed_symbol_counts`:
the same "own lists" predicate as My Stocks, so a prebuilt index list counts for nobody), ties by symbol;
only symbols in the site's universe (`held_reads.site_universe`), and not a fund the server already knows
is an ETF (a read of the ETF list held in memory, never a provider call). DILU takes the first `DILU_CAP`,
PUBR the first `PUBR_CAP`; both caps sit under what each module holds (dilution_watch.KEEP = 300,
public_records.MAX_KEYS = 150), so the warm never pushes out what it just read and leaves room for the
stocks members open by hand. These are the builder's defaults, not owner rulings.

REQUESTS A NIGHT, at most (both modules' own limits apply exactly as for a member):
  DILU   `DILU_CAP` stocks x (1 filing index + at most dilution_watch.MAX_OLDER_PAGES older pages) through the
         house SEC client (its declared User-Agent and its one process-wide limiter under 10 a second), plus
         `GAP_S` between two stocks: 200 to 800 requests; a stock with a FRESH answer held asks nothing.
  PUBR   `PUBR_CAP` companies x (the company's SEC record once a week, 3 USAspending, 2 ClinicalTrials, 1 openFDA,
         1 to public_records.LDA_MAX_PAGES LDA pages): about 800 to 2,000, paced per host by public_records
         (LDA one request every 5 s); openFDA spends at most `PUBR_CAP` of its 500-a-day budget there.
A refusal or a rate limit stops the run (DILU: the module's own block; PUBR: every host held back).

WHEN. Daily at `RUN_AT_ET` (01:40 New York time), inside scan_period's quiet span (weekends; weekdays before
07:00 or from 20:15), and it stops when the span ends: it never competes with the trading day. Its place is
kept in `<DATA_DIR>/records_prewarm/state_v1.json` (the slot, the list, how far each half got), so a run a
restart kills RESUMES where it stopped; the catch-up (`catch_up`, a boot job `CATCHUP_BOOT_DELAY_S` after boot
and a daily retry at `CATCHUP_AT_ET`) starts the run when the last slot's run has not finished.

DARK. Nothing runs unless `RECORDS_PREWARM_ENABLED=1`: the job adds real vendor load (above), so it waits for the
switch. The disk copies the two modules now keep need no switch: they add no request.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime
from typing import Any, Callable, Optional

_log = logging.getLogger(__name__)

FLAG = "RECORDS_PREWARM_ENABLED"

# ── the builder's defaults (not owner rulings) ───────────────────────────────────────────────────
RUN_AT_ET = (1, 40)                 # daily, New York time: after the 01:20 jobs, before the 02:xx ones
CATCHUP_BOOT_DELAY_S = 2700         # after FTD's 2,400 s, so boot catch-ups never start together
CATCHUP_AT_ET = (5, 50)             # the daily retry, still inside the quiet span
DILU_CAP = 200                      # under dilution_watch.KEEP (300)
PUBR_CAP = 100                      # under public_records.MAX_KEYS (150)
GAP_S = 1.0                         # between two stocks that asked a source
DILU_WAIT_S = 60.0                  # the longest one stock's DILU build is waited for
PUBR_WAIT_S = 300.0                 # the longest one company's PUBR builds are waited for
BUSY_RETRIES = 5                    # a DILU stock waits this many GAP_S*5 turns while members' builds fill the slots
RUN_BUDGET_S = 4 * 3600.0           # wall clock one run may take
SAVE_EVERY = 10                     # the place is written after this many stocks
DISK_DIR = "records_prewarm"
STATE_NAME = "state_v1.json"

_lock = threading.Lock()
_state: dict = {"inflight": None}


def enabled() -> bool:
    return os.environ.get("RECORDS_PREWARM_ENABLED", "0").strip() == "1"


# ── the clock (one schedule, stated once: catchup_slots builds the same CronTrigger main.py registers) ──

def now_et() -> datetime:
    from api.services import catchup_slots
    return catchup_slots.now_ny()


def quiet(now: Optional[datetime] = None) -> bool:
    from api.services import catchup_slots
    return catchup_slots.quiet(now)


def last_slot(now: Optional[datetime] = None) -> Optional[datetime]:
    from api.services import catchup_slots
    return catchup_slots.last_fire(catchup_slots.trigger(RUN_AT_ET), now)


def behind(state: Optional[dict], now: Optional[datetime] = None) -> bool:
    """Pure: should the catch-up start a run? True unless the run for the last slot has finished (`done`)."""
    slot = last_slot(now)
    if slot is None:
        return False
    if not isinstance(state, dict):
        return True
    return not (state.get("slot") == slot.isoformat() and state.get("state") == "done")


# ── which stocks ─────────────────────────────────────────────────────────────────────────────────

def _uct20() -> list:
    try:
        from api.services.engine import _load_wire_data
        wire = _load_wire_data() or {}
    except Exception:  # noqa: BLE001 -- the wire is a nicety here; the watchlists still count
        return []
    out = []
    for item in wire.get("leadership") or wire.get("uct20") or []:
        sym = (item.get("sym") or item.get("ticker")) if isinstance(item, dict) else item
        if sym:
            out.append(str(sym).strip().upper())
    return out


def _known_etfs() -> set:
    """The ETF list ALREADY held in memory (etf_holdings), never a provider call; empty when none is held."""
    try:
        from api.services import etf_holdings
        return set(etf_holdings._universe_cache.get("set") or set())
    except Exception:  # noqa: BLE001
        return set()


def universe(cap: int, *, uct20: Optional[Callable[[], list]] = None,
             followed: Optional[Callable[[], dict]] = None) -> tuple[list, dict]:
    """(the stocks to warm, in order, at most `cap`; what was read: {uct20, followed, followed_read})."""
    from api.services import held_reads, member_interest
    site = held_reads.site_universe()
    etfs = _known_etfs()
    lead = (uct20 or _uct20)()
    read = True
    try:
        counts = (followed or member_interest.followed_symbol_counts)()
    except Exception as exc:  # noqa: BLE001 -- the UCT 20 alone is still worth warming
        _log.warning("[records-prewarm] members' lists unreadable (%s); the UCT 20 only", type(exc).__name__)
        counts, read = {}, False
    ranked = sorted(counts.items(), key=lambda kv: (-int(kv[1]), kv[0]))
    out, seen = [], set()
    for sym in list(lead) + [s for s, _n in ranked]:
        s = str(sym).strip().upper()
        if not s or s in seen or (site and s not in site) or s in etfs:
            continue
        seen.add(s)
        out.append(s)
        if len(out) >= cap:
            break
    return out, {"uct20": len(lead), "followed": len(counts), "followed_read": read}


# ── the place, on disk ───────────────────────────────────────────────────────────────────────────

def _state_path() -> Optional[str]:
    base = os.environ.get("DATA_DIR", "/data")
    return os.path.join(base, DISK_DIR, STATE_NAME) if os.path.isdir(base) else None


def read_state() -> Optional[dict]:
    path = _state_path()
    if not path:
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) else None


def _write_state(doc: dict) -> None:
    path = _state_path()
    if not path:
        return
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = f"{path}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh)
        os.replace(tmp, path)
    except Exception as exc:  # noqa: BLE001 -- a lost place costs a re-read, never a wrong answer
        _log.warning("[records-prewarm] place not written (%s)", type(exc).__name__)


# ── the run ──────────────────────────────────────────────────────────────────────────────────────

def _stop_reason(started: float, clock: Callable[[], datetime]) -> Optional[str]:
    if not enabled():
        return "off"
    if not quiet(clock()):
        return "not_quiet"
    if time.monotonic() - started > RUN_BUDGET_S:
        return "budget"
    return None


def run(now: Optional[datetime] = None, *, clock: Optional[Callable[[], datetime]] = None,
        sleep: Callable[[float], None] = time.sleep) -> dict:
    """ONE run on the caller's thread (`run_scheduled` gives it its own). Resumes the last slot's run when it
    did not finish. Returns the state it ended in."""
    from api.services import dilution_watch, public_records
    clock = clock or now_et
    now = now or clock()
    slot = last_slot(now)
    slot_iso = slot.isoformat() if slot else now.isoformat()
    began = time.monotonic()
    held = read_state()
    if isinstance(held, dict) and held.get("slot") == slot_iso and held.get("state") in ("running", "stopped") \
            and isinstance(held.get("dilu"), list) and isinstance(held.get("pubr"), list):
        doc = held
        doc.update({"state": "running", "reason": None, "resumed": int(doc.get("resumed") or 0) + 1})
    else:
        syms, said = universe(max(DILU_CAP, PUBR_CAP))
        doc = {"v": 1, "slot": slot_iso, "state": "running", "reason": None, "started_at": now.isoformat(),
               "finished_at": None, "resumed": 0, "read": said, "dilu": syms[:DILU_CAP], "pubr": syms[:PUBR_CAP],
               "dilu_pos": 0, "pubr_pos": 0, "dilu_said": {}, "pubr_said": {}}
    _write_state(doc)

    def tally(key: str, word: str) -> None:
        d = doc.setdefault(key, {})
        d[word] = int(d.get(word) or 0) + 1

    def stop(reason: str) -> dict:
        doc.update({"state": "stopped", "reason": reason, "finished_at": clock().isoformat()})
        _write_state(doc)
        _log.warning("[records-prewarm] stopped (%s) dilu=%s/%s pubr=%s/%s", reason, doc["dilu_pos"],
                     len(doc["dilu"]), doc["pubr_pos"], len(doc["pubr"]))
        return doc

    # DILU: one stock at a time through the module's own single build
    while doc["dilu_pos"] < len(doc["dilu"]):
        why = _stop_reason(began, clock)
        if why:
            return stop(why)
        sym = doc["dilu"][doc["dilu_pos"]]
        said = dilution_watch.prewarm(sym, wait_s=DILU_WAIT_S)
        tries = 0
        while said == "busy" and tries < BUSY_RETRIES:
            tries += 1
            sleep(GAP_S * 5)
            said = dilution_watch.prewarm(sym, wait_s=DILU_WAIT_S)
        if said == "blocked":
            tally("dilu_said", said)
            return stop("sec_held_back")
        tally("dilu_said", said)
        doc["dilu_pos"] += 1
        if doc["dilu_pos"] % SAVE_EVERY == 0:
            _write_state(doc)
        if said != "held":
            sleep(GAP_S)

    # PUBR: one company at a time; each host paces and budgets itself
    while doc["pubr_pos"] < len(doc["pubr"]):
        why = _stop_reason(began, clock)
        if why:
            return stop(why)
        if not any(public_records.host_open(k) for k in public_records.SECTIONS):
            return stop("agencies_held_back")
        sym = doc["pubr"][doc["pubr_pos"]]
        got = public_records.prewarm(sym, wait_s=PUBR_WAIT_S)
        for k in public_records.SECTIONS:
            tally("pubr_said", f"{k}:{got.get(k)}")
        doc["pubr_pos"] += 1
        if doc["pubr_pos"] % SAVE_EVERY == 0:
            _write_state(doc)
        sleep(GAP_S)

    pruned = {"dilu": dilution_watch.prune_disk(), "pubr": public_records.prune_disk()}
    doc.update({"state": "done", "reason": None, "finished_at": clock().isoformat(), "pruned": pruned})
    _write_state(doc)
    _log.info("[records-prewarm] done dilu=%s pubr=%s resumed=%s %.0fs", doc.get("dilu_said"),
              len(doc["pubr"]), doc.get("resumed"), time.monotonic() - began)
    return doc


def _run_bg(done: threading.Event, now: datetime) -> None:
    try:
        run(now)
    except Exception as exc:  # noqa: BLE001 -- the place on disk lets the next try resume
        _log.warning("[records-prewarm] run failed (%s)", type(exc).__name__)
    finally:
        with _lock:
            _state["inflight"] = None
        done.set()


def run_scheduled(now: Optional[datetime] = None) -> dict:
    """THE SCHEDULED ENTRY (`api/main.py`, daily at RUN_AT_ET): start one run on its own thread, unless the
    switch is off, the quiet span is over, or one is running. Returns at once."""
    if not enabled():
        return {"started": False, "reason": "off"}
    now = now or now_et()
    if not quiet(now):
        return {"started": False, "reason": "not_quiet"}
    with _lock:
        if _state["inflight"] is not None:
            return {"started": False, "reason": "running"}
        done = _state["inflight"] = threading.Event()
    threading.Thread(target=_run_bg, args=(done, now), daemon=True, name="records-prewarm").start()
    return {"started": True}


def catch_up(now: Optional[datetime] = None) -> dict:
    """THE CATCH-UP ENTRY (a boot job and a daily retry): `run_scheduled` only when the last slot's run has not
    finished (`behind`); otherwise it reads the place on disk and nothing else. Never a member's request."""
    if not enabled():
        return {"started": False, "reason": "off"}
    now = now or now_et()
    if not behind(read_state(), now):
        return {"started": False, "reason": "current"}
    return run_scheduled(now)


def running() -> bool:
    with _lock:
        return _state["inflight"] is not None


def reset_for_tests() -> None:
    with _lock:
        _state["inflight"] = None


def status() -> dict[str, Any]:
    """For an admin read: the switch and the place on disk."""
    doc = read_state() or {}
    return {"enabled": enabled(), "running": running(),
            **{k: doc.get(k) for k in ("slot", "state", "reason", "started_at", "finished_at", "resumed",
                                       "dilu_pos", "pubr_pos", "dilu_said", "read")},
            "dilu_total": len(doc.get("dilu") or []), "pubr_total": len(doc.get("pubr") or [])}
