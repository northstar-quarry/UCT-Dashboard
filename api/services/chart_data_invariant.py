"""THE DAILY DATA INVARIANT (2026-12-12; docs/charts/ROADMAP-100.md section 4, P2). FLAG: CHART_DATA_INVARIANT_ENABLED = 0
(the default: nothing is written) | 1.

WHY. Pack reconcile, the one-writer measurement and the settle / spike shares each leave their numbers in a JSON file in
bars-api's DATA_DIR that the NEXT run overwrites, and in a log line. Nobody reads either every day, so "0 unexplained
flags after arbitration" (P2's target) was a claim nobody could check for a past session. This keeps ONE ROW PER AS-OF
SESSION of those numbers, built only from what those services already wrote; it reads nothing else (no store, no R2, no
vendor) and changes nothing they do.

THE ROW (keyed by the as-of session the numbers are ABOUT, never by the clock that read them):
  * `pack_reconcile`  bars-api's last publish for that session (`pack_reconcile_publish.json` `stats`; its `asof` is the
                      main manifest's, stamped since this change; a file without one is not filed): `flagged`, the
                      arbitration's outcomes (`vendor_worker`: the vendor agrees with the pack; `vendor_published`: the
                      vendor's rows went; `vendor_basis`: another split basis, a named cause the split repair settles;
                      `vendor_lacks`; `arb_capped`), `unarbitrated` (no vendor answer), the breakers, `stopped`.
                      UNEXPLAINED = flagged - vendor_worker - vendor_published - vendor_basis: a flag the vendor did not
                      resolve and no named cause accounts for. The TARGET is 0 (`at_target`). (2026-12-16) A bar the
                      pack holds and bars-api lacks (PACK_RECONCILE_ABSENT) is resolved by the vendor's answer either
                      way (`absent_vendor_has`, `absent_vendor_lacks`); `absent_basis` is a named cause.
  * `one_writer`      per install mode (`dry`, `1`) the last run's totals for that session (`one_writer_install_<mode>.json`
                      `stats`, keyed by its `asof`): rows, same, differs, flagged, missing, extra, basis, repaired; `1`
                      also `after` (the proof: differs + missing = 0) and `refused`.
  * `settle_share`    bars-api's publish of that session (`settle_share_publish_<ymd>.json` `stats`): tickers, bars, rows.
  * `spike_share`     the spike repair's keys of that session as last published (`spike_share_published.json`).
The worker's side (what its applies wrote: `pack_reconcile_worker_<mode>.json`, `settle_share_dry_<ymd>.json`) is on
the worker's volume, not this one, and is not in the row.

WHEN. `step()` from bars-api's settle loop (beside `pack_reconcile.step` and `one_writer.install_step`): with the flag on,
in the LEADER, at most once per STEP_EVERY_S, the row of every session the files name is rebuilt and the store
(`chart_data_invariant.json`, the newest KEEP_SESSIONS sessions) replaced atomically. A source that has moved on to a
newer session leaves the older session's row as it was last seen. `current()` builds the same rows WITHOUT writing
(the read: bars-api `GET /internal/data-invariant`, service bearer; web's admin `GET /api/admin/charts/daily`).
Aggregate counts only: no symbol, no bar, no member data is copied into the row. Never raises.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from typing import Any, Dict, Optional

log = logging.getLogger(__name__)

FLAG = "CHART_DATA_INVARIANT_ENABLED"
STORE_FILE = "chart_data_invariant.json"
VERSION = 1
KEEP_SESSIONS = 90
STEP_EVERY_S = 300.0
#: P2's target line: unexplained flags after arbitration
TARGET_UNEXPLAINED = 0

_PACK_FILE = "pack_reconcile_publish.json"
_ONE_WRITER_FILES = {"dry": "one_writer_install_dry.json", "1": "one_writer_install_1.json"}
_SETTLE_PREFIX = "settle_share_publish_"
_SPIKE_FILE = "spike_share_published.json"

_ARB_KEYS = ("symbols", "calls", "failed", "vendor_worker", "vendor_published", "vendor_bars_api", "vendor_neither",
             "vendor_basis", "vendor_lacks", "vendor_partial", "bars_api_wrong", "bars_api_corrected",
             "absent_vendor_has", "absent_vendor_lacks", "absent_basis")
_OW_KEYS = ("rows", "same", "differs", "flagged", "missing", "extra", "basis", "repaired")

_lock = threading.Lock()
_last_step = 0.0


def enabled() -> bool:
    return (os.environ.get(FLAG) or "").strip() == "1"


def _dir() -> str:
    return os.environ.get("DATA_DIR", "/data")


def _read(name: str) -> dict:
    try:
        with open(os.path.join(_dir(), name), encoding="ascii") as f:
            got = json.load(f)
        return got if isinstance(got, dict) else {}
    except Exception:  # noqa: BLE001 - absent or unreadable: nothing to file
        return {}


def _int(v: Any) -> int:
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def _iso(v: Any) -> Optional[str]:
    """An ISO session date from `2026-12-11` or `20261211`; None for anything else."""
    s = str(v or "").strip()
    if len(s) == 8 and s.isdigit():
        s = f"{s[:4]}-{s[4:6]}-{s[6:]}"
    if len(s) == 10 and s[4] == "-" and s[7] == "-" and s.replace("-", "").isdigit():
        return s
    return None


def pack_reconcile_row(st: dict) -> dict:
    """The aggregate numbers of one pack-reconcile publish, and its unexplained flags after arbitration."""
    arb = st.get("arbitration") if isinstance(st.get("arbitration"), dict) else {}
    flagged = _int(st.get("flagged"))
    out = {"mode": st.get("mode"), "build": st.get("build"), "flagged": flagged,
           "flagged_up": _int(st.get("flagged_up")), "flagged_down": _int(st.get("flagged_down")),
           "flagged_price": _int(st.get("flagged_price")), "unarbitrated": _int(st.get("unarbitrated")),
           "arb_capped": _int(arb.get("capped")), "capped": _int(st.get("capped")),
           "breakers": len(st.get("breakers") or []), "breaker_packs": list(st.get("breakers") or [])[:20],
           "stopped": st.get("stopped"), "uploaded": bool(st.get("uploaded")),
           **{k: _int(arb.get(k)) for k in _ARB_KEYS}}
    # (pack_reconcile, BARS BARS-API LACKS) an absent bar the vendor answered is resolved: it has it (bars-api gains it)
    # or it lacks it (the worker drops it); one on another basis than the pack's is a named cause, as `vendor_basis`
    resolved = out["vendor_worker"] + out["vendor_published"] + out["absent_vendor_has"] + out["absent_vendor_lacks"]
    out["resolved"] = resolved
    out["unexplained"] = max(0, flagged - resolved - out["vendor_basis"] - out["absent_basis"])
    return out


def one_writer_row(st: dict) -> dict:
    total = st.get("total") if isinstance(st.get("total"), dict) else {}
    out = {"build": st.get("build"), **{k: _int(total.get(k)) for k in _OW_KEYS},
           "unreadable": list(st.get("unreadable") or []), "stopped": st.get("stopped")}
    if st.get("mode") == "1":
        after = st.get("after") if isinstance(st.get("after"), dict) else {}
        out["after"] = {k: _int(after.get(k)) for k in _OW_KEYS}
        out["refused"] = dict(st.get("refused") or {})
        out["symbols_written"] = _int(st.get("symbols_written"))
    out["proof"] = out["differs"] + out["missing"] + out["extra"] + out["basis"]   # one writer: 0
    return out


def current() -> Dict[str, dict]:
    """{session: row} from the files as they are now. READ ONLY."""
    rows: Dict[str, dict] = {}

    def row(session: str) -> dict:
        return rows.setdefault(session, {"session": session})

    pack = _read(_PACK_FILE).get("stats")
    if isinstance(pack, dict) and _iso(pack.get("asof")):
        row(_iso(pack["asof"]))["pack_reconcile"] = pack_reconcile_row(pack)
    for mode, name in _ONE_WRITER_FILES.items():
        st = _read(name).get("stats")
        if isinstance(st, dict) and _iso(st.get("asof")):
            row(_iso(st["asof"])).setdefault("one_writer", {})[mode] = one_writer_row(st)
    try:
        names = sorted(n for n in os.listdir(_dir()) if n.startswith(_SETTLE_PREFIX) and n.endswith(".json"))
    except OSError:
        names = []
    for name in names:
        session = _iso(name[len(_SETTLE_PREFIX):-5])
        st = _read(name).get("stats")
        if session and isinstance(st, dict):
            row(session)["settle_share"] = {"mode": st.get("mode"), "tickers": _int(st.get("tickers")),
                                            "bars": _int(st.get("bars")), "rows": _int(st.get("rows")),
                                            "uploaded": bool(st.get("uploaded"))}
    for ymd, fp in _read(_SPIKE_FILE).items():
        session = _iso(ymd)
        if session and isinstance(fp, list) and fp:
            row(session)["spike_share"] = {"keys": _int(fp[0])}
    for r in rows.values():
        _derive(r)
    return rows


def _derive(r: dict) -> dict:
    """The row's verdict, from its own `pack_reconcile` section."""
    pr = r.get("pack_reconcile") if isinstance(r.get("pack_reconcile"), dict) else None
    r["unexplained_after_arbitration"] = pr["unexplained"] if pr else None
    r["target"] = TARGET_UNEXPLAINED
    r["at_target"] = None if pr is None else pr["unexplained"] <= TARGET_UNEXPLAINED
    return r


def stored() -> Dict[str, dict]:
    got = _read(STORE_FILE).get("sessions")
    return got if isinstance(got, dict) else {}


def snapshot(now: Optional[float] = None) -> Dict[str, dict]:
    """Merge `current()` into the store (a section a source still names replaces the stored one; the rest stays) and
    write it atomically. The merged sessions."""
    now = time.time() if now is None else now
    with _lock:
        merged = stored()
        for session, r in current().items():
            was = merged.get(session) if isinstance(merged.get(session), dict) else {}
            ow = {**(was.get("one_writer") or {}), **(r.get("one_writer") or {})}
            merged[session] = _derive({**was, **r, **({"one_writer": ow} if ow else {}), "updated_at": round(now, 1)})
        merged = dict(sorted(merged.items())[-KEEP_SESSIONS:])
        path = os.path.join(_dir(), STORE_FILE)
        tmp = f"{path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="ascii") as f:
            json.dump({"v": VERSION, "sessions": merged}, f, sort_keys=True)
        os.replace(tmp, path)
    return merged


def step(now: Optional[float] = None) -> bool:
    """bars-api's settle loop, every minute. True when it wrote the store. Off, a follower, or inside STEP_EVERY_S of the
    last write: nothing. Never raises."""
    global _last_step
    try:
        if not enabled():
            return False
        now = time.time() if now is None else now
        if now - _last_step < STEP_EVERY_S:
            return False
        from api.services import bars_api_roles
        if bars_api_roles.is_follower():
            return False
        _last_step = now
        rows = snapshot(now)
        newest = rows[max(rows)] if rows else {}
        log.warning("[data-invariant] %s sessions; newest %s unexplained after arbitration %s", len(rows),
                    newest.get("session"), newest.get("unexplained_after_arbitration"))
        return True
    except Exception as e:  # noqa: BLE001 - a measurement never takes the settle loop down
        log.warning("[data-invariant] step failed: %s", type(e).__name__)
        return False


def read(sessions: int = 14) -> dict:
    """The read for `GET /internal/data-invariant`: the stored rows (newest first) and the rows the files give now."""
    n = max(1, min(int(sessions), KEEP_SESSIONS))
    st = stored()
    cur = current()
    return {"enabled": enabled(), "target_unexplained": TARGET_UNEXPLAINED,
            "sessions": [st[k] for k in sorted(st, reverse=True)[:n]],
            "current": [cur[k] for k in sorted(cur, reverse=True)[:n]],
            "legend": LEGEND}


LEGEND: Dict[str, str] = {
    "session": "the as-of session the numbers are about (the main device-pack manifest's asof, one-writer's asof, the "
               "settle / spike share's day), never the clock that read them",
    "unexplained_after_arbitration": "pack reconcile: flagged - vendor_worker - vendor_published - vendor_basis. Target 0",
    "pack_reconcile": "bars-api's last publish for the session (pack_reconcile_publish.json stats); dry mode counts what "
                      "WOULD go",
    "one_writer": "per install mode the last measurement for the session; proof = differs + missing + extra + basis "
                  "(0 = one writer)",
    "settle_share": "bars-api's settle-share publish of the session (bars = changed bars)",
    "spike_share": "the spike repair's keys of the session as last published",
    "sessions": "the stored rows (CHART_DATA_INVARIANT_ENABLED=1 writes them); current: the same rows from the files now, "
                "nothing written",
    "not_here": "the worker's applies are on the worker's volume and are not in the row",
}
