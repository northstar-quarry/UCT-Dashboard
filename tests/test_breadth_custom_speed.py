"""(owner 2026-12-07) "After you click Build metric it should take 1 to 2 seconds … the next screen … should also be
extremely fast." The builder's fast paths: the fast model first (thinking off, the long prompt cached), the strong
model only for a rejected rule, a remembered build, instant inside / outside days, "right now" from the latest
minute only, and the routes off the event loop."""
import json

import pytest

from api.services import breadth_custom as bc
from tests.test_breadth_custom import AT_HIGH, _Client, _frame, _levels


@pytest.fixture(autouse=True)
def _store(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "custom.db"))
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr(bc, "_start_epoch", lambda d, m=5: 0)
    bc.reset()
    yield
    bc.reset()


GOOD = {"measure": "pct", "when": {"cmp": [{"field": "rsi_14"}, "<", {"num": 30}]}}


def _reply(rule, name="Oversold"):
    return {"ok": True, "reason": "", "name": name, "rule": json.dumps(rule)}


def test_the_fast_model_answers_first_with_thinking_off_and_the_prompt_cached():
    client = _Client(_reply(GOOD))
    out = bc.compile_text("% of stocks oversold on RSI", client=client)
    assert out["ok"] and out["source"] == "claude"
    call = client.calls[0]
    assert call["model"] == bc.MODEL and "haiku" in bc.MODEL
    assert call["thinking"] == {"type": "disabled"}
    assert call["system"][0]["cache_control"] == {"type": "ephemeral"}
    assert call["system"][0]["text"] == bc._system()


def test_a_rejected_rule_goes_to_the_strong_model_once():
    client = _Client(_reply({"measure": "x"}), _reply(GOOD))
    out = bc.compile_text("% of stocks oversold on RSI", client=client)
    assert out["ok"]
    assert [c["model"] for c in client.calls] == [bc.MODEL, bc.FIX_MODEL]
    assert "thinking" not in client.calls[1]                     # the strong model keeps its own defaults


def test_the_same_words_are_built_once():
    client = _Client(_reply(GOOD))
    first = bc.compile_text("% of stocks oversold on RSI", client=client)
    again = bc.compile_text("  % of Stocks  oversold on RSI ", client=_Client())       # no reply left: must not ask
    assert again["ok"] and again["source"] == "cache" and again["rule"] == first["rule"]
    assert again["readback"] == first["readback"]
    # another universe, or the member's own lists, are another build
    other = _Client(_reply(GOOD))
    bc.compile_text("% of stocks oversold on RSI", client=other, universe="nyse")
    assert len(other.calls) == 1


def test_a_refusal_is_not_remembered():
    no = {"ok": False, "reason": "News isn't something we can count per stock.", "name": "", "rule": ""}
    bc.compile_text("stocks with good news", client=_Client(no))
    client = _Client(no)
    bc.compile_text("stocks with good news", client=client)
    assert len(client.calls) == 1


@pytest.mark.parametrize("text,name,measure", [
    ("percentage of stocks with an inside day", "Inside day", "pct"),
    ("% of stocks with an inside day", "Inside day", "pct"),
    ("inside day", "Inside day", "count"),
    ("number of stocks making an outside day", "Outside day", "count"),
    ("Outside days today", "Outside day", "count"),
])
def test_inside_and_outside_days_are_built_instantly(text, name, measure):
    out = bc.compile_text(text)                                 # no client, no key: a template
    assert out["ok"] and out["source"] == "template" and out["name"] == name
    assert out["rule"]["measure"] == measure
    inside = name == "Inside day"
    assert out["readback"].endswith(
        "where today's high is below yesterday's high and today's low is above yesterday's low." if inside else
        "where today's high is above yesterday's high and today's low is below yesterday's low.")


@pytest.mark.parametrize("text", ["% of tech stocks with an inside day", "inside day and above the 50-day"])
def test_a_narrowed_inside_day_is_the_models(text):
    assert bc.template(text) is None


def test_right_now_counts_only_the_latest_minute_and_matches_the_line():
    lv = _levels()
    bc.record_frame("2026-12-04", _frame([100.0] * 4, [101.0] * 4), lv, now=1_000)
    bc.record_frame("2026-12-04", _frame([101.0, 101.0, 100.0, 100.0], [101.0] * 4), lv, now=1_060)
    rule = bc.validate(AT_HIGH)
    calls = []
    real = bc.evaluate

    def counting(*a, **k):
        calls.append(1)
        return real(*a, **k)
    bc.evaluate = counting
    try:
        got = bc.now(rule)
    finally:
        bc.evaluate = real
    assert len(calls) == 1                                       # one minute, not the session
    line = bc.path(rule)
    assert got["value"] == line["last"]["value"] and got["t"] == line["last"]["t"] == 1_060
    assert bc.now(rule) == {"session": "2026-12-04", **line["last"]}       # the line's cache answers next time


def test_good_when_does_not_change_what_is_counted():
    rule = bc.validate(AT_HIGH)
    assert bc.rule_key({**rule, "better": "lower"}) == bc.rule_key(rule)
    assert bc.rule_key({**rule, "measure": "pct"}) != bc.rule_key(rule)


def test_the_strong_model_answers_when_the_fast_one_errors():
    class Flaky(_Client):
        def create(self, **kw):
            if kw["model"] == bc.MODEL:
                self.calls.append(kw)
                raise RuntimeError("overloaded")
            return super().create(**kw)
    client = Flaky(_reply(GOOD))
    out = bc.compile_text("% of stocks oversold on RSI", client=client)
    assert out["ok"] and [c["model"] for c in client.calls] == [bc.MODEL, bc.FIX_MODEL]


def test_a_field_no_stock_has_is_no_reading_not_zero():
    """(owner 2026-12-07) RSI<30 said 0 the day the RSI state was not stored: unknown for every stock is no reading."""
    lv = _levels()
    lv.pop("rsi_ag14", None)
    lv.pop("rsi_al14", None)
    bc.record_frame("2026-12-07", _frame([100.0] * 4, [101.0] * 4), lv, now=1_000)
    rsi = bc.validate({"measure": "count", "when": {"cmp": [{"field": "rsi_14"}, "<", {"num": 30}]}})
    assert bc.now(rsi)["value"] is None
    price = bc.validate(AT_HIGH)                                 # a rule on fields it has still counts
    assert bc.now(price)["value"] is not None
