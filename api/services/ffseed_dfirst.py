"""THE SESSION'S DAILY FIRST: the D pack published to devices as soon as bars-api's own daily of the session is final,
hours before the night's build (2026-12-23, the evening daily gap). One switch: FFSEED_D_FIRST = "0" (the default: off,
nothing read, nothing built) | "dry" (every check run and logged, the vendor pass included; nothing built or published)
| "1" (built and published).

WHY (boards scorecard CLEAN1222, 18:39-19:04 ET). From the close until the night's build is published, every device's
daily copy ends at the build before (`deviceCopyFresh`, app/src/data/deviceStore/fresh.js: a D copy is fresh outside the
session only through the end of the last closed session), so every D / W / M switch to a name not opened that day waits
on `/api/bars` (`useSymbolHandoff` dailyHoldNeeded: 28 of the 98 normal-PC board misses). The night's build starts after
FFSEED_BUILD_AFTER_MIN (20:15 ET) and is published only after its passes (the 1m pass, the intraday completion pass:
hours): build 20261222T0422Z (as-of 12-21) read its packs from 23:22 ET and was published 23:49 ET, an early night; the
review of #6052 measured 1h45-3h42 builds and the W / M-first budget caps the manifest near 03:48 ET.

⛔ WHEN THE DAILY OF A SESSION IS SETTLED (measured from the code, 2026-12-23). The daily a device paints must be the row
`/api/bars` serves, or the chart paints twice (the server's answer redraws every row that differs: a staged paint). That
row is NOT settled at the close:
  * bars-api's leader polls the vendor's snapshot and REWRITES today's daily row every poll from 04:00 to 20:00 ET
    (`bars_live_store._in_daily_window`, `_daily_poll_once`): the extended session's trades keep moving it (the worker's
    after-close copy of 12-21 had KO at 14,646,823 shares against the vendor's 16,611,206: 12%; 94% of 200 main tickers
    differed, ffseed_daily_final's measurement);
  * from 20:10 ET (`bars_live_store.FINAL_FROM_MIN`) it reads the vendor's GROUPED daily of the session once, proven
    (`final_grouped`), and rewrites every row that differs (`_daily_final_once`), retried every 10 min until 23:30 ET;
  * after that, only the vendor's own late revisions (volume, a few shares: KO 16,611,215 at 05:34Z, 16,611,206 at
    05:47Z), which the night's build and the pre-open pass (ffseed_preopen, from 01:30 ET) publish.
So nothing before ~20:10 ET is a row the server keeps: a 16:30 or 17:00 publish would trade a network wait for a staged
paint on every daily switch. This step therefore runs only once bars-api's final pass has landed (a STORED FACT it
publishes, `bars_live_store.FINAL_MARK_KEY`), never on a clock alone.

WHAT. At the start of the night's work (`ffseed._nightly`, before the hours of intraday passes), when ALL hold (`refusal`):
  1. FFSEED_D_FIRST is "1" (or "dry"), the build is not forced;
  2. a manifest is published, it is of an EARLIER session than this one, it holds a D pack, and no evening D of this
     session was published already (its `dfirst` record);
  3. bars-api's final mark names this session, and was written at or after the end of its daily poll window (20:00 ET of
     the session: the row cannot move by the poll after it);
  4. this worker's own final pass (`ffseed_daily_final`, the vendor's grouped daily of the session, adjusted, the same
     proof bars-api's pass uses) ran "on" now and every row it wrote landed (none raced, none short);
then the D pack (main, and its format version 2 copy where one is built: DUAL-PUBLISH) is built from this worker's store
exactly as the night's build reads it (`ffseed.build`, tfs D only, no ext pack, no split list, no absent list), uploaded
at its own build's immutable keys with its delta from the D devices hold, and the PUBLISHED manifest is republished with
ONLY its D entries replaced (`compose`): each names its own `build` (the device engine reads an entry's own build first,
engine.js `_entryAt`), and the manifest's own build, as-of, split list, absent list, intraday, ext and W / M entries stay
the build devices hold, so nothing else is downloaded or judged differently. Any failure, any missing delta: nothing is
published (the packs may sit unnamed under their build, pruned like any other), devices keep today's behaviour.

WHAT DEVICES DO. A device reads the manifest within 25 minutes (workerCore.MANIFEST_RECHECK_MIN_MS), takes the D delta
(~0.5 MB; the full pack is ~129 MB, so a publish without a delta is refused here), and its D copy is complete through
the session (`through` = the end of the as-of day): a D switch paints from the device. W / M: the held W / M packs are of
the build before, so `resample.composeExceptions` answers `wm-other-build` (the server), exactly as their copy was not
fresh before (no change); the tickers a page builds W / M from its D copy (`wm_from_d`) take this D. Ext symbols: their
ext D is the build before (no delta form: ~0.1 GB a download, so it is never published twice a night), not fresh, as
today. The split guard: the D is adjusted as of this session and holds under the manifest's list (of this session) until
midnight ET, then every read refuses until the night's build (whose list covers the next session) lands, as today.

THE NIGHT'S BUILD STAYS THE AUTHORITY. It is built and published exactly as before (its D too, from the store after every
pass), and its D entry carries its delta from the EVENING build (the build devices that read the evening manifest hold)
and a CHAIN (`chain_onto`): the evening entry itself, whose delta is from the build before, so a device still on the
build before takes the two small deltas in turn (engine.js `_chainStep`) instead of the full pack. No version is
republished: the evening D has its own build id and keys; the night's build has another (`after_its_minute`).

COST. One D pack build and its delta proof (minutes, this worker), one vendor read (the final pass, which the night's
build repeats before its packs), one manifest upload; one D delta per device per evening.
"""
from __future__ import annotations

import copy
import json
import logging
import os
import time
from datetime import date, datetime, timezone
from typing import Callable, Optional

log = logging.getLogger(__name__)

ENV = "FFSEED_D_FIRST"
#: the end of bars-api's daily poll window (bars_live_store._in_daily_window: 04:00 <= ET < 20:00), on a half day too
POLL_END_MIN = 20 * 60


#: the switch's default and vocabulary, as the flag ledger's index reads them (feature_flag_index.mode_flags)
DFIRST_MODE_FLAGS = {"FFSEED_D_FIRST": ("0", ("0", "dry", "1"))}


def mode() -> str:
    """"off" (the default), "dry" or "on"."""
    v = os.environ.get(ENV, DFIRST_MODE_FLAGS[ENV][0]).strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry"}.get(v, "off")


def _ts_et(d: date, minute: int) -> float:
    from api.services import ffseed
    return datetime(d.year, d.month, d.day, minute // 60, minute % 60, tzinfo=ffseed.ET).timestamp()


def final_mark_refusal(asof: date, raw: Optional[bytes]) -> Optional[str]:
    """None when bars-api's final mark (bars_live_store.FINAL_MARK_KEY, its bytes `raw`) proves its daily of `asof` is the
    vendor's grouped daily, written after its poll window closed; else why not."""
    if not raw:
        return "bars-api has published no final mark"
    try:
        mark = json.loads(raw)
    except ValueError:
        return "bars-api's final mark is not JSON"
    if not isinstance(mark, dict) or mark.get("kind") != "bars-daily-final":
        return "bars-api's final mark is not one"
    if mark.get("day") != asof.isoformat():
        return f"bars-api's final mark is of {mark.get('day')!r}, not {asof.isoformat()}"
    at = mark.get("at")
    if isinstance(at, bool) or not isinstance(at, (int, float)) or at < _ts_et(asof, POLL_END_MIN):
        return "bars-api's final mark was written before its daily poll window closed"
    return None


def published_refusal(asof: date, published: Optional[dict]) -> Optional[str]:
    """None when the published manifest is one an evening D of `asof` may be laid over; else why not."""
    iso = asof.isoformat()
    if published is None:
        return "no manifest is published"
    if str(published.get("asof") or "") >= iso:
        return f"the published build is as of {published.get('asof')}"
    if ((published.get("dfirst") or {}).get("asof")) == iso:
        return "this session's evening D is published"
    if not isinstance((published.get("tfs") or {}).get("D"), dict):
        return "the published build holds no D pack"
    return None


def final_pass_refusal(st: Optional[dict]) -> Optional[str]:
    """None when this worker's final pass (ffseed_daily_final.before_build's answer) ran "on" and every row it wrote landed."""
    if not st:
        return "this worker's final pass is off or failed"
    if st.get("skipped"):
        return f"this worker's final pass did not run ({st['skipped']})"
    if st.get("mode") != "on":
        return f"this worker's final pass is {st.get('mode')!r}"
    if st.get("raced") or st.get("landed", 0) != st.get("written", 0):
        return (f"this worker's final pass wrote {st.get('written')} rows, {st.get('landed')} landed, "
                f"{st.get('raced')} raced")
    return None


def _strip(entry: dict) -> dict:
    return {k: v for k, v in entry.items() if k != "chain"}


def compose(published: dict, built: dict, asof: date, at: float) -> dict:
    """The published manifest with ONLY its D entries (main, and the version 2 one) replaced by the built manifest's, each
    naming its own build; a `dfirst` record of what was done. Raises KeyError / ValueError on a build with no D."""
    from api.services import ffseed
    b = built["build"]
    m = copy.deepcopy(published)
    m["tfs"]["D"] = dict(_strip(built["tfs"]["D"]), build=b)
    side = m.get(ffseed.V2_DIR) if isinstance(m.get(ffseed.V2_DIR), dict) else None
    new_v2 = ((built.get(ffseed.V2_DIR) or {}).get("tfs") or {}).get("D")
    if new_v2:
        side = m.setdefault(ffseed.V2_DIR, {})
        side.setdefault("tfs", {})["D"] = dict(_strip(new_v2), build=b)
    elif side and isinstance(side.get("tfs"), dict):
        side["tfs"].pop("D", None)                 # never a version 2 D of the build before beside this D
        if not side["tfs"]:
            side.pop("tfs")
        if not side:
            m.pop(ffseed.V2_DIR)
    m["dfirst"] = {"asof": asof.isoformat(), "build": b, "at": int(at),
                   "symbols": built["tfs"]["D"].get("symbols")}
    return m


def _d_entries(m: dict) -> list:
    from api.services import ffseed
    out = [m["tfs"]["D"]]
    v2 = ((m.get(ffseed.V2_DIR) or {}).get("tfs") or {}).get("D")
    if v2:
        out.append(v2)
    return out


def refusal(asof: date, published: Optional[dict], get: Callable[[str], Optional[bytes]]) -> Optional[str]:
    """Checks 2 and 3 of the module doc (no vendor read, no write)."""
    from api.services import bars_live_store
    return published_refusal(asof, published) or final_mark_refusal(asof, get(bars_live_store.FINAL_MARK_KEY))


def run(asof: date, *, at: Optional[float] = None, parallel: bool = True, final_pass=None, **build_kw) -> Optional[dict]:
    """The step (module doc). Returns the manifest it published, or None. NEVER RAISES. `build_kw` go to `ffseed.build`
    (tests: `symbols`, `read`, `min_symbols`, `now`); `final_pass` stands in for `ffseed_daily_final.before_build`."""
    how = mode()
    if how == "off":
        return None
    try:
        return _run(asof, how, at=at, parallel=parallel, final_pass=final_pass, **build_kw)
    except Exception:  # noqa: BLE001 - the night's build runs whatever happened here
        log.exception("[ffseed-dfirst] as-of %s: failed; nothing published (the night's build publishes D as before)", asof)
        return None


def _run(asof: date, how: str, *, at, parallel, final_pass, **build_kw) -> Optional[dict]:
    from api.services import data_sync, ffseed, ffseed_daily_final
    if not data_sync.credentials_ok():
        return None
    published = ffseed._read_published_manifest()
    why = refusal(asof, published, data_sync.get_bytes)
    if why is None:
        why = final_pass_refusal((final_pass or ffseed_daily_final.before_build)(asof))
    if why is not None:
        log.warning("[ffseed-dfirst] as-of %s: no evening D (%s)", asof, why)
        return None
    if how == "dry":
        log.warning("[ffseed-dfirst] as-of %s: DRY, every check holds: the evening D would be built and published now", asof)
        return None
    t0 = time.monotonic()
    iso = asof.isoformat()
    put = lambda key, blob: data_sync.put_bytes(key, blob, ffseed.CONTENT_TYPE)  # noqa: E731

    def on_pack(tf, data, entry):
        ffseed._upload_pack(entry, data)
        v2 = ffseed.is_v2_entry(entry)
        ffseed.attach_delta(tf, data, entry, ffseed.v2_view(published) if v2 else published, iso, put)
        ffseed._cache_pack(entry["key"].split("/")[1], f"{ffseed.V2_DIR}-{tf}" if v2 else tf, data)

    kw = dict(tfs=("D",), asof=asof, ext_symbols=[], on_pack=on_pack, splits=lambda a, s: None,
              absent=lambda a, s: None, served_delisted=lambda syms: [])
    kw.update(build_kw)
    if parallel:
        from api.services import ffseed_parallel
        with ffseed_parallel.nightly_packs():
            built = ffseed.build(**kw)["manifest"]
    else:
        built = ffseed.build(**kw)["manifest"]
    if "D" not in built["tfs"]:
        log.warning("[ffseed-dfirst] as-of %s: the D pack was not built; nothing published", asof)
        return None
    short = [e["key"] for e in _d_entries(built) if not isinstance(e.get("delta"), dict)]
    if short:
        # ⛔ a D without its delta is ~129 MB a device: never twice a night
        log.warning("[ffseed-dfirst] as-of %s: no delta for %s; nothing published", asof, short)
        return None
    m = compose(published, built, asof, at if at is not None else time.time())
    # the build devices hold is never pruned by this publish (the night's build diffs its other packs against it)
    ffseed._publish_manifest(m, [published["build"]])
    d = m["tfs"]["D"]
    log.warning("[ffseed-dfirst] as-of %s: PUBLISHED the evening D %s (%s symbols, %d bytes, delta %d bytes from %s) "
                "beside build %s, in %.0f s", asof, built["build"], d.get("symbols"), d.get("bytes", 0),
                d["delta"]["bytes"], d["delta"]["base"], published["build"], time.monotonic() - t0)
    return m


def after_its_minute(published: Optional[dict] = None, *, clock=time.time, sleep=time.sleep) -> None:
    """Never let the night's build take the evening D's build id (`ffseed.build_id` is the minute): while the clock is in
    that minute, wait it out. Never raises."""
    try:
        from api.services import ffseed
        m = published if published is not None else ffseed._read_published_manifest()
        b = ((m or {}).get("dfirst") or {}).get("build")
        for _ in range(3):
            if not b or ffseed.build_id(datetime.fromtimestamp(clock(), timezone.utc)) != b:
                return
            sleep(61 - (clock() % 60))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-dfirst] the build id check failed")


def chain_onto(tf: str, entry: dict, published: Optional[dict], asof_iso: str) -> Optional[dict]:
    """THE NIGHT'S BUILD's D entry `entry` (its delta attached): when `published` (the manifest devices hold, the version 2
    view for a version 2 entry) is an evening D of this session and the delta is from that evening build, add the evening
    entry as the one step of `entry["chain"]` (its own delta is from the build before). Returns the step, or None."""
    try:
        if tf != "D" or not published:
            return None
        rec = published.get("dfirst") or {}
        prior = (published.get("tfs") or {}).get("D")
        d = entry.get("delta")
        if (rec.get("asof") != asof_iso or not isinstance(prior, dict) or not isinstance(d, dict)
                or prior.get("build") != rec.get("build") or d.get("base") != prior.get("build")
                or not isinstance(prior.get("delta"), dict)):
            return None
        step = _strip(copy.deepcopy(prior))
        entry["chain"] = [step]
        return step
    except Exception:  # noqa: BLE001 - a chain is optional: a device on the build before takes the full pack
        log.exception("[ffseed-dfirst] no chain for %s", tf)
        return None
