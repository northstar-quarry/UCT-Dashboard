"""The history lake's daily refresh WITHOUT the owner's PC (2026-11-28): the same R2 result as daily.py.

WHY. daily.py runs on the owner's PC (Task Scheduler, 4x a day) over D:/uct-history: the vendor's 1-minute
day files, seven pack trees (~70 GB) and the split / ticker-event references. A PC that is off, asleep or
offline (11-27 06:30: "Could not resolve host: github.com") leaves the lake behind, and a day the lake
lacks is a day every intraday chart reads from the slower origin. This runs on a GitHub Actions runner.

WHAT IT NEEDS, AND WHY IT IS SMALL. A day only rewrites its CURRENT periods: one pack per series (this
month of 1m, this quarter of 5m, this year of 15/30/60/60e), ~1.7 GB. Everything else the publish needs
from the other ~460 packs is their TRAILER (pack.py: every piece's place, size, bars and CRC), which a
ranged read of the pack's tail returns without the pieces. So one run:

  1. lists the vendor's day files (sizes) for this year (and last year in January);
  2. reads the build ledger from R2 (`<prefix>state/ledger.json`: the days folded, with their sizes) and
     plans the days exactly as daily.py does (`daily.days_to_fold`: new, holes, changed, session);
  3. nothing to fold: the lag check only (exit 3 when the lake is more than one trading session behind);
  4. downloads those day files and the packs they rewrite (from R2), and runs build.py --packs on them:
     the same builder, the same bytes (folding is deterministic, and folding a day twice is a no-op);
  5. refreshes the split reference from the vendor (the last copy in R2 when that fails);
  6. builds every symbol's index from the rebuilt packs (read and CHECKED, as daily.py does) and every
     other pack's trailer (read from R2), stamps the splits, applies the ticker events (identity.py), and
     uploads the rebuilt packs first, the indexes last (publish.send). ⛔ A pack it did not rebuild is
     NEVER uploaded: only a trailer of it is on the runner. ⛔ A plan with no new day and no hole is not published on
     a weekday between 09:15 and 16:05 New York, as on the PC (daily.py, "NOT IN MARKET HOURS"): asked before the
     build and again before the packs. POSTPONED writes nothing, so the ledger names the same days to the next run;
  7. reads SPY's live index back: its newest 1m bar must reach the newest folded day, or the run fails;
  8. only then writes the ledger and `<prefix>state/runner.json` back to R2, then the day digests of the days it
     folded (`state/digests/<day>.json.gz`, day_digest.py: the arbiter's per-day digest for bars-api's parity pass).

LAG ALERT. Every run ends with the lag check: the lake (SPY's live index, the authority members read)
more than one trading session behind the vendor's newest day file is exit 3 and a red run; the workflow
posts it to Discord. Weekends and holidays never count as sessions (the vendor publishes no file).

State in R2 (under the lake's prefix, never served: the edge reads only `packs/` and `v1/index/`), kept by
lake_state.py, which BOTH writers (this and the PC's daily.py) use:
  state/lease.json           the one lease: a writer builds and publishes only while it holds it
  state/ledger.json          the build ledger of the newest verified publish (either writer)
  state/ref.json             the reference manifest (sha256 of each file below); a mismatch refuses the publish
  state/ticker_events.jsonl  identity input (the PC's ref/, uploaded by the PC every run)
  state/splits.json          the split reference, last fetched by either writer
  state/runner.json          what this runner last published, when, and from which days
A ledger day newer than SPY's LIVE last day is folded again: the ledger is a claim, the live index the fact.

Credentials (environment, never printed): DATA_SYNC_ENDPOINT_URL / DATA_SYNC_ACCESS_KEY /
DATA_SYNC_SECRET_KEY (R2), MASSIVE_ACCESS_KEY / MASSIVE_SECRET_KEY (vendor flat files), MASSIVE_API_KEY
(split reference). The Actions log is PUBLIC: this prints counts, dates and sizes only, never a key, a
URL with a credential, or a price.

    python tools/history_lake/cloud_daily.py --work /tmp/lake --bucket uct-bars-snapshots --prefix hist/
    python tools/history_lake/cloud_daily.py ... --check-only        # the lag check alone
    python tools/history_lake/cloud_daily.py ... --dry-run           # plan and print, change nothing
    python tools/history_lake/cloud_daily.py ... --force-publish     # in market hours too, though no day is new
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import bucketing  # noqa: E402  (script-mode imports, as build.py / publish.py do)
import daily  # noqa: E402
import identity  # noqa: E402
import lake_state  # noqa: E402
import pack  # noqa: E402
import piece  # noqa: E402
import publish  # noqa: E402
import spike_repairs  # noqa: E402

VENDOR_BUCKET = "flatfiles"
VENDOR_PREFIX = "us_stocks_sip/minute_aggs_v1/"
VENDOR_ENDPOINT = "https://files.massive.com"
SPLITS_URL = "https://api.massive.com/v3/reference/splits"
STATE = "state/"
EXIT_OK, EXIT_FAILED, EXIT_BEHIND = daily.EXIT_OK, daily.EXIT_FAILED, daily.EXIT_BEHIND


def log(msg: str) -> None:
    print(msg, flush=True)


# ── pure parts (tests/test_history_lake_cloud_daily.py) ─────────────────────────────────────────

def vendor_sizes(listing: Iterable[Tuple[str, int]]) -> Dict[str, int]:
    """{day: size} from (key, size) pairs of the vendor's listing (`.../YYYY/YYYY-MM-DD.csv.gz`)."""
    out = {}
    for key, size in listing:
        name = key.rsplit("/", 1)[-1]
        if name.endswith(".csv.gz") and len(name) == 17:
            out[name[:10]] = int(size)
    return out


def vendor_keys(listing: Iterable[Tuple[str, int]]) -> Dict[str, str]:
    """{day: the key the vendor LISTED for it}. The vendor files days under a month folder
    (`.../2026/12/2026-12-16.csv.gz`, seen 2026-12-19); a path built by hand without it is refused with a 403,
    not a 404, so every download uses the listed key, whatever folder layout the vendor uses."""
    out = {}
    for key, _size in listing:
        name = key.rsplit("/", 1)[-1]
        if name.endswith(".csv.gz") and len(name) == 17:
            out[name[:10]] = key
    return out


def years_for(today: _dt.date) -> List[int]:
    return sorted({today.year, today.year - 1} if today.month == 1 else {today.year})


#: One copy of the trailer readers: publish.py's (daily.py's publish reads the packs it lacks the same way).
parse_trailer = publish.parse_trailer
trailer_entries = publish.trailer_entries
remote_trailer = publish.remote_trailer
pack_key_of = publish.pack_key_of


def merge_indexes(per_pack: Iterable[Tuple[str, str, list]]) -> Dict[str, dict]:
    """symbol -> index document from (series, period, entries), in (series, period) order: the same
    documents publish.build_indexes makes from the same packs."""
    out: Dict[str, dict] = {}
    for series, period, entries in sorted(per_pack, key=lambda x: (x[0], x[1])):
        for sym, entry in entries:
            doc = out.setdefault(sym, {"v": piece.FORMAT_VERSION, "symbol": sym, "series": {}})
            doc["series"].setdefault(series, {})[period] = entry
    return dict(sorted(out.items()))


def lag_sessions(lake_last_day: Optional[str], vendor_days: Iterable[str]) -> int:
    """Sessions the vendor has PUBLISHED that the lake lacks: its day files after the lake's last day. Counting
    the files, never the calendar, is what keeps a holiday (no file) from reading as a missed session."""
    days = [d for d in vendor_days or () if d]
    if not days:
        return 0
    if not lake_last_day:
        return 99
    return sum(1 for d in days if d > lake_last_day)


def lake_last_day(index_doc: Optional[dict]) -> Optional[str]:
    """The New York date of the newest 1m bar of a live index (SPY), or None."""
    last = daily.newest_1m_bar(index_doc or {})
    if last is None:
        return None
    ny = _dt.datetime.fromtimestamp(last, _dt.timezone.utc) - _dt.timedelta(hours=5)
    return ny.date().isoformat()


#: Weekdays strictly between the lake's last day and today that may pass before the calendar alone is an
#: alarm: the vendor posts a session's file the next morning, and one holiday a week is common.
CALENDAR_ALLOWANCE = 2


def lag_verdict(lake_day: Optional[str], vendor_days: Iterable[str], today: _dt.date, *,
                max_behind: int = 1) -> Tuple[int, str]:
    """(exit code, sentence) for the lag check. BEHIND when the vendor has published more than
    `max_behind` sessions the lake lacks (our refresh failed), or when more than CALENDAR_ALLOWANCE
    weekdays have passed since the lake's last day whatever the vendor has (the vendor stopped)."""
    days = sorted(d for d in vendor_days or () if d)
    newest = days[-1] if days else None
    n = lag_sessions(lake_day, days)
    cal = daily.trading_days_between(lake_day, today) if lake_day else 99
    if n > max_behind:
        return EXIT_BEHIND, f"LAKE BEHIND: ends {lake_day}, the vendor has {newest} ({n} sessions behind)"
    if cal > CALENDAR_ALLOWANCE:
        return EXIT_BEHIND, (f"LAKE BEHIND: ends {lake_day}, {cal} weekdays before {today} "
                             f"(the vendor's newest day is {newest})")
    return EXIT_OK, f"lake ends {lake_day}; vendor's newest day {newest} ({n} behind)"


# ── the network ─────────────────────────────────────────────────────────────────────────────────

def r2_client():
    return publish.s3_client_from_env()


def vendor_client():
    import boto3
    from botocore.config import Config
    env = os.environ
    return boto3.client("s3", endpoint_url=VENDOR_ENDPOINT, aws_access_key_id=env["MASSIVE_ACCESS_KEY"],
                        aws_secret_access_key=env["MASSIVE_SECRET_KEY"], region_name="us-east-1",
                        config=Config(signature_version="s3v4", request_checksum_calculation="when_required",
                                      response_checksum_validation="when_required",
                                      retries={"max_attempts": 6, "mode": "adaptive"}, read_timeout=300))


def list_keys(client, bucket: str, prefix: str) -> List[Tuple[str, int]]:
    out, tok = [], None
    while True:
        kw = {"Bucket": bucket, "Prefix": prefix}
        if tok:
            kw["ContinuationToken"] = tok
        r = client.list_objects_v2(**kw)
        out += [(o["Key"], int(o["Size"])) for o in r.get("Contents", [])]
        tok = r.get("NextContinuationToken")
        if not tok:
            return out


def get_json(client, bucket: str, key: str) -> Optional[dict]:
    try:
        return json.loads(client.get_object(Bucket=bucket, Key=key)["Body"].read())
    except client.exceptions.NoSuchKey:
        return None


def fetch_splits(api_key: str) -> list:
    """The vendor's whole split reference (the PC's fetch_splits.py, same endpoint and fields)."""
    url = SPLITS_URL + "?" + urllib.parse.urlencode({"limit": 1000, "order": "asc", "sort": "execution_date"})
    rows = []
    while url:
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + api_key, "User-Agent": "history-lake/1"})
        for attempt in range(5):
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    j = json.loads(r.read())
                break
            except Exception as e:  # noqa: BLE001 - retried, then reported without the URL
                if attempt == 4:
                    raise publish.BuildError(f"split reference read failed: {type(e).__name__}") from None
                time.sleep(2 * (attempt + 1))
        for r_ in j.get("results") or []:
            if r_.get("ticker") and r_.get("execution_date"):
                rows.append({"ticker": r_["ticker"], "execution_date": str(r_["execution_date"])[:10],
                             "split_from": r_.get("split_from"), "split_to": r_.get("split_to")})
        url = j.get("next_url") or None
    return rows


# ── the run ─────────────────────────────────────────────────────────────────────────────────────

def check_lag(r2, bucket: str, prefix: str, vendor_days: Iterable[str], today: _dt.date) -> Tuple[int, str]:
    try:
        doc = get_json(r2, bucket, f"{prefix}v1/index/s-{daily.REFERENCE_SYMBOL}.json")
    except Exception as e:  # noqa: BLE001
        return EXIT_FAILED, f"could not read {daily.REFERENCE_SYMBOL}'s live index: {type(e).__name__}"
    return lag_verdict(lake_last_day(doc), vendor_days, today)


#: bars-api's spike-repair objects, mirrored beside the tree (spike_repairs.fetch) only when this run read them
SPIKE_DIR = "spike-repaired"


def _build(raw: Path, tree: Path, days: List[str], jobs: int) -> int:
    """build.py --packs; its output goes to a file beside the tree, never the (public) log. With bars-api's spike
    repairs when this run read them (`SPIKE_DIR` beside the tree)."""
    spike = Path(tree).parent / SPIKE_DIR
    extra = ["--spike-repairs", str(spike)] if (spike / spike_repairs.ETAGS).exists() else []
    with open(Path(tree).parent / "build.log", "wb") as out:
        return subprocess.run([sys.executable, str(HERE / "build.py"), "--raw", str(raw), "--out", str(tree),
                               "--days", ",".join(days), "--packs", "--jobs", str(jobs), "--digests", *extra],
                              stdout=out, stderr=subprocess.STDOUT).returncode


#: How long a writer may hold the lake (build + publish + state). A crashed writer's lease expires.
LEASE_TTL_S = 4 * 3600


def run(work: Path, bucket: str, prefix: str, *, dry_run: bool = False, check_only: bool = False,
        jobs: int = 4, today: Optional[_dt.date] = None, r2=None, vend=None,
        builder: Callable[[Path, Path, List[str], int], int] = _build,
        splits_fn: Optional[Callable[[], list]] = None, holder: Optional[str] = None,
        force_publish: bool = False, now: Callable[[], float] = time.time) -> int:
    """One refresh. `r2` / `vend` (S3 clients), `builder`, `splits_fn` and `now` are parameters so the rails
    can drive a whole run against stand-ins; production passes none of them (a stand-in `r2` takes the index puts too)."""
    work = Path(work)
    today = today or _dt.datetime.now(_dt.timezone.utc).date()
    index_r2 = r2 or publish.index_client_from_env()
    r2 = r2 or r2_client()
    vend = vend or vendor_client()
    splits_fn = splits_fn or (lambda: fetch_splits(os.environ["MASSIVE_API_KEY"]))
    state = lake_state.LakeState(r2, bucket, prefix)
    holder = holder or lake_state.holder_name("cloud")
    years = years_for(today)
    listing = []
    for y in years:
        listing += list_keys(vend, VENDOR_BUCKET, f"{VENDOR_PREFIX}{y}/")
    sizes = vendor_sizes(listing)
    keys = vendor_keys(listing)
    log(f"vendor: {len(sizes)} day files in {years}, newest {max(sizes) if sizes else None}")
    if check_only:
        code, msg = check_lag(r2, bucket, prefix, sizes.keys(), today)
        log(f"[lake-cloud] {msg}")
        return code

    ledger = state.get_json(lake_state.LEDGER)
    if not ledger or not isinstance(ledger.get("days"), dict):
        log(f"[lake-cloud] no build ledger at {prefix}{lake_state.STATE}{lake_state.LEDGER}: seed it first")
        return EXIT_FAILED
    # ⛔ THE LEDGER IS A CLAIM, THE LIVE INDEX IS THE FACT: a ledger day newer than SPY's live last day is not
    # in the bucket (a publish that never landed, or another writer's publish over it), so it is folded again.
    live_last = lake_last_day(get_json(r2, bucket, f"{prefix}v1/index/s-{daily.REFERENCE_SYMBOL}.json"))
    unproven = sorted(d for d in ledger["days"] if live_last is None or d > live_last)
    if unproven:
        log(f"[lake-cloud] ledger days not in the live index, folded again: {unproven}")
        ledger["days"] = {d: v for d, v in ledger["days"].items() if d not in unproven}
    # bars-api's spike repairs (spike_repairs.py): laid over the folded bars, and a held day whose repairs changed
    # is folded again. Not read: neither (the next run that reads them folds those days again).
    spike = None
    try:
        spike = spike_repairs.fetch(r2, bucket, work / SPIKE_DIR, log=log)
    except Exception as e:  # noqa: BLE001
        log(f"[lake-cloud] bars-api's spike repairs not read ({type(e).__name__}); folding without them")
        shutil.rmtree(work / SPIKE_DIR, ignore_errors=True)
    plan = daily.days_to_fold(sizes, ledger["days"], spike=spike)
    days = sorted(set(daily.plan_days(plan)) | (set(unproven) & set(sizes)))
    log(f"plan: new={plan['new']} holes={plan['holes']} changed={plan['changed']} session={plan['session']} "
        f"repaired={plan['repaired']} volume={plan['volume']} unproven={unproven}")
    if not days:
        code, msg = check_lag(r2, bucket, prefix, sizes.keys(), today)
        log(f"[lake-cloud] nothing to fold; {msg}")
        return code
    if dry_run:
        log(f"[lake-cloud] dry run: would fold {days} and rebuild {daily.touched_packs(days)}")
        return EXIT_OK

    try:
        state.take(holder, LEASE_TTL_S)
    except lake_state.LeaseBusy as e:
        code, msg = check_lag(r2, bucket, prefix, sizes.keys(), today)
        log(f"[lake-cloud] another writer holds the lake ({e}); not folding this run. {msg}")
        return code
    try:
        try:
            ref = read_identity_ref(state, log)
        except IdentitySkip as e:
            # BEFORE anything is fetched or written (review of #6291, F2): the lake stays as the PC published it
            code, msg = check_lag(r2, bucket, prefix, sizes.keys(), today)
            log(f"[lake-cloud] SKIPPED, nothing published: {e}; the PC's next run writes a matching one. {msg}")
            return code
        # no new day: not in market hours (daily._work, the same rule, asked under the lease)
        urgent = bool(plan["new"] or plan["holes"] or unproven or force_publish) or state.publish_open()
        try:
            if not urgent and bucketing.in_market_hours(now(), daily.PUBLISH_LEAD_S):
                raise lake_state.Postponed("before the build")
            return _fold_and_publish(work, bucket, prefix, r2, vend, state, holder, ledger, sizes, days, today, keys=keys,
                                     jobs=jobs, builder=builder, splits_fn=splits_fn, ref=ref, index_r2=index_r2,
                                     hold=None if urgent else lambda: bucketing.in_market_hours(now()))
        except lake_state.Postponed as e:
            code, msg = check_lag(r2, bucket, prefix, sizes.keys(), today)
            log(f"[lake-cloud] POSTPONED ({e}): no new day, and a repeat is not published in market hours; {len(days)} "
                f"days wait for the next run outside them. {msg}")
            return code
    except lake_state.LeaseBusy as e:
        log(f"[lake-cloud] REFUSED to publish: {e}")
        return EXIT_FAILED
    finally:
        try:
            state.release()
        except Exception as e:  # noqa: BLE001 - it expires on its own
            log(f"[lake-cloud] lease not released ({type(e).__name__}); it expires in {LEASE_TTL_S // 3600} h")


def _fold_and_publish(work, bucket, prefix, r2, vend, state, holder, ledger, sizes, days, today, *, keys,
                      jobs, builder, splits_fn, index_r2, ref=None, hold=None) -> int:
    tree = work / "tree"
    raw = work / "raw"
    (tree / "packs").mkdir(parents=True, exist_ok=True)
    # 4. the day files and the packs they rewrite
    for d in days:
        dst = raw / d[:4] / f"{d}.csv.gz"
        dst.parent.mkdir(parents=True, exist_ok=True)
        vend.download_file(VENDOR_BUCKET, keys[d], str(dst))
        if dst.stat().st_size != sizes[d]:
            log(f"[lake-cloud] {d}: downloaded {dst.stat().st_size} bytes, the vendor lists {sizes[d]}")
            return EXIT_FAILED
    remote_packs = {}
    for key, size in list_keys(r2, bucket, f"{prefix}packs/"):
        sp = pack_key_of(key, prefix)
        if sp:
            remote_packs[sp] = (key, size)
    touched = daily.touched_packs(days)
    for rel in touched:
        series, period = rel[:-5].split("/")
        if (series, period) in remote_packs:
            key, size = remote_packs[(series, period)]
            dst = tree / "packs" / series / f"{period}.pack"
            dst.parent.mkdir(parents=True, exist_ok=True)
            r2.download_file(bucket, key, str(dst))
            if dst.stat().st_size != size:
                log(f"[lake-cloud] {key}: downloaded {dst.stat().st_size} of {size} bytes")
                return EXIT_FAILED
    (tree / "ledger.json").write_text(json.dumps(ledger), encoding="utf-8")
    log(f"fetched {len(days)} day files and {len(touched)} packs")

    built_at = time.time()
    rc = builder(raw, tree, days, jobs)
    if rc != 0:
        log(f"[lake-cloud] build failed (exit {rc}); nothing published")
        return EXIT_FAILED
    new_ledger = json.loads((tree / "ledger.json").read_text(encoding="utf-8"))
    through = max(max(new_ledger["days"]), days[-1])

    # 5. the references: ONE source in R2 (lake_state), read back hash-checked by every publish
    try:
        fresh = splits_fn()
        if not fresh:
            raise publish.BuildError("the vendor returned no splits")
        state.put_ref("splits.json", json.dumps({"rows": fresh}).encode(), holder)
    except Exception as e:  # noqa: BLE001 - the last copy in R2 is used, as daily.py does
        log(f"[lake-cloud] split reference not refreshed ({type(e).__name__}); publishing with the last one")
    events = work / "ref" / identity.EVENTS_FILE
    try:
        rows = json.loads(state.get_ref("splits.json")).get("rows") or []
        events.parent.mkdir(parents=True, exist_ok=True)
        events.write_bytes(state.get_ref(identity.EVENTS_FILE))
    except lake_state.RefMismatch as e:
        log(f"[lake-cloud] REFUSED: {e}; nothing published")
        return EXIT_FAILED
    if not rows:
        log("[lake-cloud] no split reference at all; nothing published")
        return EXIT_FAILED

    # 6. indexes: rebuilt packs read and checked; every other pack by its trailer
    local = dict(publish.collect_packs([tree]))
    per_pack = [publish._read_pack((k, p, True)) for k, p in local.items()]
    for (series, period), (key, size) in sorted(remote_packs.items()):
        if (series, period) not in local:
            per_pack.append((series, period, remote_trailer(r2, bucket, key, size, series, period)))
    indexes = merge_indexes(per_pack)
    log(f"{len(per_pack)} packs ({len(local)} rebuilt), {len(indexes):,} symbols")
    publish.stamp_indexes(indexes, rows, through)
    st = identity.apply(indexes, identity_plans(indexes, events, state, log, ref=ref))
    log(f"identity: {st['cut']} cut, {st['stitched']} stitched, {st['joined']} joined")

    publish.refuse_lost_history(r2, bucket, prefix, [(s, p) for s, p, _entries in per_pack], indexes)
    # ⛔ ONLY the packs this run rebuilt are in `local`: a pack read by its trailer is never sent.
    force = {f"{prefix}{pack.pack_relpath(s, p)}" for (s, p) in local}
    # `renew` fails closed: never publish on a lease that expired or changed hands (before the packs, and the indexes)
    publish.send(r2, index_r2, bucket, prefix, local, indexes, force=force, log=log, state=state,
                 renew=lambda: state.renew(LEASE_TTL_S), hold=hold)

    # 7. verify, 8. only then record
    doc = get_json(r2, bucket, f"{prefix}v1/index/s-{daily.REFERENCE_SYMBOL}.json")
    if not daily.reaches_day(daily.newest_1m_bar(doc or {}), through):
        log(f"[lake-cloud] {daily.REFERENCE_SYMBOL}'s live index does not reach {through}")
        return EXIT_FAILED
    state.renew(LEASE_TTL_S)          # never record on a lease that lapsed
    state.put_json(lake_state.LEDGER, new_ledger)
    state.put_json("runner.json", {"published_through": through, "at": time.time(), "runner": holder,
                                   "days": days, "built_at": built_at})
    log(f"[lake-cloud] published through {through} ({len(days)} days, {len(local)} packs)")
    # the arbiter's day digests of the days folded (build.py --digests): state/digests/, never served
    state.put_digests(tree / "digests", days, log=log)
    code, msg = check_lag(r2, bucket, prefix, sizes.keys(), today)
    log(f"[lake-cloud] {msg}")
    return code


class IdentitySkip(RuntimeError):
    """The PC's proven identity reference was built from other holder / keep files than this checkout's: the run must
    not publish (review of #6291, F2: a dry publish over a proven lake put back every HOLDER / DARK-cut piece)."""


def read_identity_ref(state, log=print) -> dict:
    """The PC's identity reference (publish.IDENTITY_REF). No reference (a PC that never wrote one) is "dry", which is
    what such a PC publishes; this runner's own environment never chooses (one authority: the PC's). A reference that
    fails its hash raises lake_state.RefMismatch. A PROVEN reference whose holder / keep inputs
    (identity.inputs_sha256) are not this checkout's, or that carries none (a PC on #6233's code), raises
    IdentitySkip: the run publishes NOTHING (neither the PC's plan, built from inputs we do not hold, nor a dry one
    over its cuts) until the PC's next run writes a matching reference."""
    try:
        ref = json.loads(state.get_ref(publish.IDENTITY_REF))
    except lake_state.RefMismatch as e:
        if "not in the reference manifest" not in str(e):
            raise
        return {"mode": "dry", "liquid": None}
    mine = identity.inputs_sha256()
    if publish.proven_mode(ref.get("mode")) == "1" and ref.get("inputs") != mine:
        theirs = ref.get("inputs") or {}
        raise IdentitySkip("the PC's proven identity reference was built from other holder / keep files than this "
                           f"checkout's (holders {'same' if theirs.get('holders') == mine['holders'] else 'differ'}, "
                           f"keep {'same' if theirs.get('keep') == mine['keep'] else 'differ'})")
    return ref


def identity_plans(indexes: Dict[str, dict], events: Path, state, log=print, ref: Optional[dict] = None
                   ) -> Dict[str, dict]:
    """(review of #6233, F5) The SAME identity plan the PC's publish applies (publish.proven_plans), from the PC's
    identity reference (`read_identity_ref`, or `ref` already read) and the repo's holder and keep files. Until this,
    a cloud publish after a proven PC publish put every HOLDER / DARK-cut piece back."""
    ref = read_identity_ref(state, log) if ref is None else ref
    return publish.proven_plans(indexes, identity.load_records(events), ref.get("mode"), say=log,
                                liquid=ref.get("liquid"))


def compare_live(work: Path, bucket: str, prefix: str, *, sample: int = 200, seed: int = 7) -> int:
    """PROOF OF EQUIVALENCE, no writes: build every index the way `run` does, from every pack's TRAILER
    (none rebuilt), the split reference and ticker events in state, as of the ledger's last day, and
    compare them with the LIVE indexes (published by the PC's publish.py) for SPY, AAPL and `sample`
    random symbols. Prints symbol names and counts only. 0 when every compared document is identical."""
    import random
    r2 = r2_client()
    ledger = get_json(r2, bucket, f"{prefix}{STATE}ledger.json") or {}
    as_of = max((ledger.get("days") or {"": 0}).keys())
    rows = (get_json(r2, bucket, f"{prefix}{STATE}splits.json") or {}).get("rows") or []
    per_pack = []
    for key, size in list_keys(r2, bucket, f"{prefix}packs/"):
        sp = pack_key_of(key, prefix)
        if sp:
            per_pack.append((sp[0], sp[1], remote_trailer(r2, bucket, key, size, *sp)))
    indexes = merge_indexes(per_pack)
    publish.stamp_indexes(indexes, rows, as_of)
    events = Path(work) / "ref" / identity.EVENTS_FILE
    events.parent.mkdir(parents=True, exist_ok=True)
    r2.download_file(bucket, f"{prefix}{STATE}{identity.EVENTS_FILE}", str(events))
    identity.apply(indexes, identity_plans(indexes, events, lake_state.LakeState(r2, bucket, prefix), log))
    syms = sorted(indexes)
    pick = ["SPY", "AAPL"] + random.Random(seed).sample(syms, min(sample, len(syms)))
    same = differ = missing = 0
    for sym in pick:
        live = get_json(r2, bucket, f"{prefix}{piece.index_relpath(sym)}")
        if live is None:
            missing += 1
            log(f"  {sym}: no live index")
        elif publish._json_bytes(live) == publish._json_bytes(indexes[sym]):
            same += 1
        else:
            differ += 1
            log(f"  {sym}: DIFFERS from the live index")
    log(f"[lake-cloud] compare as of {as_of}: {len(per_pack)} packs, {len(indexes):,} symbols; "
        f"{same} identical, {differ} differ, {missing} missing of {len(pick)} compared")
    return EXIT_OK if differ == 0 and missing == 0 else EXIT_FAILED


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--work", type=Path, required=True)
    ap.add_argument("--bucket", default="uct-bars-snapshots")
    ap.add_argument("--prefix", default="hist/")
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--check-only", action="store_true")
    ap.add_argument("--force-publish", action="store_true",
                    help="publish in market hours too, though no day is new (09:15-16:05 New York, weekdays)")
    ap.add_argument("--compare", type=int, metavar="N", help="prove equivalence with the live indexes (no writes)")
    a = ap.parse_args(argv)
    try:
        if a.compare is not None:
            return compare_live(a.work, a.bucket, a.prefix, sample=a.compare)
        return run(a.work, a.bucket, a.prefix, dry_run=a.dry_run, check_only=a.check_only, jobs=a.jobs,
                   force_publish=a.force_publish)
    except Exception as e:  # noqa: BLE001
        # ⛔ THE LOG IS PUBLIC. An exception's text can carry a vendor row (a symbol and its prices); only its
        # type and where it was raised are printed, never its message or a traceback.
        log(f"[lake-cloud] FAILED: {failure_line(e)}")
        return EXIT_FAILED


def failure_line(e: BaseException) -> str:
    """`<ExceptionType> at <file>:<line>` of the innermost frame: no message, no values. A storage or vendor refusal
    also says which request was refused and the status code (`HeadObject 403`): the request's name and a number, never
    a key, a bucket, a URL or the answer's text. Without them a refused vendor download and a refused R2 write read
    the same (2026-12-10)."""
    import traceback
    tb = traceback.extract_tb(e.__traceback__)
    where = f" at {Path(tb[-1].filename).name}:{tb[-1].lineno}" if tb else ""
    op = getattr(e, "operation_name", None)
    status = (getattr(e, "response", None) or {}).get("ResponseMetadata", {}).get("HTTPStatusCode")
    what = f" ({op} {status})" if isinstance(op, str) and op.isalnum() and isinstance(status, int) else ""
    return f"{type(e).__name__}{what}{where}"


if __name__ == "__main__":
    sys.exit(main())
