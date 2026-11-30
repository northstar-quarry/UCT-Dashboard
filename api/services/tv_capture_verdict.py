"""tv_capture_verdict.py - G10: does THIS Pine script match TradingView, by a stored capture?

Pillar 5 (`reports/indicator-ecosystem/FINAL-VISION-AND-PLAN-2026-11-28.md`): every indicator carries a
verdict, and "matches TradingView" may be said ONLY with a stored capture for that exact script and engine
path. The browser cannot read the evidence ledger (1.4 MB, `docs/pine/vendor-harness/evidence-ledger.jsonl`),
so this module answers for one script at a time, by its source sha256.

ONE AUTHORITY. Every rule here is the ledger module's own (`tools/vendor_harness/evidence_ledger.py`):
  * the newest row per capture and lane (`newest_per_capture`),
  * FRESH only when graded at the engine this build ships (`engine_version`, the browser's own declaration),
  * MATCH is `is_match` (a MATCH_SUBSTITUTED is never a MATCH).
Nothing is restated. What this module adds is the per-script fold:

  match       at least one fresh MATCH in the lane, and no fresh DIVERGE in it;
  diverge     a fresh DIVERGE in the lane (named: the capture, its symbol and timeframe);
  stale       captures exist in the lane, none graded at today's engine (named: the newest, its engine);
  unproven    fresh captures exist but none is a MATCH (INCONCLUSIVE / MATCH_SUBSTITUTED only);
  none        no capture of this script in the ledger.

`lane` is the ledger's lane vocabulary: `production` (the host lane the chart draws a translation on) or
`runtime-on` (the per-bar runtime pane). A lane verdict that records the door it graded (`door`) counts only
for that door: a capture graded on the runtime door never vouches for a host document.

Read-only, cached on the ledger's mtime and size. Never raises: an unreadable ledger answers `none` with
`ledgerReadable: false`, never a match.
"""
from __future__ import annotations

import os
import pathlib
import re
import threading

from tools.vendor_harness import evidence_ledger as ledger

LANES = ledger.LANES
DOOR_OF_LANE = {"production": "host", "runtime-on": "runtime"}
_HEX64 = re.compile(r"^[0-9a-f]{64}$")

_lock = threading.Lock()
_cache: dict = {"key": None, "by_sha": {}}


def _ledger_key(path: pathlib.Path):
    try:
        st = os.stat(path)
    except OSError:
        return None
    # the PATH is part of the key: two ledgers written in the same tick with the same size are two ledgers
    return (str(path), st.st_mtime_ns, st.st_size)


def _index(path: pathlib.Path) -> dict | None:
    """{sha: {lane: [row, ...]}} over the newest row per capture per lane, or None when unreadable."""
    key = _ledger_key(path)
    if key is None:
        return None
    with _lock:
        if _cache["key"] == key:
            return _cache["by_sha"]
    try:
        rows = ledger.read_rows(path)
    except (OSError, ValueError):
        return None
    by_sha: dict = {}
    for lane in LANES:
        for r in ledger.newest_per_capture(rows, lane):
            sha = str(r.get("sourceSha256") or "").lower()
            if _HEX64.match(sha):
                by_sha.setdefault(sha, {}).setdefault(lane, []).append(r)
    with _lock:
        _cache["key"] = key
        _cache["by_sha"] = by_sha
    return by_sha


def _capture(r: dict, lane: str) -> dict:
    v = (r.get("verdicts") or {}).get(lane) or {}
    return {
        "id": r.get("captureId"),
        "symbol": r.get("symbol"),
        "timeframe": r.get("timeframe"),
        "verdict": v.get("verdict"),
        "reason": v.get("reason"),
        "engine": r.get("scriptEngineVersion"),
        "gradedAt": r.get("gradedAtUTC"),
    }


def verdict_for(shas, lane: str, *, path: pathlib.Path | None = None, engine: int | None = None) -> dict:
    """The capture verdict for a script whose source hashes to any of `shas`, in `lane`. Pure but for the read."""
    if lane not in LANES:
        raise ValueError(f"lane must be one of {LANES}")
    want = sorted({str(s).lower() for s in (shas or []) if _HEX64.match(str(s).lower())})
    today = ledger.engine_version() if engine is None else engine
    by_sha = _index(pathlib.Path(path) if path is not None else ledger.LEDGER)
    base = {"lane": lane, "engine": today, "ledgerReadable": by_sha is not None}
    if not want or by_sha is None:
        return {**base, "state": "none", "captures": []}
    door = DOOR_OF_LANE[lane]
    rows = []
    for s in want:
        for r in (by_sha.get(s) or {}).get(lane, []):
            v = (r.get("verdicts") or {}).get(lane) or {}
            if v.get("door") not in (None, door):
                continue
            rows.append(r)
    if not rows:
        return {**base, "state": "none", "captures": []}
    fresh = [r for r in rows if today is not None and r.get("scriptEngineVersion") == today]
    verdict = lambda r: ((r.get("verdicts") or {}).get(lane) or {}).get("verdict")  # noqa: E731
    order = lambda r: (str(r.get("gradedAtUTC") or ""), str(r.get("captureId") or ""))  # noqa: E731
    if not fresh:
        newest = sorted(rows, key=order)[-1]
        return {**base, "state": "stale", "captures": [_capture(newest, lane)]}
    diverging = sorted((r for r in fresh if verdict(r) == "DIVERGE"), key=order)
    if diverging:
        return {**base, "state": "diverge", "captures": [_capture(r, lane) for r in diverging]}
    matching = sorted((r for r in fresh if ledger.is_match(verdict(r))), key=order)
    if matching:
        return {**base, "state": "match", "captures": [_capture(r, lane) for r in matching]}
    return {**base, "state": "unproven", "captures": [_capture(r, lane) for r in sorted(fresh, key=order)]}
