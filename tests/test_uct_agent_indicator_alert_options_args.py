"""C2-094 / C2-095 (agent/pl/chart-gap-1): indicatorAlert.create gained `chartOnly` and `settings`. The server reads the model's
args through the REAL golden manifest (validate_manifest -> expand_compact_ops, the production planner's compact path):
  - an arg shape from before the two keys existed still expands, with both read as null (absentAsNull);
  - each new key is carried through exactly as the browser's capability reads it;
  - a malformed settings item is refused ("nothing was changed"), never guessed."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services.uct_agent import turn

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((ROOT / "app/src/agent/contract/manifest.golden.json").read_text(encoding="utf-8"))
NAME = "indicatorAlert.create"
BASE = {"instance": "inst:r", "plot": None, "condition": "above", "threshold": 70, "crossWith": None, "chart": "c1",
        "trigger": None, "timeframe": None}


def cap() -> dict:
    kept = turn.validate_manifest([c for c in GOLDEN["capabilities"] if c["name"] == NAME])
    assert kept and kept[0]["name"] == NAME
    return kept[0]


def expand(args: dict) -> dict:
    env = {"ops": [{"action": NAME, "target": "x1", "args_json": json.dumps(args)}]}
    return turn.expand_compact_ops(env, [cap()])["ops"][0]["args"]


def test_the_golden_declares_both_options_as_nullable_and_required():
    c = cap()
    props = c["args"]["properties"]
    assert props["chartOnly"]["type"] == ["boolean", "null"]
    assert props["settings"]["type"] == ["array", "null"]
    assert props["settings"]["items"]["required"] == ["key", "value"]
    assert {"chartOnly", "settings"} <= set(c["args"]["required"])


def test_an_arg_shape_from_before_the_options_reads_them_as_null():
    out = expand(BASE)
    assert out["chartOnly"] is None and out["settings"] is None
    assert out["instance"] == "inst:r" and out["threshold"] == 70


@pytest.mark.parametrize("extra", [
    {"chartOnly": True, "settings": None},
    {"chartOnly": None, "settings": [{"key": "period", "value": 7}]},
    {"chartOnly": True, "settings": [{"key": "fastPeriod", "value": 8}, {"key": "stddev", "value": 2.5}]},
])
def test_each_option_is_carried_exactly(extra):
    out = expand({**BASE, **extra})
    assert out["chartOnly"] == extra["chartOnly"]
    assert out["settings"] == extra["settings"]


def test_a_settings_item_without_its_value_is_refused_not_guessed():
    with pytest.raises(turn.TurnError, match=r"couldn.t read the [a-z].*nothing was changed"):
        expand({**BASE, "chartOnly": None, "settings": [{"key": "period"}]})
