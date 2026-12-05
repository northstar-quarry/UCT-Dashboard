"""R1 (2026-12-05 live research defects): a NATURAL study plan, the way a model writes it, is accepted, or refused with
a sentence that names exactly what to fix. The corpus (tests/fixtures/study_natural_plans.json) is a FAMILY layer: every
near miss of seasonality, crossing, analog and general plan shapes, not one prompt. Each refusal is the text the
planner's one pre-commit repair slot hands the model (validate.kind_validator -> gateway Kind.check -> plan.validate) and,
if the repair also fails, the member's words. Invented thresholds only; validate reads no data.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services.uct_agent import validate as V
from api.services.uct_agent.marketdata import gateway as gw
from api.services.uct_agent.study import catalog
from api.services.uct_agent.study import kinds as skinds
from api.services.uct_agent.study import plan as P

from tests._study_fixtures import study_datasets_listed  # noqa: F401 — fixture used by name
pytestmark = pytest.mark.usefixtures("study_datasets_listed")

CORPUS = json.loads((Path(__file__).parent / "fixtures" / "study_natural_plans.json").read_text(encoding="utf-8"))["plans"]
ADMIN = {"user_id": "u-admin", "role": "admin"}


@pytest.fixture(autouse=True)
def _gates_open(monkeypatch):
    # the inherited dataset gates are not this suite's subject (test_uct_agent_study_dataset_acl.py pins them)
    monkeypatch.setattr(catalog, "gate_open", lambda token: True)


@pytest.fixture
def armed(monkeypatch):
    monkeypatch.setenv(gw.DATA_ENV, "1")
    monkeypatch.setenv(gw.KINDS_ENV, skinds.RUN_KIND)
    monkeypatch.setenv(skinds.STUDY_ENV, "1")
    monkeypatch.setenv(skinds.STUDY_USERS_ENV, ADMIN["user_id"])


def test_the_corpus_covers_every_family_and_both_outcomes():
    fams = {c["family"] for c in CORPUS}
    assert {"seasonality", "crossing", "analogs", "general"} <= fams
    assert len(CORPUS) >= 40
    assert sum(1 for c in CORPUS if c["expect"].get("ok")) >= 10
    assert sum(1 for c in CORPUS if not c["expect"].get("ok")) >= 25


@pytest.mark.parametrize("case", CORPUS, ids=[f"{c['id']}:{c['shape']}" for c in CORPUS])
def test_a_natural_plan_is_accepted_or_refused_naming_the_fix(case):
    _norm, why = P.validate(case["plan"])
    if case["expect"].get("ok"):
        assert why is None, why
        return
    assert why is not None and why["code"] == case["expect"]["code"], why
    for words in case["expect"]["names"]:
        assert words in why["detail"], (words, why["detail"])
    assert len(why["detail"]) <= 300                    # the gateway's own bound on a refusal sentence


@pytest.mark.parametrize("case", [c for c in CORPUS if not c["expect"].get("ok")][:12], ids=lambda c: c["id"])
def test_the_repair_slot_gets_the_same_refusal_through_the_gateway(case, armed):
    check = V.kind_validator(skinds.RUN_KIND, gw.model_check)
    probs = check({"plan": json.dumps(case["plan"])}, V.Ctx(caller=ADMIN))
    _norm, why = P.validate(case["plan"])
    assert len(probs) == 1
    p = probs[0]
    assert p.code == f"plan.{why['code']}"
    assert why["detail"] in p.fix and p.member == why["detail"]      # the model and the member get the same words
    assert "study.run" in p.fix and "send the whole study.run step again" in p.fix
    # ... and they are the run-time refusal (the gateway's validate, at read time)
    assert gw.registry().get(skinds.RUN_KIND).validate(case["plan"]) == why["detail"]


def test_an_accepted_plan_raises_no_problem(armed):
    ok = next(c for c in CORPUS if c["expect"].get("ok"))
    check = V.kind_validator(skinds.RUN_KIND, gw.model_check)
    assert check({"plan": json.dumps(ok["plan"])}, V.Ctx(caller=ADMIN)) == []


def test_no_validation_text_reaches_a_caller_studies_do_not_admit(armed):
    bad = next(c for c in CORPUS if not c["expect"].get("ok"))
    check = V.kind_validator(skinds.RUN_KIND, gw.model_check)
    args = {"plan": json.dumps(bad["plan"])}
    assert check(args, V.Ctx(caller={"user_id": "someone-else", "role": "admin"})) == []
    assert check(args, V.Ctx(caller={"user_id": ADMIN["user_id"], "role": "member"})) == []
    assert check(args, V.Ctx(caller=None)) == []


def test_no_validation_text_while_the_kind_is_not_activated(armed, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, "")
    bad = next(c for c in CORPUS if not c["expect"].get("ok"))
    assert gw.model_check(skinds.RUN_KIND, {"plan": json.dumps(bad["plan"])}, ADMIN) is None


@pytest.mark.parametrize("raw", ["not json", "[1, 2]", "x" * (skinds.MAX_PLAN_TEXT + 1), None])
def test_an_unreadable_plan_is_refused_naming_the_shape(raw, armed):
    got = gw.model_check(skinds.RUN_KIND, {"plan": raw}, ADMIN)
    assert got["code"] == "bad_plan" and "one JSON object" in got["detail"]
