"""ROUND-2 #4 (Lane CTX): an alert's "Ends today" is the end of the MARKET's day, and the server agrees.

The apps write "Ends today" as 11:59:59 PM New York time on the ET day the member picks it
(`app/src/lib/presentation/marketTime.etEndOfDay`); the server reads a bare 'YYYY-MM-DD' expiry as that same instant
(`watchlist_alert_service.utc_iso`). Both read ONE table, so a DST row or a late-evening row cannot pass on one side
and fail on the other.
"""
import json
from datetime import datetime
from pathlib import Path

import pytest

from api.services import watchlist_alert_service as wls

TABLE = json.loads((Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "presentation" / "__fixtures__"
                    / "etEndOfDay.json").read_text(encoding="utf-8"))["cases"]


def test_the_table_has_dst_and_late_evening_rows():
    whys = " ".join(c["why"] for c in TABLE)
    assert len(TABLE) >= 10 and "DST starts" in whys and "DST ends" in whys and "11:30 PM" in whys


@pytest.mark.parametrize("case", TABLE, ids=[c["why"] for c in TABLE])
def test_a_bare_date_is_the_end_of_that_et_day(case):
    now = datetime.fromisoformat(case["now"].replace("Z", "+00:00"))
    assert now.astimezone(wls._ET).date().isoformat() == case["day"]          # the table's own ET day is right
    want = datetime.fromisoformat(case["end"].replace("Z", "+00:00"))
    assert datetime.fromisoformat(wls.utc_iso(case["day"])) == want


def test_an_instant_passes_through_in_utc():
    assert wls.utc_iso("2026-12-23T04:59:59.000Z") == "2026-12-23T04:59:59+00:00"
    assert wls.utc_iso(None) is None and wls.utc_iso("") is None
    with pytest.raises(ValueError):
        wls.utc_iso("2026-13-40")
