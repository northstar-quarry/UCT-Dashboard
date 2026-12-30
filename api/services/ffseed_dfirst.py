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
  5. (review of #6190 F3) bars-api's rows file of the session (bars_live_store.FINAL_ROWS_KEY, the sha256 its mark
     names) is readable: this store's session row of every ticker is compared with it (`compare`, logged as
     `[ffseed-dfirst] dry compare ...` in BOTH modes; the dry night is the gate before "1"), and every ticker whose row
     differs, that bars-api holds no row of, or that this worker's pass left as it was (`kept`), is LEFT OUT of the
     evening D (it asks the server, as before, until the night's build): what the evening D paints is the server's row;
then the D pack (main, and its format version 2 copy where one is built: DUAL-PUBLISH) is built from this worker's store
exactly as the night's build reads it (`ffseed.build`, tfs D only, no ext pack, no absent list; the NEXT session's split
list read as the night reads it, kept on the evening D entries alone), uploaded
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
today. The split guard: the evening D entry carries its OWN split list (the next session's; engine.js `_entryAt` keeps an
entry's own list when it names its own build), so it serves after midnight ET like the night's D; a build whose split
read failed carries none, and the D then refuses after midnight (the manifest's list is of this session), as today.
A device two builds behind takes the evening entry's `chain` (the held D entry, by its own delta) first (F4).

THE NIGHT'S BUILD STAYS THE AUTHORITY. It is built and published exactly as before (its D too, from the store after every
pass), and its D entry carries its delta from the EVENING build (the build devices that read the evening manifest hold)
and a CHAIN (`chain_onto`): the evening entry itself, whose delta is from the build before, so a device still on the
build before takes the two small deltas in turn (engine.js `_chainStep`) instead of the full pack. No version is
republished: the evening D has its own build id and keys; the night's build has another (`after_its_minute`).

A same-session rebuild (the pre-open pass, a gated retry) diffs D against the evening build too and chains onto the
recorded evening manifest; no publish prunes the evening build while a base names it (`held_builds`). The manifest is
re-read and composed under `ffseed._MANIFEST_LOCK`, so a `wm_from_d` restate that landed meanwhile stays (F7).

COST. One D pack build and its delta proof (minutes, this worker; NOT MEASURED, the publish line logs it), BEFORE the 1m
and intraday passes, so they and the night's build start that much later (the 1m pass is bounded by
FFSEED_1M_BUILD_BY_MIN: fewer 1m names in a late night) and the W / M-first room shrinks; one vendor read (the final pass,
which the night's build repeats before its packs; it writes in dry mode too, harmlessly), one split-list read, two R2
reads, one manifest upload; one D delta per device per evening. Once a night: a mark that lands after the night's first
tick at or after 20:15 ET gives no evening D that night (fails closed).
"""
from __future__ import annotations

import copy
import json
import logging
import os
import time
from datetime import date, datetime, timezone
from typing import Callable, Iterable, Optional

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
    return {k: v for k, v in entry.items() if k not in ("chain", "day_ok")}     # (a list of that build's pack: ffseed_day_ok)


def _evening_entry(new: dict, b: str, held: Optional[dict], held_build: str, sp) -> dict:
    """The evening D entry: the built one, naming its own build `b` and, when the build read one, its OWN split list (the
    next session's: the device keeps a pack's list with the pack, engine.js `_entryAt` / `_entrySplits`, so the evening D
    still serves after midnight ET, like the night's); and (review of #6190 F4) a one-step `chain` to the held entry
    `held` (the D devices hold, of build `held_build`) when that one has a delta of its own: a device two builds behind
    takes the held build's delta, then this one's, instead of the full pack."""
    e = dict(_strip(new), build=b)
    if isinstance(sp, dict):
        e["splits"] = copy.deepcopy(sp)
    if isinstance(held, dict) and isinstance(held.get("delta"), dict) and (e.get("delta") or {}).get("base") == held_build:
        e["chain"] = [dict(_strip({k: v for k, v in held.items() if k != "splits"}), build=held_build)]
    return e


def compose(published: dict, built: dict, asof: date, at: float) -> dict:
    """The published manifest with ONLY its D entries (main, and the version 2 one) replaced by the built manifest's, each
    naming its own build (`_evening_entry`); a `dfirst` record of what was done. Raises KeyError / ValueError on a build
    with no D."""
    from api.services import ffseed
    b = built["build"]
    m = copy.deepcopy(published)
    held_v2 = (ffseed.v2_view(published).get("tfs") or {}).get("D")
    sp = built.get("splits")
    m["tfs"]["D"] = _evening_entry(built["tfs"]["D"], b, published["tfs"].get("D"),
                                   ffseed.entry_build(published, "D"), sp)
    side = m.get(ffseed.V2_DIR) if isinstance(m.get(ffseed.V2_DIR), dict) else None
    new_v2 = ((built.get(ffseed.V2_DIR) or {}).get("tfs") or {}).get("D")
    if new_v2:
        side = m.setdefault(ffseed.V2_DIR, {})
        side.setdefault("tfs", {})["D"] = _evening_entry(new_v2, b, held_v2,
                                                        ffseed.entry_build(ffseed.v2_view(published), "D"), sp)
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


def held_builds(m: Optional[dict]) -> set:
    """The builds a manifest's D entries name of their own (main and version 2): an evening D's. A publish never prunes
    them while `m` is a base (review of #6190 F1: a same-session rebuild diffs D against them and chains onto them)."""
    out = set()
    try:
        from api.services import ffseed
        for side in (m, (m or {}).get(ffseed.V2_DIR)):
            e = ((side or {}).get("tfs") or {}).get("D") if isinstance(side, dict) else None
            if isinstance(e, dict) and isinstance(e.get("build"), str):
                out.add(e["build"])
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-dfirst] the held builds could not be read")
    return out


def served_rows(asof: date, mark_raw: Optional[bytes], get: Callable[[str], Optional[bytes]]) -> Optional[dict]:
    """{ticker: (o, h, l, c, v)}: bars-api's stored daily rows of `asof` right after its final pass
    (bars_live_store.FINAL_ROWS_KEY), proven by the sha256 its mark names; None when there is no such proven file."""
    import gzip
    import hashlib
    from api.services import bars_live_store
    try:
        mark = json.loads(mark_raw or b"{}")
        sha = mark.get("rows_sha256") if isinstance(mark, dict) else None
        if not isinstance(sha, str) or not sha:
            return None
        blob = get(bars_live_store.FINAL_ROWS_KEY)
        if not blob or hashlib.sha256(blob).hexdigest() != sha:
            return None
        got = json.loads(gzip.decompress(blob))
        if got.get("day") != asof.isoformat() or not isinstance(got.get("rows"), dict):
            return None
        return {str(t): tuple(r) for t, r in got["rows"].items() if isinstance(r, list) and len(r) == 5}
    except Exception:  # noqa: BLE001 - unreadable: no rows
        return None


#: the examples a compare line shows
SHOWN = 5


def compare(stored: dict, served: dict, kept: Iterable[str] = ()) -> dict:
    """This worker's session rows `stored` against bars-api's `served` ({ticker: (o, h, l, c, v)}), by the settle's own
    sameness (`bars_daily_settle.kind`: None = the same row at the store's grain). `diff`: tickers whose rows differ,
    `only_worker`: rows bars-api does not hold, `kept`: the tickers this worker's final pass left as they were."""
    from api.services import bars_daily_settle as ds
    kept = set(kept)
    diff, ex = [], []
    for sym in sorted(set(stored) & set(served)):
        a, b = tuple(stored[sym][:5]), tuple(served[sym][:5])
        try:
            same = ds.kind(a, b) is None
        except Exception:  # noqa: BLE001 - cannot tell: differs
            same = False
        if not same:
            diff.append(sym)
            if len(ex) < SHOWN:
                ex.append(f"{sym} {a} vs {b}")
    return {"n": len(set(stored) & set(served)), "diff": diff, "only_worker": sorted(set(stored) - set(served)),
            "kept": sorted(kept), "kept_diff": sorted(kept & set(diff)), "examples": ex}


def compare_line(asof: date, c: dict) -> str:
    return (f"[ffseed-dfirst] dry compare as-of {asof}: n={c['n']} diff={len(c['diff'])} only_worker={len(c['only_worker'])} "
            f"kept={len(c['kept'])} kept_diff={len(c['kept_diff'])}; examples: {'; '.join(c['examples']) or 'none'}")


def _key(sym: str) -> str:
    return str(sym).upper().replace(".", "-")


def refusal(asof: date, published: Optional[dict], get: Callable[[str], Optional[bytes]]) -> Optional[str]:
    """Checks 2 and 3 of the module doc (no vendor read, no write)."""
    from api.services import bars_live_store
    return published_refusal(asof, published) or final_mark_refusal(asof, get(bars_live_store.FINAL_MARK_KEY))


def run(asof: date, *, at: Optional[float] = None, parallel: bool = True, final_pass=None, stored=None,
        **build_kw) -> Optional[dict]:
    """The step (module doc). Returns the manifest it published, or None. NEVER RAISES. `build_kw` go to `ffseed.build`
    (tests: `symbols`, `read`, `min_symbols`, `now`, `splits`); `final_pass` stands in for
    `ffseed_daily_final.before_build`, `stored` for `bars_daily_settle.stored_day` (this store's rows of the session)."""
    how = mode()
    if how == "off":
        return None
    try:
        return _run(asof, how, at=at, parallel=parallel, final_pass=final_pass, stored=stored, **build_kw)
    except Exception:  # noqa: BLE001 - the night's build runs whatever happened here
        log.exception("[ffseed-dfirst] as-of %s: failed; nothing published (the night's build publishes D as before)", asof)
        return None


def _run(asof: date, how: str, *, at, parallel, final_pass, stored, **build_kw) -> Optional[dict]:
    from api.services import bars_daily_settle as ds, bars_live_store, data_sync, ffseed, ffseed_daily_final
    if not data_sync.credentials_ok():
        return None
    published = ffseed._read_published_manifest()
    why = refusal(asof, published, data_sync.get_bytes)
    st = None
    if why is None:
        st = (final_pass or ffseed_daily_final.before_build)(asof)
        why = final_pass_refusal(st)
    if why is not None:
        log.warning("[ffseed-dfirst] as-of %s: no evening D (%s)", asof, why)
        return None
    # (review of #6190 F3) THE SERVER'S ROWS: this store's rows of the session against bars-api's, ticker by ticker. Dry
    # logs it (the gate before "1"); "1" leaves out of the evening D every ticker whose row is not bars-api's, or that this
    # worker's pass left as it was (`kept`), so the evening D's newest row is the server's for every ticker it holds;
    # those tickers ask the server, as they did before this step, until the night's build.
    served = served_rows(asof, data_sync.get_bytes(bars_live_store.FINAL_MARK_KEY), data_sync.get_bytes)
    mine = (stored or ds.stored_day)(int(asof.strftime("%Y%m%d")))
    cmp = compare(mine, served or {}, (st or {}).get("kept") or ())
    log.warning(compare_line(asof, cmp) + ("" if served is not None else " (bars-api published NO rows file)"))
    if how == "dry":
        log.warning("[ffseed-dfirst] as-of %s: DRY, every check holds: the evening D would be built and published now, "
                    "without %d tickers", asof, len(set(cmp["diff"]) | set(cmp["kept"]) | set(cmp["only_worker"])))
        return None
    if served is None:
        log.warning("[ffseed-dfirst] as-of %s: no evening D (bars-api published no proven rows file)", asof)
        return None
    out = {_key(s) for s in (*cmp["diff"], *cmp["kept"], *cmp["only_worker"])}
    t0 = time.monotonic()
    iso = asof.isoformat()
    put = lambda key, blob: data_sync.put_bytes(key, blob, ffseed.CONTENT_TYPE)  # noqa: E731

    def on_pack(tf, data, entry):
        ffseed._upload_pack(entry, data)
        v2 = ffseed.is_v2_entry(entry)
        ffseed.attach_delta(tf, data, entry, ffseed.v2_view(published) if v2 else published, iso, put)
        ffseed._cache_pack(entry["key"].split("/")[1], f"{ffseed.V2_DIR}-{tf}" if v2 else tf, data)

    # the split list: the NEXT session's, read as the night's build reads it, kept on the evening D entries only
    # (`_evening_entry`); the manifest's own list stays the held build's
    kw = dict(tfs=("D",), asof=asof, ext_symbols=[], on_pack=on_pack, absent=lambda a, s: None,
              served_delisted=lambda syms: [])
    kw.update(build_kw)
    kw["symbols"] = [s for s in (kw.get("symbols") or ffseed.universe()) if _key(s) not in out]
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
    # (review of #6190 F7) composed onto the manifest as it is NOW, under the one writer's lock: a `wm_from_d` restate
    # (ffseed.restate_wm) that landed while the pack was built stays; another build or another D meanwhile: nothing
    with ffseed._MANIFEST_LOCK:
        now = ffseed._read_published_manifest()
        if (not now or now.get("build") != published["build"]
                or (now.get("tfs") or {}).get("D") != published["tfs"]["D"] or published_refusal(asof, now)):
            log.warning("[ffseed-dfirst] as-of %s: the published manifest changed while the evening D was built; "
                        "nothing published", asof)
            return None
        m = compose(now, built, asof, at if at is not None else time.time())
        body = json.dumps(m, sort_keys=True, separators=(",", ":")).encode("ascii")
        if not data_sync.put_bytes(f"{ffseed.PREFIX}/latest.json", body, "application/json"):
            log.warning("[ffseed-dfirst] as-of %s: the manifest upload failed; nothing published", asof)
            return None
    # the build devices hold is never pruned by this publish (the night's build diffs its other packs against it)
    try:
        ffseed.prune(ffseed.KEEP_BUILDS, m["build"], (published["build"], built["build"]))
    except Exception:  # noqa: BLE001
        log.exception("[ffseed-dfirst] prune failed (non-fatal)")
    d = m["tfs"]["D"]
    log.warning("[ffseed-dfirst] as-of %s: PUBLISHED the evening D %s (%s symbols, %d left out as not the server's, "
                "%d bytes, delta %d bytes from %s, chain %s) beside build %s, in %.0f s", asof, built["build"],
                d.get("symbols"), len(out), d.get("bytes", 0), d["delta"]["bytes"], d["delta"]["base"],
                [s.get("build") for s in d.get("chain") or []], published["build"], time.monotonic() - t0)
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
