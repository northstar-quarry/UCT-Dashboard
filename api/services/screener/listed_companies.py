"""Every company the Screener lists at $300M or more, for the nightly jobs that used to walk `cap_universe.json` alone.

That file is a hand-kept list. A company that listed, split off or changed its ticker after the last edit was in the Screener
(prices, sector, valuation) and in no nightly job that reads the file. On 2026-12-23 that was 242 companies, SPCX ($2.06T),
SKHY, BNY (the file still named BK until it was pruned), HONA, CBRS and FDXF among them: no ratings, no composite, no growth, no
forward P/E and no analyst target, on the Screener and on PAGE.

The file is not grown instead: about 75 modules read it, and it decides what the whole-universe bars pre-cache fetches. This adds
the missing names only for the jobs that ask."""
from __future__ import annotations

import logging
import sqlite3

log = logging.getLogger(__name__)

MIN_CAP = 300e6          # the file's own rule ("$300M+ symbol list")


def listed(min_cap: float = MIN_CAP) -> set:
    """Common stocks and ADRs on the newest Screener snapshot worth `min_cap` or more. {} when it cannot be read."""
    try:
        from api.services.screener import snapshot_db
        con = sqlite3.connect(f"file:{snapshot_db.get_db_path()}?mode=ro", uri=True, timeout=10)
        try:
            rows = con.execute("SELECT ticker FROM screener_rows WHERE market_cap >= ? AND COALESCE(is_etf, 0) = 0 "
                               "AND security_type IN ('Stock', 'ADR')", (float(min_cap),)).fetchall()
        finally:
            con.close()
        return {str(r[0]).upper() for r in rows if r[0]}
    except Exception as exc:  # noqa: BLE001 -- the curated list alone is what these jobs read before
        log.warning("[listed_companies] the Screener snapshot could not be read, the curated list is used alone: %s", exc)
        return set()


def with_listed(curated) -> set:
    """`curated` and the companies it misses. An EMPTY curated list stays empty: its readers treat that as "the list
    failed to load", and a half list must not pass for a whole one."""
    base = set(curated or ())
    return base | listed() if base else base
