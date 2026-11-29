"""The study model-projection contract vector, server side (AUDIT S1 condition 1).

app/src/agent/contract/studyProjection.contract.json is read here AND by app/src/agent/studyProjectionContract.test.js,
so the server's none/shape/values and the browser's none/shape/full (ledger/types.js) cannot drift apart."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services.uct_agent.study import policy

VEC = json.loads((Path(__file__).resolve().parents[1] / "app/src/agent/contract/studyProjection.contract.json")
                 .read_text(encoding="utf-8"))
TO_SERVER = {grant: level for level, grant in VEC["map"]}


def test_the_level_map_is_the_contract():
    assert [list(x) for x in policy.GRANTS.items()] == VEC["map"]
    assert tuple(policy.LEVELS) == tuple(level for level, _ in VEC["map"])
    assert VEC["default"] == "none" and policy.level_of(None) == "none"


@pytest.mark.parametrize("level", VEC["server_denied"])
def test_every_unmapped_server_level_is_denied(level):
    assert policy.grant_for(level) == VEC["default"]
    assert policy.project_for_model("handle", dict(VEC["desc"]), level=level) == VEC["expect"]["none"]


@pytest.mark.parametrize("level,grant", VEC["map"])
def test_each_level_projects_as_the_browser_does(level, grant):
    assert policy.grant_for(level) == grant
    assert policy.project_for_model("handle", dict(VEC["desc"]), level=level) == VEC["expect"][grant]


@pytest.mark.parametrize("case", VEC["edge"], ids=lambda c: f"{c['grant']}-{c['desc']['type']}")
def test_edge_vectors(case):
    assert policy.project_for_model("handle", dict(case["desc"]), level=TO_SERVER[case["grant"]]) == case["expect"]
