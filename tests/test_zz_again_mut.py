"""THROWAWAY (never merged): every new test of the one commit under this one is shown able to fail. A mutated copy of a module
lies in a folder of its own in front of api/services, for a pytest of its own; nothing in the tree changes."""
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
T = {k: f"tests/test_ffseed_{k}.py" for k in ("eth", "eth_older", "lake_rows")}
E, O, L, F = "ffseed_eth.py", "ffseed_eth_older.py", "ffseed_lake_rows.py", "ffseed.py"
BUILT, SPENT, RECORD, LESS, ONLY, OFF, BACK, MOVED, AFTER = (
    "test_behind_the_end_of_the_named_read_the_ext_packs_alone_are_built_once_more",
    "test_a_request_is_spent_on_the_volume_before_the_work_and_works_once", "test_without_a_record_of_it_nothing_is_built",
    "test_packs_with_less_than_devices_hold_are_not_published",
    "test_only_on_a_day_without_a_session_beside_the_last_ones_ext_packs_and_with_room", "test_off_nothing_is_read",
    "test_back_names_the_ext_packs_again_that_the_manifest_came_with", "test_a_manifest_that_moved_on_while_they_were_built_stays",
    "test_the_build_after_it_is_made_and_prunes_as_without_it")
J2, J2B, P6B, F8C, F10, F10B, F10C, S4, T4B = "test_J2_", "test_J2b_", "test_P6b_", "test_F8c_", "test_F10_", "test_F10b_", "test_F10c_", "test_S4_", "test_T4b_"
NEW = (BUILT, SPENT, RECORD, LESS, ONLY, OFF, BACK, MOVED, AFTER, J2, J2B, P6B, F8C, F10, F10B, F10C, S4, T4B)
#: {name: (module, its text, what stands there instead, the tests that must fail)}
M = {
    "L1 the first bar is the seam for every page": (L, "if b.get(\"t\") in beside), None) if past_first else answer[0]", "if b.get(\"t\") in beside), None) if False else answer[0]", [J2B, P6B]),
    "L2 the looser rule for the regular copies too": (L, "past_first: bool = False)", "past_first: bool = True)", [J2, J2B]),
    "L3 a seam off scale": (L, "    seam = beside.get(first[\"t\"]) if first else None\n", "    seam = beside.get(first[\"t\"]) if first else None\n    if past_first and seam is not None:\n        return None\n", [J2B]),
    "O1 the older pages keep the strict rule": (O, "join_fault(raw, got, past_first=True)", "join_fault(raw, got)", [P6B]),
    "O2 short is settled": (O, "\"lake_unread\", \"short\"})", "\"lake_unread\"})", [F10, F10B, F10C]),
    "O3 nothing asked once more": (O, "            short = store.ask_short(s.raw)\n", "            short = 0\n", [F10, F10B, F10C]),
    "O4 whole pages too": (O, "FROM page WHERE whole = 0\")", "FROM page\")", [F10]),
    "O5 long pages too": (O, "[\"bars\"] < lo.COVER_ROWS]", "[\"bars\"] < 10 ** 9]", [F10]),
    "O6 marked at every start": (O, "        if self.meta(\"short\") == pass_:\n", "        if False:\n", [F10C]),
    "O7 an end that is not noted": (O, "    if not (_state().get(start) or {}).get(\"done\"):\n", "    if False:\n", [T4B]),
    "O8 beside a pass that goes on": (O, " or os.path.exists(path_of(session) + \".part\"):", ":", [T4B]),
    "O9 a pass that was stopped": (O, "stopped before its end: {why}\" if why else None", "stopped before its end: {why}\" if False else None", [T4B]),
    "O10 asked twice in one pass": (O, "if p != pass_ and why in UNSETTLED}", "if why in UNSETTLED}", [F10C]),
    "O11 a dry run's pages": (O, "    if mode() != \"on\":\n        return f\"{ENV} is not 1\"\n", "", [T4B]),
    "E1 not spent before the work": (E, "            _again_spend({\"spent\": raw, \"build\"", "            _again_spend({\"spent\": \"\", \"build\"", [SPENT]),
    "E2 more than once": (E, "        if st.get(\"spent\") == raw:\n", "        if False:\n", [SPENT, BACK]),
    "E3 under the held id": (E, "    bid = again or m[\"build\"]\n", "    bid = m[\"build\"]\n", [BUILT]),
    "E4 fewer symbols": (E, "{**x, \"cut\": True} if again else x)", "x)", [LESS]),
    "E5 whatever came of it": (E, "            if set(ext) != set(before) or any(e.get(\"build\") != bid for e in ext.values()):\n", "            if False:\n", [LESS]),
    "E6 on a session's day": (E, "    if ffseed.is_trading_day(day.date()):\n        return \"a session today\"\n", "", [ONLY]),
    "E7 near the next session": (E, "ffseed_intraday.gap_end(asof) - _wall() < ext_room_s():\n        why =", "False:\n        why =", [ONLY]),
    "E8 without ext packs": (E, " or not held.get(\"ext\"):\n        return f\"no ext", ":\n        return f\"no ext", [ONLY]),
    "E9 beside an older session's": (E, " or str(held.get(\"asof\") or \"\") != asof.isoformat() or not held.get(\"ext\"):", " or not held.get(\"ext\"):", [ONLY]),
    "E10 back to another build's": (E, " and st.get(\"build\") == held[\"build\"] else \"no ext packs", " else \"no ext packs", [BACK]),
    "E11 back to the last ones": (E, "            first = st[\"ext\"] if st.get(\"build\") == held[\"build\"] and st.get(\"ext\") else before\n", "            first = before\n", [BACK]),
    "E12 over another manifest": (E, "        if not at or (at.get(\"build\"), at.get(\"ext\")) != (held[\"build\"], before):\n", "        if not at:\n", [MOVED]),
    "E13 they take a whole build's place": (E, "    gone = [b for b in sorted(keys, reverse=True) if whole[KEEP - 1:] and b < whole[KEEP - 1] and b not in stay]\n", "    gone = [b for b in sorted(keys, reverse=True)[KEEP:] if b not in stay]\n", [AFTER]),
    "E14 an unreadable record": (E, "    except FileNotFoundError:\n        return {}\n\n\ndef _again_spend", "    except Exception:\n        return {}\n\n\ndef _again_spend", [RECORD]),
    "E15 with the ext packs off": (E, "    if raw in (\"\", \"0\") or not ext_enabled():\n", "    if raw in (\"\", \"0\"):\n", [OFF]),
    "E16 off reads the manifest": (E, "    if raw in (\"\", \"0\") or not ext_enabled():\n", "    if not ext_enabled():\n", [OFF]),
    "E17 said every turn": (E, "            if (raw, why) not in _again_said:\n", "            if True:\n", [BUILT]),
    "E18 before the read has ended": (E, "ffseed_intraday.cannot_run(asof, now.timestamp()) or ffseed_eth_older.read_ended(what, asof)\n", "ffseed_intraday.cannot_run(asof, now.timestamp())\n", [BUILT, ONLY]),
    "E19 not written, and built": (E, "    os.replace(tmp, _again_path())\n", "", [SPENT]),
    "F1 the loop never asks": (F, "        _pinned(ffseed_eth.run_ext_again)", "        # _pinned(ffseed_eth.run_ext_again)", [S4]),
}


def _pytest(d: Path, files, k=None, edit=None):
    (d / "over").mkdir(parents=True)
    (d / "data").mkdir()
    if edit:
        module, a, b = edit
        text = (ROOT / "api/services" / module).read_text(encoding="utf-8")
        assert text.count(a) == 1, (module, a, text.count(a))
        (d / "over" / module).write_text(text.replace(a, b), encoding="utf-8", newline="\n")
    (d / "overplug.py").write_text("import os, api.services\napi.services.__path__.insert(0, os.environ['OVER'])\n")
    env = {**{k: v for k, v in os.environ.items() if not k.startswith("PYTEST")}, "OVER": str(d / "over"), "DATA_DIR": str(d / "data"),
           "PYTHONPATH": os.pathsep.join((str(ROOT), str(d))), "PYTHONDONTWRITEBYTECODE": "1"}
    r = subprocess.run([sys.executable, "-m", "pytest", "-p", "overplug", "-p", "no:cacheprovider", "-q", "--no-header", "--tb=line", "-rf",
                        f"--basetemp={d / 't'}", *files, *(["-k", k] if k else [])], cwd=ROOT, env=env, capture_output=True, text=True, timeout=1500)
    return r.returncode, set(re.findall(r"FAILED \S+?::(test_\w+)", r.stdout)), r.stdout[-3000:] + r.stderr[-1500:]


@pytest.fixture(scope="module")
def runs(tmp_path_factory):
    top, k = tmp_path_factory.mktemp("mut"), " or ".join(NEW)
    with ThreadPoolExecutor(4) as pool:
        out = {f: pool.submit(_pytest, top / f"alone{i}", [f]) for i, f in enumerate(T.values())}
        out["none"] = pool.submit(_pytest, top / "none", list(T.values()), k)
        out.update({n: pool.submit(_pytest, top / f"m{i}", list(T.values()), k, v[:3]) for i, (n, v) in enumerate(M.items())})
        return {n: f.result() for n, f in out.items()}


@pytest.mark.parametrize("name", [*T.values(), "none"])
def test_as_committed_each_file_alone_and_the_new_tests_are_green(runs, name):
    code, failed, text = runs[name]
    print("AGAIN-MUT", name, code, text.strip().splitlines()[-1][:200])
    assert code == 0 and not failed, text


@pytest.mark.parametrize("name", list(M))
def test_the_new_tests_notice(runs, name):
    code, failed, text = runs[name]
    assert code == 1, text
    for want in M[name][3]:
        assert any(t.startswith(want) for t in failed), (name, want, sorted(failed), text)
