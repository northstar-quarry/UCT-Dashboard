"""speed5 (2026-12-07, blind honesty review): a build that reads a caveated UCT series always says the caveat.

Mutants this file must kill:
  RC-1 drop the `with_read_caveats_said` call from `converse`                -> test_converse_applies_the_caveats
  RC-2 `read_caveats_missing` keyed on the reply instead of the build         -> test_only_a_read_that_was_built_is_said
  RC-3 the held-pattern check dropped (said twice)                           -> test_a_reply_that_already_says_it_is_untouched
"""
import inspect
import json
import os

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as conv

READS = os.path.join(os.path.dirname(__file__), "..", "app", "src", "components", "chart", "engine", "ast",
                     "formulaDataReads.json")


def _words(read_id):
    data = json.load(open(READS, encoding="utf-8"))
    rows = data if isinstance(data, list) else data.get("reads") or data.get("entries") or list(data.values())
    found = json.dumps([r for r in rows if read_id in json.dumps(r)])
    assert found != "[]", read_id
    return found


@pytest.mark.parametrize("read_id,fact", [
    ("EV-FOR-D0", "2026-09-30"), ("EV-FOR-D0", "open interest"), ("EV-FIN-D0", "180 days"),
    ("EV-FSI-D0", "7th business day"), ("EV-FIV-D0", "at-the-money"),
])
def test_each_sentence_restates_its_reads_own_catalogue_words(read_id, fact):
    assert fact.lower() in _words(read_id).lower()
    line = next(line for ids, _h, line in cat.READ_CAVEATS if read_id in ids)
    assert fact.split("th ")[0].lower() in line.lower()


def _patch(read_id, reply="I plotted it."):
    tree = {"type": "sym", "value": read_id, "args": [{"type": "series", "name": "close"}]}
    return {"ok": True, "turn": "patch", "disposition": "change", "reply": reply,
            "envelope": {"reply": reply, "ops": [{"op": "add_output", "key": "x", "tree": tree}]}}


@pytest.mark.parametrize("ids,_held,line", cat.READ_CAVEATS)
def test_a_built_read_gets_its_sentence(ids, _held, line):
    out = conv.with_read_caveats_said(_patch(ids[0]))
    assert out["reply"].endswith(line) and out["envelope"]["reply"] == out["reply"]


def test_the_js_lane_is_read_from_its_source():
    r = {"ok": True, "turn": "js", "reply": "Built.", "script": {"source": "indicator({ data: ['EV-FIN-D0'] })"}}
    assert "180 days" in conv.with_read_caveats_said(r)["reply"]


def test_only_a_read_that_was_built_is_said():
    r = _patch("EV-FOR-D0", reply="I plotted it; insider buying is not used here.")
    out = conv.with_read_caveats_said(r)
    assert "Form 4" not in out["reply"] and "open interest" in out["reply"]


def test_a_reply_that_already_says_it_is_untouched():
    reply = "The ratio is by open interest and UCT's log begins 2026-09-30."
    assert conv.with_read_caveats_said(_patch("EV-FOR-D0", reply))["reply"] == reply


def test_a_refusal_or_answer_is_untouched():
    r = _patch("EV-FOR-D0")
    r["ok"] = False
    assert conv.with_read_caveats_said(r)["reply"] == "I plotted it."


def test_converse_applies_the_caveats():
    assert "result = with_read_caveats_said(result, " in inspect.getsource(conv.converse)
