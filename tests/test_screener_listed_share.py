"""The bulk pass's money, in dollars of the share that is listed (`listed_share`).

Every company below is written down as its statements have it (money in millions of its own currency), turned into the
three rows FMP serves for it, faults included, and read back through the code the nightly build runs. What must come out
is worked out from the statements by hand: the company's sales, equity, cash and profit in dollars for one listed share,
and its value at the listed price. The figures are the companies' own, rounded.
"""
from __future__ import annotations

import pytest

from api.services.screener import fundamentals_bulk as fb, listed_share as ls, snapshot_db

RATES = {"TWD": 0.03, "JPY": 0.0064, "BRL": 0.18, "INR": 0.012, "MXN": 0.05, "EUR": 1.07, "CNY": 0.14}


def vendor(price, shares, *, rate=1.0, moved=1.0, sales, profit, equity, cash, fcf, debt, eps=None, outside=0.0,
           per=1.0, valued=1.0, listed=1.0, country="US", receipt=False):
    """FMP's rows of one company. `price`: the listed share's, in dollars. `shares`: listed ones (millions). `rate`:
    dollars per unit of the statements' currency. `moved`: the listed price over the one FMP worked the row out at.
    `eps`: the reported diluted one, when it is not the profit per share. `outside`: equity of other owners.
    `per`: the shares FMP divides by, `valued`: the shares it values, `listed`: the shares its listing values, each as a
    part of `shares`."""
    at = price / rate / moved
    n, cap = shares * per, at * shares * valued
    eps = profit / n if eps is None else eps
    figures = {"priceToEarningsDilutedRatioTTM": at / eps, "priceToEarningsDilutedGrowthRatioTTM": at / eps / 10,
               "priceToBookRatioTTM": at / (equity / n), "priceToSalesRatioTTM": cap / sales,
               "priceToFreeCashFlowRatioTTM": cap / fcf, "priceToOperatingCashFlowRatioTTM": cap / fcf / 2,
               "shareholdersEquityPerShareTTM": equity / n, "bookValuePerShareTTM": (equity + outside) / n,
               "revenuePerShareTTM": sales / n, "netIncomePerShareTTM": profit / n, "freeCashFlowPerShareTTM": fcf / n,
               "cashPerShareTTM": cash / n, "dividendYieldTTM": 0.02, "dividendPerShareTTM": 0.02 * at,
               "netProfitMarginTTM": profit / sales, "enterpriseValueTTM": cap + debt, "marketCap": cap,
               "evToSalesTTM": (cap + debt) / sales, "evToFreeCashFlowTTM": (cap + debt) / fcf,
               "evToEBITDATTM": (cap + debt) / (2 * profit), "earningsYieldTTM": profit / cap,
               "freeCashFlowYieldTTM": fcf / cap, "workingCapitalTTM": cash / 2}
    figures = {k: repr(v) for k, v in figures.items()}
    return figures, {"price": str(price), "marketCap": repr(price * shares * listed), "country": country,
                     "isAdr": "true" if receipt else "false", "beta": "1.1"}


def night(companies: dict, currencies: dict, rates=RATES) -> dict:
    """{TICKER: the bulk pass's row} for {TICKER: `vendor(...)`}, as `fetch_bulk` puts it together."""
    out, held, wanted = {}, {}, set(companies)
    files = ((fb.RATIO_SPECS, None, ls.RATIO_FIELDS, 0), (fb.KEY_METRIC_SPECS, None, ls.METRIC_FIELDS, 0),
             (fb.PROFILE_SPECS, fb.PROFILE_TEXT, ls.PROFILE_FIELDS, 1))
    for specs, text, fields, part in files:
        fb._absorb([{"symbol": t, **rows[part]} for t, rows in companies.items()], specs, wanted, out, text, (fields, held))
    company = ls.worth(held)
    for t, row in out.items():
        row[ls.CARRIER] = ls.carried(t, held, currencies.get(t), rates, (), company.get(t))
    return out


def settled(sym, *, currency="USD", rates=RATES, cap=None, beside=None, **company):
    """One company's columns as the build writes them. `cap`: the market value the Screener shows beside them."""
    everyone = {sym: vendor(**company), **{t: vendor(**c) for t, c in (beside or {}).items()}}
    return ls.settle(sym, night(everyone, dict.fromkeys(everyone, currency), rates)[sym], cap)


APPLE = dict(price=344.0, shares=14_700, sales=480_000, profit=132_000, equity=113_000, cash=57_000, fcf=125_000,
             debt=55_000, eps=8.97)
#: A receipt is five home shares, and it trades 7% above them.
TSMC = dict(price=348.0, shares=5_186, rate=0.03, moved=1.07, sales=4_945_000, profit=2_548_000, equity=6_996_000,
            cash=4_017_000, fcf=1_502_000, debt=-2_556_000, country="TW", receipt=True)
#: FMP calls these two dollar reporters; their figures are in reais and rupees.
PETROBRAS = dict(price=16.6, shares=6_444, rate=0.18, sales=596_000, profit=142_000, equity=504_000, cash=62_600,
                 fcf=98_000, debt=326_000, country="BR", receipt=True)
INFOSYS = dict(price=11.6, shares=4_140, rate=0.012, sales=1_934_000, profit=314_000, equity=1_013_000, cash=390_000,
               fcf=330_000, debt=-250_000, country="IN", receipt=True)
#: The per-share figures and the EPS are four times what one receipt has.
SILICON_MOTION = dict(price=156.5, shares=33.6, per=0.25, sales=1_630, profit=315, equity=1_130, cash=845, fcf=200,
                      debt=-120, country="TW", receipt=True)
#: The per-share figures leave the second class out, the reported EPS does not.
GREIF = dict(price=59.4, shares=57.6, per=1 / 2.25, eps=4.37, sales=4_530, profit=268, equity=2_970, cash=306, fcf=290,
             debt=900)
INTERACTIVE_BROKERS = dict(price=81.8, shares=1_700, per=0.265, sales=11_600, profit=1_180, equity=6_200, eps=2.6,
                           outside=17_000, cash=20_900, fcf=15_000, debt=29_600)


def by_hand(c, rate, n):
    """The company's own figures in dollars for one listed share."""
    return {"revenue_ps": c["sales"] * rate / n, "book_value_ps": c["equity"] * rate / n, "cash_ps": c["cash"] * rate / n,
            "fcf_ps": c["fcf"] * rate / n}


def fits(row, price):
    """Each figure per share times its ratio is the listed price: no two columns of a row can say different things."""
    for figure, ratio in (("eps_ttm", "pe_ttm"), ("book_value_ps", "pb"), ("revenue_ps", "ps"), ("fcf_ps", "p_fcf")):
        assert row[figure] * row[ratio] == pytest.approx(price, rel=0.02), figure
    assert row["earnings_yield"] * row["pe_ttm"] == pytest.approx(100.0)
    assert row["fcf_yield"] * row["p_fcf"] == pytest.approx(100.0, rel=0.02)


# ── a company that reports in dollars ───────────────────────────────────────

def test_a_dollar_company_stays_as_it_is_and_shows_its_reported_diluted_eps():
    before = night({"AAPL": vendor(**APPLE)}, {"AAPL": "USD"})["AAPL"]
    row = ls.settle("AAPL", before, 344.0 * 14_700)
    assert row["eps_ttm"] == pytest.approx(8.97)                       # not the profit over the newest count, 8.98
    assert row["earnings_yield"] == pytest.approx(100 * 8.97 / 344.0)
    changed = {c for c in row if row[c] != before.get(c)}
    assert changed <= {"eps_ttm", "earnings_yield", "reporting_currency"} and ls.CARRIER not in row     # the rest to the digit
    fits(row, 344.0)


def test_the_companys_market_value_beside_it_changes_nothing_when_the_two_agree():
    assert settled("AAPL", cap=344.0 * 14_700 * 1.04, **APPLE) == settled("AAPL", **APPLE)


@pytest.mark.parametrize("moved", [1.06, 1.15, 0.8])
def test_a_price_that_moved_since_the_row_was_worked_out_moves_the_ratios(moved):
    row = settled("AAPL", **{**APPLE, "moved": moved})
    assert row["eps_ttm"] == pytest.approx(8.97) and row["pe_ttm"] == pytest.approx(344.0 / 8.97)
    assert row["enterprise_value"] == pytest.approx(344.0 * 14_700 + 55_000)
    fits(row, 344.0)
    # ... and a euro, worth nearly a dollar, is no explanation for it
    assert settled("AAPL", **{**APPLE, "moved": moved, "country": "DE"}) == {**row, "country": "DE"}


def test_a_cent_between_the_two_prices_leaves_the_vendors_ratios_alone():
    row = settled("AAPL", **{**APPLE, "moved": 1.015})
    assert row["pe_ttm"] == pytest.approx(344.0 / 1.015 / 8.97) and row["eps_ttm"] == pytest.approx(8.97)


# ── foreign companies ───────────────────────────────────────────────────────

def test_a_foreign_companys_money_is_in_dollars_per_receipt():
    row = settled("TSM", currency="TWD", **TSMC)
    for column, value in by_hand(TSMC, 0.03, 5_186).items():
        assert row[column] == pytest.approx(value), column
    assert row["eps_ttm"] == pytest.approx(2_548_000 * 0.03 / 5_186)
    assert row["enterprise_value"] == pytest.approx(348.0 * 5_186 - 2_556_000 * 0.03)
    assert row["ev_sales"] == pytest.approx(row["enterprise_value"] / (4_945_000 * 0.03))
    assert row["working_capital"] == pytest.approx(4_017_000 / 2 * 0.03)
    assert row["dividend_yield"] == pytest.approx(2.0 / 1.07)
    fits(row, 348.0)                                                   # at the price a member pays, 7% above home


@pytest.mark.parametrize("sym, company", [("PBR", PETROBRAS), ("INFY", INFOSYS)])
def test_a_row_called_dollars_and_written_in_the_home_currency_is_found_by_its_price(sym, company):
    row = settled(sym, currency="USD", **company)
    for column, value in by_hand(company, company["rate"], company["shares"]).items():
        assert row[column] == pytest.approx(value), column
    assert row["enterprise_value"] == pytest.approx(
        company["price"] * company["shares"] + company["debt"] * company["rate"])
    fits(row, company["price"])


def test_a_home_currency_worth_nearly_a_dollar_does_not_explain_a_price_that_moved():
    """A fifth up since the row was worked out, and a pound at $1.22: a British company that files in dollars stays in dollars."""
    row = settled("SHEL", rates={"GBP": 1.22}, price=75.0, shares=3_000, moved=1.2, sales=270_000, profit=15_000, equity=180_000,
                  cash=35_000, fcf=25_000, debt=40_000, country="GB", receipt=True)
    assert (row["eps_ttm"], row["pe_ttm"], row["revenue_ps"]) == pytest.approx((5.0, 15.0, 90.0))


def test_a_row_worked_out_for_another_number_of_shares_is_read_by_its_price():
    """Telefonica Brasil: the row is a home share's, a receipt is two of them."""
    vivo = dict(price=12.7, shares=1_600, rate=0.18, sales=63_000, profit=7_200, equity=66_900, cash=7_250, fcf=11_000,
                debt=13_000, country="BR", receipt=True)
    row = settled("VIV", currency="BRL", **{**vivo, "moved": 2.0, "per": 2.0, "valued": 2.0})
    for column, value in by_hand(vivo, 0.18, 1_600).items():
        assert row[column] == pytest.approx(value), column
    assert row["eps_ttm"] == pytest.approx(7_200 * 0.18 / 1_600)
    assert row["enterprise_value"] == pytest.approx(12.7 * 1_600 + 13_000 * 0.18)
    fits(row, 12.7)


def test_without_tonights_exchange_rates_the_price_still_says_what_the_row_is_in():
    row = settled("TSM", currency="TWD", rates={}, **TSMC)
    assert row["eps_ttm"] == pytest.approx(2_548_000 * 0.03 * 1.07 / 5_186)      # off by the receipt's premium at most
    fits(row, 348.0)


def test_without_the_list_of_currencies_the_country_says_it():
    assert settled("TSM", currency=None, **TSMC) == settled("TSM", currency="TWD", **TSMC)
    assert settled("AAPL", currency=None, **APPLE) == settled("AAPL", **APPLE)


def test_the_row_keeps_the_currency_of_the_statements():
    """What a past day is read with (asof_money). A filing of Petrobras is in dollars, whatever FMP's row is written in."""
    assert settled("TSM", currency="TWD", **TSMC)["reporting_currency"] == settled("TSM", currency=None, **TSMC)["reporting_currency"] == "TWD"
    assert settled("AAPL", **APPLE)["reporting_currency"] == settled("AAPL", currency=None, **APPLE)["reporting_currency"] == "USD"
    assert settled("PBR", **PETROBRAS)["reporting_currency"] == "USD"
    assert settled("TSM", currency=None, rates={}, **TSMC)["reporting_currency"] is None


def test_with_neither_a_receipts_figures_hold_and_the_companys_money_is_withheld():
    row = settled("TSM", currency=None, rates={}, **TSMC)
    fits(row, 348.0)
    assert "enterprise_value" not in row and "working_capital" not in row


def test_a_stock_whose_listing_was_not_answered_is_converted_at_the_rate():
    everyone = {"TSM": vendor(**TSMC)}
    everyone["TSM"][1].pop("price")
    row = ls.settle("TSM", night(everyone, {"TSM": "TWD"})["TSM"])
    assert row["revenue_ps"] == pytest.approx(4_945_000 * 0.03 / 5_186)
    assert row["pe_ttm"] == pytest.approx(348.0 / 1.07 / (2_548_000 * 0.03 / 5_186))


# ── whose shares ────────────────────────────────────────────────────────────

def test_figures_per_home_share_become_figures_per_receipt():
    n = SILICON_MOTION["shares"]
    row = settled("SIMO", **SILICON_MOTION)
    for column, value in by_hand(SILICON_MOTION, 1.0, n).items():
        assert row[column] == pytest.approx(value), column
    assert row["eps_ttm"] == pytest.approx(315 / n) and row["pe_ttm"] == pytest.approx(156.5 / (315 / n))
    assert row["peg"] == pytest.approx(row["pe_ttm"] / 10)
    fits(row, 156.5)


def test_a_company_without_sales_counts_its_shares_by_its_cash_flow():
    rows = {"SIMO": vendor(**SILICON_MOTION)}
    for gone in ("priceToSalesRatioTTM", "revenuePerShareTTM"):
        rows["SIMO"][0].pop(gone)
    row = ls.settle("SIMO", night(rows, {"SIMO": "USD"})["SIMO"])
    assert row["book_value_ps"] == pytest.approx(1_130 / 33.6) and row["eps_ttm"] == pytest.approx(315 / 33.6)


def test_an_eps_reported_per_listed_share_already_is_not_divided_again():
    row = settled("GEF", **GREIF)
    assert row["eps_ttm"] == pytest.approx(4.37) and row["pe_ttm"] == pytest.approx(59.4 / 4.37)
    for column, value in by_hand(GREIF, 1.0, 57.6).items():
        assert row[column] == pytest.approx(value), column
    fits(row, 59.4)


def test_a_receipts_eps_that_fits_neither_share_says_nothing():
    """Televisa: a loss in the statements, a profit per share in the vendor's P/E."""
    row = settled("TV", currency="MXN", price=1.95, shares=523, rate=0.05, per=1 / 104, eps=156.0, sales=57_000,
                  profit=-6_260, equity=101_000, cash=42_000, fcf=12_000, debt=57_000, country="MX", receipt=True)
    assert not {"eps_ttm", "pe_ttm", "peg", "earnings_yield"} & set(row)
    assert row["revenue_ps"] == pytest.approx(57_000 * 0.05 / 523) and row["pb"] == pytest.approx(1.95 * 523 / 5_050)


def test_a_companys_whole_sales_are_not_put_on_the_shares_the_public_holds():
    """Interactive Brokers: the listed shares own a quarter of the company. Their equity and their EPS are theirs; the
    sales, the cash and the free cash flow are everybody's."""
    row = settled("IBKR", cap=81.8 * 1_700 * 0.265, **INTERACTIVE_BROKERS)
    assert row["eps_ttm"] == pytest.approx(2.6)
    assert row["book_value_ps"] == pytest.approx(6_200 / (1_700 * 0.265))
    assert row["revenue_ps"] == pytest.approx(11_600 / 1_700) and row["cash_ps"] == pytest.approx(20_900 / 1_700)
    assert row["ps"] == pytest.approx(81.8 * 1_700 / 11_600)           # the whole company's value over its sales
    assert row["enterprise_value"] == pytest.approx(81.8 * 1_700 + 29_600)
    fits(row, 81.8)


def test_a_share_class_fmp_leaves_out_is_put_back_where_two_sources_count_it():
    """UPS: 100 million of its 850 million shares are not in FMP's market value; its per-share figures count them."""
    ups = dict(price=115.4, shares=851, valued=0.883, listed=0.883, sales=91_400, profit=4_420, equity=15_000, cash=6_840,
               fcf=5_500, debt=23_500)
    row = settled("UPS", cap=115.4 * 851, **ups)
    assert row["ps"] == pytest.approx(115.4 * 851 / 91_400)
    assert row["enterprise_value"] == pytest.approx(115.4 * 851 + 23_500)
    assert row["ev_sales"] == pytest.approx(row["enterprise_value"] / 91_400)
    fits(row, 115.4)
    # nobody else says so: FMP's own value stays
    alone = settled("UPS", cap=115.4 * 851 * 2, **ups)
    assert alone["ps"] == pytest.approx(115.4 * 851 * 0.883 / 91_400) and alone == settled("UPS", **ups)


def test_a_receipts_market_value_that_is_a_part_of_the_companys_is_put_right_or_withheld():
    """Coca-Cola FEMSA: FMP's ratios stand on a fortieth of the company, its listing on all of it."""
    femsa = dict(price=112.6, shares=210, rate=0.05, valued=0.025, sales=304_000, profit=24_300, equity=151_000,
                 cash=46_700, fcf=20_000, debt=41_600, country="MX", receipt=True)
    row = settled("KOF", currency="MXN", cap=112.6 * 210, **femsa)
    assert row["ps"] == pytest.approx(112.6 * 210 / (304_000 * 0.05))
    assert row["enterprise_value"] == pytest.approx(112.6 * 210 + 41_600 * 0.05)
    fits(row, 112.6)
    blind = settled("KOF", currency="MXN", **femsa)
    assert not {"ps", "p_fcf", "p_ocf", "fcf_yield", "enterprise_value", "ev_sales", "ev_ebitda", "ev_fcf"} & set(blind)
    assert blind["pe_ttm"] == row["pe_ttm"] and blind["pb"] == row["pb"]


def test_insiders_holding_the_rest_do_not_make_the_company_smaller():
    """Blackstone: the market value beside it counts the listed shares alone. Its sales are the whole company's."""
    blackstone = dict(price=115.0, shares=1_150, per=0.69, sales=14_600, profit=3_190, equity=7_900, outside=10_900,
                      cash=2_900, fcf=3_000, debt=11_000)
    assert settled("BX", cap=115.0 * 1_150 * 0.69, **blackstone) == settled("BX", **blackstone)


# ── the few the row counts wrong ────────────────────────────────────────────

def test_berkshires_b_share_is_a_fifteen_hundredth_of_the_a_share():
    a = dict(price=748_000.0, shares=1.438, sales=398_000, profit=77_700, equity=767_000, cash=380_000, fcf=21_000,
             debt=68_000)
    b = night({"BRK-B": vendor(**a)}, {"BRK-B": "USD"})["BRK-B"]
    b[ls.CARRIER]["price"] = 748_000.0 / 1500                          # FMP's row for the B share is the A share's
    row = ls.settle("BRK-B", b, 748_000.0 * 1.438)
    assert row["eps_ttm"] == pytest.approx(77_700 / 1.438 / 1500) and row["book_value_ps"] == pytest.approx(355.6, rel=1e-3)
    assert row["enterprise_value"] == pytest.approx(748_000.0 * 1.438 + 68_000)
    assert settled("BRK-A", **a)["eps_ttm"] == pytest.approx(77_700 / 1.438)


def test_a_correction_goes_quiet_when_the_vendor_makes_it():
    """Sumitomo Mitsui: a receipt is three fifths of a share, the row counts it as a half."""
    bank = dict(price=22.0, shares=6_330, rate=0.0064, sales=10_700_000, profit=1_660_000, equity=15_900_000,
                cash=69_000_000, fcf=2_000_000, debt=-15_000_000, country="JP", receipt=True)
    right = settled("SMFG", currency="JPY", **bank)
    assert right["eps_ttm"] == pytest.approx(1_660_000 * 0.0064 / 6_330)
    wrong = settled("SMFG", currency="JPY", **{**bank, "moved": 1.2, "per": 1.2, "valued": 1.2})
    for column in ("eps_ttm", "book_value_ps", "revenue_ps", "pe_ttm", "pb"):
        assert wrong[column] == pytest.approx(right[column]), column


# ── another security of the company ─────────────────────────────────────────

BANK = dict(price=13.5, shares=1_500, sales=11_400, profit=1_860, equity=24_000, cash=27_000, fcf=2_100, debt=27_000)


def note(price):
    """FMP's row for a preferred share or a note: the common share's, under its own price."""
    rows = vendor(**BANK)
    rows[1]["price"] = str(price)
    return rows


def test_a_preferred_share_does_not_carry_the_common_shares_earnings():
    row = ls.settle("HBANL", night({"HBANL": note(24.9), "HBAN": vendor(**BANK)}, {"HBANL": "USD", "HBAN": "USD"})["HBANL"])
    assert not set(ls.PER_SHARE + ls.OF_EARNINGS + ls.OF_CAP + ls.YIELDS + ("pb",)) & set(row)
    assert row["enterprise_value"] == pytest.approx(13.5 * 1_500 + 27_000)       # the company's own, as before
    # even at the common share's price it is another security
    near = ls.settle("HBANL", night({"HBANL": note(14.2), "HBAN": vendor(**BANK)}, {"HBANL": "USD", "HBAN": "USD"})["HBANL"])
    assert "eps_ttm" not in near


def test_a_common_class_with_such_a_letter_keeps_its_figures():
    rows = night({"GOOGL": vendor(**APPLE), "GOOG": vendor(**{**APPLE, "price": 340.0})}, {"GOOGL": "USD", "GOOG": "USD"})
    fits(ls.settle("GOOGL", rows["GOOGL"], 344.0 * 14_700), 344.0)
    fits(ls.settle("GOOGL", rows["GOOGL"]), 344.0)                     # also on a night without market values


ALL_OF_A_SHARE = ls.PER_SHARE + ls.OF_EARNINGS + ls.OF_CAP + ls.YIELDS + ("pb",)


@pytest.mark.parametrize("sym, price, cap", [
    ("STRC", 21.3, None),              # 1.58 times the common share, where another class might trade
    ("PPLC", 14.2, None), ("ONBPO", 14.2, 110.0),                      # 5% above it, as if the price had moved
    ("JSM", 13.5, 0.19 * 13.5 * 1_500)])                               # at its very price
def test_a_paper_without_a_telling_letter_is_told_by_its_market_value(sym, price, cap):
    """Strategy's preferred share, $249 million a day, showed the company's -60.50 a share as its own."""
    row = ls.settle(sym, night({sym: note(price), "HBAN": vendor(**BANK)}, {sym: "USD", "HBAN": "USD"})[sym], cap)
    assert not set(ALL_OF_A_SHARE) & set(row) and row["enterprise_value"] == pytest.approx(13.5 * 1_500 + 27_000)


@pytest.mark.parametrize("cap, price", [(0.21 * 13.5 * 1_500, 13.5), (13.5 * 1_500, 13.5), (9.0 * 1_500, 9.0), (None, 13.5)])
def test_a_common_class_and_the_common_share_itself_are_no_such_paper(cap, price):
    """TPG shows 0.45 of the company, Heico's second class trades at 0.74 of the first."""
    rows = night({"TPG": note(price), "HBAN": vendor(**BANK), "HBANL": note(24.9)}, dict.fromkeys(("TPG", "HBAN", "HBANL"), "USD"))
    assert ls.settle("TPG", rows["TPG"], cap)["eps_ttm"] == pytest.approx(1_860 / 1_500)


def test_the_companys_value_is_that_of_the_share_its_rows_were_worked_out_at():
    held = {}
    others = {"AAPL": vendor(**APPLE), "TSM": vendor(**TSMC), "TSMB": vendor(**TSMC)}         # one symbol; nothing at its price
    fb._absorb([{"symbol": t, **r[0], **r[1]} for t, r in {"STRC": note(21.3), "HBAN": vendor(**BANK), "HBANL": note(24.9), **others}.items()],
               {}, {"STRC", "HBAN", "HBANL", *others}, {}, None, ({**ls.PROFILE_FIELDS, **ls.RATIO_FIELDS}, held))
    held["STRC"]["listed_cap"], held["NONE"] = 1e9, {"price": 5.0}
    assert ls.worth(held) == pytest.approx(dict.fromkeys(("STRC", "HBAN", "HBANL"), 13.5 * 1_500))


def test_a_paper_of_a_company_asked_for_by_name_is_one_too():
    """Dillard's capital securities, $26.38: FMP divides that by the company's $43.72 a share, for a P/E of 0.6."""
    common, paper = by_name(BANK, now=13.5), by_name(BANK, now=2.7)
    late = {"DDS": common[0][ls.CARRIER][ls.LATE], "DDX": {**paper[0][ls.CARRIER][ls.LATE], "price": 2.6, "listed_cap": 2.6 * 1_500}}
    late["DDX"]["pb"], late["DDX"]["ps"] = (late["DDS"][k] * 2.6 / 13.5 for k in ("pb", "ps"))         # at its own price
    company = ls.worth({sym: {ls.LATE: fields} for sym, fields in late.items()})
    assert company == pytest.approx({"DDS": 13.5 * 1_500, "DDX": 13.5 * 1_500})
    rows = {sym: {**common[0], ls.CARRIER: {**common[0][ls.CARRIER], ls.LATE: late[sym], "company": company[sym]}} for sym in late}
    bars = {"DDS": common[1], "DDX": [{**b, "c": b["c"] * 2.6 / 13.5} for b in common[1]]}
    assert ls.settle("DDS", rows["DDS"], None, bars["DDS"])["eps_ttm"] == pytest.approx(1_860 / 1_500)
    assert not set(ALL_OF_A_SHARE) & set(ls.settle("DDX", rows["DDX"], None, bars["DDX"]))


def test_the_papers_of_dillards_trust_stay_blank_when_the_company_has_reported_again():
    """🔴 2026-12-31: Dillard's had its own row again, a quarter newer, so nothing tied the trust's to it any more: a P/E of 0.6."""
    row, bars = by_name(BANK, now=13.5)
    fields = {**row[ls.CARRIER][ls.LATE], "price": 2.6, "listed_cap": 2.6 * 1_500}
    fields["pb"], fields["ps"] = (fields[k] * 2.6 / 13.5 for k in ("pb", "ps"))                      # at its own price
    held = {"DDT": {ls.LATE: fields}, "DDS": {"equity": fields["equity"] * 0.8, "price": 13.5, "listed_cap": 13.5 * 1_500}}
    assert ls.worth(held) == {}
    row = {**row, ls.CARRIER: {**row[ls.CARRIER], ls.LATE: fields}}
    bars = [{**b, "c": b["c"] * 2.6 / 13.5} for b in bars]
    paper, other = (ls.settle(sym, row, None, bars) for sym in ("DDT", "A COMPANY"))
    company_s = {*ALL_OF_A_SHARE, *ls.OF_EV, "enterprise_value"} - {"dividend_yield"}
    assert not company_s & set(paper) and company_s <= set(other)
    assert paper["dividend_yield"] == pytest.approx(2.0) and paper["net_margin"] == other["net_margin"] and paper["reporting_currency"] == "USD"


def test_a_second_common_class_is_worked_out_at_its_own_price():
    """Heico's A share trades 26% under the other one, whose price its row was worked out at."""
    heico = dict(price=253.0, shares=139, moved=0.74, sales=5_400, profit=905, equity=5_100, cash=235, fcf=950, debt=2_200)
    row = settled("HEI-A", **heico)
    assert row["eps_ttm"] == pytest.approx(905 / 139) and row["pe_ttm"] == pytest.approx(253.0 / (905 / 139))
    assert row["enterprise_value"] == pytest.approx(253.0 * 139 + 2_200)
    fits(row, 253.0)


def test_a_row_of_nothing_like_the_listed_price_says_nothing_per_share():
    """The notes of a company whose own shares are not listed any more: nothing to compare them with but the price."""
    per_share = set(ls.PER_SHARE + ls.OF_EARNINGS + ls.OF_CAP + ls.YIELDS + ("pb",))
    assert not per_share & set(settled("XELLL", **{**APPLE, "moved": 0.28}))
    # FMP does not know a note's statements; a price 40% off could be a second class only where it does
    assert not per_share & set(settled("BHFAL", currency=None, **{**APPLE, "moved": 1.4}))
    assert per_share <= set(settled("HEI-A", currency="USD", **{**APPLE, "moved": 1.4}))


# ── the way it is wired ─────────────────────────────────────────────────────

def test_a_row_without_equity_or_sales_keeps_its_ratios():
    rows = {"X": vendor(**APPLE)}
    for gone in ("priceToBookRatioTTM", "priceToSalesRatioTTM"):
        rows["X"][0].pop(gone)
    row = ls.settle("X", night(rows, {"X": "USD"})["X"])
    assert row["pe_ttm"] == pytest.approx(344.0 / 8.97) and row["eps_ttm"] == pytest.approx(8.97)
    # in another currency its price is not known, so neither is the EPS; the P/E is a ratio and stands
    abroad = ls.settle("X", night(rows, {"X": "TWD"})["X"])
    assert abroad["pe_ttm"] == row["pe_ttm"] and "eps_ttm" not in abroad
    assert ls.settle("X", {"pe_ttm": 12.0, "beta": 1.1}) == {"pe_ttm": 12.0, "beta": 1.1}


# ── a company FMP calls stopped: its listing moved, and its row is asked for by name ───

SEEN = 1792179325       # 2026-10-16, 2:35 p.m. in New York


def by_name(company, *, close=None, now, seen=SEEN, last=20261228):
    """(its row of the bulk pass with only the profile, as `_ask_by_name` completes it, our bars since)."""
    figures, listing = vendor(**company)
    row, columns, fields = night({"ET": ({}, listing)}, {"ET": "USD"})["ET"], {}, {}
    for specs, names in ((fb.RATIO_SPECS, ls.RATIO_FIELDS), (fb.KEY_METRIC_SPECS, ls.METRIC_FIELDS)):
        fb._absorb([{"symbol": "ET", **figures}], specs, {"ET"}, columns, None, (names, fields))
    row[ls.CARRIER][ls.LATE] = {**fields["ET"], "price": company["price"], "listed_cap": company["price"] * company["shares"],
                                "seen": seen, ls.COLUMNS: columns["ET"]}
    close = company["price"] if close is None else close
    return row, [{"t": 20261015, "c": close * 1.3}, {"t": 20261016, "c": close}, {"t": 20261019, "c": close * 0.7}, {"t": last, "c": now}]


@pytest.mark.parametrize("cap", [None, 275.2 * 14_700])
def test_a_company_whose_listing_moved_is_worked_out_at_our_own_price(cap):
    row = ls.settle("ET", by_name(APPLE, now=275.2)[0], cap, by_name(APPLE, now=275.2)[1])
    assert row == pytest.approx(settled("ET", cap=cap, **{**APPLE, "price": 275.2, "moved": 0.8}))
    assert row["eps_ttm"] == pytest.approx(8.97) and row["pe_ttm"] == pytest.approx(275.2 / 8.97)
    assert row["enterprise_value"] == pytest.approx(275.2 * 14_700 + 55_000)
    assert row["dividend_yield"] == pytest.approx(2.0 / 0.8) and row["beta"] == 1.1
    fits(row, 275.2)


def test_a_price_seen_during_the_day_is_the_one_the_ratios_move_from():
    bulk, bars = by_name(APPLE, close=344.0 / 1.03, now=275.2)
    row = ls.settle("ET", bulk, None, bars)
    assert row["eps_ttm"] * row["pe_ttm"] == pytest.approx(275.2)


def test_the_companys_whole_value_is_a_witness_at_todays_price_too():
    """A class FMP leaves out of its ratios, on a listing it stopped following."""
    bulk, bars = by_name({**GREIF, "valued": 0.75}, now=59.4 * 0.7)
    row = ls.settle("ET", bulk, 59.4 * 0.7 * 57.6, bars)
    assert row["ps"] == pytest.approx(59.4 * 0.7 * 57.6 / 4_530)


@pytest.mark.parametrize("why", ["a reverse split since", "no close of ours that day", "too long ago", "the price halved",
                                 "the price doubled", "never seen", "no price", "no bars", "no close today"])
def test_an_old_row_our_price_does_not_vouch_for_says_nothing(why):
    more = {"a reverse split since": {"close": 344.0 * 3}, "too long ago": {"last": 20270510}, "the price halved": {"now": 170.0},
            "the price doubled": {"now": 690.0}, "never seen": {"seen": None}, "no close today": {"now": None}}.get(why, {})
    bulk, bars = by_name(APPLE, **{"now": 275.2, **more})
    if why == "no close of ours that day":
        bars.pop(1)
    if why == "no price":
        bulk[ls.CARRIER][ls.LATE]["price"] = None
    row = ls.settle("ET", bulk, 275.2 * 14_700, None if why == "no bars" else bars)
    assert row == {"beta": 1.1, "country": "US", "reporting_currency": "USD"}, why
    # ... where the same row a day before the limit does
    if why == "too long ago":
        assert "pe_ttm" in ls.settle("ET", *by_name(APPLE, now=275.2, last=20270504)[:1], None, by_name(APPLE, now=275.2, last=20270504)[1])


def test_the_build_hands_its_own_bars_over():
    from api.services.screener import snapshot_builder as b
    bulk, bars = by_name(APPLE, now=275.2)
    row = b.build_row("ET", [{**x, "o": x["c"], "h": x["c"], "l": x["c"], "v": 1_000_000} for x in bars], {}, {}, None, bulk)
    assert row["price"] == 275.2 and row["pe_ttm"] == pytest.approx(275.2 / 8.97)


def test_the_build_settles_the_row_with_the_market_value_beside_it():
    from api.services.screener import snapshot_builder as b
    bulk = night({"KOF": vendor(112.6, 210, rate=0.05, valued=0.025, sales=304_000, profit=24_300, equity=151_000,
                                cash=46_700, fcf=20_000, debt=41_600, country="MX", receipt=True)}, {"KOF": "MXN"})["KOF"]
    row = b.build_row("KOF", [], {}, {"market_cap": 112.6 * 210}, None, bulk)
    assert row["ps"] == pytest.approx(112.6 * 210 / 15_200) and row["market_cap"] == 112.6 * 210
    assert row["eps_ttm"] == pytest.approx(24_300 * 0.05 / 210) and row["beta"] == 1.1
    assert ls.CARRIER not in row and ls.CARRIER not in snapshot_db.COLUMNS and ls.CARRIER not in fb.COLUMNS_WRITTEN


# ── the count behind the market value ────────────────────────────────────────────────────────────────────────────────

M = 1e6
#: (stock, the source's shares, the listed class's, FMP's, its splits, the shares it should be), as they stood on
#: 2026-12-29, in millions. Magic Empire's $10.7 million is what it was worth the night before its split, too.
#: (the stock, the source's count, the printed one, FMP's, its splits, its count on the night before the last of them, of
#: today's shares, and the right one), in millions
PUT_RIGHT = [
    ("FLD", 55.06, 2.19, 2.29, [("2026-12-23", 0.04)], 2.2025, 2.2024),
    ("IGC", 116.69, 11.44, 11.67, [("2026-12-15", 0.1)], 11.6687, 11.669),
    ("MEGL", 65.06, 0.04, 0.0008, [("2026-12-17", 0.01)], 0.650641, 0.6506),       # sold shares since the 0.04 was filed
    ("COOT", 999.94, 0.84, 0.88, [("2026-12-18", 0.0125)], 12.49922, 12.49925),
    ("TDTH", 113.5465, 11.13, 0.6355, [("2026-12-28", 0.01)], 1.1355, 1.135465),        # both others counted something else
    ("ZCMD", 64.44, 4.44, 0.0002, [("2026-10-02", 0.5), ("2026-12-14", 0.012048)], 0.7764, 0.776373),
    ("POM", 35.97, 6.34, 8.59, [("2026-06-22", 0.0556), ("2026-10-21", 0.3)], 10.7898, 10.791),    # took the first in already
    ("LATE", 100.0, 5.0, 60.0, [("2026-10-21", 0.1), ("2026-12-21", 0.5)], 5.0, 5.0),              # took neither
    ("UNFOLLOWED", 55.06, 2.19, None, [("2026-12-23", 0.04)], 2.2025, 2.2024),
    ("SEGG", 4.205728, 0.73, 4.2057, [("2026-08-03", 1 / 7), ("2026-12-29", 1 / 6)], 0.700955, 0.700955),       # FMP is as late
    ("SNDK", 18.9, 151.2, 148.0, [("2026-11-20", 8.0)], 151.2, 151.2),
    ("OPTT", 9.005, 1.36, None, [("2026-12-14", 1 / 6.6)], 1.3644, 9.005 / 6.6),
    ("TINY", 0.5, 0.014, None, [("2026-12-23", 0.04)], 0.02, 0.02),                # $153,000
    ("COLB", 559.22, 276.32, 289.49, [], None, 276.32),
    ("AMRN", 42.04, 21.07, 21.08, [], None, 21.07),
    ("RML", 2593.51, 11.2, 13.03, [], None, 11.2),
    ("AMRO", 1188.84, 953.33, 29.0459, [], None, 29.721),                          # Australia's forty interests of a share
    ("BSBR", 7487.84, 3743.85, 5373.48, [], None, 3743.92),                        # a unit of two shares, and FMP counts neither
    ("AACG", 65.65, 31.8, 12.3582, [], None, 32.825),
    ("CNH", 1605.8, 1235.41, 1235.41, [], None, 1235.4),                       # its special voting shares in it
    ("CNH", 1540.0, 1169.6, 1169.6, [], None, 1184.7777),                            # and after it has bought some back
    ("FOXA", 567.9, 566.3, 347.66, [], None, 421.0),                             # of 2022, as the printed one is
    ("FOX", 567.9, 220.2, 445.72, [], None, 421.0),
]
LEFT_ALONE = [
    ("GMHS", 15.4707, 4.9, 7.6716, [("2026-12-14", 0.1)], 8.452),       # neither count of its nights is its own: 8.5 million by its reports
    ("GOOGL", 12153.0, 5820.0, 12153.0, [], None),                      # every class, and FMP says so
    ("SDHC", 50.81, 8.36, 8.37, [], None),                              # insiders' class, which FMP leaves out as well
    ("UHAL", 194.0, 19.21, 173.66, [("2026-12-01", 0.1)], 194.0),
    ("BXBL", 241.99, 9.5, 9.91, [], None),                              # merged into an empty company of ten million
    ("CWH", 103.4, 63.9, 63.9, [], None),
    ("AGCC", 42.8, 22.8, 22.8, [], None),
    ("OIG", 99.06, 39.12, 39.12, [], None),
    ("AKO-A", 157.8, 78.9, 78.9, [], None),
    ("VERX", 162.3, 79.5, 162.3, [], None),
    ("PAHC", 40.6, 20.3, 26.0, [], None),                               # twice, and FMP does not say once
    ("TGE", 20.47, 2.95, 2.95, [("2026-12-09", 0.0667)], 20.4729),      # it is in the count, and the printed one is the listed class
    ("ABTC", 72.82, 26.42, 60.0, [("2026-07-06", 0.0667)], 65.0),
    ("RMTX", 3.0925, 0.54, 0.5363, [("2026-11-25", 1 / 6)], 0.5363),    # merged into an empty company, of which the others still speak
    ("MERGED", 20.0, 0.54, 0.5363, [("2026-11-25", 1 / 6)], 0.5363),
    ("NO NIGHT", 55.06, 2.19, 2.29, [("2026-12-23", 0.04)], None),
    ("BORNE OUT", 4.205728, 1.2, 4.2057, [("2026-12-29", 1 / 6)], 0.700955),    # FMP says so, and the printed one is not the split's either
    ("BORNE OUT", 4.205728, 0.73, 4.2057, [("2026-12-29", 1 / 6)], 0.69),       # nor is the night before
    ("OPTT", 9.005, 5.16, None, [("2026-12-14", 1 / 6.6)], 1.3644),     # ten days later: it has sold shares, the old count is nearer
    ("NIVF", 0.526, 0.01, None, [("2026-12-28", 0.005)], 0.00263),      # 2,630 shares, $20,000: no company is worth that
    ("EARLY", 0.1616, 0.89, 0.04, [("2026-12-07", 1 / 22)], 0.1616 / 22),       # Abits: the split was in it before its day
    ("NOT YET", 1.9, 9.0, 20.0, [("2026-12-07", 3.0)], 1.9),
    ("LU", 865.0, 865.0, 8650.0, [("2026-10-23", 0.1)], 865.0),         # FMP is the one behind
    ("SES", 18.54, 311.99, 350.47, [("2026-12-29", 0.05)], 18.54),      # the other two are
    ("RIG", 2174.9, 2175.0, 1116.9, [], None),                          # bought Valaris, paid in shares
    ("JMIA", 133.63, 124.57, 62.28, [], None),
    ("CMCM", 31.04, 10.36, 0.61, [], None),                             # a receipt, three times
    ("TEO", 1000.0, 100.0, 700.0, [], None),                            # a receipt, and FMP is nearer to the source
    ("ALONE", 116.69, None, 11.67, [("2026-12-15", 0.1)], 11.669),
    ("AMRO", 28.85, 28.85, 29.05, [], None),                            # once the source counts its shares
    ("AMRO", 60.0, 28.85, 29.05, [], None),
    ("AMRO", 1188.84, 953.33, None, [], None),
    ("BSBR", 3743.85, 3743.85, 5373.48, [], None),
    ("AACG", 31.8, 31.8, 12.3582, [], None),
    ("AACG", 65.65, None, None, [], None),
    ("CNH", 1235.41, 1235.41, 1235.41, [], None),                       # once the source counts them right
    ("FOXA", 419.0, 566.3, 347.66, [], None),
    ("NOT CNH", 1605.846, 1235.41, 1235.41, [], None),
    ("JFIN", 52.3, 25.3, 51.3145, [], None),                            # the same quotient as ATA Creativity's: four shares each, and the printed ones are the listed class
]


#: (the stock, its size on a night before a split, its price, the printed count, that night's close of tonight's shares, whether
#: the count was the one of after the split already), sizes and counts in millions
NIGHTS_BEFORE = [
    ("VWAV", 0.009401, 0.0085, 113.4, 1.7, True),             # 1 for 200 on December 7
    ("ABTS", 0.013477, 0.0834, 19.55, 1.8348, True),
    ("VRAX", 0.1121, 0.3335, 1.34, 1.334, True),              # 1 for 4: by a quarter of the printed one
    ("GMHS", 6.977, 0.451, 49.0, 4.51, True),                 # a third of the printed one, or three times: both alike
    ("TWO CLASSES", 20.0, 8.0, 10.0, 80.0, True),
    ("TWO CLASSES", 200.0, 8.0, 10.0, 80.0, False),
    ("TDTH", 10.3285, 9.1, 1113.0, 9.1, False),               # its price had the split in it as well
    ("TDTH", 9.1857, 0.0809, 1113.0, 8.09, False),            # a tenth of the printed one, which counts something else
    ("COOT", 11.299, 0.0113, 67.11, 0.904, False),
    ("AZI", 5.4149, 0.0815, 66.35, 4.075, False),
    ("SNDK", 16.0, 160.0, 0.148, 20.0, False),                # eight for one, not taken in
    ("SNDK", 128.0, 160.0, 0.1, 20.0, True),
    ("A FIFTH MORE", 12.0, 10.0, 1.4, 8.4, False),            # too small a step to tell
    ("NO COUNT", 0.0094, 0.0085, None, 1.7, False),
    ("NO PRICE", 0.0094, None, 113.4, 1.7, False),
    ("NO CLOSE", 0.0094, 0.0085, 113.4, None, False),
]


@pytest.mark.parametrize("sym, size, price, printed, close, is_early", NIGHTS_BEFORE)
def test_a_night_that_had_the_split_in_its_count_alone_says_nothing(sym, size, price, printed, close, is_early):
    assert ls.early(size * M, price, printed and printed * M, close) is is_early


def _before(splits, night):
    """What the stock was worth on the night before the last split, at today's price; asked for that day only."""
    def value(day):
        assert day == max(d for d, _ in splits)
        return night and night * M * 7.65
    return value


@pytest.mark.parametrize("sym, n, listed, fmp, splits, night, right", PUT_RIGHT, ids=[c[0] for c in PUT_RIGHT])
def test_a_count_that_is_none_is_put_right(sym, n, listed, fmp, splits, night, right):
    """🔴 Seven stocks worth less than $45 million stood at $300 million to $1.8 billion for weeks after a reverse split: on
    top of every list of the day's largest moves among companies above $300 million."""
    raw = {"listed_cap": fmp and fmp * M * 7.3, "price": 7.3, "receipt": sym == "RML"}
    assert ls.counted(sym, n * M * 7.65, 7.65, listed * M, raw, lambda: splits, _before(splits, night)) == pytest.approx(right * M * 7.65)


@pytest.mark.parametrize("sym, n, listed, fmp, splits, night", LEFT_ALONE, ids=[c[0] for c in LEFT_ALONE])
def test_a_count_of_every_share_class_is_believed(sym, n, listed, fmp, splits, night):
    raw = {"listed_cap": fmp and fmp * M * 7.3, "price": 7.3, "receipt": sym in ("JMIA", "AKO-A", "CMCM", "TEO")}
    cap = n * M * 7.65
    assert ls.counted(sym, cap, 7.65, listed and listed * M, raw, lambda: splits, _before(splits, night)) == cap


def test_only_a_receipt_has_shares_at_home():
    raw = {"listed_cap": 13.03 * M * 3.31, "price": 3.31, "receipt": False}
    assert ls.counted("RML", 2593.51 * M * 3.31, 3.31, 11.2 * M, raw, list, None) == 2593.51 * M * 3.31


def test_the_splits_are_asked_for_only_where_a_count_is_in_doubt():
    def refuse():
        raise AssertionError("asked")

    for n, listed, fmp in ((100.0, 100.0, 20.0), (100.0, 85.0, 20.0), (100.0, None, 100.0)):
        assert ls.counted("AAA", n * M, 1.0, listed and listed * M, {"listed_cap": fmp * M, "price": 1.0}, refuse, refuse) == n * M
    with pytest.raises(AssertionError):
        ls.counted("AAA", 100 * M, 1.0, 20 * M, None, refuse, refuse)
    with pytest.raises(AssertionError):                                      # FMP may be as late with a split
        ls.counted("AAA", 100 * M, 1.0, 20 * M, {"listed_cap": 100 * M, "price": 1.0}, refuse, refuse)


@pytest.mark.parametrize("night, since, right", [
    (0.4504, 0.45, 0.4504),      # the first night since had the new count: the source has gone back to the old one
    (0.4504, 0.70, 0.4504),      # or the size of the day before, at a price that has fallen
    (0.4504, None, 10.7),        # tonight is the first night since
    (0.4504, 10.7, 10.7),        # the first night since says as much as tonight: the night before had the new count too early
    (0.42, 0.45, 10.7), (None, 0.45, 10.7)])
def test_a_count_with_none_printed_beside_it_needs_two_nights(night, since, right):
    """707 Cayman, 1 for 23.76 before December 28, 2026: $2.6 million on the 29th and $36 million on the 30th. No count is printed for it."""
    splits, asked = [("2026-12-28", 1 / 23.76), ("2026-07-01", 0.1)], []

    def after(day):
        asked.append(day)
        return since and since * M * 3.36

    for printed in (None, 0.0):
        got = ls.counted("JEM", 10.7 * M * 3.36, 3.36, printed, {}, lambda: splits, lambda day: night and night * M * 3.36, after=after)
        assert got == pytest.approx(right * M * 3.36, rel=1e-3)
    assert set(asked) <= {"2026-12-28"}
    # with a printed count the night since is not asked
    assert ls.counted("JEM", 10.7 * M * 3.36, 3.36, 0.5 * M, {}, lambda: splits, lambda day: 0.4504 * M * 3.36, after=lambda day: 1 / 0) == pytest.approx(0.4504 * M * 3.36, rel=1e-3)
    assert ls.counted("JEM", 10.7 * M * 3.36, 3.36, None, {}, lambda: splits, lambda day: 0.4504 * M * 3.36) == 10.7 * M * 3.36


@pytest.mark.parametrize("printed, older, right", [
    (None, 0.44, 0.4504), (None, 10.5, 10.7),                  # an older night before the split: alone it is enough, and the night since is not asked
    (0.5, 0.44, 0.4504), (0.5, None, 0.4504),
    (0.5, 10.5, 10.7),                                         # the last night had the new count early, and the printed one is no count of this company
    (6.0, 0.44, 10.7)])                                        # many shares sold since: the old count is the better one
def test_an_older_night_before_the_split_has_to_agree(printed, older, right):
    """FULC, 1 for 30 on December 15, 2026: the source had the new count two nights early, $9.9 million for a company of $297 million, and
    the right size after it. Measured from such a night that one looks like a size that has not taken the split in."""
    splits, asked = [("2026-12-28", 1 / 23.76)], []
    got = ls.counted("JEM", 10.7 * M * 3.36, 3.36, printed and printed * M, {}, lambda: splits, lambda day: 0.4504 * M * 3.36,
                     lambda day: asked.append(day) or (older and older * M * 3.36), lambda day: 1 / 0)
    assert got == pytest.approx(right * M * 3.36, rel=1e-3) and asked == ["2026-12-28"]


def _payouts(monkeypatch, special=(), splits=()):
    """What the reference data says of the year's special payouts and splits; returns what it was asked."""
    from api.services import reference_corp_actions as rca
    asked = []

    def answer(what, rows):
        def read(first, last, **kw):
            asked.append((what, first, last, kw))
            if isinstance(rows, Exception):
                raise rows
            return list(rows)
        return read

    monkeypatch.setattr(rca, "fetch_market_dividends_strict", answer("special", special))
    monkeypatch.setattr(rca, "fetch_confirmed_splits_strict", answer("splits", splits))
    return asked


def _serve(monkeypatch, client, special=(), splits=()):
    """`fetch_bulk` over two companies' files, with `client` answering for the currencies and the exchange rates."""
    _payouts(monkeypatch, special, splits)
    import contextlib
    from api.services import fmp_client

    files = {"TSM": vendor(**TSMC), "AAPL": vendor(**APPLE)}

    @contextlib.contextmanager
    def _open(path, params, timeout=None):
        if path.endswith("profile-bulk") and params["part"] != "0":
            yield None, 400, "past the end"
        else:
            part = 1 if path.endswith("profile-bulk") else 0
            yield [{"symbol": t, **rows[part]} for t, rows in files.items()], 200, ""

    monkeypatch.setenv("FMP_API_KEY", "x")
    monkeypatch.setattr(fb, "_open_bulk_csv", _open)
    monkeypatch.setattr(fb.time, "sleep", lambda *_: None)
    monkeypatch.setattr(fmp_client, "get_statement_symbols", client("currencies"))
    monkeypatch.setattr(fmp_client, "get_forex_quotes_batch", client("rates"))
    fb._CACHE.clear()
    failures: dict = {}
    rows = fb.fetch_bulk(["TSM", "AAPL"], failures=failures)
    fb._CACHE.clear()
    return {t: ls.settle(t, row) for t, row in rows.items()}, failures


class _Answer:
    def __init__(self, value, degraded=None):
        self.value, self.degraded = value, degraded


SERVED = {"currencies": [{"symbol": "TSM", "tradingCurrency": "USD", "reportingCurrency": "TWD"},
                         {"symbol": "AAPL", "tradingCurrency": "USD", "reportingCurrency": "USD"},
                         {"symbol": "ELSE", "reportingCurrency": None}, {"symbol": None, "reportingCurrency": "EUR"}],
          "rates": [{"symbol": "USDTWD", "price": 1 / 0.03}, {"symbol": "EURUSD", "price": 1.07},
                    {"symbol": "USDXXX", "price": 0}, {"symbol": "", "price": 2}]}


def test_the_pass_reads_the_currencies_and_the_rates_once_a_night(monkeypatch):
    asked = []

    def client(what):
        def read(*, timeout=None):
            asked.append((what, timeout))
            return _Answer(SERVED[what])
        return read

    rows, failures = _serve(monkeypatch, client)
    assert asked == [("currencies", fb._TIMEOUT), ("rates", fb._TIMEOUT)] and failures == {}
    assert rows["TSM"] == settled("TSM", currency="TWD", **TSMC) and rows["AAPL"] == settled("AAPL", **APPLE)


def test_a_refusal_is_asked_again_and_counted_when_it_stays(monkeypatch):
    left = {"currencies": 2, "rates": 99}

    def client(what):
        def read(*, timeout=None):
            left[what] -= 1
            if left[what] >= 0:
                raise RuntimeError("budget exhausted") if what == "currencies" else ValueError("down")
            return _Answer(SERVED[what])
        return read

    rows, failures = _serve(monkeypatch, client)
    assert left["currencies"] == -1 and left["rates"] == 96            # three tries each, no more
    assert set(failures) == {"fmp_exchange_rates"}
    fits(rows["TSM"], 348.0)                                           # the price says it
    assert rows["AAPL"] == settled("AAPL", **APPLE)


def _by_name(monkeypatch, listed, read, wanted=None, gone=()):
    """`fetch_bulk` over a night whose files hold `listed` = {FMP's symbol: (its rows, in the ratio files?, trading?)}, with
    `read(what, symbol)` answering for the companies asked by name. No exchange lists `gone` any more."""
    import contextlib
    from api.services import fmp_client
    from api.services.screener import screener_universe

    @contextlib.contextmanager
    def _open(path, params, timeout=None):
        if path.endswith("profile-bulk"):
            yield ([{"symbol": s, **rows[1], "isActivelyTrading": trading} for s, (rows, _, trading) in listed.items()], 200, "") \
                if params["part"] == "0" else (None, 400, "past the end")
        else:
            yield [{"symbol": s, **rows[0]} for s, (rows, filed, _) in listed.items() if filed], 200, ""

    asked, waited = [], []
    _payouts(monkeypatch)
    monkeypatch.setenv("FMP_API_KEY", "x")
    monkeypatch.setattr(screener_universe, "left", lambda names: [n for n in names if n in gone])
    monkeypatch.setattr(fb, "_open_bulk_csv", _open)
    monkeypatch.setattr(fb.time, "sleep", waited.append)
    monkeypatch.setattr(fmp_client, "get_statement_symbols", lambda *, timeout=None: _Answer(
        [{"symbol": s, "reportingCurrency": "USD"} for s in listed]))
    monkeypatch.setattr(fmp_client, "get_forex_quotes_batch", lambda *, timeout=None: _Answer(SERVED["rates"]))
    for what, name in (("ratios", "get_ratios_ttm"), ("metrics", "get_key_metrics_ttm"), ("quote", "get_quote")):
        def one(symbol, *, timeout=None, what=what):
            asked.append((what, symbol))
            assert timeout == fb._BY_NAME_TIMEOUT
            return _Answer(read(what, symbol))
        monkeypatch.setattr(fmp_client, name, one)
    fb._CACHE.clear()
    failures: dict = {}
    rows = fb.fetch_bulk(wanted or list(listed), failures=failures)
    fb._CACHE.clear()
    return rows, failures, asked, waited


def _answers(what, symbol):
    if what == "quote":
        return [{"symbol": symbol, "price": 344.0, "marketCap": 344.0 * 14_700, "timestamp": SEEN}]
    return [{"symbol": symbol, **{k: float(v) for k, v in vendor(**APPLE)[0].items()}}]


def test_only_a_stopped_company_without_a_row_is_asked_for_by_name(monkeypatch):
    company = vendor(**APPLE)
    listed = {"ET": (company, False, "false"), "AAPL": (company, True, "true"), "OLD": (company, True, "false"),
              "SPAC": (company, False, "true"), "ODD": (company, False, ""), "WHFCL": (company, False, "false")}
    rows, failures, asked, waited = _by_name(monkeypatch, listed, _answers)
    assert asked == [("ratios", "ET"), ("metrics", "ET"), ("quote", "ET")] and failures == {}
    # in no column until our price vouches for it
    assert ls.settle("ET", rows["ET"]) == {"beta": 1.1, "country": "US", "reporting_currency": "USD"} == ls.settle("SPAC", rows["SPAC"])
    bars = by_name(APPLE, now=275.2)[1]
    assert ls.settle("ET", rows["ET"], None, bars) == pytest.approx(settled("ET", **{**APPLE, "price": 275.2, "moved": 0.8}))
    assert ls.settle("AAPL", rows["AAPL"], None, bars) == settled("AAPL", **APPLE)     # a row of tonight's file is as it was


def test_the_nights_files_say_which_symbols_are_one_company(monkeypatch):
    listed = {"HBAN": (vendor(**BANK), True, "true"), "STRC": (note(21.3), True, "true"), "AAPL": (vendor(**APPLE), True, "true")}
    rows, _, _, _ = _by_name(monkeypatch, listed, _answers)
    assert "eps_ttm" not in ls.settle("STRC", rows["STRC"]) and ls.settle("STRC", rows["STRC"], 21.3 * 1_500)["eps_ttm"]
    assert ls.settle("HBAN", rows["HBAN"])["eps_ttm"] and ls.settle("AAPL", rows["AAPL"])["eps_ttm"]


def test_an_empty_budget_is_waited_for_and_no_other_refusal_is(monkeypatch):
    from api.services import provider_errors as pe
    company, left = vendor(**APPLE), {"budget": 5}
    listed = {s: (company, False, "false") for s in ("AAA", "ET", "BAD")}

    def read(what, symbol):
        if symbol == "BAD":
            raise pe.ProviderNotFound("no row", vendor="fmp")
        if symbol == "ET" and what == "metrics" and left["budget"]:
            left["budget"] -= 1
            raise pe.ProviderRateLimited("local FMP budget exhausted", vendor="fmp")
        return _answers(what, symbol)

    rows, failures, asked, waited = _by_name(monkeypatch, listed, read)
    assert failures == {"fmp_by_name": {"ProviderNotFound": 1}}
    assert asked.count(("ratios", "BAD")) == 1 and ("quote", "BAD") not in asked and asked.count(("metrics", "ET")) == 6
    assert {s for s, r in rows.items() if ls.LATE in r[ls.CARRIER]} == {"AAA", "ET"}
    assert waited.count(fb._GAP_SECONDS) == 3 + 5                       # the pass's own three, and one for each refusal


def test_the_wait_ends_and_the_night_goes_on(monkeypatch):
    from api.services import provider_errors as pe
    clock = {"now": 1000.0}
    monkeypatch.setattr(fb.time, "monotonic", lambda: clock.__setitem__("now", clock["now"] + 30) or clock["now"])
    company = vendor(**APPLE)
    listed = {s: (company, False, "false") for s in ("AAA", "BBB", "CCC")} | {"AAPL": (company, True, "true")}

    def read(what, symbol):
        if symbol != "AAA":
            raise pe.ProviderRateLimited("local FMP budget exhausted", vendor="fmp")
        return _answers(what, symbol)

    rows, failures, asked, _ = _by_name(monkeypatch, listed, read)
    assert failures == {"fmp_by_name": {"ProviderRateLimited": 1}} and not [a for a in asked if a[1] == "CCC"]
    assert 5 < len([a for a in asked if a[1] == "BBB"]) < 12
    assert ls.LATE in rows["AAA"][ls.CARRIER] and ls.LATE not in rows["BBB"][ls.CARRIER] and rows["AAPL"]["pe_ttm"]


def test_a_file_that_calls_the_whole_market_stopped_does_not_cost_the_budget(monkeypatch):
    listed = {f"S{n:03}": (vendor(**APPLE), False, "false") for n in range(fb._BY_NAME_MAX + 40)}
    _, _, asked, _ = _by_name(monkeypatch, listed, _answers)
    assert len({symbol for _, symbol in asked}) == fb._BY_NAME_MAX


def test_who_is_still_listed_is_asked_for_first(monkeypatch, caplog):
    """The build of 2026-12-30 went by the alphabet, 421 of 442 names had left their exchange, and it never came to SUN."""
    caplog.set_level("INFO", logger=fb.log.name)
    gone = {f"A{n:03}" for n in range(fb._BY_NAME_MAX + 40)}
    listed = {s: (vendor(**APPLE), False, "false") for s in ("SUN", *gone, "USAC", "BH-A")}
    rows, _, asked, _ = _by_name(monkeypatch, listed, _answers, gone=gone)
    names = list(dict.fromkeys(symbol for _, symbol in asked))
    assert names == ["BH-A", "SUN", "USAC", *sorted(gone)[:fb._BY_NAME_MAX - 3]] and ls.LATE in rows["USAC"][ls.CARRIER]
    assert f"{fb._BY_NAME_MAX} of {len(gone) + 3} answered, 3 of them still listed" in caplog.text


def test_a_share_class_is_looked_up_the_way_fmp_writes_it(monkeypatch):
    company = vendor(**APPLE)
    listed = {s: (company, True, "true") for s in ("LEN-B", "BRK-B", "AAPL")} | {"BH-A": (company, False, "false")}
    rows, _, asked, _ = _by_name(monkeypatch, listed, _answers, wanted=["LEN.B", "BRK-B", "AAPL", "BH.A", "NONE.X"])
    assert set(rows) == {"LEN.B", "BRK-B", "AAPL", "BH.A"} and rows["LEN.B"]["pe_ttm"] and {s for _, s in asked} == {"BH-A"}
    assert ls.settle("LEN.B", rows["LEN.B"])["reporting_currency"] == "USD"


def test_an_empty_answer_is_a_miss_with_its_reason(monkeypatch):
    rows, failures = _serve(monkeypatch, lambda what: lambda *, timeout=None: _Answer(None, "cached_forbidden"))
    assert failures == {"fmp_reporting_currency": {"cached_forbidden": 1}, "fmp_exchange_rates": {"cached_forbidden": 1}}
    fits(rows["TSM"], 348.0)
    assert rows["AAPL"] == settled("AAPL", **APPLE)


def test_the_rates_are_dollars_per_unit_whichever_way_round_they_are_quoted(monkeypatch):
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_forex_quotes_batch", lambda *, timeout=None: _Answer(SERVED["rates"]))
    assert fb._dollar_rates({}) == pytest.approx({"TWD": 0.03, "EUR": 1.07})


# ── a payout that is made once ──────────────────────────────────────────────────────────────────────────────────────────

def _yield(one_time, **company):
    """The yield of a company that paid $6.88 a share in twelve months, 2.0% of its price, `one_time` of it called special."""
    row = night({"AAPL": vendor(**{**APPLE, **company})}, {"AAPL": "USD"})["AAPL"]
    row[ls.CARRIER] = {**row[ls.CARRIER], "one_time": one_time}
    return ls.settle("AAPL", row)["dividend_yield"]


@pytest.mark.parametrize("one_time, left", [
    ((), 6.88), ((5.0,), 1.88), ((1.0, 2.0), 3.88),
    ((6.88,), 0.0), ((6.92,), 0.0),                         # all of it, to a cent or two
    ((7.0,), 6.88), ((1.0, 6.5), 5.88), ((5.0, 5.0), 1.88),     # one the vendor's sum does not hold yet
])
def test_a_payout_a_company_calls_special_is_no_part_of_its_yield(one_time, left):
    """🔴 Costco 3.4% with a regular $5.71 a share on $1,053, Vistance 359% on top of every list of the highest yields."""
    assert _yield(one_time) == pytest.approx(2.0 * left / 6.88)


def test_costcos_yield_is_what_a_holder_is_paid_a_year():
    raw = {"paid": 35.71, "one_time": (30.0,), "country": "US"}
    assert 3.391005 * ls.regular(raw) == pytest.approx(0.54, abs=0.005)
    assert ls.regular({"paid": 0.14, "one_time": (1.5,), "country": "US"}) == 1.0                   # Slide Insurance
    assert ls.regular({"paid": 21.25, "one_time": (10.25, 11.0), "country": "US"}) == 0.0           # Array Digital
    assert ls.regular({"paid": None, "one_time": (1.0,), "country": "US"}) == ls.regular({"paid": 0.0, "one_time": (1.0,), "country": "US"}) == 1.0


def test_abroad_the_word_special_says_nothing():
    """Petrobras, Ryanair and Autohome: every ordinary dividend of theirs is on the list of special ones."""
    assert _yield((5.0,), country="BR") == pytest.approx(2.0) and _yield((5.0,), country="") == pytest.approx(2.0)


@pytest.mark.parametrize("ticker, shares, size", [
    ("TXCP", 42.43e6, 3475.017e6), ("AVRX", 0.0, None), ("AVRX", -1.0, None), ("AVRX", None, None), ("CTGG", 42.43e6, None)])
def test_a_ticker_the_source_does_not_count_yet_is_worth_the_count_we_print(ticker, shares, size):
    """A note carries its company's count: CTGG's $25 is no price of a share of it."""
    assert ls.as_printed(ticker, shares, 81.9) == (size and pytest.approx(size))


def test_the_yield_moves_with_the_price_beside_it():
    # the vendor worked the row out at $299.13: 2% of it is $5.98 a share, $0.98 of it paid regularly, on the $344 of today
    assert _yield((5.0,), moved=1.15) == pytest.approx(100 * (0.02 * 344.0 / 1.15 - 5.0) / 344.0)


def _calm(what):
    return lambda *, timeout=None: _Answer(SERVED[what])


def test_the_pass_reads_a_years_special_payouts_per_share_as_shares_are_counted_today(monkeypatch):
    from datetime import date, timedelta
    pay = lambda t, day, amount, currency="USD": {"ticker": t, "ex_dividend_date": day, "cash_amount": amount, "currency": currency}
    special = [
        pay("AAPL", "2026-11-24", 1.0), pay("AAPL", "2026-03-03", 5.0), pay("AAPL", "2026-08-01", 0.0), pay("AAPL", "2026-08-02", None),
        pay("AAPL", "2026-09-01", 900.0, "JPY"), pay("BF.B", "2026-05-01", 1.5)]
    splits = [{"ticker": "AAPL", "execution_date": "2026-03-24", "split_from": 1, "split_to": 4},
              {"ticker": "ELSE", "execution_date": "2026-12-24", "split_from": 1, "split_to": 10},
              {"ticker": "BF.B", "execution_date": "2026-05-01", "split_from": 1, "split_to": 10},      # it was paid on the new shares
              {"ticker": "AAPL", "execution_date": "2026-10-24", "split_from": None, "split_to": 4}]
    asked = _payouts(monkeypatch, special, splits)
    assert fb._one_time_payouts({}) == {"AAPL": (1.25, 1.0), "BF-B": (1.5,)}
    year = (date.today() - timedelta(days=365)).isoformat(), date.today().isoformat()
    assert asked == [("special", *year, {"kind": "SC"}), ("splits", *year, {})]
    rows, failures = _serve(monkeypatch, _calm, special, splits)
    assert failures == {} and rows["AAPL"]["dividend_yield"] == pytest.approx(2.0 * (6.88 - 2.25) / 6.88)
    assert rows["TSM"] == settled("TSM", currency="TWD", **TSMC)


def test_without_a_special_payout_no_split_is_asked_for(monkeypatch):
    asked = _payouts(monkeypatch)
    assert fb._one_time_payouts({}) == {} and [a[0] for a in asked] == ["special"]


@pytest.mark.parametrize("down", ["special", "splits"])
def test_a_night_without_the_list_of_payouts_shows_the_vendors_yield_and_says_so(monkeypatch, down):
    from api.services import reference_corp_actions as rca
    paid = [{"ticker": "AAPL", "ex_dividend_date": "2026-03-03", "cash_amount": 5.0, "currency": "USD"}]
    out = rca.CorpActionsUnavailable("down")
    rows, failures = _serve(monkeypatch, _calm, out if down == "special" else paid, out)
    assert failures == {"one_time_payouts": {"CorpActionsUnavailable": 1}}
    assert rows["AAPL"] == settled("AAPL", **APPLE)
