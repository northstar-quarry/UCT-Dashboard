"""⭐⭐ (2026-11-30) THE SCAN UNIVERSE'S COMPANY-FILINGS COPY, WARMED IN THE BACKGROUND (DARK: ``PINE_FINANCIAL_SWEEP_WARM_ENABLED``).

PR #3529 made scans and screen backtests read a symbol's company filings (``EV-F..``) from the copy UCT already holds
(``pine_financial.held``), never gathering one per swept symbol. In production only the symbols someone opened on a
chart have a copy, so most rows of a filings scan refuse ``data-read:not-held``. This module closes that gap without
touching the request path or the members' chart copies:

* ⭐ THE WORKER WARMS (``warm_pass``, started by ``api/worker_main.py`` when ``PINE_FINANCIAL_SWEEP_WARM_ENABLED=1`` there):
  for each scan-universe symbol whose sweep copy is missing or older than ``pine_financial.TTL_S``, ONE read of the
  published fundamentals artifact (``pine_financial._read_store``: the R2 object the fundamentals worker already
  publishes; never SEC, never a vendor) and the FILINGS fields of ``pine_financial.build_fields`` (the chart's own
  builder, so a field is placed exactly as on a chart), uploaded as one gzipped JSON object per symbol
  (``KEY_PREFIX``). Spaced ``SPACING_S`` apart (``PINE_FINANCIAL_SWEEP_WARM_SPACING_S``), one symbol at a time, on the
  worker's own CPU; a pass repeats every ``PASS_EVERY_S``.
* ⭐ THE WEB SWEEP READS (``sweep_copy``, from ``ast_data_supply._held_document`` when ``PINE_FINANCIAL_SWEEP_WARM_ENABLED=1``
  on web): the held copy when it is the fresher one, else the warmed copy (a local gzipped cache under
  ``<DATA_DIR>/pine_financial_sweep``, fetched from R2 once per ``TTL_S``). Only the sweep thread reads it; a member's
  chart still reads only ``pine_financial.read``.
* ⛔ NOT THE FULL REFRESH. ``pine_financial.refresh`` also reads the options log, FINRA short data, the Form 4 snapshot
  (a miss queues an SEC EDGAR fetch), the earnings schedule (FMP) and more: run over the ~3,700-symbol universe twice a
  day that is a vendor fan-out the owner has not decided, and a scan reads only the filings fields (every other family
  is refused in a sweep by name). The warmed copy carries ONLY the filings fields and is never written where a chart
  reads (``pine_financial``'s directory and in-process copies are untouched).
* ⛔ POINT IN TIME AS THE HELD COPY IS: ``refreshedAt`` is the instant of the store read, and the sweep cuts a copy at
  the first session it cannot speak for (``ast_data_supply.held_through``), exactly as for a held copy.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import tempfile
import threading
import time
from typing import Any, Callable, Dict, Iterable, Optional

log = logging.getLogger("pine_financial_warm")

FLAG = "PINE_FINANCIAL_SWEEP_WARM_ENABLED"
SPACING_ENV = "PINE_FINANCIAL_SWEEP_WARM_SPACING_S"
SPACING_S = 1.0
#: a pass starts this long after the previous one started (the copies' own TTL: `pine_financial.TTL_S`)
PASS_EVERY_S = 12 * 3600
BOOT_DELAY_S = 180
SCHEMA = "uct.pine-financial/v1"
#: what the warmed copy is: the filings fields only (a reader can tell it from a chart's full copy)
SCOPE = "filings-sweep"
KEY_PREFIX = "pine_financial/sweep-filings/v1/"

_HEALTH: Dict[str, Any] = {"state": "off", "passes": 0, "last": None}
_HEALTH_LOCK = threading.Lock()


def enabled() -> bool:
    """``PINE_FINANCIAL_SWEEP_WARM_ENABLED`` is literally ``1`` (read per call; default OFF on every service)."""
    return os.environ.get(FLAG, "").strip() == "1"


def spacing_s() -> float:
    raw = os.environ.get(SPACING_ENV, "").strip()
    try:
        return max(0.0, float(raw)) if raw else SPACING_S
    except ValueError:
        return SPACING_S


def health() -> dict:
    with _HEALTH_LOCK:
        return dict(_HEALTH)


def key_for(sym: str) -> str:
    from api.services import pine_financial
    return KEY_PREFIX + os.path.basename(pine_financial._path(sym))[:-len(".json")] + ".json.gz"


def _cache_dir() -> str:
    from api.services import pine_financial
    return os.path.join(os.path.dirname(os.path.normpath(pine_financial._dir())), "pine_financial_sweep")


def _cache_path(sym: str) -> str:
    from api.services import pine_financial
    return os.path.join(_cache_dir(), os.path.basename(pine_financial._path(sym)) + ".gz")


def filings_keys(catalog: Optional[dict] = None) -> list:
    """The field keys a sweep reads from a copy: the catalog's financial fields served by the filings store (no
    ``store`` of their own; ``ast_data_supply.FILINGS_STORE``)."""
    from api.services import pine_financial
    return sorted(k for k, spec in pine_financial.field_map(catalog).items() if not spec.get("store"))


def filings_copy(sym: str, now: Optional[float] = None, *, read_store: Optional[Callable[[str], dict]] = None) -> dict:
    """The warmed copy of ``sym``: the held copy's shape (``pine_financial.refresh``'s), its fields the FILINGS fields
    of ``pine_financial.build_fields`` on one store read, and ``scope`` = ``SCOPE``. A refused family answers its
    refusal and no fields; a store read that fails raises (the caller counts it and keeps the last copy)."""
    from api.services import pine_financial
    now = time.time() if now is None else now
    doc: dict = {"schema": SCHEMA, "symbol": sym, "family": pine_financial.FAMILY, "refreshedAt": now,
                 "scope": SCOPE}
    refused = pine_financial._refusal()
    if refused:
        doc.update({"familyState": "refused", "refusal": refused, "fields": {}})
        return doc
    store = (read_store or pine_financial._read_store)(sym)
    store = {**store, "symbol": sym}
    keep = set(filings_keys())
    fields = pine_financial.build_fields({"company": store.get("company"), "metrics": store.get("metrics") or {},
                                          "symbol": sym})
    doc.update({"familyState": "ok" if store.get("company") else "none", "company": store.get("company"),
                "source": store.get("source"), "disclosure": pine_financial._disclosure(),
                "fields": {k: v for k, v in fields.items() if k in keep}})
    return doc


def _encode(doc: dict) -> bytes:
    return gzip.compress(json.dumps(doc, separators=(",", ":"), sort_keys=True).encode("utf-8"), compresslevel=6)


def _decode(data: Optional[bytes]) -> Optional[dict]:
    if not data:
        return None
    try:
        doc = json.loads(gzip.decompress(data).decode("utf-8"))
    except (OSError, ValueError, EOFError):
        return None
    return doc if isinstance(doc, dict) and doc.get("schema") == SCHEMA and doc.get("scope") == SCOPE else None


# ── the worker: the warm pass ──────────────────────────────────────────────────────────────────────────────────────
def warm_pass(universe: Iterable[str], *, now: Callable[[], float] = time.time,
              sleep: Callable[[float], None] = time.sleep, put: Optional[Callable[[str, bytes], bool]] = None,
              warmed_at: Optional[Callable[[str], Optional[float]]] = None,
              read_store: Optional[Callable[[str], dict]] = None, spacing: Optional[float] = None,
              stop: Optional[Callable[[], bool]] = None, checkpoint: Optional[Callable[[], None]] = None) -> dict:
    """ONE pass over ``universe``: every symbol whose warmed copy is missing or older than ``pine_financial.TTL_S``
    (``warmed_at``) is read once, projected, and uploaded (``put``), ``spacing`` seconds apart. ``{"symbols", "due",
    "warmed", "failed", "skipped_fresh", "refused", "bytes", "seconds", "stopped"}``; the counts close
    (``symbols == warmed + failed + skipped_fresh + not_reached``)."""
    from api.services import data_sync, pine_financial
    put = put or (lambda key, data: data_sync.put_bytes(key, data, "application/gzip"))
    warmed_at = warmed_at or _state_warmed_at
    spacing = spacing_s() if spacing is None else spacing
    syms = [str(s).strip().upper() for s in universe if str(s).strip()]
    started = now()
    out = {"symbols": len(syms), "due": 0, "warmed": 0, "failed": 0, "skipped_fresh": 0, "refused": 0, "bytes": 0,
           "not_reached": 0, "seconds": 0.0, "stopped": False}
    for i, sym in enumerate(syms):
        if stop is not None and stop():
            out["stopped"] = True
            out["not_reached"] = len(syms) - i
            break
        at = warmed_at(sym)
        if at is not None and now() - at < pine_financial.TTL_S:
            out["skipped_fresh"] += 1
            continue
        out["due"] += 1
        try:
            doc = filings_copy(sym, now(), read_store=read_store)
            data = _encode(doc)
            if not put(key_for(sym), data):
                raise RuntimeError("the upload was refused (R2 not configured or unreachable)")
        except Exception as exc:  # noqa: BLE001 -- one symbol never stops the pass; counted, named in the log
            out["failed"] += 1
            if out["failed"] <= 5:
                log.warning("pine_financial_warm: %s failed (%s: %s)", sym, type(exc).__name__, str(exc)[:200])
        else:
            out["warmed"] += 1
            out["bytes"] += len(data)
            if doc.get("familyState") == "refused":
                out["refused"] += 1
            _state_mark(sym, doc["refreshedAt"])
            if checkpoint is not None and out["warmed"] % 200 == 0:
                checkpoint()                     # a pass cut by a deploy keeps what it warmed
        if spacing:
            sleep(spacing)
    out["seconds"] = round(now() - started, 1)
    if out["warmed"] + out["failed"] + out["skipped_fresh"] + out["not_reached"] != out["symbols"]:
        raise AssertionError(f"pine_financial_warm arithmetic broke: {out}")
    return out


_STATE: Dict[str, float] = {}
_STATE_LOCK = threading.Lock()


def _state_path() -> str:
    return os.path.join(_cache_dir(), "warm_state.json")


def _state_load() -> None:
    try:
        with open(_state_path(), encoding="utf-8") as fh:
            got = json.load(fh)
    except (OSError, ValueError):
        return
    if isinstance(got, dict):
        with _STATE_LOCK:
            _STATE.update({str(k): float(v) for k, v in got.items() if isinstance(v, (int, float))})


def _state_save() -> None:
    with _STATE_LOCK:
        body = dict(_STATE)
    _write_atomic(_state_path(), json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8"))


def _state_warmed_at(sym: str) -> Optional[float]:
    with _STATE_LOCK:
        return _STATE.get(sym)


def _state_mark(sym: str, at: float) -> None:
    with _STATE_LOCK:
        _STATE[sym] = float(at)


def _write_atomic(path: str, data: bytes) -> None:
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".pf-sweep-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def _universe() -> list:
    from api.services.screener import screener_universe
    return list(screener_universe.symbols())


def _loop() -> None:
    time.sleep(BOOT_DELAY_S)
    _state_load()
    while True:
        started = time.time()
        if not enabled():
            with _HEALTH_LOCK:
                _HEALTH["state"] = "off"
            time.sleep(600)
            continue
        with _HEALTH_LOCK:
            _HEALTH["state"] = "running"
        try:
            got = warm_pass(_universe(), stop=lambda: not enabled(), checkpoint=_state_save)
            _state_save()
            log.info("pine_financial_warm pass: %s", got)
            with _HEALTH_LOCK:
                _HEALTH.update({"state": "idle", "last": got, "passes": _HEALTH["passes"] + 1})
        except Exception:  # noqa: BLE001 -- the next pass tries again; never kills the worker
            log.exception("pine_financial_warm pass crashed")
            with _HEALTH_LOCK:
                _HEALTH["state"] = "failed"
        time.sleep(max(60.0, PASS_EVERY_S - (time.time() - started)))


def start_worker_warm() -> Optional[threading.Thread]:
    """The worker's entry (``api/worker_main.py``): DARK unless ``PINE_FINANCIAL_SWEEP_WARM_ENABLED=1`` at boot. One daemon
    thread, off the serving CPU (``bars_cpu_pin.bg``); never on the web pod."""
    if not enabled():
        log.info("pine_financial_warm not started (%s != 1)", FLAG)
        return None
    from api.services import bars_cpu_pin
    t = threading.Thread(target=bars_cpu_pin.bg(_loop), daemon=True, name="pine-financial-sweep-warm")
    t.start()
    return t


# ── the web sweep: the reader ──────────────────────────────────────────────────────────────────────────────────────
def sweep_copy(sym: str, *, now: Callable[[], float] = time.time,
               get: Optional[Callable[[str], Optional[bytes]]] = None) -> Optional[dict]:
    """The warmed copy of ``sym`` for a sweep, or None: the local cache when it is younger than ``TTL_S``, else the R2
    object (written to the cache). Never raises; never a store read, never a refresh queued."""
    from api.services import data_sync, pine_financial
    sym = str(sym).strip().upper()
    path = _cache_path(sym)
    cached: Optional[dict] = None
    try:
        with open(path, "rb") as fh:
            cached = _decode(fh.read())
    except OSError:
        cached = None
    if cached is not None and now() - float(cached.get("refreshedAt") or 0) < pine_financial.TTL_S:
        return cached
    try:
        data = (get or data_sync.get_bytes)(key_for(sym))
    except Exception:  # noqa: BLE001 -- an unreachable store is "no copy", never a raise into the sweep
        data = None
    fetched = _decode(data)
    if fetched is None:
        return cached
    if cached is None or float(fetched.get("refreshedAt") or 0) > float(cached.get("refreshedAt") or 0):
        try:
            _write_atomic(path, data)
        except OSError:
            log.warning("pine_financial_warm: could not cache %s", sym)
        return fetched
    return cached


def freshest(held: Optional[dict], warmed: Optional[dict]) -> Optional[dict]:
    """The copy a sweep reads: the one gathered later (``refreshedAt``); a held copy wins a tie (it is the chart's)."""
    if not isinstance(warmed, dict):
        return held
    if not isinstance(held, dict):
        return warmed
    return warmed if _speaks_for(warmed) > _speaks_for(held) else held


def _speaks_for(doc: dict) -> float:
    """The instant a copy speaks for (``ast_data_supply.held_through``'s): a copy kept over a failed refresh speaks for
    its ``staleSince``, never the later ``refreshedAt`` the failure stamped on it."""
    at = doc.get("staleSince") if doc.get("familyState") == "unavailable" else doc.get("refreshedAt")
    try:
        return float(at if at is not None else doc.get("refreshedAt") or 0)
    except (TypeError, ValueError):
        return 0.0
