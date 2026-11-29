"""tools/agent_eval_run.py `--items <file>`: restrict a run to listed item ids (Part 2b's two arms).

Fail closed: an unknown id (or a bare key in more than one set) refuses the whole run before anything runs. Without the
flag the selection is byte-identical. The run line prints the selected ids and their count, beside the cap.
No model call, no network, no key: every path here is the dry run / selection; `_run` (the paid path) is stubbed to fail.
"""
from __future__ import annotations

import json

import pytest

from tools import agent_eval_run as r
from tests.test_agent_eval_run import _item  # the existing fixture items (manifest golden capabilities)


@pytest.fixture(autouse=True)
def _whole_catalog_limit(monkeypatch):
    from api.services.uct_agent import turn
    monkeypatch.setattr(turn, "MAX_CAPABILITIES_NL1", 200)


@pytest.fixture()
def no_paid_run(monkeypatch):
    monkeypatch.setattr(r, "_run", lambda *a, **k: pytest.fail("a paid run must never start from these tests"))


ITEMS = [_item(key="a"), _item(key="b"), _item(key="c", set_="dev-nl1-b.json"), _item(key="b", set_="dev-nl1-b.json"),
         _item(key="d", mode="legacy")]


def _ids(sel):
    return [f"{i['key']}@{i['set']}" for i in sel]


def _file(tmp_path, text):
    p = tmp_path / "items.txt"
    p.write_text(text, encoding="utf-8")
    return str(p)


def test_without_items_the_selection_is_byte_identical():
    for mode, sets, keys in [("nl1", None, None), ("nl1", "dev-nl1.json", None), ("nl1", None, "a,b"), ("legacy", None, None)]:
        before = r.select(ITEMS, mode, sets, keys)
        after = r.select(ITEMS, mode, sets, keys, None)
        assert json.dumps(after, sort_keys=True) == json.dumps(before, sort_keys=True)


def test_items_restricts_to_exactly_the_listed_ids_in_captured_order(tmp_path):
    ids = r.read_item_ids(_file(tmp_path, "c@dev-nl1-b.json\n# a comment\n\na\nc@dev-nl1-b.json\n"))
    assert ids == ["c@dev-nl1-b.json", "a"]
    assert _ids(r.select(ITEMS, "nl1", None, None, ids)) == ["a@dev-nl1.json", "c@dev-nl1-b.json"]


def test_unknown_id_fails_closed(tmp_path):
    with pytest.raises(SystemExit, match="unknown in this selection: zz"):
        r.select(ITEMS, "nl1", None, None, ["a", "zz"])
    with pytest.raises(SystemExit, match="unknown in this selection: d"):     # another mode's item is unknown here
        r.select(ITEMS, "nl1", None, None, ["d"])
    with pytest.raises(SystemExit, match="unknown"):                          # filtered out by --sets
        r.select(ITEMS, "nl1", "dev-nl1.json", None, ["c"])


def test_a_bare_key_in_two_sets_fails_closed_and_key_at_set_disambiguates():
    with pytest.raises(SystemExit, match="more than one set"):
        r.select(ITEMS, "nl1", None, None, ["b"])
    assert _ids(r.select(ITEMS, "nl1", None, None, ["b@dev-nl1-b.json"])) == ["b@dev-nl1-b.json"]


def test_an_empty_list_items_with_keys_and_sealed_cases_are_refused(tmp_path):
    with pytest.raises(SystemExit, match="lists no item id"):
        r.read_item_ids(_file(tmp_path, "# nothing\n\n"))
    with pytest.raises(SystemExit, match="use one"):
        r.select(ITEMS, "nl1", None, "a", ["a"])
    sealed = [_item(key="s3-x", set_="sealed-v3.json", split="sealed")]
    with pytest.raises(SystemExit, match="DEV cases only"):
        r.select(sealed, "nl1", None, None, ["s3-x"])


def test_main_unknown_id_exits_non_zero_and_runs_nothing(tmp_path, capsys, no_paid_run):
    p = tmp_path / "bodies.json"
    p.write_text(json.dumps(ITEMS), encoding="utf-8")
    with pytest.raises(SystemExit) as e:
        r.main([str(p), "--model", "claude-haiku-5-5", "--mode", "nl1", "--items", _file(tmp_path, "a\nzz\n"),
                "--out", str(tmp_path / "out.json"), "--run", "--max-usd", "1"])
    assert e.value.code not in (0, None)
    assert "nothing was run" in str(e.value.code)


def test_main_dry_run_prints_the_ids_and_count_and_estimates_only_them(tmp_path, capsys, no_paid_run):
    p = tmp_path / "bodies.json"
    p.write_text(json.dumps(ITEMS), encoding="utf-8")
    assert r.main([str(p), "--model", "claude-haiku-5-5", "--mode", "nl1", "--items", _file(tmp_path, "a\nc@dev-nl1-b.json\n"),
                   "--out", str(tmp_path / "out.json")]) == 0
    out = capsys.readouterr().out
    assert "requests 2 " in out
    assert "items 2: a@dev-nl1.json, c@dev-nl1-b.json" in out
    assert "DRY RUN" in out


def test_items_without_out_is_refused_and_nothing_is_read_or_run(tmp_path, capsys, monkeypatch, no_paid_run):
    """AUDIT 11-29: an --items run always records its ids in a file beside the run id; without --out, refused."""
    monkeypatch.setattr(r, "load_prices", lambda *a, **k: pytest.fail("nothing may be read"))
    monkeypatch.setattr(r, "select", lambda *a, **k: pytest.fail("nothing may be selected"))
    for extra in ([], ["--run", "--max-usd", "1"]):
        assert r.main(["bodies-never-read.json", "--model", "claude-haiku-5-5", "--mode", "nl1",
                       "--items", _file(tmp_path, "a\n"), *extra]) == 2
        assert "--items needs --out" in capsys.readouterr().out


def test_main_without_items_prints_no_items_line(tmp_path, capsys, no_paid_run):
    p = tmp_path / "bodies.json"
    p.write_text(json.dumps(ITEMS), encoding="utf-8")
    assert r.main([str(p), "--model", "claude-haiku-5-5", "--mode", "nl1"]) == 0
    out = capsys.readouterr().out
    assert "requests 4 " in out and "items " not in out


def test_the_run_line_keeps_the_cap_and_adds_the_items(monkeypatch):
    """The paid path's ledger line, built from its own pieces (no ledger, no key): the cap stays, the ids are added."""
    sel = r.select(ITEMS, "nl1", None, None, ["a"])
    assert r.items_line(sel) == "items 1: a@dev-nl1.json"
    import inspect
    src = inspect.getsource(r._run)
    assert 'left of ${led.cap():.2f} (run {run_id})"' in src and "items_line(items)" in src
