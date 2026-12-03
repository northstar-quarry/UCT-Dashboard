"""Deterministic generator for ``alfred_BAMLH0A0HYM2_slice.json`` -- SYNTHETIC values only.

Run from the repo root:  python tests/fixtures/econ/fred/_generate.py
It rewrites the fixture byte-for-byte (2-space JSON, UTF-8, trailing newline).

The document follows FRED's documented response shapes (series.html / series_observations.html): ``seriess[]``,
``observations[]`` of {realtime_start, realtime_end, date, value} with a missing value written '.', and an error as
{error_code, error_message}. Only the SHAPE and the vintage DATES matter to tests/econ/test_fred.py; every value below
is an obviously synthetic placeholder (9N.0k), NOT a figure published by ICE Data Indices, the St. Louis Fed or anyone
else. The series id is kept because the code under test keys its licensing gate on the ``BAML`` prefix.

The vintage layout exercises what the placement must get right:
  * a revision of an OLDER period (2026-11-02: 91.01 then 91.02),
  * a revision of the NEWEST period (2026-11-04: 93.01 then 93.02),
  * a value first published as missing then filled (2026-11-06: '.' then 95.01),
  * a vintage published on a weekend (2026-11-07, for 2026-11-06's '.', is moved to Monday).
"""
from __future__ import annotations

import json
from pathlib import Path

SID = "BAMLH0A0HYM2"
END = "9999-12-31"

# (observation date, vintage start, vintage end, SYNTHETIC value)
OBSERVATIONS = [
    ("2026-11-02", "2026-11-03", "2026-11-04", "91.01"),
    ("2026-11-02", "2026-11-05", END, "91.02"),
    ("2026-11-03", "2026-11-04", END, "92.01"),
    ("2026-11-04", "2026-11-05", "2026-11-05", "93.01"),
    ("2026-11-04", "2026-11-06", END, "93.02"),
    ("2026-11-05", "2026-11-06", END, "94.01"),
    ("2026-11-06", "2026-11-07", "2026-11-09", "."),
    ("2026-11-06", "2026-11-10", END, "95.01"),
    ("2026-11-09", "2026-11-10", END, "96.01"),
]


def build() -> dict:
    return {
        "_": ("SYNTHETIC (regenerated 2026-12-01 by _generate.py): built from FRED's DOCUMENTED response shapes "
              "(https://fred.stlouisfed.org/docs/api/fred/series.html and .../series_observations.html). Every value is "
              "an illustrative placeholder (9N.0k), NOT a published ICE BofA / FRED figure, and nothing here was "
              "recorded from any API. See _generate.py for the vintage cases it exercises."),
        "_synthetic": True,
        "series": {
            "realtime_start": "2026-11-30",
            "realtime_end": "2026-11-30",
            "seriess": [{
                "id": SID,
                "realtime_start": "2026-11-30",
                "realtime_end": "2026-11-30",
                "title": "SYNTHETIC fixture series (shape of a FRED BAML index row)",
                "observation_start": "2026-11-02",
                "observation_end": "2026-11-09",
                "frequency": "Daily, Close",
                "frequency_short": "D",
                "units": "Percent",
                "units_short": "%",
                "seasonal_adjustment": "Not Seasonally Adjusted",
                "seasonal_adjustment_short": "NSA",
                "last_updated": "2026-11-30 08:00:00-06",
                "popularity": 1,
            }],
        },
        "observations": {
            "realtime_start": "1776-07-04",
            "realtime_end": END,
            "observation_start": "2006-01-01",
            "observation_end": END,
            "units": "lin",
            "output_type": 1,
            "file_type": "json",
            "order_by": "observation_date",
            "sort_order": "asc",
            "count": len(OBSERVATIONS),
            "offset": 0,
            "limit": 100000,
            "observations": [{"realtime_start": rs, "realtime_end": re_, "date": d, "value": v}
                             for d, rs, re_, v in OBSERVATIONS],
        },
        "errors": {
            "unknown": {"error_code": 400, "error_message": "Bad Request.  The series does not exist."},
            "no_alfred": {"error_code": 400,
                          "error_message": "Bad Request.  The series does not exist in ALFRED but may exist in FRED."},
        },
    }


def render() -> str:
    return json.dumps(build(), indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    out = Path(__file__).with_name(f"alfred_{SID}_slice.json")
    out.write_text(render(), encoding="utf-8", newline="\n")
    print(f"wrote {out}")
