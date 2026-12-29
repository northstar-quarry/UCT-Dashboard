"""THE WEEKS AND MONTHS OF A NAME bars-api'S EVENING EXPORT LEAVES OUT (2026-12-30, chart speed; FFSEED_WM_LEFT_OUT, off until
armed).

WHY. A W / M pack (ffseed_wm_exceptions) holds a ticker only where bars-api's export (wm_served) states its rows. In build
20261229T0754Z 979 of the 12,955 names the search lists had no weekly copy and 1,284 no monthly one, most of them thin names:
a session without a trade in the running week or month is a hole in the daily, so the export could not vouch for the period in
progress and left the name out whole. Every W / M press on them waits for the server, though its answer is what the page draws.
The export now publishes the rows `/api/bars` answers of such a name in a second pack (wm_served.APART_KEY). Nobody is asked
for anything: no read, no vendor.

THE PROOF is the packs' own, `ffseed_wm_exceptions.exceptions` against the D pack of the very build: daily + the bars shipped
IS the server's answer for every completed period, and the server lacks no period the daily has. Periods before the answer's
first come from this worker's store, as in the packs: it answers a chart's older history. And beside it (`proven`):
  * THE PERIOD IN PROGRESS is never shipped, a device draws it from its daily, as with every W / M copy. The server's stored
    candle of it must have the daily's own open, high, low and close (a larger volume is counted in the line). Where it has
    another (`running`), the daily's own through an earlier day (`running-behind`) or none yet (`running-absent`), the ticker
    stays out: behind its daily the page's first answer comes from the provider (bars_fetch `_wm_cold_behind`), and no store
    says what that will be. So does one with a later period (`ahead`).
  * ONE PRICE SCALE (`scale`): no STEP_ROWS periods in a row close more than STEP_TOL apart from the daily's. The server's
    rows may be on another scale (165 tickers, BARS_WM_BASIS_REPAIR); such a name has no copy until they are mended, and gets
    one the night after.
  * a daily that ends on the session, or on the very day the export says the series ended;
  * no split in the vendor's recent list, which the packs' own rule allows on a second comparison.
The record carries the server's `history_rev`, as every W / M record does: the first answer of another history replaces the
device's copy (barStore reducer `histRose`), and the next evening's export states the new rows.

FFSEED_WM_LEFT_OUT: "0" (the default: the second pack is not read, and the packs are byte for byte what they were) | "dry" (the
lines name what would be added and why the rest would not; the packs do not change) | "1". Without a second pack of the session
(an older bars-api) nothing changes either. Way back: "0", from the next build on. A device's W / M copy holds only beside the D
copy of its own build, so the copies of this module go with that build. Nothing here can fail a build.
"""
from __future__ import annotations

import json
import logging
import os
from datetime import date
from typing import Callable, Dict, List, Optional, Set, Tuple

from api.services import ffseed_format as fmt

log = logging.getLogger(__name__)

ENV = "FFSEED_WM_LEFT_OUT"
#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
WM_LEFT_OUT_MODE_FLAGS = {"FFSEED_WM_LEFT_OUT": ("0", ("0", "dry", "1"))}
TFS = ("W", "M")
STEP_TOL, STEP_ROWS = 0.02, 3       # so many completed periods in a row further apart than this: another price scale
LINE = 150                          # names a log line


def mode() -> str:
    """"off" (the default), "dry" or "on". Only the exact values arm it."""
    return {"1": "on", "dry": "dry"}.get(os.environ.get(ENV, WM_LEFT_OUT_MODE_FLAGS[ENV][0]).strip().lower(), "off")


def load(asof: str, get: Callable[[str], Optional[bytes]]) -> Optional["LeftOut"]:
    """The second packs of the session `asof`, for the W / M step (ffseed_wm_exceptions._packs); None: the switch is off, or
    there is none (it has said so). Never raises."""
    how = mode()
    if how == "off":
        return None
    from api.services import wm_served
    packs = {}
    for tf in TFS:
        try:
            data = get(wm_served.APART_KEY.format(tf=tf))
            tr = fmt.read_trailer(data) if data else None
            if tr is not None and tr["tf"] == tf and tr["asof"] == asof:
                packs[tf] = (data, tr)
                continue
            why = "absent" if tr is None else f"of {tr['asof']}"
        except Exception as e:  # noqa: BLE001 - the packs are built without them, as before
            why = type(e).__name__
        log.warning("[ffseed-wm-left-out] %s: bars-api's %s rows of the names it left out are %s", asof, tf, why)
    return LeftOut(asof, how, packs) if packs else None


def _older(sym: str, tf: str, first: int) -> List[dict]:
    """The packs' older rows, where there are any BEFORE the answer's first (unix s): one shared period alone joins nothing."""
    from api.services import ffseed_wm_exceptions as wx
    back = wx.older_rows(sym, tf, first)
    return back if back and fmt._day_seconds(back[0]["t"]) < first else []


def stepped(have: Dict[int, tuple], own: Dict[int, tuple], before: int) -> bool:
    """Do STEP_ROWS periods in a row before the label `before` close more than STEP_TOL apart from the daily's own (another
    price scale)?"""
    row = 0
    for t in sorted(own):
        if t >= before or t not in have:
            continue
        row = row + 1 if abs(have[t][3] - own[t][3]) > STEP_TOL * abs(own[t][3]) else 0
        if row >= STEP_ROWS:
            return True
    return False


def _running(held: Optional[tuple], daily: dict, tf: str, running: int) -> Optional[str]:
    """Why the server's candle `held` (o, h, l, c ...) of the period in progress `running` is not the daily's own; None: it is."""
    from api.services import ffseed_wm_exceptions as wx
    if held is None:
        return "running-absent"
    whole = len(daily["t"])
    for n in range(whole, 0, -1):
        at = max(0, n - 31)                           # (no period holds more days)
        own = wx.derive({k: v[at:n] if k in fmt.COLUMNS else v for k, v in daily.items()}, tf).get(running)
        if own is None:
            break
        if held[:4] == own[:4]:
            return None if n == whole else "running-behind"
    return "running"


def proven(sym: str, tf: str, daily: dict, tail: dict, asof: str, *, ended: Optional[int] = None,
           floor: Optional[str] = None) -> Tuple[Optional[List[dict]], str]:
    """(the bars to ship, "ok") or (None, why not): the server's columns `tail` against the D pack's columns `daily` (THE
    PROOF, the module doc). `ended`: the export's mark (unix s of the series' last session)."""
    from api.services import ffseed_wm_exceptions as wx
    last, day, running = int(daily["t"][-1]), fmt._day_seconds(asof), wx._label(tf, asof)
    have, own = wx._rows(tail), wx.derive(daily, tf)
    if ended is None:
        if last != day:
            return None, "daily-behind" if last < day else "daily-ahead"
        if max(have) > running:
            return None, "ahead"
        why = _running(have.get(running), daily, tf, running)
        if why:
            return None, why
    if stepped(have, own, running if ended is None else max(own) + 1):
        return None, "scale"
    return wx.exceptions(sym, tf, daily, tail, running, older=_older, ended=ended, floor=floor)


class LeftOut:
    """bars-api's rows of the names its export left out, for one W / M step (`ffseed_wm_exceptions._build`)."""

    def __init__(self, asof: str, how: str, packs: Dict[str, Tuple[bytes, dict]]):
        self.asof, self.how, self.dry, self._packs = asof, how, how != "on", packs
        self.reset()

    def held(self, tf: str) -> dict:
        return self._packs[tf][1]["symbols"] if tf in self._packs else {}

    def reset(self) -> None:
        """A pass over the tickers begins (the version 1 and the version 2 packs are two)."""
        from api.services import ffseed
        self.said: Dict[str, Dict[str, List[str]]] = {tf: {} for tf in TFS}
        self._main: Set[Tuple[str, str]] = set()
        self._volume = {tf: 0 for tf in TFS}
        # what is proven, packed as the build packs it: a record it could not hold is refused in dry too, and `close` has the
        # bytes these names bring
        self._made = {tf: fmt.PackBuilder(tf, asof=self.asof, build="left-out", depth=ffseed.depth_for(tf),
                                          to_grain=ffseed.round_to_grain()) for tf in TFS}

    def note(self, tf: str, sym: str, what: str, main: bool = False) -> None:
        self.said[tf].setdefault(what, []).append(sym)
        if main:
            self._main.add((tf, sym))

    def take(self, tf: str, sym: str, daily: dict, *, split: bool = False, floor: Optional[str] = None,
             main: bool = False) -> Optional[Tuple[List[dict], Optional[int], int, str]]:
        """What the pack may ship of `sym`: (its bars, the last session of a series that ended or None, the server's
        `history_rev`, the server's first period); None where it is not proven, and always in dry (`said` has the word on
        each). Raises where the bars cannot be packed."""
        from api.services import ffseed_wm_exceptions as wx
        data, tr = self._packs[tf]
        rev, ended = (tr.get("series_from") or {}).get(sym), (tr.get("ended") or {}).get(sym)
        if split or rev is None:
            return self.note(tf, sym, "split" if split else "no-rev", main)
        tail = fmt.decode_symbol_fast(data, tr, sym)
        rows, why = proven(sym, tf, daily, tail, self.asof, ended=ended, floor=floor)
        since = fmt.iso_of_day_seconds(tr["symbols"][sym][fmt.ENTRY_FIELDS.index("first")] + fmt.t_base_of(tr, sym))
        if rows is not None:
            self._made[tf].add_served(sym, rows, compared_from=since)
            now_in = wx._label(tf, self.asof)
            self._volume[tf] += ended is None and wx._rows(tail)[now_in] != wx.derive(daily, tf)[now_in]
        self.note(tf, sym, why, main)
        return None if rows is None or self.dry else (rows, ended, rev, since)

    def close(self, build: str) -> None:
        """The packs are built: one line a timeframe with the counts, then every name. Never raises."""
        try:
            for tf in TFS:
                said = {k: sorted(v) for k, v in sorted(self.said[tf].items())}
                ok = said.get("ok", [])
                log.warning("[ffseed-wm-left-out] %s build=%s tf=%s: bars-api states %d; %d %s (%d bytes), %d of them main, %d "
                            "with another volume in the period in progress; not: %s", self.how, build, tf,
                            len(self.held(tf)), len(ok), "would be added" if self.dry else "added",
                            len(self._made[tf].finish()), sum(1 for s in ok if (tf, s) in self._main), self._volume[tf],
                            json.dumps({k: len(v) for k, v in said.items() if k != "ok"}, sort_keys=True))
                for why, names in said.items():
                    for i in range(0, len(names), LINE):
                        log.warning("[ffseed-wm-left-out] tf=%s %s %d-%d of %d: %s", tf, why, i + 1,
                                    min(i + LINE, len(names)), len(names), " ".join(names[i:i + LINE]))
        except Exception:  # noqa: BLE001 - lines
            log.exception("[ffseed-wm-left-out] build=%s: the lines could not be written", build)
