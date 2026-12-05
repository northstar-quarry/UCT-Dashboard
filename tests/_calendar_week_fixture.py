"""FIXTURE payload for the week of 2026-12-07 -- NOT real market data.

Invented tickers-by-day and flags, shaped exactly like
`calendar_week_poster.build_payloads(...)` output, so the card renderers can be
exercised and looked at without any vendor key. Never used by production code.
"""
from __future__ import annotations

from datetime import date, timedelta

MONDAY = date(2026, 12, 7)

_BMO = [["HD", "LOW", "TGT", "WMT", "KR", "M", "DKS"],
        ["JPM", "BAC", "WFC", "C", "GS", "UNH", "MS"],
        ["PG", "KO", "PEP", "MCD", "DIS", "NKE", "VZ"],
        ["CVX", "XOM", "COP", "BA", "CAT", "DE", "GE"],
        ["ABT", "BLK", "HON", "LMT", "MMM", "UPS", "T"]]
_AMC = [["AAPL", "NVDA", "COIN", "RBLX", "RIVN", "MSTR", "RDDT", "DDOG"],
        ["MSFT", "AMZN", "ORCL", "ADBE", "CRM", "AVGO", "SNOW"],
        ["META", "GOOGL", "NFLX", "TSLA", "AMD", "INTC", "PLTR", "UBER"],
        ["COST", "LULU", "DOCU", "CRWD", "ZS", "HPE"],
        ["SBUX", "PYPL", "SQ", "SHOP", "ETSY"]]
_MARQUEE = {"AAPL", "NVDA", "COIN", "RBLX", "MSFT", "AMZN", "ORCL", "META",
            "GOOGL", "NFLX", "TSLA", "COST", "JPM"}

_ECON = [
    [("8:30 AM", "Consumer Credit", "$12.0B", "$9.1B", False)],
    [("6:00 AM", "NFIB Small Business Index", "98.5", "98.2", False),
     ("8:30 AM", "Trade Balance", "-$61.0B", "-$59.1B", False),
     ("10:00 AM", "Wholesale Inventories MoM", "0.2%", "0.1%", False)],
    [("8:30 AM", "CPI MoM", "0.3%", "0.2%", True),
     ("8:30 AM", "Core CPI YoY", "3.1%", "3.2%", True),
     ("10:30 AM", "Crude Oil Inventories", "-1.2M", "0.6M", False),
     ("2:00 PM", "Federal Budget Balance", "-$173B", "-$257B", False)],
    [("8:30 AM", "Initial Jobless Claims", "224K", "218K", True),
     ("8:30 AM", "PPI MoM", "0.2%", "0.3%", True),
     ("2:00 PM", "FOMC Rate Decision", None, None, False)],
    [("8:30 AM", "Retail Sales MoM", "0.4%", "0.2%", True),
     ("9:15 AM", "Industrial Production", "0.1%", "-0.1%", False),
     ("10:00 AM", "Michigan Sentiment (prelim)", "71.5", "71.8", False),
     ("1:00 PM", "Fed speaker: Waller", None, None, False)],
]


def _ent(sym, i, session):
    mc = 900.0 - i * 90 if sym in _MARQUEE else 12.0 + (i * 7) % 60
    return {"sym": sym, "mc_b": mc, "ew": 20 if sym in _MARQUEE else 0,
            "marquee": sym in _MARQUEE, "logo_path": None,
            "date_est": None, "date_confirmed": True, "session_note": None}


def earnings_days():
    out = []
    for d in range(5):
        dt = MONDAY + timedelta(days=d)
        bmo = [_ent(s, i, "bmo") for i, s in enumerate(_BMO[d])]
        amc = [_ent(s, i, "amc") for i, s in enumerate(_AMC[d])]
        out.append({"label": f"{dt.strftime('%a').upper()} {dt.day}",
                    "total": len(bmo) + len(amc), "bmo": bmo, "amc": amc,
                    "tbd": [], "bmo_n": len(bmo) + (3 if d == 3 else 0),
                    "amc_n": len(amc), "tbd_n": 0, "tbd_dmh_n": 0,
                    "overflow": 3 if d == 3 else 0})
    return out


def econ_days():
    out = []
    for d in range(5):
        dt = MONDAY + timedelta(days=d)
        evs = []
        for t, name, est, prior, key in _ECON[d]:
            fed = name.startswith(("FOMC", "Fed speaker"))
            evs.append({"time": t, "event": name, "estimate": est, "prior": prior,
                        "is_fed": fed, "is_key": key})
        out.append({"label": f"{dt.strftime('%a').upper()} {dt.day}",
                    "ds": dt.isoformat(), "events": evs})
    return out


LABEL = "Week of Dec 7-11, 2026"
