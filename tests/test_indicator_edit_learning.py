"""Rails for the learning loop's phase 2: LEARN FROM EDITS (api/services/indicator_demand.py, "LEARN FROM EDITS";
the hook in api/routers/user_definitions.py; the admin read in api/routers/indicator_demand.py; the nightly review file
tools/door_edit_suggestions.py).

Held here: the diff is closed values only (from the view, to the op); only a build within the re-edit window of a
build is kept; a member preference is written on the SECOND identical change and not the first, said on that reply,
and only for a setting with an apply path; the aggregate is a proposal that needs enough members; nothing is applied.
"""
from __future__ import annotations

import json

import pytest

from api.services import indicator_demand as demand
from api.services import indicator_memory as im

MEMBER = {"id": 424242, "role": "user", "email": "trader.joe@example.com", "display_name": "Joe Trader"}
CONV = "conv_abcdef123456"


@pytest.fixture(autouse=True)
def _fresh(tmp_path, monkeypatch):
    monkeypatch.setenv("INDICATOR_DEMAND_DB_PATH", str(tmp_path / "demand.db"))
    monkeypatch.setenv("PUSH_SECRET", "test-secret")
    monkeypatch.delenv("INDICATOR_TROUBLE_CAPTURE_ON", raising=False)
    monkeypatch.setattr(demand, "_prompt_sha", lambda: "feedfacecafe0001")
    demand._reset_for_tests()
    demand._CONVERSATION_STATE.clear()
    yield
    demand._reset_for_tests()
    demand._CONVERSATION_STATE.clear()


def memory():
    account = {}
    return im.Memory("u1", reader=lambda u: account.get(u),
                     writer=lambda u, t: account.pop(u, None) if t is None else account.__setitem__(u, t)), account


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


CLOSE = {"type": "series", "name": "close"}


def view_of(tree, *, key="ma", color="#c9a84c", width=1, slots=()):
    return {"contract": "uct.authoring.view/1", "revision": 3, "empty": False, "definition": {
        "name": {"untrusted_text": "Joe's secret line"}, "placement": "price", "primary": key,
        "outputs": [{"key": key, "label": {"untrusted_text": "my label"}, "tree": tree, "slots": list(slots),
                     "presentation": {"style": "line", "color": color, "width": width, "hidden": False}}]}}


SMA_VIEW = view_of(call("sma", CLOSE, {"type": "num", "value": 50}),
                   slots=[{"id": "ma#root.1", "kind": "number", "role": "length", "value": 50}])
RSI_VIEW = view_of(call("rsi", CLOSE, {"type": "num", "value": 14}), key="rsi")


def built(*ops, reply="Done."):
    return {"ok": True, "turn": "patch", "disposition": "change", "reply": reply,
            "envelope": {"ops": list(ops)}, "usage": {"calls": 1}}


CREATE = built({"op": "create", "name": "x", "outputs": [{"tree": CLOSE}]})
TO_EMA = {"op": "set_output_tree", "output": "ma", "tree": call("ema", CLOSE, {"type": "num", "value": 50})}


# ── the diff ────────────────────────────────────────────────────────────────

def test_the_diff_reads_from_the_view_and_to_the_op():
    env = {"ops": [{"op": "set_style", "output": "rsi", "width": 3, "color": "#FF0000"}]}
    assert demand.edit_diff(RSI_VIEW, env) == [
        {"subject": "rsi", "setting": "colour", "from": "#c9a84c", "to": "#ff0000"},
        {"subject": "rsi", "setting": "width", "from": "1", "to": "3"}]
    assert demand.edit_diff(SMA_VIEW, {"ops": [TO_EMA]}) == [
        {"subject": "sma", "setting": "average_kind", "from": "sma", "to": "ema"}]
    assert demand.edit_diff(SMA_VIEW, {"ops": [{"op": "set_slot", "slot": "ma#root.1", "value": 21}]}) == [
        {"subject": "sma", "setting": "length", "from": "50", "to": "21"}]


def test_the_diff_keeps_no_member_words_and_skips_what_it_cannot_read():
    env = {"ops": [{"op": "set_style", "output": "rsi", "color": "red; drop table"},           # not a colour
                   {"op": "rename_output", "output": "rsi", "label": "Joe's line"},             # not a setting
                   {"op": "set_style", "output": "nope", "width": 2},                           # no such output
                   {"op": "set_style", "output": "rsi", "width": 1}]}                           # no change
    assert demand.edit_diff(RSI_VIEW, env) == []
    assert demand.edit_diff({"definition": None}, {"ops": [TO_EMA]}) == []


# ── capture: only a build right after a build ───────────────────────────────

def test_an_edit_right_after_a_build_is_kept_and_a_first_build_is_not():
    demand.record_trouble_turn(MEMBER, "plot the 50 sma", CREATE, conversation_id=CONV, view={"definition": None})
    demand.record_trouble_turn(MEMBER, "use EMA instead", built(TO_EMA), conversation_id=CONV, view=SMA_VIEW)
    (row,) = demand.edit_rows(3650)
    assert (row["subject"], row["setting"], row["from_value"], row["to_value"]) == ("sma", "average_kind", "sma", "ema")
    text = json.dumps(row)
    assert "424242" not in text and "Joe" not in text and "EMA instead" not in text and "trader.joe" not in text


def test_an_edit_long_after_the_build_is_not_kept():
    demand.record_trouble_turn(MEMBER, "plot it", CREATE, conversation_id=CONV, view={})
    for _ in range(demand.REEDIT_WINDOW_TURNS):
        demand.record_trouble_turn(MEMBER, "what is this?", {"ok": True, "disposition": "answer", "envelope": {}},
                                   conversation_id=CONV, view=SMA_VIEW)
    demand.record_trouble_turn(MEMBER, "use EMA", built(TO_EMA), conversation_id=CONV, view=SMA_VIEW)
    assert demand.edit_rows(3650) == []


def test_the_kill_switch_stops_edit_capture(monkeypatch):
    monkeypatch.setenv("INDICATOR_TROUBLE_CAPTURE_ON", "0")
    demand.record_trouble_turn(MEMBER, "plot it", CREATE, conversation_id=CONV, view={})
    demand.record_trouble_turn(MEMBER, "use EMA", built(TO_EMA), conversation_id=CONV, view=SMA_VIEW)
    assert demand.edit_rows(3650) == []


# ── per-member preference: on the SECOND identical change ───────────────────

def _edit_twice(mem, conv_ids=("conv_first00001", "conv_second0002")):
    results = []
    for ck in conv_ids:
        demand.record_trouble_turn(MEMBER, "plot it", CREATE, conversation_id=ck, view={}, memory=mem)
        r = built(TO_EMA)
        demand.record_trouble_turn(MEMBER, "use EMA instead", r, conversation_id=ck, view=SMA_VIEW, memory=mem)
        results.append(r)
    return results


def test_the_second_identical_change_becomes_a_preference_and_is_said():
    mem, _account = memory()
    first, second = _edit_twice(mem)
    assert "learned" not in first and first["reply"] == "Done."                 # once is not a preference
    (learned,) = second["learned"]
    assert {k: learned[k] for k in ("question", "value", "label", "times")} ==         {"question": "average_kind", "value": "ema", "label": "Exponential (EMA)", "times": 2}
    assert learned["said"].startswith("I'll use Exponential (EMA)") and "Settings" in learned["said"]
    assert second["reply"] == f"Done. {learned['said']}"
    kept = mem.choice("average_kind")
    assert kept["value"] == "ema" and kept["from"] == "edits"


def test_a_preference_already_held_is_not_said_again():
    mem, _account = memory()
    _edit_twice(mem)
    (third,) = _edit_twice(mem, conv_ids=("conv_third00003",))
    assert "learned" not in third and third["reply"] == "Done."


def test_a_style_change_is_aggregated_but_never_a_member_preference():
    mem, account = memory()
    view = RSI_VIEW
    for ck in ("conv_first00001", "conv_second0002", "conv_third00003"):
        demand.record_trouble_turn(MEMBER, "plot rsi", CREATE, conversation_id=ck, view={}, memory=mem)
        r = built({"op": "set_style", "output": "rsi", "width": 3})
        demand.record_trouble_turn(MEMBER, "make it thicker", r, conversation_id=ck, view=view, memory=mem)
        assert "learned" not in r
    assert account == {} and len(demand.edit_rows(3650)) == 3


def test_without_a_memory_nothing_is_written_to_the_account():
    _edit_twice(None)
    assert len(demand.edit_rows(3650)) == 2


# ── the nightly aggregate: proposals only ───────────────────────────────────

def _row(member, frm="1", to="2", subject="rsi", setting="width"):
    return {"member_key": member, "subject": subject, "setting": setting, "from_value": frm, "to_value": to}


def test_the_aggregate_needs_enough_members_and_a_majority():
    rows = [_row(f"m{i}") for i in range(3)] + [_row("m3", to="4")] + [_row("m0")] * 5     # repeats count once
    (s,) = demand.aggregate_edits(rows)
    assert (s["members"], s["editors"], s["share"], s["status"]) == (3, 4, 0.75, "proposed")
    assert s["says"] == "75% of members who changed the RSI width changed it from 1 to 2 (3 of 4)"
    assert demand.aggregate_edits([_row("m0"), _row("m1")]) == []                           # too few members
    assert demand.aggregate_edits([_row(f"m{i}") for i in range(3)] + [_row(f"x{i}", to="3") for i in range(4)]) \
        == [{**demand.aggregate_edits([_row(f"x{i}", to="3") for i in range(4)])[0], "editors": 7,
             "share": round(4 / 7, 3), "says": "57% of members who changed the RSI width changed it from 1 to 3 (4 of 7)"}]


def test_the_nightly_tool_writes_a_review_file_and_applies_nothing(tmp_path):
    from tools import door_edit_suggestions as tool
    src = tmp_path / "edits.json"
    src.write_text(json.dumps({"rows": [_row(f"m{i}") for i in range(4)]}), encoding="utf-8")
    assert tool.main(["--json", str(src), "--out", str(tmp_path / "out")]) == 0
    (j,) = (tmp_path / "out").glob("edit_suggestions_*.json")
    body = json.loads(j.read_text(encoding="utf-8"))
    assert body["applied"] is False and body["suggestions"][0]["status"] == "proposed"
    assert "PROPOSAL" in j.with_suffix(".md").read_text(encoding="utf-8")


# ── the doors ───────────────────────────────────────────────────────────────

def _client(user):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import indicator_demand as r
    app = FastAPI()
    app.include_router(r.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


def test_the_edit_read_is_admin_only():
    _edit_twice(None)
    assert _client(MEMBER).get("/api/admin/indicator-demand/edits").status_code == 403
    r = _client({**MEMBER, "role": "admin"}).get("/api/admin/indicator-demand/edits")
    assert r.status_code == 200 and r.json()["count"] == 2
    r = _client({**MEMBER, "role": "admin"}).get("/api/admin/indicator-demand/edits?aggregated=1")
    assert r.json()["suggestions"] == []                                        # one member is no suggestion


def test_the_converse_door_passes_the_view_and_memory(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import user_definitions as ud
    from api.services import definition_conversation
    seen = {}
    monkeypatch.setattr(definition_conversation, "converse", lambda *a, **k: built(TO_EMA))
    monkeypatch.setattr(ud, "_charge_propose", lambda *a, **k: None)
    monkeypatch.setattr(demand, "record_trouble_turn", lambda *a, **k: seen.update(k))
    app = FastAPI()
    app.include_router(ud.router)
    app.dependency_overrides[ud.require_paid] = lambda: {**MEMBER, "role": "admin"}
    app.dependency_overrides[ud.require_admin_dark_rollout] = lambda: {**MEMBER, "role": "admin"}
    body = {"message": "use EMA instead", "view": SMA_VIEW, "conversationId": CONV, "chart": {"sym": "NVDA", "tf": "D"}}
    assert TestClient(app).post("/api/user-definitions/converse", json=body).status_code == 200
    assert seen["view"]["definition"]["outputs"][0]["key"] == "ma"
    assert isinstance(seen["memory"], im.Memory) and seen["memory"].user_id == MEMBER["id"]
