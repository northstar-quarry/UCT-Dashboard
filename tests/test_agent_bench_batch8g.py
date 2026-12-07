"""Runner batch 8g (#4149): the --server-flag allowlist gains UCT_AGENT_CARRYOVER and UCT_AGENT_CHOOSE_LINES (both default
OFF in the product), under batch 8e's rules, pinned for the two new names:
- each is accepted only as NAME=1; any other value or spelling is refused (parser exit 2);
- an inherited value is popped before the arm and never seen by a child process unless given; a given one is, and the other
  allowlisted flags stay off;
- the manifest record (`server_flags_set`) names every allowlisted flag, "1" or "off";
- the arm itself never sets either.
Nothing here reaches a model, a key or the ledger."""
import argparse
import os
import subprocess
import sys

import pytest

from tools import agent_bench as ab

NEW = ("UCT_AGENT_CARRYOVER", "UCT_AGENT_CHOOSE_LINES")
PROBE = "import os; print(os.environ.get('UCT_AGENT_CARRYOVER'), os.environ.get('UCT_AGENT_CHOOSE_LINES'))"


def test_the_allowlist_holds_8e_then_the_two():
    # batch 8i appends more after these (tests/test_agent_bench_batch8i.py pins the whole tuple)
    assert ab.SERVER_FLAG_ALLOW[:4] == ("UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_ASKED_FOR", *NEW)


@pytest.mark.parametrize("name", NEW)
def test_each_new_flag_is_accepted_only_as_name_1(name):
    assert ab.server_flag(f"{name}=1") == name
    for bad in (f"{name}=0", f"{name}=true", f"{name}=on", name, f"{name.lower()}=1", f"{name}=1 "):
        with pytest.raises(argparse.ArgumentTypeError):
            ab.server_flag(bad)


@pytest.mark.parametrize("name", NEW)
def test_the_real_parser_accepts_each_new_flag_and_refuses_its_bad_value(name):
    with pytest.raises(SystemExit) as e:
        ab.main(["run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "unused",
                 "--server-flag", f"{name}=0"])
    assert e.value.code == 2


def _env_inheriting_both():
    env = {k: v for k, v in os.environ.items() if k in ("SYSTEMROOT", "PATH", "TEMP", "TMP")}
    for k in ab.SERVER_FLAG_ALLOW:
        env[k] = "1"                              # every allowlisted flag inherited from the owner's terminal
    return env


def _child_sees(env):
    return subprocess.run([sys.executable, "-I", "-c", PROBE], env=env, capture_output=True, text=True, check=True).stdout.split()


def test_inherited_new_flags_are_popped_and_unseen_by_the_child_when_not_given():
    env = _env_inheriting_both()
    got = ab.apply_server_flags(env, [])
    assert got == {k: "off" for k in ab.SERVER_FLAG_ALLOW}
    assert _child_sees(env) == ["None", "None"]


@pytest.mark.parametrize("given, want", [(["UCT_AGENT_CARRYOVER"], ["1", "None"]), (["UCT_AGENT_CHOOSE_LINES"], ["None", "1"]),
                                         (list(NEW), ["1", "1"])])
def test_a_given_new_flag_is_seen_by_the_child_and_every_other_stays_off(given, want):
    env = _env_inheriting_both()
    got = ab.apply_server_flags(env, given)
    assert got == {k: ("1" if k in given else "off") for k in ab.SERVER_FLAG_ALLOW}
    assert _child_sees(env) == want
    assert env.get("UCT_AGENT_PLAN_REPAIR") is None and env.get("UCT_AGENT_ASKED_FOR") is None


def test_the_real_arm_env_sets_neither_new_flag():
    for arm in ("v1", "v2"):
        a = argparse.Namespace(model="m", arm=arm, effort=None)
        assert not set(ab.arm_env(a, {"production_kinds": ["x"]})) & set(NEW)
