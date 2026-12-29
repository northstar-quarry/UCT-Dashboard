"""TICKERS WHOSE DAILY bars-api ITSELF STARTS TOO LATE (data, 2026-12-30).

Mostly after a change of ticker: another vendor has years more (SPYM, once SPLG: 2005 against 2025). A device copy that
starts where bars-api's answer does is the whole series for every other ticker: there is nothing older to ask for, neither
of bars-api nor of the store that answers the history behind a daily chart. For these it is not: the copy stays PARTIAL, so
their history goes on being asked for. Take one out once bars-api holds its older days.
"""
from __future__ import annotations

from typing import Optional

#: {ticker: the first day Yahoo holds}, read 2026-12-29 for the 523 PARTIAL copies of build 20261229T0754Z and for the 72 listed
#: names without a daily copy. Five of the copies that are whole today start late too (DFNS 2020-07-22, DMRC 1999-12-02, HTO
#: 1972-06-01, SITC 1993-02-02, SKYE 2015-01-06): they are as long as what bars-api serves, and stay as they are; taking the mark
#: from them would bring a member no older day and cost the weekly and monthly copy.
LATE = {"ACMG": "2020-07-27", "AIED": "2019-05-21", "CASK": "1988-10-21", "DCM": "1981-11-12", "EFTY": "2025-08-08",
        "EOCN": "2014-03-13", "FDGX": "2025-09-19", "FFTT": "2025-07-08", "HCHL": "2025-06-24", "JENA-U": "2025-05-30",
        "LAB": "2011-02-10", "MAGH": "2025-08-12", "NTAQ": "2026-03-20", "OBMT": "2000-04-06", "OST": "2022-04-27",
        "PC": "2024-09-25", "PTN": "1997-10-15", "RINO": "1994-10-31", "RMTX": "2020-02-28", "SPWR": "2023-01-03",
        "SPYM": "2005-11-15", "TONT.U": "2026-01-02", "TSGB": "2022-08-11", "UCFI": "2024-02-16", "VECA-U": "2026-05-06",
        "WW": "2025-06-27"}


def mark(sym: str) -> Optional[bool]:
    """Is a copy of `sym` that starts where bars-api's answer does the whole series? False: never (LATE). None: the older
    rules decide (a ticker the lake stitches a predecessor into: the server never states such a series' first row as its
    start)."""
    from api.services import bars_series_start
    return False if sym in LATE else None if sym in bars_series_start._stitched() else True
