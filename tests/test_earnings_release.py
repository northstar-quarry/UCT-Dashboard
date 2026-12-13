"""Figures read from an earnings release, trusted only when its year-ago column is the record's."""
import pytest

from api.services import earnings_release as er


def table(head, rows):
    """An HTML table: heading rows of plain cells, then (label, [cells]) rows, in a release's style."""
    out = ["<table>"]
    for h in head:
        out.append("<tr>" + "".join(f"<td>{c}</td>" for c in h) + "</tr>")
    for label, cells in rows:
        out.append("<tr><td>" + label + "</td>" + "".join(f"<td>$</td><td>{c}</td>" for c in cells) + "</tr>")
    out.append("</table>")
    return "".join(out)


STATEMENT = table(
    [["(in thousands, except per share)"], ["", "Three Months Ended", "Nine Months Ended"],
     ["", "September 30, 2026", "September 30, 2025", "September 30, 2026", "September 30, 2025"]],
    [("Net sales", ["727,032", "684,412", "2,061,000", "1,950,100"]),
     ("Cost of sales", ["560,000", "520,000", "1,600,000", "1,500,000"]),
     ("Net income per share:", []),
     ("Basic", ["0.98", "0.96", "2.80", "2.70"]),
     ("Diluted", ["0.97", "0.95", "2.78", "2.68"]),
     ("Weighted average diluted shares", ["57,000", "58,000", "57,100", "58,100"])])
AGO = {"revenue_actual": 684_412_000, "eps_gaap": 0.95}


def test_a_statement_whose_year_ago_column_is_ours_is_read():
    assert er.read(STATEMENT, AGO, 2026) == {"revenue_actual": 727_032_000, "eps_gaap": 0.97}


def test_the_units_are_whatever_makes_the_year_ago_figure_ours():
    millions = STATEMENT.replace("727,032", "727.0").replace("684,412", "684.4")
    assert er.read(millions, AGO, 2026)["revenue_actual"] == pytest.approx(727.0e6)


def test_nothing_is_read_without_the_year_ago_quarter():
    assert er.read(STATEMENT, {}, 2026) == {}
    assert er.read(STATEMENT, {"revenue_actual": 700_000_000, "eps_gaap": 0.80}, 2026) == {}


def test_each_figure_stands_on_its_own_proof():
    assert er.read(STATEMENT, {"revenue_actual": 684_412_000, "eps_gaap": 0.50}, 2026) == {"revenue_actual": 727_032_000}
    assert er.read(STATEMENT, {"revenue_actual": 1, "eps_gaap": 0.95}, 2026) == {"eps_gaap": 0.97}


def test_a_sequential_column_between_is_passed_over():
    seq = table([["", "Q3 2026", "Q2 2026", "Q3 2025"]],
                [("Total revenues", ["727,032", "710,000", "684,412"]), ("Diluted earnings per share", ["0.97", "0.88", "0.95"])])
    assert er.read(seq, AGO, 2026) == {"revenue_actual": 727_032_000, "eps_gaap": 0.97}


def test_a_trend_table_oldest_first_is_not_read():
    trend = table([["", "Q3 2025", "Q4 2025", "Q1 2026", "Q2 2026", "Q3 2026"]],
                  [("Diluted earnings per share", ["0.80", "0.95", "0.70", "0.88", "0.97"])])
    assert er.read(trend, AGO, 2026) == {}                    # AMZN 2026-10-29: read 1.95's neighbour


def test_a_table_of_last_years_quarter_is_not_read():
    fx = table([["Quarter Ended September 30, 2025"], ["", "2024", "2025"]],
               [("Total revenues", ["600,000", "684,412"])])
    assert er.read(fx, AGO, 2026) == {}                       # GOOGL 2026-10-28's currency table
    later = table([["Quarter Ended September 30, 2025"], ["", "2025", "2024"]],
                  [("Total revenues", ["650,000", "684,412"])])
    assert er.read(later, AGO, 2026) == {}                    # newest first, but last year's quarter


def test_a_share_count_is_not_eps():
    only_shares = table([["", "2026", "2025"]], [("Diluted shares used in per share computation", ["0.97", "0.95"])])
    assert er.read(only_shares, AGO, 2026) == {}


def test_two_witnesses_that_disagree_cancel_the_figure():
    other = table([["", "2026", "2025"]], [("Total revenues", ["800,000", "684,412"])])
    assert "revenue_actual" not in er.read(STATEMENT + other, AGO, 2026)


def test_the_finest_witness_gives_the_figure():
    summary = table([["($ in billions)"], ["", "Q3 2026", "Q3 2025"]], [("Revenue", ["0.73", "0.684"])])
    assert er.read(summary + STATEMENT, AGO, 2026)["revenue_actual"] == 727_032_000


@pytest.mark.parametrize("cell,value", [("1,234.5", 1234.5), ("(0.42)", -0.42), ("$ 12", 12.0), ("—", None), ("16%", None)])
def test_reading_a_cell(cell, value):
    assert er._num(cell) == value


def test_a_negative_split_across_cells_is_read():
    t = table([["", "2026", "2025"]], [("Diluted", ["(0.12", ")", "(0.30", ")"])])
    rows = er._rows(er.tables("<p>Net loss per share</p>" + t)[0])
    assert rows[-1] == ("Diluted", [-0.12, -0.30])


def test_with_no_gaap_figure_held_the_record_s_own_eps_proves_the_row():
    assert er.read(STATEMENT, {"revenue_actual": 684_412_000, "eps_actual": 0.95}, 2026)["eps_gaap"] == 0.97
    assert "eps_gaap" not in er.read(STATEMENT, {"revenue_actual": 684_412_000, "eps_gaap": 0.50, "eps_actual": 0.95}, 2026)


@pytest.mark.parametrize("label", ["Revenue ................................", "Total investment income", "Revenues, net"])
def test_the_ways_a_release_names_its_revenue(label):
    t = table([["", "2026", "2025"]], [(label, ["727,032", "684,412"])])
    assert er.read(t, AGO, 2026) == {"revenue_actual": 727_032_000}


@pytest.mark.parametrize("label", ["Cost of revenue", "Collaboration revenue", "Total investment income from non-affiliates"])
def test_a_part_of_revenue_is_not_revenue(label):
    t = table([["", "2026", "2025"]], [(label, ["727,032", "684,412"])])
    assert er.read(t, AGO, 2026) == {}
