"""THE DAILY PACK'S RULE FOR THE LEFT-OUT NAMES (2026-12-30; one of `ffseed_left_out.rules`, armed by its FFSEED_LEFT_OUT).

WHY. 72 of the 12,955 listed names had no daily copy in build 20261229T0754Z, 36 of them on the main list: names whose
ticker ended or changed (ACVA, AES, PSKY ...), units and warrants, a few whose session is not proven here. And a copy can
end days before the daily bars-api serves (ARKB): the device refuses to paint it, so its switch waits for the server.

THE READS (`paths`), both answered by bars-api's own store:
  1. the page's own first daily read (`ffseed_served.url_for`). bars-api completes a daily that lacks a closed session
     before it answers this one, so it is what vouches for the END of the series. Where its wait for the vendor ended
     without an answer (`WAITED_OUT`) it is read again later;
  2. the whole stored daily. `to=` (the as-of day) keeps it a plain read of stored rows: without it a series whose depth is
     not confirmed is downloaded from the vendors again.
None before bars-api's final mark of the as-of session (`bars_live_store.FINAL_MARK_KEY`): until then its row of that day is
not the day's last word. The names then stay out as `not_final`.

WHAT IS TAKEN (`daily`). The rows of 2 through the as-of day, where they end with exactly the rows of 1.
WHOLE or PARTIAL. A device never asks a whole copy's older days. So a record is whole only where nothing older can be had:
the answer was not cut, the store that answers the history behind a daily chart (this worker's) holds no older day, and
somebody has looked whether bars-api itself starts too late (`ffseed_starts_late.mark`). Else it is PARTIAL: the device joins
its history.

⛔ NO OTHER MARK. `ended` in a daily pack is not used: every page open today refuses the WHOLE pack for one bad entry of it
(`codec.js endedOf`), and what says "this copy ends where the server's daily ends" is the manifest's list (`ffseed_day_ok`).

RENEWED (`behind`). The names the pack does hold, with a record that is not the server's daily any more: `ffseed_day_ok` asks
bars-api every night for the newest daily row of each copy that ends before the as-of day and leaves the answers in
DATA_DIR/ffseed_day_ok.json. Where that row is newer than the record's last one, or is of the same day with other values, the
whole daily is read again and replaces the record. Each row is held against the record in hand, so an old file claims nothing
that is not true of today's pack; no file, nothing is renewed.
"""
from __future__ import annotations

import json
import os
import urllib.parse
from typing import Dict, List, Set

from api.services import ffseed_format as fmt
from api.services import ffseed_served as served

DEEP = 60000                        # the most rows a daily read may ask for
#: how bars-api says (`Server-Timing`) that the vendor was asked and did not answer in time: the rows as they were stored
WAITED_OUT = frozenset({"delta-deadline", "sd-deadline", "cold-bg"})
DAY_OK_FILE = "ffseed_day_ok.json"  # {"asof", "rows": {SYM: [asked at, [day, o, h, l, c, v] or null, why]}} (ffseed_day_ok)


def _final(ctx) -> bool:
    """Has bars-api marked its daily of the as-of session as final? Asked once a pack."""
    got = getattr(ctx, "daily_final", None)
    if got is None:
        from api.services import bars_live_store, data_sync, ffseed_dfirst
        got = ctx.daily_final = ffseed_dfirst.final_mark_refusal(
            ctx.asof, data_sync.get_bytes(bars_live_store.FINAL_MARK_KEY)) is None
    return got


def paths(ctx, sym: str) -> List[str]:
    if not _final(ctx):
        return []
    s = urllib.parse.quote(str(sym), safe="")
    return [served.url_for(sym, "D"), f"/api/bars/{s}?tf=D&bars={DEEP}&warm=1&to={ctx.asof.isoformat()}"]


def daily(ctx, sym: str, payloads: List[dict]):
    """The daily pack's record of `sym` from bars-api's own answers, or why it has none (the module doc)."""
    from api.services import bars_sqlite, ffseed, ffseed_left_out as lo, ffseed_starts_late
    if not payloads:
        return "not_final"
    if any(j.get("filling") is True for j in payloads):
        return lo.Later("filling")
    if any(j.get("_layer") in WAITED_OUT for j in payloads):
        return lo.Later("waited_out")
    clean = [served._clean(j["bars"], "D") for j in payloads]
    if any(not isinstance(b["t"], str) for b in clean[0]):
        return "unencodable"                          # (VIX: the days of an index are answered as unix seconds)
    newest, rows = (ffseed.select_window(c, "D", ctx.depth, ctx.asof_ymd) for c in clean)
    if not newest or rows[-len(newest):] != newest:
        return lo.Later("two_answers")                # (the store moved between the two reads, or one is not its rows)
    if served.known_wrong(sym, "D", rows):
        return "known_wrong"
    if any(served.raw_fault("D", rows, j["bars"]) for j in payloads):
        return "record_fault"
    ours = bars_sqlite.get_first_ts(str(sym).upper(), "D")
    whole = (max(len(payloads[1]["bars"]), len(rows)) < min(DEEP, ctx.depth)
             and ffseed_starts_late.mark(str(sym).upper(), rows[0]["t"]) is True
             and (ours is None or int(ours) >= int(rows[0]["t"].replace("-", ""))))
    return lo.Take(rows, {"partial": not whole})


def _answered() -> Dict[str, list]:
    """{ticker: bars-api's newest daily row [day, o, h, l, c, v]}, as `ffseed_day_ok` last wrote it down; {} without one."""
    try:
        with open(os.path.join(os.environ.get("DATA_DIR", "/data"), DAY_OK_FILE), encoding="utf-8") as f:
            return {str(s): list(r[1]) for s, r in json.load(f)["rows"].items() if r[1] and len(r[1]) == 6}
    except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        return {}


def behind(ctx, data: bytes, tr: dict) -> Set[str]:
    """The names of the daily pack `data` whose record is not bars-api's daily any more (RENEWED, the module doc)."""
    last, out = fmt.ENTRY_FIELDS.index("last"), set()
    for sym, row in _answered().items():
        entry = tr["symbols"].get(sym)
        if entry is None or not isinstance(row[0], str):
            continue
        day = fmt.iso_of_day_seconds(entry[last] + fmt.t_base_of(tr, sym))
        if row[0] > day:
            out.add(sym)
        elif row[0] == day:
            cols = fmt.decode_symbol_fast(data, tr, sym)
            b = fmt.ints_to_served({k: v[-1:] if k in fmt.COLUMNS else v for k, v in cols.items()}, "D")[0]
            if row[1:] != [b[k] for k in "ohlcv"]:
                out.add(sym)
    return out
