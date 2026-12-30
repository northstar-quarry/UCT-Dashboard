"""THE WEEKS AND MONTHS OF A NAME bars-api'S EVENING EXPORT LEAVES OUT (2026-12-30, chart speed; FFSEED_WM_LEFT_OUT, off until
armed).

WHY. A W / M pack (ffseed_wm_exceptions) holds a ticker only where bars-api's export (wm_served) states its rows. In build
20261229T0754Z it had stated nothing of 356 tickers with a whole daily copy for W and of 728 for M, mostly thin names: a session
without a trade in the running week or month is a hole in the daily, so the export could not vouch for the period in progress
and left the name out whole. Every W / M press on them waits for the server, though its answer is what the page draws. The
export now publishes the rows `/api/bars` answers of such a name in a second pack (wm_served.APART_KEY). Nobody is asked for
anything: no read, no vendor.

THE PROOF is the packs' own, `ffseed_wm_exceptions.exceptions` against the D pack of the very build: daily + the bars shipped
IS the server's answer for every completed period, and the server lacks no period the daily has. Periods before the answer's
first come from this worker's store, as in the packs: it answers a chart's older history. And beside it (`proven`):
  * THE PERIOD HOLDING THE SESSION is never shipped, a device draws it from its daily, as with every W / M copy. The server's
    candle of it must be the daily's own (a larger volume alone is counted in the line).
      It runs on after the session: the daily's own through an EARLIER day of it will do too (`ok-behind`, counted apart).
    Nobody has asked bars-api for the name since. The page's first answer then waits for the provider (bars_fetch
    `_wm_cold_behind`; where the close is the same all the same it is asked behind the answer), whose rows replace the stored
    ones from the newest stored period on (`_delta_rows`). That is this one; where the stored tail is a period behind, and
    the server adds this one from its daily, it is the last COMPLETED one too: the page then draws the provider's candle of
    it instead of the copy's (a wick the provider has since taken back; its volume).
      It ENDS with the session (a Friday's week; 2026-12-31: the week, the month): it is a completed period when a device
    reads the copy, and the server may answer its stored candle of it as it is (2026-12-30: a month's, from the next
    session's first row on; a week's first answer waits for the provider). So that candle must be the daily's own through
    the session, its volume too; anything else refuses (`closing`, `closing-behind`, `closing-absent`).
      Any other candle (`running`), none (`running-absent`) or a later period (`ahead`): refused.
  * NO COMPLETED PERIOD LEFT HALF DONE (`frozen`): the server's candle of one is the daily's own after an earlier day of it, or
    opens with the daily's and stays inside it on fewer shares than rounding explains. Asked of the last 8 weeks / 3 months,
    as far back as the server still corrects a stored candle itself (`_wm_back_start`); an older one is its standing answer,
    which every reader gets, and ships as such.
  * ONE PRICE SCALE (`scale`): no STEP_ROWS periods in a row close more than STEP_TOL apart from the daily's. The server's
    rows may be on another scale (165 tickers, BARS_WM_BASIS_REPAIR); such a name has no copy until they are mended, and gets
    one the night after.
  * a daily that ends on the session (bars-api states no series here that ended before it);
  * no split in the vendor's recent list, which the packs' own rule allows on a second comparison.
The record carries the server's `history_rev`, as every W / M record does. A series shorter than the page's ask is fetched whole
behind its answer, for every reader and every time: where that changes a completed period the history moves, the next answer
replaces the device's copy (barStore reducer `histRose`), and the next evening's export states the new rows.

FFSEED_WM_LEFT_OUT: "0" (the default: the second pack is not read, and the packs are byte for byte what they were) | "dry" (the
lines name what would be added and why the rest would not; the packs do not change) | "1". Without a second pack of the session
(an older bars-api) nothing changes either. Way back: "0", from the next build on. A device's W / M copy holds only beside the D
copy of its own build, so the copies of this module go with that build. Nothing here can fail a build.
"""
from __future__ import annotations

import json
import logging
import os
from datetime import date, timedelta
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


def _ends_with(asof: str, tf: str) -> bool:
    """Is `asof` the last session of its week / month? (The next session is in another: a Friday before a holiday, a month whose
    last weekday has none, are the calendar's.)"""
    from api.services import bars_fetch as bf, ffseed_wm_exceptions as wx
    d = date.fromisoformat(asof) + timedelta(days=1)
    while not bf._is_trading_day_ymd(d):
        d += timedelta(days=1)
    return wx._label(tf, d.isoformat()) != wx._label(tf, asof)


def _by_day(daily: dict, tf: str, label: int) -> List[tuple]:
    """The daily's own candle (o, h, l, c, v) of the period `label` after each of its days, the oldest first."""
    from api.services import ffseed_wm_exceptions as wx
    at, out = int((daily["t"] < (label - 4 * wx.DAY if tf == "W" else label)).sum()), []
    for n in range(at + 1, len(daily["t"]) + 1):
        own = wx.derive({k: v[at:n] if k in fmt.COLUMNS else v for k, v in daily.items()}, tf)
        if set(own) != {label}:
            break
        out.append(own[label])
    return out


def _held_of(held: Optional[tuple], days: List[tuple], ends: bool) -> str:
    """The server's candle `held` of the period holding the as-of session against the daily's own after each of its `days`
    (THE PROOF, the module doc): "" (the daily's own), "running-behind" (its own through an earlier day, and the period runs
    on), or why it refuses the ticker. `ends`: the period ends with that session."""
    word = "closing" if ends else "running"
    if held is None:
        return f"{word}-absent"
    if held[:4] == days[-1][:4] and (held == days[-1] or not ends):
        return ""
    return f"{word}-behind" if any(held[:4] == x[:4] for x in days[:-1]) else word


def _half_done(held: tuple, days: List[tuple]) -> bool:
    """Is the server's candle `held` of a completed period only a part of it (a candle nobody finished)? `days`: the daily's
    own after each of its days; the whole one is the last. (A split-adjusted day's volume is rounded: a share a day.)"""
    own = days[-1]
    if held[0] != own[0] or held[1] > own[1] or held[2] < own[2]:
        return False
    return held in days or (held[:4] != own[:4] and own[4] - held[4] > len(days))


def proven(sym: str, tf: str, daily: dict, tail: dict, asof: str, floor: Optional[str] = None
           ) -> Tuple[Optional[List[dict]], str]:
    """(the bars to ship, "ok" or "ok-behind") or (None, why not): the server's columns `tail` against the D pack's columns
    `daily` (THE PROOF, the module doc)."""
    from api.services import bars_fetch as bf, ffseed_wm_exceptions as wx
    last, day, now_in = int(daily["t"][-1]), fmt._day_seconds(asof), wx._label(tf, asof)
    have, own = wx._rows(tail), wx.derive(daily, tf)
    if last != day:
        return None, "daily-behind" if last < day else "daily-ahead"
    if max(have) > now_in:
        return None, "ahead"
    held = _held_of(have.get(now_in), _by_day(daily, tf, now_in), _ends_with(asof, tf))
    if held and held != "running-behind":
        return None, held
    if stepped(have, own, now_in):
        return None, "scale"
    back = fmt._day_seconds(wx._iso(bf._wm_back_start(tf, int(asof.replace("-", "")))))
    if any(back <= t < now_in and t in have and have[t] != own[t] and _half_done(have[t], _by_day(daily, tf, t)) for t in own):
        return None, "frozen"
    rows, why = wx.exceptions(sym, tf, daily, tail, now_in, older=_older, floor=floor)
    return rows, "ok-behind" if rows and held else why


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
             main: bool = False) -> Optional[Tuple[List[dict], int, str]]:
        """What the pack may ship of `sym`: (its bars, the server's `history_rev`, the server's first period); None where it is
        not proven, and always in dry (`said` has the word on each). Raises where the bars cannot be packed."""
        from api.services import ffseed_wm_exceptions as wx
        data, tr = self._packs[tf]
        rev = (tr.get("series_from") or {}).get(sym)
        if split or rev is None:
            return self.note(tf, sym, "split" if split else "no-rev", main)
        tail = fmt.decode_symbol_fast(data, tr, sym)
        rows, why = proven(sym, tf, daily, tail, self.asof, floor)
        since = fmt.iso_of_day_seconds(tr["symbols"][sym][fmt.ENTRY_FIELDS.index("first")] + fmt.t_base_of(tr, sym))
        if rows is not None:
            self._made[tf].add_served(sym, rows, compared_from=since)
            now_in = wx._label(tf, self.asof)
            self._volume[tf] += why == "ok" and wx._rows(tail)[now_in] != wx.derive(daily, tf)[now_in]
        self.note(tf, sym, why, main)
        return None if rows is None or self.dry else (rows, rev, since)

    def close(self, build: str) -> None:
        """The packs are built: one line a timeframe with the counts, then every name. Never raises."""
        try:
            for tf in TFS:
                said = {k: sorted(v) for k, v in sorted(self.said[tf].items())}
                behind = said.get("ok-behind", [])
                ok = said.get("ok", []) + behind
                log.warning("[ffseed-wm-left-out] %s build=%s tf=%s: bars-api states %d; %d %s (%d bytes), %d of them main; in the "
                            "period in progress %d of them behind the daily, %d with another volume; not: %s", self.how,
                            build, tf, len(self.held(tf)), len(ok), "would be added" if self.dry else "added",
                            len(self._made[tf].finish()), sum(1 for s in ok if (tf, s) in self._main), len(behind),
                            self._volume[tf],
                            json.dumps({k: len(v) for k, v in said.items() if not k.startswith("ok")}, sort_keys=True))
                for why, names in said.items():
                    for i in range(0, len(names), LINE):
                        log.warning("[ffseed-wm-left-out] tf=%s %s %d-%d of %d: %s", tf, why, i + 1,
                                    min(i + LINE, len(names)), len(names), " ".join(names[i:i + LINE]))
        except Exception:  # noqa: BLE001 - lines
            log.exception("[ffseed-wm-left-out] build=%s: the lines could not be written", build)
