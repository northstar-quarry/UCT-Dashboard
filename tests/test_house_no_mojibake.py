"""No mojibake in the house files.

A regeneration that read UTF-8 bytes as cp1252 turned the ADR starter's em dash
into "\\u00e2\\u20ac\\u201d" (PRs #3447/#3454): the chart then showed "â€”" for an
unknown value. This rail walks every string (keys included) of the house files,
after JSON decoding, and fails on the tell-tale sequences of UTF-8 decoded as
cp1252/latin-1: "â€" / "â\\x80" (a three-byte character such as — – ’ “ ” …),
and "Ã" / "Â" (a two-byte character such as é or a non-breaking space).
"""
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]

HOUSE_FILES = (
    "app/src/components/chart/house/houseIndicators.json",
    "app/src/components/chart/house/housePineIndicators.json",
    "app/src/components/chart/house/houseVersions.json",
    "api/data/worked_examples.json",
    "tests/fixtures/authoring/converse_eval_house_cases.json",
    "tests/fixtures/authoring/converse_eval_house_scripted.json",
    "tests/fixtures/house/starter_reference_values.json",
)

MOJIBAKE = re.compile("â€|â\u0080|Ã|Â")


def _mojibake(obj, path=""):
    if isinstance(obj, str):
        if MOJIBAKE.search(obj):
            yield path, obj
    elif isinstance(obj, dict):
        for k, v in obj.items():
            if MOJIBAKE.search(k):
                yield f"{path}/<key>", k
            yield from _mojibake(v, f"{path}/{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _mojibake(v, f"{path}[{i}]")


@pytest.mark.parametrize("rel", HOUSE_FILES)
def test_a_house_file_holds_no_mojibake(rel):
    data = json.loads((ROOT / rel).read_text(encoding="utf-8"))
    hits = list(_mojibake(data))
    assert not hits, f"{rel}: UTF-8 read as cp1252 at {[(p, s[:60]) for p, s in hits[:5]]}"


def test_the_rail_can_fail():
    # The exact damage that shipped: an em dash's bytes decoded as cp1252.
    damaged = "—".encode("utf-8").decode("cp1252")
    assert damaged == "â€”"
    assert list(_mojibake({"s": damaged}))
    assert list(_mojibake(["é".encode("utf-8").decode("latin-1")]))
    assert list(_mojibake({" ".encode("utf-8").decode("latin-1"): 1}))
    # and it is quiet on the real characters
    assert not list(_mojibake({"s": "— – ’ é  "}))
