"""Runner batch 8i: the --server-flag allowlist gains tonight's default-OFF product flags, under batch 8e's rules, pinned for
the five new names:
  UCT_AGENT_PARTIAL_BATCH (#4159), UCT_AGENT_PARTIAL_REPAIR (#4161), UCT_AGENT_RESEARCH_BOUNDS (#4163),
  UCT_AGENT_GUIDE_CATALOG (#4165), UCT_AGENT_REFERENT_PROMPT (#4166).
(UCT_AGENT_ASKED_FOR was already allowlisted in 8e. UCT_AGENT_KIND_LABELS has no PR yet: not allowlisted, so refused.)
- each is accepted only as NAME=1; any other value or spelling is refused (parser exit 2);
- an inherited value is popped before the arm and never seen by a child process unless given; a given one is, and every
  other allowlisted flag stays off;
- the manifest record names every allowlisted flag, "1" or "off"; the arm itself never sets one.
Nothing here reaches a model, a key or the ledger."""
import argparse
import os
import subprocess
import sys

import pytest

from tools import agent_bench as ab

NEW = ("UCT_AGENT_PARTIAL_BATCH", "UCT_AGENT_PARTIAL_REPAIR", "UCT_AGENT_RESEARCH_BOUNDS", "UCT_AGENT_GUIDE_CATALOG",
       "UCT_AGENT_REFERENT_PROMPT")
PROBE = "import os,sys; print(' '.join(str(os.environ.get(k)) for k in sys.argv[1:]))"


def test_the_allowlist_is_exactly_8g_plus_the_five():
    assert ab.SERVER_FLAG_ALLOW == ("UCT_AGENT_PLAN_REPAIR", "UCT_AGENT_ASKED_FOR", "UCT_AGENT_CARRYOVER",
                                    "UCT_AGENT_CHOOSE_LINES", *NEW)


def test_a_flag_with_no_pr_is_not_allowlisted():
    with pytest.raises(argparse.ArgumentTypeError):
        ab.server_flag("UCT_AGENT_KIND_LABELS=1")


@pytest.mark.parametrize("name", NEW)
def test_each_new_flag_is_accepted_only_as_name_1(name):
    assert ab.server_flag(f"{name}=1") == name
    for bad in (f"{name}=0", f"{name}=true", f"{name}=on", name, f"{name.lower()}=1", f"{name}=1 "):
        with pytest.raises(argparse.ArgumentTypeError):
            ab.server_flag(bad)


@pytest.mark.parametrize("name", NEW)
def test_the_real_parser_refuses_a_bad_value_for_each(name):
    with pytest.raises(SystemExit) as e:
        ab.main(["run", "--set", "x.json", "--set-sha256", "0" * 64, "--mode", "stub", "--out", "unused",
                 "--server-flag", f"{name}=0"])
    assert e.value.code == 2


def _env_inheriting_all():
    env = {k: v for k, v in os.environ.items() if k in ("SYSTEMROOT", "PATH", "TEMP", "TMP")}
    for k in ab.SERVER_FLAG_ALLOW:
        env[k] = "1"                              # every allowlisted flag inherited from the owner's terminal
    return env


def _child_sees(env):
    out = subprocess.run([sys.executable, "-I", "-c", PROBE, *NEW], env=env, capture_output=True, text=True, check=True).stdout
    return out.split()


def test_inherited_new_flags_are_popped_and_unseen_by_the_child_when_not_given():
    env = _env_inheriting_all()
    got = ab.apply_server_flags(env, [])
    assert got == {k: "off" for k in ab.SERVER_FLAG_ALLOW}
    assert _child_sees(env) == ["None"] * len(NEW)


@pytest.mark.parametrize("name", NEW)
def test_a_given_new_flag_is_seen_by_the_child_and_every_other_stays_off(name):
    env = _env_inheriting_all()
    got = ab.apply_server_flags(env, [name])
    assert got == {k: ("1" if k == name else "off") for k in ab.SERVER_FLAG_ALLOW}
    assert _child_sees(env) == [("1" if k == name else "None") for k in NEW]
    assert all(env.get(k) is None for k in ab.SERVER_FLAG_ALLOW if k != name)


def test_the_real_arm_env_sets_none_of_the_new_flags():
    for arm in ("v1", "v2"):
        a = argparse.Namespace(model="m", arm=arm, effort=None)
        assert not set(ab.arm_env(a, {"production_kinds": ["x"]})) & set(NEW)
