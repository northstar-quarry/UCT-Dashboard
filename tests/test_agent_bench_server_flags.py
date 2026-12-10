"""Runner batch 8e (AUDIT-2 spec, 12-07): server flags from a CLOSED allowlist.

- `--server-flag NAME=VALUE` accepts only the 8n allowlist (SERVER_FLAG_VALUES); the 8e flags UCT_AGENT_PLAN_REPAIR /
  UCT_AGENT_ASKED_FOR are POP-ONLY since 8n (refused, always popped, recorded "off"); anything else is refused.
- Every allowlisted flag is ALWAYS popped before the arm is set, and set only when given: a flag inherited from the
  parent's environment is never seen by the child when it was not given; a given flag is.
- The flags are recorded (manifest `server_flags_set`, the report header); per-turn telemetry is codes only.
Nothing here reaches a model, a key or the ledger."""
import argparse
import os
import subprocess
import sys

import pytest

from tools import agent_bench as ab

PROBE = "import os; print(os.environ.get('UCT_AGENT_PLAN_REPAIR'), os.environ.get('UCT_AGENT_ASKED_FOR'))"


# ── the allowlist ────────────────────────────────────────────────────────────────────────────────────────────────
# batch 8n: PLAN_REPAIR / ASKED_FOR are POP-ONLY now (never settable); server_flag returns "NAME=VALUE"
@pytest.mark.parametrize("v", ["UCT_AGENT_V2_ASK_ENABLED=1", "UCT_AGENT_V2_FASTPATH_YIELD_ENABLED=1"])
def test_an_allowlisted_flag_set_to_1_is_accepted(v):
    assert ab.server_flag(v) == v


@pytest.mark.parametrize("v", ["UCT_AGENT_PLAN_REPAIR=1", "UCT_AGENT_ASKED_FOR=1"])
def test_a_pop_only_flag_is_refused(v):
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag(v)


@pytest.mark.parametrize("v", ["UCT_AGENT_NL1=1", "UCT_AGENT_PLANNER=1", "ANTHROPIC_API_KEY=1", "UCT_AGENT_PLAN_REPAIR=0",
                               "UCT_AGENT_PLAN_REPAIR=true", "UCT_AGENT_PLAN_REPAIR", "uct_agent_plan_repair=1",
                               "UCT_AGENT_PLAN_REPAIR=1 ", "=1", ""])
def test_anything_else_is_refused(v):
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag(v)


def test_the_real_parser_refuses_a_non_allowlisted_flag():
    with pytest.raises(SystemExit) as e:
        ab.main(["run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "unused",
                 "--server-flag", "UCT_AGENT_NL1=1"])
    assert e.value.code == 2


def test_apply_refuses_a_name_outside_the_allowlist_even_if_called_directly():
    with pytest.raises(ab.Refused):
        ab.apply_server_flags({}, ["UCT_AGENT_NL1"])


# ── popped always, set only if given; what a CHILD process sees ──────────────────────────────────────────────────
def _child_sees(env):
    out = subprocess.run([sys.executable, "-I", "-c", PROBE], env=env, capture_output=True, text=True, check=True).stdout.split()
    return out


def _parent_env_with_both_inherited():
    env = {k: v for k, v in os.environ.items() if k in ("SYSTEMROOT", "PATH", "TEMP", "TMP")}
    env["UCT_AGENT_PLAN_REPAIR"] = "1"
    env["UCT_AGENT_ASKED_FOR"] = "1"
    return env


def test_an_inherited_flag_is_not_seen_by_the_child_when_not_given():
    env = _parent_env_with_both_inherited()
    got = ab.apply_server_flags(env, [])
    assert got == {k: ("unset" if k in ab.SERVER_SELECTORS else "off") for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}   # batch 8n
    assert _child_sees(env) == ["None", "None"]


def test_a_given_flag_is_seen_by_the_child_and_the_other_stays_off():
    env = _parent_env_with_both_inherited()
    env["UCT_AGENT_V2_ASK_ENABLED"] = "0"          # batch 8n: an allowlisted flag given; the two pop-only ones inherited
    got = ab.apply_server_flags(env, ["UCT_AGENT_V2_ASK_ENABLED=1"])
    assert got == {**{k: ("unset" if k in ab.SERVER_SELECTORS else "off") for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}, "UCT_AGENT_V2_ASK_ENABLED": "1"}
    assert _child_sees(env) == ["None", "None"] and env["UCT_AGENT_V2_ASK_ENABLED"] == "1"


# ── batch 8n (AUDIT-2 re-pin): the four pop-only flags and the NEW allowlist, one pin per name ─────────────────────
POP_ONLY = ("UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_ASKED_FOR", "UCT_AGENT_CARRYOVER", "UCT_AGENT_CHOOSE_LINES")
# batch 8n freeze trim (12-10): the four names removed from the allowlist are popped always too
POP_ONLY += ("UCT_AGENT_ROUTING_59_ENABLED", "UCT_AGENT_ROUTING_57_ENABLED", "UCT_AGENT_SHORTCUT_TARGETS",
             "UCT_AGENT_V2_TARGET_CHECK_INSIST")
# batch 8n option (1) inert-flag trim (12-10): the two flags with no reader at S leave the allowlist and are popped always
POP_ONLY += ("UCT_AGENT_V2_FASTPATH", "UCT_AGENT_PROPRIETARY_MENTION_ENABLED")
# EVAL9 S' (12-10, owner §O): arm B dropped, its only flag popped always
POP_ONLY += ("UCT_AGENT_TARGET_ROLES_ENABLED",)


def _child_env(env, names):
    code = "import os, json; print(json.dumps({k: os.environ.get(k) for k in %r}))" % (list(names),)
    import json as _json
    return _json.loads(subprocess.run([sys.executable, "-I", "-c", code], env=env, capture_output=True, text=True, check=True).stdout)


def test_the_pop_only_list_is_exactly_the_four():
    assert ab.SERVER_FLAG_POP_ONLY == POP_ONLY


@pytest.mark.parametrize("name", POP_ONLY)
def test_a_pop_only_flag_is_refused_by_the_parser_and_by_apply(name):            # (a) one pin per flag
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag(f"{name}=1")
    with pytest.raises(ab.Refused):
        ab.apply_server_flags({}, [f"{name}=1"])
    with pytest.raises(SystemExit) as e:
        ab.main(["run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "unused", "--server-flag", f"{name}=1"])
    assert e.value.code == 2


@pytest.mark.parametrize("name", POP_ONLY)
def test_an_inherited_pop_only_flag_is_popped_recorded_off_and_unseen(name):     # (b)
    env = {k: v for k, v in os.environ.items() if k in ("SYSTEMROOT", "PATH", "TEMP", "TMP")}
    env[name] = "1"
    got = ab.apply_server_flags(env, [])
    assert got[name] == "off" and name not in env
    assert _child_env(env, [name]) == {name: None}


@pytest.mark.parametrize("pair", [f"{k}={v}" for k, vs in ab.SERVER_FLAG_VALUES.items() for v in vs])
def test_a_given_allowlisted_flag_is_seen_by_the_child_and_every_other_stays_off(pair):   # (c) over the NEW allowlist
    name, value = pair.split("=")
    given = [pair] + (["UCT_AGENT_V2_TARGET_CHECK_ENABLED=1"] if name == "UCT_AGENT_V2_TARGET_CHECK_INSIST" else [])
    env = {k: v for k, v in os.environ.items() if k in ("SYSTEMROOT", "PATH", "TEMP", "TMP")}
    for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY:
        env[k] = "inherited"
    got = ab.apply_server_flags(env, given)
    set_now = dict(g.split("=") for g in given)
    seen = _child_env(env, ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY)
    assert seen == {k: set_now.get(k) for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}
    assert got == {k: set_now.get(k, "unset" if k in ab.SERVER_SELECTORS else "off") for k in ab.SERVER_FLAG_ALLOW + ab.SERVER_FLAG_POP_ONLY}


class _Probe(Exception):
    pass


# batch 8n: the first probe is a pop-only flag (inherited, always popped), the second an allowlisted one (set only when given)
@pytest.mark.parametrize("given, want", [([], (None, None)), (["UCT_AGENT_V2_ASK_ENABLED=1"], (None, "1"))])
def test_cmd_run_pops_inherited_flags_before_the_arm_and_sets_only_the_given(tmp_path, monkeypatch, given, want):
    fake = dict(os.environ)
    fake["UCT_AGENT_PLAN_REPAIR"] = "1"          # inherited from the owner's terminal
    fake["UCT_AGENT_V2_ASK_ENABLED"] = "1"
    monkeypatch.setattr(os, "environ", fake)
    seen = {}

    def arm_env(a, catalog):
        seen["at_arm"] = (os.environ.get("UCT_AGENT_PLAN_REPAIR"), os.environ.get("UCT_AGENT_V2_ASK_ENABLED"))
        return {"UCT_AGENT_MODEL": "m"}

    def stop(keep):                              # runs after the arm is set and before any api.* import
        seen["after"] = (os.environ.get("UCT_AGENT_PLAN_REPAIR"), os.environ.get("UCT_AGENT_V2_ASK_ENABLED"))
        raise _Probe()
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "arm_kinds", lambda cat, root: sorted(cat.get("production_kinds") or []))   # batch 8k: this synthetic catalog's kinds
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": []}, "0" * 64))
    monkeypatch.setattr(ab, "arm_env", arm_env)
    monkeypatch.setattr(ab, "pop_vendor_keys", stop)
    a = argparse.Namespace(mode="stub", max_usd=1.0, cap_usd=8.0, k=1, data_through=None, data_store=None, product_root=None,
                           replay_file=None, replay_sha256=None, catalog="c", catalog_sha256="0" * 64, set="s", set_sha256="0" * 64,
                           out=str(tmp_path / "out"), sealed_dir=None, arm="v1", model="m", effort=None, server_flag=given)
    with pytest.raises(_Probe):
        ab.cmd_run(a)
    assert seen["at_arm"][0] is None and seen["at_arm"][1] in (None, "1")   # both popped before the arm ...
    assert seen["at_arm"] == (None, "1" if given else None)                # ... and only the given one set
    assert seen["after"] == want


def test_the_arm_may_never_set_an_allowlisted_flag(tmp_path, monkeypatch):
    monkeypatch.setattr(os, "environ", dict(os.environ))
    monkeypatch.setattr(ab, "product_paths", lambda a: (ab.REPO, __file__))
    monkeypatch.setattr(ab, "load_catalog", lambda *_a: {"production_kinds": []})
    monkeypatch.setattr(ab, "arm_kinds", lambda cat, root: sorted(cat.get("production_kinds") or []))   # batch 8k: this synthetic catalog's kinds
    monkeypatch.setattr(ab, "load_set", lambda *_a: ({"visibility": "public", "items": []}, "0" * 64))
    monkeypatch.setattr(ab, "arm_env", lambda a, c: {"UCT_AGENT_PLAN_REPAIR": "1"})
    a = argparse.Namespace(mode="stub", max_usd=1.0, cap_usd=8.0, k=1, data_through=None, data_store=None, product_root=None,
                           replay_file=None, replay_sha256=None, catalog="c", catalog_sha256="0" * 64, set="s", set_sha256="0" * 64,
                           out=str(tmp_path / "out"), sealed_dir=None, arm="v1", model="m", effort=None, server_flag=[])
    with pytest.raises(ab.Refused, match="arm_env may not set"):
        ab.cmd_run(a)


def test_the_real_arm_env_sets_no_allowlisted_flag():
    a = argparse.Namespace(model="m", arm="v2", effort="high")
    assert not set(ab.arm_env(a, {"production_kinds": ["x"]})) & set(ab.SERVER_FLAG_ALLOW)


# ── telemetry: codes only ────────────────────────────────────────────────────────────────────────────────────────
def test_turn_codes_keeps_codes_only():
    out = {"usage": {"repaired": "server", "repair_cause": ["bad_ref", "Some free text!", 7], "repair_skipped": "no_call",
                     "input_tokens": 99, "reply": "text"},
           "envelope": {"undeclared": True, "unplanned": False, "partial_planned": True, "reply": "a reply with words"}}
    assert ab.turn_codes(out) == {"repaired": "server", "plan_faults": ["bad_ref"], "repair_skipped": "no_call",
                                  "asked_for": ["undeclared", "partial_planned"]}
    assert ab.turn_codes({"usage": {"repaired": "browser"}}) == {"repaired": "client"}
    assert ab.turn_codes({"usage": {}}) == {"repaired": "none"}
    assert ab.turn_codes(None) == {"repaired": "none"}


def test_wrap_run_turn_records_codes_per_item_and_returns_the_turn_unchanged():
    class T:
        @staticmethod
        def run_turn(**kw):
            return {"usage": {"repaired": "server", "plan_fault": ["unknown_ref"]}, "envelope": {"unplanned": True, "reply": "x"}}

    class M:
        def __init__(self):
            self.rec = {}

        def item_rec(self):
            return self.rec
    m = M()
    ab.wrap_run_turn(T, m)
    ab.wrap_run_turn(T, m)                       # idempotent: never double-wrapped
    out = T.run_turn(message="hi")
    assert out["envelope"]["reply"] == "x"
    assert m.rec["server_turns"] == [{"repaired": "server", "plan_faults": ["unknown_ref"], "asked_for": ["unplanned"]}]


def test_the_report_header_names_the_flags():
    text = ab.render({"arm": {"planner": "v1", "model": "m", "mode": "stub"}, "spent_usd": 0, "stopped": None, "notes": [],
                      "server_flags_set": {"UCT_AGENT_PLAN_REPAIR": "1", "UCT_AGENT_ASKED_FOR": "off"}}, [], "0" * 64, False)
    assert "server flags (batch 8e" in text and "UCT_AGENT_ASKED_FOR=off, UCT_AGENT_PLAN_REPAIR=1" in text
