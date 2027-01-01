"""Compass deep research reads the news for its ticker.

`_gather_sources` (api/services/voice_deep_research.py) called `engine.get_news(t)`. The engine's
`get_news` takes no argument: it answers the market's whole list, each item with its `tickers`. So
the call raised a TypeError, the helper's own `except` swallowed it, and the news part of every
spoken deep-research answer was lost without a word.

The stand-in below refuses every call the real function would refuse: its arguments are bound
against the real `engine.get_news` signature, read with `inspect`. A loose stand-in that takes
anything (`lambda t=None: ...`) is what let the wrong call pass its tests.
"""
import inspect

import pytest

NEWS = [
    {"headline": "Micron raises its forecast", "source": "Reuters", "tickers": ["MU"]},
    {"headline": "Fed holds rates", "source": "AP", "tickers": []},
    {"headline": "Nvidia and Micron sign a supply deal", "source": "Bloomberg", "tickers": ["NVDA", "mu"]},
    {"headline": "Apple ships a new phone", "source": "CNBC", "tickers": ["AAPL"]},
    {"headline": "A row without the list", "source": "Wire"},
]


@pytest.fixture
def engine_news(monkeypatch):
    """Every other source stubbed out. Returns the calls made to the engine's news read, and lets
    a test swap the list it answers."""
    from api.services import engine, fundamentals, massive, perplexity_search, voice_kb_service
    real = inspect.signature(engine.get_news)
    state = {"calls": [], "news": NEWS}

    def get_news(*args, **kwargs):
        real.bind(*args, **kwargs)              # TypeError for a call the real function would refuse
        state["calls"].append((args, kwargs))
        return [dict(n) for n in state["news"]]

    monkeypatch.setattr(voice_kb_service, "lookup", lambda q, k=3: [])
    monkeypatch.setattr(perplexity_search, "web_search", lambda *a, **k: None)
    monkeypatch.setattr(massive, "get_ticker_snapshot", lambda t: None)
    monkeypatch.setattr(fundamentals, "get_fundamentals", lambda t: None)
    monkeypatch.setattr(engine, "get_news", get_news)
    return state


def _bundle(ticker):
    from api.services import voice_deep_research as vdr
    bundle = vdr._gather_sources("why is it moving?", ticker=ticker, x_posts=False)
    return bundle, vdr._format_bundle_for_claude(bundle)


def test_the_stand_in_refuses_what_the_real_engine_refuses(engine_news):
    from api.services import engine
    with pytest.raises(TypeError):
        engine.get_news("MU")                   # the old call
    assert engine.get_news() and engine_news["calls"] == [((), {})]


def test_deep_research_reads_the_news_for_its_ticker(engine_news):
    bundle, text = _bundle("mu")
    assert engine_news["calls"] == [((), {})]   # asked once, the way the engine is written
    assert [n["headline"] for n in bundle["news"]] == [
        "Micron raises its forecast", "Nvidia and Micron sign a supply deal"]
    assert "=== RECENT NEWS ===" in text
    assert "  - Micron raises its forecast (Reuters)" in text
    assert "  - Nvidia and Micron sign a supply deal (Bloomberg)" in text
    for other in ("Fed holds rates", "Apple ships a new phone", "A row without the list"):
        assert other not in text                # another stock's news is not this stock's


def test_a_ticker_with_no_news_gets_no_news_part(engine_news):
    bundle, text = _bundle("TSLA")
    assert engine_news["calls"] == [((), {})]
    assert bundle["news"] == [] and "RECENT NEWS" not in text


def test_at_most_five_headlines_in_the_engines_own_order(engine_news):
    engine_news["news"] = [{"headline": f"Micron story {i}", "source": "Wire", "tickers": ["MU"]} for i in range(8)]
    bundle, text = _bundle("MU")
    assert [n["headline"] for n in bundle["news"]] == [f"Micron story {i}" for i in range(5)]
    assert "Micron story 5" not in text
