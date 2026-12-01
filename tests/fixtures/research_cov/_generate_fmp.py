"""Deterministic generator for the FMP-shaped fixtures in research_cov/ and broker_estimates/. SYNTHETIC values only.

Run from the repo root:  python tests/fixtures/research_cov/_generate_fmp.py

These files used to be live FMP recordings. A public repository cannot redistribute a vendor's payloads, so each one is
now generated here with FMP's FIELD NAMES and types (the shape the parsers read) and invented values: a fictional
company ("Example Holdings Inc."), fictional people, and round figures. The symbol is kept as AAPL/MSFT only because
the tests request those tickers, and the period-end dates are kept because the fiscal-label tests key on the calendar.
Nothing here describes a real company, person or analyst estimate.

Writes (byte-for-byte, 1-space JSON + newline, the layout of the recordings they replace):
  research_cov/fmp_analyst_estimates_quarter_AAPL.json and broker_estimates/fmp_analyst_estimates_quarter_AAPL.json
  research_cov/fmp_key_executives_AAPL.json, research_cov/fmp_key_executives_MSFT.json
  research_cov/fmp_exec_comp_AAPL.json
"""
from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIX = HERE.parent

# ── analyst estimates (FMP /stable/analyst-estimates?period=quarter) ─────────────────────────────────────────────────
Q_DATES = ["2028-09-27", "2028-06-27", "2028-03-27", "2027-12-27", "2027-09-27", "2027-06-27", "2027-03-27",
           "2026-12-27", "2026-09-27", "2026-06-27", "2026-03-28", "2025-12-27"]          # newest first, as FMP sends


def estimate_row(i: int, date: str) -> dict:
    k = len(Q_DATES) - 1 - i                    # 0 for the oldest row
    rev = 100_000_000_000 + k * 1_000_000_000
    eps = round(1.10 + k * 0.10, 2)
    return {
        "symbol": "AAPL", "date": date,
        "revenueLow": rev - 2_000_000_000, "revenueHigh": rev + 2_000_000_000, "revenueAvg": rev,
        "ebitdaLow": rev // 4 - 1_000_000_000, "ebitdaHigh": rev // 4 + 1_000_000_000, "ebitdaAvg": rev // 4,
        "ebitLow": rev // 5 - 1_000_000_000, "ebitHigh": rev // 5 + 1_000_000_000, "ebitAvg": rev // 5,
        "netIncomeLow": rev // 6 - 1_000_000_000, "netIncomeHigh": rev // 6 + 1_000_000_000, "netIncomeAvg": rev // 6,
        "sgaExpenseLow": 6_000_000_000, "sgaExpenseHigh": 8_000_000_000, "sgaExpenseAvg": 7_000_000_000,
        "epsAvg": eps, "epsHigh": round(eps + 0.25, 2), "epsLow": round(eps - 0.25, 2),
        "numAnalystsRevenue": 17, "numAnalystsEps": 20,
    }


def estimates() -> list[dict]:
    return [estimate_row(i, d) for i, d in enumerate(Q_DATES)]


# ── key executives (FMP /stable/key-executives) ──────────────────────────────────────────────────────────────────────
# (title, name, pay, gender, yearBorn). titleSince is null on every row, as on the recording this replaces.
_EXECS_A = [
    ("Chief Executive Officer & Director", "Alex J. Sample", 3_000_000, "male", 1960),
    ("Senior Vice President & Chief Financial Officer", "Riley M. Park", 1_000_000, "female", 1970),
    ("Senior Vice President, General Counsel & Secretary", "Jordan K. Example", 1_000_000, "female", 1964),
    ("Chief Operating Officer", "Casey T. Fixture", 1_000_000, "male", 1966),
    ("Senior Vice President of Retail & People", "Morgan B. Lee", 1_000_000, "female", 1968),
    ("Vice President of Corporate Development", "Pat Placeholder", None, "male", None),
    ("Senior Vice President of Hardware Engineering", "Drew Synth", None, "male", 1972),
    ("Senior Vice President of Software Engineering", "Taylor Mock", None, "male", 1969),
    ("Senior Vice President of Services", "Quinn Dummy", None, "male", None),
    ("Chief Accounting Officer", "Sam Stub", 500_000, "female", 1975),
    ("Senior Vice President of Marketing", "Jamie Ersatz", 500_000, "male", 1971),
    ("Senior Vice President of Operations", "Robin Sampleton", 500_000, "male", 1967),
    ("Vice President of Investor Relations", "Avery Testcase", None, "female", None),
    ("Head of Design", "Charlie Dataless", None, "male", 1976),
    ("Senior Vice President of Machine Learning", "Kendall Notreal", 500_000, "male", 1973),
    ("Vice President of Environment & Policy", "Reese Imaginary", None, "female", None),
    ("Senior Vice President of Platform Architecture", "Skyler Madeup", None, "male", 1965),
    ("Director of Communications", "Rowan Example", 500_000, None, None),
]
_EXECS_M = [
    ("Chairman & Chief Executive Officer", "Logan P. Mockley", 2_000_000, "male", 1967),
    ("Executive Vice President & Chief Financial Officer", "Harper Q. Fakename", 1_000_000, "female", 1970),
    ("Vice Chair & President", "Emerson Placeholder", 1_000_000, "male", 1959),
    ("Executive Vice President & Chief Commercial Officer", "Finley Sample", 1_000_000, "female", 1966),
    ("Executive Vice President, Chief People Officer", "Hayden Stubbs", None, "female", 1971),
    ("Corporate Vice President & Chief Accounting Officer", "Parker Synthwell", None, "female", None),
    ("Executive Vice President of Cloud", "Sawyer Fixtures", None, "male", 1968),
    ("Executive Vice President of Devices", "Blake Testerson", None, "male", 1972),
    ("Corporate Vice President of Investor Relations", "Dakota Example", None, None, None),
    ("General Counsel", "Elliot Notreal", 500_000, "male", 1965),
]


def key_execs(rows) -> list[dict]:
    return [{"title": t, "name": n, "pay": p, "currencyPay": "USD", "gender": g, "yearBorn": y,
             "titleSince": None, "active": True} for t, n, p, g, y in rows]


# ── executive compensation (FMP /stable/governance-executive-compensation) ───────────────────────────────────────────
_CIK = "0009999999"
_COMP_2025 = [   # (nameAndPosition, salary, bonus, stockAward, incentive, other) -- newest year, six distinct rows
    ("Alex Sample Chief Executive Officer", 3_000_000, 0, 50_000_000, 10_000_000, 1_000_000),
    ("Riley Park Senior Vice President, Chief Financial Officer", 1_000_000, 0, 20_000_000, 4_000_000, 100_000),
    ("Jordan Example Senior Vice President, General Counsel and Secretary", 1_000_000, 0, 20_000_000, 4_000_000, 90_000),
    ("Casey Fixture Chief Operating Officer", 1_000_000, 0, 20_000_000, 4_000_000, 80_000),
    ("Morgan Lee Senior Vice President, Retail and People", 1_000_000, 0, 20_000_000, 4_000_000, 70_000),
    ("Former Officer Example Former Senior Vice President", 500_000, 0, 10_000_000, 2_000_000, 60_000),
]
_COMP_2024 = [
    ("Alex Sample Chief Executive Officer", 3_000_000, 0, 45_000_000, 9_000_000, 900_000),
    ("Riley Park Senior Vice President, Chief Financial Officer", 900_000, 0, 18_000_000, 3_600_000, 90_000),
    ("Jordan Example Senior Vice President, General Counsel and Secretary", 900_000, 0, 18_000_000, 3_600_000, 80_000),
    ("Casey Fixture Chief Operating Officer", 900_000, 0, 18_000_000, 3_600_000, 70_000),
    ("Morgan Lee Senior Vice President, Retail and People", 900_000, 0, 18_000_000, 3_600_000, 60_000),
    ("Former Officer Example Former Senior Vice President", 900_000, 0, 18_000_000, 3_600_000, 50_000),
    ("Departed Officer Example Former Chief Financial Officer", 900_000, 0, 18_000_000, 3_600_000, 40_000),
    ("Alex Sample Chief Executive Officer", 3_000_000, 0, 45_000_000, 9_000_000, 900_000),       # a repeated row
    ("Riley Park Senior Vice President, Chief Financial Officer", 900_000, 0, 18_000_000, 3_600_000, 90_000),
]


def _comp_rows(rows, year, filing_date, seq):
    out = []
    acc = f"0000000000-{str(year + 1)[2:]}-{seq:06d}"
    link = f"https://www.sec.gov/Archives/edgar/data/9999999/{acc.replace('-', '')}/{acc}-index.htm"
    for name, sal, bonus, stock, inc, other in rows:
        out.append({"cik": _CIK, "symbol": "AAPL", "companyName": "Example Holdings Inc.",
                    "filingDate": filing_date, "acceptedDate": f"{filing_date} 16:30:00",
                    "nameAndPosition": name, "year": year, "salary": sal, "bonus": bonus, "stockAward": stock,
                    "optionAward": 0, "incentivePlanCompensation": inc, "allOtherCompensation": other,
                    "total": sal + bonus + stock + inc + other, "link": link})
    return out


def exec_comp() -> list[dict]:
    return _comp_rows(_COMP_2025, 2025, "2026-01-08", 1) + _comp_rows(_COMP_2024, 2024, "2025-01-10", 2)


def outputs() -> dict[Path, list]:
    est = estimates()
    return {
        HERE / "fmp_analyst_estimates_quarter_AAPL.json": est,
        FIX / "broker_estimates" / "fmp_analyst_estimates_quarter_AAPL.json": est,
        HERE / "fmp_key_executives_AAPL.json": key_execs(_EXECS_A),
        HERE / "fmp_key_executives_MSFT.json": key_execs(_EXECS_M),
        HERE / "fmp_exec_comp_AAPL.json": exec_comp(),
    }


if __name__ == "__main__":
    for path, rows in outputs().items():
        path.write_text(json.dumps(rows, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(f"wrote {path.relative_to(FIX)}")
