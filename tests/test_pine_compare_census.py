"""THE CENSUS OF EVERY SERVER ``interpret`` CALL, each with a declared comparison role (engine 78 (#1858),
coordinator ruling D1). Twin of ``app/src/components/chart/engine/pineCompareCensus.test.js``.

A Pine document compares within TradingView's epsilon only when its evaluation carries ``pineCompare``
(``ast_interpret.binary_for``). Every server lane builds its own opts, so a lane that forgot it would evaluate
a Pine script with IEEE and nothing else would notice. Every call site is found by an AST walk, never a text
search, and:
  * ``pine``     the module evaluates Pine documents and must carry the rule: it names
                 ``pine_compare_opts_for`` / ``lane_opts_for`` / ``semantics_opts_for``;
  * ``inherits`` the call passes its caller's opts through (a nested evaluation, an engine its router feeds);
  * ``native``   the call evaluates a member-typed or generated native formula, never a Pine document.
"""
from __future__ import annotations

import ast
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]

DECLARED = {
    # (2026-12-01) +1: a script's intraday read (`tf(close, '60')`) asked of the evaluator for its own refusal, a bare read
    # tree on one bar, never a Pine document (`_script_read_fns`)
    "api/services/alert_user_series.py": ("pine", 3),
    "api/services/definition_record.py": ("pine", 2),
    "api/services/screener/scan_evaluator.py": ("pine", 2),
    "api/routers/screener_backtest.py": ("pine", 1),
    "api/services/screener/backtest.py": ("inherits", 1),
    # e95 unit 2: +1, ``builtin_witness_mask`` reads an anchored VWAP's anchor as the chart can know it
    # U-DAILY (e96): +2, a daily read's child on the daily bars and the tree with its leaves, both on the caller's opts
    # (2026-12-21) +1: a read of the day the bar is inside, each of today's bars on the finished days plus its own day so far
    # (``today_values``), the same daily read's child on the caller's opts
    # (2026-12-22) +1: the same read with another symbol's day so far beside it (``_last_lean``), on the caller's opts too
    # (2026-12-22): +2, a month read on the days inside each week and the tree with its leaves, on the caller's opts
    "api/services/ast_interpret.py": ("inherits", 11),
    "api/services/definition_concierge.py": ("native", 1),
    # SETH (#2491): the fixed LIBRARY's hand-built screen trees (the persisted native shape), never a Pine document
    "api/services/setup_history_calc.py": ("native", 1),
    # (2026-12-02 variety set) the door's shape probe (`holds_on_two_bars_in_a_row`): the model's member-typed condition
    # on seeded probe bars, to tell an event from a state, never a Pine document
    "api/services/definition_conversation.py": ("native", 1),
    # (2026-12-12) a JavaScript scan's UCT data reads (`ScanData`): a bare read tree, never a Pine document
    "api/services/screener/scan_script.py": ("native", 2),
    # (2026-12-20) a script's weekly or monthly read below a day, on the symbol's daily bars (`weeks_on_days`): a bare
    # read tree (`read_tree`), never a Pine document
    # (2026-12-21, #5837) +1: a Deepvue weekly or monthly read of the period the bar is inside (`periods_on_rows`), a bare read
    # tree on the daily rows grouped into periods, never a Pine document
    # (2026-12-22) +1: the start of a finished week or month (`period_starts`), the close's own bare read tree on rows whose
    # prices are dates, never a Pine document
    # (2026-12-22, #6071) +1: a month read on a weekly run, on the days inside each week (`months_on_weeks`), the same bare read
    # tree as a daily run's, never a Pine document
    "api/services/script_server_lane.py": ("native", 4),
    # (2026-12-12, fix lane G) the door's self-check: a JavaScript indicator's own `bar.tf('D')` read (a bare bar field on the daily
    # bars, `script_server_lane.read_tree`), never a Pine document
    "api/services/door_self_verify.py": ("native", 1),
    # (2026-12-25, #6479) a Screener rule in a member's own words, read closely on one stock for "Why it's here": trees made of
    # its own small language (`own_rules.VALUES`), never a Pine document
    "api/services/screener/own_rules.py": ("native", 1),
}
LANE_NAMES = {"ast_interpret", "_lane", "_ai", "A"}


def _calls(tree: ast.AST) -> int:
    n = 0
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        f = node.func
        if isinstance(f, ast.Name) and f.id in ("interpret", "interpret_trees"):
            n += 1
        elif (isinstance(f, ast.Attribute) and f.attr in ("interpret", "interpret_trees")
              and isinstance(f.value, ast.Name) and f.value.id in LANE_NAMES):
            n += 1
    return n


def _census() -> dict:
    found = {}
    for p in sorted((ROOT / "api").rglob("*.py")):
        src = p.read_text("utf-8")
        if "interpret" not in src:
            continue
        n = _calls(ast.parse(src))
        if n:
            found[p.relative_to(ROOT).as_posix()] = n
    return found


def test_the_census_is_exactly_the_declared_table():
    assert _census() == {k: v[1] for k, v in DECLARED.items()}


def _uses_pine_rule(src: str) -> bool:
    """A CALL to one of the rule's readers, not a mention (an import or a comment is what a lost call leaves)."""
    for node in ast.walk(ast.parse(src)):
        if isinstance(node, ast.Call):
            f = node.func
            name = f.id if isinstance(f, ast.Name) else (f.attr if isinstance(f, ast.Attribute) else None)
            if name in ("pine_compare_opts_for", "lane_opts_for", "semantics_opts_for"):
                return True
    return False


def test_every_pine_lane_carries_the_documents_comparison_rule():
    for path, (role, _) in DECLARED.items():
        if role == "pine":
            assert _uses_pine_rule((ROOT / path).read_text("utf-8")), path


def test_the_census_can_fail():
    """The detector finds a call it is shown (a census that answers {} for everything proves nothing)."""
    assert _calls(ast.parse("from api.services import ast_interpret\nast_interpret.interpret(t, b)\n")) == 1
    assert _calls(ast.parse("x.interpret(t)\n")) == 0
