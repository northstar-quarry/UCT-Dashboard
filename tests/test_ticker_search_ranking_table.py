"""Lane SR (2026-12-23): the symbol search's ranking, as a table of what a member types and what must lead.

The owner's bar is Robinhood / TradingView: the exact ticker first, then the company whose name starts with the
text, then the rest, and a typo still finds the company. Measured on production before this change
(`/api/ticker-search`, limit 8):

    "BRKB"     -> BRKU, BRKL            (no BRK-B)
    "BRK B"    -> nothing
    "^SPX"     -> SPXUSD only
    "nvida", "amzon", "micrsoft" -> nothing
    "appl"     -> MAPPLNCT first, AAPL second

The fixture is a slice of the real index's shape (symbol, company name, type) with real dollar-volume order, so each
row of the table is a claim about the ranking rules, not about one vendor snapshot.
"""
import time

import pytest

from api.services import ticker_search_index as tsi


def _row(sym, name="", typ="stock"):
    return {"sym": sym, "name": name, "name_lc": name.lower(), "type": typ, "exch": "", "entity_id": None}


ROWS = [
    _row("F", "Ford Motor Company"),
    _row("FORD", "Forward Industries, Inc."),
    _row("FTNT", "Fortinet, Inc."),
    _row("FCX", "Freeport-McMoran Inc."),
    _row("META", "Meta Platforms, Inc."),
    _row("METAL", "Nasdaq Sprott Energy Transition Materials Index", "index"),
    _row("BRK-A", "Berkshire Hathaway Inc. Class A"),
    _row("BRK-B", "Berkshire Hathaway Inc. Class B"),
    _row("BRKC", "YieldMax BRK.B Option Income Strategy ETF", "etf"),
    _row("BRKU", "Direxion Daily BRKB Bull 2X Shares", "etf"),
    _row("BRKL", "Corgi BRKB 2x Daily ETF", "etf"),
    _row("NVDA", "Nvidia Corp"),
    _row("NVDL", "GraniteShares 2x Long NVDA Daily ETF", "etf"),
    _row("NVO", "Novo-Nordisk A/S"),
    _row("AAPL", "Apple Inc."),
    _row("APLE", "Apple Hospitality REIT, Inc."),
    _row("AMAT", "Applied Materials, Inc."),
    _row("APP", "Applovin Corporation"),
    _row("MAPPLNCT", "Mirae Asset Equal Weight Apple Index", "index"),
    _row("AAPLIO", "Cboe Apple Income Index", "index"),
    _row("SPY", "State Street SPDR S&P 500 ETF Trust", "etf"),
    _row("SPYG", "State Street SPDR Portfolio S&P 500 Growth ETF", "etf"),
    _row("SPX", "Standard & Poor's 500", "index"),
    _row("SPXL", "Direxion Daily S&P 500 Bull 3X Shares", "etf"),
    _row("BTC", "Grayscale Bitcoin Mini Trust ETF", "etf"),
    _row("BTCO", "Invesco Galaxy Bitcoin ETF", "etf"),
    _row("IBIT", "iShares Bitcoin Trust ETF", "etf"),
    _row("AMZN", "Amazon.com, Inc."),
    _row("AMZU", "Direxion Daily AMZN Bull 2X Shares", "etf"),
    _row("MSFT", "Microsoft Corporation"),
    _row("MSTR", "Strategy Inc"),
    _row("TSLA", "Tesla, Inc. Common Stock"),
    _row("GOOG", "Alphabet Inc. Class C"),
    _row("GOOGL", "Alphabet Inc. Class A"),
]

LIQ = {
    "NVDA": 3.0e10, "TSLA": 2.5e10, "AAPL": 1.2e10, "MSFT": 1.0e10, "AMZN": 9.0e9, "META": 8.0e9, "SPY": 3.0e10,
    "GOOGL": 5.0e9, "GOOG": 3.0e9, "MSTR": 3.0e9, "IBIT": 3.0e9, "BRK-B": 1.5e9, "F": 1.0e9, "AMAT": 1.0e9,
    "APP": 2.0e9, "NVDL": 8.0e8, "NVO": 1.2e9, "FTNT": 4.0e8, "FCX": 6.0e8, "SPXL": 5.0e8, "BTC": 1.0e8,
    "SPYG": 2.0e8, "AMZU": 5.0e7, "APLE": 3.0e7, "BRKU": 1.0e6, "BRKL": 1.0e6, "BRKC": 2.0e6, "FORD": 1.0e5,
    "BTCO": 4.0e7, "BRK-A": 3.0e8,
}


@pytest.fixture(autouse=True)
def _index(monkeypatch):
    monkeypatch.setattr(tsi, "_INDEX", list(ROWS))
    monkeypatch.setattr(tsi, "_LIQ", dict(LIQ))
    monkeypatch.setattr(tsi, "_DEAD", frozenset())


def _syms(q, limit=8):
    return [r["ticker"] for r in tsi.search(q, limit=limit)]


# (typed, what must lead, what must also be in the first `within` rows or None)
TABLE = [
    ("F", "F", None),                     # Ford, not every F-company
    ("f", "F", None),
    ("FORD", "FORD", "F"),                # the exact ticker leads (Forward Industries); Ford Motor is right under it
    ("ford", "FORD", "F"),
    ("META", "META", None),
    ("BRK.B", "BRK-B", None),
    ("BRK-B", "BRK-B", None),
    ("BRKB", "BRK-B", None),              # no separator
    ("BRK/B", "BRK-B", None),
    ("BRK B", "BRK-B", None),
    ("brk.b", "BRK-B", None),
    ("nvida", "NVDA", None),              # one letter dropped
    ("amzon", "AMZN", None),
    ("micrsoft", "MSFT", None),           # 8 letters: up to two typos
    ("appl", "AAPL", None),               # the company named Apple, not MAPPLNCT
    ("apple", "AAPL", "APLE"),
    ("apple inc", "AAPL", None),
    ("inc apple", "AAPL", None),          # words in any order
    ("SPY", "SPY", None),
    ("spy", "SPY", None),
    ("BTC", "BTC", None),
    ("bitcoin", "IBIT", "BTC"),
    ("$NVDA", "NVDA", None),              # cashtag
    ("^SPX", "SPX", None),                # Yahoo's index prefix
    ("NV", "NVDA", None),
    ("tesla", "TSLA", None),
    ("goog", "GOOG", "GOOGL"),
]


@pytest.mark.parametrize("typed,lead,also", TABLE, ids=[t[0] for t in TABLE])
def test_ranking_table(typed, lead, also):
    got = _syms(typed)
    assert got and got[0] == lead, f"{typed!r} -> {got}"
    if also:
        assert also in got[:3], f"{typed!r} -> {got}"


def test_an_exact_ticker_beats_a_typo_and_a_name():
    # "META" is exact; it must not be pulled under a fuzzy or name hit
    assert _syms("META")[0] == "META"
    assert _syms("F")[0] == "F"


def test_typos_are_only_a_fallback():
    # "appl" has real name matches, so no one-typo neighbour (AAPL by symbol, APP...) is invented above them,
    # and a text with a strong match never pays for the fuzzy pass
    calls = []
    real = tsi._fuzzy_rank

    def spy(*a, **k):
        calls.append(a[0])
        return real(*a, **k)
    tsi._fuzzy_rank = spy
    try:
        _syms("appl")
        _syms("nvida")
    finally:
        tsi._fuzzy_rank = real
    assert calls == ["nvida"]


def test_a_typo_never_invents_an_unrelated_company():
    assert _syms("zzzzq") == []
    assert _syms("xyzw") == []


def test_short_text_is_never_fuzzed():
    # three letters is a ticker someone is typing, not a misspelling: "NVX" is one edit from NVO and must not become it
    assert _syms("nvx") == []


def test_a_share_class_without_separator_does_not_shadow_a_real_ticker(monkeypatch):
    rows = list(ROWS) + [_row("BRKB", "A real BRKB listing")]
    monkeypatch.setattr(tsi, "_INDEX", rows)
    assert _syms("BRKB")[:2] == ["BRKB", "BRK-B"]


def test_normalize_query():
    assert tsi.normalize_query("  $nvda ") == "nvda"
    assert tsi.normalize_query("^spx") == "spx"
    assert tsi.normalize_query("BRK/B") == "BRK.B"
    assert tsi.normalize_query("brk b") == "BRK.B"
    assert tsi.normalize_query("apple inc") == "apple inc"   # two words that are not a share class stay as typed
    assert tsi.normalize_query("$") == "$"


def test_osa_distance():
    assert tsi._osa_distance("nvida", "nvidia", 1) == 1
    assert tsi._osa_distance("tesal", "tesla", 1) == 1      # a swap of neighbours is one edit
    assert tsi._osa_distance("abcd", "wxyz", 1) == 2         # capped: cap + 1


def test_the_fuzzy_pass_is_fast_on_a_full_size_index(monkeypatch):
    """A miss pays for the fuzzy pass over the whole index: it must stay well inside a keystroke on a production-size
    index (~15k rows). Prints the measurement for the PR's before/after table."""
    import random
    import string
    rnd = random.Random(7)
    big = list(ROWS)
    for i in range(15000):
        sym = "".join(rnd.choice(string.ascii_uppercase) for _ in range(rnd.randint(2, 5))) + str(i % 10)
        name = " ".join("".join(rnd.choice(string.ascii_lowercase) for _ in range(rnd.randint(3, 9)))
                        for _ in range(3)).title()
        big.append(_row(sym, name))
    monkeypatch.setattr(tsi, "_INDEX", big)
    tsi.search("warm", limit=8)        # builds the fuzzy keys once
    t = time.perf_counter()
    for q in ("nvida", "amzon", "micrsoft", "teslaa", "qwertz"):
        tsi.search(q, limit=8)
    per_ms = (time.perf_counter() - t) * 1000 / 5
    print(f"[ticker-search ranking] fuzzy miss over {len(big)} rows: {per_ms:.1f} ms per search")
    assert tsi.search("nvida", limit=8)[0]["ticker"] == "NVDA"
    assert per_ms < 400
