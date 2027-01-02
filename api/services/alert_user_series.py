"""USER_FUNCS — the fourth address partition, and the arm-time equality.

⭐ FOURTH, NOT WIDER. `INDICATOR_FUNCS` (28) is the frozen replay grid's
generator: `tools/alert_replay.py::build_alert_grid` iterates it, in order, and
685,193 recorded fires hang off that iteration. `EVENT_FUNCS` (2, Phase C Task 3)
and `PRICE_FUNCS` (1, Phase C Task 10) were each split off rather than folded in,
BOTH times for that same measured reason — *growing that dict destroys the
instrument*. A user address is `u_<12 hex>.<plotKey>` and `build_alert_grid`
never sees one, which is why `--check` and `--diff 31/31` hold through this task,
and why that invariance is this task's headline gate rather than a footnote.

⛔ AND AN ADDRESS HERE IS PER-USER — THE ONE PROPERTY NO OTHER PARTITION HAS.
`rsi` means the same thing for everybody. `u_abc.out` means something only to one
account, so this partition is keyed by a SCOPED key (`<user_id>\\x1f<address>`)
and never by the bare address. Two consequences, both asserted in both
directions:

  * `indicator_alert_evaluator.resolve_address` / `value_function` /
    `all_addresses` / `alert_catalog` cannot reach a user address AT ALL — they
    walk `ADDRESS_PARTITIONS`, which is the three GLOBAL tables and does not
    include this one. A bare `u_abc.out` handed to `value_function` answers
    `None`, exactly as a typo does.
  * a user id is REQUIRED to get a value function, and account B's id cannot
    produce account A's column, because `\\x1f` is a byte no address grammar can
    hold so the keyspaces cannot alias.

⭐ WHAT ADMISSION MEASURES, AND WHY IT IS AT ARM TIME.
A user formula has no committed golden fixture and one cannot be added per user
(`test_every_fixture_file_is_covered_by_a_test` globs the fixture directory and
demands the stem set equal the explicit CASES lists — a per-user fixture is
structurally impossible). So Phase D's 1e-9 contract is carried by the TABLE
(`closedTable.json`, proven 17 asts x 579 bars, 9,843 rows, zero differences),
and this module confirms it ONCE, on THIS user's real bars, for THIS tree, before
the definition may ever produce a notification. Per keystroke it would be a node
process on every character; per cycle it would be a node process every 60
seconds. At arm time it is one process, once, on the thing being armed.

⛔ EVERY REFUSAL IS A RAISE AND NAMES ITS OWN GATE. The defect this branch has
hit FIVE times — twice inside harnesses built to catch it — is *"refused by a
different door"*: a correct answer produced by the wrong mechanism. An admission
path is exactly that shape, because a user alert that never fires because
something upstream refused it is indistinguishable from one correctly admitted
and quiet. So `AdmissionRefused` carries `.gate`, the gates are a closed tuple,
the refusal messages are DISJOINT BY CONSTRUCTION, and the tests assert the gate
NAME rather than the fact of a refusal — which is what makes deleting one gate
fail loudly instead of being covered by the next one down.
"""
from __future__ import annotations

import contextlib
import contextvars
import json
import math
import os
import re
import sys
import threading
import time
from typing import Any, Callable, Mapping, Optional, Sequence

from api.services import chart_pictures, listing_history
from api.services.bars_window import HISTORY_WINDOW_BARS
from api.services.plot_label_text import is_internal_column, shown_indicator_name, shown_plot_label

_logger_name = __name__

#: One user address: `u_` + 12 hex + `.` + a plot key. The id grammar is
#: `user_definitions.DEF_ID_RE`'s, spelled here as a whole-address pattern
#: because this module answers "is this string a user address" for the ledger
#: door, which holds an alert row and not a definition.
USER_ADDRESS_RE = re.compile(r"^u_[0-9a-f]{12}\.[A-Za-z0-9_][A-Za-z0-9_-]*$")

#: ⛔ THE SEPARATOR IS A BYTE NO ADDRESS CAN HOLD. `USER_ADDRESS_RE` admits
#: `[A-Za-z0-9_.-]` and a user id is an opaque account key; a `|` or a `:` could
#: in principle appear in one and make two different (user, address) pairs
#: collapse to one scoped key — which is one account's formula answering for
#: another. `\x1f` (ASCII UNIT SEPARATOR) exists for exactly this and appears in
#: neither grammar.
SCOPE_SEP = "\x1f"

#: The closed set of doors this module may refuse at. A refusal whose gate is not
#: in here is a bug in this file, and `AdmissionRefused` asserts membership so it
#: cannot be introduced quietly.
GATES: tuple[str, ...] = (
    "definition",     # no such definition for this user, or it is a tombstone
    "lane",           # the definition is not a formula (compute.kind != "ast")
    "requirements",   # the script needs something an ALERT cannot give it
    "repaint",        # the badge is a GATE, not a label (spec §1.3)
    "budget",         # the tree is over the budget AT THE VERSION BEING ARMED
    "cross-lane",     # the two lanes do not agree at 1e-9 on THESE bars
    "bars",           # there are no bars to prove anything on
    "plot",           # the document declares v2 and names no tree for THIS plot
    "withheld",       # the lane answers "no number" for this plot on EVERY bar
    "scalar",         # P0 0F: reads a current-only screener scalar (no history)
    "presentation",   # UIE P6: an `hlines` guide plot — drawn at fixed levels, not a value
    "line",           # 2026-11-02: the line this alert watched was deleted; a new line reuses its key
    "server-lane",    # W5-T13: a runtime document the server lanes do not run (server_lane_refusal)
    "server-run",     # W5-T13: the runtime service gave no value for the plot on these bars
    "calc-bars-window",  # CBC-FMT: the script declares a `calc_bars_count` window (meta.calcBarsCount)
)


class AdmissionRefused(RuntimeError):
    """A user definition was refused, and the refusal NAMES THE DOOR.

    ⛔ IT RAISES; it never returns a falsey value. A boolean refusal is a value a
    caller can ignore, and the caller here is the arm path: a refusal read as
    "no" would arm the alert anyway. Phase C Task 9 wrote the same sentence about
    the ledger door and the reasoning is identical.

    ⚠️ `.gate` IS THE ATTRIBUTION AND THE TESTS ASSERT IT. `pytest.raises` alone
    proves *a* refusal; this branch has now measured five separate occasions
    where the refusal came from a door other than the one under test, twice
    inside a harness written to detect exactly that. Asserting the gate name is
    what makes "delete this gate" fail rather than fall through to the next.
    """

    def __init__(self, gate: str, detail: str):
        if gate not in GATES:
            raise AssertionError(
                f"{gate!r} is not one of this module's declared gates {GATES} — "
                "a refusal that cannot be attributed is the defect, not the fix")
        self.gate = gate
        super().__init__(f"{detail} [gate:{gate}]")


# ─── the refusal vocabulary, DISJOINT BY CONSTRUCTION ────────────────────────
#
# ⛔ WHY THIS IS A TABLE AND NOT SIX STRING LITERALS AT SIX RAISE SITES.
# Phase C Task 9's M1 found TWO gates sharing the phrase "forming-bar fires are
# not ledger-grade", so `pytest.raises(match=…)` STILL MATCHED with the mode lock
# DELETED — the test would have passed on a tree with the safety removed.
# Nineteenth vacuous gate on this branch, and only the mutation found it. Three
# authors being careful is not a mechanism; a table whose pairwise disjointness
# is ASSERTED is. `test_every_admission_refusal_fragment_names_exactly_one_gate`
# drives every gate for real and requires each fragment to appear in exactly one
# of the six messages produced.
REFUSAL_FRAGMENTS: Mapping[str, str] = {
    "definition": "names no stored definition on this account",
    "lane": "is not a formula and cannot be admitted as one",
    # ⛔ DELIBERATELY NOT THE SENTENCE `consumer_refusal` PRODUCES. That sentence
    # is APPENDED to this one, and it is the same prose the screener and the
    # sweep show — so using it as the gate fragment would make a
    # `pytest.raises(match=…)` on the ALERT gate satisfiable by any consumer's
    # refusal. The fragment names THIS door; the appended sentence explains it.
    "requirements": "was refused by the alert lane's consumer contract",
    "repaint": "a repainting formula cannot arm an alert",
    "budget": "is over its declared budget at the version being armed",
    "cross-lane": "the two lanes disagree at bar",
    "bars": "there are no bars to prove this formula on",
    "plot": "is a multi-tree document and carries no tree for this plot",
    # ⭐ C45 (C36's decision 6). The lane would compute this plot and answer "no
    # number" on every bar, forever: the alert would arm and never fire, with
    # nothing to say why. The codes that follow the fragment are
    # `ast_interpret.CHART_CLOCK_WHOLE`'s; the SENTENCES behind them have one
    # owner (`interpret.js::CHART_CLOCK_WITHHELD`) and are not copied here.
    "withheld": "is a value the alert lane cannot answer on any bar",
    # P0 0F. A table-declared scalar (`market_cap`, `rs_rank`, ...) is TODAY'S
    # value from the nightly screener snapshot, and this lane is offered none:
    # `interpret` seeds it as a hole and the comparison collapses the hole to a
    # confident 0 (X23), so the alert armed and could never fire.
    "scalar": "reads a current-only screener value that has no bar history",
    # ⭐ UIE PHASE 6 (OPEN-FINDINGS-2026-10 §1). An `hlines` plot is the 70/30 GUIDE drawn at fixed
    # levels — presentation, not a value (save and lint already treat it as not data-bearing).
    # Refused for ITSELF only, so "RSI with level lines" can alert on its RSI line.
    "presentation": "is a level-line guide drawn at fixed values, not a value an alert can watch",
    # ⭐ 2026-11-02 -- LINE IDENTITY (owner decision: a new line never inherits a deleted
    # line's alerts). The key resolves, but to a line created after the one this alert
    # was bound to (`user_definitions.line_identity`).
    "line": "watched a line that was deleted; a newer line using the same name is not watched by this alert",
    # ⭐ W5-T13 -- design 5.2 step 4: `runtime_definitions.server_lane_refusal`'s guard and
    # sentence follow the fragment verbatim (kill list, graded allowlist, pane stage, server
    # stage, service configured), so the member reads the chart's own reason.
    "server-lane": "is a script drawn bar by bar that the server does not run for alerts right now",
    # ⭐ W5-T13 -- design 5.1: the arm-time run (`_gate_runtime_service`, which replaces
    # `_gate_cross_lane` for a runtime document) did not answer `ok` for the plot; the
    # guard and its sentence follow (a run-wide runtime guard, or a `runtime:server-*`).
    "server-run": "the runtime service gave no value for it on these bars",
    # ⭐⭐ CBC-FMT -- the member door stamps a `calc_bars_count` window on the document
    # (`meta.calcBarsCount`); the chart computes the script on its last N bars only, as
    # TradingView does, and this lane computes every bar it reads. Refused by name
    # (`CALC_BARS_WINDOW_GUARD`), never armed on a different number under the same name.
    "calc-bars-window": "is computed on its last bars only (`calc_bars_count`), which this lane does not compute",
}

#: ⭐⭐ CBC-FMT -- the guard a `calc_bars_count` document is refused under on a server lane
#: (alerts here, the screener backtest in `api/routers/screener_backtest.py`).
CALC_BARS_WINDOW_GUARD = "alert:calc-bars-window"


def calc_bars_window_refusal(definition: Any) -> Optional[str]:
    """⭐⭐ CBC-FMT -- why a stored document is not run on a server lane because it declares a
    `calc_bars_count` window, or None. The member door stamps `meta.calcBarsCount` (a positive
    whole number, `pine.js::declarationCalcBars`); TradingView computes such a script on the
    chart's last N bars only, with its state starting on the first of them, while a server lane
    computes a series over whatever history it reads -- a different number under the same name.
    ⛔ FAIL CLOSED: a stamp this cannot read (not a positive whole number) refuses too."""
    meta = definition.get("meta") if isinstance(definition, Mapping) else None
    if not isinstance(meta, Mapping) or "calcBarsCount" not in meta:
        return None
    n = meta.get("calcBarsCount")
    if isinstance(n, bool) or not isinstance(n, int) or n <= 0:
        return (f"{CALC_BARS_WINDOW_GUARD}: the document carries a `calc_bars_count` window this lane "
                "cannot read, so it is not run here")
    return (f"{CALC_BARS_WINDOW_GUARD}: this script is computed on the chart's last {n} bars only "
            f"(`calc_bars_count = {n}`), as TradingView computes it, and this lane computes every bar it "
            "reads, so its values would be different numbers under the same name; it is not run here")


def _gate_calc_bars(definition: Mapping[str, Any], def_id: str) -> None:
    """⭐⭐ CBC-FMT -- a `calc_bars_count` document never arms (`calc_bars_window_refusal`)."""
    why = calc_bars_window_refusal(definition)
    if why:
        raise AdmissionRefused("calc-bars-window", f"{def_id} {REFUSAL_FRAGMENTS['calc-bars-window']}: {why}")

#: The SECOND repaint refusal — the acknowledgement half — kept deliberately
#: disjoint from `REFUSAL_FRAGMENTS["repaint"]` even though both are the repaint
#: gate. "a repainting formula cannot arm an alert" is a SUBSTRING of nothing
#: here, and a test that matched on it must not be satisfiable by the
#: preview-repaint path: they refuse different definitions for different reasons
#: and a shared phrase would let one test pass with the other branch deleted.
PREVIEW_ACK_FRAGMENT = "the preview-repaint badge has not been acknowledged"

#: Where an acknowledgement is recorded. It lives in the definition DOCUMENT
#: (which is append-only and versioned in `user_definitions`) rather than in a
#: column, so the acknowledgement is pinned to the exact revision it was given
#: for: edit the formula, and the new version carries no ack until the author
#: gives one again. A mutable per-definition flag would survive a rewrite of the
#: maths it was granted against.
REPAINT_ACK_KEY = "repaintAck"

#: The verdicts `ast_lint` can emit, and what each means to this door.
REPAINT_CLEAN = "non-repainting"
REPAINT_PREVIEW = "preview-repaints"


# ─── THE FOURTH PARTITION ────────────────────────────────────────────────────
#
# ⚠️ IT IS A `dict[str, ValueFn]` LIKE THE OTHER THREE, so every "walk the
# partitions" rail can iterate it the same way — but its KEYS ARE SCOPED, so it
# is not interchangeable with them and the type does not pretend otherwise.
#
# ⛔ IT IS NOT IN `ADDRESS_PARTITIONS`, AND THAT ABSENCE IS THE HEADLINE GATE.
# `indicator_alert_evaluator.ADDRESS_PARTITIONS` is what `all_addresses()`,
# `alert_catalog()`, `value_function()` and `_CANONICAL_ADDRESS` all walk, and
# `build_alert_grid` reads `INDICATOR_FUNCS` directly. Adding this table to
# either is the mutation this whole task is built around: it changes the shape of
# a 685,193-fire frozen log and destroys the instrument every other gate in the
# phase is measured with.
USER_FUNCS: dict[str, Callable[[list, dict], Optional[float]]] = {}

#: ⚠️ THE REGISTRY IS PER-PROCESS AND THAT IS DECLARED, NOT HIDDEN. The web pod
#: is one uvicorn process today (`CLAUDE.md`'s single-process invariant), but a
#: registry that were the AUTHORITY on admission would mean a redeploy silently
#: un-admits every armed user alert — the "quiet is indistinguishable from
#: refused" defect, arriving by restart. So a MISS is not a refusal: it is
#: re-admitted, through the whole chain, by `value_function_for_alert`.
#:
#: ⭐⭐ AND AN ENTRY IN `USER_FUNCS` IS A PROOF RECEIPT, WHICH IS WHY EXACTLY ONE
#: FUNCTION MAY WRITE ONE. `admit_user_definition` is that function, and it only
#: reaches the write after `_gate_cross_lane` has proved THIS tree equal at 1e-9
#: on real bars. So "the key is present" MEANS "the tree behind it was proven in
#: this process", and every other path has to earn one rather than borrow it.
#:
#: ⚰️ `user_value_function` USED TO WRITE HERE TOO, and that made the receipt
#: forgeable: `GET /api/indicator-alerts/current-value` resolves through it, so a
#: PREFILL — a read-only display — could seed the registry with a tree nothing had
#: proven, and the next evaluation cycle would read that entry as an admission and
#: never look again. The rebuild now returns a function WITHOUT registering it.
#: `tests/test_user_definition_reproof.py` walks this module's AST for the
#: subscript-assignment and fails on a second writer by name.
_REGISTRY_LOCK = threading.Lock()


def is_user_address(address: Optional[str]) -> bool:
    """Is this string an address in the user namespace?

    Used by the LEDGER DOOR as well as by this module, which is why it takes a
    plain string and not a definition: `admit_alert_fire` holds an alert row.
    """
    return bool(address) and bool(USER_ADDRESS_RE.match(str(address)))


def split_user_address(address: str) -> tuple[str, str]:
    """`u_abc….out` -> `("u_abc…", "out")`. RAISES on anything else."""
    if not is_user_address(address):
        raise AdmissionRefused(
            "definition",
            f"{address!r} {REFUSAL_FRAGMENTS['definition']} — a user address is "
            "`u_<12 hex>.<plotKey>`")
    def_id, _, plot_key = str(address).partition(".")
    return def_id, plot_key


def scoped_key(user_id: Any, address: str) -> str:
    """The key `USER_FUNCS` is read by. NEVER the bare address."""
    return f"{user_id}{SCOPE_SEP}{address}"


def forget(user_id: Any = None) -> int:
    """Drop registered user series — all of them, or one account's.

    Called when a definition is edited (its maths moved, so its admission was
    granted against a tree that no longer exists) and by tests, which must not
    inherit each other's admissions. Returns how many entries were dropped.

    ⭐ WHAT IT DROPS IS A PROOF RECEIPT, NOT JUST A CACHED CLOSURE. Because
    `admit_user_definition` is the only writer, dropping an entry means the next
    evaluation of an alert on that address MUST re-enter the whole admission
    chain — including the 1e-9 cross-lane equality — on the tree the store now
    holds. That is the mechanism that makes an EDIT re-prove rather than inherit:
    `user_definitions.save` calls this on every append, so the proof and the tree
    can never drift apart without a refusal in between.
    """
    with _REGISTRY_LOCK:
        if user_id is None:
            n = len(USER_FUNCS)
            USER_FUNCS.clear()
            return n
        prefix = f"{user_id}{SCOPE_SEP}"
        doomed = [k for k in USER_FUNCS if k.startswith(prefix)]
        for k in doomed:
            del USER_FUNCS[k]
        return len(doomed)


# ─── the value function ──────────────────────────────────────────────────────

def _last_finite(column: list) -> Optional[float]:
    """The newest computable number in an aligned column.

    ⛔ NaN IS NOT A VALUE HERE. `ast_interpret` pads a warmup window with NaN and
    propagates NaN through a comparison against a missing bar; the alert lane's
    `_last_non_none` would hand that NaN straight to `check_condition`, where
    every comparison against it is False — a formula that silently never fires
    rather than one that reports it has no number yet. `None` is the alert lane's
    "no number", and the two must not be conflated at the boundary.
    """
    for v in reversed(column or []):
        if v is None:
            continue
        try:
            f = float(v)
        except (TypeError, ValueError):
            continue
        if math.isfinite(f):
            return f
    return None


def _inputs_for(definition: Mapping[str, Any], params: Optional[Mapping]) -> dict:
    """The instance's inputs: the definition's declared defaults, overridden by
    whatever the alert row stored, filtered to finite numbers.

    ⚠️ FILTERED HERE RATHER THAN TRUSTED. `interpret` raises `ValueError` for an
    input whose name shadows a table name and silently skips a non-number; the
    alert's `params_json` is whatever a client sent and the create path does not
    type it. Passing it through raw would turn a client typo into an exception
    inside the evaluator's per-alert handler — logged, counted as an error, and
    invisible to the person who armed it.

    ⚰️ THIS READ `spec.get("name")`, AND `name` IS NOT IN THE INPUT VOCABULARY AT
    ALL — so `out` was ALWAYS `{}` and the second loop, gated on `if name in out`,
    could never let an alert row's `params_json` reach a formula either. Both
    halves of spec §8's per-instance knobs were structurally inert.
    `defSchema.validateInput` (`app/src/components/chart/engine/defSchema.js`)
    REQUIRES `input.key`; `nativeRegistry.resolveInputs` reads `input.key`; and
    the house's own server-side reader, `signature/registry_defs.resolve_inputs`,
    reads `spec["key"]`. Three components on one vocabulary and this one on
    another is what made the defect survive: every component was individually
    correct and only the SEAM was wrong, which is why the rail on it
    (`test_alert_user_inputs.py`) DERIVES the key both sides read rather than
    retyping it.

    ⛔ AND `name` IS NOT KEPT AS A FALLBACK. A reader that accepted either would
    be a second vocabulary for one field — the twin this phase retires — and it
    would make the divergence unobservable again the moment somebody re-typed the
    wrong one.
    """
    out: dict[str, float] = {}
    # ⭐⭐ A TEXT ENUM REACHES THE TREE AS ITS OPTION'S INDEX — the client's
    # `nativeRegistry.treeScalars`, the same rule. A Pine `input.string(…, options)`
    # becomes `kind == 1` in the tree (`pine.js::enumCompare`); the instance and
    # the alert row hold the TEXT the member picked. ONE RULE, the client's, pinned
    # by one fixture both suites read (`tests/fixtures/enum_input_parity.json`):
    # an option's text -> its index; anything else (unknown text, a number, null,
    # a bool) -> the DEFAULT's index; a default not among the options -> index 0
    # (Pine refuses such a script, so the door never mints one).
    enum_options: dict[str, list] = {}
    # ⭐ SETTINGS PARITY (2a) - a folded Pine parameter is a setting too (`param<N>`,
    # `api/services/param_inputs.py`): declared here exactly as the chart declares it on load, so
    # an alert's label names the length its chart set ("My Script(80, 30)"), and two alerts one
    # setting apart never read alike. Its value reaches the tree as the specialised literal
    # (`tree_for`); the evaluation scope also carries it, unread.
    from api.services import param_inputs as _param_inputs
    for spec in [*(definition.get("inputs") or []), *_param_inputs.param_input_specs(definition)]:
        if not isinstance(spec, dict):
            continue
        key, default = spec.get("key"), spec.get("default")
        if spec.get("type") == "enum" and isinstance(key, str):
            opts = [o[0] if isinstance(o, list) and o else o for o in (spec.get("options") or [])]
            if opts and all(isinstance(o, str) for o in opts):
                enum_options[key] = opts
                out[key] = float(opts.index(default) if default in opts else 0)
                continue
        if isinstance(key, str) and isinstance(default, (int, float)) \
                and not isinstance(default, bool) and math.isfinite(float(default)):
            out[key] = float(default)
    for key, value in (params or {}).items():
        if key in enum_options:
            if isinstance(value, str) and value in enum_options[key]:
                out[key] = float(enum_options[key].index(value))
            continue
        if key in out and isinstance(value, (int, float)) \
                and not isinstance(value, bool) and math.isfinite(float(value)):
            out[key] = float(value)
    return out


#: ⭐⭐ (2026-12-12) a JavaScript setting's value, by the type its stored input declares (`jsLane/inputSchema.json`'s
#: ``stored`` vocabulary, the settings panel's): what the chart hands the run (`scriptColumns.js`: the instance's own
#: values, every type) and so what the alert hands it too
_HEX_COLOUR = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")
_SESSION = re.compile(r"^\d{4}-\d{4}(?::[1-7]+)?$")
_SCRIPT_TEXT_MAX = 64


def _script_value_ok(spec: Mapping[str, Any], value: Any) -> bool:
    kind = spec.get("type")
    if kind in ("int", "float"):
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value)) \
            and (kind != "int" or float(value).is_integer())
    if kind == "bool":
        return isinstance(value, bool)
    if kind == "enum":
        opts = [o[0] if isinstance(o, (list, tuple)) and o else o for o in (spec.get("options") or [])]
        return value in opts
    if kind == "color":
        return isinstance(value, str) and bool(_HEX_COLOUR.match(value.strip()))
    if kind == "session":
        return isinstance(value, str) and bool(_SESSION.match(value.strip()))
    if kind == "string":
        if not isinstance(value, str) or len(value) > _SCRIPT_TEXT_MAX:
            return False
        pattern = spec.get("pattern")
        return not pattern or bool(re.match(str(pattern), value.strip().upper()))
    return False


def _script_settings_of(definition: Any) -> list:
    """The settings a formula document says only its script holds (``meta.scriptSettings.settings``), or []."""
    held = ((definition.get("meta") or {}) if isinstance(definition, Mapping) else {}).get("scriptSettings")
    rows = held.get("settings") if isinstance(held, Mapping) else None
    return [r for r in (rows if isinstance(rows, list) else [])
            if isinstance(r, Mapping) and isinstance(r.get("key"), str) and r.get("default") is not None]


def script_inputs_for(definition: Mapping[str, Any], params: Optional[Mapping]) -> dict:
    """⭐⭐ (2026-12-12) A JAVASCRIPT INDICATOR'S SETTINGS FOR ONE ALERT: every declared setting, the alert row's value
    where it holds one of the setting's own type, else the declared default, AS ITS OWN TYPE (a bool, an option's text,
    a colour, a source name, a ticker, a timeframe, a session, a text). `_inputs_for` keeps only numbers (a formula
    tree reads nothing else), and handed to a script it dropped every other setting the member had moved: the run fell
    back to the author's default and the alert computed a different indicator from the chart's. The run itself
    (`jsLane/prelude.js`) takes the same values the chart's run is handed (`scriptColumns.js`)."""
    out: dict = {}
    given = dict(params or {})
    for spec in definition.get("inputs") or []:
        if not isinstance(spec, Mapping) or not isinstance(spec.get("key"), str):
            continue
        key = spec["key"]
        value = given.get(key, spec.get("default"))
        if key in given and not _script_value_ok(spec, value):
            value = spec.get("default")
        if value is None:
            continue
        if spec.get("type") == "string" and spec.get("case") == "upper" and isinstance(value, str):
            value = value.strip().upper()
        out[key] = value
    return out


def script_document_at(definition: Mapping[str, Any], params: Optional[Mapping]) -> Mapping[str, Any]:
    """The script document as the chart runs it at these settings (`jsLane/scriptReads.js::scriptDocumentAt`): a
    symbol or timeframe SETTING (`inputs[].scriptRead`) is a read, so its chosen value joins the declared
    `compute.symbols` / `compute.timeframes`. The document itself when nothing is added."""
    from api.services import script_server_lane as ssl
    specs = [s for s in (definition.get("inputs") or [])
             if isinstance(s, Mapping) and s.get("scriptRead") in ("symbol", "timeframe")]
    if not specs:
        return definition
    symbols, timeframes = (list(x) for x in ssl.script_reads(definition))
    data = [str(d) for d in (definition.get("compute") or {}).get("data") or []]
    table = ssl.port_reads(definition)       # (2026-12-22) a ported Deepvue program's market breadth is a data read
    values = script_inputs_for(definition, params)
    added = False
    for spec in specs:
        v = values.get(spec.get("key"))
        if not isinstance(v, str) or not v.strip():
            continue
        v = v.strip().upper()
        target = symbols if spec["scriptRead"] == "symbol" else timeframes
        if spec["scriptRead"] == "symbol" and ssl.uct_read_of(table, v):
            v, target = ssl.uct_read_of(table, v), data
        if v not in target:
            target.append(v)
            added = True
    if not added:
        return definition
    compute = dict(definition.get("compute") or {}, symbols=symbols, timeframes=timeframes,
                   **({"data": data} if table else {}))
    return dict(definition, compute=compute)


def _trees_summary(trees: Any) -> str:
    """What `compute.trees` actually holds, for the refusal to say out loud.

    ⭐ THREE DIFFERENT DOCUMENTS REACH ONE GATE and a member has to be able to
    tell which one they have: an EMPTY map, a map missing THIS key, and a `trees`
    that is not a map at all are three different repairs. One gate, because the
    ruling is one ruling; three sentences, because the fix is not.
    """
    if not isinstance(trees, Mapping):
        return ("is not an object (it is %s)"
                % ("null" if trees is None
                   else "an array" if isinstance(trees, (list, tuple))
                   else type(trees).__name__))
    if not trees:
        return "is an EMPTY object and names no plot at all"
    return "names %s" % sorted(str(k) for k in trees)


def _withheld_reason(codes: Sequence[str]) -> str:
    """One short sentence for a whole-series withholding, by the code's FAMILY.

    ⛔ NOT the member-facing sentence — `interpret.js::CHART_CLOCK_WITHHELD` owns
    those, per code, and a copy here would be a second authority over the wording.
    This says only which KIND of read the lane cannot answer, so the refusal is
    actionable without the chart open."""
    parts = []
    if any(c.startswith("bar-index:") for c in codes):
        parts.append("it depends on `bar_index` — the count of bars since the "
                     "symbol's first, which a window of bars cannot know")
    if any(c.startswith("time-") for c in codes):
        parts.append("it reads `time(<timeframe>)` / `time_close(<timeframe>)`, a "
                     "time that cannot be read on this alert's bars")
    if any(c.startswith("var-origin:") for c in codes):
        parts.append("it reads a `var` that holds what it was given on the symbol's "
                     "first bar, which a window of bars cannot know")
    return ("; ".join(parts) or "the lane withholds it on every bar") + "."


#: ⭐ P0 — the codes a plot is refused under when it reads a series the alert
#: lane is never handed (``unsupplied_reads``).
UNSUPPLIED_OTHER_SYMBOL = "other-symbol:unsupplied"
UNSUPPLIED_LOWER_TF = "lower-tf:unsupplied"
#: ⭐ (2026-12-12) a daily read (`tf` of D) is supplied now (`alert_daily_supply`); the one place it has no meaning is an
#: alert on daily or longer bars, where each bar already is a day
DAILY_READ_ON_DAYS = "daily-read:on-days"
#: ⭐⭐ (2026-12-28) why a plot has no value on ANY bar it was handed, where the engine can say (``blank_why``): its history
#: is shorter than it reads; it reads a timeframe BELOW these bars (shorter bars cannot be made out of longer ones).
BLANK_SHORT_HISTORY = "blank:short-history"
#: how a short history's sentence begins: a table and a scan know it by these words (it is a symbol with no value YET,
#: not an output they cannot compute: ``definition_recheck.short_history``)
BLANK_SHORT_WORDS = "it reads further back than the history in hand"
BLANK_LOWER_TIMEFRAME = "blank:lower-timeframe"

#: ⭐ PHASE 5 -- the codes a ``sym`` read is refused under now that the lane DOES
#: supply another symbol (``_symbol_bars``): a spelling the store cannot hold, one
#: that also names an index / commodity, or more than ``maxOtherSymbols`` tickers.
#: Twin of ``evaluability.js::crossSymbolAlertCode``.
OTHER_SYMBOL_UNSERVABLE = "other-symbol:unservable"
OTHER_SYMBOL_AMBIGUOUS = "other-symbol:ambiguous"
OTHER_SYMBOL_FAN_OUT = "other-symbol:fan-out"


def _cross_context() -> Mapping[str, Any]:
    # the light reader (no model client, no schema validator) of ``crossContext.json``
    from api.services import conversation_preflight
    return conversation_preflight.cross_context()


def store_ticker(ticker: str) -> str:
    """``BRK.B`` -> ``BRK-B`` (the store's key; ``otherSymbols.js::storeTickerOf``)."""
    m = re.fullmatch(r"([A-Z]{1,5})\.([A-Z])", ticker)
    return f"{m.group(1)}-{m.group(2)}" if m else ticker


def cross_symbol_refusal(tickers: Sequence[str]) -> Optional[str]:
    """⭐ PHASE 5 -- why this lane cannot supply ``tickers``, or ``None`` (it can).
    ⭐⭐ D1 (2026-12-12) answered by THE DATA REGISTRY (``data_registry.symbols_refusal_code``), the chart's own answer
    (``engine/dataRegistry.js::symbolsRefusalCode``): the same codes, the same order."""
    from api.services import data_registry
    return data_registry.symbols_refusal_code(list(tickers or []))


#: ⭐ PHASE 5 -- a SHORT-LIVED cache of another symbol's bars, so the alerts of one
#: cycle that read the same benchmark read the store once. Keyed (ticker, tf, want);
#: an entry lives ``_SYMBOL_TTL_S`` seconds -- under one 60-second cycle, so a later
#: cycle always reads the store again (no stale bar outlives the cycle it was read in).
_SYMBOL_TTL_S = 20.0
_SYMBOL_CACHE_MAX = 64
_SYMBOL_CACHE: "dict" = {}
_SYMBOL_LOCK = threading.Lock()


#: (2026-12-29) where a run over PAST sessions gets another symbol's bars (`symbol_supply`); None: the store's newest
_SYMBOL_SUPPLY: contextvars.ContextVar = contextvars.ContextVar("alert_symbol_supply", default=None)


@contextlib.contextmanager
def symbol_supply(bars_of: Callable[[str], list]):
    """Every ``_symbol_bars`` asked inside is ``bars_of(store ticker)``: a backtest's own window of the benchmark, keyed
    as the store keys it, never the store's newest bars (which on a past window line up with nothing). This thread's
    calls only, and never through the cache an alert reads."""
    held = _SYMBOL_SUPPLY.set(bars_of)
    try:
        yield
    finally:
        _SYMBOL_SUPPLY.reset(held)


def _symbol_bars(ticker: str, tf: str, want: int) -> list:
    """Another symbol's latest ``want`` bars at ``tf`` -- THE SCAN'S OWN LOCAL LOADER
    (``local_bars.read_bars``, which ``scan_evaluator._read_bars`` also reads:
    ``bars_sqlite``, no network), so ``t`` is the
    same store key the alert's own bars carry and ``sym``'s exact-``t`` alignment
    holds. A bar the benchmark lacks is NaN there (UNKNOWN), never forward-filled."""
    supplied = _SYMBOL_SUPPLY.get()
    if supplied is not None:
        return list(supplied(store_ticker(ticker)) or [])
    import time as _time
    key = (ticker, str(tf), int(want))
    now = _time.monotonic()
    with _SYMBOL_LOCK:
        hit = _SYMBOL_CACHE.get(key)
        if hit is not None and now - hit[0] < _SYMBOL_TTL_S:
            return hit[1]
    from api.services import local_bars
    try:
        series = local_bars.read_bars(store_ticker(ticker), str(tf), int(want))
    except Exception:                                    # noqa: BLE001 -- unknown, not wrong
        series = []
    with _SYMBOL_LOCK:
        if len(_SYMBOL_CACHE) >= _SYMBOL_CACHE_MAX:
            _SYMBOL_CACHE.clear()
        _SYMBOL_CACHE[key] = (now, series)
    return series


def _live_others(names: Sequence[str], tf: Optional[str], sym: Optional[str]) -> tuple:
    """(2026-12-22) Those of ``names`` that are another symbol than the alert's, where `alert_other_symbols` supplies them
    (an intraday alert, the switch on); else ``()``."""
    from api.services import alert_other_symbols
    if not alert_other_symbols.enabled() or str(tf) not in alert_other_symbols.TFS:
        return ()
    own = store_ticker(str(sym or "").strip().upper())
    return tuple(dict.fromkeys(t for t in names if t and store_ticker(str(t).upper()) != own))


def _live_others_why(names: Sequence[str], tf: Optional[str], bars: Sequence[Mapping[str, Any]]) -> Optional[str]:
    """Why an alert reading ``names`` cannot be checked now, in the shape ``withheld_alert_detail`` keeps whole, or None."""
    from api.services import alert_daily_supply, alert_other_symbols
    keys = [store_ticker(t) for t in names]
    why = next((w for w in map(alert_other_symbols.refusal, keys) if w), None)
    if why is None and not alert_daily_supply.is_arming():
        late = [k for k in keys if alert_other_symbols.waiting(k, tf)]
        if late:
            why = (alert_other_symbols.NOT_READY, "UCT does not have %s's bars of today yet" % ", ".join(late))
    return f"another symbol it reads is not in hand ({why[0]}) — {why[1]}" if why else None


def _until_ready(column: list, bars: Sequence[Mapping[str, Any]], tf: Optional[str], names: Sequence[str]) -> list:
    """``column`` with no value from the first bar that ``names`` are not proven through."""
    if not names:
        return column
    from api.services import alert_other_symbols
    cut = alert_other_symbols.unready_from(bars, tf, [store_ticker(t) for t in names])
    column[cut:] = [None] * (len(column) - cut)
    return column


#: The most bars another symbol is read for, whatever the formula asks.
_SYMBOL_MAX_BARS = HISTORY_WINDOW_BARS


def data_read_refusal(tickers: Sequence[str]) -> Optional[tuple]:
    """⭐⭐ E106 Unit 8 -- ``(code, sentence)`` when this lane cannot read the UCT data reads ``tickers`` at all
    (``ast_data_supply.lane_refusal``), or None.
    ⚰️ (2026-12-12) A ``bars`` venue read and a financial-door read in ONE plot were refused here (``MIXED_DATA_VENUES``) only
    because the chart refused them; the chart draws them now (#5074), and the parity fixture holds this lane to the chart's
    column for that mix (``serverFamiliesParity.test.js``, case ``mixed_venues``)."""
    from api.services import ast_data_supply as _fds
    for t in tickers:
        why = _fds.lane_refusal(t)
        if why:
            return why
    return None


#: ⚰️ Unit 8 -- the code a plot mixing the two data venues was refused by, until the chart drew the mix (2026-12-12). Kept so
#: a stored refusal or a log line that names it still reads as a code; nothing raises it now.
MIXED_DATA_VENUES = "data-read:mixed-venues"


def _external_reads(tree: Any) -> tuple:
    """(tickers read through ``sym``, whether any ``ltf`` node is read) -- an
    iterative walk over every node, the shape ``ast_interpret``'s walkers take."""
    tickers: set = set()
    lower = False
    stack = [tree]
    seen: set = set()
    while stack:
        node = stack.pop()
        if isinstance(node, list):
            stack.extend(node)
            continue
        if not isinstance(node, Mapping) or id(node) in seen:
            continue
        seen.add(id(node))
        kind = node.get("type")
        if kind == "sym" and isinstance(node.get("value"), str):
            tickers.add(node["value"].strip().upper())
        elif kind == "ltf":
            lower = True
        for value in node.values():
            if isinstance(value, (Mapping, list)):
                stack.append(value)
    return tuple(sorted(tickers)), lower


def unsupplied_reads(tree: Any, opts: Optional[Mapping[str, Any]] = None) -> list:
    """⭐⭐ P0 — the codes by which ``tree`` reads a series ``opts`` does not
    supply: ``other-symbol:unsupplied`` for a ``sym`` read with no
    ``opts["symbols"][ticker]``, ``lower-tf:unsupplied`` for an ``ltf`` read with
    no ``opts["lowerTf"]``. ``[]`` when everything it reads is in hand.

    ⛔ THE INTERPRETER DOES NOT FETCH -- THE CALLER SUPPLIES (``ast_interpret``'s
    ``sym`` / ``ltf`` arms). A caller that supplies nothing gets "no number" on
    every bar, which is exactly the silent never-firing alert this refuses."""
    tickers, lower = _external_reads(tree)
    supplied = (opts or {}).get("symbols") or {}
    out = []
    if any(not supplied.get(t) for t in tickers):
        out.append(UNSUPPLIED_OTHER_SYMBOL)
    if lower and not (opts or {}).get("lowerTf"):
        out.append(UNSUPPLIED_LOWER_TF)
    return out


def _unsupplied_reason(tree: Any, codes: Sequence[str]) -> str:
    tickers, _lower = _external_reads(tree)
    parts = []
    if OTHER_SYMBOL_UNSERVABLE in codes:
        parts.append("it reads %s, a spelling the bar store cannot hold"
                     % ", ".join("`sym('%s', …)`" % t for t in tickers))
    if OTHER_SYMBOL_AMBIGUOUS in codes:
        parts.append("it reads %s, letters that also name a market index or commodity, "
                     "so which instrument it means cannot be settled"
                     % ", ".join("`sym('%s', …)`" % t for t in tickers))
        # ⭐⭐ D1 -- an index's letters: the registry names the UCT data read that serves it and the ETF that stands in
        from api.services import data_registry
        named = [data_registry.index_sentence(t) for t in tickers if data_registry.index_row(t)]
        if named:
            parts.append(" ".join(n.rstrip(".") for n in named))
    if OTHER_SYMBOL_FAN_OUT in codes:
        parts.append("it reads %d other symbols (%s); an alert may read at most %d"
                     % (len(tickers), ", ".join(tickers), int(_cross_context()["maxOtherSymbols"])))
    if UNSUPPLIED_OTHER_SYMBOL in codes:
        parts.append("it reads another symbol (%s), and the alert lane evaluates "
                     "each alert on its own symbol's bars only"
                     % ", ".join("`sym('%s', …)`" % t for t in tickers))
    if UNSUPPLIED_LOWER_TF in codes:
        parts.append("it reads a timeframe below the chart (`ltf`), and the alert "
                     "lane holds no intraday bars for it")
    if "request:htf-newest-unconfirmed" in codes:
        parts.append("it reads a weekly or monthly value the way TradingView's "
                     "`request.security` shows it (`tf_merge`), whose value on the newest "
                     "finished bar depends on the date of the next session")
    return "; ".join(parts) + "."


def _whole_back(v: Any) -> bool:
    """A history offset's ``k`` is a literal whole number >= 1 (``evaluability.js::wholeBack``)."""
    return (isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
            and float(v).is_integer() and v >= 1)


def _param_offset_ids(tree: Any, compute: Any) -> set:
    """The ``offset`` nodes of ``tree`` a parameter setting can move: every locator of
    ``compute.paramManifest`` read against THIS tree, whatever tree it was recorded for (an
    over-read only refuses more), that ends at an offset node or at its ``value``
    (``param_inputs._write``'s two shapes). Twin of ``evaluability.js::paramOffsets``."""
    from api.services import param_derived, param_inputs
    from api.services.param_manifest import _walk
    compute = param_inputs.as_trees({"compute": compute})["compute"]
    manifest = compute.get("paramManifest") if isinstance(compute, Mapping) else None
    out: set = set()
    # a shift WORKED OUT from a setting (``close[2 * len]``) moves with it too (``param_derived``)
    worked = compute.get("paramDerived") if isinstance(compute, Mapping) else None
    places = worked.get("places") if isinstance(worked, Mapping) else None
    entries = [*(manifest.values() if isinstance(manifest, Mapping) else []), {"locators": [{"astPath": param_derived.path_of(p)} for p in places or []]}]
    for entry in entries:
        locators = entry.get("locators") if isinstance(entry, Mapping) else None
        if not isinstance(locators, list):
            continue
        for loc in locators:
            path = loc.get("astPath") if isinstance(loc, Mapping) else None
            if not isinstance(path, list) or not all(
                    isinstance(s, str) or (isinstance(s, int) and not isinstance(s, bool)) for s in path):
                continue
            at = _walk(tree, path)
            if isinstance(at, Mapping) and at.get("type") == "offset":
                out.add(id(at))
            if path and path[-1] == "value":
                parent = _walk(tree, path[:-1])
                if isinstance(parent, Mapping) and parent.get("type") == "offset":
                    out.add(id(parent))
    return out


def merge_newest_unproven(tree: Any, compute: Any = None) -> bool:
    """⭐⭐ ALERT TF_MERGE (coordinator ruling 2026-11-19, option A) -- does this plot read a ``tf_merge``
    the alert lane cannot PROVE settled on the bar it reads? Then it is refused, ``withheld`` /
    ``request:htf-newest-unconfirmed``, as every ``tf_merge`` plot was before.

    A STATIC rule, CONSERVATIVE BY CONSTRUCTION: it reads the tree and the parameter manifest, never
    bars, so an alert admitted today is admitted on every day's bars. A merge is PROVEN when EVERY path
    from the root to it passes a history offset ``x[k]`` whose ``k`` is a literal whole number >= 1
    that no parameter setting moves (#1996's ``cutHistory`` rule, ``strategyTaint.js``), and nothing
    on that path or inside the merge is
      * another request (``tf`` / ``tf_live`` / ``tf_merge`` / ``sym`` / ``ltf``, ``_SCOPE_TYPES``):
        its newest bar is another series', and the drawing lane keeps the whole-tree rule;
      * a call the closed table declares ``forward`` (``pivothigh`` / ``pivotlow`` /
        ``ichimokuChikou``): it reads LATER bars, so ``pivothigh(x, 2, 2)[2]`` reads ``x`` on the
        newest bar through an offset of 2 (the drawing lane's witness walk withholds it);
      * an offset a parameter setting moves (``compute.paramManifest``): a member's ``0`` would
        read the newest bar, a negative one a later bar.
    Everything else -- ``x`` / ``x[0]``, a conditional with one arm on ``x``, ``barsAgo(x, ...)``
    (a dynamic offset, however spelled) -- is not proven and stays refused.

    ⛔ WHY NOT ``ast_interpret._newest_reads_merge``: that is a witness walk over THESE bars, so its
    answer depends on the data; an alert admitted on one day's bars could read a withheld bar on
    another. Every shape this proves, the walk answers "not read on the newest bar" for any bars: an
    offset >= 1 shifts the merge's one unknown bar past the newest, and only a forward call, a nested
    request or a moved offset could bring it back.
    The twin of ``evaluability.js::mergeNewestUnproven``, held equal case by case by
    ``tests/fixtures/ast/alert_tf_merge_history.json``."""
    from api.services import ast_interpret as _lane
    if not _lane.reads_tf_merge(tree):
        return False
    scope = _lane._SCOPE_TYPES
    functions = _lane.TABLE[_lane.FUNCTIONS_SECTION]
    forward = {name for name, spec in functions.items() if isinstance(spec, Mapping) and "forward" in spec}
    moved = _param_offset_ids(tree, compute)
    stack = [(tree, False, False, False)]
    seen: set = set()
    while stack:
        node, cut, tainted, inside = stack.pop()
        if not isinstance(node, Mapping):
            continue
        key = (id(node), cut, tainted, inside)
        if key in seen:
            continue
        seen.add(key)
        kind = node.get("type")
        moved_here = kind == "offset" and id(node) in moved
        blocks = kind in scope or moved_here or (kind == "call" and node.get("name") in forward)
        if inside and blocks:
            return True
        if kind == "tf_merge":
            if tainted or not cut:
                return True
            inside = True
        if kind == "offset" and not moved_here and _whole_back(node.get("value")):
            cut = True
        if blocks:
            tainted = True
        args = node.get("args")
        if isinstance(args, list):
            for a in args:
                stack.append((a, cut, tainted, inside))
    return False


def _make_value_fn(def_id: str, plot_key: str,
                   definition: Mapping[str, Any]) -> Callable[[list, dict], Optional[float]]:
    """One admitted (definition, plot) -> "what number is this formula at now".

    The same shape `indicator_alert_evaluator._value_of` produces for a builtin
    address: `(bars, params) -> Optional[float]`. The tree is CAPTURED, so an
    edit to the stored definition cannot change what an already-admitted alert
    computes without going through `forget` + a fresh admission — which is the
    whole point of `compute.rev` and Phase C's force-migration.

    ⭐ AND IT CARRIES ITS OWN COLUMN AS `fn.column`, WHICH IS WHAT SERVES THE
    CLOSED LANE. `_evaluate_one_closed` indexes a FULL column by bar position
    (`series[i]`, `series[i-1]`), while the forming lane reads only its newest
    computable value. The builtin partitions solve that with two parallel tables
    (`alert_series.SERIES_FUNCS` and `INDICATOR_FUNCS` composed onto it); doing
    the same here would mean two resolutions of one definition, i.e. two places
    that could disagree about which tree was admitted. One admission registers
    one object and both lanes read it.

    ⛔ THE LENGTH IS ASSERTED, NOT TRUSTED — verbatim the reasoning
    `alert_series.series_for` states, and it applies harder here because the
    column comes from a formula a USER wrote. A column one element short does not
    raise anywhere downstream: it shifts every bar index by one, so every alert
    reads the previous bar's number forever while every value it reports is a
    real number from a real bar.
    """
    from api.services import user_definitions

    # ⭐ UIE PHASE 6 — A LEVEL-LINE GUIDE IS NOT A VALUE, decided BEFORE any tree is looked up (a v2
    # document carries no tree for it, which used to raise `plot` and refuse every sibling with it).
    # The same test `user_definitions` uses for "not data-bearing": the plot's declared style.
    declared = next((p for p in (definition.get("plots") or [])
                     if isinstance(p, Mapping) and str(p.get("key")) == str(plot_key)), None)
    if declared is not None and is_guide_plot(declared):
        raise AdmissionRefused(
            "presentation",
            f"{def_id}.{plot_key}: {def_id!r}'s plot {plot_key!r} {REFUSAL_FRAGMENTS['presentation']} — "
            "alert on one of the definition's other plots instead (its line, not its guides).")

    compute = definition.get("compute") or {}
    # W1b — a plot evaluates ITS tree; the scan alias is a tree-less document's.
    # ⛔ `.get(key, default)` RATHER THAN `or`: a tree that is present and falsy
    # is a document defect for `user_definitions.validate_v2` to name, not
    # something to paper over with the scan tree's answer — and `ast_lint` and
    # the JS lane's `hasOwnProperty` branch say exactly the same thing. Reading
    # `compute.ast` for every plot answered an alert on the MACD line with
    # `hist > 0`: a 0/1 flag reported to a member as a price distance.
    #
    # 🔴 AND THE FALLBACK ITSELF PERFORMED THAT EXACT FAILURE UNTIL W1b.8's
    # FIX ROUND. `(compute.get("trees") or {}).get(plot_key, compute.get("ast"))`
    # papers over a falsy MAP the way `or` papers over a falsy TREE, one level up:
    # with `compute.trees == {}` — the very shape `validate_v2` refuses as
    # adversarial — an alert armed on plot `macd` answered with the SCAN tree's
    # column, measured byte-equal to the scan tree's own last value. A missing KEY
    # did the same. `save()` refuses such a document, but THIS PATH NEVER
    # RE-VALIDATES what is already stored (W1b.8 report §9.6), so every row
    # written before that door existed reaches here.
    #
    # ⛔ AND THE SCOPE IS NARROW ON PURPOSE — THE FALLBACK IS CORRECT FOR A
    # GENUINE v1 DOCUMENT. A single-tree document carries no `trees` at all and
    # every one of its plots legitimately resolves to `compute.ast`; refusing
    # those would break every definition saved before multi-plot existed. What is
    # wrong is falling back on a document that CLAIMS to be multi-tree, and
    # `user_definitions.declares_v2` is the one place that question is answered —
    # off `_V2_COMPUTE_KEYS`, the same roster `validate_v2` refuses from, so the
    # two doors cannot come to disagree about what a v2 document is.
    #
    # ⚠️ `ast_lint.lint_definition` CARRIES THE SAME LOOKUP AND IS NOT THE SAME
    # DEFECT — checked, not assumed. Its only product caller is
    # `user_definitions.lint_verdict`, which `save()` calls AFTER
    # `validate_v2(definition)` has already refused this shape by name, so the
    # fallback there is unreachable with a v2 document short a tree. This lane is
    # different precisely because it reads a row that was stored.
    trees = compute.get("trees")
    if isinstance(trees, Mapping) and plot_key in trees:
        tree = trees[plot_key]
    elif user_definitions.declares_v2(compute):
        raise AdmissionRefused(
            "plot",
            f"{def_id}.{plot_key}: {def_id!r} {REFUSAL_FRAGMENTS['plot']} — "
            f"compute.trees {_trees_summary(trees)}. compute.ast is the SCAN "
            "plot's tree, so answering with it would report another plot's "
            "number under this plot's name. Re-save the definition with a tree "
            "for every plot, or drop compute.trees/treesHash/scanPlot/sources to "
            "store it as a single-tree document.")
    else:
        tree = compute.get("ast")
    from api.services.ast_budget import document_budget
    budget = document_budget(compute)   # E1b: the whole document's class (`ast_budget.document_budget`)
    address = f"{def_id}.{plot_key}"
    # ⭐⭐ (train e95, the 2b bind audit) THE GATES BELOW READ THE TREE A BINDING DRAWS: at the declared defaults here
    # (``ast_bind.tree_at_settings``, as the member door decides), and at each instance's own settings in
    # ``instance_gate`` (a knob arm the member picked). ``tree`` itself stays the SAVED tree: the column evaluates it
    # with the instance's inputs, and ``interpret`` prunes it at them.
    from api.services.ast_bind import tree_at_settings
    gate_tree = tree_at_settings(tree, definition)
    # ⭐⭐ SETTINGS PARITY (2a) - THE INSTANCE'S PARAMETER SETTINGS. A folded Pine length is a
    # chart setting (`param<N>`, `api/services/param_inputs.py`); the alert row's `params_json`
    # holds the value the member set on the chart. The plot is evaluated with that value written
    # into its literals, the tree the chart computes, so the alert and the chart answer one
    # question. A value the bounds refuse is withheld by name (`withheld`), never evaluated.
    from api.services import param_inputs as _param_inputs
    param_specs = _param_inputs.param_input_specs(definition)
    plot_tree_key = plot_key if (isinstance(trees, Mapping) and plot_key in trees) else None
    _special_trees: dict = {}

    # ⭐ SETTINGS PARITY (symbol) -- a symbol the script reads through an input (``meta.symbolInputs``,
    # ``engine/symbolInputs.js``): the chart fetches and computes the member's choice; this lane computes
    # the AUTHOR'S symbol only, so an alert at another symbol is withheld by name, never computed at the
    # wrong instrument.
    symbol_inputs = [r for r in ((definition.get("meta") or {}).get("symbolInputs") or [])
                     if isinstance(r, Mapping) and isinstance(r.get("input"), str) and isinstance(r.get("default"), str)]

    def symbol_moved(params: Optional[Mapping]) -> Optional[str]:
        for r in symbol_inputs:
            v = (params or {}).get(r["input"])
            if isinstance(v, str) and v.strip().upper() != r["default"].strip().upper():
                return (f"{r.get('title') or r['input']} is set to {v.strip()}: an alert computes this indicator "
                        f"against its author's symbol ({r['default']}) only, so it is not armed at another")
        return None

    # ⭐⭐ (2027-01-01) a setting only the member's script holds (``meta.scriptSettings``, ``engine/scriptSettings.js``): the
    # chart applies it by reading the script again; this lane has the formulas at the script's own value only, so an alert
    # at another value is withheld by name, never computed at the author's.
    script_held = _script_settings_of(definition)

    def script_moved(params: Optional[Mapping]) -> Optional[str]:
        for r in script_held:
            v = (params or {}).get(r["key"])
            if v is not None and (type(v) is bool) == (type(r["default"]) is bool) and v != r["default"]:
                said = {True: "on", False: "off"}.get(r["default"], r["default"]) if isinstance(r["default"], bool) else r["default"]
                return (f"{r.get('label') or r['key']} is changed on this chart, and an alert can only watch this indicator with "
                        f"it at {said}: put it back, or write the value you want into the script and save it")
        return None

    def tree_for(params: Optional[Mapping]) -> tuple:
        """``(tree, None)`` for the instance's parameter settings, or ``(None, sentence)``."""
        sym_why = symbol_moved(params) or script_moved(params)
        if sym_why:
            return None, sym_why
        # ⭐⭐ (train e95, the 2b bind audit) a knob arm the member picked, asked the admission's gates
        knob_why = instance_gate(params)
        if knob_why:
            return None, knob_why
        # ⭐⭐ (2026-12-12) the numbers inside the formula this chart changed (`number_settings`, the chart's twin)
        from api.services import number_settings as _numbers
        base = _numbers.specialize(definition, params)
        if not param_specs and base is definition:
            return tree, None
        sig = (tuple((s["key"], (params or {}).get(s["key"])) for s in param_specs), repr(_numbers.edits_of(params)))
        if sig in _special_trees:
            return _special_trees[sig]
        special, why = _param_inputs.specialize(base, params)
        if why:
            got = (None, f"{why}: the chart does not compute a setting the indicator's own bounds refuse")
        elif special is definition:
            got = (tree, None)
        else:
            sc = special["compute"]
            got = (sc["trees"][plot_tree_key] if plot_tree_key is not None else sc.get("ast"), None)
        if len(_special_trees) > 32:
            _special_trees.clear()
        _special_trees[sig] = got
        return got
    # ⭐⭐ C45 — WHAT THE LANE ADDS FOR THIS DOCUMENT, DECIDED ONCE. A Pine
    # translation's `barindex` is TradingView's `bar_index`, and this lane's bars
    # are a window whose start it cannot place — so a value that depends on the
    # count is withheld (`ast_interpret.bar_index_mask`), exactly as the member's
    # chart withholds it off the listing. Empty for every other document, so their
    # `interpret` call is the one it always was.
    from api.services import ast_interpret as _lane
    lane_opts = _lane.lane_opts_for(definition)
    # ⛔ AND A PLOT THE LANE WITHHOLDS ON EVERY BAR IS REFUSED HERE, BY NAME
    # (C36's decision 6). `time("W")` reads a clock this lane's date-keyed bars do
    # not carry; `bar_index % 3` reads a count it cannot know. Both evaluated to
    # "no number" on every bar, which every consumer files correctly — and which
    # meant an alert that armed, said nothing, and never fired. Asked of THIS
    # plot's tree with the SAME opts the column below evaluates with; no bars are
    # needed (with no `tf` the decision reads none).
    # ⭐ P0 0F -- THE SAME QUESTION THE SCREENER AND THE BACKTEST ASK BEFORE THEY
    # EVALUATE (`unresolved_scalars`), asked here with NO scalars, because this
    # lane never has any. A scalar is one number per symbol, dated to a nightly
    # snapshot: the lane cannot supply it, and supplying today's value on past
    # bars would fabricate a history. Refused by name instead of arming an alert
    # that reads a hole through a comparison as a permanent "no".
    # ⚠️ Only of a real tree: a missing/falsy one keeps ITS own refusal below.
    scalars_read = (_lane.unresolved_scalars(gate_tree, None)
                    if isinstance(gate_tree, Mapping) else [])
    if scalars_read:
        raise AdmissionRefused(
            "scalar",
            f"{address} {REFUSAL_FRAGMENTS['scalar']} ({', '.join(scalars_read)}): "
            "it is one number per symbol from the nightly snapshot, so an alert "
            "on it would arm and never fire. It works as a screen.")
    # ⭐⭐ (2026-12-23) A CLOCK IS ASKED ABOUT ON THE ALERT'S OWN BARS AND TIMEFRAME (`clock_why`), as the chart asks: this
    # lane is told both now, so what only a timeframe settles is not refused before there is one.
    clocked = _lane.needs_timeframe(tree)
    withheld = tuple(c for c in _lane.whole_series_withheld(gate_tree, [], budget=budget, opts=lane_opts)
                     if c not in _lane.CHART_TIMEFRAME_CODES)
    # ⭐⭐ P0 — AND A PLOT THAT READS A SERIES THIS LANE IS NEVER SUPPLIED. A
    # `sym('SPY', …)` or `ltf(…, '60')` evaluates off `opts["symbols"]` /
    # `opts["lowerTf"]`, and `lane_opts_for` supplies neither — so before P0 the
    # plot armed, evaluated "no number" on every bar (or, in a comparison, a
    # confident 0), and never fired. Refused here, under the SAME gate and with
    # the same sibling rule as a whole-series withholding: it is one.
    # ⭐⭐ PHASE 5 -- ANOTHER SYMBOL IS SUPPLIED NOW. A servable, unambiguous ticker
    # (at most `maxOtherSymbols`) is loaded at EVALUATION from the store the scan
    # reads (`_symbol_bars`), at the alert's own timeframe; anything else keeps a
    # named refusal. The supply check below is asked with the tickers marked
    # supplied, so `ltf` keeps its own refusal unchanged.
    tickers, _lower = _external_reads(gate_tree)
    # ⭐⭐ E106 Unit 8 -- A UCT DATA READ (`sym('UCTA50', close)`, `sym('EV-FIV-D0', close)`) is not another symbol's
    # bars: the server's own data supply (`ast_data_supply`, the chart's twin) places it at evaluation. A read it
    # does not supply is refused here, by name, before the store-ticker gates below can call it an unservable spelling.
    from api.services import ast_data_supply as _fds
    data_syms = _fds.data_reads_in(tickers)
    tickers = tuple(t for t in tickers if t not in data_syms)
    data_why = data_read_refusal(data_syms)
    if data_why:
        raise AdmissionRefused(
            "withheld",
            f"{address} {REFUSAL_FRAGMENTS['withheld']} ({data_why[0]}): {data_why[1]}. An alert on it would arm "
            "and never fire. It still draws on a chart that can supply it.")
    # ⭐ (2026-12-12) its daily reads (`tf(high, 'D')` on a chart below a day), computed on the symbol's finished daily bars
    # (`alert_daily_supply`). A symbol or a UCT series read ONLY there is never loaded at the alert's own timeframe.
    reads_daily = _lane.tree_reads_daily(tree)
    _daily: dict = {}
    _daily_nodes: dict = {}                 # sig -> the daily read nodes themselves (their `inside` flag)

    def _daily_sig(params: Optional[Mapping]) -> tuple:
        return tuple(sorted((k, repr(v)) for k, v in {**dict(params or {}), **_inputs_for(definition, params)}.items()))

    def daily_of(params: Optional[Mapping]) -> Optional[tuple]:
        """What the tree THESE settings bind reads daily: ``(children, tickers inside, tickers beside)``, or None: a daily
        read in an arm the member did not pick needs no daily bars (as the chart, ``knobBind.js``)."""
        if not reads_daily:
            return None
        run_tree, why = tree_for(params)
        if why or run_tree is None:
            return None
        sig = _daily_sig(params)
        if sig not in _daily:
            bound = tree_at_settings(run_tree, definition, params)
            found: list = []
            rest = _lane._with_daily_leaves(bound, found)
            if len(_daily) > 32:
                _daily.clear()
                _daily_nodes.clear()
            _daily_nodes[sig] = [n for n, _name in found]
            _daily[sig] = ([n["args"][0] for n, _name in found], tuple(_lane.daily_read_symbols(bound)),
                           set(_external_reads(rest)[0])) if found else None
        return _daily[sig]

    cross_code = cross_symbol_refusal(tickers)
    supplied_syms = tuple(tickers) if tickers and cross_code is None else ()
    check_opts = (dict(lane_opts, symbols={t: (True,) for t in supplied_syms + data_syms})
                  if supplied_syms or data_syms else lane_opts)
    unsupplied = unsupplied_reads(gate_tree, check_opts)
    if cross_code:
        unsupplied = [cross_code] + [c for c in unsupplied if c != UNSUPPLIED_OTHER_SYMBOL]
    # ⭐⭐ ENGINE 55 — PINE'S MERGED HIGHER-TIMEFRAME READ (`tf_merge`): the week's
    # or month's value appears on the bar that closes it, and whether the newest
    # finished bar closes its period is the next session's date — so on the bar an
    # alert reads the value is withheld (`ast_interpret.tf_merge_mask`). Refused
    # here, under the `withheld` gate and its sibling rule.
    # ⭐⭐ ALERT TF_MERGE (coordinator ruling 2026-11-19, option A) — UNLESS EVERY MERGE IS READ
    # THROUGH A HISTORY OFFSET k >= 1 (`merge_newest_unproven`, static): `x[1]` reads the bar
    # before's merge, which is settled, and the drawing lane draws it on the newest bar (#1996).
    if merge_newest_unproven(gate_tree, compute):
        unsupplied = list(unsupplied) + [_lane.TF_MERGE_NEWEST_CODE]
    if unsupplied:
        raise AdmissionRefused(
            "withheld",
            f"{address} {REFUSAL_FRAGMENTS['withheld']} ({', '.join(unsupplied)}): "
            + _unsupplied_reason(gate_tree, unsupplied)
            + " An alert on it would arm and never fire. It still draws on a "
            "chart that can supply it.")
    if withheld:
        raise AdmissionRefused(
            "withheld",
            f"{address} {REFUSAL_FRAGMENTS['withheld']} ({', '.join(withheld)}): "
            + _withheld_reason(withheld)
            + " An alert on it would arm and never fire. It still draws on a "
            "chart that can answer it.")
    # ⭐⭐ C48 / C45 — THE GATES THE MEMBER DOOR STAMPED ON THIS PLOT
    # (`meta.blockRuns`): a call written in an `if` block, in one arm of a `?:` or
    # on the right of a v6 `and` / `or` keeps a history of only the bars that code
    # runs, and this lane computes it on every bar. The member's chart refuses such
    # a plot, by name, wherever the code runs after a bar it skipped
    # (`engine/blockRuns.js`); this lane asks the same question of the same guards
    # on ITS bars (`block_runs.block_runs_refusal`) — at arm time
    # (`arm_for_alert`) and on every evaluation (`column`), so a verdict the newest
    # bars change is honoured the moment they arrive. Captured with the tree.
    from api.services import block_runs as _block_runs
    gates = _block_runs.block_runs_for(definition, plot_key)

    _instance_gates: dict = {}

    def instance_gate(params: Optional[Mapping]) -> Optional[str]:
        """⭐⭐ (train e95, the 2b bind audit) the admission's gates re-asked of the tree THIS instance's settings bind,
        or None: the scalar, other-symbol, lower-timeframe, merged-timeframe and whole-series gates above. A knob arm
        the member picked that reads what this lane cannot answer is withheld BY NAME, never armed to stay silent.
        None when the settings bind the tree admission was decided on."""
        knobs = _inputs_for(definition, params)
        sig = tuple(sorted(knobs.items()))
        if sig in _instance_gates:
            return _instance_gates[sig]
        bound = tree_at_settings(tree, definition, params)
        why = None
        if bound is not gate_tree and bound != gate_tree:
            codes: list = []
            if isinstance(bound, Mapping) and _lane.unresolved_scalars(bound, None):
                codes.append("scalar")
            mine, _low = _external_reads(bound)
            extra = [t for t in mine if t not in supplied_syms and t not in data_syms]
            extra_data = _fds.data_reads_in(extra)
            extra = [t for t in extra if t not in extra_data]
            if extra:
                codes.append(cross_symbol_refusal(extra) or UNSUPPLIED_OTHER_SYMBOL)
            if extra_data:
                codes.append((data_read_refusal(extra_data) or (_fds.NOT_ON_SERVER, ""))[0])
            codes += [c for c in unsupplied_reads(bound, dict(lane_opts, symbols={t: (True,) for t in mine}))
                      if c not in codes]
            if merge_newest_unproven(bound, compute):
                codes.append(_lane.TF_MERGE_NEWEST_CODE)
            codes += [c for c in _lane.whole_series_withheld(bound, [], budget=budget, opts=lane_opts)
                      if c not in codes and c not in _lane.CHART_TIMEFRAME_CODES]
            if codes:
                why = (f"{address} {REFUSAL_FRAGMENTS['withheld']} ({', '.join(codes)}): at this setting the "
                       "indicator reads what the alert lane cannot answer ("
                       + (_unsupplied_reason(bound, codes) or "a series it is never handed")
                       + "). An alert on it would arm and never fire. It still draws on a chart that can supply it.")
        if len(_instance_gates) > 32:
            _instance_gates.clear()
        _instance_gates[sig] = why
        return why

    def block_runs_refusal(bars: list, params: dict, opts: Optional[Mapping] = None) -> Optional[str]:
        """Why this plot is withheld on ``bars`` (the gate's own sentence), or None."""
        if not gates:
            return None
        from api.services import ast_interpret
        return _block_runs.block_runs_refusal(
            definition, plot_key,
            lambda guard: ast_interpret.interpret(guard, bars, inputs=_inputs_for(definition, params),
                                                  budget=budget, opts=dict(opts) if opts else lane_opts))

    def run_opts_for(bars: list, tf: Optional[str], sym: Optional[str] = None,
                     params: Optional[Mapping] = None) -> Optional[dict]:
        """The opts this plot's tree evaluates with on ``bars`` -- ``None`` where it
        cannot evaluate at all: it reads another symbol and no timeframe says at which
        resolution (no number on any bar, never the alert's own symbol in its place).
        ⛔ ONE reader, for the column AND for every check of its gates, so a gate is
        never asked under opts the plot itself was not computed with."""
        daily = daily_of(params)
        months, late = month_days(bars, tf, sym)
        if late is not None:
            return None
        base = dict(lane_opts, **_lane.timeframe_opts_for(tree, tf))
        if not supplied_syms and not data_syms and not daily:
            return dict(base, **months)
        if not tf:
            return None
        frames = dict(months)
        if daily:
            frame, why = daily_frame(bars, tf, sym, params)
            if why is not None:
                return None
            frames.update(tf=tf, frames={_lane.DAILY_READ: frame})
        # ⭐ L3 (review round 2) — `bars or []`: the evaluator's fetch may hand back None
        want = min(_SYMBOL_MAX_BARS, len(bars or []) + int(getattr(fn, "lookback", 0) or 0))
        here = [t for t in supplied_syms if not daily or t in daily[2]]
        data_here = tuple(t for t in data_syms if not daily or t in daily[2])
        symbols = {t: _symbol_bars(t, tf, want) for t in here}
        for t in _live_others(here, tf, sym):
            # ⭐⭐ (2026-12-22) the proven bars bars-api keeps, not whatever web's store holds (`alert_other_symbols`); arming
            # asks only whether it can be computed, on the stored ones
            from api.services import alert_daily_supply, alert_other_symbols
            alert_other_symbols.want(store_ticker(t), tf, bars[0].get("t") if bars else None)
            if alert_other_symbols.refusal(store_ticker(t)):
                return None
            if not alert_daily_supply.is_arming():
                symbols[t] = alert_other_symbols.bars_at(store_ticker(t), tf, symbols[t])
        if data_here:
            # ⭐⭐ Unit 8 -- the data reads, placed on THESE bars as the chart places them (a late feed's bars
            # withheld). ⛔ One read not in hand (a timeframe it is not read on, a document still gathering, a store
            # with no rows) and the plot is UNKNOWN on every bar: never computed with a hole read as a number.
            got, refused = _fds.supply(data_here, list(bars or []), tf=tf, symbol=sym)
            if refused:
                return None
            symbols.update(got)
        return dict(dict(base, symbols=symbols), **frames)

    month_syms = _lane.month_read_symbols(tree)

    def month_days(bars: list, tf: Optional[str], sym: Optional[str]) -> tuple:
        """(2026-12-22) The days a month read (``tf(x, 'M')``) on a WEEKLY alert is computed on, as the chart's is: ``(opts, None)``,
        or ``({}, (code, sentence))`` while the newest finished week is not confirmed whole."""
        if not month_syms or not sym or str(tf or "").strip().upper() != "W":
            return {}, None
        days = _days_inside_supply(sym, bars, "W")
        try:
            return {"tf": "W", "monthDays": {"bars": days(""), "symbols": {t: days(t) for t in month_syms if t}}}, None
        except _lane.TableRefusal as exc:
            return {}, (exc.guard, str(exc))

    def live_others(tf: Optional[str], sym: Optional[str], params: Optional[Mapping]) -> tuple:
        """(2026-12-22) The other symbols whose bars of TODAY this plot reads at these settings: at the alert's own timeframe,
        or their day as it forms. ``()`` with ``ALERT_OTHER_SYMBOLS_INTRADAY_ENABLED`` off."""
        daily = daily_of(params)
        names = [t for t in supplied_syms if not daily or t in daily[2]]
        if daily:
            names += [t for n in _daily_nodes.get(_daily_sig(params), []) if isinstance(n, Mapping) and n.get("inside")
                      for t in _lane.daily_read_symbols(n) if t not in data_syms]
        return _live_others(names, tf, sym)

    def daily_frame(bars: list, tf: Optional[str], sym: Optional[str], params: Optional[Mapping] = None) -> tuple:
        """``(frame, None)`` or ``(None, (code, sentence))``: the finished daily bars this plot's daily reads need here."""
        children, daily_syms, _beside = daily_of(params)
        # ⭐⭐ (2026-12-21) a read of the day the bar is INSIDE (``inside``) reads today as it forms (``frame_for``'s
        # ``forming``): its own symbol's from the alert's own bars, another symbol's refused by name
        inside_nodes = [n for n in _daily_nodes.get(_daily_sig(params), []) if isinstance(n, Mapping) and n.get("inside")]
        # (2026-12-21) a read naming the alert's OWN symbol (``NVDA|D|close|now`` on an NVDA alert) is its own day
        own_names = {str(sym or "").strip().upper(), str(store_ticker(sym) if sym else "").strip().upper()} - {""}
        inside_syms = sorted({t for n in inside_nodes for t in _lane.daily_read_symbols(n)} - own_names)
        forming = any(set(_lane.daily_read_symbols(n)) <= own_names for n in inside_nodes)
        if not _lane.is_below_a_day(tf):
            return None, (DAILY_READ_ON_DAYS, "it reads a daily value the way a chart below a day shows it (the last "
                                              "finished day on each bar), and this alert is on bars of a day or longer")
        if not sym:
            return None, (_lane.DAILY_READ_NO_DAILY_BARS, "this run names no symbol to read daily bars of")
        from api.services import alert_daily_supply
        frame, why = alert_daily_supply.frame_for(
            sym, [t for t in daily_syms if t not in data_syms], [t for t in daily_syms if t in data_syms], list(bars or []),
            forming=forming, forming_others=inside_syms, own_names=sorted(own_names), tf=tf)
        if why is not None:
            return None, why
        if gates and "judged" in frame.get("today", {}):
            frame["today"]["judged"] = None        # its gate reads every bar (`block_runs_refusal`)
        for child in children:
            short = _lane.unresolved_lookback(child, frame["bars"])
            if short:
                return None, (_lane.DAILY_READ_NO_DAILY_BARS, "UCT holds %d finished daily bars for %s, %d fewer than it reads"
                              % (len(frame["bars"]), sym, short))
        return frame, None

    def daily_why(bars: list, params: Optional[Mapping], tf: Optional[str], sym: Optional[str]) -> Optional[tuple]:
        """``(code, sentence)`` when this plot's daily reads have nothing to be computed on here, or None."""
        why = daily_frame(bars, tf, sym, params)[1] if tf and daily_of(params) else month_days(bars, tf, sym)[1]
        return why or clock_why(bars, params, tf, sym)

    def clock_why(bars: list, params: Optional[Mapping], tf: Optional[str], sym: Optional[str]) -> Optional[tuple]:
        """``(code, sentence)`` when the clock this plot reads answers on no bar of this alert, or None: the chart's own
        decision (``whole_series_withheld``), on these bars and this timeframe. ⚰️ A daily alert on `hour` armed, read
        blank on every bar and never said so."""
        run_tree, moved = tree_for(params) if clocked and tf and bars else (None, None)
        run_opts = run_opts_for(bars, tf, sym, params) if run_tree is not None and not moved else None
        if run_opts is None:
            return None
        codes = _lane.whole_series_withheld(tree_at_settings(run_tree, definition, params), bars,
                                            _inputs_for(definition, params), budget, opts=run_opts)
        return (", ".join(codes), _withheld_reason(codes).rstrip(".")) if codes else None

    def withheld(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
                 sym: Optional[str] = None) -> Optional[str]:
        """⭐⭐ C48 / C45 (review round 2, L1 + M2) -- why this plot is withheld on
        ``bars`` under THE ALERT'S OWN params and timeframe, or None: the gate's own
        sentence. The one check behind three callers -- ``column`` per evaluation (it
        shares the opts it computed), ``arm_for_alert`` before the row is inserted,
        and ``indicator_alert_service.diagnose`` when an armed alert has gone quiet --
        so all three answer one question the same way. ⚰️ The arm path asked with
        ``params = {}`` and the lane's bare opts, so an alert armed with a member's
        own inputs was proven on a plot it would never evaluate."""
        # ⭐ SETTINGS PARITY (2a): a parameter setting the bounds refuse is withheld by name.
        _t, param_why = tree_for(params)
        if param_why:
            return param_why
        # ⭐ (2026-12-12) a daily read with nothing to compute it on here: by its own sentence (the bars are not held, the
        # last finished day is not confirmed yet, the alert is on daily bars), asked again at the next evaluation
        why_d = daily_why(bars, params, tf, sym)
        if why_d is not None:
            return _daily_sentence(why_d)
        why_o = _live_others_why(live_others(tf, sym, params), tf, bars)
        if why_o is not None:
            return why_o
        # ⭐⭐ Unit 8 -- a data read on a timeframe the server does not read it on is withheld by name (a static
        # fact of the alert); a document still gathering or a late feed is not (it answers again when it lands)
        if data_syms and tf:
            for t in data_syms:
                if daily_of(params) and t not in daily_of(params)[2]:
                    continue                    # read on the daily bars, where it is supplied
                why_t = _fds.lane_refusal(t, tf)
                if why_t:
                    return (f"{address} {REFUSAL_FRAGMENTS['withheld']} ({why_t[0]}): {why_t[1]}. An alert on it "
                            "would arm and never fire. It still draws on a chart that can supply it.")
        if not gates:
            return None
        run_opts = run_opts_for(bars, tf, sym, params)
        if run_opts is None:
            return None
        return block_runs_refusal(bars, dict(params or {}), run_opts)

    def blank_why(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
                  sym: Optional[str] = None) -> Optional[tuple]:
        """⭐⭐ (2026-12-28, seen on production) ``(code, sentence)`` for why this plot has NO VALUE on any of ``bars``
        when the engine itself can say, else None. The question a TABLE asks of a blank column
        (``definition_recheck.compute_columns``); ``column`` is not changed by it.

        ⚰️ In a daily table the owner's "Trend" (a `tf` read of 'D'), "1 Hour 50 EMA" (a `tf` read of '60') and
        "All-Time High" (960 bars back) each showed "no value on the newest closed bar". ``column`` answers ``None``
        on every bar for all three: the first has no daily frame on daily bars, the second is not told the timeframe
        (``call_series`` states it only to a plot that reads a clock, a symbol or data) so the engine answers a blank
        where it would refuse by name, the third is asked before evaluating. Three reasons, each known, each dropped."""
        run_tree, param_why = tree_for(params)
        if param_why:
            return ("settings", str(param_why))
        if run_tree is None:
            return None
        why_d = daily_why(bars, params, tf, sym)
        if why_d is not None:
            return why_d
        bound = tree_at_settings(run_tree, definition, params)
        if tf and not _lane.is_below_a_day(tf):
            below = sorted({str(n.get("value")) for n in _walk_nodes(bound)
                            if n.get("type") in ("tf", "tf_live", "tf_merge") and _lane.is_below_a_day(n.get("value"))},
                           key=int)
            if below:
                return (BLANK_LOWER_TIMEFRAME,
                        "it reads %s (`tf` of %s), and these bars are a day or longer: shorter bars cannot be made out "
                        "of longer ones. It draws on a chart below %s minutes"
                        % (" and ".join("the %s-minute timeframe" % c for c in below),
                           ", ".join("'%s'" % c for c in below), below[0]))
        if daily_of(params):
            bound = _lane._with_daily_leaves(bound, [])
        short = _lane.unresolved_lookback(bound, bars)
        if short:
            return (BLANK_SHORT_HISTORY, "%s: %d more bars are needed" % (BLANK_SHORT_WORDS, short))
        return None

    def column(bars: list, params: dict, tf: Optional[str] = None, sym: Optional[str] = None) -> list:
        from api.services import ast_interpret
        # 🔴 NOT COMPUTABLE IS NOT ZERO, AND THE COMPARISON IS WHERE IT STOPS
        # BEING VISIBLE. `interpret` pads a warmup with NaN and `_cmp` answers 0
        # against a NaN, so a tree the series cannot answer — `close >
        # sma(close, 300)` on 200 bars — returns 200 finite `0.0`s and zero
        # `None`s: a confident, permanent "no" to a question this lane cannot
        # ask. The honest answer is that there is no number yet, and `None` is
        # this lane's word for that (see `_last_finite`). Asked BEFORE evaluating,
        # exactly as `unresolved_scalars` is asked before a scan evaluates.
        # ⭐ SETTINGS PARITY (2a): the tree for THIS alert's parameter settings.
        run_tree, param_why = tree_for(params)
        if param_why:
            return [None] * len(bars)
        # ⭐ (train e95, the 2b bind audit) the history THIS setting's arm reads: an unpicked knob arm's longer lookback
        # never withholds the column (the evaluator prunes it at these inputs)
        at_settings = tree_at_settings(run_tree, definition, params)
        if daily_of(params):
            # a daily read's history is counted in DAYS (`daily_frame`), never in the alert's own bars
            at_settings = _lane._with_daily_leaves(at_settings, [])
        short = ast_interpret.unresolved_lookback(at_settings, bars)
        if short:
            return [None] * len(bars)
        # ⛔ NO TIMEFRAME, NO OTHER SYMBOL: its bars cannot be read at the alert's
        # resolution, so every bar is UNKNOWN -- never the alert's own symbol in its
        # place (`run_opts_for`).
        run_opts = run_opts_for(bars, tf, sym, params)
        if run_opts is None:
            return [None] * len(bars)
        out = ast_interpret.interpret(run_tree, bars,
                                      inputs=_inputs_for(definition, params),
                                      budget=budget, opts=run_opts)
        if len(out) != len(bars):
            raise AssertionError(
                f"{address}: series is {len(out)} long for {len(bars)} bars. "
                "A shorter column shifts every bar index silently and the "
                "closed-bar lane would read the wrong bar forever.")
        # ⭐⭐ C48 / C45 — withheld on THESE bars, as the member's chart withholds
        # it: no number on any bar (`None`), never the every-bar value. Asked AFTER
        # the plot's own tree, with its own inputs and opts (the chart's order).
        if gates and block_runs_refusal(bars, params, run_opts):
            return [None] * len(bars)
        # ⚠️ NaN -> None AT THE BOUNDARY. `interpret` pads a warmup window with
        # NaN; `_evaluate_one_closed` reads `series[i] is None` as "no number
        # yet" and hands anything else to `check_condition`, where every
        # comparison against NaN is False — a formula that silently never fires
        # instead of one that reports it has no number. The two must not be
        # conflated where the lanes meet.
        # ⭐⭐ (2026-12-22) and no value from the first bar another symbol's feed is not proven through (a comparison with a
        # missing number answers 0, a "no" nobody computed): those bars are judged when it is
        return _until_ready([None if (v is None or (isinstance(v, float) and math.isnan(v)))
                             else v for v in out], bars, tf, live_others(tf, sym, params))

    def fn(bars: list, params: dict, tf: Optional[str] = None, sym: Optional[str] = None) -> Optional[float]:
        col = column(bars, params, tf, sym)
        if data_syms:
            # ⛔⛔ Unit 8 -- A PLOT READING UCT DATA ANSWERS FOR THE NEWEST BAR OR NOT AT ALL. `_last_finite` walks
            # back past a withheld bar to an older number; for a late feed that older number IS the stale value the
            # chart refuses to draw, so the forming lane would fire on it. The newest bar's value, or None.
            last = col[-1] if col else None
            return float(last) if isinstance(last, (int, float)) and math.isfinite(last) else None
        return _last_finite(col)

    column.__name__ = f"_user_column_{def_id}_{plot_key}"
    fn.__name__ = f"_user_value_{def_id}_{plot_key}"
    fn.column = column                                  # type: ignore[attr-defined]
    # ⭐ C48 / C45 — the plot's gates: `withheld` under an alert's own params and tf
    # (the arm path and the silent-alert diagnosis), `block_runs_refusal` under opts
    # a caller states
    fn.block_runs_refusal = block_runs_refusal          # type: ignore[attr-defined]
    fn.withheld = withheld                              # type: ignore[attr-defined]
    fn.blank_why = blank_why                            # type: ignore[attr-defined]
    # ⭐ PHASE 5 -- the other symbols this plot reads: the evaluator passes the
    # alert's timeframe (``tf=``) to a function that names any.
    fn.reads_symbols = supplied_syms                    # type: ignore[attr-defined]
    column.reads_symbols = supplied_syms                # type: ignore[attr-defined]
    # ⭐⭐ Unit 8 -- the UCT data reads this plot reads: the evaluator passes the timeframe AND the symbol
    # (`call_series`), because a financial-door read is placed from the alert symbol's own document
    fn.reads_data = data_syms                           # type: ignore[attr-defined]
    # (2026-12-23) it reads the chart's clock, calendar or timeframe: `call_series` hands it the alert's timeframe
    fn.reads_clock = column.reads_clock = clocked       # type: ignore[attr-defined]
    column.reads_data = data_syms                       # type: ignore[attr-defined]
    # ⭐ (2026-12-12) the other symbols its daily reads name (``()``: the alert's own only), None when it reads none:
    # `call_series` hands it the symbol, and `alert_bars_freshness` keeps those daily series confirmed
    fn.reads_daily = (tuple(t for t in _lane.daily_read_symbols(tree) if t not in data_syms)
                      if reads_daily else None)         # type: ignore[attr-defined]
    column.reads_daily = fn.reads_daily                 # type: ignore[attr-defined]
    # (2026-12-22) it reads months: a weekly alert hands it the timeframe and the symbol (`call_series`), and
    # `alert_bars_freshness` keeps those daily series confirmed
    fn.reads_months = column.reads_months = (           # type: ignore[attr-defined]
        tuple(t for t in month_syms if t) if month_syms else None)
    fn.daily_why = daily_why                            # type: ignore[attr-defined]
    # ⭐ THE TREE'S OWN DECLARED HISTORY, CARRIED ON THE ADMITTED OBJECT. The
    # evaluator sizes its bar fetch from this BEFORE it fetches, and a second
    # resolution of the definition to answer "how much past does it need" would
    # be a second reading of a stored blob that `forget` + re-admission exists to
    # make singular. Computed once, at admission, off the SAME captured tree the
    # column evaluates.
    try:
        from api.services import ast_interpret
        fn.lookback = ast_interpret.max_lookback(tree)   # type: ignore[attr-defined]
    except Exception:                                    # noqa: BLE001
        fn.lookback = None                               # type: ignore[attr-defined]
    return fn


def _with_line(fn: Any, user_id: Any, def_id: str, plot_key: str,
               version: Any = None) -> Any:
    """⭐ 2026-11-02 -- stamp the LINE a value function computes, by identity rather
    than by key (`user_definitions.line_identities`, the row's `line_ids` column).
    The registry is keyed by ADDRESS, so two alert rows bound to two different
    lines that shared one key would share this object; `_check_line` compares each
    row's `plot_uid` with it."""
    from api.services import user_definitions as _ud
    fn.line_id = _ud.line_identities(user_id, def_id, version).get(plot_key)  # type: ignore[attr-defined]
    return fn


# ─── (2026-12-12) WHAT A SCRIPT DRAWS IS A SIGNAL: markers, arrows and shaded bars ─────────────────────────────
#
# ⭐⭐ ALERTS THAT FIRE WHEN THE CHART SAYS. A JavaScript or Pine document's marker (`plotshape`, `plotchar`, a
# `marker` output, each half of `plotarrow`) and its shaded background / bar colour are what a member SEES as the
# indicator's signal, and until now the panel offered each one only as a NUMBER to type a level for: a marker that
# returns the bar's low read "crosses above <price>", a background read "is above <a packed colour word>". The chart
# draws a mark where the column is a finite number above 0 (`engine/alertMarks.js::marks`, the marker painter's own
# predicate) and shades where the colour word is a finite one that is not fully transparent; the alert now reads the
# SAME yes/no (`signal_column`), offered as a signal (`output_type: "events"`, the trigger policies), and each marked
# bar is its own fire (`alert_fired_log.fire_key(per_bar=True)`), as the chart draws one mark per bar.
# A formula's plot keeps its own typing (`alert_trigger_policy.output_type_of`: a {0, 1, unknown} condition).
# Held equal to the chart by `tests/test_alert_chart_parity.py`.
DRAWN_MARKS = "marks"
DRAWN_PAINT = "paint"
#: the engine's packed colour word (`jsLane/prelude.js::__pack`, `runtime/colours.js`): 0xTTBBGGRR, TT = transparency
_PACKED_ALPHA = 16777216
_FULLY_TRANSPARENT = 255


def _paint_columns(definition: Mapping[str, Any]) -> set:
    """The plot keys a definition's background / bar-colour paints read their colour from."""
    out = set()
    for paint in definition.get("paints") or []:
        if isinstance(paint, Mapping) and isinstance(paint.get("colorMode"), str) \
                and paint["colorMode"].startswith("column:") and "colorPacked" in paint:
            out.add(paint["colorMode"][len("column:"):])
    return out


def colour_columns(definition: Mapping[str, Any]) -> set:
    """Hidden plot keys that hold only a packed COLOUR word for another plot (a line's colour by bar, a fill's colour):
    a colour is not a value, and they are offered no alert (a paint's own column is a drawn signal instead)."""
    out = set()
    for p in definition.get("plots") or []:
        if not isinstance(p, Mapping):
            continue
        for holder in (p, p.get("fill") if isinstance(p.get("fill"), Mapping) else None):
            mode = holder.get("colorMode") if holder else None
            if isinstance(mode, str) and mode.startswith("column:") and "colorPacked" in holder:
                out.add(mode[len("column:"):])
    return out - _paint_columns(definition)


def drawn_signal(definition: Mapping[str, Any], plot_key: str) -> Optional[str]:
    """``DRAWN_MARKS`` for a script / runtime plot the chart draws as marks, ``DRAWN_PAINT`` for one it shades bars
    with, else ``None`` (a line, a formula plot)."""
    from api.services import script_definitions as _sd
    if not (_sd.is_script(definition) or is_runtime_document(definition)):
        return None
    if plot_key in _paint_columns(definition):
        return DRAWN_PAINT
    for p in definition.get("plots") or []:
        if isinstance(p, Mapping) and str(p.get("key")) == plot_key and isinstance(p.get("marker"), Mapping):
            return DRAWN_MARKS
    if is_runtime_document(definition) and _runtime_call_of(definition, plot_key) in _RUNTIME_EVENT_CALLS:
        return DRAWN_MARKS
    return None


#: the Pine calls whose output is an event on each bar it is true: a mark (`plotshape`, `plotchar`) or a declared
#: alert condition (`alertcondition`, which TradingView alerts on at every bar close it is true)
_RUNTIME_EVENT_CALLS = ("alertcondition", "plotshape", "plotchar")


def _runtime_call_of(definition: Mapping[str, Any], plot_key: str) -> Optional[str]:
    """The Pine call a runtime document's plot comes from, read off the stamp its member door writes
    (`meta.runtimeOutputSignature[compute.outputs[key]]`, ``"<call>:<id>"``), or ``None`` (an unstamped document)."""
    index = ((definition.get("compute") or {}).get("outputs") or {}).get(plot_key)
    sig = (definition.get("meta") or {}).get("runtimeOutputSignature")
    if isinstance(index, bool) or not isinstance(index, int) or not isinstance(sig, list) or not 0 <= index < len(sig):
        return None
    entry = sig[index]
    return entry.split(":", 1)[0] if isinstance(entry, str) else None


def _shown(kind: str, v: Any) -> bool:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return False
    if kind == DRAWN_PAINT:
        return int(v) // _PACKED_ALPHA < _FULLY_TRANSPARENT
    return v > 0


def signal_column(kind: str, column: Sequence[Any]) -> list:
    """A drawn signal's column as the yes/no the chart shows: 1.0 where it draws, 0.0 where it does not. A bar with no
    mark is "not marked", never unknown: the chart draws nothing there, and that is the answer."""
    return [1.0 if _shown(kind, v) else 0.0 for v in column]


def drawn_signal_of_alert(alert: Mapping[str, Any]) -> Optional[str]:
    """The drawn-signal kind of an alert row's plot (`drawn_signal`), or ``None``: a built-in, a formula plot, a line,
    or a definition that can no longer be read (its admission names that, never this)."""
    address = alert.get("indicator")
    if not is_user_address(address) or is_alert_calls_address(address):
        return None
    from api.services import user_definitions
    def_id, plot_key = split_user_address(address)
    try:
        row = user_definitions.get(alert.get("user_id"), def_id, None)
    except Exception:  # noqa: BLE001
        return None
    definition = (row or {}).get("definition") if row else None
    return drawn_signal(definition, plot_key) if isinstance(definition, Mapping) else None


def guide_levels(definition: Mapping[str, Any]) -> list:
    """The levels a definition draws as guides (`hlines` plots: Pine's `hline`, a JavaScript `hline` output, a
    formula's 70/30), in order, once each: offered beside each of its lines as the levels to alert at."""
    out: list = []
    for p in definition.get("plots") or []:
        if isinstance(p, Mapping) and p.get("style") == "hlines":
            for v in p.get("levels") or []:
                if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v not in out:
                    out.append(v)
    return out


def is_guide_plot(plot: Any) -> bool:
    """A level-line guide (`hlines`): drawn at fixed values, never a value an alert can watch."""
    return isinstance(plot, Mapping) and plot.get("style") == "hlines"


# ─── W5-T13: A RUNTIME DOCUMENT ON THE ALERT LANE ────────────────────────────
#
# ⭐ `docs/pine/SERVER-RUNTIME-DESIGN.md` 5.1 / 5.2 / 3.7. A stored `compute.kind ==
# "runtime"` document (a Pine script drawn bar by bar) is computed by the separate
# pine-runtime service, reached ONLY through `runtime_server_lane.runtime_column_fn`
# (W5-T11), which asks the stored verdict and `runtime_definitions.server_lane_refusal`
# on EVERY call before any network call. This block adds what the ALERT lane owns:
# the arm-time run (`_gate_runtime_service`, replacing `_gate_cross_lane`), the value
# function (`_make_runtime_value_fn`, beside `_make_value_fn`), the bar-time unit the
# wire carries (`runtime_wire_bars`), the window (`runtime_window_for_alert`) and the
# cycle's ONE request per (sym, tf) group and definition (`runtime_cycle_batch`).
#
# ⛔ v1 EVALUATES CLOSED BARS ONLY (ruling Q3): the bars sent end at the newest CLOSED
# bar (`indicator_alert_evaluator.closed_bar_index`, the closed lane's own reader) and
# the client stamps `newestBarIsForming: false`. A bar still forming is never sent, so
# no value the service returns can describe it; its slot in the column is `None`.

#: The service profile the alert lane runs under (design 3.2 / 3.4: alert priority, 15 s).
RUNTIME_LANE = "alert"

#: The timeframes whose store key is a calendar DATE (`bars_sqlite`: a ``YYYYMMDD`` int).
RUNTIME_DATE_TFS = ("D", "W", "M")

#: ⭐ The profile window a runtime document reads (design 5.1: "5,000 D / 32,768
#: intraday"), because it has no tree whose lookback could be measured. 32,768 is the
#: runtime's own `HISTORY` limit (`engine/runtime/limits.js` `DEFAULT_LIMITS`), held equal
#: by a rail, and the service's `bars.n` ceiling (design 3.2).
RUNTIME_WINDOW_DATE = HISTORY_WINDOW_BARS
RUNTIME_WINDOW_INTRADAY = 32768

#: ⭐⭐ (e100, coordinator ruling 2026-11-26) A DAILY RUNTIME ALERT RUNS ON THE CHART'S HISTORY. The member's daily
#: chart runs a script from the stock's listing (``historyFromListing`` true, every bar) whenever its first bar is
#: the listing day; this lane ran the last 5,000 bars with it false, and 18-21% of the comparable scripts the chart
#: draws were refused there (``runtime:warmup-never-converges``; measured on SPY 1D 8,509 bars and JPM 1D 14,546).
#: So a daily runtime alert FETCHES up to the runtime's own history limit (the service's ``bars.n`` ceiling, the
#: number ``RUNTIME_WINDOW_INTRADAY`` is already held equal to ``limits.js`` by a rail), enough to reach the listing,
#: and each run decides from the bars it is handed (``runtime_run_bars``): bar 0 on the symbol's FINAL first-trade
#: day (``listing_history.from_listing_for``, the chart's rule ported) runs every bar with ``historyFromListing``
#: true; anything else is the CURTAIN, the most recent ``RUNTIME_WINDOW_DATE`` bars with it false, byte-for-byte the
#: job this lane sent before. Weekly / monthly / intraday are unchanged.
RUNTIME_LISTING_REACH = RUNTIME_WINDOW_INTRADAY

#: The cycle's batch for the (sym, tf) group being evaluated, or None (see
#: `runtime_cycle_batch`). A context variable, so a batch never leaks into another
#: thread's evaluation.
_RUNTIME_BATCH: contextvars.ContextVar = contextvars.ContextVar("alert_runtime_batch", default=None)


def is_runtime_document(definition: Any) -> bool:
    """Is this a runtime-lane document? The store's own reader, never retyped."""
    from api.services import runtime_definitions
    return bool(runtime_definitions.is_runtime(definition))


def runtime_window(tf: Any) -> int:
    """How many bars a runtime alert on ``tf`` FETCHES (design 5.1; e100: a daily one reaches for the listing,
    ``RUNTIME_LISTING_REACH``). How many a run is SENT is the run's own decision (``runtime_run_bars``)."""
    tf = str(tf or "")
    if tf == listing_history.LISTING_TF:
        return RUNTIME_LISTING_REACH
    return runtime_curtain(tf)


def runtime_curtain(tf: Any) -> int:
    """The most recent bars a run NOT from the listing is sent: the window this lane always sent (design 5.1)."""
    return RUNTIME_WINDOW_DATE if str(tf or "") in RUNTIME_DATE_TFS else RUNTIME_WINDOW_INTRADAY


def runtime_output_keys(definition: Mapping[str, Any]) -> list:
    """The plot keys a runtime document computes (`compute.outputs`, in order). A plot
    with no output (drawn by the run's objects) is not a value an alert can watch."""
    outputs = (definition.get("compute") or {}).get("outputs") or {}
    return [str(k) for k in outputs]


#: ⭐ TRACK 6, AL3 -- THE ALERT TARGET FOR A RUNTIME DOCUMENT'S alert() CALLS: ``<def_id>.__alert``.
#: No stored plot can be spelled so (a plot key starts with a letter: `runtime_definitions._PLOT_KEY_RE`),
#: so it never collides with a real plot. Its value on a closed bar is 1 when the script called alert()
#: on that bar, else 0; the trigger is ``is_true`` only (`alert_trigger_policy.admit_request`), and each
#: closed bar with an event is its OWN fire (`alert_fired_log.fire_key(per_bar=True)`), carrying the
#: script's message (`alert_calls_message`), truncated to ``ALERT_CALLS_MESSAGE_MAX``.
ALERT_CALLS_KEY = "__alert"
ALERT_CALLS_MESSAGE_MAX = 512
_ALERT_CALL_RE = re.compile(r"(?<![\w.])alert\s*\(")
#: (coverage item 2) a JavaScript document's alert call: ``bar.alert(message)`` (`jsLane/prelude.js`)
_SCRIPT_ALERT_CALL_RE = re.compile(r"(?<!\w)bar\s*\.\s*alert\s*\(")


def is_alert_calls_address(address: Any) -> bool:
    """Is ``address`` a runtime document's alert() target (``<def_id>.__alert``)?"""
    return isinstance(address, str) and is_user_address(address) \
        and split_user_address(address)[1] == ALERT_CALLS_KEY


def runtime_offers_alert_calls(definition: Mapping[str, Any]) -> bool:
    """Does this runtime document's source call ``alert()``? Read off the source with its ``//``
    comments cut (``alertcondition`` is not ``alert``). It decides only whether the target is
    OFFERED: the run's own record decides whether it ever fires.
    (coverage item 2, 2026-12-06) A JavaScript document offers it when its source calls ``bar.alert(``."""
    from api.services import script_definitions as _sd
    script = _sd.is_script(definition)
    if not script and not is_runtime_document(definition):
        return False
    src = (definition.get("compute") or {}).get("source")
    if not isinstance(src, str):
        return False
    code = "\n".join(line.split("//", 1)[0] for line in src.splitlines())
    return bool((_SCRIPT_ALERT_CALL_RE if script else _ALERT_CALL_RE).search(code))


#: (coverage item 2, 2026-12-06) what the catalogue calls a script's own alert target, in its lane's words: a
#: JavaScript document calls ``bar.alert(message)``, a Pine document ``alert(message)``. Each fire carries the
#: script's own message, so the member reads that it is a custom-message alert.
ALERT_CALLS_LABEL_JS = "the script's bar.alert() messages"
ALERT_CALLS_LABEL_PINE = "the script's alert() calls"


def alert_calls_label(definition: Mapping[str, Any], def_id: str) -> str:
    """The catalogue label of ``<def_id>.__alert``: ``<name>: the script's bar.alert() messages`` for a JavaScript
    document, ``<name>: the script's alert() calls`` for a Pine runtime document."""
    from api.services import script_definitions as _sd
    words = ALERT_CALLS_LABEL_JS if _sd.is_script(definition) else ALERT_CALLS_LABEL_PINE
    return f"{_definition_label(definition, def_id)}: {words}"


def runtime_alert_keys(definition: Mapping[str, Any]) -> list:
    """Every target an alert on a runtime document may watch: its plots (`runtime_output_keys`),
    then ``ALERT_CALLS_KEY`` when its source calls alert()."""
    return runtime_output_keys(definition) + ([ALERT_CALLS_KEY] if runtime_offers_alert_calls(definition) else [])


def _runtime_want(key: str) -> str:
    """The ``want`` entry a target is asked under: a plot by its key, the alert() target as ``#alerts``."""
    from api.services import pine_runtime_codec as codec
    return codec.ALERTS_WANT if key == ALERT_CALLS_KEY else key


def runtime_inputs_for(definition: Mapping[str, Any], params: Optional[Mapping]) -> dict:
    """The script's inputs for one alert: the row's ``params_json`` restricted to the
    inputs the document DECLARES (``inputs[].key``). The runtime reads the same keys and
    drops every other one itself (`runtimeInputs.js::runtimeInputValues`), so the
    restriction moves no value; it keeps an unrelated field a client wrote from being
    sent (and refused by the client as a malformed input)."""
    declared = {str(s.get("key")) for s in (definition.get("inputs") or [])
                if isinstance(s, Mapping) and s.get("key")}
    return {str(k): v for k, v in dict(params or {}).items() if str(k) in declared}


#: ⭐ SETTINGS PARITY (timeframe, Engine 77, #1831) -- a runtime document declares its timeframe inputs as
#: settings ON LOAD only (`runtime/runtimeInputs.js::withTimeframeInputs`, never stored), so this lane, which
#: reads the STORED document, has no declared key for one and would run the author's timeframe. An alert on a
#: script whose timeframe setting is moved is therefore withheld by name, never computed at another timeframe.
TIMEFRAME_SETTING_GUARD = "setting:timeframe-moved"
_SP = "[ \t]"   # a blank on one line (never a newline)
_TF_INPUT_RX = re.compile(
    "^" + _SP + "*(?:(?:var|varip)" + _SP + "+)?(?:(?:simple|const|series|input)" + _SP + "+)?(?:string"
    + _SP + "+)?([A-Za-z_][A-Za-z0-9_]*)" + _SP + "*=" + _SP + "*input[.]timeframe" + _SP + "*[(]", re.M)
_TF_LEGACY_RX = re.compile(
    "^" + _SP + "*([A-Za-z_][A-Za-z0-9_]*)" + _SP + "*=" + _SP + "*input" + _SP + "*[(]"
    + "(?=[^\n]*[^A-Za-z0-9_.]type" + _SP + "*=" + _SP + "*(?:input[.])?(?:resolution|timeframe)(?![A-Za-z0-9_]))",
    re.M)
_TF_DEFAULT_RX = re.compile(_SP + "*(?:defval" + _SP + "*=" + _SP + "*)?(['\"])(.*?)\\1")


def runtime_timeframe_inputs(definition: Mapping[str, Any]) -> dict:
    """``{Pine name: author's default text or None}`` for every timeframe input of a runtime document's
    script (``compute.source``). Over-reads, never under-reads: a name whose default is not a literal
    maps to ``None``, and any value given for it counts as moved."""
    src = ((definition or {}).get("compute") or {}).get("source")
    if not isinstance(src, str) or not src:
        return {}
    out: dict = {}
    for rx in (_TF_INPUT_RX, _TF_LEGACY_RX):
        for m in rx.finditer(src):
            d = _TF_DEFAULT_RX.match(src, m.end())
            out.setdefault(m.group(1), d.group(2) if d else None)
    return out


def runtime_timeframe_moved(definition: Mapping[str, Any], params: Optional[Mapping]) -> Optional[str]:
    """Why an alert on this runtime document is withheld for a moved timeframe setting, or ``None``."""
    given = dict(params or {})
    for name, default in runtime_timeframe_inputs(definition).items():
        v = given.get(name)
        if isinstance(v, str) and v != default:
            at = f" ({default if default else 'the chart'})" if default is not None else ""
            return (f"its timeframe setting {name} is set to {v or 'the chart'}: an alert computes this script at "
                    f"its author's timeframe{at} only, so it is not armed at another")
    return None


#: ⭐⭐⭐ (2026-12-27) and its symbol inputs likewise (`runtime/runtimeInputs.js::withSymbolSettings`): an alert on a script whose symbol
#: setting is moved is withheld by name, never computed at the author's symbol while the chart draws the member's.
SYMBOL_SETTING_GUARD = "setting:symbol-moved"
_SYM_INPUT_RX = re.compile(_TF_INPUT_RX.pattern.replace("timeframe", "symbol"), re.M)
#: the default: the first text of the call that is its first argument or its ``defval`` (v4 may write its title first)
_SYM_DEFAULT_RX = re.compile("(?:(?<=[(])|defval" + _SP + "*=)" + _SP + "*(['\"])(.*?)\\1")
_SYM_LEGACY_RX = re.compile(_TF_LEGACY_RX.pattern.replace("(?:resolution|timeframe)", "symbol"), re.M)


def runtime_symbol_moved(definition: Mapping[str, Any], params: Optional[Mapping]) -> Optional[str]:
    """Why an alert on this runtime document is withheld for a moved symbol setting, or ``None``."""
    src = ((definition or {}).get("compute") or {}).get("source")
    given = dict(params or {})
    if not isinstance(src, str) or not given:
        return None
    for rx in (_SYM_INPUT_RX, _SYM_LEGACY_RX):
        for m in rx.finditer(src):
            v = given.get(m.group(1))
            d = _SYM_DEFAULT_RX.search(src, m.end(), src.find("\n", m.end()) if "\n" in src[m.end():] else len(src))
            default = d.group(2) if d else None
            if isinstance(v, str) and (default is None or v.strip().upper() != default.strip().upper()):
                return (f"its symbol setting {m.group(1)} is set to {v.strip() or 'the chart'}: an alert computes this script at "
                        f"its author's symbol{f' ({default})' if default else ''} only, so it is not armed at another")
    return None


def runtime_setting_moved(definition: Mapping[str, Any], params: Optional[Mapping]) -> Optional[tuple]:
    """``(guard, why)`` for a moved setting this lane would run at the author's value, or ``None``."""
    why = runtime_timeframe_moved(definition, params)
    if why:
        return TIMEFRAME_SETTING_GUARD, why
    why = runtime_symbol_moved(definition, params)
    return (SYMBOL_SETTING_GUARD, why) if why else None


class RuntimeBarsRefused(RuntimeError):
    """A bar whose time this lane cannot state in the unit the runtime reads."""

    def __init__(self, guard: str, sentence: str):
        super().__init__(f"{guard}: {sentence}")
        self.guard = guard
        self.sentence = sentence


def _wire_time(t: Any, tf: str) -> Optional[float]:
    """One stored bar's ``t`` as the instant the runtime reads, or ``None``.

    ⭐⭐ THE UNIT DECISION (W5-T13). The store keys a date timeframe by a ``YYYYMMDD``
    INT and an intraday one by unix SECONDS (`bars_sqlite`'s docstring; the evaluator
    passes it verbatim). The chart hands the runtime a date bar as its ISO date and an
    intraday bar as unix seconds, and the runtime's clocks place an ISO date at its
    session's opening instant (`indicators.js::barOpenInstant`). The wire carries numbers
    only (design 3.2: ``t`` is Float64), so a date bar is sent as THAT instant, computed
    by the Python twin of the same rule (`indicator_compute.bar_open_instant`), never by
    a second rule written here. An intraday instant passes the twin's unit gate verbatim.
    A ``YYYYMMDD`` int sent raw would be read as seconds (August 1970)."""
    from api.services import indicator_compute
    if str(tf) in RUNTIME_DATE_TFS:
        if isinstance(t, str):
            iso = t[:10]
        elif isinstance(t, int) and not isinstance(t, bool) and 19000101 <= t <= 99991231:
            iso = "%04d-%02d-%02d" % (t // 10000, (t // 100) % 100, t % 100)
        else:
            return None
        return indicator_compute.bar_open_instant(iso, str(tf))
    if isinstance(t, (str, bool)):
        return None
    return indicator_compute.bar_open_instant(t, str(tf))


def runtime_wire_bars(bars: Sequence[Mapping[str, Any]], tf: str, now: float, sym: Any = None) -> tuple:
    """``(wire_bars, k)``: the CLOSED bars ``bars[:k + 1]`` with ``t`` stated as the
    instant the runtime reads (`_wire_time`), and ``k`` the newest closed bar (``-1``:
    none). RAISES `RuntimeBarsRefused` (``runtime:server-integrity``) when a bar's time
    cannot be stated, or two bars state one instant: a hole is never sent as a guess."""
    from api.services import indicator_alert_evaluator as ev
    from api.services import pine_runtime_client as prc
    rows = list(bars or [])
    k = ev.closed_bar_index(rows, str(tf or ""), now, sym)
    out = []
    prev = None
    for i, b in enumerate(rows[:k + 1]):
        t = _wire_time(b.get("t"), str(tf or ""))
        if t is None or (prev is not None and not t > prev):
            raise RuntimeBarsRefused(
                prc.INTEGRITY, f"bar {i} has a time ({b.get('t')!r}) this lane cannot state as "
                f"an instant on the {tf!r} timeframe, so nothing is sent")
        prev = t
        out.append({"t": t, "o": b.get("o"), "h": b.get("h"), "l": b.get("l"),
                    "c": b.get("c"), "v": b.get("v")})
    return out, k


def runtime_run_bars(bars: Sequence[Mapping[str, Any]], tf: str, now: float, sym: Any) -> tuple:
    """⭐⭐ (e100) ``(sent, k, start, from_listing)``: what ONE runtime run on ``bars`` is sent.

    When the first of ``bars`` is the symbol's final first-trade day (``listing_history.from_listing_for``: daily
    only, the chart's rule, a FINAL decision, cache only) the run takes EVERY closed bar with ``historyFromListing``
    true, as the member's chart does. Otherwise it is the curtain: the most recent ``runtime_curtain(tf)`` bars
    (``bars[start:]``), their closed ones sent with it false, which is exactly the job this lane sent when it
    fetched that many. ``runtime_wire_bars`` states the closed bars; ``k`` is the newest closed bar's index in
    ``bars`` (``-1``: none) and ``start`` the index of the first bar sent, so a caller places the run's bar ``i``
    at ``bars[start + i]``. RAISES ``RuntimeBarsRefused`` as ``runtime_wire_bars`` does, on the bars it reads."""
    rows = list(bars or [])
    if listing_history.from_listing_for(rows[:1], str(tf or ""), sym):
        start, from_listing = 0, True
    else:
        start, from_listing = max(0, len(rows) - runtime_curtain(tf)), False
    wire, k = runtime_wire_bars(rows[start:], tf, now, sym)
    if k < 0 or not wire:
        return wire, -1, start, False
    return wire, start + k, start, from_listing


class RuntimeBatch:
    """The answers one (sym, tf) group's requests returned, one per definition version.

    `runtime_cycle_batch` fills it; every runtime value function evaluated inside the
    group asks it first (`_BatchedClient`), so the group costs ONE request per stored
    definition version (design 3.2: a request carries one definition) instead of one per
    alert. A lookup that misses goes to the service on its own: a miss costs a request,
    never a value."""

    def __init__(self, sym: str, tf: str, now: float):
        self.sym, self.tf, self.now = sym, tf, now
        self.results: dict = {}
        self.requests = 0
        self.misses = 0

    @staticmethod
    def key(def_id: Any, version: Any, job: Any) -> Optional[tuple]:
        from api.services import pine_runtime_client as prc
        try:
            _n, _cols, bars_sha = prc.encode_bars(job.bars)
            inputs = json.dumps(dict(job.runtime_inputs or {}), sort_keys=True,
                                separators=(",", ":"), ensure_ascii=False, allow_nan=False)
        except Exception:  # noqa: BLE001 -- an unencodable job is the client's to refuse
            return None
        # (e100) the listing statement decides the answer (the service keys on it too: cache.mjs `listing=`)
        return (str(def_id), version, job.ticker, job.exchange, job.tf, inputs, bars_sha,
                getattr(job, "history_from_listing", False) is True)

    def lookup(self, def_id: Any, version: Any, job: Any) -> Any:
        k = self.key(def_id, version, job)
        hit = self.results.get(k) if k is not None else None
        if hit is None:
            return None
        wanted, result = hit
        return result if set(job.want) <= wanted else None


class _BatchedClient:
    """A `PineRuntimeClient`-shaped door that answers from the group's batch and sends
    only what the batch does not hold."""

    def __init__(self, batch: RuntimeBatch):
        self.batch = batch

    def run(self, *, def_id, version, doc, owner_id, profile, jobs, cache=None):
        if profile == RUNTIME_LANE and len(jobs) == 1:
            hit = self.batch.lookup(def_id, version, jobs[0])
            if hit is not None:
                return [hit]
        self.batch.misses += 1
        return _runtime_client().run(def_id=def_id, version=version, doc=doc, owner_id=owner_id,
                                     profile=profile, jobs=jobs, cache=cache)


def _runtime_client():
    """The one door (`pine_runtime_client.client_from_env`), read per call."""
    from api.services import pine_runtime_client as prc
    return prc.client_from_env()


def _client_factory() -> Callable[[], Any]:
    batch = _RUNTIME_BATCH.get()
    if batch is None:
        return _runtime_client
    return lambda: _BatchedClient(batch)


def _walk_nodes(tree: Any):
    """Every node of a formula tree (iterative; a node shared by two parents is yielded once)."""
    stack, seen = [tree], set()
    while stack:
        node = stack.pop()
        if not isinstance(node, Mapping) or id(node) in seen:
            continue
        seen.add(id(node))
        yield node
        args = node.get("args")
        if isinstance(args, list):
            stack.extend(args)


def _daily_sentence(why: tuple) -> str:
    """A daily read's reason in the shape ``withheld_alert_detail`` keeps whole: the code, then the sentence."""
    return f"a daily value it reads is not in hand ({why[0]}) — {why[1]}"


def _script_read_fns(def_id: str, definition: Mapping[str, Any]) -> dict:
    """⭐⭐ (2026-11-30, gap #1) THE SCRIPT'S DECLARED READS, EACH THE FORMULA LANE'S OWN VALUE FUNCTION. One per read
    key (``script_server_lane.read_plan``): an ordinary one-plot formula document over ``read_tree`` admitted by
    ``_make_value_fn``, so the store's bars, the alignment, the last CLOSED period and every gate are exactly a formula
    plot's. A read that formula lane refuses refuses the script at admission, by its own gate. ``{}`` when it declares
    none."""
    from api.services import script_server_lane as ssl
    from api.services import ast_interpret as _lane
    _refuse_minutes_inside(def_id, definition)
    symbols, timeframes = ssl.script_reads(definition)
    out: dict = {}
    for key, sym, tf, field in ssl.read_plan(symbols, timeframes):
        _refuse_intraday_read(def_id, sym, tf, field)
        out[key] = _script_read_fn(def_id, key, sym, tf, field)
    return out


def _refuse_minutes_inside(def_id: str, definition: Mapping[str, Any]) -> None:
    """⭐⭐ (2026-12-31) A PROGRAM THAT READS THE MINUTES INSIDE EACH BAR (`bar.intrabars('5', ...)`) IS A CHART'S: this lane holds
    the alert's own bars and no smaller ones. Asked first, so the member reads the call they wrote and not `bar.tf`; and it
    knows the 1-minute code, which no higher-timeframe read may name, so the check below let it through."""
    from api.services import script_js_conversation as sjs
    from api.services import script_server_lane as ssl
    source = str((definition.get("compute") or {}).get("source") or "")
    inside = [t for t in ssl.script_reads(definition)[1] if sjs._read_inside(source, str(t))]
    if inside:
        raise AdmissionRefused(
            "withheld",
            f"{def_id!r} reads the {inside[0]}-minute bars inside each bar (`bar.intrabars('{inside[0]}', ...)`), and an alert "
            "holds only the bars it watches: the chart draws that read, alerts and scans do not. An alert on it would arm and "
            "never fire. It still draws on a chart that can supply it.")


def _refuse_intraday_read(def_id: str, sym: str, tf: str, field: str) -> None:
    """⭐⭐ (2026-12-01) ONE DECLARED READ OF A HIGHER INTRADAY TIMEFRAME, REFUSED BY THE EVALUATOR'S OWN REFUSAL. This
    lane refuses the read by name wherever the alert's timeframe is stated (it does not resample intraday bars), so the
    script is refused by that same refusal, never armed on a read that answers nothing. Nothing for any other read.
    Asked by `_script_read_fns` (building a plot's value) and by `_gate_script_reads` (the picker), so the two cannot
    disagree about which program is refused or in what words."""
    from api.services import script_server_lane as ssl
    from api.services import ast_interpret as _lane
    if tf not in _lane.INTRADAY_HTF_CODES:
        return
    try:
        _lane.interpret(ssl.read_tree(sym, tf, field), [{"t": 0, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}],
                        opts={"tf": "1"})
    except _lane.TableRefusal as exc:
        # (2026-12-29) IN THE MEMBER'S WORDS. The alert form prints this sentence whole, before a level is typed
        # (`IndicatorAlertPopover`, `alert-ask-refused`); it read "reads |60|open (interpret:timeframe): a
        # higher-timeframe read names a timeframe this engine cannot serve from the bars it was given ...". It
        # names the timeframe and the call the member wrote; the engine's guard stays in it, as its code.
        # The timeframe, not the read's key: a program that reads another symbol at this timeframe is refused
        # on the same count (its plan carries the chart symbol's own read of it too).
        raise AdmissionRefused(
            "withheld",
            f"{def_id!r} reads the {tf}-minute timeframe (`bar.tf('{tf}', ...)`), and an alert cannot build "
            f"{tf}-minute bars: the chart draws that read, alerts and scans do not ({exc.guard}). An alert on "
            "it would arm and never fire. It still draws on a chart that can supply it.") from exc


def _gate_script_reads(definition: Mapping[str, Any], def_id: str) -> None:
    """⭐ (2026-12-29) THE PICKER'S FIFTH GATE: a JavaScript program whose declared reads this lane can never supply
    is not offered. `user_catalog` ran four gates (lane, calc bars, repaint, budget) and offered every plot that
    passed; building a plot's value (`_make_script_value_fn` -> `_script_read_fns`) refuses a program that reads a
    higher intraday timeframe, so the picker offered an indicator whose every alert the create path then refused: an
    empty level box, then a refusal after the press. It asks `_refuse_intraday_read`, the very check the build makes,
    in the build's order and under the build's own condition (`read_refusal` is None), so an offered program is one
    the build admits on this count and a refused one is listed with the build's own sentence
    (`indicator_alert_service._refusal_of`). Nothing for a formula or a Pine document.
    ⛔ Only this count. A read the build refuses for another reason (`_script_read_fn`: a symbol the store cannot
    serve) is still found at the ask and said there, before a level is typed."""
    from api.services import script_definitions as _sd
    from api.services import script_server_lane as ssl
    if not _sd.is_script(definition) or ssl.read_refusal(definition) is not None:
        return
    _refuse_minutes_inside(def_id, definition)
    symbols, timeframes = ssl.script_reads(definition)
    for _key, sym, tf, field in ssl.read_plan(symbols, timeframes):
        _refuse_intraday_read(def_id, sym, tf, field)


def _script_read_fn(def_id: str, key: str, sym: str, tf: str, field: str, back: int = 0, inside: bool = False) -> Any:
    """One declared read's value function (``_script_read_fns``); ``back`` (2026-12-13) closed periods before the last one,
    the formula lane's ``tf(field[back], code)``."""
    from api.services import script_server_lane as ssl
    synth = {"id": def_id, "name": key, "version": 1, "meta": {"semantics": 2},
             "plots": [{"key": "v", "style": "line"}],
             "compute": {"kind": "ast", "fn": f"script-read:{key}", "source": key, "ast": ssl.read_tree(sym, tf, field, back, inside)}}
    try:
        return _make_value_fn(f"{def_id}[{key}]", "v", synth)
    except AdmissionRefused as exc:
        raise AdmissionRefused(exc.gate, f"{def_id!r} reads {key}: {exc}") from exc


def _script_data_fns(def_id: str, definition: Mapping[str, Any]) -> dict:
    """⭐⭐ (2026-12-01) THE SCRIPT'S DECLARED UCT DATA READS (``compute.data``, ``bar.data(id)``), EACH THE FORMULA
    LANE'S OWN VALUE FUNCTION over ``sym(<id>, close)``: the server's data supply places it point in time on the alert's
    bars exactly as a formula plot's read. A read that lane refuses refuses the script at admission, by its own gate."""
    from api.services import data_registry, script_server_lane as ssl
    out: dict = {}
    breadth = set(ssl.port_reads(definition).values())           # (2026-12-22) a ported program reads its other prices too
    asked = [(str(d), f) for d in (definition.get("compute") or {}).get("data") or []
             for f in (data_registry.deepvue_reads()["fields"] if str(d) in breadth else ["close"])]
    for did, field in asked:
        synth = {"id": def_id, "name": did, "version": 1, "meta": {"semantics": 2},
                 "plots": [{"key": "v", "style": "line"}],
                 "compute": {"kind": "ast", "fn": f"script-data:{did}", "source": did,
                             "ast": {"type": "sym", "value": did, "args": [{"type": "series", "name": field}]}}}
        try:
            out[ssl.data_field_key(did, field)] = _make_value_fn(f"{def_id}[{did}]", "v", synth)
        except AdmissionRefused as exc:
            raise AdmissionRefused(exc.gate, f"{def_id!r} reads {did}: {exc}") from exc
    # ⭐⭐ (2026-12-29) THE SAVED INDICATORS IT USES (``compute.uses``, ``bar.use(name)``): each pinned copy is a formula
    # tree, so it is the formula lane's own value function too, admitted by that lane's gates and handed to the run
    # under ``use:<name>`` beside the data reads. A copy that lane refuses refuses the program, naming the indicator.
    from api.services import definition_uses
    for use in definition_uses.script_uses_of(definition):
        alias = str(use["alias"])
        if isinstance(use.get(definition_uses.COPY_SOURCE), str):
            # ⭐⭐ (2026-12-29) a PROGRAM's copy: its own run on these bars, the output read from it (a script plot's
            # value function, as an alert on that program's own plot is computed)
            out_key = str(use.get("output"))
            held = use.get(definition_uses.COPY_SETTINGS)
            copied = {"id": def_id, "name": alias, "version": 1, "plots": [{"key": out_key, "style": "line"}],
                      # the settings it was saved with, as its own run is handed them (`script_inputs_for`)
                      "inputs": [{"key": k, "default": v} for k, v in (held.items() if isinstance(held, Mapping) else ())],
                      # (2026-12-29) and the reads its text declares: its own value function supplies them, as the
                      # saved program's own does
                      "compute": {"kind": "script", "fn": f"script-use:{alias}", "data": [],
                                  "source": use[definition_uses.COPY_SOURCE],
                                  **{k: list(v) for k, v in (use.get(definition_uses.COPY_READS) or {}).items()
                                     if k in definition_uses.READ_KINDS},
                                  # (2026-12-29) and the copies it was itself saved with, supplied to its run as
                                  # these are supplied to this one (this function, one layer down)
                                  **({definition_uses.SCRIPT_USES_KEY: list(use[definition_uses.COPY_USES])}
                                     if isinstance(use.get(definition_uses.COPY_USES), list) else {})}}
            try:
                out[definition_uses.use_key(alias)] = _make_script_value_fn(f"{def_id}[use:{alias}]", out_key, copied)
            except AdmissionRefused as exc:
                raise AdmissionRefused(exc.gate, f"{def_id!r} uses {use.get('name') or alias}: {exc}") from exc
            continue
        # (2026-12-29) under the comparison rule its source is computed under (`definition_uses.COPY_SEMANTICS`)
        # (2026-12-30) and, for one that came from a Pine script, as a Pine document (`definition_uses.COPY_PINE`)
        synth = {"id": def_id, "name": alias, "version": 1,
                 "meta": {"semantics": definition_uses.semantics_of_copy(use), **(use.get(definition_uses.COPY_PINE) or {})},
                 "plots": [{"key": "v", "style": "line"}],
                 "compute": {"kind": "ast", "fn": f"script-use:{alias}", "ast": use["tree"]}}
        try:
            out[definition_uses.use_key(alias)] = _make_value_fn(f"{def_id}[use:{alias}]", "v", synth)
        except AdmissionRefused as exc:
            raise AdmissionRefused(exc.gate, f"{def_id!r} uses {use.get('name') or alias}: {exc}") from exc
    return out


def _used_only(data_fns: Mapping[str, Any]) -> dict:
    """The saved indicators a program uses among its supply (``use:<name>``), without its UCT data reads."""
    from api.services import definition_uses
    return {k: f for k, f in data_fns.items() if str(k).startswith(definition_uses.USE_DATA_PREFIX)}


_OPTIONS_READ = "EV-FOS-D0"                     # ``script_server_lane.OPTIONS_READ``
_PICTURE_READS = frozenset(chart_pictures.READS)


def _options_supply(bars: list, sym: Optional[str]) -> dict:
    """⭐⭐ (2026-12-30) What ``bar.options()`` reads on the newest of these bars, as the chart hands it. Refused by name while
    the reading is on its way; blank, the run still made, where UCT has none (the chart's own answer)."""
    from api.services import ast_data_supply, level_asks
    from api.services import script_server_lane as ssl
    n, now, busiest = len(bars), None, None
    if sym:
        doc = None if level_asks.ask(sym, ("gex",)) else ast_data_supply.financial_document(sym)
        if doc is None or doc.get("state") != "ready":
            raise ssl.ScriptRefused(ast_data_supply.UNAVAILABLE, f"{ast_data_supply.GATHERING} {sym}'s options by strike; until they "
                                                                 "land this answers nothing")
        field = (doc.get("fields") or {}).get("UCT_OPTIONS_NOW:D") or {}
        if field.get("state") == "ok":
            now = field.get("now")
            busiest = ((field.get("points") or [{}])[0] or {}).get("v") if now else None
    return {ssl.OPTIONS_READ: [None] * (n - 1) + [busiest] if n else [], ssl.OPTIONS_NOW_KEY: ssl.options_now_column(now, n)}


def _picture_supply(did: str, bars: list, sym: Optional[str]) -> dict:
    """⭐⭐ (2026-12-31) What ``bar.congress()`` / ``bar.segments()`` / ``bar.calls()`` reads on the newest of these bars, as the
    chart hands it. Refused by name while it is being read; blank, the run still made, where UCT has none."""
    from api.services import ast_data_supply, chart_pictures, level_asks, pine_financial
    from api.services import script_server_lane as ssl
    group, field_id = chart_pictures.READS[did]
    n, now, value = len(bars), None, None
    if sym:
        doc = None
        if pine_financial.stage() != "off" and not level_asks.ask(sym, (group,)):
            doc = pine_financial.read(str(sym).strip().upper(), asked=(group,))
        if doc is None or doc.get("state") != "ready":
            raise ssl.ScriptRefused(ast_data_supply.UNAVAILABLE, f"{ast_data_supply.GATHERING} what this indicator reads of {sym}; "
                                                                 "until it lands this answers nothing")
        field = (doc.get("fields") or {}).get(f"{field_id}:D") or {}
        if field.get("state") == "ok" and field.get("now"):
            now, value = field["now"], ((field.get("points") or [{}])[0] or {}).get("v")
    return {did: [None] * (n - 1) + [value] if n else [], ssl.now_key(did): now}


def _script_data_supply(data_fns: Mapping[str, Any], bars: list, tf: Optional[str], sym: Optional[str]) -> dict:
    """``{id: [value|None per bar]}``: each declared data read computed on THESE bars, at the alert's timeframe and on
    its symbol (``call_series``, as a formula plot reading data is called)."""
    from api.services import ast_data_supply, door_chart_reads
    out: dict = {}
    for did, f in data_fns.items():
        if did == _OPTIONS_READ:
            out.update(_options_supply(bars, sym))
            continue
        if did in _PICTURE_READS:
            out.update(_picture_supply(did, bars, sym))
            continue
        col = list(call_series(f.column, bars, {}, tf=tf, sym=sym) or [])
        col = ([None] * (len(bars) - len(col)) + col)[-len(bars):] if bars else []
        out[did] = [v if isinstance(v, (int, float)) and math.isfinite(v) else None for v in col]
        if did == door_chart_reads.EVERY_REPORT_READ and sym and str(tf or "").upper() not in ("", "D", "W", "M"):
            # (2026-12-31) the sessions the reports became known in, as the chart hands them below a day
            out[door_chart_reads.REPORTS_KEY] = door_chart_reads.report_sessions(ast_data_supply.financial_document(sym))
    return out


def _script_reads_supply(definition: Mapping[str, Any], read_fns: Mapping[str, Any], bars: list,
                         tf: Optional[str], sym: Optional[str] = None, own: Optional[str] = None,
                         days: Optional[Callable[[str], Any]] = None) -> Optional[dict]:
    """The ``reads`` a run is handed (``script_server_lane.run``): each read computed on THESE bars at the alert's own
    timeframe, the first time the script asks for it. None when the script declares none. ``own``: the alert's own symbol where
    ``sym`` is not stated. ``days``: (2026-12-22) a symbol's daily bars ('' the run's own), for a monthly read on a weekly run
    (``ssl.months_on_weeks``); where they are not held its weeks are grouped, for every bar, and ``notes`` says so."""
    if not read_fns:
        return None
    from api.services import script_server_lane as ssl
    code = str(tf or "").strip().upper()
    if days is None and code in ("W", "M") and (sym or own):
        # ⭐⭐ (2026-12-22) the days inside a weekly or monthly alert's bars, ('' its own symbol), taken once a run
        days = _days_inside_supply(sym or own, bars, code)
    symbols, timeframes = ssl.script_reads(definition)

    later: dict = {}
    walks: dict = {}                        # symbol -> its daily bars as each bar walks them (``_daily_raw_read``)
    live: list = []                         # (2026-12-22) the other symbols whose bars of today the run read
    notes: list = []                        # (2026-12-22) how a read was answered, where that is not the usual way
    held: dict = {}
    day_frame: dict = {}                    # (2026-12-22) the daily bars its weeks and months are computed on, once a run

    def read(key: str) -> dict:
        k_own = ssl.parse_read_key(key)
        if k_own and k_own["sym"] and not k_own.get("raw") and (k_own["tf"] != "D" or k_own.get("inside")):
            from api.services import alert_other_symbols
            for t in _live_others([k_own["sym"]], tf, sym or own):
                live.append(t)
                why = alert_other_symbols.refusal(store_ticker(t))
                if why:
                    alert_other_symbols.want(store_ticker(t), tf, bars[0].get("t") if bars else None)
                    return {"guard": why[0], "message": why[1]}
        if k_own and k_own.get("raw"):
            return _daily_raw_read(k_own, read_fns, bars, tf, sym, walks)
        if k_own and k_own["tf"] == "W" and str(tf or "").strip().upper() == "M" and k_own["base"] in read_fns:
            # (2026-12-22) refused by name in the chart's words: ⚰️ this lane read blanks here, so an alert was silent, unsaid
            return {"guard": "interpret:timeframe", "message": "'W' is not above 'M' \u2014 a higher-timeframe read can only look UP "
                    "from the bars it was handed, and 'W' cannot be resampled out of 'M'"}
        if (k_own and k_own["tf"] == "M" and str(tf or "").strip().upper() == "W" and not k_own.get("inside")
                and k_own["base"] in read_fns):
            from api.services.ast_interpret import TableRefusal
            who = k_own["sym"]
            try:
                if who not in held:
                    rows = list((days(who) if days is not None else None) or [])
                    held[who] = ssl.months_on_weeks(rows, list(bars or [])) if rows else None
                if held[who]:
                    return {"v": held[who]("close" if k_own.get("start") else k_own["field"], k_own["back"], k_own.get("start") is True)}
            except TableRefusal as exc:
                return {"guard": exc.guard or ssl.GUARD_RUN, "message": str(exc)[:300]}
            said = ssl.MONTHS_FROM_WEEKS_NOTE.format(who=who or sym or own or "this symbol")
            if said not in notes:
                notes.append(said)
        if k_own and k_own.get("start"):
            # (2026-12-22) the start of the finished week or month whose values the same read gives, as the chart reads it
            return _period_start_read(k_own, read_fns, bars, tf, sym)
        if k_own and k_own["tf"] in ("W", "M") and not k_own["sym"] and k_own.get("inside") and k_own["base"] in read_fns:
            # (2026-12-21) a Deepvue weekly / monthly read: the period the bar is inside, as the chart reads it
            got = _periods_inside_read(k_own, bars, tf, sym)
            if got is not None:
                return got
        if k_own and k_own.get("intrabars") and k_own["base"] in read_fns and code in ("D", "W", "M"):
            # ⭐⭐ (2026-12-22) `bar.intrabars('D')`: the days inside each bar, as the chart hands them (``ssl.intrabar_column``)
            from api.services.ast_interpret import TableRefusal
            try:
                rows = [] if code == "D" else list((days("") if days is not None else None) or [])
            except TableRefusal as exc:
                return {"guard": exc.guard or ssl.GUARD_RUN, "message": str(exc)[:300]}
            if code != "D" and not rows:
                from api.services.alert_daily_supply import NO_BARS
                return {"guard": NO_BARS, "message": "UCT holds no daily bars of %s, which this indicator reads inside each "
                                                     "bar" % (sym or own or "this symbol")}
            return {"v": ssl.intrabar_column(list(bars or []), rows, code, k_own["field"])}
        if (k_own and k_own["tf"] in ("W", "M") and not k_own["sym"] and not k_own.get("inside")
                and k_own["base"] in read_fns):
            got = _weeks_on_days_read(k_own, bars, tf, sym, day_frame)
            if got is not None:
                return got
        if k_own and ssl.own_timeframe_read(k_own["tf"], tf):
            # ⭐⭐ (2026-12-19) a read at the alert's own timeframe is its own bars (``ssl.own_timeframe_read``)
            own_key = f"{key}#own"
            f = later.get(own_key)
            if f is None:
                try:
                    f = later[own_key] = _script_read_fn(str(definition.get("id") or "script"), key, k_own["sym"], "",
                                                         k_own["field"], k_own["back"])
                except AdmissionRefused as exc:
                    return {"guard": exc.gate, "message": str(exc)[:300]}
        else:
            f = read_fns.get(key) or later.get(key)
        if f is None:
            # (2026-12-13) a declared read k closed periods back (``|k``): its own value function, made when first asked
            k = ssl.parse_read_key(key)
            if not k or (k["back"] <= 0 and not k.get("helper") and not k.get("inside")) or k["base"] not in read_fns:
                return {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the read {key} is not declared"}
            try:
                f = later[key] = _script_read_fn(str(definition.get("id") or "script"), key, k["sym"], k["tf"], k["field"], k["back"],
                                                 k.get("inside") is True)
            except AdmissionRefused as exc:
                return {"guard": exc.gate, "message": str(exc)[:300]}
        if f.reads_daily is not None:
            # a daily read with nothing to compute it on stops the run by name: the script would read the hole as a number
            why = f.daily_why(bars, {}, tf, sym)
            if why:
                return {"guard": why[0], "message": why[1]}
        from api.services import alert_other_symbols
        col = call_series(f.column, bars, {}, tf=tf, sym=sym or (own if alert_other_symbols.enabled() else None))
        if len(col) != len(bars):
            return {"guard": ssl.GUARD_RUN, "message": f"the read {key} is {len(col)} long for {len(bars)} bars"}
        return {"v": [v if isinstance(v, (int, float)) and math.isfinite(v) else None for v in col]}
    return {"symbols": symbols, "timeframes": timeframes, "read": read, "live": live, "notes": notes}


def _daily_raw_read(k: Mapping[str, Any], read_fns: Mapping[str, Any], bars: list, tf: Optional[str],
                    sym: Optional[str], walks: Optional[dict] = None) -> dict:
    """⭐⭐ (2026-12-20, SEC-06) the daily bars' own arrays (``script_server_lane.READ_RAW``), the twin of the chart's
    (``scriptColumns.js``): each field one value per daily bar, ``index`` per alert bar the day it is inside. ``walks``: one
    run's daily bars, taken once for all of its fields."""
    from api.services import script_server_lane as ssl
    from api.services import ast_interpret as _lane
    from api.services import alert_daily_supply
    if k["base"] not in read_fns:
        return {"guard": ssl.GUARD_READS_UNDECLARED, "message": "the daily bars are read without declaring the timeframe 'D'"}
    if not _lane.is_below_a_day(tf) or not sym:
        return {"guard": _lane.DAILY_READ_NO_DAILY_BARS, "message": "this indicator walks the daily bars (the timeframe 'D') "
                "on a chart below a day, and this run holds no daily bars beside its own"}
    # ⭐⭐⭐ (2026-12-22) each bar walks to its OWN day so far (``script_server_lane.daily_raw_walk``): cut at the last finished
    # day, every bar of today had no day and an alert on a by-hand walk of the daily bars was silent all session, unsaid.
    # ``QQQ|D|<field>|raw``: another symbol's daily bars, by its own rows; where its day so far is not in hand the program's
    # own ``QQQ|D|close|now``, read first, refuses the run by name
    other = k.get("sym") or ""
    walks = {} if walks is None else walks
    if other not in walks:
        walks[other] = alert_daily_supply.frame_for(sym, [other] if other else [], [], list(bars or []))
    frame, why = walks[other]
    if why is not None:
        return {"guard": why[0], "message": why[1]}
    return ssl.daily_raw_walk(k["field"], frame["symbols"][other] if other else frame["bars"], list(bars or []))


def _period_start_read(k: Mapping[str, Any], read_fns: Mapping[str, Any], bars: list, tf: Optional[str],
                       sym: Optional[str]) -> dict:
    """⭐⭐ (2026-12-22) ``bar.tf('W', 'time', k)`` (``script_server_lane.period_starts``): on the alert's own bars from a day
    up, below a day on the symbol's daily bars."""
    from api.services import script_server_lane as ssl
    from api.services import ast_interpret as _lane
    if k["base"] not in read_fns:
        return {"guard": ssl.GUARD_READS_UNDECLARED, "message": f"the start of a period is read without declaring the timeframe '{k['tf']}'"}
    frame = None
    if _lane.is_below_a_day(tf) and sym:
        frame, why = _finished_periods_frame(sym, bars)
        if why is not None:
            return {"guard": why[0], "message": why[1]}
    try:
        return {"v": ssl.period_starts(k["tf"], k["back"], list(bars or []), tf, frame)}
    except _lane.TableRefusal as exc:
        return {"guard": getattr(exc, "guard", None) or ssl.GUARD_RUN, "message": str(exc)[:300]}


def _finished_periods_frame(sym: str, bars: list) -> tuple:
    """``(frame, None)``: the symbol's finished daily bars plus ONE row for the alert's newest day, for a read of the last
    FINISHED week or month below a day. ⚰️ (2026-12-22) without that row the newest day, the only one an alert judges, had no
    value at all. Its prices are the day before's, and a finished period never reads them. ``(None, why)`` while the newest
    day held is not confirmed finished; ``(None, None)``: no daily bars held."""
    from api.services import alert_daily_supply
    frame, why = alert_daily_supply.frame_for(sym, [], [], list(bars or []))
    if why is not None:
        return None, (None if why[0] == alert_daily_supply.NO_BARS else why)
    rows, day = list(frame.get("bars") or []), alert_daily_supply.day_of(bars[-1].get("t")) if bars else None
    if not rows:
        return None, None
    if day and (alert_daily_supply.day_of(rows[-1].get("t")) or day) < day:
        rows.append({**rows[-1], "t": day})
    return {**frame, "bars": rows}, None


def _weeks_on_days_read(k: Mapping[str, Any], bars: list, tf: Optional[str], sym: Optional[str],
                        held: Optional[dict] = None) -> Optional[dict]:
    """⭐⭐ (2026-12-20) a weekly or monthly read on an intraday alert, on the symbol's daily bars
    (``script_server_lane.weeks_on_days``), as the chart reads it; None (the resampled read, as before) where this run holds
    no daily bars. ``held``: one run's own dict, so its daily bars are read once (the read-ahead asks about thirty times)."""
    from api.services import script_server_lane as ssl
    from api.services import ast_interpret as _lane
    if not _lane.is_below_a_day(tf) or not sym:
        return None
    held = {} if held is None else held
    if sym not in held:
        held[sym] = _finished_periods_frame(sym, bars)
    frame, why = held[sym]
    if why is not None:
        return {"guard": why[0], "message": why[1]}
    if frame is None:
        return None
    try:
        return {"v": ssl.weeks_on_days(k["tf"], k["field"], k["back"], frame["bars"], list(bars or []), tf,
                                       frame.get("newestFinal") is True)}
    except _lane.TableRefusal as exc:
        return {"guard": getattr(exc, "guard", None) or ssl.GUARD_RUN, "message": str(exc)[:300]}


def _periods_inside_read(k: Mapping[str, Any], bars: list, tf: Optional[str], sym: Optional[str]) -> Optional[dict]:
    """⭐⭐⭐ (2026-12-21) a Deepvue weekly or monthly read of the chart's symbol on a daily or intraday alert: the period each
    bar is inside (``script_server_lane.periods_on_rows`` / ``periods_inside``), as the chart reads it. On a daily alert its
    own bars are the days; below a day the symbol's daily bars, refused by name when none are held. None elsewhere (a
    weekly or monthly alert reads its own bars, as before)."""
    from api.services import script_server_lane as ssl
    from api.services import ast_interpret as _lane
    from api.services import alert_daily_supply
    try:
        if str(tf or "").strip().upper() in ("D", "1D"):
            return {"v": ssl.periods_on_rows(k["tf"], k["field"], list(bars or []))}
        if not _lane.is_below_a_day(tf):
            return None
        if not sym:
            return {"guard": ssl.GUARD_RUN, "message": f"the read {k['tf']} of the period a bar is inside needs the alert's symbol"}
        # (2026-12-21) the week or month the bar is inside reads today as it forms (``frame_for``'s ``forming``)
        frame, why = alert_daily_supply.frame_for(sym, [], [], list(bars or []), forming=True)
        if why is not None:
            return {"guard": why[0], "message": why[1]}                  # the browser's own codes (day-not-held, no bars)
        if not frame.get("bars"):
            return {"guard": alert_daily_supply.NO_BARS, "message": "this indicator reads the period each bar is in, built "
                                                                    "from the daily bars, and none are held for this alert"}
        return {"v": ssl.periods_inside(k["tf"], k["field"], frame["bars"], list(bars or []), tf,
                                        frame.get("newestFinal") is True, (frame.get("today") or {}).get("rows"))}
    except _lane.TableRefusal as exc:
        return {"guard": getattr(exc, "guard", None) or ssl.GUARD_RUN, "message": str(exc)[:300]}


def _admit_script_definition(row: Mapping[str, Any], def_id: str, definition: Mapping[str, Any], bars: Any,
                             params: Any, tf: Optional[str] = None, sym: Optional[str] = None) -> tuple:
    """``(plots, drawings_note)`` of `_admit_script_plots`: the outputs an alert may watch, and the note."""
    plots, _withheld, note = _admit_script_plots(row, def_id, definition, bars, params, tf=tf, sym=sym)
    return plots, note


def _admit_script_plots(row: Mapping[str, Any], def_id: str, definition: Mapping[str, Any], bars: Any,
                        params: Any, tf: Optional[str] = None, sym: Optional[str] = None) -> tuple:
    """⭐⭐ (2026-11-29) A script document's plots, each a value function over the SAME prelude the chart runs. The
    script is run once here on the arm-time bars: a script that fails is refused by name before anything is armed.
    ⭐⭐ (2026-11-30, gap #1) with its declared other symbols and higher timeframes, each the formula lane's read.
    ⭐⭐ (gap #2) ``(plots, drawings_note)``: a plot is a column the run returns (a colour by bar is one: a number), and
    the script's labels, boxes, lines and tables are never one; when it draws any, ``drawings_note`` says so
    (``script_server_lane.DRAWINGS_NOTE``), else None.
    ⭐⭐ (2026-12-29) ``(plots, withheld, drawings_note)``: an output that changes with where the chart ends on these bars
    (`_script_chart_end`) is not a plot here; ``withheld`` keeps its refusal under its address, so its siblings still arm
    and an alert on it is refused by name (`arm_for_alert`'s C45 read). With no output left, the first refusal is raised."""
    from api.services import script_server_lane as ssl
    source = str((definition.get("compute") or {}).get("source") or "")
    stored = definition
    # ⭐⭐ (2026-12-12) proven at the ALERT'S settings: a symbol / timeframe setting is a read (`script_document_at`)
    definition = script_document_at(stored, params)
    why = ssl.read_refusal(definition)
    if why is not None:
        raise AdmissionRefused("withheld", f"{def_id!r} ({why.guard}): {why.sentence}")
    read_fns = _script_read_fns(def_id, definition)
    data_fns = _script_data_fns(def_id, definition)                  # ⭐⭐ (2026-12-01) its UCT data reads
    rows = list(bars or [])
    supply = _script_reads_supply(definition, read_fns, rows, tf, sym)
    try:
        placed = _script_data_supply(data_fns, rows, tf, None)
        probe = ssl.run(source, rows, script_inputs_for(definition, params), supply, placed, ticker=sym)
        # ⭐⭐ (2026-12-29) which outputs change with where the chart ends, on these bars (`_script_chart_end`)
        changes = _script_chart_end(probe, lambda: ssl.run(source, rows, script_inputs_for(definition, params), supply,
                                                           placed, ticker=sym, settled=True))
    except ssl.ScriptRefused as exc:
        said = ssl.ALERT_TOO_MUCH_WORK if exc.guard == ssl.GUARD_DEADLINE else exc.sentence
        raise AdmissionRefused("lane", f"{def_id!r}: {said}") from exc
    out = []
    withheld: dict = {}

    def offer(key: str, asked: Optional[str], document: Mapping[str, Any]) -> None:
        address = f"{def_id}.{key}"
        if changes is not None and changes(asked):
            withheld[address] = AdmissionRefused("repaint", f"{REFUSAL_FRAGMENTS['repaint']}: {address} {ssl.CHART_END_WHY}")
        else:
            out.append((address, _make_script_value_fn(def_id, key, document)))

    for plot in definition.get("plots") or []:
        key = str((plot or {}).get("key") or "")
        if not key or key not in probe["columns"]:
            continue
        offer(key, key, stored)
    if runtime_offers_alert_calls(definition):
        # (coverage item 2) the script's bar.alert() calls: an event per closed bar, with its message
        offer(ALERT_CALLS_KEY, None, definition)
    if not out:
        if withheld:
            raise next(iter(withheld.values()))
        raise AdmissionRefused("plot", f"{def_id!r}: the script returns none of its declared plots")
    return out, withheld, "; ".join(n for n in ((probe.get("drawings") or {}).get("note"), _script_ahead_note(definition), _script_start_note(
        source, rows, probe, definition, params, read_fns, data_fns, tf, sym), *((supply or {}).get("notes") or [])) if n) or None


def _script_ahead_note(definition: Mapping[str, Any]) -> Optional[str]:
    """⭐⭐ (2026-12-30) ``AHEAD_NOTE`` when a saved formula the program uses is settled by later bars (a pivot). ⚰️ The chart
    marks every past pivot, the alert reads the newest bar, where there is never one, and nothing said so. A note, not a
    refusal: a program may keep the value and act on it later, which works."""
    from api.services import definition_uses
    from api.services import script_server_lane as ssl
    found = definition_uses.used_ahead(definition_uses.script_uses_of(definition))
    return ssl.AHEAD_NOTE.format(name=found[0], reach=found[1]) if found else None


def _script_chart_end(first: Mapping[str, Any], again: Callable[[], Mapping[str, Any]]) -> Optional[Callable[[Optional[str]], bool]]:
    """⭐⭐ (2026-12-29) None when the run ``first`` read neither ``bar.isLast`` nor ``bar.count``: nothing it returned can
    depend on where the chart ends, and no second run is made. Else ``changes(key)``: is that output (None: its
    ``bar.alert()`` calls) different in the settled run ``again()`` makes on the same bars, which is the run every one of
    these bars gets once newer bars have arrived? A settled run that stops where the first did not changes every output; one
    that runs out of time is the lane's own refusal, raised."""
    from api.services import script_server_lane as ssl
    if not ssl.reads_chart_end(first):
        return None
    try:
        settled = again()
    except ssl.ScriptRefused as exc:
        if exc.guard == ssl.GUARD_DEADLINE:
            raise
        return lambda key: True
    return lambda key: not ssl.settles(first, settled, key)


def _script_start_note(source: str, rows: list, probe: Mapping[str, Any], definition: Mapping[str, Any], params: Any,
                       read_fns: Mapping[str, Any], data_fns: Mapping[str, Any], tf: Optional[str],
                       sym: Optional[str] = None) -> Optional[str]:
    """⭐⭐ (2026-12-12, lane V) ``STARTS_NOTE`` when the script's newest values change with the first bar it is given: run
    once more from halfway, at arming only. A second run that fails says nothing about the first and adds no note."""
    from api.services import script_server_lane as ssl
    rows = rows[-ssl.MAX_BARS:]
    if len(rows) < 1000:
        return None                              # (too short to tell a long average's warm-up from a running total)
    half = rows[len(rows) // 2:]
    try:
        later = ssl.run(source, half, script_inputs_for(definition, params),
                        _script_reads_supply(definition, read_fns, half, tf, sym),
                        _script_data_supply(data_fns, half, tf, None), ticker=sym)
    except ssl.ScriptRefused:
        return None
    return ssl.STARTS_NOTE if ssl.depends_on_start(probe, later) else None


def _days_inside_supply(ticker: str, bars: list, tf: str) -> Callable[[str], list]:
    """``days(who)`` over ``alert_daily_supply.days_inside``: [] where the store holds no daily bars of that symbol, and
    ``TableRefusal`` by name while its newest finished week is not confirmed whole."""
    from api.services import alert_daily_supply
    from api.services.ast_interpret import TableRefusal
    held: dict = {}

    def days(who: str) -> list:
        name = who or ticker
        if name not in held:
            held[name] = alert_daily_supply.days_inside(name, list(bars or []), tf)
        rows, why = held[name]
        if why is not None and why[0] != alert_daily_supply.NO_BARS:
            raise TableRefusal(*why)
        return rows
    return days


def script_lower_timeframe_why(definition: Mapping[str, Any], params: Optional[Mapping],
                               tf: Optional[str]) -> Optional[tuple]:
    """(2026-12-29) Why a JavaScript program cannot be computed on bars of a day or longer: it reads a timeframe below a
    day (declared, or chosen by a timeframe setting), and shorter bars cannot be made out of longer ones.
    ``(BLANK_LOWER_TIMEFRAME, sentence)``, else None. A formula's own answer is ``blank_why`` (`_make_value_fn`); a
    program is asked BEFORE its value functions are built, because building them refuses the whole program in an
    alert's words (`_script_read_fns`: "An alert on it would arm and never fire")."""
    from api.services import ast_interpret as _lane
    from api.services import script_server_lane as ssl
    if not tf or _lane.is_below_a_day(tf):
        return None
    below = sorted({str(t) for t in ssl.script_reads(script_document_at(definition, params))[1]
                    if _lane.is_below_a_day(t)}, key=int)
    if not below:
        return None
    return (BLANK_LOWER_TIMEFRAME,
            "it reads %s (%s), and these bars are a day or longer: shorter bars cannot be made out of longer ones. "
            "It draws on a chart below %s minutes"
            % (" and ".join("the %s-minute timeframe" % c for c in below),
               ", ".join("`bar.tf('%s', ...)`" % c for c in below), below[0]))


def _make_script_value_fn(def_id: str, plot_key: str, definition: Mapping[str, Any]) -> Callable[..., Optional[float]]:
    """One (script document, plot) -> "what number is this script at now": `_make_value_fn`'s shape (``fn`` +
    ``fn.column``), the column computed by the chart's own prelude (`script_server_lane.run`), its length asserted."""
    from api.services import script_server_lane as ssl
    source = str((definition.get("compute") or {}).get("source") or "")
    address = f"{def_id}.{plot_key}"
    # ⭐⭐ (2026-11-30, gap #1) its declared reads, captured with the plot: the evaluator passes the alert's timeframe
    # (`call_series`, `reads_symbols`), and each read is the formula lane's on the store's bars at that timeframe
    read_fns = _script_read_fns(def_id, definition) if ssl.read_refusal(definition) is None else {}
    declared_syms = tuple(ssl.script_reads(definition)[0])
    # (2026-12-12) a symbol / timeframe SETTING is a read the member may point anywhere: the run needs the timeframe
    if not declared_syms and any(isinstance(x, Mapping) and x.get("scriptRead") in ("symbol", "timeframe")
                                 for x in (definition.get("inputs") or [])):
        declared_syms = tuple(ssl.script_reads(script_document_at(definition, None))[0]) or ("",)
    # ⭐⭐ (2026-12-01) its UCT data reads: the evaluator passes the timeframe AND the symbol (`call_series`, `reads_data`)
    data_fns = _script_data_fns(def_id, definition)
    _at_reads: dict = {}

    def _reads_at(at: Mapping[str, Any]) -> dict:
        """The reads of the document at a setting's symbol / timeframe, built once per distinct choice."""
        key = tuple(ssl.script_reads(at)[0]), tuple(ssl.script_reads(at)[1])
        if key not in _at_reads:
            _at_reads[key] = _script_read_fns(def_id, at)
        return _at_reads[key]

    def column(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None, sym: Optional[str] = None,
               data: Optional[Mapping[str, list]] = None, ticker: Optional[str] = None) -> list:
        # ``data``: the UCT data columns a scan already placed (`scan_script.ScanData`); an alert's are placed here
        # ⭐⭐ (2026-12-21) ``ticker``: the symbol these bars are of, the run's ``bar.ticker``. `call_series` hands it to
        # EVERY script plot (``takes_ticker``), also one that declares no read and so is called with the bars alone; a
        # caller that passes ``sym`` (a scan row, an alert's message) names the same symbol there.
        rows = list(bars or [])
        # ⭐⭐ (2026-12-12) the member's settings, every type, and the reads its symbol / timeframe settings name
        at = script_document_at(definition, params)
        why = ssl.read_refusal(at)
        if why is not None:
            return [None] * len(rows)
        reads = read_fns if at is definition else _reads_at(at)
        # (2026-12-22) a setting of a ported program may name a data read the stored document does not declare
        own = data_fns if (at.get("compute") or {}).get("data") == (definition.get("compute") or {}).get("data") \
            else _script_data_fns(def_id, at)
        supply = _script_reads_supply(at, reads, rows, tf, sym, ticker)
        try:
            from api.services import alert_daily_supply
            with alert_daily_supply.judging(None):          # a script may keep what it read on any bar: every bar is computed
                # ⭐⭐ (2026-12-29) a caller that placed the UCT data itself (a scan) placed no saved indicator the
                # program uses: those are computed here on these bars whoever calls. ⚰️ Handed ``data`` alone, a
                # screen over a program that uses one read it empty on every symbol, and said nothing.
                # (those read the caller's own series: `ast_data_supply.placed_series`)
                placed = (_script_data_supply(own, rows, tf, sym) if data is None
                          else {**data, **_script_data_supply(_used_only(own), rows, tf, sym)})
                r = ssl.run(source, rows, script_inputs_for(definition, params), supply, placed, ticker=ticker or sym)
                # ⭐⭐ (2026-12-29) a run that read where the chart ends is run once more, settled: a value that differs
                # there is one the chart will not show on this bar once a newer one arrives, and is never handed on
                changes = _script_chart_end(r, lambda: ssl.run(source, rows, script_inputs_for(definition, params), supply,
                                                               placed, ticker=ticker or sym, settled=True))
        except ssl.ScriptRefused as exc:
            if exc.guard != ssl.GUARD_DEADLINE:
                raise
            raise ssl.ScriptRefused(ssl.GUARD_DEADLINE, ssl.ALERT_TOO_MUCH_WORK) from exc
        if changes is not None and changes(None if plot_key == ALERT_CALLS_KEY else plot_key):
            raise ssl.ScriptRefused(ssl.GUARD_CHART_END, f"{address} {ssl.CHART_END_WHY}")
        if plot_key == ALERT_CALLS_KEY:
            # (coverage item 2) 1.0 on a bar the script called bar.alert() on, else 0.0, with each bar's message
            ran = min(len(rows), ssl.MAX_BARS)
            pad = len(rows) - ran
            values: list = [None] * pad + [0.0] * ran
            messages: dict = {}
            for at, said in (r.get("alerts") or {}).items():
                if 0 <= at < ran:
                    values[pad + at] = 1.0
                    texts = [m for m in said if m]
                    messages[pad + at] = "; ".join(texts)[:ALERT_CALLS_MESSAGE_MAX] if texts else None
            _until_ready(values, rows, tf, (supply or {}).get("live") or ())
            return RuntimeAlertColumn(values, messages)
        col = r["columns"].get(plot_key)
        if col is None:
            raise AssertionError(f"{address}: the script no longer returns {plot_key!r}")
        if len(col) != min(len(rows), ssl.MAX_BARS):
            raise AssertionError(f"{address}: the script column is {len(col)} long for {len(rows)} bars")
        return _until_ready(([None] * (len(rows) - len(col))) + col, rows, tf, (supply or {}).get("live") or ())

    def fn(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
           sym: Optional[str] = None, ticker: Optional[str] = None) -> Optional[float]:
        return _last_finite(column(bars, params, tf, sym, ticker=ticker))

    fn.takes_ticker = True                              # type: ignore[attr-defined]
    column.takes_ticker = True                          # type: ignore[attr-defined]
    column.__name__ = f"_script_column_{def_id}_{plot_key}"
    fn.__name__ = f"_script_value_{def_id}_{plot_key}"
    fn.column = column                                  # type: ignore[attr-defined]
    def daily_why(bars: list, params: Optional[Mapping], tf: Optional[str], sym: Optional[str]) -> Optional[tuple]:
        """Why a declared daily read cannot be computed here (``(code, sentence)``), or None."""
        code = str(tf or "").strip().upper()
        if code in ("D", "W", "M"):
            # (2026-12-22) on bars of a day or longer 'D' is the days inside each bar (`bar.intrabars`), or the bars
            # themselves: only days not in hand withhold it. A `bar.tf('D')` there is refused when it is read
            if code == "D" or not sym or not any(f.reads_daily is not None for f in read_fns.values()):
                return None
            from api.services import alert_daily_supply
            return alert_daily_supply.days_inside(sym, list(bars or []), code)[1]
        why = next((why for f in read_fns.values() if f.reads_daily is not None
                    for why in [f.daily_why(bars, {}, tf, sym)] if why), None)
        # (2026-12-22) a week or month below a day is computed on the days too: withheld by name until they are confirmed
        return why or (_finished_periods_frame(sym, bars)[1] if fn.reads_periods and sym and tf else None)

    def withheld(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
                 sym: Optional[str] = None) -> Optional[str]:
        why = daily_why(bars, params, tf, sym)
        if why:
            return _daily_sentence(why)
        names = ssl.script_reads(script_document_at(definition, params))[0]
        return _live_others_why(_live_others(names, tf, sym), tf, bars)

    fn.daily_why = daily_why                            # type: ignore[attr-defined]
    fn.withheld = withheld                              # type: ignore[attr-defined]
    daily = [f.reads_daily for f in read_fns.values() if f.reads_daily is not None]
    fn.reads_daily = tuple(sorted({t for d in daily for t in d})) if daily else None  # type: ignore[attr-defined]
    column.reads_daily = fn.reads_daily                 # type: ignore[attr-defined]
    # (2026-12-22) it reads months: on a weekly alert that takes the timeframe, the symbol and the days inside each week
    fn.reads_months = column.reads_months = (           # type: ignore[attr-defined]
        tuple(s for s in declared_syms if s) if "M" in ssl.script_reads(script_document_at(definition, None))[1] else None)
    # (2026-12-22) it reads weeks or months: below a day that takes the timeframe, the symbol and the symbol's daily bars. A
    # timeframe SETTING may name either.
    fn.reads_periods = column.reads_periods = (         # type: ignore[attr-defined]
        bool({"W", "M"} & set(ssl.script_reads(script_document_at(definition, None))[1]))
        or any(isinstance(x, Mapping) and x.get("scriptRead") == "timeframe" for x in (definition.get("inputs") or [])))
    fn.block_runs_refusal = lambda *a, **k: None        # type: ignore[attr-defined]
    # ⭐⭐ gap #1: a script that reads another symbol is handed the alert's timeframe (`call_series`)
    fn.reads_symbols = declared_syms                    # type: ignore[attr-defined]
    column.reads_symbols = declared_syms                # type: ignore[attr-defined]
    fn.reads_data = tuple(data_fns)                     # type: ignore[attr-defined]
    column.reads_data = tuple(data_fns)                 # type: ignore[attr-defined]
    fn.lookback = None                                  # type: ignore[attr-defined]
    fn.drawn_signal = drawn_signal(definition, plot_key)  # type: ignore[attr-defined]
    return fn


def _make_runtime_value_fn(row: Mapping[str, Any], def_id: str, plot_key: str,
                           definition: Mapping[str, Any]) -> Callable[..., Optional[float]]:
    """One admitted (runtime document, plot) -> "what number is this script at now".

    The `_make_value_fn` shape (``fn`` + ``fn.column``), with the symbol the run reads:
    ``fn(bars, params, tf=None, sym=None)``. Callers reach it through `call_series`, the
    one place that knows which arguments a value function takes.

    The column is ``len(bars)`` long, ``None`` for na and for every bar after the newest
    closed one. A refusal (the stored verdict, the server-lane admission, the run, the
    transport) RAISES `runtime_server_lane.ServerLaneWithheld` by name -- never an
    all-``None`` column -- so the cycle records nothing and `diagnose` names the guard.
    `_last_finite` reads the value, exactly as for a formula."""
    from api.services import pine_runtime_client as prc
    from api.services import runtime_server_lane as rsl

    address = f"{def_id}.{plot_key}"

    def column(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
               sym: Optional[str] = None) -> list:
        if not sym or not tf:
            raise rsl.ServerLaneWithheld(
                prc.INTEGRITY, f"{address}: a script drawn bar by bar runs on one symbol and "
                "timeframe, and this call named none")
        batch = _RUNTIME_BATCH.get()
        now = batch.now if batch is not None and (batch.sym, batch.tf) == (sym, tf) else time.time()
        try:
            wire, k, start, from_listing = runtime_run_bars(bars, tf, now, sym)
        except RuntimeBarsRefused as exc:
            raise rsl.ServerLaneWithheld(exc.guard, exc.sentence) from exc
        out: list = [None] * len(bars or [])
        if k < 0:
            return out
        moved = runtime_setting_moved(definition, params)
        if moved:
            raise rsl.ServerLaneWithheld(moved[0], f"{address}: {moved[1]}")
        run = rsl.runtime_column_fn(row, plot_key, RUNTIME_LANE, client_factory=_client_factory())
        col = run(wire, runtime_inputs_for(definition, params), tf=str(tf), ticker=str(sym),
                  history_from_listing=from_listing)
        if len(col) != len(wire):
            raise AssertionError(
                f"{address}: the runtime column is {len(col)} long for {len(wire)} closed bars")
        for i, v in enumerate(col):
            out[start + i] = v if isinstance(v, (int, float)) and math.isfinite(v) else None
        return out

    def fn(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
           sym: Optional[str] = None) -> Optional[float]:
        return _last_finite(column(bars, params, tf, sym))

    def withheld(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
                 sym: Optional[str] = None) -> Optional[str]:
        """No block-run gates: `meta.blockRuns` is an `ast` stamp (design 5.2 step 5); the
        runtime decides its own analogue inside the run and answers with a guard."""
        return None

    column.__name__ = f"_runtime_column_{def_id}_{plot_key}"
    fn.__name__ = f"_runtime_value_{def_id}_{plot_key}"
    for f in (fn, column):
        f.runtime_plot = plot_key                       # type: ignore[attr-defined]
        f.runtime_row = row                             # type: ignore[attr-defined]
        f.reads_symbols = ()                            # type: ignore[attr-defined]
    fn.column = column                                  # type: ignore[attr-defined]
    fn.withheld = withheld                              # type: ignore[attr-defined]
    fn.block_runs_refusal = lambda *a, **k: None        # type: ignore[attr-defined]
    fn.lookback = None                                  # type: ignore[attr-defined]
    fn.drawn_signal = drawn_signal(definition, plot_key)  # type: ignore[attr-defined]
    return fn


class RuntimeAlertColumn(list):
    """The alert() target's column: 1.0 on a closed bar the script called alert() on, 0.0 on every
    other closed bar, ``None`` after the newest closed one; ``.messages`` = ``{bar index: text or
    None}`` (None: the script's message could not be read, AL1's ``messageWithheld``)."""

    def __init__(self, values: Any, messages: Mapping[int, Optional[str]]):
        super().__init__(values)
        self.messages = dict(messages)


def _make_runtime_alert_fn(row: Mapping[str, Any], def_id: str,
                           definition: Mapping[str, Any]) -> Callable[..., Optional[float]]:
    """TRACK 6, AL3: one admitted runtime document -> "did the script call alert() on this bar".
    The `_make_runtime_value_fn` shape and prelude (symbol, timeframe, closed bars, the timeframe
    setting, the admission asked on every call); the run asks ``want=('#alerts',)``
    (`runtime_server_lane.runtime_alerts_fn`) and its record becomes a 0/1 column."""
    from api.services import pine_runtime_client as prc
    from api.services import runtime_server_lane as rsl

    address = f"{def_id}.{ALERT_CALLS_KEY}"

    def column(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
               sym: Optional[str] = None) -> list:
        if not sym or not tf:
            raise rsl.ServerLaneWithheld(
                prc.INTEGRITY, f"{address}: a script drawn bar by bar runs on one symbol and "
                "timeframe, and this call named none")
        batch = _RUNTIME_BATCH.get()
        now = batch.now if batch is not None and (batch.sym, batch.tf) == (sym, tf) else time.time()
        try:
            wire, k, start, from_listing = runtime_run_bars(bars, tf, now, sym)
        except RuntimeBarsRefused as exc:
            raise rsl.ServerLaneWithheld(exc.guard, exc.sentence) from exc
        if k < 0:
            return RuntimeAlertColumn([None] * len(bars or []), {})
        moved = runtime_setting_moved(definition, params)
        if moved:
            raise rsl.ServerLaneWithheld(moved[0], f"{address}: {moved[1]}")
        run = rsl.runtime_alerts_fn(row, RUNTIME_LANE, client_factory=_client_factory())
        record = run(wire, runtime_inputs_for(definition, params), tf=str(tf), ticker=str(sym),
                     history_from_listing=from_listing)
        n = len(wire)
        # (e100) a bar before the curtain was not sent: nothing is known of it (None), never "no alert" (0)
        values: list = [None] * start + [0.0] * n + [None] * (len(bars or []) - start - n)
        texts: dict = {}
        for event in (record or {}).get("events") or []:
            bar = event.get("bar")
            if not isinstance(bar, int) or isinstance(bar, bool) or not 0 <= bar < n:
                continue                     # an event the record could not place on a bar
            values[start + bar] = 1.0
            msg = event.get("message")
            texts.setdefault(start + bar, []).append(msg if isinstance(msg, str) else None)
        messages = {}
        for bar, parts in texts.items():
            said = [p for p in parts if p]
            messages[bar] = "; ".join(said)[:ALERT_CALLS_MESSAGE_MAX] if said else None
        return RuntimeAlertColumn(values, messages)

    def fn(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
           sym: Optional[str] = None) -> Optional[float]:
        return _last_finite(column(bars, params, tf, sym))

    def withheld(bars: list, params: Optional[Mapping] = None, tf: Optional[str] = None,
                 sym: Optional[str] = None) -> Optional[str]:
        return None

    column.__name__ = f"_runtime_alert_calls_column_{def_id}"
    fn.__name__ = f"_runtime_alert_calls_{def_id}"
    for f in (fn, column):
        f.runtime_plot = ALERT_CALLS_KEY                 # type: ignore[attr-defined]
        f.runtime_row = row                             # type: ignore[attr-defined]
        f.reads_symbols = ()                            # type: ignore[attr-defined]
    fn.column = column                                  # type: ignore[attr-defined]
    fn.withheld = withheld                              # type: ignore[attr-defined]
    fn.block_runs_refusal = lambda *a, **k: None        # type: ignore[attr-defined]
    fn.lookback = None                                  # type: ignore[attr-defined]
    return fn


def alert_calls_message(alert: Mapping[str, Any], bars: list, index: int) -> Optional[str]:
    """The script's alert() message on closed bar ``index`` for an alert() target, or ``None``
    (not such a target, no message, or anything unreadable: a fire is NEVER held for its text).
    Inside the cycle the column is answered from the group's batch, so this costs no request."""
    try:
        address = str(alert.get("indicator") or "")
        if not is_alert_calls_address(address):
            return None
        fn = USER_FUNCS.get(scoped_key(alert.get("user_id"), address))
        column = getattr(fn, "column", None)
        if column is None:
            return None
        from api.services import indicator_alert_evaluator as ev
        col = column(bars, ev._parse_params(dict(alert)), alert.get("tf"), alert.get("sym"))
        return (getattr(col, "messages", None) or {}).get(index)
    except Exception:  # noqa: BLE001 -- the fire is delivered without its text
        return None


def call_series(f: Any, bars: list, params: Mapping, *, tf: Optional[str] = None,
                sym: Optional[str] = None) -> Any:
    """⭐ THE ONE CALL SHAPE for an alert value function or column: a runtime plot takes
    the timeframe and the symbol (the run reads both), a builtin column that reads a
    BENCHMARK (`alert_rs_series`, `fn.reads_benchmark`) the timeframe and the symbol too
    (the benchmark is resolved per symbol, at the alert's own timeframe), a plot reading
    another symbol the timeframe (`_symbol_bars`), every other the bars and params alone.
    The two evaluator lanes and `diagnose` call through here, and the prefill does for a
    runtime plot, so none can hand a runtime plot a call without the symbol it runs on."""
    if getattr(f, "runtime_plot", None) is not None:
        return f(bars, params, tf=tf, sym=sym)
    # ⭐ 2026-11-06 (RS 2b-04) -- the two-symbol lane. Without tf and sym the column
    # answers no value (closed lane only), so this branch is what lets it fire at all.
    if getattr(f, "reads_benchmark", False):
        return f(bars, params, tf=tf, sym=sym)
    # ⭐⭐ (2026-12-21) a JavaScript plot is told which symbol its bars are of (``bar.ticker``) on every one of these
    # shapes: the arguments it was called with before are the same, so no read it makes is computed differently.
    own = {"ticker": sym} if getattr(f, "takes_ticker", False) else {}
    if getattr(f, "reads_data", None) or getattr(f, "reads_daily", None) is not None:
        return f(bars, params, tf=tf, sym=sym, **own)
    if getattr(f, "reads_months", None) is not None and str(tf or "").strip().upper() == "W":
        return f(bars, params, tf=tf, sym=sym, **own)
    if getattr(f, "reads_periods", False) and tf:
        from api.services.ast_interpret import is_below_a_day
        if is_below_a_day(tf):
            return f(bars, params, tf=tf, sym=sym, **own)
    if getattr(f, "reads_symbols", None):
        from api.services import alert_other_symbols
        if alert_other_symbols.enabled():
            own = own or {"sym": sym}           # (2026-12-22) which of those symbols is the alert's own
        return f(bars, params, tf=tf, **own)
    if getattr(f, "reads_clock", False):
        return f(bars, params, tf=tf)
    return f(bars, params, **own)


def _stored_row(user_id: Any, def_id: str, version: Any = None) -> Optional[dict]:
    from api.services import user_definitions
    try:
        return user_definitions.get(user_id, def_id, version)
    except Exception:  # noqa: BLE001
        return None


def runtime_window_for_alert(alert: Mapping[str, Any]) -> Optional[int]:
    """The window a RUNTIME alert reads (`runtime_window`), or ``None`` for any other
    alert. No admission, no bars, no service call: the registered function says it is a
    runtime plot, or the stored row's lane does."""
    address = str(alert.get("indicator") or "")
    if not is_user_address(address):
        return None
    fn = USER_FUNCS.get(scoped_key(alert.get("user_id"), address))
    if fn is not None:
        return runtime_window(alert.get("tf")) if getattr(fn, "runtime_plot", None) else None
    def_id, _plot = str(address).partition(".")[::2]
    row = _stored_row(alert.get("user_id"), def_id, alert.get("def_version"))
    if row and is_runtime_document(row.get("definition")):
        return runtime_window(alert.get("tf"))
    return None


def _runtime_fn_is_current(fn: Any, user_id: Any, def_id: str) -> bool:
    """Is the registered runtime function still the stored definition's newest version?

    ⛔ A runtime save does not `forget` (`user_definitions._save_runtime` appends and
    returns; the formula `save` forgets on every append), so a function captured at arm
    would run the OLD script for ever after an edit. Asked on every registry hit: a new
    version, a changed source or a tombstone drops the entry and re-enters the arm path."""
    held = getattr(fn, "runtime_row", None) or {}
    row = _stored_row(user_id, def_id, None)
    return (bool(row) and row.get("deleted_at") is None
            and row.get("version") == held.get("version")
            and row.get("ast_hash") == held.get("ast_hash"))


def _gate_server_lane(row: Mapping[str, Any]) -> None:
    """5.2 step 4 -- `runtime_definitions.server_lane_refusal(row, lane="alert")`, the ONLY
    admission question a server lane asks of a runtime document, asked before any network
    call. A refusal is the gate `server-lane` carrying the guard and its own sentence."""
    from api.services import runtime_definitions
    try:
        refused = runtime_definitions.server_lane_refusal(row, lane=RUNTIME_LANE)
    except Exception as exc:  # noqa: BLE001 -- an admission that cannot answer admits nothing
        refused = ("runtime:server-unavailable",
                   f"the server-lane admission could not answer ({type(exc).__name__})")
    if refused is None:
        return
    if not (isinstance(refused, tuple) and len(refused) == 2):
        refused = ("runtime:server-unavailable", "the server-lane admission gave no reason")
    guard, sentence = refused
    exc = AdmissionRefused(
        "server-lane",
        f"{row.get('def_id')!r} {REFUSAL_FRAGMENTS['server-lane']} ({guard}: {sentence})")
    exc.runtime_guard = guard                           # type: ignore[attr-defined]
    exc.runtime_sentence = sentence                     # type: ignore[attr-defined]
    raise exc


def _server_run_refusal(def_id: str, plot: str, guard: str, sentence: str) -> AdmissionRefused:
    exc = AdmissionRefused(
        "server-run", f"{def_id}{'.' + plot if plot else ''}: {REFUSAL_FRAGMENTS['server-run']} "
        f"({guard}: {sentence})")
    exc.runtime_guard = guard                           # type: ignore[attr-defined]
    exc.runtime_sentence = sentence                     # type: ignore[attr-defined]
    return exc


def _gate_runtime_service(row: Mapping[str, Any], definition: Mapping[str, Any], def_id: str,
                          bars: list, *, sym: Optional[str], tf: Optional[str],
                          params: Optional[Mapping]) -> dict:
    """⭐ REPLACES `_gate_cross_lane` FOR A RUNTIME DOCUMENT (design 5.1). ONE service run
    on the alert's own bars, symbol, timeframe and inputs must answer ``ok``; its answer
    per plot is returned (``{"plots": {key: None | Refusal}, ...}``). The host parity the
    formula lane proves here at 1e-9 is proved for the runtime by HP-3 at build time, not
    per arm. A run-wide refusal (or a transport failure) RAISES `server-run` with the
    guard's sentence; a per-output refusal withholds that plot only (`admit_user_definition`)."""
    from api.services import pine_runtime_client as prc
    if not bars:
        raise AdmissionRefused("bars", f"{REFUSAL_FRAGMENTS['bars']}: {def_id}")
    if not sym or not tf:
        raise _server_run_refusal(def_id, "", prc.INTEGRITY,
                                  "a script drawn bar by bar is armed on one symbol and timeframe, "
                                  "and this arm named none")
    try:
        wire, k, _start, from_listing = runtime_run_bars(bars, tf, time.time(), sym)
    except RuntimeBarsRefused as exc:
        raise _server_run_refusal(def_id, "", exc.guard, exc.sentence) from exc
    if k < 0 or not wire:
        raise AdmissionRefused("bars", f"{REFUSAL_FRAGMENTS['bars']}: {def_id} (no bar has closed)")
    moved = runtime_setting_moved(definition, params)
    if moved:
        raise _server_run_refusal(def_id, "", moved[0], moved[1])
    keys = runtime_alert_keys(definition)
    job = prc.Job(job=f"{sym}|{tf}|arm", ticker=str(sym), tf=str(tf), bars=wire,
                  want=tuple(_runtime_want(k) for k in keys),
                  runtime_inputs=runtime_inputs_for(definition, params),
                  history_from_listing=from_listing)
    [res] = _runtime_client().run(def_id=def_id, version=row.get("version"), doc=definition,
                                  owner_id=row.get("user_id"), profile=RUNTIME_LANE, jobs=[job])
    run = res.run_refusal()
    if run is None and res.status != "ok":
        run = prc.Refusal("*", prc.INTEGRITY, "the job is withheld with no run-wide reason")
    if run is not None:
        raise _server_run_refusal(def_id, "", run.guard, run.sentence)
    return {"plots": {key: res.refusal_for(_runtime_want(key)) for key in keys}, "compared": len(wire),
            "rel_tol": None, "digest": res.digest}


@contextlib.contextmanager
def runtime_cycle_batch(alerts: Sequence[Mapping[str, Any]], bars: list, sym: str, tf: str):
    """⭐ THE CYCLE'S ONE REQUEST PER (sym, tf) GROUP (design 5.1, `indicator_alert_service`
    row): every ARMED runtime alert of the group on one stored definition version is sent
    in ONE request over the group's own closed bars -- one job per distinct input set,
    wanting every plot those alerts watch -- before any of them is evaluated; each alert's
    value function then reads its answer from the batch (`_BatchedClient`). A request
    carries one definition (design 3.2), so a group with alerts on two definitions costs
    two requests; it never costs one per alert.

    ⛔ THE ADMISSION IS ASKED BEFORE THE REQUEST (5.2 steps 2 and 4, the same two
    authorities `runtime_column_fn` asks per call): a killed, staged-off or engine-refused
    definition is not sent at all, and each of its alerts is then refused by name, with no
    network, when it is evaluated. Only a registered (armed) function is batched; a
    registry miss re-arms on its own path. Nothing here raises into the cycle."""
    batch = RuntimeBatch(str(sym), str(tf), time.time())
    try:
        _prime_runtime_batch(batch, alerts, bars)
    except Exception:  # noqa: BLE001 -- a failed prime costs requests, never a value
        import logging
        logging.getLogger(_logger_name).exception("[alert-user-series] runtime batch prime failed")
    token = _RUNTIME_BATCH.set(batch)
    try:
        yield batch
    finally:
        _RUNTIME_BATCH.reset(token)


def _prime_runtime_batch(batch: RuntimeBatch, alerts: Sequence[Mapping[str, Any]], bars: list) -> None:
    from api.services import indicator_alert_evaluator as ev
    from api.services import pine_runtime_client as prc
    per_def: dict = {}
    for alert in alerts:
        address = str(alert.get("indicator") or "")
        if not is_user_address(address):
            continue
        fn = USER_FUNCS.get(scoped_key(alert.get("user_id"), address))
        row = getattr(fn, "runtime_row", None) if fn is not None else None
        if not row:
            continue
        # a function captured before an edit is not batched: its alert re-arms on the
        # new version (`value_function_for_alert`), and a stale run would be wasted
        if not _runtime_fn_is_current(fn, alert.get("user_id"), str(row.get("def_id"))):
            continue
        per_def.setdefault((str(row.get("user_id")), str(row.get("def_id")), row.get("version")),
                           (row, []))[1].append((alert, fn.runtime_plot))
    if not per_def:
        return
    try:
        wire, k, _start, from_listing = runtime_run_bars(bars, batch.tf, batch.now, batch.sym)
    except RuntimeBarsRefused:
        return
    if k < 0 or not wire:
        return
    from api.services import runtime_server_lane as rsl
    for (_owner, def_id, version), (row, members) in per_def.items():
        # ⭐ FIX r1 -- 5.2 steps 2 and 4 through THE one public question
        # (`runtime_server_lane.admission`, the chain `runtime_column_fn` asks per call),
        # per plot; a refused plot is not sent, and an all-refused definition sends nothing.
        members = [(alert, plot) for alert, plot in members
                   if rsl.admission(row, plot, RUNTIME_LANE) is None]
        if not members:
            continue
        definition = row.get("definition") or {}
        jobs: dict = {}
        for alert, plot in members:
            params = ev._parse_params(dict(alert))
            # a moved timeframe setting is not batched: its own call withholds it by name (`column`)
            if runtime_setting_moved(definition, params):
                continue
            inputs = runtime_inputs_for(definition, params)
            ikey = json.dumps(inputs, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                              default=str)
            jobs.setdefault(ikey, (inputs, set()))[1].add(plot)
        batch_jobs = [prc.Job(job=f"{batch.sym}|{batch.tf}|{i}", ticker=batch.sym, tf=batch.tf,
                              bars=wire, want=tuple(sorted(_runtime_want(p) for p in plots)),
                              runtime_inputs=inputs, history_from_listing=from_listing)
                      for i, (inputs, plots) in enumerate(jobs.values())]
        batch.requests += 1
        results = _runtime_client().run(def_id=def_id, version=version, doc=definition,
                                        owner_id=row.get("user_id"), profile=RUNTIME_LANE,
                                        jobs=batch_jobs)
        for job, res in zip(batch_jobs, results):
            key = RuntimeBatch.key(def_id, version, job)
            if key is not None:
                batch.results[key] = (set(job.want), res)


def lookback_for_alert(alert: Mapping[str, Any]) -> Optional[int]:
    """A USER alert's declared lookback, or ``None`` for a builtin address.

    ⛔ NO ADMISSION, NO BARS, NO SUBPROCESS. This is asked BEFORE the cycle
    fetches bars, so it must not be able to reach `value_function_for_alert` —
    whose registry-miss branch calls `arm_for_alert`, which fetches bars. A
    reader that could re-enter the fetch it is sizing is a cycle, not a helper.

    Registered instance → the number `_make_value_fn` computed at admission.
    Registry miss (a fresh process, or right after a save) → the STORED
    definition, read plainly with no gate applied, because this answers "how much
    past does the formula name" and not "may this alert run" — those are
    different questions and only the second one is allowed to refuse.

    ``None`` on anything unreadable: the caller falls back to the floor, which is
    strictly more history than this lane used to read, and
    `ast_interpret.unresolved_lookback` still refuses to invent a number if even
    that is short.
    """
    address = str(alert.get("indicator") or "")
    if not is_user_address(address):
        return None
    # ⭐ W5-T13 -- a RUNTIME document has no tree to measure: the profile's window
    # (design 5.1: 5,000 D / 32,768 intraday).
    window = runtime_window_for_alert(alert)
    if window is not None:
        return window
    fn = USER_FUNCS.get(scoped_key(alert.get("user_id"), address))
    known = getattr(fn, "lookback", None)
    if isinstance(known, int) and not isinstance(known, bool):
        return known
    try:
        from api.services import ast_interpret, user_definitions
        def_id, _plot_key = split_user_address(address)
        row = user_definitions.get(alert.get("user_id"), def_id,
                                   alert.get("def_version"))
        if not row:
            return None
        tree = ((row.get("definition") or {}).get("compute") or {}).get("ast")
        if tree is None:
            return None
        return ast_interpret.max_lookback(tree)
    except Exception:                                    # noqa: BLE001
        return None


# ─── THE THREE GATES ─────────────────────────────────────────────────────────

def _gate_definition(user_id: Any, def_id: str, version: Optional[int]) -> dict:
    """The definition exists, on THIS account, at the version being armed."""
    from api.services import user_definitions
    row = user_definitions.get(user_id, def_id, version)
    if row is None or row.get("deleted_at") is not None:
        raise AdmissionRefused(
            "definition",
            f"{def_id!r} {REFUSAL_FRAGMENTS['definition']}"
            + (f" at version {version}" if version is not None else ""))
    return row


def _gate_engine(row: Mapping[str, Any], def_id: str) -> None:
    """⭐ SAVED-SCRIPT AUTO-UPGRADE — a stored version today's script engine refuses
    (recorded by the member's browser, `user_definitions.record_engine_status`) is
    WITHHELD here by name, so the alert lane never evaluates maths the member's own
    chart has stopped drawing. Gate `withheld`: the alert surfaces through the same
    `refusal_for_alert` → needs-attention path every other withheld value uses.
    ⚠️ fix/prod-ternary-history adds `block_runs_withheld` on the same gate name;
    the two are independent conditions and merge side by side."""
    from api.services import user_definitions
    why = user_definitions.engine_withheld_reason(row)
    if why:
        raise AdmissionRefused(
            "withheld", f"{def_id!r} {REFUSAL_FRAGMENTS['withheld']} ({why})")


def _gate_lane(row: Mapping[str, Any]) -> dict:
    """It is a FORMULA. `compute.kind` is the lane, and only `ast` is one.

    ⭐ W5-T13 -- OR A RUNTIME DOCUMENT THE SERVER LANES RUN. `compute.kind == "runtime"`
    is admitted when `runtime_definitions.server_lane_refusal(row, lane="alert")` is
    None (design 5.1); otherwise it is refused at `server-lane` with the guard's own
    sentence (`_gate_server_lane`). A runtime row stores no requirements (`"[]"`), so
    asking this before `_gate_requirements` cannot change which door a member reads."""
    definition = row.get("definition") or {}
    compute = definition.get("compute") or {}
    if is_runtime_document(definition):
        _gate_server_lane(row)
        return definition
    # ⭐⭐ THE SCRIPT LANE (2026-11-29): a JavaScript indicator draws on the chart only, for now; refused by its own sentence
    from api.services import script_definitions, script_server_lane
    if script_definitions.is_script(definition):
        # ⭐⭐ THE SCRIPT LANE ON THE SERVER (2026-11-29): the chart's own prelude in QuickJS (`script_server_lane`)
        why = script_server_lane.refusal_of(definition)
        if why is not None:
            raise AdmissionRefused("lane", f"{row.get('def_id')!r}: {why.sentence}")
        return definition
    if compute.get("kind") != "ast":
        raise AdmissionRefused(
            "lane",
            f"{row.get('def_id')!r} declares compute.kind "
            f"{compute.get('kind')!r} — it {REFUSAL_FRAGMENTS['lane']}")
    return definition


def _gate_requirements(row: Mapping[str, Any], def_id: str) -> None:
    """⭐ WHAT THE SCRIPT NEEDS, ASKED OF THE ALERT LANE — the STORED answer.

    Read off the row exactly as `_gate_repaint` reads the stored linter verdict,
    and for the identical reason: the contract a member saved under and the
    contract an alert was armed under must be ONE fact. `consumer_refusal` is the
    single authority all five consumers share, so this door cannot drift from the
    sweep's or the screener's.

    ⛔ IT RUNS BEFORE `_gate_repaint` AND THAT ORDER IS DELIBERATE. Both are
    cheap and deterministic, but a `window_dependent` script is refused for
    EVERY member on EVERY plot, while a repaint refusal is per-plot and can be
    acknowledged away. Asking the unconditional question first means the refusal
    a member reads is the one they can actually act on.
    """
    from api.services import user_definitions                       # noqa: PLC0415
    why = user_definitions.consumer_refusal("alert", row.get("requirements"))
    if why:
        raise AdmissionRefused(
            "requirements", f"{def_id} {REFUSAL_FRAGMENTS['requirements']}: {why}")


def _gate_repaint(row: Mapping[str, Any], definition: Mapping[str, Any]) -> None:
    """⭐ THE BADGE IS A GATE, NOT A LABEL (spec §1.3).

    The verdict READ HERE is the one `user_definitions.save` STORED at save time
    from `ast_lint.lint_definition` — the shipped linter's own measurement, per
    PLOT, which is the granularity the owner ruled on. It is not recomputed:
    Phase D Task 10's store pinned that deliberately so a linter change cannot
    re-badge a definition that was already admitted without anybody noticing.

    Three outcomes, and the middle one is the whole reason this is a gate:

      * `non-repainting`      -> admitted.
      * `preview-repaints`    -> admitted ONLY with a recorded acknowledgement.
        The chikou case is the live example: a value that is FINAL the moment bar
        i+k closes but moves until then. An alert on it is defensible if the
        author has been told; it is a support ticket if they have not.
      * `repaints`            -> refused outright. An alert whose own fire may
        stop having happened is not an alert.
    """
    # ⭐ W5-T13 -- a runtime document's class is RE-DERIVED from its source by the one
    # reader the store and the client door use (`runtime_definitions.repaint_stamp`,
    # design 5.1), never read off the stored column or the document.
    # ⭐⭐ (2026-12-29) a script document is MEASURED, per output, on the bars the alert reads: at arming
    # (`_admit_script_definition`) and at every evaluation (`_make_script_value_fn`). ⚰️ Its stored label is the
    # text's ("it mentions bar.isLast or bar.count"), and reading it here refused the line beside a last-bar table.
    from api.services import script_definitions as _sd
    if _sd.is_script(definition):
        return
    if is_runtime_document(definition):
        from api.services import runtime_definitions
        verdicts = runtime_definitions.repaint_stamp(definition)
    else:
        verdicts = row.get("repaint") or {}
    for plot_key in sorted(verdicts):
        mode = verdicts[plot_key]
        if mode == REPAINT_CLEAN:
            continue
        if mode == REPAINT_PREVIEW:
            if _ack_for(definition, plot_key):
                continue
            raise AdmissionRefused(
                "repaint",
                f"{row.get('def_id')}.{plot_key} measures {mode!r} and "
                f"{PREVIEW_ACK_FRAGMENT} — record one in "
                f"meta.{REPAINT_ACK_KEY} for this version to arm it anyway")
        raise AdmissionRefused(
            "repaint",
            f"{REFUSAL_FRAGMENTS['repaint']}: {row.get('def_id')}.{plot_key} "
            f"measures {mode!r}")


def _ack_for(definition: Mapping[str, Any], plot_key: str) -> bool:
    """Has the author acknowledged the preview-repaint badge for this plot?

    Accepts a truthy scalar (the whole definition acknowledged) or a mapping
    keyed by plot — because the verdict is per plot and an acknowledgement that
    could only be given wholesale would be an acknowledgement of things the
    author never read.
    """
    ack = ((definition.get("meta") or {}).get(REPAINT_ACK_KEY))
    if isinstance(ack, Mapping):
        return bool(ack.get(plot_key))
    return bool(ack)


def _gate_budget(definition: Mapping[str, Any], def_id: str) -> None:
    """⭐ AT THE VERSION BEING ARMED, WHICH IS THE ENTIRE POINT.

    `ast_budget` states it in its own docstring: *a definition registered under
    one budget and run under a later, smaller one computes forever at the old
    cost*. Registration happened whenever the author last saved; arming is now.
    Checking here is what makes a budget that TIGHTENED reach the alerts that
    were already armed under the looser one, at the next arm rather than never.

    ⛔ `BudgetExceeded` IS CAUGHT AND RE-RAISED, EVERY OTHER `TableRefusal` IS
    NOT. `check_budget` calls `node_count` and `max_lookback`, which can refuse
    `interpret:node` / `resolve:function` / `resolve:arity` / `resolve:window` —
    those are the TABLE saying no, not the budget, and relabelling one as a
    budget refusal is the wrong-door defect this module's header is about. They
    propagate as themselves.
    """
    # ⭐ W5-T13 -- does not apply to a runtime document (design 5.1): its budgets are
    # the runtime's own instruction limits, enforced inside the service run.
    if is_runtime_document(definition):
        return
    # (coverage item 2, 2026-12-06) nor to a JavaScript document: it has no AST (`check_budget(None)` refused it as
    # "not a canonical node", so no JS script ever reached the member's alert catalogue); the QuickJS lane enforces
    # its own limits (`script_server_lane`).
    from api.services import script_definitions as _sd
    if _sd.is_script(definition):
        return
    from api.services import ast_budget
    compute = definition.get("compute") or {}
    try:
        ast_budget.check_budget(compute.get("ast"), ast_budget.document_budget(compute))   # E1b
    except ast_budget.BudgetExceeded as exc:
        raise AdmissionRefused(
            "budget",
            f"{def_id} {REFUSAL_FRAGMENTS['budget']}: {exc}") from exc


# ─── the arm-time cross-lane equality ────────────────────────────────────────

def _conformance():
    """`tools/ast_conformance` — the ONE cross-lane comparator, imported by path.

    ⛔ CALLED, NOT REIMPLEMENTED, AND THE LAYERING VIOLATION IS THE LESSER EVIL.
    That module already owns `run_js` (one node process, argv as a list, payload
    on stdin, `Array.from` so a warmup `null` is not coerced to 0), `run_py`, and
    `compare_lanes` — whose three refusals are precisely the "a zero that means
    nothing" shapes this gate must not produce: an empty lane, mismatched case
    ids, and columns of different lengths. A second comparator here would be a
    second definition of what agreement means, on the one number this phase's
    whole contract rests on.
    """
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    tools = os.path.join(root, "tools")
    if tools not in sys.path:
        sys.path.insert(0, tools)
    import ast_conformance                                    # noqa: PLC0415
    return ast_conformance


#: The case id the arm-time comparison uses. One case, because one definition is
#: being armed; named rather than anonymous so a difference report says what it
#: is about.
ARM_CASE_ID = "arm"


def cross_lane_report(tree: Any, bars: list, inputs: Optional[Mapping] = None,
                      opts: Optional[Mapping] = None) -> dict:
    """Run BOTH lanes over `tree` on `bars`, WITH `inputs`, and return `compare_lanes`' verdict.

    Separated from the gate so a test can read the numbers (`compared`,
    `differences`) rather than only observe a raise — a gate whose measurement
    cannot be printed is a gate nobody can audit.

    ⚰️ THIS TOOK NO `inputs` AND THE HARNESS BEHIND IT HAD NO CONCEPT OF ONE, so
    the 1e-9 equality was established for an EMPTY input map while
    `_make_value_fn` evaluates the same tree with `_inputs_for(definition,
    params)` — the audit's own finding: *"the arm-time 'lanes agree at 1e-9'
    proof runs on an input map neither production lane uses."* And a formula that
    REFERENCED a declared input never got as far as a row: `run_py` raised
    `TableRefusal('resolve:name')`, `_gate_cross_lane` turned it into a
    `cross-lane` refusal, and no member could arm a formula naming their own
    knob. ONE case object carries the map into both lanes (`ast_conformance
    .case_inputs`), so the two can never be handed different ones.
    """
    conf = _conformance()
    # ⭐ P0G -- AND THE DEFINITION'S SEMANTICS, carried in the SAME case object
    # (`ast_conformance.case_opts`), so a document stamped `meta.semantics: 2` is
    # proven equal under the evaluation production runs, never under the legacy one.
    cases = [{"id": ARM_CASE_ID, "ast": tree, "inputs": dict(inputs or {}),
              **({"opts": dict(opts)} if opts else {})}]
    js = conf.run_js(cases, bars)
    py = conf.run_py(cases, bars)
    return conf.compare_lanes(js, py)


def _gate_cross_lane(definition: Mapping[str, Any], def_id: str,
                     bars: list, tf: Optional[str] = None) -> dict:
    """⭐ D-A2's RUNTIME HALF: THIS tree, THESE bars, BOTH lanes, 1e-9.

    ⚠️ THE MEASUREMENT IS A REFUSAL, NOT A FLAG. Recording a null `admitted_at`
    asserts the bookkeeping; raising asserts the thing the user experiences —
    that no notification left the building. The alert is never created, so there
    is nothing to go quiet.

    ⛔ AND A LANE THAT CANNOT RUN IS A REFUSAL TOO. `run_js` raises
    `LaneUnavailable` rather than returning `{}` when node or the interpreter is
    missing; catching that and admitting would mean a box without node admits
    everything, which is the failure direction that ships a formula that computes
    one number on the server and another on the author's chart, forever, with
    nothing to say so.
    """
    if not bars:
        raise AdmissionRefused(
            "bars", f"{REFUSAL_FRAGMENTS['bars']}: {def_id}")
    compute = definition.get("compute") or {}
    try:
        # ⭐ THE DEFINITION'S OWN DECLARED DEFAULTS, WHICH IS WHAT PRODUCTION
        # EVALUATES. `_inputs_for` is the ONE reader of `inputs[].key` on this
        # lane and `_make_value_fn` calls it on every evaluation; proving the
        # lanes equal with `{}` would be proving it about a formula nobody runs.
        #
        # ⚠️ DEFAULTS, NOT AN ALERT ROW'S `params_json`, AND THAT IS A STATED
        # BOUND rather than an oversight: admission is per (definition, version)
        # and there is no row yet, so a proof taken on one row's knobs would be
        # cited for every other row's. What the knobs move is the VALUE, not
        # which names resolve — but a lane divergence that only appears at some
        # other knob setting is outside what this measurement covers.
        from api.services import ast_interpret as _lane
        # its timeframe too, as the plot is evaluated (`run_opts_for`)
        opts = dict(_lane.semantics_opts_for(definition), **_lane.timeframe_opts_for(compute.get("ast"), tf))
        report = cross_lane_report(compute.get("ast"), bars, _inputs_for(definition, None), opts)
    except AdmissionRefused:
        raise
    except Exception as exc:
        raise AdmissionRefused(
            "cross-lane",
            f"{def_id}: the lanes could not be compared ({type(exc).__name__}: "
            f"{exc}) — a formula this lane cannot prove equal is not admitted"
        ) from exc

    differences = report.get("differences") or []
    if differences:
        first = differences[0]
        raise AdmissionRefused(
            "cross-lane",
            f"{def_id}: {REFUSAL_FRAGMENTS['cross-lane']} "
            f"{first['bar_index']} (js={first['js']!r} py={first['py']!r}, "
            f"rel={first['rel']!r}); {len(differences)} of {report['compared']} "
            f"rows differ at rel-tol {report['rel_tol']}")
    if not report.get("compared"):
        raise AdmissionRefused(
            "cross-lane",
            f"{def_id}: the comparison covered ZERO rows — agreement over "
            "nothing is not agreement")
    return report


# ─── admission ───────────────────────────────────────────────────────────────

#: ⭐ P2 OWNER POLICY 7 — the gates that refuse ONE PLOT and leave its siblings
#: admissible. `withheld` since C45; `scalar` since P2 (evaluability is per
#: output: a scalar-reading plot stays refused, a valid SERIES/CONDITION sibling
#: of it is not taken down). Mirrored by `evaluability.js` ALERT_PER_PLOT_GATES.
#: ⭐ UIE P6: `presentation` (an `hlines` guide) too — the guide is refused for itself only.
PER_PLOT_GATES = frozenset({"withheld", "scalar", "presentation"})


def plot_admissions(def_id: str, definition: Mapping[str, Any]) -> tuple:
    """The per-plot half of admission: ``([(address, fn)], {address: refusal})``,
    or RAISE the first non-``withheld`` refusal (which refuses the whole
    definition). It registers nothing (``admit_user_definition`` does).

    ⭐ C45 — ONE WITHHELD PLOT DOES NOT TAKE ITS SIBLINGS DOWN. A Pine indicator
    commonly carries a `plot(bar_index)` debugging row beside the signal a member
    actually alerts on; refusing the whole document for it would end alerts that
    are perfectly answerable. The withheld plot is NOT registered, its refusal is
    kept under its address, and `arm_for_alert` raises it when THAT plot is the
    one being armed. ⭐ P2: a `scalar` refusal is per plot too (`PER_PLOT_GATES`).
    Every other gate still refuses the whole admission.

    ⭐⭐ P1 — THE SERVER HALF OF THE SHARED EVALUABILITY GATE. The browser's
    ``evaluability.js`` (lane ``alert``) is a PREFLIGHT of exactly this, held
    equal to it case by case by ``tests/fixtures/ast/p1_evaluability_alert.json``
    (``tests/test_p1_truth_core.py`` and ``p1.core.truth.test.js``)."""
    plots = definition.get("plots") or []
    keys = [p.get("key") if isinstance(p, dict) else p for p in plots]
    keys = [str(k) for k in keys if k]
    admissible: list = []
    withheld: dict = {}
    for plot_key in keys:
        address = f"{def_id}.{plot_key}"
        try:
            fn = _make_value_fn(def_id, plot_key, definition)
        except AdmissionRefused as exc:
            if exc.gate not in PER_PLOT_GATES:
                raise
            withheld[address] = exc
            continue
        admissible.append((address, fn))
    return admissible, withheld


def admit_user_definition(user_id: Any, def_id: str,
                          version: Optional[int] = None, *,
                          bars: list, sym: Optional[str] = None, tf: Optional[str] = None,
                          params: Optional[Mapping] = None) -> dict:
    """Admit a user formula to the alert lane, or RAISE naming the gate.

    Three conditions, all MEASURED, none assumed, in a declared order:

      1. the stored linter verdict is `non-repainting`, or `preview-repaints`
         WITH a recorded acknowledgement — the badge is a gate, not a label;
      2. the JS and Python lanes agree at 1e-9 on THESE bars — D-A2;
      3. the budget holds at the version being armed — a definition admitted
         under an older, larger budget is one running at the old cost forever.

    Two structural doors run first (the definition exists on this account; it is
    a formula at all), because the other three cannot be asked about a document
    that is not there.

    ⚠️ THE ORDER IS PART OF THE ATTRIBUTION. The cheap deterministic gates run
    before the one that spawns a node process, so a definition refused for
    repainting is refused for repainting rather than timing out first — and each
    test drives its gate with an input that passes every OTHER gate, so a kill is
    attributable to the door it names.

    Returns `{def_id, version, rev, ast_hash, addresses, compared, rel_tol}` and
    registers one entry in `USER_FUNCS` per plot.
    """
    row = _gate_definition(user_id, def_id, version)
    _gate_engine(row, def_id)
    definition = _gate_lane(row)
    _gate_calc_bars(definition, def_id)
    _gate_requirements(row, def_id)
    _gate_repaint(row, definition)
    from api.services import script_definitions as _sd
    if _sd.is_script(definition):
        fns, withheld, drawings_note = _admit_script_plots(row, def_id, definition, bars, params, tf=tf, sym=sym)
        with _REGISTRY_LOCK:
            for address, fn in fns:
                _with_line(fn, user_id, def_id, split_user_address(address)[1], row.get("version"))
                USER_FUNCS[scoped_key(user_id, address)] = fn
        return {"def_id": def_id, "version": row.get("version"), "rev": row.get("rev"),
                "ast_hash": row.get("ast_hash"), "addresses": [a for a, _ in fns], "compared": None, "rel_tol": None,
                **({"withheld": withheld} if withheld else {}),
                **({"drawings_note": drawings_note} if drawings_note else {})}
    if is_runtime_document(definition):
        # ⭐ W5-T13 -- `sym`, `tf` and `params` are the alert's own: the arm-time run
        # (`_gate_runtime_service`) is taken on what the alert will evaluate.
        admitted, fns = _admit_runtime_definition(user_id, row, def_id, definition, bars,
                                                  sym=sym, tf=tf, params=params)
        with _REGISTRY_LOCK:
            for address, fn in fns:
                USER_FUNCS[scoped_key(user_id, address)] = fn
        return admitted
    _gate_budget(definition, def_id)
    report = _gate_cross_lane(definition, def_id, bars, tf)

    addresses = []
    with _REGISTRY_LOCK:
        admissible, withheld = plot_admissions(def_id, definition)
        for address, fn in admissible:
            _with_line(fn, user_id, def_id, split_user_address(address)[1], row.get("version"))
            USER_FUNCS[scoped_key(user_id, address)] = fn
            addresses.append(address)
    admitted = {
        "def_id": def_id,
        "version": row.get("version"),
        "rev": row.get("rev"),
        "ast_hash": row.get("ast_hash"),
        "addresses": addresses,
        "compared": report.get("compared"),
        "rel_tol": report.get("rel_tol"),
    }
    if withheld:
        admitted["withheld"] = withheld
    return admitted


def _admit_runtime_definition(user_id: Any, row: Mapping[str, Any], def_id: str,
                              definition: Mapping[str, Any], bars: list, *,
                              sym: Optional[str], tf: Optional[str],
                              params: Optional[Mapping]) -> tuple:
    """`admit_user_definition`'s runtime half: the one arm-time run, then one function per
    plot the run answered, returned as ``(admitted, [(address, fn)])`` for
    `admit_user_definition` -- the ONE writer of `USER_FUNCS` -- to register. A plot the
    run refused (a per-output guard) is kept under its address as a `server-run` refusal
    and not registered, so its siblings still arm -- the C45 rule, by the run's own answer."""
    report = _gate_runtime_service(row, definition, def_id, bars, sym=sym, tf=tf, params=params)
    addresses: list = []
    fns: list = []
    withheld: dict = {}
    for plot_key, refusal in report["plots"].items():
        address = f"{def_id}.{plot_key}"
        if refusal is not None:
            withheld[address] = _server_run_refusal(def_id, plot_key, refusal.guard, refusal.sentence)
            continue
        fn = (_make_runtime_alert_fn(row, def_id, definition) if plot_key == ALERT_CALLS_KEY
              else _make_runtime_value_fn(row, def_id, plot_key, definition))
        _with_line(fn, user_id, def_id, plot_key, row.get("version"))
        fns.append((address, fn))
        addresses.append(address)
    admitted = {"def_id": def_id, "version": row.get("version"), "rev": row.get("rev"),
                "ast_hash": row.get("ast_hash"), "addresses": addresses,
                "compared": report.get("compared"), "rel_tol": None, "digest": report.get("digest")}
    if withheld:
        admitted["withheld"] = withheld
    return admitted, fns


def user_value_function(user_id: Any, address: str
                        ) -> Optional[Callable[[list, dict], Optional[float]]]:
    """The value function for ONE account's address, or `None` if not one.

    ⛔ A USER ID IS REQUIRED AND IT IS NOT DECORATIVE. There is no bare-address
    path into `USER_FUNCS` — the keys are scoped — so an address alone cannot
    reach anybody's column, and account B's id cannot reach account A's.

    ⚠️ A REGISTRY MISS REBUILDS FROM THE STORE THROUGH THE FOUR DETERMINISTIC
    GATES AND **DOES NOT REGISTER WHAT IT BUILDS**. All four are pure functions of
    the stored blob and need no subprocess, so this is the right answer for a
    caller that wants a NUMBER — `GET /api/indicator-alerts/current-value`'s
    prefill is the one in the product. It is the wrong answer for the alert lane,
    which needs the 1e-9 cross-lane equality as well, so the alert lane goes
    through `value_function_for_alert` and that function re-admits.

    ⚰️ THIS USED TO CACHE ITS REBUILD INTO `USER_FUNCS`, AND THE PARAGRAPH THAT
    JUSTIFIED IT WAS FALSIFIED BY THE EDIT PATH. It said: *"the cross-lane proof
    is a property of (tree, bars) established at ARM time … A stored definition
    whose maths CHANGES gets a new `ast_hash`, a `compute.rev` bump and a
    `forget`, so the tree this rebuilds is the tree that was proven."* The first
    two clauses are still true and the CONCLUSION was never true: a `forget`
    drops the entry, and what this rebuilt afterwards was the NEW tree — served
    under a proof taken against the OLD one, and then cached so nothing would
    ever look again. Worse, the prefill route reaches this function, so a
    read-only display could mint that receipt for an alert that had never been
    armed at all. The rebuild is now unregistered and the alert seam re-proves.

    RAISES `AdmissionRefused` on a definition that no longer passes — it does not
    return `None`. `None` here means "this is not a user address", which the
    builtin path must be able to read as "keep looking"; a refusal read the same
    way would be an alert that quietly stops.
    """
    if not is_user_address(address):
        return None
    key = scoped_key(user_id, address)
    fn = USER_FUNCS.get(key)
    if fn is not None:
        return fn

    def_id, plot_key = split_user_address(address)
    row = _gate_definition(user_id, def_id, None)
    definition = _gate_lane(row)
    _gate_calc_bars(definition, def_id)
    _gate_requirements(row, def_id)
    _gate_repaint(row, definition)
    _gate_budget(definition, def_id)
    if is_runtime_document(definition):
        # ⭐ W5-T13 -- the prefill's (and `create`'s line read's) runtime plot. No service
        # call here: the function asks the verdict and the admission on every call.
        keys = set(runtime_alert_keys(definition))
        if plot_key not in keys:
            raise AdmissionRefused(
                "definition",
                f"{address!r} {REFUSAL_FRAGMENTS['definition']} — "
                f"{def_id} computes plots {sorted(keys)}")
        made = (_make_runtime_alert_fn(row, def_id, definition) if plot_key == ALERT_CALLS_KEY
                else _make_runtime_value_fn(row, def_id, plot_key, definition))
        return _with_line(made, user_id, def_id, plot_key, row.get("version"))
    from api.services import script_definitions as _sd
    if _sd.is_script(definition) and plot_key == ALERT_CALLS_KEY and runtime_offers_alert_calls(definition):
        # (coverage item 2) a JavaScript document's bar.alert() target
        return _with_line(_make_script_value_fn(def_id, ALERT_CALLS_KEY, definition), user_id, def_id,
                          plot_key, row.get("version") if isinstance(row, Mapping) else None)
    keys = {str(p.get("key")) if isinstance(p, dict) else str(p)
            for p in (definition.get("plots") or [])}
    if plot_key not in keys:
        raise AdmissionRefused(
            "definition",
            f"{address!r} {REFUSAL_FRAGMENTS['definition']} — "
            f"{def_id} declares plots {sorted(keys)}")
    # (2026-12-12) a JavaScript document's plot is its script's column (`_make_script_value_fn`, the one the alert lane
    # admits); `_make_value_fn` reads a formula tree, and a script has none, so the threshold box's prefill for every
    # JavaScript plot answered an error (`tests/test_alert_chart_parity.py`)
    made = (_make_script_value_fn(def_id, plot_key, definition) if _sd.is_script(definition)
            else _make_value_fn(def_id, plot_key, definition))
    return _with_line(made, user_id, def_id,
                      plot_key, row.get("version") if isinstance(row, Mapping) else None)


def value_function_for_alert(alert: Mapping[str, Any], bars: Optional[list] = None
                             ) -> Optional[Callable[[list, dict], Optional[float]]]:
    """The alert row's user value function, or `None` if it names a builtin.

    The evaluator's seam. It reads `user_id` off the ROW, which is the only place
    a background cycle can learn whose formula this is — and, because it holds the
    row, the only place that knows which SYMBOL and TIMEFRAME the formula is about
    to be judged on. That is what makes it the layer that can re-prove.

    🔴 A REGISTRY MISS RE-ENTERS THE ARM PATH. Not a rebuild — `arm_for_alert`,
    the same function `indicator_alert_service.create` calls, which fetches this
    alert's own bars and runs all five gates including the 1e-9 cross-lane
    equality. The audit's finding, in one sentence: *with `forget()` now firing on
    every edit, the rebuilt tree is the NEW tree, admitted on a cross-lane proof
    taken against the OLD one.* An armed alert is now re-proven on the tree it
    will actually evaluate, or it is refused.

    ⛔ REFUSED, NEVER ADMITTED-BY-DEFAULT. `_gate_cross_lane` turns a lane that
    cannot RUN (`LaneUnavailable` — no node, no interpreter) into a `cross-lane`
    refusal rather than a pass, and an empty bar set into a `bars` refusal. A box
    that cannot prove the equality admits nothing; the alternative is a formula
    computing one number on the server and another on the author's chart with
    nothing to say so. `refusal_for_alert` is the read-out either way.

    ⚠️ WHAT IT COSTS, STATED: one node subprocess PER MISS — not per cycle. A
    miss happens exactly twice: after a process restart, and after the author
    saves (`user_definitions.save` forgets on every append). Everything in
    between is a dict lookup, byte-for-byte what it was before.

    ⭐ `bars` IS THE CYCLE'S OWN FETCH, PASSED DOWN — and passing it is not just a
    saved request. `_evaluate_one` is handed a (sym, tf) group's bars so one fetch
    serves every alert on it; re-fetching here would prove the equality on a
    SECOND read of the tape, which is a different series from the one the value is
    then computed on. Same tree AND same bars is what "proven on what it will
    actually evaluate" means. `None` (or an empty list, which is the same
    absence wearing a different type) falls back to the evaluator's own fetcher,
    which is what `arm_for_alert` does at genuine arm time.
    """
    address = str(alert.get("indicator") or "")
    if not is_user_address(address):
        return None
    user_id = alert.get("user_id")
    fn = USER_FUNCS.get(scoped_key(user_id, address))
    if fn is not None and getattr(fn, "runtime_plot", None) is not None \
            and not _runtime_fn_is_current(fn, user_id, split_user_address(address)[0]):
        forget(user_id)                 # ⭐ W5-T13: an edited runtime script re-arms
        fn = None
    if fn is not None:
        return _check_line(alert, address, fn)
    # ⭐ L1 — the re-arm is asked with the row's own params, as the arm was
    from api.services import indicator_alert_evaluator as ev
    arm_for_alert(user_id, address, str(alert.get("sym") or ""),
                  str(alert.get("tf") or ""), bars=bars or None,
                  params=ev._parse_params(dict(alert)))
    # Re-read rather than trusting the admission's own list: a definition that
    # no longer declares THIS plot admits its other plots fine, and the refusal
    # that names the missing plot is `user_value_function`'s to raise.
    return _check_line(alert, address, user_value_function(user_id, address))


#: The `plot_uid` a pre-identity alert row is stamped with when its line was
#: deleted and re-added before the row was ever bound: it equals no identity, so
#: the row stays refused at the `line` gate instead of adopting the new line.
RETIRED_LINE = "retired"


def _check_line(alert: Mapping[str, Any], address: str, fn: Any) -> Any:
    """⭐ 2026-11-02 -- THE ROW IS BOUND TO A LINE, NOT TO A KEY.

    A row carrying `plot_uid` is admitted only while the plot under its key is that
    same line. A row stored before line identity (NULL) is bound on first sight:
    to the current line when the key has existed WITHOUT A BREAK since the row was
    created (`user_definitions.line_continuous_since`), else to `RETIRED_LINE`,
    because a key absent from any version in between was deleted and re-added."""
    current = getattr(fn, "line_id", None)
    if current is None:
        return fn
    bound = alert.get("plot_uid")
    if not bound:
        from api.services import user_definitions as _ud
        def_id, plot_key = split_user_address(address)
        continuous = _ud.line_continuous_since(alert.get("user_id"), def_id, plot_key,
                                               alert.get("created_at"))
        bound = current if continuous == current else RETIRED_LINE
        if alert.get("id") is not None:
            from api.services import indicator_alert_service as _ias
            try:
                if not _ias.bind_plot_uid(int(alert["id"]), bound):
                    # another cycle bound it first: ITS answer is the binding
                    stored = (_ias.get(int(alert["id"])) or {}).get("plot_uid")
                    bound = stored or bound
            except Exception as exc:                     # noqa: BLE001
                # The decision below stands either way; an unrecorded binding is
                # simply decided again from the history on the next cycle.
                import logging
                logging.getLogger(_logger_name).warning(
                    "[alert-user-series] could not record the line of alert %s: %s",
                    alert.get("id"), type(exc).__name__)
    if bound != current:
        raise AdmissionRefused(
            "line",
            f"{address!r} {REFUSAL_FRAGMENTS['line']}")
    return fn


def refusal_for_alert(alert: Mapping[str, Any]) -> Optional[AdmissionRefused]:
    """⭐ THE ATTRIBUTION READ-OUT: which gate refuses this alert, if any.

    Returns the refusal instead of raising it, so a surface can say *why* an
    alert is silent instead of showing a user a row that simply never fires.
    `None` means "nothing refuses it" — either it is a builtin, or it is admitted.
    """
    try:
        value_function_for_alert(alert)
    except AdmissionRefused as exc:
        return exc
    return None


# ─── THE PER-USER CATALOG — SCOPED RESOLUTION, NOT A FOURTH GLOBAL ENTRY ─────
#
# ⭐ WHY THIS IS A SECOND FUNCTION AND NOT A FOURTH PARTITION. Everything above
# says it: `ADDRESS_PARTITIONS` is GLOBAL, `build_alert_grid` iterates
# `INDICATOR_FUNCS`, and 685,193 recorded fires plus a 31/31 `--diff` hang off
# those enumerations staying exactly the size they are. So the user namespace is
# reached the only way a per-user namespace CAN be reached — with a user id in
# hand — and the dropdown is assembled from `alert_catalog()` (global, unmoved)
# PLUS this (scoped), at the one layer that holds a signed-in account: the router.
#
# ⛔ AND IT OFFERS ONLY WHAT THE DETERMINISTIC GATES ADMIT. `alert_catalog`'s own
# contract is that the dropdown *"cannot offer an alert that cannot fire"*; a
# definition the repaint or budget gate refuses is exactly such an alert. The
# cross-lane gate is deliberately NOT run here — it spawns a node process per
# definition and this is a dropdown fetch — so this list is a SUPERSET of what
# will arm, and the arm path stays the authority: a POST that gets refused there
# returns the gate's own sentence rather than a silence.


def _definition_label(definition: Mapping[str, Any], def_id: str) -> str:
    """What a user called their formula, or its id when they called it nothing."""
    meta = definition.get("meta") or {}
    for key in ("name", "shortName"):
        value = meta.get(key)
        if isinstance(value, str) and value.strip():
            return shown_indicator_name(definition, value.strip())
    return str(def_id)


#: Public name for other modules (Task 10.12: no cross-module private imports), the same object.
definition_label = _definition_label


def _plot_label(definition: Mapping[str, Any], plot: Any, plot_key: str,
                def_id: str) -> str:
    """One plot's label. Qualified by the plot only when there is more than one.

    A single-plot definition is the overwhelming case and "My Average · value"
    reads as a bug next to "RSI"; a two-plot one has to say which line, or the
    dropdown offers the same words twice.
    """
    base = _definition_label(definition, def_id)
    if isinstance(plot, dict):
        for key in ("name", "label", "title"):
            value = plot.get(key)
            if isinstance(value, str) and value.strip():
                shown = shown_plot_label(definition, plot, value.strip())
                return base if shown == base else f"{base} · {shown}"
    if len((definition.get("plots") or [])) <= 1:
        return base
    return f"{base} · {plot_key}"


def look_only_inputs(definition: Mapping[str, Any]) -> frozenset:
    """⭐ (2026-12-29) THE SETTINGS OF A FORMULA THAT ONLY CHANGE HOW ITS LINE LOOKS.

    The builder gives every formula it makes a line-width setting, and the plot draws with it (``width:
    "$lineWidth"``). `_inputs_for` hands the evaluation every numeric input, which is right for the evaluation
    and wrong for the two places a member READS them: the alert form offered a box labelled "lineWidth" on every
    formula indicator, and every such alert was named "Gap from average(1)", the 1 being the line's width (seen
    in a real browser). No width changes the number an alert watches.

    ⛔ DERIVED, AND ONLY WHERE IT CAN BE PROVED. An input is a look when a PLOT names it (a ``$key`` anywhere in
    ``plots``: the chart's own rule, `indicatorRegistry.styleInputKeys`) AND no node of the formula is named it
    (`ast_lint.declared_inputs`: a formula reads an input as a node named by its key, and ``close * lineWidth``
    is a formula a member can write). Either half alone keeps the setting. Only the formula lane has a tree to
    ask: a program and a pasted script keep every setting, as before.
    """
    compute = definition.get("compute")
    if not isinstance(compute, Mapping) or compute.get("kind") != "ast":
        return frozenset()
    looks: set = set()
    named: set = set()

    def walk(node: Any, in_plot: bool) -> None:
        if isinstance(node, Mapping):
            name = node.get("name")
            if isinstance(name, str):
                named.add(name)
            for value in node.values():
                walk(value, in_plot)
        elif isinstance(node, (list, tuple)):
            for value in node:
                walk(value, in_plot)
        elif in_plot and isinstance(node, str) and len(node) > 1 and node.startswith("$"):
            looks.add(node[1:])

    walk(definition.get("plots"), True)
    walk(compute, False)
    return frozenset(looks - named)


def alert_settings_for(definition: Mapping[str, Any], params: Optional[Mapping] = None) -> dict:
    """The settings an alert on this indicator SHOWS (its form's boxes, its name): `_inputs_for`'s, the function
    the evaluation uses, less the ones that only change a formula's look (`look_only_inputs`)."""
    looks = look_only_inputs(definition)
    return {k: v for k, v in _inputs_for(definition, params).items() if k not in looks}


def alert_setting_labels(definition: Mapping[str, Any]) -> dict:
    """⭐ (2026-12-29) ``{key: label}``: what the member's settings panel CALLS each setting an alert shows.

    The alert form printed the stored key beside each box ("length", "param0"), where the settings panel of the
    same indicator says "Length" and "Fast length". The label is the stored input's own (a folded script
    parameter's is `param_inputs.param_input_specs`'s, the list `_inputs_for` walks); a setting with no label has
    no entry and the form says its key, as before."""
    from api.services import param_inputs as _param_inputs
    shown = alert_settings_for(definition)
    out: dict[str, str] = {}
    for spec in [*(definition.get("inputs") or []), *_param_inputs.param_input_specs(definition)]:
        if not isinstance(spec, Mapping):
            continue
        key, label = spec.get("key"), spec.get("label")
        if key in shown and isinstance(label, str) and label.strip():
            out[key] = label.strip()
    return out


def _instance_label(definition: Mapping[str, Any], def_id: str,
                    params: Optional[Mapping] = None) -> str:
    """`"My Average(20)"` — spec §8's instance naming, for a user formula.

    ⛔ THE KNOBS COME FROM `_inputs_for`, WHICH IS THE FUNCTION THE EVALUATION
    USES. `indicator_alert_evaluator.instance_label` states the same rule for the
    builtins (*"the knobs are DERIVED, never listed"*), and it matters more here:
    a label built from a second reader of `inputs` could name a parameter the
    formula never receives, which is the divergence `_inputs_for`'s own tombstone
    is about.
    """
    from api.services.number_settings import name_at
    base = name_at(_definition_label(definition, def_id), params)
    inputs = alert_settings_for(definition, params)      # (2026-12-29) a line's width is no part of its name
    if not inputs:
        return base
    parts = [str(int(v)) if float(v).is_integer() else str(v)
             for v in inputs.values()]
    return f"{base}({', '.join(parts)})"


def _plots_of(definition: Mapping[str, Any]) -> list[tuple]:
    """`[(plot, key), …]` for every plot that HAS a key.

    ⛔ THE PAIR IS BUILT ONCE, NOT ZIPPED FROM TWO LISTS. A definition carrying a
    keyless plot makes the two lists different lengths, and `zip` would then pair
    every later plot with the PREVIOUS one's key — labelling one line with
    another's name while every address stayed valid, which is a defect nothing
    downstream can detect.
    """
    out = []
    for plot in (definition.get("plots") or []):
        key = plot.get("key") if isinstance(plot, dict) else plot
        if key:
            out.append((plot, str(key)))
    return out


def _plot_keys(definition: Mapping[str, Any]) -> list[str]:
    return [key for _plot, key in _plots_of(definition)]


def instance_label_for(user_id: Any, address: str,
                       params: Optional[Mapping] = None) -> Optional[str]:
    """The INSTANCE label for one account's user address, or `None` if not one.

    The user-lane counterpart of `indicator_alert_evaluator.instance_label`, and
    the reason it takes a user id: a bare address names nobody's formula.
    """
    if not is_user_address(address):
        return None
    from api.services import user_definitions
    def_id, plot_key = split_user_address(address)
    row = user_definitions.get(user_id, def_id, None)
    if row is None:
        return None
    definition = row.get("definition") or {}
    label = _instance_label(definition, def_id, params)
    if len(_plot_keys(definition)) <= 1:
        return label
    return f"{label} · {plot_key}"


def user_catalog(user_id: Any) -> list[dict]:
    """This ACCOUNT's own formulas, in `alert_catalog()`'s entry shape.

    `[]` for an account with none, and `[]` for no account at all — the second is
    what makes `alert_catalog()` with no user id byte-identical to what it always
    returned, and it reaches no store, so the frozen instruments cannot move.

    Every entry carries `source: "user"` so a surface can tell one apart; the
    GLOBAL entries are deliberately left alone rather than gaining a matching
    `"builtin"`, because that would edit the shape 31 addresses and a 685,193-fire
    log are enumerated with, to say something a client can already infer.
    """
    if not user_id:
        return []
    from api.services import alert_trigger_policy as _trigger
    from api.services import indicator_alert_evaluator as ev
    from api.services import user_definitions

    # ⛔ DERIVED FROM THE PRICE ADDRESS'S OWN ROW, NEVER RETYPED. A user formula
    # is a LEVEL — one number per bar, no declared `THRESHOLD_OPERAND` — and
    # `close` is the one address in the table with exactly that shape, so its
    # condition list IS the answer to "what can you ask of a bare level".
    # Retyping the four here is the twin `IndicatorAlertPopover` already had.
    conditions = [dict(c) for c in ev.ALERT_CONDITIONS["close"]]

    entries: list[dict] = []
    for row in user_definitions.list_for_user(user_id):
        def_id = str(row.get("def_id"))
        try:
            definition = _gate_lane(row)
            _gate_calc_bars(definition, def_id)
            _gate_repaint(row, definition)
            _gate_budget(definition, def_id)
            _gate_script_reads(definition, def_id)      # (2026-12-29) a program no alert could ever watch
        except AdmissionRefused:
            continue
        except Exception:  # noqa: BLE001 — a refusal, OR a crash; see below
            # The TABLE refusing a tree is not this function's to relabel (see
            # `_gate_budget`), and a formula the table refuses cannot fire, so it
            # is not offered. It stays visible where a user manages it —
            # `GET /api/user-definitions` — and `refusal_for_alert` is the
            # attribution read-out for anything already armed on it.
            #
            # ⚰️ THIS COMMENT SAID "a TableRefusal out of `check_budget`" AS IF
            # THAT WERE THE ONLY THING IT CATCHES. It is not: `except Exception`
            # also swallows a genuine CRASH, and skipping is then indistinguishable
            # from the table declining. ⭐ Skipping is still right — one broken
            # definition must not empty a member's whole catalog — but the
            # DISTINCTION is kept where it is read: `_refusal_of` attributes with
            # `getattr(exc, "guard", None)`, so a crash names NO door rather than
            # borrowing one. Railed by `tests/test_refusal_not_laundered.py`
            # (RULING K), because an unrailed correct behaviour is one refactor
            # away from being a wrong one.
            continue
        # (2026-12-12) a column UCT made only to colour a line is offered no alert; one already armed on it still runs
        pairs = [(p, k) for p, k in _plots_of(definition) if not is_internal_column(definition, p)]
        # (2026-12-12) a level-line guide is never a value (refused at arm by `presentation`): its levels are offered
        # beside each line instead (`levels`). A hidden column holding a colour word for another plot is no value.
        colours = colour_columns(definition)
        pairs = [(p, k) for p, k in pairs if not is_guide_plot(p) and k not in colours]
        levels = guide_levels(definition)
        if is_runtime_document(definition):
            # ⭐ W5-T13 -- a runtime document lists the plots its run computes.
            outputs = set(runtime_output_keys(definition))
            pairs = [(p, k) for p, k in pairs if k in outputs]
        # ⭐ AL3 -- and, when its source calls alert(), "the script's alert() calls"
        alert_calls = runtime_offers_alert_calls(definition)
        if not pairs and not alert_calls:
            continue
        setting_labels = alert_setting_labels(definition)     # (2026-12-29) the settings panel's own names
        plots = [
            {
                "value": f"{def_id}.{plot_key}",
                "label": _plot_label(definition, plot, plot_key, def_id),
                "conditions": [dict(c) for c in conditions],
                # ⛔ NO DEFAULT THRESHOLD, EVER. `_DEFAULT_THRESHOLDS` only ever
                # holds the bounded oscillators; a user formula's scale is
                # unknowable from here and a guessed number in the box is wrong
                # for every formula but the one it was guessed from.
                "default_threshold": None,
                "inputs": alert_settings_for(definition),
                **({"input_labels": dict(setting_labels)} if setting_labels else {}),
                "instance_label": _instance_label(definition, def_id),
                # ⭐ P1 SIGNAL — WHAT KIND OF OUTPUT THIS PLOT IS, DERIVED HERE
                # from its own tree (`alert_trigger_policy.output_type_of`: the
                # manifest `yields` resolver + the scalar walk), never stored and
                # never read from the client. A `condition` is offered as a
                # trigger policy (is true / becomes true / becomes false) instead
                # of a numeric threshold, which on a 0/1 column could be set to a
                # level that never fires. Additive: the GLOBAL catalog is untouched.
                # ⭐ (2026-12-12) a script's marker, arrow or shaded bar is a SIGNAL (`drawn_signal`), as the chart shows it
                "output_type": _trigger.output_type_of(definition, plot_key)
                or ("events" if drawn_signal(definition, plot_key) else None),
                # ⭐ (2026-12-12) the levels the indicator draws (its guides), offered as the levels to alert at
                **({"levels": list(levels)} if levels else {}),
            }
            for plot, plot_key in pairs
        ]
        for entry in plots:
            if entry["output_type"] in ("condition", "events", "scalar"):
                entry.pop("levels", None)          # a yes/no is alerted by when it turns, never at a level
        if alert_calls:
            plots.append({
                "value": f"{def_id}.{ALERT_CALLS_KEY}",
                "label": alert_calls_label(definition, def_id),
                "conditions": [dict(c) for c in conditions],
                "default_threshold": None,
                "inputs": alert_settings_for(definition),
                **({"input_labels": dict(setting_labels)} if setting_labels else {}),
                "instance_label": _instance_label(definition, def_id),
                # an event per closed bar: offered as a trigger policy, and only `is true` is admitted
                "output_type": "events",
            })
        entries.append({
            "indicator": def_id,
            "label": _definition_label(definition, def_id),
            "source": "user",
            "conditions": [dict(c) for c in plots[0]["conditions"]],
            "default_threshold": None,
            "plots": plots,
        })
    return entries


def block_runs_withheld(address: str, sym: str, why: str) -> AdmissionRefused:
    """⭐ C48 / C45 — THE ARM-TIME refusal for a plot the member's chart withholds on
    this symbol's bars (``meta.blockRuns``): the gate's own sentence, wrapped once,
    raised by ``arm_for_alert`` before a row is inserted. The gate's sentence rides on
    the refusal (``block_runs_why``) so a quiet ARMED alert is told in its own words
    (``withheld_alert_detail``), never this arm-time phrasing."""
    from api.services import block_runs as _block_runs
    exc = AdmissionRefused(
        "withheld",
        f"{address} {REFUSAL_FRAGMENTS['withheld']} ({_block_runs.BLOCK_RUNS_GUARD}): {why}. "
        f"An alert on it would fire off the every-bar value on {sym}, which is not the "
        "script's. It still draws on a chart where that code runs on every bar.")
    exc.block_runs_why = why
    return exc


#: ⭐ The most an alert's `state_detail` holds (`indicator_alert_service.mark_needs_attention`
#: caps it at 500); the armed sentence below is built to fit WHOLE under it.
ALERT_DETAIL_MAX = 499
_RESUMES = " This alert resumes when the value is computable."


def withheld_alert_detail(why: str) -> str:
    """⭐⭐ C48 / C45 (review round 2, L1) — what an ARMED alert says while the gates
    withhold its plot: ``Withheld: <the gate> — <where it skipped>. This alert resumes
    when the value is computable.`` — one whole sentence under ``ALERT_DETAIL_MAX``.

    ⚰️ It carried the arm-time refusal (551-583 characters on the parity fixtures), and
    ``mark_needs_attention`` cut it at 500, mid-sentence. The gate's sentence is kept to
    its head (the call, the shape and the line — the clause before its ``: `` explanation)
    and its tail (where on this chart the code skipped, or why that could not be read);
    a tail still too long is shortened at a word, so the sentence always ends whole."""
    head, sep, tail = str(why).partition(" — ")
    gate = head.split(": ", 1)[0]
    body = f"{gate} — {tail}" if sep else gate
    room = ALERT_DETAIL_MAX - len("Withheld: ") - len(".") - len(_RESUMES)
    if len(body) > room:
        cut = body[:room - 1]
        body = (cut.rsplit(" ", 1)[0] if " " in cut else cut).rstrip(" ,;:(") + "…"
    return f"Withheld: {body}{'' if body.endswith('…') else '.'}{_RESUMES}"


def arm_for_alert(user_id: Any, indicator: str, sym: str, tf: str,
                  *, bars: Optional[list] = None,
                  params: Optional[Mapping] = None) -> Optional[dict]:
    """⭐ THE ARM-TIME CALL SITE. Returns `None` for a builtin address.

    ⛔ THIS IS WHY THE EQUALITY IS NOT A FUNCTION NOBODY CALLS. It is invoked from
    `indicator_alert_service.create`, which is the real arm path — and as of this
    commit it is also the path the router posts to.

    ⚰️ THAT SECOND CLAUSE SAID *"the real arm path, the one the router posts to"*
    AND THE SECOND HALF WAS FALSE FOR THE WHOLE OF ITS LIFE. `ias.create` really
    was the invoker; what nothing checked was whether anything could REACH it.
    `api/routers/indicator_alerts.py::create_alert` refused every address that
    `indicator_alert_evaluator.value_function()` misses, two statements before it
    could call `create` — and `value_function` walks the three GLOBAL partitions,
    from which `USER_FUNCS` is deliberately absent. So `POST /api/indicator-alerts
    {"indicator": "u_….value"}` was a 400 *"not an indicator this chart can
    evaluate"*, this entire admission chain sat BELOW that refusal, and both sides
    were individually correct and individually tested: the seam was dead. The
    router now resolves a user address in the account's own scope and lets the
    refusal come from the gate that means it — and the rail on that is a POST
    through the router (`test_alert_user_router.py`), not a call to this function,
    because a call to this function is exactly what stayed green while the door
    was shut.

    Fetches the alert's own bars through the evaluator's own fetcher, so the
    formula is proven equal on the series it will actually be evaluated against
    rather than on a fixture.

    ⭐ AND IT IS NOW ALSO THE RE-ARM PATH. `value_function_for_alert` calls this
    on a registry miss, so "armed once" and "re-proven after an edit" are the
    SAME code — a second re-proof routine would be a second definition of what
    admission means, on the one number this phase's contract rests on.
    """
    if not is_user_address(indicator):
        return None
    def_id, _plot = split_user_address(indicator)
    if bars is None:
        from api.services import indicator_alert_evaluator as ev
        # ⛔ THE ADMISSION MUST SEE THE WINDOW THE EVALUATION WILL SEE. The
        # cross-lane 1e-9 proof is taken on these bars; proving equality over 200
        # while the cycle then computes over 700 proves it for a series the alert
        # never evaluates. The tree's own `max_lookback` sizes both.
        probe = {"indicator": indicator, "user_id": user_id, "tf": tf}
        window = runtime_window_for_alert(probe)
        bars = ev._fetch_bars_for_alert(
            sym, tf, window if window is not None
            else ev.bars_wanted(lookback_for_alert(probe) or 0))
    from api.services import alert_daily_supply
    with alert_daily_supply.arming():
        admitted = admit_user_definition(user_id, def_id, None, bars=bars, sym=sym, tf=tf,
                                         params=params)
    # ⭐ C45 — THE PLOT BEING ARMED IS THE ONE THAT MUST BE ANSWERABLE. The
    # admission registered every plot the lane can answer and kept the refusal of
    # any it cannot; an alert on one of those is refused here, BEFORE the row is
    # inserted (`indicator_alert_service.create`) — there is nothing to go quiet.
    refused = (admitted.get("withheld") or {}).get(f"{def_id}.{_plot}")
    if refused is not None:
        raise refused
    # ⭐⭐ C48 / C45 — AND ONE THE MEMBER'S CHART WITHHOLDS ON THESE BARS. The plot
    # reads a call whose code runs only on some bars (`meta.blockRuns`), and on
    # this symbol's bars that code runs after a bar it skipped: the chart draws
    # nothing for it, so an alert on it would fire off a number that is not
    # TradingView's. Refused here, BEFORE the row is inserted, with the chart's
    # own sentence (`block_runs.block_runs_refusal`). The per-evaluation check in
    # `column` covers bars that arrive later.
    # ⭐ L1 (review round 2) — ASKED AS THE ALERT WILL EVALUATE: its own `params`
    # (the snapshot `params_json` the row stores) and its timeframe, through the one
    # check `column` makes (`withheld`). ⚰️ It asked with `{}` and the lane's bare
    # opts — a guard reading a member's input was proven at the author's default.
    fn = USER_FUNCS.get(scoped_key(user_id, f"{def_id}.{_plot}"))
    check = getattr(fn, "withheld", None) if fn is not None else None
    with alert_daily_supply.arming():
        daily = getattr(fn, "daily_why", None)
        why = daily(bars, params or {}, tf, sym) if daily is not None else None
        if why:
            raise AdmissionRefused("withheld", f"{def_id}.{_plot} {REFUSAL_FRAGMENTS['withheld']} ({why[0]}): {why[1]}. "
                                   "It still draws on a chart that can supply it.")
        why = check(bars, params or {}, tf, sym) if check is not None else None
    if why:
        raise block_runs_withheld(f"{def_id}.{_plot}", sym, why)
    return admitted
