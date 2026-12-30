"""THE DAILY MARK `day_ok` (2026-12-29): the quiet tickers whose daily copy the SERVER itself holds nothing newer than.
One switch on the worker: FFSEED_DAY_OK = "0" (the default: nothing here runs) | "dry" (the reads are made and the line
is logged; the manifest is not touched) | "1" (the marks are published).

WHY. The daily copy of a ticker that did not trade in the last session ends before it. The D pack holds such a copy (the
day is proven quiet from the vendor's own 15m answers, `ffseed_intraday.quiet_day`; 945 copies on 2026-12-28), but a
device refuses to paint it (`status:provisional`) and the switch waits for the server, which asks its vendors before it
answers. 5 of the 75 misses of the scorecard's cold stage of 2026-12-29 on a normal PC were these (WENNW, QADR, PSET,
LIMI, SORNU), 2 of 47 on the desktop app. The device is right to refuse: of 58 such copies the server held a bar of the
missing day on 2 (KAZR, LVWR: the fallback vendor's row, which this worker's store never sees). Our own proof cannot
tell; only the server can say that it has nothing newer.

WHAT. Once the packs are out, each copy of the published D packs (main and wider list) that ends before its pack's own
session is asked of the server as a member's browser would: a plain GET of the public door, `/api/bars/{sym}?tf=D&bars=9`
(no cookie, no login: `ffseed_served.Reader`). bars-api asks its vendors BEFORE it answers for a daily that lacks a
completed session (`bars_fetch._get_bars_body`, cold-stale daily) and names the layer it answered from: `fetch`, or
`sqlite` for a ticker its live feed keeps. Those two are taken (SURE). Any other answer (`stale-swr`,
`delta-deadline`, `mem`, `inflight-wait`, one that names no layer, a failed read) is not: asked once more at the end,
then not marked. (`fetch` says that it asked, not that it was answered: a vendor call that failed is swallowed there,
`_bounded_date_delta`, and the stored rows come back under the same name. In an outage a ticker can be named unheard:
our own proof of the quiet day still stands behind its copy, and what it can lack is a bar, until the server answers.)
  ⛔ NOT ASKED BY ITS DATE (`to=`, as the served daily rows are: `ffseed_served`). That answer is the stored rows and no
  vendor behind them, and the bar that must be seen is not stored until somebody asks without the date: for a day its
  vendor has no bar of, bars-api takes Yahoo's (`_fill_daily_tail_with_yf`: KAZR, LVWR), only then.
  ⛔ THE MARK IS DECIDED BY VALUE: a ticker is named when the newest row of that answer IS the newest row of the pack's
  record, all six fields, on a day before the pack's session. A bar of the missing day, a newer one, a price or a volume
  that differs: not named, and the device waits for the server as before.
The answers are kept on disk (`_FILE`), so a rebuild of the same session (the pre-open pass, a forced build) is marked
at once, without a read, and a record that changed in it loses its mark.

WHERE. A list `day_ok` on the D ENTRY of the manifest, the one a reader of today takes (the version 2 entry where there is
one): `m["v2"]["tfs"]["D"]["day_ok"]`, `m["ext"]["D"]["day_ok"]`. It belongs to that pack and goes with its entry; a
step of a delta chain never carries it. No pack, delta or format changes, and a reader that does not know the key ignores
it (an entry is read by name). The device keeps the list with its generation of the pack and believes it for ONE session,
the pack's own: from 09:30 ET of the next one its rule asks for that day's bar again (deviceStore/fresh.js
`deviceDayProven`).

WHEN. After the build and after the pre-open pass (`ffseed._loop`), on a thread of its own, one ticker in four seconds
(PACE; about an hour a night), never in market hours, never at or after the next session's 04:00 ET. Asked again after
RECHECK_S while that session is still to come (a weekend, a holiday): a ticker whose missing bar arrives late loses its
mark at a device's next manifest read (25 minutes).
  ⛔ WHY SO SLOWLY (review of 2026-12-29). Behind each of these reads bars-api asks its vendor for the ticker's last days
  and then, since the vendor has no bar of the quiet day, downloads the ticker's WHOLE daily history from Yahoo
  (`_fetch_daily_yf`, period='max'), whatever BARS_YF_TAIL_PROOF says. It has one Yahoo breaker for the whole process (60 s,
  doubling to 15 minutes), and the index charts have no other source. At one a second that was 3,300 downloads an hour,
  and every 12 hours again over a weekend; now it is 900 an hour, once a night and once more over a weekend.

THE CHECK FROM OUTSIDE: with each list published (and in dry) up to CHECK_N of the named tickers are written to the log with
the newest row of their copies, `[ffseed-dayok] check as-of <day> <part>/<parts>: {SYM: [day, o, h, l, c, v]}`. The public
daily of the same tickers must end with the same row: no pack and no login is needed to look.

NEVER RAISES, and never holds a build: the packs are out before it begins.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import date, datetime, timezone
from typing import Dict, Iterator, List, Optional, Tuple

from api.services import bars_cpu_pin as _cpu_pin, ffseed, ffseed_format as fmt, ffseed_served

log = logging.getLogger(__name__)

ENV = "FFSEED_DAY_OK"
KEY = "day_ok"
#: rows asked for: a count no page asks, so no answer is one that another reader's request left in bars-api's memory
BARS = 9
#: tickers a second: one in four seconds, for the Yahoo download behind each (see WHEN)
PACE = 0.25
SLOW_REST_S = 5.0
#: the layers whose answer is taken for the server's word on a daily (see the header)
SURE = frozenset({"fetch", "sqlite"})
#: an answer that was none is asked once more, no sooner than this (bars-api keeps a refresh it cut short 15 s)
AGAIN_S = 20.0
RECHECK_S = 48 * 3600.0
#: more of a pack's copies than this ending before its session is a fault of the pack, not quiet tickers: nothing is asked
SHARE_MAX = 0.25
SAVE_EVERY = 50
NAMED = 12
CHECK_N, CHECK_LINE = 100, 25
_FILE = "ffseed_day_ok.json"

_FIELDS = ("o", "h", "l", "c", "v")
_lock = threading.RLock()
_busy = threading.Event()                    # the reads are under way
_quiet: Dict[str, dict] = {}                 # {sha256 of a D pack: {"asof", "symbols", "rows": {SYM: its newest row}}}
_held: Optional[dict] = None                 # the answers: {"asof": iso, "rows": {SYM: [asked at, row or None, layer]}}


def _wall() -> float:
    """The clock, asked when it is needed: bound at import it was whatever clock stood there then (a test's, for good)."""
    return time.time()


def mode() -> str:
    """"off" | "dry" | "on"."""
    return {"1": "on", "dry": "dry"}.get(os.environ.get(ENV, "").strip().lower(), "off")


# ---- the answers, on disk ------------------------------------------------------------------------------------

def _path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), _FILE)


def _answers(asof: Optional[str] = None) -> dict:
    """The answers held (read from disk once a process). `asof`: those of that session, any other session's dropped."""
    global _held
    with _lock:
        if _held is None:
            try:
                with open(_path(), encoding="ascii") as f:
                    got = json.load(f)
                _held = got if isinstance(got, dict) and isinstance(got.get("rows"), dict) else {"asof": None, "rows": {}}
            except (OSError, ValueError):
                _held = {"asof": None, "rows": {}}
        if asof is not None and _held.get("asof") != asof:
            _held = {"asof": asof, "rows": {}}
        return _held


def _save() -> None:
    with _lock:
        body = json.dumps(_answers(), sort_keys=True, separators=(",", ":"))
    try:
        tmp = _path() + ".tmp"
        with open(tmp, "w", encoding="ascii") as f:
            f.write(body)
        os.replace(tmp, _path())
    except OSError:
        log.warning("[ffseed-dayok] the answers could not be kept on disk (a restart asks again)")


# ---- the packs ------------------------------------------------------------------------------------------------

def entries(m: dict) -> Iterator[Tuple[str, dict, str]]:
    """(list, the D entry a reader of today takes, the name of the worker's own copy) of the manifest `m`."""
    over = m.get(ffseed.V2_DIR) if isinstance(m.get(ffseed.V2_DIR), dict) else {}
    for side, name, copy in (("tfs", "main", "D"), ("ext", "wider", "ext-D")):
        for src in (over, m):
            e = (src.get(side) or {}).get("D") if isinstance(src.get(side), dict) else None
            if isinstance(e, dict) and e.get("sha256") and e.get("key"):
                yield name, e, copy
                break


def quiet_rows(data: bytes) -> dict:
    """The copies of the D pack `data` that end before its session: {"asof", "symbols": all of the pack, "rows": {SYM:
    its newest row [day, o, h, l, c, v]}}."""
    tr = fmt.read_trailer(data)
    asof = fmt._day_seconds(tr["asof"])
    last = fmt.ENTRY_FIELDS.index("last")
    rows = {}
    for sym, e in tr["symbols"].items():
        if e[last] + fmt.t_base_of(tr, sym) >= asof:
            continue
        cols = fmt.decode_symbol_fast(data, tr, sym)
        rows[sym] = _row(fmt.ints_to_served({k: (v[-1:] if k in fmt.COLUMNS else v) for k, v in cols.items()}, "D")[0])
    return {"asof": tr["asof"], "symbols": len(tr["symbols"]), "rows": rows}


def _row(b: dict) -> list:
    return [str(b["t"])[:10], *(b[k] for k in _FIELDS)]


def _load(m: dict) -> List[Tuple[str, dict, dict]]:
    """(list, entry, its quiet copies) of each D pack of `m` that can be judged; a pack is read once (kept by sha256)."""
    out = []
    for name, e, copy in list(entries(m)):
        sha = e["sha256"]
        if sha not in _quiet:
            data = ffseed._base_pack(e, str(e["key"]).split("/")[1], copy)
            if data is None:
                log.warning("[ffseed-dayok] the %s D pack %s could not be read", name, e["key"])
                continue
            q = quiet_rows(data)
            if len(q["rows"]) > SHARE_MAX * q["symbols"]:
                log.error("[ffseed-dayok] %d of the %d copies of the %s D pack end before %s: over %d%%, a fault of the "
                          "pack. No ticker of it is marked", len(q["rows"]), q["symbols"], name, q["asof"], 100 * SHARE_MAX)
                q["rows"] = {}
            _quiet[sha] = q
        out.append((name, e, _quiet[sha]))
    for sha in set(_quiet) - {e["sha256"] for _n, e, _q in out}:
        _quiet.pop(sha, None)
    return out


def marked(q: dict, held: dict) -> List[str]:
    """The tickers of `q` (`quiet_rows`) whose newest row is the newest row the server answered with (`held`)."""
    if held.get("asof") != q["asof"]:
        return []
    got = held["rows"]
    return sorted(s for s, row in q["rows"].items() if row[0] < q["asof"] and (got.get(s) or (0, None))[1] == row)


# ---- the manifest ---------------------------------------------------------------------------------------------

def _publish(want) -> Optional[Dict[str, int]]:
    """The list of each D entry of the published manifest set to `want(entry)` (None: left as it is; []: removed), under
    the manifest's own lock, everything else as it is. {list: tickers named} when it was uploaded, else None."""
    from api.services import data_sync
    with ffseed._MANIFEST_LOCK:
        m = ffseed._read_published_manifest()
        said, changed = {}, False
        for name, e, _copy in entries(m) if m else ():
            names = want(e)
            if names is None:
                continue
            said[name] = len(names)
            if (e.get(KEY) or []) != names:
                changed = True
                e.pop(KEY, None)
                if names:
                    e[KEY] = names
        if not changed:
            return None
        body = json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii")
        if not data_sync.put_bytes(f"{ffseed.PREFIX}/latest.json", body, "application/json"):
            log.error("[ffseed-dayok] the manifest could not be uploaded (tried again at the next turn)")
            return None
        return said


def _state_marks(how: str) -> Optional[Dict[str, int]]:
    """The published lists brought to what the answers held now say; in dry none is published."""
    with _lock:
        held = _answers()
        lists = {sha: marked(q, held) for sha, q in _quiet.items() if q["asof"] == held.get("asof")}
    put = _publish(lambda e: lists.get(e["sha256"]) if how == "on" else [])
    if put:
        log.warning("[ffseed-dayok] as-of %s: published %s", held.get("asof"), json.dumps(put, sort_keys=True))
    return put


# ---- the reads ------------------------------------------------------------------------------------------------

class _Reader(ffseed_served.Reader):
    """The public door at PACE, alone: bars-api asks its vendors behind nearly every answer."""

    def pace(self) -> float:
        return PACE * self._factor

    def _slow(self) -> None:
        """An answer that waited for the vendor is slow by design: a short rest, never the 30 s of a store read."""
        with self._cv:
            self.n["slow"] += 1
            self._pause_until = max(self._pause_until, self._mono() + SLOW_REST_S)


def _reader(until: float, seen: dict, **kw) -> _Reader:
    """`seen["layer"]`: the layer the last answer named (None: none)."""
    get = kw.pop("fetch", None) or ffseed_served._http_get

    def fetch(path: str):
        status, headers, body = get(path)
        m = ffseed_served._LAYER.search(str(headers.get("server-timing") or ""))
        seen["layer"] = m.group(1) if m else None
        return status, headers, body
    return _Reader([], lambda rows, tf: rows, fetch=fetch, threads=0, direct=ffseed_served.door()[1], deadline=until, **kw)


def ask(reader: _Reader, seen: dict, sym: str) -> Tuple[Optional[list], str]:
    """(the newest row the server holds of `sym`'s daily, the layer it answered from), or (None, why it is not known)."""
    a = reader._read("D", sym, raw=True, front=True, bars=BARS)
    if not a.ok:
        return None, a.why
    if a.stale or seen["layer"] not in SURE:
        return None, seen["layer"] or "no-layer"
    rows = [b for b in ffseed_served._clean(a.raw, "D") if b["t"]]
    return (_row(max(rows, key=lambda b: str(b["t"]))), seen["layer"]) if rows else (None, "no_rows")


def due(asof: str, names: List[str], now: float) -> List[str]:
    """Those of `names` never asked for this session, or not since RECHECK_S."""
    got = _answers(asof)["rows"]
    return [s for s in names if s not in got or now - float(got[s][0]) >= RECHECK_S]


def gather(asof: str, names: List[str], until: float, **kw) -> dict:
    """The server's newest daily row of each of `names`, kept as they come; one with no sure answer is asked once more, at
    the end, and then kept as not known. Reads that end early (`stopped`) leave the rest for a later turn."""
    seen: dict = {"layer": None}
    reader = _reader(until, seen, **kw)
    t0, asked, left = reader._mono(), 0, list(names)
    for again in (False, True):
        if again and left:
            reader._sleep(AGAIN_S)
        unsure = []
        for sym in left:
            row, why = ask(reader, seen, sym)
            if reader.stopped or mode() == "off":
                break
            asked += 1
            if row is None and not again:
                unsure.append(sym)
                continue
            with _lock:
                _answers(asof)["rows"][sym] = [round(reader._now(), 1), row, why]
            if asked % SAVE_EVERY == 0:
                _save()
        if reader.stopped or mode() == "off":
            break
        left = unsure
    _save()
    return {"names": len(names), "secs": round(reader._mono() - t0), "gets": reader.n["gets"], "stopped": reader.stopped}


def said(asof: str) -> dict:
    """What the answers held say of the packs held, for the line: the counts by list, and the tickers not named by why."""
    out: dict = {"named": {}, "of": {}, "not": {}}
    with _lock:
        held = _answers()
        for _sha, q in sorted(_quiet.items()):
            if q["asof"] != asof:
                continue
            name = "main" if q.get("main") else "wider"
            ok = set(marked(q, held))
            out["named"][name], out["of"][name] = len(ok), len(q["rows"])
            for s, row in q["rows"].items():
                if s in ok:
                    continue
                at, got, why = held["rows"].get(s) or (0, None, "not-asked")
                why = why if got is None else ("newer" if got[0] > row[0] else "older" if got[0] < row[0] else "differs")
                out["not"].setdefault(why, []).append(s)
    return out


def _spread(names: List[str], n: int) -> List[str]:
    """`n` of `names`, evenly over the list."""
    return names if n >= len(names) else [names[i * len(names) // n] for i in range(n)]


def _say_named(asof: str) -> None:
    """The check's lines (see the header): half of the tickers from each list, more of one where the other has fewer."""
    with _lock:
        held, rows, by = _answers(), {}, {True: [], False: []}
        for q in _quiet.values():
            if q["asof"] == asof:
                by[bool(q.get("main"))] = marked(q, held)
                rows.update(q["rows"])
    n = max(CHECK_N // 2, CHECK_N - len(by[False]))
    names = _spread(by[True], n)
    names = sorted(names + _spread(by[False], CHECK_N - len(names)))
    parts = [names[i:i + CHECK_LINE] for i in range(0, len(names), CHECK_LINE)]
    for k, part in enumerate(parts, 1):
        log.warning("[ffseed-dayok] check as-of %s %d/%d: %s", asof, k, len(parts),
                    json.dumps({s: rows[s] for s in part}, sort_keys=True, separators=(",", ":")))


def _work(how: str, asof: str, names: List[str], until: float) -> None:
    """(its own thread) The reads, the line, the lists. Never raises."""
    try:
        r = gather(asof, names, until)
        s = said(asof)
        log.warning("[ffseed-dayok] %s as-of %s: asked %d quiet daily copies in %d s (%d GETs%s): named %s of %s; not named: %s",
                    how, asof, r["names"], r["secs"], r["gets"], f", stopped: {r['stopped']}" if r["stopped"] else "",
                    json.dumps(s["named"], sort_keys=True), json.dumps(s["of"], sort_keys=True),
                    json.dumps({w: [len(v), sorted(v)[:NAMED]] for w, v in sorted(s["not"].items())}))
        how = mode()
        if (_state_marks(how) and how == "on") or how == "dry":
            _say_named(asof)
    except Exception:  # noqa: BLE001 - a mark is a convenience: without it the device waits for the server, as before
        log.exception("[ffseed-dayok] failed (no ticker is marked by this turn)")
    finally:
        _busy.clear()


def run_due() -> Optional[threading.Thread]:
    """One look, after the builds and after the pre-open pass (`ffseed._loop`): the published D packs' quiet tickers marked by
    the answers held, and a thread for the ones to ask. Returns that thread. Never raises."""
    try:
        how = mode()
        if how == "off":
            _withdraw()
            return None
        if _busy.is_set():
            return None                                     # (it states the lists when it ends)
        m = ffseed._read_published_manifest()
        if m is None:
            return None
        with _lock:
            packs = _load(m)
            for name, _e, q in packs:
                q["main"] = name == "main"
        if not packs:
            return None
        asof = max(q["asof"] for _n, _e, q in packs)
        until = _until(asof)
        now = _wall()
        with _lock:
            names = due(asof, sorted({s for _n, _e, q in packs if q["asof"] == asof for s in q["rows"]}), now)
        if _state_marks(how) and how == "on":
            _say_named(asof)                                # (a rebuild: its lists come from the answers held)
        if not names or now >= until or ffseed_served.in_market_hours(datetime.fromtimestamp(now, timezone.utc)):
            return None
        _busy.set()
        t = threading.Thread(target=_cpu_pin.bg(_work), args=(how, asof, names, until), daemon=True, name="ffseed-dayok")
        try:
            t.start()
        except Exception:
            _busy.clear()
            raise
        return t
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-dayok] failed (no ticker is marked by this turn)")
        return None


def _until(asof: str) -> float:
    from api.services import ffseed_intraday
    return float(ffseed_intraday.gap_end(date.fromisoformat(asof)))


def _withdraw() -> None:
    """The switch went off after it ran: the published lists go (once), and the answers with them. Off from the start:
    no file, and nothing is read."""
    global _held
    if not os.path.exists(_path()):
        return
    put = _publish(lambda e: [])
    m = ffseed._read_published_manifest()
    if m is None or any(e.get(KEY) for _n, e, _c in entries(m)):
        return                                              # (not taken back: tried again at the next turn)
    with _lock:
        _held = None
        _quiet.clear()
        os.remove(_path())
    if put is not None:
        log.warning("[ffseed-dayok] %s is off: the published marks are withdrawn", ENV)
