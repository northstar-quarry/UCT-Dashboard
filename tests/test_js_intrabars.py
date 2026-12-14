"""⭐⭐ (2026-12-13) `bar.intrabars('D')` on the server: the days inside each weekly / monthly bar, the browser's rule
(`scriptColumns.js::intrabarColumn`, `jsLaneIntrabars.test.js` holds the same weeks), supplied to the door's own check from
the store's daily bars, so a weekly build that counts its days is run and checked, never skipped or called empty.
⚰️ set d multi_timeframe-D007: "a weekly bar has no daily bars inside it for a script to read"."""
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

DAYS = ["2025-12-01", "2025-12-02", "2025-12-03", "2025-12-04", "2025-12-05", "2025-12-08", "2025-12-09", "2025-12-10",
        "2025-12-11", "2025-12-12", "2025-12-22", "2025-12-23", "2025-12-24", "2025-12-26"]
CLOSES = [101, 102, 101, 103, 104, 103, 102, 101, 100, 99, 100, 101, 102, 103]
DAILY = [{"t": t, "o": c - 0.5, "h": c + 1, "l": c - 1, "c": c, "v": 1000 + j} for j, (t, c) in enumerate(zip(DAYS, CLOSES))]
WEEKS = [{"t": "2025-11-24", "o": 99, "h": 101, "l": 98, "c": 100, "v": 1},
         {"t": DAYS[0], "o": 100.5, "h": 110, "l": 90, "c": 104, "v": 1},
         {"t": DAYS[5], "o": 102.5, "h": 110, "l": 90, "c": 99, "v": 1},
         {"t": "2025-12-15", "o": 99, "h": 101, "l": 98, "c": 99, "v": 1},
         {"t": DAYS[10], "o": 99.5, "h": 110, "l": 90, "c": 103, "v": 1}]
UPDAYS = """indicator({ name: 'Up days', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: ['D'],
  outputs: { ups: { type: 'histogram', label: 'Up days' }, n: { type: 'line', label: 'Days' } },
  compute(bar) {
    const closes = bar.intrabars('D', 'close')
    let up = 0, before = bar.past('close', 1)
    for (const c of closes) { if (before !== null && c !== null && c > before) up++; before = c }
    return { ups: closes.length ? up : null, n: closes.length }
  },
})"""


def test_THE_KEY_AND_THE_COLUMN_ARE_THE_BROWSERS():
    assert ssl.parse_read_key("|D|close[]") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 0,
                                               "intrabars": True}
    for k in ("SPY|D|close[]", "|W|close[]", "|D|hl2[]", "|D|close[]|1"):
        assert ssl.parse_read_key(k) is None, k
    assert ssl.intrabar_column(WEEKS, DAILY, "W", "close") == [[], CLOSES[:5], CLOSES[5:10], [], CLOSES[10:]]
    assert ssl.intrabar_column([{"t": "2025-11-01"}, {"t": "2025-12-01"}], DAILY, "M", "volume") == [[], [d["v"] for d in DAILY]]
    assert ssl.intrabar_column(DAILY[:2], [], "D", "close") == [[101], [102]]
    assert ssl.intrabar_column(WEEKS, DAILY, "60", "close") is None


def test_THE_CHECK_RUNS_A_WEEKLY_BUILD_ON_ITS_DAYS(monkeypatch):
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(DAILY) if tf == "D" else [])
    supply = dsv.js_supply(UPDAYS, "XOM", "W")
    assert supply is not None
    out = ssl.run(UPDAYS, WEEKS, **supply(WEEKS))
    assert out["columns"]["ups"] == [None, 4, 0, None, 4]
    assert out["columns"]["n"] == [0, 5, 5, 0, 4]
    # and the empty-read note does not call the list read silent
    given = supply(WEEKS)
    empty: set = set()
    watched = dsv.watched(given, empty)
    watched["reads"]["read"]("|D|close[]")
    assert empty == set()
