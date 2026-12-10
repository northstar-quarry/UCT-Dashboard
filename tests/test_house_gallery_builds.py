"""⭐⭐ (2026-12-10) VERIFIED HOUSE GALLERY BUILDS: a gallery entry opened from the library gets its known-good build.

The rail at the bottom holds the data: every APPROVED entry has a verified build (or is named PENDING with the reason it
has none), every build answers the entry's CURRENT prompt, is a well-formed door answer for its lane, and passes the
door's own self-verify wherever that can run.
"""
from __future__ import annotations

import json

import pytest

from api.services import door_self_verify as dsv
from api.services import house_gallery, house_gallery_builds as hgb
from tests.test_p2_truth_server import FakeClient, conv, empty_view, http, model, view, out, RSI_GT_70  # noqa: F401

BUILDS = hgb.load()
APPROVED = {e["id"]: e for e in house_gallery.approved_entries()}
#: approved entries with NO verified build yet, each with its reason. The rail fails when one gains a build, or an
#: approved entry is added without one, until this list says so.
PENDING = {
    "trend-template-check": "graded 80, not gallery-ready (gallery-b62f8e-h: the reply says 'all eight' rules)",
    "up-down-volume-ratio": "graded 82, not gallery-ready (gallery-b62f8e-h: the reply's colour boundary is > not >=)",
    "atr-trailing-stop": "graded 15 (gallery-b62f8e-h: the stop is seeded while the ATR is still na)",
}
SERVED = next(i for i in ("adr-percent", "squeeze", "pocket-pivot-marker") if i in APPROVED and i in BUILDS)


def _no_model(monkeypatch):
    def boom():
        raise AssertionError("a verified gallery build called the model")
    monkeypatch.setattr("api.services.engine._get_anthropic_client", boom, raising=True)


@pytest.fixture(autouse=True)
def script_lanes_open(monkeypatch):
    """The script lanes as production serves them (`CONVERSE_SCRIPT_ENABLED=all`, the writer available)."""
    from api.services import pine_authoring, script_conversation as sc
    monkeypatch.setenv(sc.SCRIPT_ENABLED_ENV, sc.SCRIPT_MODE_ALL)
    monkeypatch.setattr(pine_authoring, "available", lambda: True)


@pytest.fixture
def quiet_verify(monkeypatch):
    """Self-verify as it is where it cannot run (no bars, no engine bundle): it says nothing."""
    monkeypatch.setattr(hgb, "verdict_of", lambda build, chart: dsv.Verdict())


ACCEPTS = ["note.by", "offer", "script", "js"]


def _ask(gid, **kw):
    b = BUILDS[gid]
    args = dict(view=empty_view(0), chart=b["chart"], accepts=ACCEPTS, admin=True)
    args.update(kw)
    return hgb.answer(gid, kw.pop("message", b["prompt"]) if "message" in kw else b["prompt"],
                      **{k: v for k, v in args.items() if k != "message"})


def test_an_approved_entry_sent_as_placed_gets_its_verified_build(quiet_verify):
    for gid in sorted(set(APPROVED) & set(BUILDS)):
        got = _ask(gid)
        assert got is not None, gid
        want = BUILDS[gid]["answer"]
        assert got["answered_by"] == "gallery" and got["cost_usd"] == 0.0
        assert got.get("envelope") == want.get("envelope") and got.get("script") == want.get("script")
        assert got["gallery_build"] == {"id": gid, "sha": BUILDS[gid]["sha"]}


def test_CONTROL_never_served_when_any_condition_fails(quiet_verify, tmp_path):
    gid = SERVED
    b = BUILDS[gid]
    assert _ask(gid) is not None                                              # the condition set that serves
    assert hgb.answer(None, b["prompt"], view=empty_view(0), accepts=ACCEPTS) is None           # no id
    assert _ask(gid, message=b["prompt"] + " Use 30 bars.") is None           # an edited ask is built live
    assert _ask(gid, view=view(1, [out("value", RSI_GT_70)])) is None         # not a fresh conversation
    assert _ask(gid, script={"lane": "pine", "source": "x"}) is None          # a carried script
    doc = house_gallery.load()                                                # the owner rule: the same
    for e in doc["entries"]:                                                  # build, its entry unapproved
        e["approved"] = e["approved"] and e["id"] != gid
    unapproved = tmp_path / "house_gallery.json"
    unapproved.write_text(json.dumps(doc), encoding="utf-8")
    assert _ask(gid, gallery_path=unapproved) is None
    script_gid = next(i for i in sorted(set(APPROVED) & set(BUILDS)) if BUILDS[i]["lane"] != "formula")
    assert _ask(script_gid, accepts=["note.by", "offer"]) is None             # this browser cannot run a script


def test_a_build_that_fails_self_verify_on_this_engine_is_built_live_and_logged(monkeypatch, caplog):
    bad = dsv.Verdict(ran=True, findings=[dsv.Finding("plots:flat", "value", "the line is flat")])
    monkeypatch.setattr(hgb, "verdict_of", lambda build, chart: bad)
    with caplog.at_level("WARNING"):
        assert _ask(SERVED) is None
    assert "fails self-verify" in caplog.text and "plots:flat" in caplog.text
    monkeypatch.setattr(hgb, "verdict_of", lambda build, chart: dsv.Verdict(ran=True))
    assert _ask(SERVED) is not None                                           # CONTROL: a clean run serves it


def test_a_finding_the_build_already_had_when_stored_is_not_a_regression(monkeypatch):
    """A short-window judgment recorded with the build (a rare signal that did not fire in a year) does not send the
    member to a fresh model sample; only a finding the baseline does not hold does."""
    gid = next(i for i in sorted(set(APPROVED) & set(BUILDS)) if BUILDS[i]["self_verify_baseline"])
    code = BUILDS[gid]["self_verify_baseline"][0]
    known = dsv.Verdict(ran=True, findings=[dsv.Finding(code, "value", "recorded with the build")])
    monkeypatch.setattr(hgb, "verdict_of", lambda build, chart: known)
    assert _ask(gid) is not None
    new = dsv.Verdict(ran=True, findings=[dsv.Finding(code, "v", "x"), dsv.Finding("lookahead", "v", "new")])
    monkeypatch.setattr(hgb, "verdict_of", lambda build, chart: new)
    assert _ask(gid) is None                                                  # CONTROL: a new finding builds live


def test_the_door_answers_a_gallery_open_with_no_model_call(http, monkeypatch, quiet_verify):
    _no_model(monkeypatch)
    b = BUILDS[SERVED]
    r = http.post("/api/user-definitions/converse", json={
        "message": b["prompt"], "view": empty_view(0), "chart": b["chart"], "accepts": ACCEPTS,
        "gallery_id": SERVED})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["answered_by"] == "gallery" and body["ok"] is True


def test_CONTROL_without_the_id_the_same_prompt_goes_to_the_model(http, model, quiet_verify):
    client = model([])                                                       # no answer armed: a model call fails
    b = BUILDS[SERVED]
    r = http.post("/api/user-definitions/converse", json={
        "message": b["prompt"], "view": empty_view(0), "chart": b["chart"], "accepts": ACCEPTS})
    assert r.status_code == 200
    assert r.json().get("answered_by") != "gallery" and client.calls


# ═══ THE RAIL ═══════════════════════════════════════════════════════════════════════════════════════════════════════

def test_RAIL_every_approved_entry_has_a_verified_build_or_a_named_reason():
    assert set(APPROVED) - set(BUILDS) == set(PENDING), (
        "an approved entry has no verified build: add one from a graded rig run, or name it in PENDING with why")
    assert not set(PENDING) & set(BUILDS), "a PENDING entry now has a build: take it off PENDING"


@pytest.mark.parametrize("gid", sorted(BUILDS))
def test_RAIL_each_build_is_a_well_formed_answer_to_the_current_prompt(gid):
    b = BUILDS[gid]
    entry = {e["id"]: e for e in house_gallery.load()["entries"]}[gid]
    assert b["prompt"] == entry["prompt"], "the entry's prompt changed: the build answers the old one, regrade it"
    assert b["lane"] in hgb.LANES and len(str(b["sha"])) == 40 and b["graded"]["score_out_of_100"] >= 80
    ans = b["answer"]
    assert ans["ok"] is True and ans.get("reply")
    if b["lane"] == "formula":
        from api.services import definition_conversation as dc
        errors = list(dc._validator().iter_errors(ans["envelope"]))
        assert not errors, [e.message for e in errors][:3]
    elif b["lane"] == "pine":
        from api.services import pine_authoring as pa
        assert ans["script"].get("pine") and pa.compile_problem(ans["script"]["pine"]) is None
    else:
        assert ans["script"].get("source", "").lstrip().startswith("indicator(")


@pytest.mark.parametrize("gid", sorted(set(BUILDS) & set(APPROVED)))
def test_RAIL_each_served_build_passes_self_verify_where_it_can_run(gid):
    """No finding beyond the build's recorded baseline on this engine (run where bars and the bundle exist)."""
    v = hgb.verdict_of(BUILDS[gid], BUILDS[gid]["chart"])
    if not v.ran:
        pytest.skip("self-verify cannot run here (no bars or no engine bundle)")
    assert not hgb.regressions(BUILDS[gid], v)


def test_the_builds_file_carries_no_spend_or_model_diagnostics():
    raw = json.dumps(hgb.load())
    for key in ('"cost_usd"', '"usage"', '"refused_answers"', '"diagnostic"', '"tokens"'):
        assert key not in raw
