""""ONE OF UCT'S OWN INDICATORS" IS SAID ONLY OF ONE (hidden set H34, 2026-11-30).

A Create Indicator read-back said "Dollar Volume is one of UCT's own indicators". Every held name with a ``built_in``
was called UCT's own, whatever it was: Dollar Volume, ATR Bands and Session VWAP are standard indicators built into
the charts. The claim is now DERIVED from the native registry (``builtInNames.json``'s ``uctOwn``, generated from the
running registry: computed by UCT's server from UCT's data), and fails CLOSED: an unreadable registry calls nothing
UCT's own.
"""
from __future__ import annotations

import pytest

from api.services import named_indicators as ni

OWN_SAYINGS = ("one of UCT's own indicators", "are UCT's own indicators", "UCT has its own")


def _said(e) -> list:
    out = [ni.built_in_answer(e), ni.way_forward(e)]
    if ni.built_in(e) is not None:
        out.append(ni.their_number("IBD's " + e["name"], e, True) or "")
    return out


def test_dollar_volume_is_never_called_uct_s_own():
    e = ni.entry("builtin_dollar_volume")
    assert not ni.uct_own("dollarVolume")
    for s in _said(e):
        assert not any(w in s for w in OWN_SAYINGS), s
    assert ni.built_in_answer(e).startswith("Dollar Volume is an indicator built into UCT's charts: ")


def test_each_built_in_is_called_uct_s_own_exactly_when_the_registry_says_so():
    rows = ni.registry_rows()
    assert len(rows) > 40 and sum(1 for r in rows.values() if r.get("uctOwn")) == 6     # the RS family
    for e in ni.built_ins():
        b = ni.built_in(e)
        mine = rows[b["indicator"]]["uctOwn"] is True
        answer = ni.built_in_answer(e)
        assert ("one of UCT's own indicators" in answer) == mine, (e["id"], answer)
        assert ("built into UCT's charts" in answer) == (not mine), (e["id"], answer)


def test_the_note_on_the_members_own_version_says_it_by_the_registry():
    from api.services import definition_conversation as conv
    patch = {"ops": [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "num", "value": 1}}]}]}
    text = conv.own_words_notes(patch, [ni.entry("builtin_dollar_volume")])[0]["text"]
    assert text.endswith("Dollar Volume is built into UCT's charts, in the Indicators list.")
    assert "UCT's own" not in text


def test_the_claim_follows_the_registry_not_a_list_here(monkeypatch):
    rows = {k: dict(v) for k, v in ni.registry_rows().items()}
    rows["dollarVolume"]["uctOwn"] = True                      # the registry moved: the sentence follows it
    monkeypatch.setattr(ni, "registry_rows", lambda: rows)
    assert ni.built_in_answer(ni.entry("builtin_dollar_volume")).startswith(
        "Dollar Volume is one of UCT's own indicators: ")


def test_an_unreadable_registry_calls_nothing_uct_s_own(monkeypatch, tmp_path):
    monkeypatch.setattr(ni, "BUILT_IN_NAMES_PATH", tmp_path / "missing.json")
    ni.registry_rows.cache_clear()
    try:
        for e in ni.built_ins():
            for s in _said(e):
                assert not any(w in s for w in OWN_SAYINGS), (e["id"], s)
    finally:
        ni.registry_rows.cache_clear()


@pytest.mark.parametrize("entry_id", ["rs_rating", "rs_phases", "mansfield_relative_strength"])
def test_uct_s_own_are_still_said_as_uct_s_own(entry_id):
    assert "one of UCT's own indicators" in ni.built_in_answer(ni.entry(entry_id))
