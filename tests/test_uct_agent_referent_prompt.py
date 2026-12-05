"""REFERENT RESOLVER family 2 (C:/w/REFERENT-RESOLVER.md rev 2): the server prompt's ONE definition of what a request that
names no chart means — `conversation_memory.subject_charts`, the chart(s) the member's PREVIOUS message changed — and the
"this chart" rule deferring to it (removing the `selected`-only vs `subject_chart` conflict). The browser rail stays the
authority (AUDIT R4): the prompt says UCT checks it again. Text-only checks: no model call."""
from api.services.uct_agent import turn


def _prompt() -> str:
    return turn.system_prompt([])


def test_subject_charts_is_defined_once_for_unnamed_requests():
    p = _prompt()
    assert "`subject_charts`" in p
    assert p.count("`subject_charts` lists the chart ref(s) the member's PREVIOUS message changed") == 1
    # no words at all, or a pronoun / plural pronoun, means exactly those charts — never more, a count that does not match is asked
    assert "or no words at all (\"now log scale\", \"line chart too\")" in p
    assert "never more charts than it lists" in p
    assert "UCT checks this again before anything runs" in p


def test_this_chart_defers_to_subject_charts_when_nothing_is_selected():
    p = _prompt()
    assert "with none selected they mean `subject_charts` when it lists one chart" in p
    # the old unconditional rule (clarify whenever several charts and none selected) is gone
    assert "with several charts and none selected, clarify — for a question about \"this stock\" too." not in p


def test_identification_rule_counts_subject_charts_as_identified():
    p = _prompt()
    assert "\"all of them\", or `subject_charts`), use clarify" in p
