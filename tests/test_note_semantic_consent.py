"""A Notebook search is embedded at OpenAI only for a member who said yes to AI features.

The Privacy Policy (section 3): "Nothing you type, say, upload or store is sent to Anthropic, OpenAI or
Perplexity until you say yes." The indexing sweep already asked (`ai_consent.filter_consented`); the QUERY
half did not, so a member who had declined still had every 3+ word Notebook search sent for embedding
(found 2026-12-21, the store data-disclosure audit). `GET /api/j2/notes` cannot be refused by the consent
middleware (it must keep answering the lexical list), so `note_semantic.append_meaning_hits` asks itself.

Mutation proof: delete the `has_consent` check -> test_no_yes_on_file_means_no_vendor_call is RED.
"""
from __future__ import annotations

import pytest

from api.services import ai_consent
from api.services.journal_two import note_semantic as ns

ROWS = [{"id": "n1"}]
Q = "why did semis lead the bounce"


@pytest.fixture
def armed(monkeypatch):
    """Every earlier refusal passes, and the vendor half is a spy: only the consent answer is left."""
    calls: list[tuple] = []
    monkeypatch.setattr(ns, "semantic_enabled", lambda: True)
    monkeypatch.setattr(ns, "meaning_paused", lambda: False)
    assert ns.query_shape(Q) == ns.SEMANTIC, "CONTROL: the query must be one meaning search would embed"

    def spy(user_id, q, rows, room, conn):
        calls.append((user_id, q))
        return [{"id": "n2", "matchKind": "meaning"}]

    monkeypatch.setattr(ns, "_meaning_rows", spy)
    return calls


def _search(user_id="u1"):
    return ns.append_meaning_hits(user_id, Q, list(ROWS), total=1, offset=0, only_query=True, limit=50)


def test_a_yes_on_file_gets_meaning_hits(armed, monkeypatch):
    monkeypatch.setattr(ai_consent, "has_consent", lambda uid: True)
    assert [r["id"] for r in _search()] == ["n1", "n2"]
    assert armed == [("u1", Q)]


def test_no_yes_on_file_means_no_vendor_call(armed, monkeypatch):
    monkeypatch.setattr(ai_consent, "has_consent", lambda uid: False)
    assert _search() == ROWS          # the lexical rows, untouched
    assert armed == []                # nothing was embedded


@pytest.mark.ai_consent_real
def test_the_real_store_fails_closed(armed, monkeypatch):
    """The real `has_consent`: a store that cannot be read is a no."""
    ai_consent._reset_for_tests()

    def broken(user_id):
        raise RuntimeError("auth.db unavailable")

    monkeypatch.setattr(ai_consent, "get_state", broken)
    assert _search("u-unreadable") == ROWS
    assert armed == []
    ai_consent._reset_for_tests()
