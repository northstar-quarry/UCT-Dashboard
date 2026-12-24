"""Write app/src/utils/__fixtures__/wm_rule.json: THE W / M RULE (api/services/wm_source.py), as the server's own code
resamples a synthetic daily (`bars_fetch._resample_weekly_iso` / `_resample_monthly_iso`), so resampleBars.wmRule.test.js
holds every client resampler (utils/resampleBars.resample, its incremental twin, customTfRows.deriveWmFromDaily and the
device's column twin, deviceStore/resample.bucketColumns) to the server's bars, value for value.

The daily covers the calendar cases the rule names: a holiday week (Thanksgiving 2026, its half day), a week whose Friday
is a holiday (Good Friday 2026-04-03), an ISO week 53 across a year end (2020-12-28..2021-01-01, New Year's Day closed),
a year-end week with sessions on both sides of Jan 1 (2025-12-29..2026-01-02), a month starting mid-week, a
session with no volume. Sessions only (NYSE calendar: `bars_fetch._is_trading_day_ymd`).
Synthetic prices only: this repository is public and never carries vendor data. tests/test_wm_rule_fixture.py fails
when the file is not what this script writes.

    python tools/wm_rule_make_js_fixture.py
"""
from __future__ import annotations

import json
import sys
from datetime import date, timedelta
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
import conftest  # noqa: E402,F401 -- the census and the tripwire, before any api.* import

OUT = REPO / "app" / "src" / "utils" / "__fixtures__" / "wm_rule.json"
SPANS = ((date(2020, 12, 14), date(2021, 1, 22)), (date(2025, 12, 22), date(2026, 1, 9)),
         (date(2026, 3, 23), date(2026, 4, 17)),
         (date(2026, 11, 2), date(2026, 12, 11)))
NO_VOLUME = "2026-04-07"


def daily():
    from api.services import bars_fetch
    out, i = [], 0
    for a, b in SPANS:
        d = a
        while d <= b:
            if bars_fetch._is_trading_day_ymd(d):
                p = round(20 + 3 * ((i * 7) % 11) / 10 + i * 0.0137, 4)
                out.append({"t": d.isoformat(), "o": p, "h": round(p + 0.5 + (i % 3) * 0.1, 4),
                            "l": round(p - 0.4 - (i % 4) * 0.05, 4), "c": round(p + 0.11 * ((i % 5) - 2), 4),
                            "v": None if d.isoformat() == NO_VOLUME else 1000 + 37 * i})
                i += 1
            d += timedelta(days=1)
    return out


def build() -> dict:
    from api.services import bars_fetch
    d = daily()
    return {"rule": "api/services/wm_source.py (THE RULE)", "daily": d,
            "W": bars_fetch._resample_weekly_iso([dict(b) for b in d]),
            "M": bars_fetch._resample_monthly_iso([dict(b) for b in d])}


def text() -> str:
    return json.dumps(build(), indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    import conftest  # noqa: F401 -- the census and the tripwire, before the api.* import (every *_DB_PATH -> a sandbox)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(text(), encoding="utf-8", newline="\n")
    print(OUT)
