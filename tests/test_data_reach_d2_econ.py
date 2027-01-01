"""⭐⭐ LANE D2 (2026-12-01, the data-reach audit #3): UCT'S ECONOMIC SERIES ARE FORMULA READS, POINT IN TIME.

Rule: anything a member can SEE in UCT, a formula can READ, point-in-time correct. Members see the econ registry's enabled
series under Add indicator > Economic. A formula reads:

  * ``ECON:<SYMBOL>`` for every enabled series whose PIT class is V or U (``econ/formula_bars.readable``), served by the
    econ door (``/api/econ/bars/<id>``), NEVER the stock bars route; each value on the first session whose close is at
    or after its release instant, never earlier, and a revision never early;
  * ``FRED:<ID>`` (ALFRED's vintages) for the L-class series members see, whose UCT history is a latest-revised backfill;
  * an L / X-class ``ECON:`` series is refused BY NAME (door, econ door), naming its FRED copy.

The placement oracle below is written here independently: weekday sessions closing 16:00 New York time (March 2026 holds
no market holiday and no early close), never the module's own calendar. No paid call, no prod data: every vintage below
is constructed.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import definition_conversation as dc
from api.services import formula_data_reads_uct as u
from api.services.econ import formula_bars as fb

ROOT = Path(__file__).resolve().parents[1]
NY = ZoneInfo("America/New_York")
DAILY = {"sym": "AAPL", "tf": "D"}
MONTHLY = {"sym": "AAPL", "tf": "M"}
NOW = datetime(2026, 3, 31, 20, 0, tzinfo=NY).timestamp()


def _registry():
    """The registry read straight off its JSON (never through the module under test)."""
    return json.loads((ROOT / "api" / "services" / "econ" / "registry" / "series.json").read_text(encoding="utf-8"))


def _vocab():
    return json.loads((ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReadsUct.json")
                      .read_text(encoding="utf-8"))["reads"]


def at(d: str, hh: int, mm: int = 0) -> int:
    y, m, dd = (int(x) for x in d.split("-"))
    return int(datetime(y, m, dd, hh, mm, tzinfo=NY).timestamp())


def oracle_session(t: int) -> str:
    """The first weekday whose 16:00 New York close is at or after instant ``t`` (no holiday in the test window)."""
    d = datetime.fromtimestamp(t, NY).date()
    while True:
        close = datetime(d.year, d.month, d.day, 16, 0, tzinfo=NY).timestamp()
        if d.weekday() < 5 and close >= t:
            return d.isoformat()
        d += timedelta(days=1)


def bars_of(sym, rows, tf="D"):
    out = fb.build_bars(f"ECON:{sym}", tf, 5000, now=NOW, rows=rows)
    return {b["t"]: b["c"] for b in out["bars"]}, out


# ── 1. the generator includes EXACTLY the V/U-class enabled series ─────────────────────────────────────────────────────

def test_the_generator_includes_exactly_the_enabled_v_and_u_class_series():
    want = {f"ECON:{e['symbol']}" for e in _registry()
            if e["status"] == "enabled" and (e.get("pit") or {}).get("backfill_class") in ("V", "U")}
    got = {r["ticker"] for r in _vocab() if r["ticker"].startswith("ECON:")}
    assert want and got == want
    assert len(want) == 30                         # 2026-12-01: 30 U-class of 136 enabled (106 are L-class backfills)
    assert u.main(["--check"]) == 0                # the committed file is the registry's
    every = {r["ticker"]: r for r in _vocab()}
    assert every["ECON:UST10Y"]["family"] == "econ" and every["ECON:UST10Y"]["venue"] == "bars"
    assert every["ECON:UST10Y"]["charts"] == ["D"] and every["ECON:USFEDBAL"]["charts"] == ["D", "W"]
    assert every["ECON:USCPINSA"]["charts"] == ["D", "W", "M"]


def test_no_l_class_or_hidden_series_is_written():
    by = {e["symbol"]: e for e in _registry()}
    for r in _vocab():
        if r["ticker"].startswith("ECON:"):
            e = by[r["ticker"][5:]]
            assert e["status"] == "enabled" and e["pit"]["backfill_class"] not in ("L", "X"), r["ticker"]


def test_every_l_class_series_members_see_is_readable_through_its_fred_copy():
    vocab = {r["ticker"] for r in _vocab()}
    held = 0
    for e in _registry():
        if e["status"] != "enabled" or e["pit"]["backfill_class"] != "L":
            continue
        fred = fb.fred_equivalent(e)
        if fred:
            held += 1
            assert f"FRED:{fred}" in vocab, e["symbol"]
    assert held >= 80                              # 82 of the 106 name one clean FRED id (the rest are UCT-derived)


# ── 2. an L / X-class series is refused BY NAME ────────────────────────────────────────────────────────────────────────

def test_an_l_class_series_is_refused_by_name_naming_its_fred_copy():
    why = fb.refusal("ECON:USNFP")
    assert why and "ECON:USNFP" in why and "Nonfarm Payrolls" in why and "PIT class L" in why
    assert "FRED:PAYEMS" in why
    out = fb.build_bars("ECON:USNFP", "D", 5000, now=NOW, rows=[["2026-02-01", "2026-02-28", at("2026-03-06", 8, 30),
                                                                  151000.0, "V", 1]])
    assert out["bars"] == [] and "Not served" in out["note"] and "PIT class L" in out["note"]


def test_an_x_class_series_is_refused_by_name(monkeypatch):
    from api.services.econ import registry as R
    e = dict(R.get("UST10Y"))
    e["pit"] = {"backfill_class": "X"}
    monkeypatch.setattr(R, "get", lambda s: e if str(s).upper().endswith("UST10Y") else None)
    why = fb.refusal("ECON:UST10Y")
    assert why and "PIT class X" in why and "ECON:UST10Y" in why


@pytest.mark.parametrize("ticker, says", [("ECON:USISMMFG", "not one of the economic series UCT shows members"),
                                          ("ECON:NOPE9", "UCT has no economic series ECON:NOPE9"),
                                          ("ECON:no-id!", "is not an economic series id")])
def test_a_hidden_unknown_or_malformed_series_is_refused_by_name(ticker, says):
    assert says in (fb.refusal(ticker) or "")
    assert fb.refusal("ECON:UST10Y") is None and fb.refusal("SPY") is None


def test_the_door_refuses_an_l_class_read_by_name_and_builds_a_v_u_read():
    from tests.test_door_l1_rules import create, patch, refused_by, sym
    got = refused_by(dc.check_data_reads, patch(create([{"key": "a", "tree": sym("ECON:USNFP")}], placement="pane")),
                     DAILY)
    assert got is not None and got.gate == "envelope:data-read-econ"
    assert "ECON:USNFP" in got.detail and "FRED:PAYEMS" in got.detail
    ok = patch(create([{"key": "a", "tree": sym("ECON:UST10Y")}], placement="pane"))
    assert refused_by(dc.check_data_reads, ok, DAILY) is None


# ── 3. placement against an independent oracle ────────────────────────────────────────────────────────────────────────

RELEASES = [  # USCPINSA (U, monthly): (period start, period end, release instant, value)
    ("2026-01-01", "2026-01-31", at("2026-03-04", 8, 30), 310.0),      # a Wednesday morning: Wednesday's bar
    ("2026-02-01", "2026-02-28", at("2026-03-12", 17, 5), 311.0),      # after Thursday's close: Friday's bar
    ("2026-03-01", "2026-03-31", at("2026-03-21", 10, 0), 312.0),      # a Saturday: Monday's bar
]


def test_each_value_is_placed_on_the_first_session_closing_after_its_release_never_earlier():
    rows = [[ps, pe, t, v, "U", i + 1] for i, (ps, pe, t, v) in enumerate(RELEASES)]
    got, out = bars_of("USCPINSA", rows)
    assert out.get("note") is None and out["pit"] is True and got
    starts = [oracle_session(t) for _, _, t, _ in RELEASES]
    assert starts == ["2026-03-04", "2026-03-13", "2026-03-23"]           # the oracle's own reading
    assert min(got) == starts[0]                                         # nothing before the first release
    for day, value in got.items():
        live = [v for (_, _, t, v), s in zip(RELEASES, starts) if s <= day]
        assert live and value == live[-1], (day, value, live)            # the newest release public by that close
    assert got["2026-03-12"] == 310.0 and got["2026-03-13"] == 311.0     # never on the release's own (closed) day
    assert got["2026-03-20"] == 311.0 and got["2026-03-23"] == 312.0


def test_a_daily_series_follows_the_oracle_session_by_session():
    days = [date(2026, 3, d) for d in range(2, 28) if date(2026, 3, d).weekday() < 5]
    # H.15: a day's yield is posted the next business day about 16:15 (after the close): known the session after that
    rows = []
    for i, d in enumerate(days[:-1]):
        nxt = days[i + 1]
        rows.append([d.isoformat(), d.isoformat(), at(nxt.isoformat(), 16, 15), 4.0 + i / 100, "U", i + 1])
    got, _ = bars_of("UST10Y", rows)
    for ps, _pe, t, v, _c, _r in rows:
        s = oracle_session(t)
        if s in got:
            assert got[s] == v, (ps, s)
        assert all(day >= oracle_session(rows[0][2]) for day in got)
    assert got and min(got) == oracle_session(rows[0][2])


# ── 4. a revision is never early, and never the series' value when it revises an older period ──────────────────────────

def test_a_revision_is_never_placed_before_its_own_release():
    rows = [["2026-01-01", "2026-01-31", at("2026-03-04", 8, 30), 310.0, "U", 1],
            ["2026-01-01", "2026-01-31", at("2026-03-10", 8, 30), 309.5, "U", 2],   # revises the newest period
            ["2026-02-01", "2026-02-28", at("2026-03-17", 8, 30), 311.0, "U", 3],
            ["2026-01-01", "2026-01-31", at("2026-03-24", 8, 30), 300.0, "U", 4]]   # revises an OLDER period
    got, _ = bars_of("USCPINSA", rows)
    assert got["2026-03-09"] == 310.0 and got["2026-03-10"] == 309.5          # the revision from ITS session only
    assert all(v != 309.5 for d, v in got.items() if d < "2026-03-10")
    assert got["2026-03-17"] == 311.0
    assert all(v != 300.0 for v in got.values())                              # an older period's revision: never


def test_an_l_or_x_class_vintage_of_a_u_series_is_never_read():
    rows = [["2026-01-01", "2026-01-31", at("2026-03-04", 8, 30), 310.0, "U", 1],
            ["2026-02-01", "2026-02-28", at("2026-03-11", 8, 30), 999.0, "L", 2],
            ["2026-02-01", "2026-02-28", at("2026-03-12", 8, 30), 888.0, "X", 3]]
    got, _ = bars_of("USCPINSA", rows)
    assert got and 999.0 not in got.values() and 888.0 not in got.values()


def test_weekly_and_monthly_charts_resample_the_placed_daily_values():
    rows = [[ps, pe, t, v, "U", i + 1] for i, (ps, pe, t, v) in enumerate(RELEASES)]
    monthly, _ = bars_of("USCPINSA", rows, tf="M")
    assert monthly == {"2026-03-01": 312.0}
    weekly, _ = bars_of("USCPINSA", rows, tf="W")
    assert weekly["2026-03-06"] == 310.0 and weekly["2026-03-13"] == 311.0


# ── 5. the econ door serves it; the stock bars route never does ────────────────────────────────────────────────────────

@pytest.fixture
def econ_client(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.bars_auth import require_bars_access
    from api.routers import econ as ER
    monkeypatch.setenv("ECON_ENABLED", "1")
    app = FastAPI()
    app.include_router(ER.router)
    app.dependency_overrides[require_bars_access] = lambda: {"id": 1, "role": "user"}
    rows = [[ps, pe, t, v, "U", i + 1] for i, (ps, pe, t, v) in enumerate(RELEASES)]
    monkeypatch.setattr(fb, "vintage_rows", lambda sym: rows if sym == "USCPINSA" else None)
    return TestClient(app)


def test_the_econ_door_serves_a_read_and_refuses_an_l_class_series_by_name(econ_client):
    r = econ_client.get("/api/econ/bars/ECON:USCPINSA?tf=D&bars=5000")
    assert r.status_code == 200 and r.json()["bars"] and r.json()["pit"] is True
    assert r.headers["cache-control"].startswith("private")
    no = econ_client.get("/api/econ/bars/ECON:USNFP?tf=D&bars=5000").json()
    assert no["bars"] == [] and "PIT class L" in no["note"]


def test_the_stock_bars_route_still_refuses_every_econ_id():
    from api.routers import bars as B
    assert B.is_econ_symbol("ECON:UST10Y")
    resp = B._econ_refusal("ECON:UST10Y")
    assert resp.status_code == 404


def test_the_browser_asks_the_econ_door_never_the_bars_route():
    src = (ROOT / "app" / "src" / "components" / "chart" / "engine" / "secondaryBars.js").read_text(encoding="utf-8")
    assert "export const ECON_BARS_PATH = '/api/econ/bars/'" in src
    assert "${barsPathOf(s)}${encodeURIComponent(s)}?tf=" in src


# ── 6. release series average releases (#3643's envelope:release-average) ──────────────────────────────────────────────

@pytest.mark.parametrize("ticker, word", [("ECON:USCPINSA", "month"), ("ECON:USFEDBAL", "week"),
                                          ("FRED:PAYEMS", "month"), ("FRED:GDP", "quarter"), ("FRED:ICSA", "week")])
def test_an_average_over_daily_bars_of_a_release_series_is_refused(ticker, word):
    from tests.test_door_l1_rules import call, create, N, patch, refused_by, sym
    env = patch(create([{"key": "a", "tree": call("sma", sym(ticker), N(3))}], placement="pane"))
    got = refused_by(dc.check_release_averages, env, DAILY)
    assert got is not None and got.gate == "envelope:release-average" and f"released once a {word}" in got.detail


def test_CONTROL_a_monthly_chart_and_a_daily_series_pass():
    from tests.test_door_l1_rules import call, create, N, patch, refused_by, sym
    monthly = patch(create([{"key": "a", "tree": call("sma", sym("ECON:USCPINSA"), N(3))}], placement="pane"))
    assert refused_by(dc.check_release_averages, monthly, MONTHLY) is None
    daily = patch(create([{"key": "a", "tree": call("sma", sym("ECON:UST10Y"), N(20))}], placement="pane"))
    assert refused_by(dc.check_release_averages, daily, DAILY) is None
    cad = dc._release_cadences()
    assert not [t for t in cad if t[:9] in ("ECON:UST1", "ECON:UST2", "ECON:UST3", "ECON:UST5", "ECON:UST6") or t in ("FRED:DGS10", "FRED:T10Y2Y")]


# ── 7. the gap table no longer calls economic data missing; the catalogue holds it ─────────────────────────────────────

def test_economic_data_left_the_gap_table():
    assert "economic_data" not in dc.DATA_GAP_IDS
    for words in ("plot GDP", "nonfarm payrolls", "the PPI", "retail sales", "JOLTS", "ISM PMI"):
        assert dc.data_gaps_asked(words) == [], words


def test_the_catalogue_counts_the_econ_families_and_corrects_a_false_absence():
    from api.services import data_catalogue as cat
    idx = cat.index("D")
    assert any("UCT economic series" in line for line in idx["counted"])
    claims = cat.false_claims("UCT has no GDP data. The engine does not read nonfarm payrolls.")
    assert {c["ticker"] for c in claims} >= {"FRED:GDP", "FRED:PAYEMS"}


# ── 8. plain trader words reach their economic read in the top three ───────────────────────────────────────────────────

PHRASES = [
    ("GDP growth", "FRED:GDP"), ("real gross domestic product", "FRED:GDPC1"),
    ("nonfarm payrolls", "FRED:PAYEMS"), ("NFP", "FRED:PAYEMS"), ("the jobs report", "FRED:PAYEMS"),
    ("PCE inflation", "FRED:PCEPI"), ("core PCE", "FRED:PCEPILFE"), ("personal consumption spending", "FRED:PCE"),
    ("PPI", "FRED:PPIFIS"), ("producer prices", "FRED:PPIFIS"), ("retail sales", "FRED:RSAFS"),
    ("JOLTS", "FRED:JTSJOL"), ("job openings", "FRED:JTSJOL"),
    ("ISM manufacturing", "FRED:GACDISA066MSFRBNY"), ("PMI", "FRED:GACDISA066MSFRBNY"),
    ("2 year treasury yield", "ECON:UST2Y"), ("the two-year yield", "ECON:UST2Y"),
    ("5 year treasury", "ECON:UST5Y"), ("10 year treasury yield", "ECON:UST10Y"), ("30 year yield", "ECON:UST30Y"),
    ("the yield curve", "ECON:UST10Y2Y"), ("2s10s inversion", "ECON:UST10Y2Y"),
    ("M2", "FRED:M2SL"), ("money supply growth", "FRED:M2SL"),
    ("the Fed balance sheet", "ECON:USFEDBAL"), ("fed total assets", "ECON:USFEDBAL"),
]


def _inside(message, chart=DAILY):
    return [r["ticker"] for r in dc.data_turn_notes(chart, message).get("data_reads_inside") or []]


@pytest.mark.parametrize("words, read", PHRASES)
def test_a_plain_word_reaches_its_economic_read_in_the_top_three(words, read):
    assert read in _inside(words)[:3], (words, _inside(words)[:5])


def test_a_maturity_alone_names_no_treasury_and_a_read_not_served_is_never_named():
    assert "ECON:UST2Y" not in dc.econ_phrase_reads("a 2 year base breakout")
    assert "ECON:UST2Y" in dc.econ_phrase_reads("the 2 year treasury")
    weekly = [r["ticker"] for r in dc.data_turn_notes({"sym": "AAPL", "tf": "W"}, "10 year treasury yield")
              .get("data_reads_inside") or []]
    assert "ECON:UST10Y" not in weekly                     # a daily series: not served on a weekly chart


def test_a_sahm_rule_is_handed_the_published_reading():
    from api.services import definition_conversation as dc
    assert dc.econ_phrase_reads("sahm rule on my chart") == ["FRED:SAHMREALTIME", "FRED:UNRATE"]
    assert {"FRED:SAHMREALTIME", "FRED:UNRATE"} <= set(dc.formula_data_reads())
