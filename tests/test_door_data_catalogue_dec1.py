"""ONE DATA CATALOGUE FOR EVERY LANE, AND NO "UCT HAS NO <DATA IT HOLDS>" (capability sweep on prod, 2026-12-01).

The sweep (304 requests) found:
  * twelve replies saying UCT lacks data it holds (shares outstanding S189 / S201, the earnings calendar S184, the RS
    Rating S020, open interest S194 / S287, the Cboe put/call ratio S195, 13F S279 / S280, short interest S192, the
    next quarter's estimate S293, Form 4 insider filings S300). Each script lane was handed only the reads its request's
    words pointed at, so it never saw the rest;
  * fundamentals sent to Pine's `request.financial`, which does not draw (market cap S167, PEG S174), or built wrong
    (price to sales as close / total revenue, S165, labelled "per share").

Held here, with no paid call and no prod reply stored (the sentences below are written here in the shapes found):
  * the catalogue is DERIVED from the formula vocabulary, and the formula, JavaScript and Pine lanes all carry the same
    one in their (cached) instructions;
  * `false_claims` finds every one of the sweep's claim shapes, and leaves every TRUE absence alone (float, a borrow fee,
    open interest by strike, a hedge fund's holdings, IBD's own rating, future insider sales);
  * the door corrects such a sentence whichever lane wrote it, and the JavaScript lane gets its repair first;
  * the valuation and ownership measures reach the formula lane as recipes, a request the catalogue calls a method (the
    put/call ratio) goes to the formula lane first when it holds a recipe, and a price over a company total is refused.
"""
from __future__ import annotations

import re
from types import SimpleNamespace

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dconv
from api.services import formula_data_recipes as fr
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard
from api.services import definition_concierge as dc
from tests.test_p2_truth_server import empty_view

READS = dconv.formula_data_reads()


@pytest.fixture(autouse=True)
def _uctpc_live(monkeypatch):
    """⭐⭐ (2026-12-01, lane D1) these rails are about a series UCT HOLDS: the Cboe put/call ratio is held while its feed
    is updated (`formula_data_reads_uct.stale_feed`, which reads the published record and fails closed on a test box).
    A late feed's own rails: `tests/test_door_data_reach_d1.py`."""
    from api.services import formula_data_reads_uct as u
    monkeypatch.setattr(u, "stale_feed", lambda *a, **k: None)


# ── the catalogue is derived, and every lane carries the same one ──────────────

def test_the_index_names_every_base_read_once_and_counts_the_big_families():
    from api.services.formula_data_reads_uct import RECORDED_FEEDS
    got = cat.index(None)
    listed = {r["ticker"] for r in got["reads"]}
    for held in ("EV-FSO-Q0", "EV-FSI-D0", "EV-FOC-D0", "EV-FOR-D0", "EV-FHS-D0", "EV-FIN-D0", "EV-FND-D0",
                 "EV-FEN-D0", "EV-FRR-D0", "EV-FFC-T0", "EV-FIV-D0"):
        assert held in listed, held
    assert not any(cat.VARIANT.search(t) for t in listed)                # the -QB1.. variants are one rule
    assert listed <= set(READS)                                            # nothing the vocabulary does not serve
    assert any("COT positioning" in c for c in got["counted"])
    # every base read of the vocabulary that is not in a counted family is listed (derived, never a second list);
    # ⭐⭐ (2026-12-01, lane D1) a recorded feed asked per turn (UCTPC) is never in the constant list
    want = {t for t, r in READS.items() if not cat.VARIANT.search(t) and r.get("family") not in cat.COUNTED_FAMILIES
            and t not in RECORDED_FEEDS}
    assert listed == want and "UCTPC" not in listed


def test_all_three_lanes_carry_the_same_catalogue_in_their_instructions():
    text = cat.index_text()
    assert text in dconv.system_prompt()
    assert text in sjs.system_blocks()[0]["text"]
    assert text in sc.system_blocks()[0]["text"]


# ── a claim that UCT lacks what it holds ───────────────────────────────────────

FALSE = [
    ("UCT has short interest and days to cover, but no float or shares-outstanding figure, so I plot shares.", "EV-FSO-Q0"),
    ("UCT has no shares-outstanding figure on this chart, so ownership can't be a percent.", "EV-FSO-Q0"),
    ("UCT has no forward earnings calendar, so the script finds reports from past bars.", "EV-FND-D0"),
    ("This does not: No IBD-style relative strength percentile for each stock here.", "EV-FRR-D0"),
    ("Options data isn't served here: there's no open interest this engine can read.", "EV-FOC-D0"),
    ("The CBOE total put/call ratio (USI:PCC) is not a symbol this engine serves.", "UCTPC"),
    ("There is no borrow-fee or short-interest feed here.", "EV-FSI-D0"),
    ("Fund holdings aren't readable: there's no 13F or institutional-ownership data here.", "EV-FHS-D0"),
    ("This engine has no access to 13F filings or any fund's holdings.", "EV-FHS-D0"),
    ("This engine reads no options chain - no strikes, open interest, implied volatility.", "EV-FOC-D0"),
    ("This does not: no estimate for the upcoming (unreported) quarter is held.", "EV-FEN-D0"),
    ("Insider and executive ownership filings aren't data this chart engine can read.", "EV-FIN-D0"),
]

TRUE = [
    "UCT holds no float figure, so this is a percent of shares outstanding.",
    "Short borrow fee rates are not data this engine can read.",
    "Gamma exposure and open interest by strike aren't available here.",
    "UCT has no hedge-fund-only data, but it does read 13F institutional ownership for this symbol.",
    "IBD's RS Rating is IBD's own and is not available here.",
    "This does not: no future or planned insider sales data; only past Form 4 filings, as filed.",
    "Bars before UCT's first filing for the symbol are left blank.",
    "I built UCT's quarterly shares outstanding, with no smoothing.",
    "UCT's revenue read is the company's total revenue, not revenue per share.",
]


@pytest.mark.parametrize("sentence, ticker", FALSE)
def test_THE_FINDING_each_claim_shape_of_the_sweep_is_found_with_the_read_that_proves_it_false(sentence, ticker):
    got = cat.false_claims(sentence)
    assert [c["ticker"] for c in got] == [ticker], sentence


@pytest.mark.parametrize("sentence", TRUE)
def test_CONTROL_a_true_absence_or_a_plain_mention_is_not_a_claim(sentence):
    assert cat.false_claims(sentence) == [], sentence


def test_every_claim_names_a_read_the_vocabulary_serves_and_drops_out_when_it_does_not():
    for _what, _rx, ticker in cat.CLAIMS:
        assert ticker in READS, ticker
    assert len(cat.claim_reads()) == len(cat.CLAIMS)
    without = {t: r for t, r in READS.items() if t != "EV-FSO-Q0"}
    assert cat.false_claims(FALSE[1][0], without) == []                 # a read that leaves takes its claim with it


def test_the_correction_keeps_the_true_clauses_and_says_what_uct_holds():
    text = ("Gamma exposure by strike can't be built here: this engine reads no options chain - no strikes, open "
            "interest. I can draw realised volatility instead.")
    fixed, claims = cat.corrected(text)
    assert claims and fixed.startswith("Gamma exposure by strike can't be built here.")
    assert "I can draw realised volatility instead." in fixed and "open interest" not in fixed.split("UCT does hold")[0]
    assert "UCT does hold" in fixed and "(EV-FOC-D0)" in fixed
    assert cat.corrected("Nothing to see.") == ("Nothing to see.", [])


def test_AT_THE_DOOR_a_decline_and_an_answer_are_corrected_whichever_lane_wrote_them():
    # ⭐⭐ (2026-12-03, T287) a decline's reason is never CUT: it stays as written and UCT's line is added after it
    reason = "Options data isn't served here: there's no open interest this engine can read."
    declined = dconv.with_held_data_said({"ok": False, "gate": "script:unsupported", "reason": reason})
    assert declined["reason"].startswith(reason + " UCT does hold") and "(EV-FOC-D0)" in declined["reason"]
    answered = dconv.with_held_data_said({"ok": True, "turn": "js", "reply": FALSE[2][0],
                                          "envelope": {"reply": FALSE[2][0], "ops": []}})
    assert "forward earnings calendar" not in answered["reply"] and answered["envelope"]["reply"] == answered["reply"]
    plain = {"ok": True, "turn": "patch", "reply": "Added a 21 EMA."}
    assert dconv.with_held_data_said(plain) == plain


# ── the JavaScript lane gets its repair first ─────────────────────────────────

GOOD = ("indicator({ name: 'x', data: ['EV-FSI-D0', 'EV-FSO-Q0'], outputs: { a: {} }, compute(bar) { "
        "const s = bar.data('EV-FSO-Q0'); return { a: s ? 100 * bar.data('EV-FSI-D0') / s : null } } })")


@pytest.fixture
def js_model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        return SimpleNamespace(content=[block], usage=SimpleNamespace(
            input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    return seen


def _js(words):
    return sjs.js_turn(words, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1")


def test_THE_FINDING_a_js_answer_that_says_uct_has_no_shares_outstanding_is_repaired_with_the_read(js_model):
    js_model["answers"] += [
        {"disposition": "script", "source": GOOD.replace("EV-FSO-Q0", "EV-FSI-D0"),
         "reply": "UCT has no shares-outstanding figure, so this plots short interest in shares."},
        {"disposition": "script", "source": GOOD, "reply": "Short interest as a percent of shares outstanding."}]
    r = _js("short interest % of float")
    assert r["ok"] and len(js_model["messages"]) == 2 and r["script"]["data"] == ["EV-FSI-D0", "EV-FSO-Q0"]
    note = js_model["messages"][1][-1]["content"][0]["content"]
    assert note.startswith("[js:data]") and "EV-FSO-Q0" in note


def test_a_js_decline_with_a_false_claim_is_repaired_too_and_a_true_one_stands(js_model):
    js_model["answers"] += [{"disposition": "unsupported", "reply": "Options data isn't served: there's no open interest here."},
                            {"disposition": "script", "source": GOOD, "reply": "ok"},
                            {"disposition": "unsupported", "reply": "UCT has no tick data."}]
    assert _js("put call ratio")["ok"] and len(js_model["messages"]) == 2
    r = _js("tick chart")
    assert not r["ok"] and r["reason"] == "UCT has no tick data."


# ── fundamentals reach the formula lane as recipes ────────────────────────────

@pytest.mark.parametrize("words, recipe", [
    ("market cap line in billions", "market capitalisation"),
    ("price to sales", "price to sales"),
    ("free cash flow yield", "free cash flow yield"),
    ("PEG ratio", "PEG ratio on trailing growth"),
    ("short interest % of float", "short interest as a percent of shares outstanding"),
    ("13f institutional ownership % over time", "institutional ownership percent"),
    ("put call ratio for this stock", "the stock's put/call ratio"),
    ("CBOE put/call ratio market wide", "the Cboe put/call ratio (market wide)"),
])
def test_a_valuation_or_ownership_measure_reaches_the_formula_turn_as_its_recipe(words, recipe):
    got = dconv._served_data_turn_notes({"tf": "D"}, words).get("data_recipes") or []
    assert recipe in [r["name"] for r in got], (words, got)


def test_no_recipe_divides_a_price_by_a_company_total_and_each_says_what_it_is_not():
    by = {r["id"]: r for r in fr.RECIPES}
    for rid in ("price_to_sales", "fcf_yield", "price_to_book", "market_cap"):
        assert 'close * sym("EV-FSO-Q0", close)' in by[rid]["formula"], rid
    assert "TRAILING" in by["peg_trailing"]["means"] and "OUTSTANDING" in by["short_interest_pct_shares"]["means"]


def test_THE_FINDING_a_request_the_catalogue_calls_a_method_goes_to_the_formula_lane_first_when_it_holds_a_recipe(
        monkeypatch):
    """S194: "put call ratio for this stock" named the catalogue's `put_call_ratio` row and went straight to the Pine
    turn, which said UCT has no options data. The formula lane holds the recipe, so it answers first."""
    assert sc.names_a_method("put call ratio for this stock") == "put_call_ratio"
    assert dconv.formula_lane_holds_recipe("put call ratio for this stock", {"sym": "AAPL", "tf": "D"})
    order = []
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: False)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("script") or {"ok": False, "gate": "x"})

    def formula():
        order.append("formula")
        return {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}
    got = dconv._with_script_lane(formula, "put call ratio for this stock", user_id="u1", view=empty_view(0),
                                  authoring=None, snippets=None, chart={"sym": "AAPL", "tf": "D"}, cap_usd=1.0, calls=[],
                                  trace={}, admin=True, accepts=["script"], script_refusal=None, cancelled=None)
    assert order == ["formula"] and got["ok"]
    # CONTROL: a method the formula lane holds no recipe for still goes to the script turn first
    order.clear()
    dconv._with_script_lane(formula, "draw an elliott wave count", user_id="u1", view=empty_view(0), authoring=None,
                            snippets=None, chart={"sym": "AAPL", "tf": "D"}, cap_usd=1.0, calls=[], trace={}, admin=True,
                            accepts=["script"], script_refusal=None, cancelled=None)
    assert order[:1] == ["script"]


# ── a price over a company total is refused (S165) ────────────────────────────

def _sym(t):
    return {"type": "sym", "value": t, "args": [{"type": "series", "name": "close"}]}


def _ps(top):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "reply": "x",
            "ops": [{"op": "create", "name": "P/S", "placement": "pane", "primary": "ps",
                     "outputs": [{"key": "ps", "tree": {"type": "op", "name": "/", "args": [top, _sym("EV-FRV-T0")]}}]}]}


def test_THE_FINDING_close_over_total_revenue_is_refused_and_market_cap_over_revenue_passes():
    try:
        dconv.check_price_over_company_total(_ps({"type": "series", "name": "close"}))
        raise AssertionError("not refused")
    except dconv._Refused as got:
        assert got.gate == "envelope:price-over-company-total" and "EV-FSO-Q0" in got.detail
    cap = {"type": "op", "name": "*", "args": [{"type": "series", "name": "close"}, _sym("EV-FSO-Q0")]}
    dconv.check_price_over_company_total(_ps(cap))


def test_the_company_total_reads_are_whole_company_dollar_figures_of_the_vocabulary():
    matched = [t for t in READS if dconv.COMPANY_TOTAL_READ.match(t)]
    assert matched and all(READS[t].get("family") == "financial" for t in matched)
    for t in matched:
        words = str(READS[t].get("words")).split(" (")[0]
        assert not re.search(r"per share|percent|margin|ratio", words), (t, words)
