"""tools/agent_scan_eval.py: the held-out scanning eval's gates, with no model call and no network.

The set is refused unless its sha256 is the pinned one and every item follows the schema; before every model call the
run's own cap and the cumulative $8 ledger are checked in code (and the ledger's reservation is the second guard); the
stub never writes the ledger; the key never reaches an output; decimals in what the model or panel said are masked."""
from __future__ import annotations

import json
import os
import threading
import types

import pytest

from tools import agent_eval_ledger as L
from tools import agent_scan_eval as S

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIX = os.path.join(ROOT, "tools", "agent_scan_eval_fixture.json")
MODEL = "claude-haiku-4-5"
KW = {"model": MODEL, "max_tokens": 2048, "system": [{"type": "text", "text": "x" * 20000}],
      "messages": [{"role": "user", "content": "zq"}], "output_config": {"format": {"type": "json_schema", "schema": {}}}}


@pytest.fixture
def led(tmp_path, monkeypatch):
    path = str(tmp_path / "ledger.db")
    monkeypatch.setenv(L.LEDGER_ENV, path)
    (tmp_path / L.CAP_FILE_NAME).write_text(json.dumps({"cap_usd": 8.0}), encoding="utf-8")
    return L.Ledger(path)


def _resp(inp=1000, out=50, read=0, write=0):
    return types.SimpleNamespace(usage=types.SimpleNamespace(input_tokens=inp, output_tokens=out, cache_read_input_tokens=read,
                                                             cache_creation_input_tokens=write), content=[], stop_reason="end_turn")


def _rows(led_):
    return led_.rows(1000)


def _run(led_, max_usd=1.0, created=None):
    """A real-mode Run without preflight's key and model lookup: the fake client records every call."""
    from api.services.uct_agent import turn
    created = created if created is not None else []
    r = object.__new__(S.Run)
    r.a = types.SimpleNamespace(max_usd=max_usd, run=True)
    r.turn, r.ledger, r.model = turn, L, MODEL
    r.items, r.run_id, r.spent, r.calls, r.stopped, r.per_item = {}, "scan-test", 0.0, 0, None, {}
    r.lock, r.key_fp, r.led = threading.Lock(), "abcd1234", led_
    r.client = types.SimpleNamespace(messages=types.SimpleNamespace(create=lambda **kw: created.append(kw) or _resp()))
    r.total_left_at_start = led_.remaining()
    return r, created


def _write_set(tmp_path, items):
    p = tmp_path / "set.json"
    p.write_text(json.dumps({"items": items}), encoding="utf-8")
    return str(p), S.sha256_file(str(p))


GOOD = {"id": "a1", "request": "zq", "board_setup": {"board": "SCAN"}, "expected_class": "tool", "wrong_if": "zq"}


# ── the set: its pinned hash, then the schema ────────────────────────────────────────────────────
def test_the_set_loads_only_under_its_pinned_sha256(tmp_path):
    sha = S.sha256_file(FIX)
    items, got = S.load_set(FIX, sha)
    assert got == sha and len(items) == 5
    with pytest.raises(S.Refused, match="not the pinned"):
        S.load_set(FIX, "0" * 64)
    p = tmp_path / "s.json"
    p.write_bytes(open(FIX, "rb").read() + b" ")                  # one byte more: a different file
    with pytest.raises(S.Refused, match="not the pinned"):
        S.load_set(str(p), sha)


@pytest.mark.parametrize("change, says", [
    ({"expected_class": "maybe"}, "expected_class"),
    ({"wrong_if": " "}, "wrong_if"),
    ({"board_setup": {"board": "MOON"}}, "board_setup.board"),
    ({"board_setup": {"board": "SCAN", "extra": 1}}, "unknown fields"),
    ({"request": ["a", "b", "c", "d", "e"]}, "request"),
    ({"request": "z" * 401}, "request"),
    ({"expected_actions": ["run it"]}, "expected_actions"),
    ({"secret_hint": "x"}, "unknown fields"),
    ({"board_setup": {"board": "SCAN", "saved_screens": [{"name": "A", "filters": [{"key": "price", "op": "near"}]}]}}, "saved-screen filter"),
])
def test_every_item_must_follow_the_schema(tmp_path, change, says):
    path, sha = _write_set(tmp_path, [{**GOOD, **change}])
    with pytest.raises(S.Refused, match=says):
        S.load_set(path, sha)


def test_a_duplicate_id_and_a_missing_field_are_refused_and_the_message_never_quotes_a_request(tmp_path):
    path, sha = _write_set(tmp_path, [GOOD, {**GOOD, "request": "zq secret words"}])
    with pytest.raises(S.Refused) as e:
        S.load_set(path, sha)
    assert "duplicate" in str(e.value) and "secret words" not in str(e.value)
    bad = dict(GOOD)
    del bad["wrong_if"]
    path, sha = _write_set(tmp_path, [bad])
    with pytest.raises(S.Refused, match="missing wrong_if"):
        S.load_set(path, sha)


# ── spend: the run cap and the TOTAL cap, before every call ──────────────────────────────────────
def test_a_call_within_both_caps_is_reserved_called_and_settled_on_the_ledger(led):
    run, created = _run(led)
    rec = []
    run.caller_for("a1", rec, lambda kw: None)(**KW)
    assert len(created) == 1
    rows = _rows(led)
    assert len(rows) == 1 and rows[0]["tool"] == "agent_scan_eval" and rows[0]["status"] == "settled"
    assert rows[0]["key_fp"] == "abcd1234"
    assert run.spent == pytest.approx(L.cost_usd(MODEL, input=1000, output=50))
    assert rec[0]["usd"] == pytest.approx(run.spent, abs=1e-5) and rec[0]["worst_usd"] == pytest.approx(L.worst_case_usd(KW), abs=1e-5)


def test_the_run_cap_stops_before_the_call_and_nothing_is_reserved(led):
    worst = L.worst_case_usd(KW)
    run, created = _run(led, max_usd=worst * 0.9)
    with pytest.raises(S.Stop, match="run cap"):
        run.caller_for("a1", [], lambda kw: None)(**KW)
    assert created == [] and _rows(led) == []
    with pytest.raises(S.Stop):                                    # the stop is sticky: nothing more is sent
        run.caller_for("a2", [], lambda kw: None)(**KW)
    assert created == []


def test_the_total_cap_counts_earlier_spend_and_stops_before_the_call(led):
    worst = L.worst_case_usd(KW)
    earlier = led.reserve("earlier-eval", 8.0 - worst / 2)         # earlier paid evals: less than one worst case left
    led.settle(earlier, 8.0 - worst / 2)
    run, created = _run(led, max_usd=1.0)
    with pytest.raises(S.Stop, match="total cap"):
        run.caller_for("a1", [], lambda kw: None)(**KW)
    assert created == [] and len(_rows(led)) == 1                  # no new reservation


def test_the_ledger_reservation_is_the_second_guard(led, monkeypatch):
    """If this tool's own check were wrong, the ledger's one-transaction reservation still refuses: a stop, no call."""
    worst = L.worst_case_usd(KW)
    e = led.reserve("earlier-eval", 8.0 - worst / 2)
    led.settle(e, 8.0 - worst / 2)
    run, created = _run(led)
    monkeypatch.setattr(run, "total_left", lambda: 100.0)          # MUTATION: the tool's own total check blinded
    with pytest.raises(S.Stop, match="ledger refused"):
        run.caller_for("a1", [], lambda kw: None)(**KW)
    assert created == [] and len(_rows(led)) == 1


def test_the_stub_prices_the_measured_request_and_never_writes_the_ledger(led):
    run, _ = _run(led)
    run.led, run.client, run.a.run = None, None, False
    run.stub = S.StubModel(MODEL)
    run.total_left_at_start = 5.0
    rec = []
    run.caller_for("a1", rec, lambda kw: None)(**KW)
    run.caller_for("a1", rec, lambda kw: None)(**KW)
    assert _rows(led) == []
    first, second = rec
    assert first["request_bytes"] == L.request_bytes(KW) and first["system_bytes"] == 20000
    assert first["cache_write"] == 20000 // 3 + 1 and second["cache_read"] == first["cache_write"]   # the cache, simulated
    assert second["usd"] < first["usd"] and run.spent == pytest.approx(first["usd"] + second["usd"], abs=1e-5)
    run.total_left_at_start = run.spent + L.worst_case_usd(KW) / 2   # --assume-remaining: the total stop, shown free
    with pytest.raises(S.Stop, match="total cap"):
        run.caller_for("a1", rec, lambda kw: None)(**KW)


# ── values and the key ───────────────────────────────────────────────────────────────────────────
def test_decimals_in_what_the_model_or_panel_said_are_masked_but_the_tools_own_counts_are_not():
    row = {"id": "a1", "request": "price under 12.5", "observed": {"class": "tool"},
           "turns": [{"turn": 1, "panel_ms": 900, "shown": "T01 at 12.75, up 3.2%", "exchanges": [{"envelope": {"ops": [{"args": {"min": 4.5}}]}}],
                      "calls": [{"usd": 0.0123, "input": 10}]}]}
    m = S.mask_row(row)
    assert m["request"] == "price under #.#" and m["turns"][0]["shown"] == "T01 at #.#, up #.#%"
    assert m["turns"][0]["exchanges"][0]["envelope"]["ops"][0]["args"]["min"] == "#.#"
    assert m["turns"][0]["calls"][0]["usd"] == 0.0123 and m["turns"][0]["panel_ms"] == 900


def test_an_output_holding_the_key_is_removed(tmp_path, monkeypatch):
    monkeypatch.setenv(L.EVAL_KEY_ENV, "sk-ant-zq-test-key")
    (tmp_path / "ok.json").write_text("{}", encoding="utf-8")
    (tmp_path / "leak.log").write_text("x sk-ant-zq-test-key y", encoding="utf-8")
    S.no_key_in_outputs(str(tmp_path))
    assert sorted(os.listdir(tmp_path)) == ["ok.json"]


def test_RAIL_the_vitest_child_never_gets_either_key():
    src = open(S.__file__, encoding="utf-8").read()
    assert "if k not in (ledger.EVAL_KEY_ENV, ledger.PROD_KEY_ENV)}" in src
    assert "print(key" not in src and "print(os.environ" not in src


# ── the command line refuses before anything is sent ─────────────────────────────────────────────
def _argv(tmp_path, **over):
    a = {"--set": FIX, "--set-sha256": S.sha256_file(FIX), "--harness-sha256": S.sha256_file(S.SELF),
         "--test-sha256": S.sha256_file(S.TEST_FILE), "--max-usd": "1.00", "--out": str(tmp_path / "out")}
    a.update(over)
    return [x for k, v in a.items() for x in (k, v)]


@pytest.mark.parametrize("over, extra, says", [
    ({"--harness-sha256": "1" * 64}, ["--stub"], "this harness"),
    ({"--test-sha256": "1" * 64}, ["--stub"], "the panel test"),
    ({"--set-sha256": "1" * 64}, ["--stub"], "not the pinned"),
    ({"--max-usd": "8.01"}, ["--stub"], "at most the \\$8 total"),
    ({}, ["--run", "--assume-remaining", "1"], "for --stub only"),
])
def test_the_command_refuses_before_any_call(tmp_path, capsys, over, extra, says):
    assert S.main(_argv(tmp_path, **over) + extra) == 2
    out = capsys.readouterr().out
    assert "REFUSED" in out
    import re
    assert re.search(says, out)
    assert not (tmp_path / "out").exists()
