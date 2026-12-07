"""Runner batch 8h (12-07): the ORACLE never emits a need_groups its request's schema does not enumerate.

A plan action the request never offers, whose group is already offered (the action is not served under this arming) or
is not enumerated at all, makes the item INCONCLUSIVE_NOT_OFFERED (like INCONCLUSIVE_DATA_OFF: the run cannot measure
it) instead of an off-schema need_groups that the server drops into a generic question no real model can trigger
(pp-prod: 25 stock items scored "unnecessary_clarification" that way). Nothing here reaches a model, key or ledger row."""
import json
import types

import pytest

from tools import agent_bench as ab


def _enum(*ids):
    return {"anyOf": [{"type": "null"}, {"type": "array", "items": {"type": "string", "enum": list(ids)}}]}


def _kw(need=None):
    props = {"disposition": {}}
    if need is not None:
        props["need_groups"] = need
    return {"system": "", "output_config": {"format": {"schema": {"properties": props}}}}


def _oracle(ops, groups, item="it"):
    m = ab.Model(types.SimpleNamespace(mode="oracle"), None)
    m.item, m.oracle_groups = item, groups
    m.oracle_next = {"disposition": "apply", "ops": [{"action": a, "target": "t", "args": {}} for a in ops]}
    return m


def _reply(m, kw):
    return json.loads(m.oracle_reply(kw).content[0].text)


# ── the schema's enum ──────────────────────────────────────────────────────────────────────────────
def test_need_group_enum_reads_the_items_enum_absent_and_unconstrained():
    assert ab.need_group_enum({"need_groups": _enum("lists", "screener")}) == ["lists", "screener"]
    assert ab.need_group_enum({}) == []                                         # no field: nothing can be asked for
    assert ab.need_group_enum({"need_groups": {"type": ["array", "null"]}}) is None   # older, unconstrained schema


# ── the oracle ─────────────────────────────────────────────────────────────────────────────────────
def test_a_group_already_offered_is_not_offered_and_the_reply_stays_in_schema():
    m = _oracle(["stock.insiderBuying"], {"stock.insiderBuying": "marketAnswers"})
    env = _reply(m, _kw(_enum("lists")))                          # marketAnswers is offered already, so not enumerated
    assert env["disposition"] == "answer" and env["ops"] == [] and env["need_groups"] is None
    assert env["reply"] == ab.NOT_OFFERED_REPLY
    assert m.per_item["it"]["oracle_not_offerable"] == ["stock.insiderBuying"]
    assert m.per_item["it"]["oracle_missing"] == ["stock.insiderBuying"]      # the existing record is unchanged


def test_an_enumerated_group_is_still_asked_for_a_real_reroute():
    m = _oracle(["stock.insiderBuying"], {"stock.insiderBuying": "marketAnswers"})
    env = _reply(m, _kw(_enum("marketAnswers", "lists")))
    assert env["disposition"] == "clarify" and env["need_groups"] == ["marketAnswers"] and env["ops"] == []
    assert not m.per_item["it"].get("oracle_not_offerable")


def test_no_need_groups_field_means_nothing_can_be_asked_for():
    m = _oracle(["stock.x"], {"stock.x": "marketAnswers"})
    env = _reply(m, _kw(None))                                    # a reroute with nothing left unselected
    assert env["disposition"] == "answer" and "need_groups" not in env
    assert m.per_item["it"]["oracle_not_offerable"] == ["stock.x"]


def test_an_action_with_no_known_group_is_not_offered():
    m = _oracle(["stock.x"], {})
    env = _reply(m, _kw(_enum("marketAnswers")))
    assert env["disposition"] == "answer" and env["need_groups"] is None
    assert m.per_item["it"]["oracle_not_offerable"] == ["stock.x"]


def test_one_offerable_and_one_dark_action_answers_and_records_only_the_dark_one():
    m = _oracle(["stock.a", "stock.b"], {"stock.a": "marketAnswers", "stock.b": "marketViews"})
    env = _reply(m, _kw(_enum("marketAnswers")))                 # marketViews is already offered: b is dark
    assert env["disposition"] == "answer" and env["need_groups"] is None
    assert m.per_item["it"]["oracle_not_offerable"] == ["stock.b"]


def test_an_offered_action_is_planned_as_written():
    m = _oracle(["stock.x"], {"stock.x": "marketAnswers"})
    kw = _kw(_enum("lists"))
    kw["system"] = "… stock.x …"                                  # the action's name is in the request: offered
    env = _reply(m, kw)
    assert env["disposition"] == "apply" and [o["action"] for o in env["ops"]] == ["stock.x"] and env["need_groups"] is None
    assert not m.per_item["it"].get("oracle_not_offerable")


def test_an_unconstrained_older_schema_keeps_the_old_behaviour():
    m = _oracle(["stock.x"], {"stock.x": "marketAnswers"})
    env = _reply(m, _kw({"type": ["array", "null"]}))
    assert env["disposition"] == "clarify" and env["need_groups"] == ["marketAnswers"]


@pytest.mark.parametrize("enum_ids", [(), ("lists",), ("marketAnswers",), ("lists", "marketAnswers", "marketViews")])
def test_every_need_groups_the_oracle_emits_is_inside_the_enum(enum_ids):
    m = _oracle(["stock.a", "stock.b"], {"stock.a": "marketAnswers", "stock.b": "marketViews"})
    env = _reply(m, _kw(_enum(*enum_ids)))
    assert set(env.get("need_groups") or []) <= set(enum_ids)


# ── the item's status ──────────────────────────────────────────────────────────────────────────────
def test_a_not_offered_item_is_inconclusive_and_never_scored():
    rec = ab.oracle_offer_status({"status": "run", "turns": []}, ["stock.x", "stock.x"])
    assert rec["status"] == "INCONCLUSIVE_NOT_OFFERED" and rec["why"] == ["oracle: not offered under this arming: stock.x"]
    item = {"turns": [{}]}
    s = ab.score_item(item, rec)
    assert s["status"] == "INCONCLUSIVE_NOT_OFFERED" and set(s["dims"].values()) == {"not-scored"}


@pytest.mark.parametrize("st", ["NOT_RUN", "HARNESS_ERROR", "INCONCLUSIVE"])
def test_an_earlier_stop_reason_is_kept(st):
    assert ab.oracle_offer_status({"status": st, "why": ["x"]}, ["stock.x"])["status"] == st


def test_nothing_not_offered_changes_nothing():
    rec = {"status": "run", "turns": []}
    assert ab.oracle_offer_status(rec, [])["status"] == "run"


def test_the_status_is_counted_and_the_file_invariant_holds():
    assert "INCONCLUSIVE_NOT_OFFERED" in ab.STATUSES and "INCONCLUSIVE_NOT_OFFERED" in ab.UNSCORED
    t = ab.totals([{"status": "PASS"}, {"status": "INCONCLUSIVE_NOT_OFFERED"}, {"status": "INCONCLUSIVE_DATA_OFF"}])
    assert t["INCONCLUSIVE_NOT_OFFERED"] == 1 and sum(t.values()) == 3


# ── the planted bug: the selftest catches an oracle that ignores the enum ──────────────────────────
def test_the_selftest_is_clean():
    assert ab.selftest(quiet=True) is None


def test_the_selftest_catches_an_oracle_that_ignores_the_enum(monkeypatch):
    monkeypatch.setattr(ab, "need_group_enum", lambda props: None)     # the pre-8h oracle: any group may be asked for
    assert ab.selftest(quiet=True) in ("need_groups enum is read from the schema",
                                       "an action whose group is not in the enum is NOT OFFERED (an in-schema answer, no need_groups)")


def test_the_selftest_catches_an_oracle_that_emits_an_unenumerated_group(monkeypatch):
    # the enum is read right, but the oracle forgets to apply it (the exact pre-8h shape: every known group is asked for)
    real = ab.need_group_enum
    calls = {"n": 0}

    def enum_then_forget(props):
        calls["n"] += 1
        return real(props) if calls["n"] <= 3 else None                    # the selftest's own 3 reads stay correct
    monkeypatch.setattr(ab, "need_group_enum", enum_then_forget)
    assert ab.selftest(quiet=True) == "an action whose group is not in the enum is NOT OFFERED (an in-schema answer, no need_groups)"


def test_the_selftest_catches_a_status_that_is_scored(monkeypatch):
    monkeypatch.setattr(ab, "UNSCORED", ("NOT_RUN", "INCONCLUSIVE", "HARNESS_ERROR"))
    assert ab.selftest(quiet=True) == "a not-offered oracle item is INCONCLUSIVE_NOT_OFFERED, never scored"
