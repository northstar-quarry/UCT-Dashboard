"""(2026-12-24, engines 145 to 150) THE EDITOR'S FAMILY SENTENCE NEVER SAYS A WHOLE KIND OF PINE DOES NOT RUN WHILE THE ENGINE
ADMITS IT FOR A MEMBER'S OWN SCRIPT.

`app/src/components/chart/builder/editorStatus.js::FAMILIES` gives each refusal family one sentence the member reads beside
the refusal. Two said a whole kind did not run: "Collections and custom types are not computed here yet" (matrices are
admitted since engine 133, maps since 145) and "Strategy orders, fills and the backtest do not run here yet" (a member's
own strategy is backtested; engine 150 runs strategies that read weeks, months and `varip`). Each now names the one part
that is refused. The admitted set is read from the engine's own list, never typed here.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from api.services import runtime_definitions

ROOT = Path(__file__).resolve().parents[1]
EDITOR_STATUS = ROOT / "app" / "src" / "components" / "chart" / "builder" / "editorStatus.js"


def admitted():
    with open(runtime_definitions.ALLOWLIST_PATH, encoding="utf-8") as f:
        caps = json.load(f)["capabilities"]
    return {k for k, v in caps.items() if isinstance(v, dict) and v.get("admitted") is True}


def family_why(family_id, src=None):
    """The `why` sentence of one family, its string pieces joined (`'a ' + 'b'`), comments aside."""
    src = EDITOR_STATUS.read_text(encoding="utf-8") if src is None else src
    at = src.index(f"id: '{family_id}',")
    block = src[at:src.index("\n  },", at)]
    why = block[block.index("why:"):]
    return "".join(re.findall(r"'((?:[^'\\]|\\.)*)'", why)).replace("\\'", "'")


#: a sentence that says a whole kind does not run: (family, capability the engine admits, the blanket words)
BLANKET = (
    ("collection", "collections:map", re.compile(r"^(?:collections|arrays|maps)\b[^.]*\bnot computed", re.I)),
    ("collection", "collections:matrix", re.compile(r"^(?:collections|arrays|matrices)\b[^.]*\bnot computed", re.I)),
    ("strategy", "strategy-decl", re.compile(r"\b(?:the|its) backtest (?:does|do) not run\b|\bbacktests? do not run\b",
                                             re.I)),
)


def test_the_rail_reads_the_engines_own_admissions():
    caps = admitted()
    # CONTROL: the list names what the sentences must not deny
    assert {"collections:map", "collections:matrix", "strategy-decl"} <= caps


def test_no_family_sentence_denies_a_kind_the_engine_admits():
    caps = admitted()
    for family, cap, blanket in BLANKET:
        why = family_why(family)
        assert why, family
        assert not (cap in caps and blanket.search(why)), (family, why)


def test_the_sentences_name_the_part_that_is_refused():
    assert family_why("collection") == "This uses an array, matrix, map or custom-type operation that is not computed here yet."
    strategy = family_why("strategy")
    assert "that part is withheld" in strategy and strategy.endswith("The plots in a strategy can still be drawn.")


def test_the_blanket_words_are_caught():
    # CONTROL: the old sentences, read the same way, are what the rail refuses
    old_collection = "Collections and custom types are not computed here yet."
    old_strategy = "Strategy orders, fills and the backtest do not run here yet. The plots in a strategy can still be drawn."
    assert BLANKET[0][2].search(old_collection) and BLANKET[2][2].search(old_strategy)
    src = ("  {\n    id: 'strategy',\n    why: 'Strategy orders, fills and the backtest do not run here yet. The plots in a '\n"
           "      + 'strategy can still be drawn.',\n  },")
    assert family_why("strategy", src) == old_strategy
