"""(2026-12-31) THE MANUAL ENTRIES A REVIEW IS GIVEN (`door_review_manual`): the contract's own words about what one program uses."""
from __future__ import annotations

from types import SimpleNamespace

from api.services import door_review as rv
from api.services import door_review_manual as rm


def _program(body, outputs="a: { type: 'line', label: 'A', barColor: true }"):
    return ("indicator({ name: 'P', pane: 'price', data: ['EV-FRL-D0'],\n  outputs: { " + outputs + " },\n  compute(bar) {\n"
            "    // bar.ta.fvg is only named in this comment\n    " + body + "\n  } })")


def test_a_helper_an_option_and_a_data_code_each_bring_their_own_entry():
    got = rm.excerpt(_program("const s = bar.ta.swings(4, 3); const d = bar.data('EV-FRL-D0'); return { a: { value: d, color: '#fff' } }"))
    assert "newest first" in got                       # which way round the swings come: what a live review guessed wrong
    assert "**Colour by bar**" in got and "`EV-FRL-D0`: " in got and "earnings report" in got
    assert "fvg" not in rm.names_of(_program("return { a: 1 }"))


def test_an_entry_that_opens_with_the_name_wins_over_one_that_mentions_it():
    for name, opens in (("past", "- `bar.past("), ("session", "- `bar.session`"), ("line", "- `bar.line("), ("highestbars", "| `highestbars(")):
        assert rm._about(name).startswith(opens), (name, rm._about(name)[:90])


def test_the_excerpt_is_short_keeps_whole_entries_and_is_empty_for_nothing():
    got = rm.excerpt(_program("; ".join(f"bar.{n}('a')" for n in ("label", "line", "box", "table", "past", "set", "alert", "symbol", "timeframe", "inSession", "fmt", "remove"))))
    assert 0 < len(got) <= rm.MAX_CHARS and all(line[:1] in "-|…0123456789" or len(line) > 30 for line in got.splitlines())
    assert rm.excerpt("") == "" and rm.excerpt(None) == "" and rm.excerpt("close = 1") == ""


def test_the_review_is_shown_the_entries_of_a_javascript_program_and_told_to_take_them_as_the_truth(monkeypatch):
    from api.services import script_reply
    seen = []
    monkeypatch.setenv(rv.ENV, "on")
    monkeypatch.setattr(script_reply, "_reply_call", lambda system, messages, key, **k: seen.append((system, messages[0]["content"]))
                        or {"reply": '{"faults": []}', "usd": 0.0, "input": 0, "output": 0})
    for lane in ("js", "pine"):
        rv.review("swings", _program("return { a: bar.ta.swings(2)[0].price }"), "r", SimpleNamespace(ran=False), turns=None, prior_source=None,
                  chart=None, user_id="u", market_date="2026-12-31", cap_usd=1.0, calls=[], trace={}, lane=lane)
    assert "newest first" in seen[0][1] and "<manual>" not in seen[1][1]
    assert "never paints the price candles" in seen[0][0] and "rests on a guess about a tool" in seen[0][0]
