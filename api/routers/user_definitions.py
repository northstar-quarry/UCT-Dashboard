"""USER-AUTHORED INDICATOR DEFINITIONS — the network edge of the append-only store.

  GET    /api/user-definitions            → every live definition (newest version)
  POST   /api/user-definitions            → create; the server mints the `u_<12 hex>` id
  POST   /api/user-definitions/propose    → English in, a canonical tree out (the concierge)
  POST   /api/user-definitions/converse   → one authoring turn in, a structured PATCH out (never applied here)
  GET    /api/user-definitions/{def_id}   → one definition; `?version=N` serves a PIN
  PUT    /api/user-definitions/{def_id}   → save an edit (appends a version)
  DELETE /api/user-definitions/{def_id}   → soft delete (appends a tombstone version)

⛔ `require_paid` IS DECLARED PER HANDLER, NOT ON THE ROUTER — and the shape is
copied from `api/routers/signature.py:174`, which defines its own and repeats it
on every route. `main.py` calls `include_router` without a router-level
dependency, so a route that omits its own is reachable by anybody.

⛔ AND THE COVERAGE TEST IS DERIVED FROM `router.routes` WITH THE COUNT ASSERTED.
Phase C Task 13 MEASURED the failure this prevents: the shipped test hand-listed
THREE paths while the router had FIVE, so two paid-gated endpoints rode with no
auth coverage at all and deleting a `Depends(require_paid)` passed every test.
`tests/test_user_definitions.py` reads the route table, asserts the count so a
router that stopped mounting cannot pass by iterating zero times, and checks the
gate both structurally (dependency identity) and behaviourally (a free user gets
402 on every route).

⚠️ EVERYTHING HERE IS PAID (owner ruling). There is no free read: a definition
list is user content on a premium surface, and a "just the list" exemption is the
sixth route that rides in uncovered.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import OrderedDict
from typing import Any, Dict, Literal, Optional, Union

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from api.middleware.auth_middleware import get_current_user_with_plan, is_paid_user, require_admin

#: who took a library entry down, and when (the takedown table stores no admin id)
_log = logging.getLogger("user_definitions.router")
from api.services import indicator_telemetry as telemetry
from api.services import runtime_definitions
from api.services import scan_definition
from api.services import user_definitions as svc
from api.services import user_definition_relint as relint
from api.services import definition_recheck as recheck
from api.services.entitlements import Limits, limits_dependency

router = APIRouter(prefix="/api/user-definitions", tags=["user-definitions"])


def require_paid(user: dict = Depends(get_current_user_with_plan)) -> dict:
    if not is_paid_user(user):
        raise HTTPException(
            status_code=402,
            detail="Custom indicators require a paid plan",
        )
    return user


class DefinitionIn(BaseModel):
    definition: dict
    # ⭐ Phase One Track C. TELEMETRY-ONLY — never merged into `definition`,
    # never persisted by `svc.save`. Their sole purpose is letting
    # `import_accepted` (fired below, after a successful save) carry the SAME
    # `import_id` the client stamped at `import_submitted`/`compile_finished`
    # time, so a full member journey is joinable across the client-observed
    # and server-observed halves of one import attempt. `None` (the default,
    # and what every pre-existing caller sends) means "no journey to join" —
    # `import_accepted` still fires, just without a linkable `import_id`.
    import_id: Optional[str] = None
    source_dialect: Optional[str] = None
    # ⭐ P0/0P — the author's save-time acknowledgement of a `preview-repaints`
    # badge: `true` (every plot) or `{plotKey: true}`. The browser's per-row
    # checkbox, carried to the authority. NEVER persisted (it is a save-time
    # gate, like the checkbox); `meta.repaintAck` — the ALERT-arm
    # acknowledgement — is a different fact and is not written from this.
    repaint_acknowledged: Optional[Union[bool, Dict[str, bool]]] = None
    # ⭐ PHASE 4 — REVISION-AWARE SAVE. The version an editor OPENED. On a PUT the
    # store refuses (409, nothing written) when the definition has moved on since.
    # `None` (every pre-existing caller) keeps last-write-wins.
    base_version: Optional[int] = None
    # ⭐⭐ SAVED-SCRIPT AUTO-UPGRADE — the Pine a SCRIPT door built `definition`
    # from. Persisted in its own column beside the document (never inside it,
    # never logged — `svc.MAX_PINE_SOURCE_BYTES`). `None` (every formula save and
    # every pre-existing caller) stores none, and is NOT carried from the
    # predecessor: a hand edit must never be re-translated away.
    # ⛔ L6 — bounded at the door too: `max_length` at the store's own cap (characters
    # here, bytes at the store, so the store's cap is still the binding one).
    pine_source: Optional[str] = Field(None, max_length=svc.MAX_PINE_SOURCE_BYTES)
    # ⭐ The browser's load-time engine-upgrade write-back says so (`svc.save`
    # admits it only when it IS one — `_check_engine_upgrade`); it changes how the
    # member is told about the migrated alerts, nothing else.
    save_reason: Optional[Literal["engine-upgrade"]] = None


class EngineStatusIn(BaseModel):
    """⭐ What a newer script engine learned about one stored version
    (`svc.record_engine_status`). Bounded on every field."""
    version: int = Field(..., ge=1)
    engine: int = Field(..., ge=1)
    status: Literal["refused", "write-failed"]
    reason: str = Field(..., min_length=1, max_length=2000)


class StatusHeadlineIn(BaseModel):
    """⭐ STUDIO R4 — the owner's status-panel headline for their live version, and the script
    engine that computed it (`svc.record_status_headline`). Bounded on every field."""
    version: int = Field(..., ge=1)
    engine: int = Field(..., ge=1)
    headline: str = Field(..., min_length=1, max_length=svc.MAX_STATUS_HEADLINE_CHARS)


# ── WS-I Part 2: the runtime-admission door's INVOCATION bound (review B1c, 2026-11-13) ──────
# The same shape as `_charge_propose` below it in spirit: one sliding window per member, charged
# BEFORE any work, per process (exact while web is one uvicorn process; per instance after a
# scale-out). MemberPane asks once per source that has been still for 250 ms, so 60 a minute is
# far above a member typing and far below a loop.
RUNTIME_ADMISSION_MAX_PER_MINUTE = 60
_RUNTIME_ADMISSION_WINDOW_SECONDS = 60
_runtime_admission_calls: dict[str, list[float]] = {}
_runtime_admission_lock = threading.Lock()


def _charge_runtime_admission(user_id: str, *, now: float | None = None) -> None:
    """Record one runtime-admission call for `user_id`, or raise 429 if the minute is full."""
    now = time.time() if now is None else now
    cutoff = now - _RUNTIME_ADMISSION_WINDOW_SECONDS
    with _runtime_admission_lock:
        recent = [t for t in _runtime_admission_calls.get(user_id, ()) if t > cutoff]
        if len(recent) >= RUNTIME_ADMISSION_MAX_PER_MINUTE:
            retry_after = max(1, int(recent[0] + _RUNTIME_ADMISSION_WINDOW_SECONDS - now))
            _runtime_admission_calls[user_id] = recent
            raise HTTPException(
                status_code=429,
                detail=f"At most {RUNTIME_ADMISSION_MAX_PER_MINUTE} script checks per minute. "
                       f"Try again in {retry_after}s.",
                headers={"Retry-After": str(retry_after)})
        recent.append(now)
        _runtime_admission_calls[user_id] = recent
        if len(_runtime_admission_calls) > 5000:
            for uid in [u for u, ts in _runtime_admission_calls.items() if not ts or ts[-1] <= cutoff]:
                _runtime_admission_calls.pop(uid, None)


class ProposeIn(BaseModel):
    """The English, the kind of formula wanted, and the bars the chart holds.

    The bars come from the CLIENT because the chart already has them and the
    concierge's compute stage has to run on the same window the user is looking
    at — a formula that computes nothing on the bars in view is refused there.

    ⛔ `kind` IS PASSED THROUGH, NEVER VALIDATED HERE. The kinds live in
    `definition_concierge.KINDS` and an unrecognised one is refused at
    `kind:unknown` by the pipeline that owns the distinction — a `Literal` typed
    here would be a second list of kinds to keep in step, and a 422 would report
    the refusal under a door that decides nothing about formulas.
    """

    prompt: str
    kind: Optional[str] = None
    bars: Optional[list] = None


#: A body cap, because an unbounded array is an unbounded request. The chart caps
#: at 5,000 bars on every timeframe (`/api/bars` and `StockChart` both), so this
#: is that number rather than a new one.
MAX_PROPOSE_BARS = 5000

# ── The AI door's INVOCATION bound ──────────────────────────────────────────
#
# 🔴 THE GAP THIS CLOSES. `MAX_PROPOSE_BARS` bounds how BIG one call is. Nothing
# bounded HOW MANY. `/propose` is the only route on this router that spends model
# tokens per request, `require_paid` is a one-time yes/no, and a paid session in a
# `while true` loop was an unmetered bill on the firm's key. Same shape E-7's
# census caught on `/api/scans/definition-results`: right auth class, missing
# bound.
#
# ⛔ AND IT IS DELIBERATELY *NOT* A FIFTH `Limits` AXIS. `entitlements.Limits` is
# a BREADTH model — its own docstring: *"Symbols, history depth, definition count,
# refresh cadence"* — with four REQUIRED fields, one place the numbers live, and
# rails asserting all of it. An invocation-rate cap is a COST axis, not a breadth
# axis; bolting it onto `Limits` would change every toolkit and every entitlement
# rail for a number that has nothing to do with how much market a plan may ask
# about. Note too that `tests/test_entitlements.py` EXCLUDES `/propose` from the
# toolkit-write census on purpose (`not k[1].endswith("/propose")`) — because
# `limits_dependency` bounds `max_definitions`, and a route that stores nothing
# cannot move a definition count. Adding `Depends(limits_dependency)` here would
# have looked like the fix and bounded nothing: a gate that cannot fail.
#
# ⚠️ PER-PROCESS, AND THAT IS A REAL LIMIT. The web pod is one uvicorn process
# (CLAUDE.md, "SINGLE-PROCESS assumptions"), so this counter is exact today and
# would become per-instance the day web scales out — at which point the ceiling
# multiplies by the instance count rather than failing open. Recorded here so the
# scale-out change is a decision, not a surprise.
PROPOSE_MAX_PER_HOUR = int(os.environ.get("PROPOSE_MAX_PER_HOUR", "40"))
_PROPOSE_WINDOW_SECONDS = 3600
_propose_calls: dict[str, list[float]] = {}
_propose_lock = threading.Lock()


def _charge_propose(user_id: str, *, now: float | None = None) -> None:
    """Record one call for `user_id`, or raise 429 if the window is full.

    ⛔ THE CHARGE HAPPENS BEFORE THE MODEL RUNS, not after. Billing on success
    would let a caller loop refusals for free, and a refused proposal costs the
    same tokens as an accepted one.
    """
    now = time.time() if now is None else now
    cutoff = now - _PROPOSE_WINDOW_SECONDS
    with _propose_lock:
        recent = [t for t in _propose_calls.get(user_id, ()) if t > cutoff]
        if len(recent) >= PROPOSE_MAX_PER_HOUR:
            retry_after = max(1, int(recent[0] + _PROPOSE_WINDOW_SECONDS - now))
            _propose_calls[user_id] = recent
            raise HTTPException(
                status_code=429,
                detail=f"At most {PROPOSE_MAX_PER_HOUR} indicator proposals per "
                       f"hour. Try again in {retry_after}s.",
                headers={"Retry-After": str(retry_after)},
            )
        recent.append(now)
        _propose_calls[user_id] = recent
        # Bound the dict itself: a key per member is fine, a key per member
        # FOREVER is a leak. Drop anyone whose window has fully aged out.
        if len(_propose_calls) > 5000:
            for uid in [u for u, ts in _propose_calls.items()
                        if not ts or ts[-1] <= cutoff]:
                _propose_calls.pop(uid, None)


def _save_or_400(user_id, def_id: str, definition: dict,
                 limits: Limits | None = None, *,
                 import_id: Optional[str] = None,
                 source_dialect: Optional[str] = None,
                 role: Optional[str] = None,
                 repaint_acknowledged=None,
                 expected_version: Optional[int] = None,
                 pine_source: Optional[str] = None,
                 reason: Optional[str] = None):
    """Every store refusal is a 400 that carries the store's own sentence.

    ⛔ THE MESSAGE IS NOT REWRITTEN HERE. The caps live in one place and their
    wording names the number that was exceeded; a router-local paraphrase is a
    second vocabulary for the same refusal. `entitlements.ToolkitLimitExceeded`
    IS a `ValueError`, so a toolkit refusal comes out of the same door rather
    than needing a second handler.

    ⛔ `limits` IS PASSED THROUGH, NEVER RE-DERIVED HERE. Re-deriving it would be
    a second authority over one member's plan, on the write path.

    ⭐ Phase One Track C. `import_accepted` fires HERE, once, only on the
    success path — a refusal (the `except` branch) never reaches it, matching
    the event's own name: an accepted definition is one that passed
    validation, not merely one that was attempted. `import_id`/`source_dialect`
    are optional telemetry passthroughs (see `DefinitionIn`) — absent for any
    caller that predates this track, present for BuilderSheet's own save path.
    """
    try:
        # ⭐ P0G -- `source_dialect` is also the store's one fact about where THIS
        # save's maths came from: Pine-translated maths is never stamped with
        # definition semantics 2 (`svc.decide_semantics`).
        row = svc.save(user_id, def_id, definition, limits=limits, role=role,
                       repaint_acknowledged=repaint_acknowledged,
                       source_dialect=source_dialect,
                       expected_version=expected_version,
                       pine_source=pine_source,
                       reason=reason)
    except svc.SaveConflict as exc:
        # ⭐ PHASE 4 — a stale write: 409, the store's own sentence, nothing saved.
        return JSONResponse(status_code=409,
                            content={"detail": str(exc), "conflict": exc.as_dict()})
    except runtime_definitions.CapabilityCheckBusy as exc:
        # WS-I Part 2 (re-review F1): the capability check was busy; retryable, nothing saved
        return JSONResponse(status_code=503, content={"detail": str(exc), "retryable": True},
                            headers={"Retry-After": str(getattr(exc, "retry_after", 2))})
    except svc.SaveRefused as exc:
        # ⭐ P0/0P — THE ADMISSION REFUSAL IS STRUCTURED: a 422 whose `detail`
        # is still the store's own sentence (so every client that renders
        # `detail` keeps working) and whose `refusal` names the gate, plot,
        # measured mode and guard — branch on those, never on the prose.
        return JSONResponse(status_code=422,
                            content={"detail": str(exc), "refusal": exc.as_dict()})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    telemetry.log_event(
        user_id, "import_accepted", import_id=import_id, dialect=source_dialect,
        def_id=def_id, def_hash=row.get("ast_hash"),
    )
    # ⭐ 2026-11-02 -- LINE IDENTITY: the identities this version's lines were given,
    # so the saving tab knows which of its lines are new without a refetch.
    if isinstance(row, dict) and row.get("version") is not None:
        row = dict(row, plot_identities=svc.line_identities(user_id, def_id, row["version"]))
    return row


def _served_lines(user_id: Any, row: Any) -> Any:
    """⭐ 2026-11-02 -- LINE IDENTITY, BESIDE THE SERVED DEFINITION. The row carries
    `plot_identities` (``{plotKey: identity}``, the save response's shape); the
    `definition` itself is served exactly as stored -- a contract several rails
    pin (`tests/test_pine_runtime_switch_on.py`: served == stored). A document a
    browser sends back with a `uid` on a plot has it stripped (`strip_line_fields`)."""
    if not isinstance(row, dict) or not isinstance(row.get("definition"), dict):
        return row
    return dict(row, plot_identities=svc.line_identities(
        user_id, row.get("def_id"), row.get("version")))


def _stamped(row: dict, *, budget: Optional["runtime_definitions.DetectorBudget"] = None) -> dict:
    """One definition, plus THE SERVER'S OWN ANSWER to "can this be a screen?".

    ⛔⛔ THIS EXISTS BECAUSE THE CLIENT WAS ANSWERING IT SECOND, AND WEAKER.
    `components/screener/scanSession.js::scannableScreens` checked that `compute`
    was an object, `compute.ast` was present and `compute.fn` was a non-empty
    string -- a SHAPE check wearing the name of a SCANNABILITY check -- and
    `ScreensManager` offered every row that passed as `Use as filter`.

    Measured end-to-end in a browser (X88): `macd(close, 12, 26)` saved with that
    plot marked Scan, listed under My Scans, applied as a filter, and the chip
    read `first sweep tonight` -- while `run_sweep` refused it every night with
    `[gate:yields] this tree returns a number, not a 0/1 column`. A refused
    definition never earns a receipt, so the join stayed `applied: false` and the
    chip said "tonight" FOREVER, over the UNFILTERED universe. That is verbatim
    the state `screener/filters.py::_my_scans_entry` gates against -- and that
    gate works; it is simply on the other door.

    ⭐ SO THE KNOWING SIDE STAMPS ITS ANSWER, rather than a second reader
    re-deriving it. `assert_scannable` runs the canonical check, the
    `max_lookback` RESOLVE pass and `is_boolean_tree`; a client cannot reach the
    middle one at all, which is why "just tighten the JS predicate" would have
    closed `yields` and left `tree` open -- a `resolve:domain` refusal produces
    the same forever-chip by the same mechanism.

    ⚠️ THE LIST IS STAMPED; `POST ""` AND `PUT /{def_id}` ARE NOT, deliberately.
    `useUserDefinitions` re-reads the list after a write (`mutate(
    USER_DEFINITIONS_KEY)`) rather than inserting the write's answer, so `rows`
    only ever holds stamped rows and the write path keeps its resolve pass. ⛔ A
    future caller that DID insert a write's answer straight into that list would
    silently lose the row from My Scans -- stamp the write too at that point
    rather than teaching the client to default it.

    ⚠️ `refusal` IS THE POINT, not a debug field. Everything else in this engine
    refuses BY NAME and says what would unblock it; a formula that silently fails
    to appear under My Scans is the one place a member is told nothing
    (`lesson_an_over_refusal_is_invisible`). The sentence is shipped so a surface
    can show it. `gate` is a closed set (`scan_definition.GATES`) -- branch on the
    gate, never on the prose.

    ⭐ RT1 — a RUNTIME-LANE row is served with the kill switch stamped on it
    (`runtime_definitions.stamp_served`: `meta.runtimeKilled` when the script is
    on `PINE_RUNTIME_KILL_LIST`), so every client's install door refuses to draw
    it. The stored row is not touched. It is never scannable — the `kind` gate
    below says so, by name.

    WS-I Part 2 (re-verify of #1204): `budget` is the REQUEST's bound on fresh capability-detector
    runs (`runtime_definitions.DetectorBudget`), shared by every row the request serves.
    """
    # ⛔⛔ SHARE PRIVACY -- an installed copy's `origin.author_id` stays on the server
    # (`svc.served_row`); every door below that hands a stored definition out goes through it.
    row = svc.served_row(row)
    row = runtime_definitions.stamp_served(row, budget=budget)
    out = dict(row)
    # ⭐ W5-T17 — THE SERVER'S OWN ANSWER FOR THE THREE SERVER LANES, runtime rows only: an
    # `ast` row's lanes are decided per plot at the alert / sweep door and have no row-level
    # answer to state, so it carries no key rather than a claim it cannot keep.
    if runtime_definitions.is_runtime(row.get("definition")):
        out["server_lanes"] = svc.server_lanes_stamp(row)
    # ⭐ GT (RT4 follow-up) — a row saved under an older repaint rule whose
    # stored label is LOOSER than today's measurement carries the notice its
    # owner reads on opening it (`user_definition_relint.member_notice`). The
    # stored label is never touched; this is a derived field of the served row.
    out["repaint_notice"] = relint.member_notice(row)
    # ⭐ THE CONSUMER CONTRACT RUNS BEFORE THE SCANNABILITY CHECK, and the order is
    # the attribution. A `window_dependent` script can be a perfectly well-formed
    # 0/1 column — `assert_scannable` would pass it — so asking second would offer
    # it as a filter and refuse it later at the sweep, which is the forever-chip
    # this whole function exists to stop. Asking first means the member reads WHY.
    # ⭐ SAVED-SCRIPT AUTO-UPGRADE — a version today's script engine refuses is
    # withheld from screening by name, as from every other server lane.
    engine_why = svc.engine_withheld_reason(row)
    if engine_why:
        out["scannable"] = False
        out["scan_refusal"] = {"gate": "withheld", "detail": engine_why}
        return out
    why = svc.consumer_refusal("screener", row.get("requirements"))
    if why:
        out["scannable"] = False
        out["scan_refusal"] = {"gate": "requirements", "detail": why}
        return out
    scannable, refusal = _scan_verdict(row)
    out["scannable"] = scannable
    out["scan_refusal"] = dict(refusal) if refusal is not None else None
    # ⭐⭐ (2026-12-29) a scannable PROGRAM says where its scan results are filed. A formula's handle is its tree's hash and
    # its semantics, which the browser derives; a program's is a hash of its stored document (`scan_script.handle`), which
    # it cannot. ⚰️ The My Scans panel asked with `compute.fn` and "Use as filter" and the overnight bell with `ast_hash`:
    # three keys nothing is filed under, so a program's nightly results never showed.
    if scannable:
        from api.services.screener import scan_script
        handle = scan_script.results_handle(row.get("definition"))
        if handle:
            out["scan_handle"] = handle
    return out


def _scan_verdict_uncached(definition: Any) -> tuple:
    """``((scannable, refusal), cacheable)``: the canonical screening check's answer for one served definition.
    ⛔ A check that BROKE (any exception but a refusal) is answered fail-closed and never cached: it says the
    classifier broke, and that must not outlive the break."""
    try:
        scan_definition.assert_scannable(definition or {})
    except scan_definition.ScanRefused as exc:
        # a reason that can end by itself (a series not served right now) is asked again, never cached
        return (False, {"gate": exc.gate, "detail": exc.detail}), not exc.passing
    except Exception as exc:  # noqa: BLE001
        # ⛔ NEVER let one bad row take the list down, and never call an
        # unclassifiable row scannable -- offering it is the failure this
        # function exists to stop. Fail CLOSED, and say the classifier is what
        # broke so the member is not told their formula is wrong when it is ours.
        return (False, {
            "gate": "tree",
            "detail": "this formula could not be checked for screening "
                      f"({type(exc).__name__}), so it is not offered as a scan.",
        }), False
    return (True, None), True


# ⭐⭐ THE SCANNABILITY ANSWER, ONCE PER STORED VERSION (chart speed, 2026-11-26). Measured locally on 29 definitions,
# `assert_scannable` was ~74% of the list handler, recomputed for every row of every request; on production the list's
# server time is that pure-Python work stretched by the interpreter lock it shares with the pod's background threads
# and the page's other requests. Its input is a pure function of the stored version plus the served stamps:
#   * the store is append-only, so `(user_id, def_id, version)` (with its `created_at` and `ast_hash`) names ONE
#     immutable document. The in-place writers touch nothing this check reads: relint rewrites `repaint` /
#     `requirements` (the requirements gate above stays uncached), the erasure scrub `origin.author_id` (which
#     `svc.served_row` removes from every served document anyway);
#   * what differs between requests is only the served stamps on `meta` (`_served_stamps`: the kill list, the
#     allowlist, the held / known-divergence sentences), and their values are in the key.
# ⛔ The database path is in the key too, and a hit hands out a fresh `scan_refusal` dict, never the cached one.
# Process memory only, bounded (`_SCAN_VERDICTS_MAX`), never persisted: a deploy starts empty.
# Rails: tests/test_user_definitions_list_verdict_cache.py.
_SCAN_VERDICTS_MAX = 4096
_SCAN_VERDICTS: "OrderedDict[tuple, tuple]" = OrderedDict()
_SCAN_VERDICTS_LOCK = threading.Lock()


def _served_stamps() -> tuple:
    from api.services import held_withholds as hw
    from api.services import host_known_divergence as hkd
    return tuple(runtime_definitions.RUN_READ_STAMPS) + (hkd.STAMP, hw.STAMP)


def _scan_key(row: dict) -> Optional[tuple]:
    definition = row.get("definition")
    uid, def_id, version = row.get("user_id"), row.get("def_id"), row.get("version")
    if (not isinstance(definition, dict) or uid is None or not isinstance(def_id, str)
            or not isinstance(version, int) or isinstance(version, bool)):
        return None
    meta = definition.get("meta") if isinstance(definition.get("meta"), dict) else {}
    try:
        stamps = tuple((k, json.dumps(meta[k], sort_keys=True)) for k in _served_stamps() if k in meta)
    except (TypeError, ValueError):
        return None
    return (svc._DB_PATH, str(uid), def_id, version, row.get("created_at"), row.get("ast_hash"), stamps)


def _scan_verdict(row: dict) -> tuple:
    key = _scan_key(row)
    if key is None:
        return _scan_verdict_uncached(row.get("definition"))[0]
    with _SCAN_VERDICTS_LOCK:
        hit = _SCAN_VERDICTS.get(key)
        if hit is not None:
            _SCAN_VERDICTS.move_to_end(key)
            return hit
    verdict, cacheable = _scan_verdict_uncached(row.get("definition"))
    if not cacheable:
        return verdict
    with _SCAN_VERDICTS_LOCK:
        _SCAN_VERDICTS[key] = verdict
        _SCAN_VERDICTS.move_to_end(key)
        while len(_SCAN_VERDICTS) > _SCAN_VERDICTS_MAX:
            _SCAN_VERDICTS.popitem(last=False)
    return verdict


def _reset_list_caches() -> None:
    """Tests only: forget every cached per-version answer the list serves."""
    with _SCAN_VERDICTS_LOCK:
        _SCAN_VERDICTS.clear()
    svc._reset_line_identity_cache()


#: ⭐ C2D.7 — THE CAPABILITY QUESTION, ASKED ONCE. A caller passes `graph=1` to
#: say "I can rebuild the forest from `compute.graph` myself"; everything else
#: gets the materialised document it has always got. Declared here rather than
#: repeated per route so the four surfaces below cannot drift on what the flag
#: is called or what it defaults to.
_GRAPH_PARAM = Query(False, description="return shared-graph documents compactly")


def _maybe_compact(rows, graph: bool):
    """Every row, compacted iff the caller said it can hydrate."""
    return [svc.compact_row(r) for r in rows] if graph else list(rows)


#: ⭐ SAVED-SCRIPT AUTO-UPGRADE — the asking browser's script engine version
#: (`scriptEngineVersion.SCRIPT_ENGINE_VERSION`). Rows translated by an older
#: engine are served WITH their stored script so the browser can re-translate
#: them; absent (an old bundle), nothing changes.
_ENGINE_PARAM = Query(None, ge=1, description="the client's script engine version")


@router.get("")
def list_definitions(user: dict = Depends(require_paid),
                     graph: bool = _GRAPH_PARAM,
                     engine: Optional[int] = _ENGINE_PARAM):
    # ⭐ ONE database connection for the whole list (`svc.one_connection`: the rows, every row's engine status in one
    # query, the capability prefetch and the line identities), and the schema statements only once per file
    # (`svc._ensure`): a busy pod made each of the ~54 round trips one more wait for the interpreter lock.
    with svc.one_connection():
        return _list_definitions(user, graph, engine)


def _list_definitions(user: dict, graph: bool, engine: Optional[int]):
    # ⛔ The keyword only when asked: an old bundle's read is the call it always was.
    # (`isinstance`, not `is not None`: a direct call leaves the `Query` default in place.)
    asked = isinstance(engine, int) and not isinstance(engine, bool)
    rows = (svc.list_for_user(user["id"], source_below=engine) if asked
            else svc.list_for_user(user["id"]))
    # WS-I Part 2: ONE detector budget for the whole list (a member has up to 50 rows; each row's
    # capability set is read from the store, and at most `DETECTOR_RUNS_PER_REQUEST` are computed)
    budget = runtime_definitions.DetectorBudget(member=str(user["id"]))
    runtime_definitions.prefetch_capabilities(rows, budget)   # the stored sets in ONE query (flag on only)
    # ⭐ the committed kill list, allowlist and capability registry are read ONCE for the whole list (they were
    # read per row per server lane: ~89% of the list's server time on a member with 26 runtime rows), and still
    # fresh on every request (`runtime_definitions.read_once`)
    with runtime_definitions.read_once():
        stamped = [_stamped(r, budget=budget) for r in rows]
    # ⭐ 2026-11-02 -- LINE IDENTITY, read for every row on ONE connection.
    ids = svc.line_identities_many(
        user["id"], [(r.get("def_id"), r.get("version")) for r in stamped
                     if isinstance(r, dict)])
    stamped = [dict(r, plot_identities=ids.get((r.get("def_id"), r.get("version")), {}))
               if isinstance(r, dict) and isinstance(r.get("definition"), dict) else r
               for r in stamped]
    # ⭐ H8 -- the nightly re-check's answer for each row (`definition_recheck.notices_for`, one read per member):
    # values that moved (bars, old vs new, why) or "not re-checked on the server" and its reason. No key when the
    # re-check has not answered yet.
    notices = recheck.notices_for(user["id"])
    stamped = [dict(r, recheck=recheck.notice_for_row(notices, r))
               if recheck.notice_for_row(notices, r) is not None else r for r in stamped]
    stamped = [_with_uses(user["id"], r) for r in stamped]
    return {"definitions": _maybe_compact(stamped, graph)}


def _with_uses(user_id, row):
    """H4: a row built on other indicators carries each pin's state (`definition_uses.status_for`); others are
    served as they are."""
    from api.services import definition_uses
    if not isinstance(row, dict) or not definition_uses.uses_of(row.get("definition") or {}):
        return row
    try:
        return dict(row, uses=definition_uses.status_for(user_id, row))
    except Exception:  # noqa: BLE001 -- a list must never fail over a pin's state
        return row


@router.post("")
def create_definition(body: DefinitionIn,
                      user: dict = Depends(require_paid),
                      limits: Limits = Depends(limits_dependency)):
    """Create. THE SERVER MINTS THE ID.

    A client-supplied id would let one member write into another's namespace by
    guessing, and it would let a definition claim a native id (`rsi`) whose
    bindings a rev bump would then force-migrate.

    ⭐ AND IT CARRIES THE CALLER'S TOOLKIT BESIDE `require_paid`, NOT INSTEAD OF
    IT. `require_paid` decides WHETHER (402); `limits_dependency` decides HOW MUCH
    (the definition-count axis). Collapsing them would make one 402 mean two
    things and lose "which surface refused me".
    """
    def_id = svc.new_def_id()
    definition = dict(body.definition or {})
    definition["id"] = def_id
    return _save_or_400(user["id"], def_id, definition, limits,
                        import_id=body.import_id, source_dialect=body.source_dialect,
                        role=user.get("role"),
                        repaint_acknowledged=body.repaint_acknowledged,
                        pine_source=body.pine_source)


@router.post("/propose")
def propose_definition(body: ProposeIn, user: dict = Depends(require_paid)):
    """THE AI DOOR. English in, a canonical tree out — or a refusal.

    ⛔ IT STORES NOTHING. A proposal is a suggestion the user has not confirmed;
    persisting it would make an unconfirmed, model-authored formula a definition
    the alert lane could bind to. The client shows the read-back, the user
    accepts, and the ordinary `POST ""` / `PUT /{def_id}` doors do the writing —
    through the same validation everything else goes through.

    ⛔ AND A REFUSAL IS A 200 WITH `ok: False`, NOT A 4xx. That is
    `brain_service`'s shape and this is the same kind of answer: "I could not turn
    that into a formula" is a legitimate reply, not a transport failure, and the
    caller renders `reason` next to the box the user typed in. `gate` names the
    door that decided so a support question has an answer.

    ⚠️ DECLARED PER HANDLER, like every other route on this router. See the module
    docstring: `main.py` mounts this router with no router-level dependency, so a
    route that omits its own is reachable by anybody.

    ⭐ AND IT IS BOUNDED PER CALLER, NOT ONLY PER CALL. `MAX_PROPOSE_BARS` caps
    how big one proposal is; `_charge_propose` caps how many a member may fire in
    an hour. See the note above `PROPOSE_MAX_PER_HOUR` for why that bound is a
    rate limit here and not a fifth `entitlements.Limits` axis.
    """
    _charge_propose(str(user["id"]))
    # ⭐ Phase One Track C. This door is the one place `import_submitted` and
    # `compile_finished` both belong to the BACKEND: unlike the three paste
    # dialects (parsed client-side), the plain-language compile happens right
    # here in one call, so there is no separate client-observable "submit"
    # moment to instrument. A fresh `import_id` is minted per call (this door
    # has no earlier client-side submission to correlate with) and handed
    # back in the response so a subsequent Save can carry it forward into
    # `import_accepted`.
    import uuid
    import_id = str(uuid.uuid4())
    telemetry.log_event(user["id"], "import_submitted", import_id=import_id,
                        dialect="plain-language")
    bars = body.bars or []
    # 🔴 RISK-016 (Phase One Track B, 2026-09-04). This USED to raise a raw
    # HTTPException(400) here — the one place on this route that broke its own
    # docstring's "a refusal is a 200 with ok: False, not a 4xx" promise. A
    # member with a long-listed symbol on the chart (SPY: 8,000 cached daily
    # bars, unaffected by the visible zoom) got a generic "the assistant could
    # not be reached" message that actively misrepresented the cause — a client
    # payload-size issue, not a transport failure. The frontend now truncates to
    # the most recent bars before ever sending (`proposeBars.js`), so this
    # branch should be effectively unreachable in practice; it stays as the
    # honest, in-contract answer for whatever reaches it anyway — a second
    # caller, a future surface, a test — rather than a crash.
    if not isinstance(bars, list) or len(bars) > MAX_PROPOSE_BARS:
        got = len(bars) if isinstance(bars, list) else type(bars).__name__
        telemetry.log_event(user["id"], "compile_finished", import_id=import_id,
                            dialect="plain-language", success=False, stage="gate",
                            gate="bars:too-large")
        return {"ok": False, "gate": "bars:too-large", "import_id": import_id,
                "reason": f"bars: at most {MAX_PROPOSE_BARS} bars, got {got}"}
    from api.services import definition_concierge
    #: ⭐ THE DEFAULT IS THE PIPELINE'S OWN, READ OFF IT. A body with no `kind`
    #: is every caller that shipped before scans existed, and spelling
    #: `"indicator"` here would be a second declaration of the default.
    kind = body.kind if body.kind is not None else definition_concierge.INDICATOR_KIND
    result = definition_concierge.propose(body.prompt, user_id=user["id"], bars=bars,
                                          kind=kind)
    # ⭐ Phase One Track C. `compile_finished` fires on BOTH branches — success
    # and refusal — because "the translator finished attempting to produce a
    # tree" is true either way; only `success` distinguishes them. Never logs
    # `body.prompt` itself (see indicator_telemetry.py's module docstring).
    telemetry.log_event(user["id"], "compile_finished", import_id=import_id,
                        dialect="plain-language", success=bool(result.get("ok")),
                        stage="compile", gate=result.get("gate"))
    result = dict(result)
    result["import_id"] = import_id
    return result


class ConverseIn(BaseModel):
    """ONE conversational authoring turn (Phase 2).

    `message` is the member's words. `view` is the client engine's compact view
    of the CURRENT indicator (`compactView`, contract `uct.authoring.view/1`) —
    every string in it is untrusted DATA. `authoring` is the authoring-state
    summary (`assumptions`, `openQuestions`). `snippets` are at most a few short
    recent turns, `{role: member|assistant, text}`, language only. All bounded in
    `definition_conversation` before any model call.
    """

    message: str
    view: dict
    authoring: Optional[dict] = None
    snippets: Optional[list] = None
    #: (2027-01-02) what the member asked BEFORE those turns, their own words only (`conversation_memory`); untrusted,
    #: optional, and anything malformed is left out, never a 422
    earlier: Optional[Any] = None
    #: ⭐ L5 -- the MEASURING switch for worked examples. Honoured for an admin only
    #: (`worked_examples.enabled`); from anyone else it is ignored, never an error.
    examples: Optional[bool] = None
    # ⭐ P2X (owner decision 1). OPTIONAL, OPAQUE, CLIENT-GENERATED: keys the
    # per-conversation cost aggregate in `definition_conversation`. Typed `Any`
    # on purpose -- a malformed id is IGNORED by the service, never a 422, so
    # older clients (which omit it) and odd ones keep working unchanged.
    conversationId: Optional[Any] = None
    #: SLICE 2 — the chart the member is on: ``{sym, tf}`` only, for the
    #: deterministic pre-flight (another symbol / timeframe). Strings, bounded.
    chart: Optional[dict] = None
    #: ⭐ 2026-11-17 — the browser refused the patch this door offered for this same turn:
    #: ``{envelope, errors}``, the patch and the browser engine's own words. Untrusted and
    #: optional; `definition_conversation.browser_refusal` decides whether it is used, and a
    #: malformed one is ignored (an ordinary turn), never a 422.
    browser_refusal: Optional[Any] = None
    #: ⭐ 2026-11-18 — what this build of the browser accepts beyond the first contract
    #: (``["note.by"]``). Optional and untrusted: an older tab omits it and gets the answer it
    #: always got; anything that is not a list of known words is ignored, never a 422.
    accepts: Optional[Any] = None
    #: ⭐ 2026-11-18 — the ids of UCT's own indicators this browser can add to the chart
    #: right now (its registry and the live server decide). Optional and untrusted: only a browser
    #: that also accepts an "offer" is ever offered one, and only for an id it listed here.
    addable: Optional[Any] = None
    #: ⭐ 2026-11-18 — the browser's own engine refused a SCRIPT this door offered for this same
    #: request: ``{pine, errors, round}``, the script and the engine's own words. Untrusted and
    #: optional; `script_conversation.script_refusal` decides whether it is used.
    script_refusal: Optional[Any] = None
    #: (2026-12-12) "Make this a separate indicator instead": the same words again, settled as a new indicator
    as_new: bool = False
    #: ⭐⭐ G1 (2026-11-29) -- a picture of a chart sent with this turn: ``{media_type, data}`` (base64). Untrusted and
    #: optional; `definition_conversation.picture_of` checks it against the picture reader's own switch and file rules,
    #: and refuses a bad one by name, never a 422.
    image: Optional[Any] = None
    #: ⭐⭐ G5/G6 (2026-11-30) -- ``{term id: "house"}``: read that term as UCT's own definition, not the member's saved
    #: number for it (a flip the member pressed). Untrusted and optional; `house_terms.clean_readings` keeps only that.
    readings: Optional[Any] = None
    #: ⭐⭐ (2026-12-02) -- the WORKING SCRIPT a follow-up changes: ``{lane: "pine"|"js", source, name}``, the script
    #: answer this conversation last gave or a saved script indicator opened to be changed. Untrusted and optional;
    #: `definition_conversation.carried_script` decides whether it is used (a malformed one is ignored, never a 422).
    script: Optional[Any] = None
    #: ⭐⭐ (2026-12-08) -- the WHOLE working formula an edit changes (the view is compact), so the door can run the
    #: patched definition on the chart's bars like a new build. Untrusted and optional; `door_self_verify.working_of`
    #: keeps it only when it is a definition within ``WORKING_MAX_CHARS`` (else the edit is not checked), never a 422.
    working: Optional[Any] = None
    #: ⭐⭐ (2026-12-10) -- the house gallery entry the library's "Open in Create Indicator" placed in the box (its id).
    #: Untrusted and optional: `house_gallery_builds.answer` serves that entry's verified build only for an APPROVED
    #: entry whose prompt is sent unedited on a fresh conversation, and only while it passes self-verify; else ignored.
    gallery_id: Optional[Any] = None
    #: (2026-12-12) every turn runs in the API's fast mode by default (`door_speed`, off switch `DOOR_FAST=off`);
    #: "normal" asks for normal speed for this turn. Anything else is ignored, never an error.
    speed: Optional[Any] = None


def require_create_indicator_access(user: dict = Depends(require_paid)) -> dict:
    """⛔⛔ THE LOCK on `/converse` (the browser flag and the dock are doors).

    Allowed: an ADMIN (the existing `auth_middleware.require_admin` rule -- the dark
    owner review), OR a member the CONTROLLED ROLLOUT has released it to:
    `rollout_gate.create_indicator_enabled_for` -- the `CREATE_INDICATOR_COHORT_ENABLED`
    flag read FIRST and per call, then an admin-written `create-indicator` cohort
    `user_tags` row. Nothing a member can write (preferences, localStorage, a
    request body) grants it. Everyone else: 403 exactly as before. A free user still
    gets the router's 402 first. No second entitlement system: the cohort store is
    `api/services/rollout.py`, operated with `tools/rollout_cohort.py`."""
    if user.get("role") == "admin":
        return user
    from api.services import rollout_gate
    if rollout_gate.create_indicator_enabled_for(user.get("id")):
        return user
    return require_admin(user)      # the established 403 "Admin access required"


#: The P2 name, kept as the SAME function object so every existing override and
#: rail (``tests/test_p2x_truth_converse.py`` lifts it by name) keeps meaning one door.
require_admin_dark_rollout = require_create_indicator_access


@router.post("/converse")
def converse_definition(body: ConverseIn, user: dict = Depends(require_paid),
                        _dark: dict = Depends(require_admin_dark_rollout)):
    """THE CONVERSATIONAL AI DOOR. One member turn + the compact view in, ONE
    structured patch envelope out (`uct.authoring.patch/1`) — or a refusal.

    ⛔ IT STORES NOTHING AND APPLIES NOTHING. The envelope is returned verbatim;
    the client engine applies it atomically and the ordinary `POST ""` /
    `PUT /{def_id}` doors do any writing, through the same validation as every
    other save. A refusal is a 200 with `ok: False` and NO envelope.

    ⭐ THE SAME BUDGET AS `/propose`, NOT A SECOND ONE: it is charged against the
    SAME per-member hourly window (`_charge_propose`) before anything else runs,
    and the service spends from the concierge's per-member daily ledger and the
    global member budget, checked before every model call.
    """
    _charge_propose(str(user["id"]))
    return _converse_answer(body, user)


def _converse_answer(body: ConverseIn, user: dict) -> dict:
    """One turn, charged already: the answer `/converse` returns (and the stream door's final event carries)."""
    from api.services import definition_conversation, door_speed
    # ⭐ (2026-12-12) fast mode for every member's turn, held to the member's own allowance (`door_speed.fits`)
    room = door_speed.member(user.get("id"), definition_conversation.conversation_cap_usd(admin=(user.get("role") == "admin")))
    fast = door_speed.begin(door_speed.wanted(body.speed), room)
    try:
        return _converse_turn(body, user)
    finally:
        door_speed.end(fast)


#: (2026-12-25) the stream door's headers: as `/api/ai-search/stream` and the UCT Agent stream send them (proxies must not
#: hold the body), and its idle line, so an edge never reads a long self-check as a dead connection
_TURN_STREAM_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
TURN_STREAM_KEEPALIVE_S = 10.0


def _event_line(event: dict) -> str:
    """One server-sent event: the JSON as FastAPI writes a response body (`JSONResponse.render`), on one `data:` line."""
    return "data: " + json.dumps(event, ensure_ascii=False, allow_nan=False, indent=None, separators=(",", ":")) + "\n\n"


@router.post("/converse/stream")
async def converse_definition_stream(body: ConverseIn, user: dict = Depends(require_paid),
                                     _dark: dict = Depends(require_admin_dark_rollout)):
    """(2026-12-25, speed census) `/converse`, SAID AS IT GOES: the same turn, the same lock, the same hourly window (charged
    once, here, before anything runs: a 429 is a 429 before the stream opens), the same one answer.

    A ``text/event-stream`` of `door_turn_events`: ``stage`` events, at most one ``program_ready`` per program, then ONE
    ``{"event": "result", "body": <exactly the body /converse returns>}`` (or ``{"event": "error", "status", "detail"}``
    where `/converse` would have answered with that error status), and the stream ends. A ``: keep-alive`` comment every
    `TURN_STREAM_KEEPALIVE_S` while nothing is said.

    ⛔ IT STORES NOTHING EITHER, and nothing is charged or recorded twice: the one turn runs once, on its own thread, whether
    or not the member is still reading (as `/converse` runs on after a closed tab). DOOR_TURN_STREAM=off: answered as
    `/converse` answers, one JSON body and no event (the browser reads either)."""
    _charge_propose(str(user["id"]))
    from api.services import door_turn_events
    if not door_turn_events.enabled():
        from starlette.concurrency import run_in_threadpool
        return await run_in_threadpool(_converse_answer, body, user)
    from fastapi.responses import StreamingResponse
    return StreamingResponse(_converse_events(body, user), media_type="text/event-stream", headers=_TURN_STREAM_HEADERS)


async def _converse_events(body: ConverseIn, user: dict):
    import asyncio
    import contextvars
    from fastapi.encoders import jsonable_encoder
    from api.services import door_turn_events as ev
    loop = asyncio.get_running_loop()
    queue: "asyncio.Queue[str]" = asyncio.Queue()

    def put(line: str) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, line)

    heard = ev.Listener(lambda event: put(_event_line(event)))
    context = contextvars.copy_context()           # the request's own context, as a sync route's thread gets it

    def work() -> None:
        token = ev.listen(heard)
        try:
            final = _event_line({"event": ev.RESULT_EVENT, "body": jsonable_encoder(_converse_answer(body, user))})
        except HTTPException as exc:
            final = _event_line({"event": ev.ERROR_EVENT, "status": exc.status_code,
                                 "detail": exc.detail if isinstance(exc.detail, str) else None})
        except Exception:                          # noqa: BLE001 -- `/converse` would have answered 500
            _log.exception("[converse:stream] the turn raised")
            final = _event_line({"event": ev.ERROR_EVENT, "status": 500, "detail": None})
        finally:
            heard.close()                          # nothing is said after the answer
            ev.unlisten(token)
        try:
            put(final)
        except RuntimeError:                       # the server is shutting down: nobody is reading
            pass

    threading.Thread(target=context.run, args=(work,), name="converse-stream", daemon=True).start()
    yield ": open\n\n"
    while True:
        try:
            line = await asyncio.wait_for(queue.get(), timeout=TURN_STREAM_KEEPALIVE_S)
        except asyncio.TimeoutError:
            yield ": keep-alive\n\n"
            continue
        yield line
        if line.startswith('data: {"event":"result"') or line.startswith('data: {"event":"error"'):
            return


@router.post("/open-paste")
def open_paste_definition(body: ConverseIn, user: dict = Depends(require_paid),
                          _dark: dict = Depends(require_admin_dark_rollout)):
    """⭐⭐ (2026-12-20, owner's ruling) A BARE PASTED SCRIPT, OPENED WITH NO MODEL CALL (`paste_open.open_paste`).

    The browser sends the same turn here when `/converse` answered 428 (AI features off): Pine, a UCT JavaScript
    program or a Deepvue program pasted with no words of the member's own comes back as written, in the converse
    answer's shape. Anything else is `ok: False` (gate `paste:needs-agent`) and the browser says AI features are off.
    ⛔ NOT on the consent list (`ai_consent.GUARDED`) BECAUSE NOTHING IT RUNS CALLS A MODEL; the same access and the
    same hourly window as `/converse`. Stores nothing."""
    _charge_propose(str(user["id"]))
    from api.services import paste_open
    answer = paste_open.open_paste(body.message, view=body.view, accepts=body.accepts)
    return answer if answer is not None else paste_open.refused()


def _converse_turn(body: ConverseIn, user: dict) -> dict:
    from api.services import definition_conversation, indicator_memory
    # ⭐ P2X owner decision 1: an ADMIN (the `require_admin` rule, role ==
    # 'admin') gets the conversation's admin allowance
    # (`definition_conversation.conversation_cap_usd`). Every other bound --
    # the hourly window above, the per-turn call and op caps, the size caps and
    # the global member budget -- is the same for everyone.
    chart = body.chart if isinstance(body.chart, dict) else {}
    chart = {k: chart[k][:24] for k in ("sym", "tf") if isinstance(chart.get(k), str)}
    import time as _time
    _started = _time.monotonic()
    # ⭐⭐ (2026-12-10) a house gallery entry opened from the library gets its KNOWN-GOOD build, not a fresh model sample
    from api.services import house_gallery_builds
    verified = house_gallery_builds.answer(body.gallery_id, body.message, view=body.view, script=body.script,
                                           chart=chart, accepts=body.accepts, admin=(user.get("role") == "admin"))
    if verified is not None:
        return verified
    result = definition_conversation.converse(
        body.message, user_id=user["id"], view=body.view,
        authoring=body.authoring, snippets=body.snippets, chart=chart,
        admin=(user.get("role") == "admin"), conversation_id=body.conversationId,
        examples=body.examples is True, browser_refusal=body.browser_refusal,
        accepts=body.accepts, addable=body.addable, script_refusal=body.script_refusal, image=body.image,
        readings=body.readings, script=body.script, working=body.working, as_new=body.as_new, earlier=body.earlier,
        # ⭐ what THIS member chose when the door asked before (their own account row, no one else's)
        memory=indicator_memory.Memory(user["id"]),
        # ⭐ and what they USUALLY use, read from their own saved indicators only when the door asks
        saved=svc.list_for_user)
    # ⭐ E2 -- the demand loop: a refusal, question, stand-in or failed build is one row (never raises)
    from api.services import indicator_demand
    indicator_demand.record_turn(user, body.message, result, chart)
    # ⭐ LEARNING LOOP P1 -- the wider trouble net (refusal, transport, empty build, browser refusal, re-edit, "that's
    # wrong", slow turn): one row per kind, scrubbed, keyed by hash (never raises)
    indicator_demand.record_trouble_turn(user, body.message, result,
                                         latency_ms=int((_time.monotonic() - _started) * 1000),
                                         conversation_id=body.conversationId, browser_refusal=body.browser_refusal,
                                         script_refusal=body.script_refusal, chart=chart,
                                         # ⭐ LEARNING LOOP P2 -- a build right after a build: its closed DIFF, and the
                                         # member's preference once they repeat it (said on this reply)
                                         view=body.view, memory=indicator_memory.Memory(user["id"]))
    from api.services import door_look           # (2027-01-02) is the browser to take a picture of what it draws?
    return door_look.offered(result, body.message)


class LookIn(BaseModel):
    """The picture of the member's chart once the program they asked for is drawn on it (`door_look`)."""
    model_config = ConfigDict(extra="forbid")
    image: Dict[str, Any]
    message: str = Field(max_length=8000)
    reply: str = Field(default="", max_length=8000)
    source: str = Field(max_length=120_000)
    turns: list = Field(default_factory=list, max_length=12)
    chart: Optional[dict] = None
    #: a change of an indicator that was already there: how the rest of it looks is left as the member has it
    follow_up: bool = False
    #: what the chart says it could not give the program (`jsInspection.readNotesOf`)
    missing: list = Field(default_factory=list, max_length=8)
    #: the faults a repair was for: this is the look at the repaired chart
    after: Optional[list] = None


@router.post("/look")
def look_at_chart(body: LookIn, user: dict = Depends(require_paid), _dark: dict = Depends(require_admin_dark_rollout)):
    """(2027-01-02) THE LOOK: is what the member asked for on the chart, and does it read as the reply says? One question of
    one picture. Nothing is stored but the kind of a fault; the repair, if any, is the browser's next `/converse`."""
    from api.services import door_look
    return door_look.answer(user["id"], body.model_dump())


def _saved_or_none(user_id: Any):
    """This member's own saved indicators for the Settings card's "usual" lines, or None when the
    store cannot be read (the card then shows no such line; nothing else about it changes)."""
    try:
        return svc.list_for_user(user_id)
    except Exception:                              # noqa: BLE001
        return None


class AssistantMemoryIn(BaseModel):
    """One remembered choice the member sets themselves: a question's id and one of that
    question's own values (a choice id, or a whole number for a length)."""
    question: str = Field(..., min_length=1, max_length=32)
    value: Union[int, float, str] = Field(...)


@router.get("/assistant-memory")
def assistant_memory(user: dict = Depends(require_paid),
                     _dark: dict = Depends(require_admin_dark_rollout)):
    """WHAT CREATE INDICATOR REMEMBERS about this member (their own account row, no one else's):
    every question it can remember an answer to, and their answer where they have one."""
    from api.services import definition_conversation, indicator_memory
    return definition_conversation.memory_view(indicator_memory.Memory(user["id"]), _saved_or_none(user["id"]))


@router.put("/assistant-memory")
def set_assistant_memory(body: AssistantMemoryIn, user: dict = Depends(require_paid),
                         _dark: dict = Depends(require_admin_dark_rollout)):
    """The member changes a remembered choice. The value must be one of that question's own
    (checked against the registry); anything else is refused and nothing is written."""
    from api.services import definition_conversation, indicator_memory
    memory = indicator_memory.Memory(user["id"])
    if not definition_conversation.set_memory(memory, body.question, body.value):
        raise HTTPException(status_code=400, detail="That is not one of this question's choices.")
    return definition_conversation.memory_view(memory, _saved_or_none(user["id"]))


@router.delete("/assistant-memory")
def forget_assistant_memory(question: Optional[str] = Query(None, max_length=32),
                            user: dict = Depends(require_paid),
                            _dark: dict = Depends(require_admin_dark_rollout)):
    """Forget one remembered choice (`?question=`), or everything (no parameter): the row is
    removed and nothing else holds a copy."""
    from api.services import definition_conversation, indicator_memory
    memory = indicator_memory.Memory(user["id"])
    definition_conversation.forget_memory(memory, question)
    return definition_conversation.memory_view(memory, _saved_or_none(user["id"]))


@router.get("/library")
def public_library(limit: int = 24, after: Optional[int] = None,
                   user: dict = Depends(require_paid)):
    """Every definition its owner asked to be listed, newest first.

    ⛔⛔ DECLARED BEFORE `/{def_id}`, AND THAT ORDERING IS LOAD-BEARING. FastAPI
    answers on first match, so with the wildcard first this route would be read as
    a definition whose id is the literal string "library" — a 404 on a path that
    exists. The same trap the breadth live-drill route documents one directory
    over, and the reason `test_the_library_route_is_not_shadowed` exists.

    ⭐ E5: the first page also carries `house`, UCT's starter gallery, ONLY the entries
    the owner approved one by one (`house_gallery.approved_entries`).
    """
    from api.services import house_gallery
    return house_gallery.with_house(svc.public_library(limit=limit, after=after), after)


class _ColumnsBody(BaseModel):
    """G11's request. ⛔ A MALFORMED REQUEST IS REFUSED BY NAME (422 naming the field), never answered: with both fields
    defaulted and unknown fields ignored, ``{"keys": [...], "symbols": [...]}`` was a 200 whose every column had EMPTY
    cells, an answer that reads as "no data" (live check 2026-11-30). Both fields are required and non-empty; any
    other field is refused."""
    model_config = ConfigDict(extra="forbid")
    keys: list[str] = Field(min_length=0, max_length=64)
    syms: list[str] = Field(min_length=1, max_length=2000)
    #: ⭐ (2026-12-12, plan item 4) {column key: the member's settings for that indicator}, as the chart holds them
    settings: Optional[Dict[str, Dict[str, Any]]] = None
    #: condition columns: [{key, def_id, output, test, params}] (`indicator_scan`'s rule), yes/no per row
    conditions: Optional[list[Dict[str, Any]]] = Field(default=None, max_length=8)


@router.get("/columns/catalog")
def indicator_column_catalog(user: dict = Depends(require_paid)):
    """G11: the indicator columns a watchlist or screener table may add (the member's own outputs, UCT's house
    indicators). Declared before `/{def_id}` for the reason `/library` is."""
    from api.services import indicator_columns, indicator_tables
    # (2026-12-28) `tables`: the member's JavaScript indicators whose program can draw a table (`indicator_tables`)
    return {"columns": indicator_columns.catalog_for(user["id"]), "tables": indicator_tables.catalog_for(user["id"])}


@router.post("/columns")
def indicator_columns_values(body: _ColumnsBody, user: dict = Depends(require_paid)):
    """G11: each asked column's cell per symbol: the value (or yes/no) on the newest closed daily bar, or the
    refusal by name (`indicator_columns.REASONS`). Computed on the server lane, never a second engine."""
    from api.services import indicator_columns
    if not body.keys and not body.conditions:
        raise HTTPException(status_code=422, detail="ask for at least one column: `keys` or `conditions`")
    return {"columns": indicator_columns.columns_for(user["id"], body.keys, body.syms, settings=body.settings,
                                                     conditions=body.conditions)}


class _TableBody(BaseModel):
    """One saved JavaScript indicator's table for one symbol. Both are required; an unknown field is a 422."""
    model_config = ConfigDict(extra="forbid")
    def_id: str = Field(min_length=1, max_length=64)
    sym: str = Field(min_length=1, max_length=32)
    #: (2026-12-29) the member's settings for it on their board; none is the indicator's own defaults
    params: Optional[Dict[str, Any]] = None


@router.post("/tables")
def indicator_table_values(body: _TableBody, user: dict = Depends(require_paid)):
    """(2026-12-28) The tables one of the member's own JavaScript indicators draws for a symbol, on its newest closed
    daily bar, or the refusal by name. Run by the server's script lane, never a second engine. Declared before
    `/{def_id}` for the reason `/library` is."""
    from api.services import indicator_tables
    return indicator_tables.table_for(user["id"], body.def_id, body.sym, params=body.params or None)


# ─── ⭐⭐ (2026-12-12, plan item 4) A MEMBER'S INDICATOR AS A SCAN CONDITION ────────────────────────────────────
# Declared before `/{def_id}` for the reason `/library` is. The rule and its refusals: `indicator_scan`; the nightly
# whole-universe list: `indicator_scan_store`; the on-demand run (a job on one worker thread): `indicator_scan_run`.

class _ScanConditionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    def_id: str
    output: str
    test: Dict[str, Any]
    params: Optional[Dict[str, Any]] = None
    name: Optional[str] = Field(default=None, max_length=80)


class _SavedConditionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    output: str
    test: Dict[str, Any]


class _ScanSaveBody(BaseModel):
    """One condition (``output`` + ``test``) or several (``conditions`` joined by ``op``), never both."""
    model_config = ConfigDict(extra="forbid")
    def_id: str
    output: Optional[str] = None
    test: Optional[Dict[str, Any]] = None
    params: Optional[Dict[str, Any]] = None
    name: Optional[str] = Field(default=None, max_length=80)
    #: ⭐ (2026-12-12 follow-up) several conditions on this indicator, joined by AND / OR (`indicator_scan.combine`)
    conditions: Optional[list[_SavedConditionBody]] = Field(default=None, min_length=1, max_length=4)
    op: Optional[str] = None


class _ScanRunBody(_ScanConditionBody):
    symbols: Optional[list[str]] = None
    list_id: Optional[str] = None


@router.get("/scans")
def indicator_scans_list(user: dict = Depends(require_paid)):
    """The member's saved indicator scans, each with its newest nightly list (hits, coverage, refusals by name)."""
    from api.services import indicator_scan_store as store
    return {"scans": store.scans_for(user["id"])}


@router.post("/scans")
def indicator_scans_save(body: _ScanSaveBody, user: dict = Depends(require_paid)):
    """Save a scan on one of the member's indicators at their settings (one condition, or several joined by AND / OR);
    run over the universe nightly. 400 naming the gate when a rule cannot be answered as the chart would answer it."""
    from api.services import indicator_scan_store as store
    if body.conditions and (body.output is not None or body.test is not None):
        raise HTTPException(status_code=422, detail="send `output` + `test` OR `conditions`, not both")
    if not body.conditions and (not body.output or body.test is None):
        raise HTTPException(status_code=422, detail="a scan needs `output` + `test`, or `conditions`")
    conds = [c.model_dump() for c in body.conditions] if body.conditions else None
    try:
        return {"scan": store.save(user["id"], body.def_id, body.output, body.test, params=body.params,
                                   name=body.name, conditions=conds, op=body.op)}
    except store.SaveRefused as exc:
        raise HTTPException(status_code=404 if exc.gate == "not-found" else 400,
                            detail={"gate": exc.gate, "why": exc.sentence})


@router.delete("/scans/{scan_id}")
def indicator_scans_delete(scan_id: str, user: dict = Depends(require_paid)):
    from api.services import indicator_scan_store as store
    if not store.delete(user["id"], scan_id):
        raise HTTPException(status_code=404, detail="no such scan")
    return {"deleted": scan_id}


@router.post("/scans/run", status_code=202)
def indicator_scans_run(body: _ScanRunBody, user: dict = Depends(require_paid)):
    """Run a scan condition now over named symbols or one of the member's lists (capped): a JOB, computed on one
    worker thread, never here. Poll `GET /scans/run/{job}`."""
    from api.services import indicator_scan_run as runner
    try:
        job = runner.submit(user["id"], body.def_id, body.output, body.test, params=body.params,
                            symbols=body.symbols, list_id=body.list_id)
    except runner.RunRefused as exc:
        code = 404 if exc.gate == "not-found" else (429 if exc.gate == "busy" else 400)
        raise HTTPException(status_code=code, detail={"gate": exc.gate, "why": exc.sentence})
    return {"job": job}


@router.get("/scans/run/{job_id}")
def indicator_scans_job(job_id: str, user: dict = Depends(require_paid)):
    from api.services import indicator_scan_run as runner
    try:
        return runner.status(job_id, user["id"])
    except runner.JobNotFound:
        raise HTTPException(status_code=404, detail="no such job")


class _ComposeBody(BaseModel):
    source: str = Field(..., description="the source output, `u_<12 hex>.<plotKey>`")
    wrap: str = "none"
    length: Optional[int] = None


@router.post("/compose")
def compose_definition(body: _ComposeBody, user: dict = Depends(require_paid),
                       limits: Limits = Depends(limits_dependency)):
    """H4: a NEW indicator built on one of the member's saved indicators' outputs, pinned to its newest version
    (`definition_uses`). 400 with the reason by name when the source cannot be used."""
    from api.services import definition_uses
    def_id, _, output = str(body.source).partition(".")
    try:
        svc._check_def_id(def_id)
        return definition_uses.compose(user["id"], def_id, output, body.wrap, body.length,
                                       save=lambda u, d, doc, **kw: svc.save(u, d, doc, limits,
                                                                             role=user.get("role"), **kw))
    except ValueError as exc:     # UseRefused is a ValueError; so is every save gate's refusal
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class _UsesResolveBody(BaseModel):
    uses: list = Field(default_factory=list, description="the program's declared uses: [{alias, name, output?}]")


@router.get("/uses/usable")
def usable_program_uses(user: dict = Depends(require_paid)):
    """(2026-12-29) The caller's own saved indicators, each with whether a program can use it and, when not, the
    check's own sentence (`definition_uses.usable_for_script`): the Code tab's "Your saved indicators" list."""
    from api.services import definition_uses
    return {"indicators": definition_uses.usable_for_script(user["id"])}


@router.post("/uses/resolve")
def resolve_program_uses(body: _UsesResolveBody, user: dict = Depends(require_paid)):
    """(2026-12-29) The saved indicators a JavaScript program declares (``uses: [...]``), each as a pinned copy of the
    member's own saved indicator (`definition_uses.resolve_for_script`). Nothing is saved. A name that cannot be used
    is answered in ``refused`` with its sentence, never as an error."""
    from api.services import definition_uses
    return definition_uses.resolve_for_script(user["id"], body.uses)


class _TakedownBody(BaseModel):
    reason: str


@router.post("/library/{token}/takedown")
def take_down_listing(token: str, body: _TakedownBody, user: dict = Depends(require_paid)):
    """ADMIN ONLY. Take a library entry down; its owner cannot list it again until it is
    lifted. Their copy, their link and every installed copy are untouched. Declared
    before `/{def_id}` for the same reason `/library` is."""
    require_admin(user)
    try:
        out = svc.take_down(token, body.reason, down=True)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if out is None:
        raise HTTPException(status_code=404, detail="Not found")
    _log.info("[library] takedown token=%s reason=%s by=%s", token[:12], body.reason, user.get("id"))
    return out


@router.delete("/library/{token}/takedown")
def lift_listing_takedown(token: str, user: dict = Depends(require_paid)):
    """ADMIN ONLY. Lift a takedown: the entry shows again if its owner still has it listed."""
    require_admin(user)
    out = svc.take_down(token, "other", down=False)
    if out is None:
        raise HTTPException(status_code=404, detail="Not found")
    _log.info("[library] takedown lifted token=%s by=%s", token[:12], user.get("id"))
    return out


@router.get("/capability-worker")
def capability_worker(user: dict = Depends(require_paid)):
    """U5 (review L6): the capability detector process, for the operator before and after
    arming `PINE_CAPABILITY_DETECTOR_WORKER`: enabled, alive, ready, pid, quarantine size and
    the call counters. ADMIN ONLY. Reads state; starts nothing."""
    require_admin(user)
    from api.services import pine_capability_worker
    return pine_capability_worker.status()


@router.get("/runtime-kill")
def runtime_kill(user: dict = Depends(require_paid)):
    """RT1 — the runtime lane's per-script kill list and whether the store takes
    runtime documents, for the member door's PREVIEW (`engine/runtimeKill.js`).

    ⛔ DECLARED BEFORE `/{def_id}`, or that route would read `runtime-kill` as an
    id. Read per request from the env (`PINE_RUNTIME_KILL_LIST`,
    `PINE_RUNTIME_SAVE_ENABLED`), so changing either needs no deploy.
    """
    # (2026-12-10) the payload is `runtime_definitions.lists_payload`, which the door's self-check sends the bundle too
    return runtime_definitions.lists_payload()


@router.post("/runtime-admission")
def runtime_admission(body: Any = Body(None), user: dict = Depends(require_paid)):
    """WS-I Part 2 -- ``{sha256, admitted, missing}``: may the runtime lane draw THIS script by
    capability (`runtime_definitions.runtime_admission`)? The member door latches the answer per
    source hash (`engine/runtimeKill.js`), beside the kill list it reads from `/runtime-kill`.

    ⛔ STORES NOTHING AND NEVER LOGS THE SOURCE (not in a sentence, not in a 4xx detail).
    ⛔ At most `RUNTIME_MAX_DEFINITION_BYTES` (128 KiB, UTF-8): the runtime document's own cap.
    ⛔ DECLARED BEFORE `/{def_id}`, beside `/runtime-kill`, though no `POST /{def_id}` exists
    to shadow it today.
    ⛔ The body is taken as ANY JSON and checked here, never by a pydantic model: a model's 422
    echoes the offending value (a script, or a non-object body) back in its detail.
    ⛔ RATE-LIMITED per member (`RUNTIME_ADMISSION_MAX_PER_MINUTE`), charged before any work."""
    _charge_runtime_admission(str(user["id"]))
    source = body.get("source") if isinstance(body, dict) else None
    if not isinstance(source, str) or not source.strip():
        raise HTTPException(status_code=400, detail="source: the Pine script to ask about, "
                                                    "a non-empty string")
    if len(source.encode("utf-8")) > runtime_definitions.RUNTIME_MAX_DEFINITION_BYTES:
        raise HTTPException(status_code=413, detail=(
            "source: longer than the runtime lane's "
            f"{runtime_definitions.RUNTIME_MAX_DEFINITION_BYTES // 1024} KiB cap, so it is not "
            "asked about"))
    return runtime_definitions.runtime_admission(source, member=user["id"])


@router.get("/script-lane")
def script_lane(user: dict = Depends(require_paid), _dark: dict = Depends(require_admin_dark_rollout)):
    """(review of #3762, L11) ``{open}``: is changing a script BY ASKING open to this account on this server (the
    switch, the account and the Pine writer: `script_conversation.server_open`)? The studio reads it once, so a member
    whose lane is closed is told so beside the composer before asking, instead of being refused turn after turn.
    ⛔ DECLARED BEFORE `/{def_id}`. Reads the env per request; stores nothing, calls no model."""
    from api.services import script_conversation as sc
    return {"open": sc.server_open(user.get("role") == "admin")}


@router.get("/{def_id}")
def get_definition(def_id: str,
                   version: Optional[int] = Query(None, ge=1),
                   user: dict = Depends(require_paid),
                   graph: bool = _GRAPH_PARAM,
                   source: bool = Query(False, description="include the stored Pine script")):
    try:
        row = svc.get(user["id"], def_id, version, with_source=source)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if row is None:
        raise HTTPException(status_code=404, detail="Not found")
    row = svc.served_row(row)
    row = runtime_definitions.stamp_served(row)
    row = dict(row, repaint_notice=relint.member_notice(row))
    notice = recheck.notice_for_row(recheck.notices_for(user["id"]), row)
    if notice is not None:
        row = dict(row, recheck=notice)
    row = _with_uses(user["id"], row)
    row = _served_lines(user["id"], row)
    return svc.compact_row(row) if graph else row


@router.post("/{def_id}/recheck/seen")
def dismiss_recheck(def_id: str, user: dict = Depends(require_paid)):
    """H8: the member has read the nightly re-check's change notices on this definition; they stop showing (the
    change rows stay, marked seen)."""
    try:
        svc._check_def_id(def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"seen": recheck.mark_seen(user["id"], def_id)}


class _FindMoreBody(BaseModel):
    output: str = Field(..., min_length=1, max_length=64, pattern=r"^[A-Za-z][A-Za-z0-9_]*$")
    on: bool = True


@router.get("/{def_id}/find-more")
def find_more_panel(def_id: str, user: dict = Depends(require_paid)):
    """G15: the indicator panel's "find more like this": which outputs may be marked (and are), and each marked
    signal's newest nightly list (the symbols it fired on at the last closed session; the skipped ones by reason)."""
    from api.services import definition_find_more as fm
    try:
        svc._check_def_id(def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return fm.panel_for(user["id"], def_id)


@router.post("/{def_id}/find-more")
def find_more_mark(def_id: str, body: _FindMoreBody, user: dict = Depends(require_paid)):
    """G15: the member marks (``on``) or unmarks one signal of their own indicator "find more like this". A mark the
    server will not run is refused by name (409, ``{reason, why}``), never accepted and then silently skipped."""
    from api.services import definition_find_more as fm
    try:
        svc._check_def_id(def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not body.on:
        fm.unmark(user["id"], def_id, body.output)
        return fm.panel_for(user["id"], def_id)
    try:
        fm.mark(user["id"], def_id, body.output)
    except fm.Refused as exc:
        raise HTTPException(status_code=409, detail={"reason": exc.reason, "why": exc.sentence}) from exc
    return fm.panel_for(user["id"], def_id)


class _UsesUpdateBody(BaseModel):
    source: Optional[str] = None


@router.post("/{def_id}/uses/update")
def update_uses(def_id: str, body: _UsesUpdateBody = Body(default_factory=_UsesUpdateBody),
                user: dict = Depends(require_paid), limits: Limits = Depends(limits_dependency)):
    """H4: the MEMBER asked to move this indicator's pinned copies to their sources' newest versions (every changed
    one, or `source`'s). Saves a new version; never applied without this request."""
    from api.services import definition_uses
    try:
        svc._check_def_id(def_id)
        row = definition_uses.update(user["id"], def_id, body.source,
                                     save=lambda u, d, doc, **kw: svc.save(u, d, doc, limits,
                                                                           role=user.get("role"), **kw))
    except svc.SaveConflict as exc:
        return JSONResponse(status_code=409, content={"detail": str(exc), "conflict": exc.as_dict()})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return dict(row, uses=definition_uses.status_for(user["id"], row))


@router.put("/{def_id}")
def save_definition(def_id: str, body: DefinitionIn,
                    user: dict = Depends(require_paid),
                    limits: Limits = Depends(limits_dependency)):
    """An EDIT. A maths change bumps `rev` and force-migrates every binding.

    ⚠️ IT CARRIES THE TOOLKIT TOO, AND THE REASON IS THE RESURRECT. An edit of a
    live definition never touches the count cap; saving over a TOMBSTONE makes a
    definition live that is not live now, which is exactly the case
    `user_definitions.save` checks. A PUT without the toolkit would be the way to
    stand at a hundred definitions on a plan that sells fifty.

    ⭐ AND AS OF THIS COMMIT IT HAS A PRODUCT CALLER. `BuilderSheet` opens a saved
    formula, and its Save button routes here through the SAME document builder,
    the SAME `validateUserDefinitions` door and the SAME `installUserDefinitions`
    that a create goes through — one write path, not two. Until now this route
    existed in shape only, which is why `compute.rev` in every stored blob had
    stayed `1` since Phase D shipped: nothing in the product could move it.

    ⛔ AN EDIT REQUIRES SOMETHING TO EDIT — 404, NOT AN UPSERT. `save()` is happy
    to append version 1 at any id in the caller's own namespace, so this route
    used to let a client CHOOSE its definition ids by PUTting one that did not
    exist. That is exactly the property `create_definition` refuses ("THE SERVER
    MINTS THE ID"), arriving one route over, and it makes a typo'd id a silent
    second definition rather than a 404. `history()` is read rather than `get()`
    so a RESURRECT still works: a tombstoned definition has versions, and saving
    over it is an edit that brings it back.
    """
    try:
        exists = bool(svc.history(user["id"], def_id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not exists:
        raise HTTPException(status_code=404, detail="Not found")
    definition = dict(body.definition or {})
    definition["id"] = def_id
    return _save_or_400(user["id"], def_id, definition, limits,
                        import_id=body.import_id, source_dialect=body.source_dialect,
                        role=user.get("role"),
                        repaint_acknowledged=body.repaint_acknowledged,
                        expected_version=body.base_version,
                        pine_source=body.pine_source,
                        reason=body.save_reason)


@router.post("/{def_id}/engine-status")
def record_engine_status(def_id: str, body: EngineStatusIn,
                         user: dict = Depends(require_paid)):
    """⭐⭐ SAVED-SCRIPT AUTO-UPGRADE — a browser running a newer script engine
    records what it learned about the LIVE version of the caller's own script
    document: `refused` (today's translation refuses it — alerts, scans and
    backtests then withhold it by name) or `write-failed` (its upgrade could not be
    written back — no browser re-translates it again; the member is offered the
    Builder). Append-only; the document is never touched. 404 for a definition that
    is not the caller's or not live, 409 for a version that is no longer live."""
    try:
        return svc.record_engine_status(user["id"], def_id, version=body.version,
                                        engine=body.engine, status=body.status,
                                        reason=body.reason)
    except svc.SaveConflict as exc:
        return JSONResponse(status_code=409,
                            content={"detail": str(exc), "conflict": exc.as_dict()})
    except svc.ForkRefused as exc:
        raise HTTPException(status_code=404, detail="Not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{def_id}/status-headline")
def record_status_headline(def_id: str, body: StatusHeadlineIn,
                           user: dict = Depends(require_paid)):
    """⭐ STUDIO R4 (Indicators backlog 43) — the owner's browser records the headline its status
    panel shows for the LIVE version of the caller's own definition, with the engine that computed
    it. The share preview, the install answer and the library entry then carry it for the version a
    link pins (`svc.share_headlines`). Append-only; the document is never touched. 404 for a
    definition that is not the caller's or not live, 409 for a version that is no longer live."""
    try:
        return svc.record_status_headline(user["id"], def_id, version=body.version,
                                          engine=body.engine, headline=body.headline)
    except svc.SaveConflict as exc:
        return JSONResponse(status_code=409,
                            content={"detail": str(exc), "conflict": exc.as_dict()})
    except svc.ForkRefused as exc:
        raise HTTPException(status_code=404, detail="Not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/{def_id}/fork")
def fork_definition(def_id: str,
                    user: dict = Depends(require_paid),
                    limits: Limits = Depends(limits_dependency)):
    """⭐ PHASE 4 — DUPLICATE AS A NEW INDICATOR ("Create custom copy").

    A NEW, independent definition owned by the caller, copied from their OWN
    live definition `def_id` (`svc.fork`). The chart-instance Duplicate is a
    different act — a second instance of the SAME definition — and stays a
    client-side settings write. ⛔ Owner-scoped: another member's id, a deleted
    one, or a typo is a 404. It takes the toolkit, like `install_shared`: a copy
    makes a definition live, so the count cap applies."""
    try:
        return svc.fork(user["id"], def_id, limits=limits, role=user.get("role"))
    except svc.ForkRefused as exc:
        raise HTTPException(status_code=404, detail="Not found") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{def_id}")
def delete_definition(def_id: str, user: dict = Depends(require_paid)):
    try:
        removed = svc.soft_delete(user["id"], def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not removed:
        raise HTTPException(status_code=404, detail="Not found")
    return {"ok": True, "def_id": def_id}


# ═══ sharing ════════════════════════════════════════════════════════════════
#
# ⛔⛔ NOTHING HERE IS PUBLIC BY DEFAULT. Every route below is `require_paid` and
# scoped to `user["id"]` EXCEPT `resolve` and `install`, which take a token — and
# a token exists only because an owner minted one. There is no listing of shared
# definitions and no way to walk the token space (128 bits), so the only route to
# somebody else's work is a link they chose to send.


@router.post("/{def_id}/share")
def share_definition(def_id: str, user: dict = Depends(require_paid)):
    """Mint (or return) the share link for one of my definitions.

    ⭐ IDEMPOTENT. Pressing Share twice returns the SAME token, because the first
    one may already be in somebody's chat window and minting a replacement would
    break it while the button said success. Re-sharing after an edit moves the
    pinned version and leaves the link alone.
    """
    try:
        out = svc.share(user["id"], def_id)
    except svc.ShareRefused as exc:
        raise _share_http(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if out is None:
        raise HTTPException(status_code=404, detail="Not found")
    return out


@router.get("/{def_id}/share")
def share_state(def_id: str, user: dict = Depends(require_paid)):
    """Is this definition shared, and under what token? ⛔ READ-ONLY — a GET that
    minted a token would publish a definition because somebody opened a panel."""
    try:
        out = svc.share_status(user["id"], def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # ⭐ `includesSource` even with no link yet: the panel shows the sentence BEFORE the member
    # presses Create (`SharePanel.jsx`), so the disclosure precedes the share.
    return out or {"token": None, "includesSource": svc.includes_source(user["id"], def_id)}


@router.delete("/{def_id}/share")
def unshare_definition(def_id: str, user: dict = Depends(require_paid)):
    """Turn the link off. The token is tombstoned rather than deleted, so a
    recipient gets `revoked` — which explains their 404 — instead of
    `not-found`, which does not."""
    try:
        revoked = svc.unshare(user["id"], def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "def_id": def_id, "revoked": revoked}


@router.get("/{def_id}/history")
def definition_history(def_id: str, user: dict = Depends(require_paid),
                       graph: bool = _GRAPH_PARAM):
    """Every version of one of my definitions, oldest first, tombstones included.

    ⭐ THE STORE ALREADY KEPT THIS — every save appends a row rather than
    overwriting one, and `soft_delete` writes a tombstone version. What was
    missing was a door onto it.
    """
    try:
        rows = svc.history(user["id"], def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not rows:
        raise HTTPException(status_code=404, detail="Not found")
    # ⭐ VERSION HISTORY AND UNDO (2026-12-12): the newest `svc.MAX_HISTORY_VERSIONS` are listed; older ones stay
    # stored (append-only) and are counted, never dropped from the store.
    rows, older = svc.history_window(rows)
    # ⭐ C2D.8 — history is the surface where compaction pays most: EVERY
    # version of a document that stores as a graph would otherwise arrive as a
    # separate expanded forest, so a ten-version history of the corpus'
    # heaviest script is ~3.6 MB of response for ~80 KB of stored program.
    by_version = svc.history_line_identities(user["id"], def_id)
    # ⛔ WS-I Part 2 (re-verify of #1204): ONLY THE LATEST VERSION is asked the capability question
    # (within one request budget). Every older version is never drawn: it is stamped by the kill
    # list, the stage and the allowlist alone, as not graded, and costs no detector run, so a
    # 300-version history is one capability lookup, not 300.
    latest = max((r.get("version") for r in rows if isinstance(r, dict)
                  and isinstance(r.get("version"), int)), default=None)
    budget = runtime_definitions.DetectorBudget(member=str(user["id"]))
    rows = [dict(r, plot_identities=by_version.get(r.get("version"), {}))
            if isinstance(r, dict) else r
            for r in (runtime_definitions.stamp_served(
                svc.served_row(r), budget=budget,
                capability=isinstance(r, dict) and r.get("version") == latest)
                for r in rows)]
    return {"def_id": def_id, "versions": _maybe_compact(rows, graph),
            "older_versions": older, "max_versions": svc.MAX_HISTORY_VERSIONS}


class _VersionLabelBody(BaseModel):
    model_config = ConfigDict(extra='forbid')   # a version label body carries nothing else
    #: ``None`` or blank clears the name. The bound here is a transport cap only: the store cleans
    #: the text and refuses a name over `svc.MAX_VERSION_LABEL_CHARS` with the member's sentence.
    label: Optional[str] = Field(None, max_length=1000)


@router.put("/{def_id}/versions/{version}/label")
def label_definition_version(def_id: str, version: int, body: _VersionLabelBody,
                             user: dict = Depends(require_paid)):
    """⭐ E4 NAMED VERSIONS — the owner names one saved version ("before the volume filter").

    Owner only, by construction: the store's write is keyed by the CALLER's id, so another
    member's definition answers 404 exactly like one that does not exist. Appends no version and
    changes nothing a chart, an alert or a share reads. `GET /{def_id}/history` serves it as
    ``label``."""
    try:
        out = svc.set_version_label(user["id"], def_id, version, body.label)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if out is None:
        raise HTTPException(status_code=404, detail="Not found")
    return out


class _RestoreBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    #: The version the member's history was showing as current: the same compare-and-set an edit sends, so a restore
    #: made from a stale list is a 409 and writes nothing.
    base_version: Optional[int] = None
    #: The save-time acknowledgement of a repainting line, as on `PUT /{def_id}` (never persisted).
    repaint_acknowledged: Optional[bool] = None


@router.post("/{def_id}/versions/{version}/restore")
def restore_definition_version(def_id: str, version: int, body: _RestoreBody = Body(default_factory=_RestoreBody),
                               user: dict = Depends(require_paid),
                               limits: Limits = Depends(limits_dependency)):
    """⭐ VERSION HISTORY AND UNDO (2026-12-12) — restore one saved version in one click.

    The older version's document (and its script, when one was stored beside it) is saved again as a NEW version on
    top of the current one, through the same store door as an edit (`svc.restore_version` → `svc.save`): today's
    gates run, nothing is deleted or rewritten, and the restore is itself undoable. Owner only: the store reads the
    caller's OWN rows, so another member's definition is a 404 like one that does not exist. It appends a version, so
    it carries the toolkit like `PUT /{def_id}`."""
    repaint_ack = True if body.repaint_acknowledged else None
    try:
        out = svc.restore_version(user["id"], def_id, version, limits=limits, role=user.get("role"),
                                  expected_version=body.base_version, repaint_acknowledged=repaint_ack)
    except svc.SaveConflict as exc:
        return JSONResponse(status_code=409, content={"detail": str(exc), "conflict": exc.as_dict()})
    except runtime_definitions.CapabilityCheckBusy as exc:
        return JSONResponse(status_code=503, content={"detail": str(exc), "retryable": True},
                            headers={"Retry-After": str(getattr(exc, "retry_after", 2))})
    except svc.SaveRefused as exc:
        return JSONResponse(status_code=422, content={"detail": str(exc), "refusal": exc.as_dict()})
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if out is None:
        raise HTTPException(status_code=404, detail="Not found")
    if out.get("version") is not None:
        out = dict(out, plot_identities=svc.line_identities(user["id"], def_id, out["version"]))
    return out


#: share refusal → HTTP status. ⭐ A CLOSED MAP, so a reason this module does not
#: know becomes a 400 rather than silently reading as "not found" — the two say
#: very different things to somebody holding a link.
#:
#: ⚠️ `requirements` IS 409, NOT 403. 403 says *you* may not do this; this refusal
#: says the DEFINITION may not go through this door — anybody's copy of the same
#: script is refused identically, and a member who reads 403 goes looking for a
#: plan upgrade that would not help. 409 is the same answer `table-version` gets
#: and for the same shape of reason: the request conflicts with what the thing IS.
_SHARE_STATUS = {"not-found": 404, "revoked": 410, "gone": 410,
                 "table-version": 409, "requirements": 409,
                 "taken-down": 403, "listing-limit": 409,
                 # ⭐ G12: a credit line outside what a byline may hold
                 "credit": 400,
                 # G14: it reads the member's own journal (`member_own_data.definition_refusal`)
                 "own-data": 403,
                 # ⭐ STUDIO R6: over the library's load budget (`load_budget`), measured
                 # by the server at listing. A conflict the owner resolves by simplifying.
                 "load-budget": 409,
                 # the measurement could not be MADE in time (no free slot, or stopped at its
                 # time limit): nothing was listed or re-pinned; asking again is the remedy.
                 "load-busy": 503}


def _share_http(exc: "svc.ShareRefused") -> HTTPException:
    return HTTPException(status_code=_SHARE_STATUS.get(exc.reason, 400),
                         detail={"reason": exc.reason, "message": exc.detail})


# ═══ the public library ═══════════════════════════════════════════════════
#
# ⛔⛔ THE COMMENT ABOVE STILL STANDS FOR SHARES: a token exists only because an
# owner minted one, and nothing walks the token space. What is new is a SECOND,
# separate opt-in — `POST /{id}/list` — and the separation is the safety property.
# Treating the existing share rows as a directory would have published every link
# any member ever sent to one person, retroactively and irreversibly.
#
# ⚠️ BROWSING IS `require_paid`, LIKE EVERY OTHER ROUTE IN THIS FILE. Whether the
# library should be readable BEFORE signup is a real product question (it is the
# best possible shop window) and it is a paywall decision, not this router's to
# make. Written down here rather than answered.


class _PublishBody(BaseModel):
    # ⭐ G12 — the credit line the owner chooses to publish under ('' = unnamed). Absent: unchanged.
    credit: Optional[str] = Field(None, max_length=200)


@router.post("/{def_id}/list")
def publish_definition(def_id: str, body: Optional[_PublishBody] = Body(None),
                       user: dict = Depends(require_paid)):
    """Put one of my definitions in the public library.

    ⭐ IT MINTS THE SHARE LINK IF THERE ISN'T ONE — a listing nobody can open is a
    broken row, and publishing to a library IS making it openable. The response
    names the token that now serves it, so nothing about that is hidden.
    """
    try:
        out = svc.publish(user["id"], def_id, role=user.get("role"),
                          credit=(body.credit if body is not None else None))
    except svc.ShareRefused as exc:
        raise _share_http(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if out is None:
        raise HTTPException(status_code=404, detail="Not found")
    return out


@router.delete("/{def_id}/list")
def unpublish_definition(def_id: str, user: dict = Depends(require_paid)):
    """Take it out of the library. ⛔ THE LINK KEEPS WORKING — withdrawing from a
    directory and revoking a link somebody already holds are different decisions.
    `DELETE /{id}/share` does both, because a listing is only live while its share
    is."""
    try:
        removed = svc.unpublish(user["id"], def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, "def_id": def_id, "removed": removed}


@router.get("/{def_id}/list")
def listing_state(def_id: str, user: dict = Depends(require_paid)):
    """Is this in the library? ⛔ READ-ONLY, for the same reason `GET
    /{id}/share` is: a GET that published would list a definition because
    somebody opened a panel.

    ⭐ IT RETURNS THREE FACTS, NOT ONE. `listed` is what a reader sees; `requested`
    is what the owner asked for; `shared` is whether the link it rides on is still
    live. They come apart exactly when the owner revoked the link without
    un-listing — and a panel showing a single boolean could not explain why the
    entry vanished.
    """
    try:
        return svc.listing_status(user["id"], def_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/shared/{token}")
def resolve_shared(token: str, user: dict = Depends(require_paid)):
    """Preview a shared definition before installing it.

    ⛔⛔ THIS IS WHERE THE GRAMMAR CHECK FIRES, and it is the acceptance
    criterion rather than a nicety: a byte-identical, hash-verified copy can
    still COMPUTE SOMETHING ELSE if the closed table moved under it, because the
    numbers live in the table and not in the document. A mismatch refuses by
    name, with both versions in the message.

    ⭐ P3 WS-H (S4) — a RUNTIME-LANE document is served with its kill and
    allowlist state stamped on it (`runtime_definitions.stamp_served`), exactly
    as `GET /{def_id}` and the listing serve it, keyed on the ORIGIN definition's
    id: a killed or ungraded script's link must not preview unstamped.
    """
    try:
        shared = svc.resolve_share(token)
        # ⭐ HELD WITHHOLDS — a version saved before its script's narrow withholds previews stamped
        # (`meta.heldDivergence`, the install door's refusal), judged on the author's script by `resolve_share`
        held = shared.pop("held_divergence", None)
        return {**shared, "definition": runtime_definitions.stamp_served(
            {"def_id": shared.get("origin_def_id"), "definition": shared.get("definition"),
             **({"held_divergence": held} if held else {})})["definition"]}
    except svc.ShareRefused as exc:
        raise _share_http(exc) from exc


@router.post("/shared/{token}/install")
def install_shared(token: str,
                   user: dict = Depends(require_paid),
                   limits: Limits = Depends(limits_dependency)):
    """Install a shared definition as MY OWN copy, carrying its origin.

    ⚠️ IT TAKES THE TOOLKIT, for the same reason `PUT` does: an install makes a
    definition live that was not live before, so it is exactly the case the count
    cap exists for.
    """
    try:
        return svc.install_share(user["id"], token, limits=limits, role=user.get("role"))
    except svc.ShareRefused as exc:
        raise _share_http(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ─── ⭐ H13 — comments on a bar of a shared indicator ─────────────────────────
#
# The caller's OWN definition id names the thread: their own indicator's, or (a copy installed from a share link
# that is still on) the author's. The server resolves both; no member id is ever taken from the request
# (`definition_bar_comments.thread_for`).

class _CommentBody(BaseModel):
    barTime: str = Field(..., max_length=16)
    body: str = Field(..., max_length=4000)


def _comment_http(exc: Exception) -> HTTPException:
    return HTTPException(status_code=getattr(exc, "status", 400), detail=getattr(exc, "message", str(exc)))


@router.get("/{def_id}/comments")
def list_bar_comments(def_id: str, bar: Optional[str] = Query(None, max_length=16),
                      user: dict = Depends(require_paid)):
    from api.services import definition_bar_comments as comments
    try:
        return comments.list_comments(user["id"], def_id, bar)
    except comments.CommentRefused as exc:
        raise _comment_http(exc) from exc


@router.post("/{def_id}/comments")
def add_bar_comment(def_id: str, body: _CommentBody, user: dict = Depends(require_paid)):
    from api.services import definition_bar_comments as comments
    try:
        return comments.add_comment(user["id"], def_id, body.barTime, body.body)
    except comments.CommentRefused as exc:
        raise _comment_http(exc) from exc


@router.delete("/{def_id}/comments/{comment_id}")
def delete_bar_comment(def_id: str, comment_id: int, user: dict = Depends(require_paid)):
    from api.services import definition_bar_comments as comments
    try:
        removed = comments.delete_comment(user["id"], def_id, comment_id)
    except comments.CommentRefused as exc:
        raise _comment_http(exc) from exc
    if not removed:
        raise HTTPException(status_code=404, detail="Not found")
    return {"deleted": True}
