"""Keep the history lake current: fold each new vendor day into the lake and publish it (2026-11-17).

WHY. The lake was built and published once (2026-11-16, data through Fri 11-13). Nothing extended it,
so the distance between where the lake ends and where a chart's server bars begin grew every day:
on 11-17 a 1m chart of AAPL / NVDA had Monday's premarket and morning in NEITHER (the BarStore now
refuses to join across such a hole, #1735, but then deep history comes from the slower server
window). The lake has to end where the vendor's last published day ends.

WHAT ONE RUN DOES (idempotent; nothing new -> nothing done):
  1. download the vendor's 1-minute day files the PC lacks (`download_minute_aggs.py`)
  2. the new days = raw day files after the newest day in the tree's ledger (ascending only: the
     builder folds days in date order), none -> status only
  3. refresh the split reference (`fetch_splits.py`; on failure the last one is kept)
  4. back up the packs those days will rewrite (their month / quarter / year), keep 7 days of backups
  5. build those days into the tree (build.py --packs) at below-normal priority, under the shared
     heavy lock
  6. publish every tree (publish.py): indexes for every symbol, packs rebuilt by this run ALWAYS sent
     (`--force-since`), the rest only if the bucket lacks them; indexes last. A pack only the bucket holds
     (this PC holds 2025 on, the bucket 1m from 2003) is indexed from its trailer there (`--bucket-trailers`)
  7. read the live index of a reference symbol back from the bucket: its newest 1m bar must reach the
     newest folded day, or the run fails
  8. write <root>/daily-status.json
     ⛔ NOT IN MARKET HOURS WITHOUT A NEW DAY (2026-12-30): a publish leaves the tickers refused at the edge until their
     indexes are up (publish.upload), so a plan with no `new` day and no `holes` is not published on a weekday between
     09:15 and 16:05 New York (bucketing.MARKET_HOURS_MIN). It is asked before the build (with PUBLISH_LEAD_S, so a
     build that would be too late is not begun) and again right before the packs go (the locks can take an hour): exit
     0, `step: postponed`, and the next run publishes it (UNSENT_FILE when it was built already). `--force-publish`
     publishes at any hour, and so does a run that finds an unfinished publish (lake_state.publish_open)
  9. NIGHTLY (`nightly`, 2026-12-22; review of #6041 M1/M2), once a night after a verified publish, outside US market
     hours, AFTER the lease is released and daily-status.json is written, within NIGHTLY_BUDGET_S: the read-only
     series-start coverage check (series_coverage.py; LAKE_SERIES_COVERAGE=0 turns it off) and, only when
     LAKE_EVENTS_REFRESH=1, a STAGED events refresh (ticker_events.py: never the live file). Neither ever fails the
     run; an alert is written into daily-status.json as `alert` (the line the morning checks read) and posted only
     when a webhook is set (series_coverage.WEBHOOK_ENVS).

Exit: 0 published or already current; 1 a step failed; 3 nothing new to fold but the lake is more
than one trading day behind (the vendor has not published a day yet, or the download failed).

Run (the scheduled task runs master's copy of this file, exported by tools/history_lake/run_daily.cmd):
    python tools/history_lake/daily.py --root D:/uct-history --tree packs-7 \
        --bucket uct-bars-snapshots --prefix hist/ [--dry-run] [--refold A..B,C] [--force-publish]

--refold (one-off repairs): held days to fold again in this run, any year whose day file is on disk. Every
pack they touch is rewritten (a rewritten pack keeps only the session's bars, build.py), backed up, sent
and checked like a new day's.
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
from pathlib import Path
from typing import Callable, Iterable, List, Optional, Sequence

HERE = Path(__file__).resolve().parent
if __package__ in (None, ""):  # script mode (the scheduled task runs this file directly)
    sys.path.insert(0, str(HERE))
    import bucketing  # type: ignore[no-redef]
    import lake_state  # type: ignore[no-redef]
    import server_volume  # type: ignore[no-redef]
    import spike_repairs  # type: ignore[no-redef]
else:
    from . import bucketing, lake_state, server_volume, spike_repairs
HEAVY_LOCK = Path(r"C:\Users\Patrick\uct-clips\tools\heavy_lock.py")
SERIES_PERIOD = {"1": "month", "5": "quarter", "15": "year", "30": "year", "60": "year", "60e": "year"}
# (2026-12-22) 2, was 7. A backup is the packs one run is about to rewrite (~1.5-1.8 GB on the production PC), a run
# happens three times a day, and every run that ends OK has published and VERIFIED the packs it rewrote: seven days
# kept ~21 copies (~35 GB) on a disk that fell to 5.5 GB free on 12-21 (the chart rig skips its pairs under 10 GB).
# Two days still covers a weekend of failed runs.
BACKUP_KEEP_DAYS = 2
REFERENCE_SYMBOL = "SPY"
EXIT_OK, EXIT_FAILED, EXIT_BEHIND = 0, 1, 3
#: A repeat's build is not begun this close to the market's hours (2026-12-30): from a run's start to its first pack the
#: cloud took 18 min (run 52772369953), this PC 20 to 45 (a build of 11 to 29 min, then the indexes).
PUBLISH_LEAD_S = 45 * 60
#: {"since": when the build began, "days": folded by it} of packs built here that no verified publish has carried yet
UNSENT_FILE = "daily-unsent.json"


# ── pure parts (tests/test_history_lake_daily.py) ───────────────────────────────────────────────

def raw_days(raw_dir: Path, years: Iterable[int]) -> List[str]:
    """Every vendor day file present, 'YYYY-MM-DD', ascending."""
    return sorted(raw_sizes(raw_dir, years))


def raw_sizes(raw_dir: Path, years: Iterable[int]) -> dict:
    """{day: byte size} of every vendor day file present (the downloader keeps each at the vendor's
    listed size, re-fetching one the vendor rewrote)."""
    out = {}
    for y in years:
        d = Path(raw_dir) / str(y)
        if d.is_dir():
            for f in d.iterdir():
                if f.name.endswith(".csv.gz") and len(f.name) == 17:
                    out[f.name[:10]] = f.stat().st_size
    return out


#: Held days this recent are re-checked against the vendor's file: a day file can be rewritten after
#: it was first folded (an early copy before ~11:00 ET, or a correction months later).
REVISIT_DAYS = 10


def new_days(raw: Sequence[str], ledger_days: Iterable[str]) -> List[str]:
    """The days AFTER the newest day the tree holds (the common case: yesterday)."""
    have = set(ledger_days)
    last = max(have) if have else ""
    return [d for d in raw if d > last and d not in have]


def days_to_fold(sizes: dict, ledger: dict, *, revisit: int = REVISIT_DAYS, asked: Iterable[str] = (),
                 spike: Optional[dict] = None) -> dict:
    """What this run folds, by reason, each list ascending:
      new      after the newest held day;
      holes    present now, inside the tree's range, but never folded (a failed download fixed later):
               never left behind for good;
      changed  among the newest `revisit` held days, the vendor's file is not the size that was folded
               (the builder refolds a day whose size changed);
      session  (2026-12-17) a held day that may still hold bars outside the session bars-api serves
               (bucketing.folded_under_another_rule: from 2026-12-07, folded before the lake kept exactly that
               session). Folding it again is what takes those bars out (build.py), whatever its age;
      asked    held days named by `--refold` (their files present): folded again as they are, which rewrites
               every pack they touch (build.py --rebuild; a rewritten pack keeps only the session's bars);
      repaired (2026-12-18) `spike` ({day: digest} of bars-api's spike-repair objects, spike_repairs.fetch; None:
               not read this run, no day for this reason): a held day whose ledger names another repair digest
               than bars-api's object now has (repaired since it was folded, again, or undone), whatever its age.
               build.py --spike-repairs folds it again and records the digest;
      volume   (2026-12-18) a held day folded under another 30 / 60 / 60e volume rule than server_volume.RULE (or
               before the rule was recorded), from server_volume.CHECK_FROM on: build.py folds it again."""
    held = {d: (v or {}) for d, v in (ledger or {}).items()}
    if not held:
        return {"new": sorted(sizes), "holes": [], "changed": [], "session": [], "asked": [], "repaired": [],
                "volume": []}
    first, last = min(held), max(held)
    recent = set(sorted(held)[-revisit:]) if revisit > 0 else set()
    changed = sorted(d for d in sizes if d in recent and held[d].get("size") is not None
                     and int(held[d]["size"]) != int(sizes[d]))
    return {
        "new": sorted(d for d in sizes if d > last),
        "holes": sorted(d for d in sizes if first < d < last and d not in held),
        "changed": changed,
        "session": sorted(d for d in sizes if d in held and d not in changed
                          and bucketing.folded_under_another_rule(d, held[d])),
        "asked": sorted({d for d in asked if d in held and d in sizes}),
        "repaired": [] if spike is None else sorted(
            d for d in sizes if d in held and d not in changed and held[d].get("spike") != spike.get(d)),
        "volume": sorted(d for d in sizes if d in held and d not in changed
                         and server_volume.folded_under_another_rule(d, held[d])),
    }


def expand_days(spec: str) -> List[str]:
    """'A..B, C' -> every calendar day of A..B, then C, as 'YYYY-MM-DD' (days_to_fold keeps the held ones)."""
    out = set()
    for part in (p.strip() for p in (spec or "").split(",")):
        if not part:
            continue
        a, _, b = part.partition("..")
        d, end = _dt.date.fromisoformat(a.strip()), _dt.date.fromisoformat((b or a).strip())
        if end < d:
            raise ValueError(f"--refold range runs backwards: {part}")
        while d <= end:
            out.add(d.isoformat())
            d += _dt.timedelta(days=1)
    return sorted(out)


def plan_days(plan: dict) -> List[str]:
    """Every day a plan (days_to_fold) folds, ascending: the union of its reasons."""
    return sorted(set().union(*(plan[k] for k in PLAN_REASONS)))


#: The reasons days_to_fold names, every one of them folded.
PLAN_REASONS = ("new", "holes", "changed", "session", "asked", "repaired", "volume")


def period_of(day: str, series: str) -> str:
    y, m = int(day[:4]), int(day[5:7])
    kind = SERIES_PERIOD[series]
    if kind == "month":
        return f"{y:04d}-{m:02d}"
    if kind == "quarter":
        return f"{y:04d}Q{(m - 1) // 3 + 1}"
    return f"{y:04d}"


def touched_packs(days: Iterable[str]) -> List[str]:
    """The pack paths (relative to <tree>/packs) the days rewrite: '<series>/<period>.pack'."""
    return sorted({f"{s}/{period_of(d, s)}.pack" for d in days for s in SERIES_PERIOD})


def trading_days_between(last_day: str, today: _dt.date) -> int:
    """Weekdays after `last_day` and before `today` (holidays count, so this can over-report by one
    around a holiday: a false 'behind', never a missed one)."""
    d = _dt.date.fromisoformat(last_day) + _dt.timedelta(days=1)
    n = 0
    while d < today:
        n += d.weekday() < 5
        d += _dt.timedelta(days=1)
    return n


def newest_1m_bar(index_doc: dict) -> Optional[int]:
    periods = ((index_doc or {}).get("series") or {}).get("1") or {}
    lasts = [e.get("last") for e in periods.values() if isinstance(e, dict) and isinstance(e.get("last"), int)]
    return max(lasts) if lasts else None


def reaches_day(last_epoch: Optional[int], day: str) -> bool:
    """Does a bar at `last_epoch` (UTC seconds) fall on or after `day` in New York (UTC-5 floor)?"""
    if last_epoch is None:
        return False
    ny = _dt.datetime.fromtimestamp(last_epoch, _dt.timezone.utc) - _dt.timedelta(hours=5)
    return ny.date().isoformat() >= day


# ── the run ───────────────────────────────────────────────────────────────────────────────────

def _run(cmd: List[str], log: Callable[[str], None], *, low_priority: bool = False) -> int:
    log("$ " + " ".join(str(c) for c in cmd))
    flags = 0
    if low_priority and os.name == "nt":
        flags = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0)
    return subprocess.run([str(c) for c in cmd], creationflags=flags).returncode


def _locked(label: str, cmd: List[str], timeout_s: int) -> List[str]:
    # (2026-12-21) queue class "high": this is production work (members' history lake). At "normal" it waited 1.5 h+
    # behind chart test runs on 12-20/21, inside a 4 h lock timeout, so a busy night could skip a day's publish.
    return [sys.executable, str(HEAVY_LOCK), "--timeout", str(timeout_s), "--label", label, "--priority", "high", "run", "--"] + cmd


def _bucket_index(bucket: str, prefix: str, symbol: str) -> Optional[dict]:
    import boto3
    env = os.environ
    s3 = boto3.client("s3", endpoint_url=env["DATA_SYNC_ENDPOINT_URL"], aws_access_key_id=env["DATA_SYNC_ACCESS_KEY"],
                      aws_secret_access_key=env["DATA_SYNC_SECRET_KEY"], region_name=env.get("DATA_SYNC_REGION", "auto"))
    obj = s3.get_object(Bucket=bucket, Key=f"{prefix}v1/index/s-{symbol}.json")
    return json.loads(obj["Body"].read())


def run(root: Path, tree: str, bucket: str, prefix: str, *, dry_run: bool = False,
        runner: Callable = _run, read_index: Callable = _bucket_index, today: Optional[_dt.date] = None,
        log: Callable[[str], None] = print, now: Callable[[], float] = time.time, state=None,
        holder: str = "pc", refold: Sequence[str] = (), force_publish: bool = False,
        spike_fetch: Optional[Callable[[Path], dict]] = None, after: Optional[Callable] = None) -> int:
    """`state` (lake_state.LakeState, main() passes one): the R2 lease both writers take around build and
    publish, the shared references and the shared ledger. None: no coordination (the rails, --no-lease).
    `refold`: held days to fold again this run (`--refold`), any year whose day file is on disk.
    `spike_fetch(folder)` (main() passes spike_repairs.fetch): mirrors bars-api's spike-repair objects into
    `folder` and returns {day: digest}; the build lays them over the bars (build.py --spike-repairs) and the plan
    folds again every held day whose repairs changed (`repaired`). None, or a fetch that fails: neither.
    `after(root, status, log=, now=)` (main() passes `nightly`): run after a verified publish (step 9). None: nothing.
    `force_publish` (`--force-publish`): publish in market hours too, whatever the plan."""
    root = Path(root)
    tree_dir = root / tree
    today = today or _dt.date.today()
    status = {"started": now(), "tree": tree, "days": [], "ok": False, "step": "start"}

    def finish(code: int, **kw) -> int:
        status.update(kw, finished=now(), exit=code)
        if not dry_run:
            tmp = root / "daily-status.json.tmp"
            tmp.write_text(json.dumps(status, indent=1), encoding="utf-8")
            os.replace(tmp, root / "daily-status.json")
        log(summary_line(code, status))
        return code

    years = sorted({today.year, today.year - 1} if today.month == 1 else {today.year})
    status["step"] = "download"
    dl = [sys.executable, str(root / "tools" / "download_minute_aggs.py"), "--from", str(years[0]),
          "--to", str(years[-1]), "--workers", "2"]
    if not dry_run and runner(dl, log) != 0:
        log("[lake-daily] download failed; folding whatever is already on disk")

    spike, spike_dir = None, root / "spike-repaired"
    if spike_fetch is not None:
        status["step"] = "spike-repairs"
        try:
            spike = spike_fetch(spike_dir)
            status["spike_repaired_days"] = len(spike)
        except Exception as e:  # noqa: BLE001 - folded without them; the next run that reads them folds again
            log(f"[lake-daily] bars-api's spike repairs not read ({type(e).__name__}); folding without them")
            status["spike_error"] = type(e).__name__

    ledger = json.loads((tree_dir / "ledger.json").read_text(encoding="utf-8"))
    held_days = ledger.get("days") or {}
    held = list(held_days.keys())
    plan = days_to_fold(raw_sizes(root / "raw", sorted(set(years) | {int(d[:4]) for d in refold})), held_days,
                        asked=refold, spike=spike)
    days = plan_days(plan)
    status["days"] = days
    status["plan"] = plan
    lake_last = max(held) if held else None
    # What the BUCKET was last proven to hold (written only after a verified publish). The build ledger
    # is not that: a run that built, then failed to publish, recorded its days anyway.
    state_file = root / "daily-state.json"
    try:
        published = json.loads(state_file.read_text(encoding="utf-8")).get("published_through")
    except (OSError, ValueError):
        published = None
    day_missing = bool(lake_last and (published is None or published < lake_last))
    # (2026-12-30) ⛔ `published_through` cannot say that a REPEAT was built and not sent (held back in market hours, a
    # publish that failed): it equals the ledger's last day before and after, so the next run read "current" and the
    # rebuilt packs were never sent. UNSENT_FILE says it, and since when: every pack written from then on is sent.
    unsent = _unsent(root)
    status["published_through"] = published
    # what makes a publish worth its gap at any hour: a day the members do not have yet
    urgent = bool(plan.get("new") or plan.get("holes") or day_missing or force_publish)
    if not days and not day_missing and not unsent:
        behind = trading_days_between(lake_last, today) if lake_last else 99
        status["lake_last_day"] = lake_last
        if behind > 1:
            return finish(EXIT_BEHIND, step="nothing-new", reason=f"lake ends {lake_last}, {behind} trading days behind")
        return finish(EXIT_OK, step="current", ok=True, reason=f"lake ends {lake_last}")

    if state is not None and not dry_run:
        try:
            state.take(holder, LEASE_TTL_S)
        except lake_state.LeaseBusy as e:
            return finish(EXIT_OK, step="lease", ok=True, reason=f"another writer holds the lake ({e})")
        try:
            code = _work(root, tree, bucket, prefix, tree_dir, days, lake_last, status, finish, state=state,
                         holder=holder, runner=runner, read_index=read_index, log=log, now=now, dry_run=dry_run,
                         rebuild=bool(plan["asked"]), spike_dir=spike_dir if spike is not None else None,
                         urgent=urgent, unsent=unsent)
        finally:
            try:
                state.release()
            except Exception as e:  # noqa: BLE001 - it expires on its own
                log(f"[lake-daily] lease not released ({type(e).__name__}); it expires on its own")
        return _after_publish(root, code, status, after, log=log, now=now, dry_run=dry_run)
    code = _work(root, tree, bucket, prefix, tree_dir, days, lake_last, status, finish, state=None,
                 holder=holder, runner=runner, read_index=read_index, log=log, now=now, dry_run=dry_run,
                 rebuild=bool(plan["asked"]), spike_dir=spike_dir if spike is not None else None,
                 urgent=urgent, unsent=unsent)
    return _after_publish(root, code, status, after, log=log, now=now, dry_run=dry_run)


def summary_line(code: int, status: dict) -> str:
    """The run's last line in daily.log, the one the morning check reads (runbook: history-lake-daily.md). It carries
    step 9's `alert` too (re-review of #6041 M2: no webhook is set on the production PC)."""
    keys = ("step", "days", "ok", "reason") + (("alert",) if status.get("alert") else ())
    return f"[lake-daily] exit {code}: {json.dumps({k: status.get(k) for k in keys})}"


def _after_publish(root: Path, code: int, status: dict, after: Optional[Callable], *, log, now, dry_run) -> int:
    """Step 9, OUTSIDE the lease and after finish() wrote the run's status (review of #6041 M1): only after a verified
    publish. Its result, and any alert line, are written into daily-status.json again. Never changes `code`."""
    if after is None or dry_run or code != EXIT_OK or not str(status.get("reason") or "").startswith("published"):
        return code
    try:
        after(root, status, log=log, now=now)
    except Exception as e:  # noqa: BLE001 - the publish stands
        status["nightly"] = {"error": type(e).__name__}
        log(f"[lake-daily] nightly pass failed ({type(e).__name__})")
    try:
        tmp = Path(root) / "daily-status.json.tmp"
        tmp.write_text(json.dumps(status, indent=1), encoding="utf-8")
        os.replace(tmp, Path(root) / "daily-status.json")
    except OSError as e:
        log(f"[lake-daily] daily-status.json not rewritten after step 9 ({type(e).__name__})")
    log(summary_line(code, status))                    # the run's summary again, last, with step 9's alert
    return code


#: How long the PC may hold the lake: a build and a publish can each take hours on its disk.
LEASE_TTL_S = 8 * 3600


def _sync_refs(root: Path, state, holder: str, splits_fresh: bool, log) -> Optional[str]:
    """ONE source for the references (lake_state): the PC's fresh split table and its hand-kept ticker events
    go up; the split table every publish uses comes back down, hash-checked. Returns a refusal or None."""
    ref = root / "ref"
    try:
        if splits_fresh and (ref / "splits.json").exists():
            state.put_ref("splits.json", (ref / "splits.json").read_bytes(), holder)
        if (ref / "ticker_events.jsonl").exists():
            state.put_ref("ticker_events.jsonl", (ref / "ticker_events.jsonl").read_bytes(), holder)
        data = state.get_ref("splits.json")
    except lake_state.RefMismatch as e:
        return f"reference refused: {e}"
    ref.mkdir(parents=True, exist_ok=True)
    tmp = ref / "splits.json.tmp"
    tmp.write_bytes(data)
    os.replace(tmp, ref / "splits.json")
    return _sync_identity_ref(root, state, holder, log)


def _sync_identity_ref(root: Path, state, holder: str, log) -> Optional[str]:
    """(review of #6233, F5) The identity inputs the cloud writer must apply to agree with this PC's publish: the
    LAKE_IDENTITY_PROVEN mode and, under "1", the liquid ranking (publish.IDENTITY_REF). Written to ref/ (publish.py
    reads it, --liquid-ref) and to lake_state; cloud_daily.py applies the same plan from it."""
    import publish
    mode = publish.proven_mode(os.environ.get(publish.PROVEN_ENV))
    liquid = None
    if mode == "1":
        try:
            liquid = publish.liquid_symbols(root / "raw")
        except publish.BuildError as e:
            log(f"[lake-daily] liquid ranking unavailable ({e}); the proven publish fails closed")
    data = publish.identity_ref(mode, liquid)
    path = root / "ref" / publish.IDENTITY_REF
    tmp = path.with_suffix(".json.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)
    try:
        state.put_ref(publish.IDENTITY_REF, data, holder)
    except lake_state.RefMismatch as e:
        return f"reference refused: {e}"
    return None


def _unsent(root: Path) -> dict:
    """UNSENT_FILE's document, or {} (everything built here was published)."""
    try:
        doc = json.loads((Path(root) / UNSENT_FILE).read_text(encoding="utf-8"))
        return {"since": float(doc["since"]), "days": [str(d) for d in doc.get("days") or []]}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def _work(root, tree, bucket, prefix, tree_dir, days, lake_last, status, finish, *, state, holder, runner,
          read_index, log, now, dry_run, rebuild=False, spike_dir=None, urgent=True, unsent=()) -> int:
    # Asked under the lease: a publish that is open now was not finished by whoever began it, so it cannot wait.
    hold = not urgent and not (state is not None and state.publish_open())
    unsent = dict(unsent)
    if hold and bucketing.in_market_hours(now(), PUBLISH_LEAD_S if days else 0):
        return finish(EXIT_OK, ok=True, step="postponed", reason="no new day, and a repeat is not published in market "
                      f"hours: {len(days)} days to fold{', packs built and not sent' if unsent else ''}; the next run "
                      "outside them does it")
    if state is not None:
        # ⛔ EVERY PACK THE BUCKET HOLDS STAYS IN EVERY INDEX (publish.refuse_lost_history refuses a publish that would
        # drop one). Until 2026-12-17 a PC lacking a pack stopped here; the PC that took the job over on 2026-12-06
        # holds the packs of 2025 on and the bucket 1m from 2003, so the lake stopped at 12-04. A pack no packs-*
        # folder here holds is now indexed from its TRAILER in the bucket (publish.py --bucket-trailers, as the cloud
        # runner reads every pack it did not rebuild) and never uploaded: its bytes stay the ones the edge reads.
        here = {f"{p.parent.name}/{p.name}" for t in root.glob("packs-*") for p in (t / "packs").glob("*/*.pack")}
        absent = sorted(set(state.pack_keys()) - here)
        status["bucket_only_packs"] = len(absent)
        if absent:
            log(f"[lake-daily] {len(absent)} packs only in the bucket ({absent[:3]}...): indexed from their trailers there")
    status["step"] = "splits"
    splits_fresh = True
    if not dry_run and runner([sys.executable, str(root / "tools" / "fetch_splits.py")], log) != 0:
        splits_fresh = False
        log("[lake-daily] split reference not refreshed; publishing with the last one")
    if state is not None:
        refused = _sync_refs(root, state, holder, splits_fresh, log)
        if refused:
            return finish(EXIT_FAILED, reason=refused)

    if not days:
        # Nothing to build, but the bucket was never proven to hold what the tree has: publish again
        # (packs already there at their size are skipped; indexes are rewritten).
        return _publish_and_verify(root, tree, bucket, prefix, lake_last, unsent.get("since"), status, finish,
                                   runner=runner, read_index=read_index, log=log, now=now, dry_run=dry_run,
                                   state=state, digest_days=unsent.get("days"), hold=hold)

    status["step"] = "backup"
    backup = root / f"backup-{_dt.datetime.fromtimestamp(now()).strftime('%Y%m%d-%H%M')}"
    for rel in touched_packs(days):
        src = tree_dir / "packs" / rel
        if src.exists() and not dry_run:
            (backup / Path(rel).parent).mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, backup / rel)
    if not dry_run:
        backup.mkdir(parents=True, exist_ok=True)
        shutil.copy2(tree_dir / "ledger.json", backup / "ledger.json")
        cutoff = now() - BACKUP_KEEP_DAYS * 86400
        for old in root.glob("backup-*"):
            if old.is_dir() and old != backup and old.stat().st_mtime < cutoff:
                shutil.rmtree(old, ignore_errors=True)

    status["step"] = "build"
    t0 = now()
    build = [sys.executable, str(HERE / "build.py"), "--raw", str(root / "raw"), "--out", str(tree_dir),
             "--days", ",".join(days), "--packs", "--jobs", "4", "--digests"]
    if rebuild:
        build.append("--rebuild")       # --refold: the asked days are held at their size; fold them again anyway
    if spike_dir is not None:
        build += ["--spike-repairs", str(spike_dir)]    # bars-api's repaired high / low over the days' bars
    if not dry_run and runner(_locked("lake-daily-build", build, 4 * 3600), log, low_priority=True) != 0:
        return finish(EXIT_FAILED, reason=f"build failed; packs backed up in {backup}")
    # every pack written since the oldest build not sent yet goes out with this one, whatever its size in the bucket
    unsent = {"since": min(t0, unsent.get("since", t0)), "days": sorted({*days, *unsent.get("days", ())})}
    if not dry_run:
        tmp = root / (UNSENT_FILE + ".tmp")
        tmp.write_text(json.dumps(unsent), encoding="utf-8")
        os.replace(tmp, root / UNSENT_FILE)

    try:
        ledger_last = max((json.loads((tree_dir / "ledger.json").read_text(encoding="utf-8")).get("days") or {}).keys())
    except (OSError, ValueError):
        ledger_last = days[-1]
    return _publish_and_verify(root, tree, bucket, prefix, max(ledger_last, days[-1]), unsent["since"], status, finish,
                               runner=runner, read_index=read_index, log=log, now=now, dry_run=dry_run,
                               state=state, digest_days=unsent["days"], hold=hold)


def _publish_and_verify(root: Path, tree: str, bucket: str, prefix: str, through: str, built_at: Optional[float],
                        status: dict, finish: Callable, *, runner: Callable, read_index: Callable,
                        log: Callable, now: Callable, dry_run: bool, state=None,
                        digest_days: Optional[List[str]] = None, hold: bool = False) -> int:
    """Publish every tree, read the reference index back, and only then record what the bucket holds (then send the
    day digests of `digest_days`, the days folded and not sent yet). `built_at`: when the oldest build not sent yet began
    (None: nothing was built). `hold`: publish.py sends nothing in market hours."""
    status["step"] = "publish"
    local_ledger = json.loads((root / tree / "ledger.json").read_text(encoding="utf-8"))
    if state is not None and not dry_run:
        # ⛔ NEVER PUBLISH OVER A NEWER LAKE. The cloud runner may have folded days this PC lacks (a failed
        # download here): publishing these packs would take them out of R2 while its ledger says they are in.
        remote = (state.get_json(lake_state.LEDGER) or {}).get("days") or {}
        ahead = sorted(set(remote) - set(local_ledger.get("days") or {}))
        if ahead:
            return finish(EXIT_OK, ok=True, step="publish-skipped",
                          reason=f"the bucket holds days this PC lacks ({ahead[:5]}); not publishing over them")
        try:
            state.renew(LEASE_TTL_S)
        except lake_state.LeaseBusy as e:
            return finish(EXIT_FAILED, reason=f"lease lost before the publish: {e}")
    trees = sorted(p for p in root.glob("packs-*") if (p / "packs").is_dir())
    pub = [sys.executable, str(HERE / "publish.py")]
    for t in trees:
        pub += ["--from", str(t)]
    pub += ["--out", str(root / "publish"), "--splits", str(root / "ref" / "splits.json"), "--as-of", through,
            "--upload", "--bucket", bucket, "--prefix", prefix,
            # a pack the bucket holds and no tree here holds: indexed from its trailer in the bucket, never sent
            "--bucket-trailers"]
    if built_at is not None:
        # packs rebuilt by this run (or by one whose publish never landed): always sent, and the only ones whose
        # pieces are checked
        pub += ["--force-since", f"{built_at - 1:.0f}", "--check-since", f"{built_at - 1:.0f}"]
    else:
        pub += ["--no-check"]           # nothing rebuilt: every pack was checked when it was written
    events = root / "ref" / "ticker_events.jsonl"
    if events.exists():                 # reused tickers cut, renamed companies stitched (identity.py)
        pub += ["--ticker-events", str(events), "--liquid-raw", str(root / "raw")]
        if state is not None and (root / "ref" / "identity.json").exists():
            pub += ["--liquid-ref", str(root / "ref" / "identity.json")]   # the ranking the cloud writer applies too
    if state is not None:
        # publish.py renews the lease right before the packs and again before the indexes (fail closed): the
        # publish heavy lock can wait hours, and nothing here may write the lake on a lease that lapsed.
        pub += ["--lease-holder", state.holder, "--lease-ttl", str(LEASE_TTL_S)]
    if hold:
        pub.append("--not-in-market-hours")
    rc = 0 if dry_run else runner(_locked("lake-daily-publish", pub, 4 * 3600), log, low_priority=True)
    if rc == lake_state.EXIT_POSTPONED:
        return finish(EXIT_OK, ok=True, step="postponed", reason="built, not sent: no new day, and it was market hours "
                      "when the packs were ready; the next run outside them publishes it")
    if rc != 0:
        return finish(EXIT_FAILED, reason="publish failed (the next run publishes again: packs already sent are skipped)")

    status["step"] = "verify"
    if dry_run:
        return finish(EXIT_OK, ok=True, reason="dry run")
    try:
        last = newest_1m_bar(read_index(bucket, prefix, REFERENCE_SYMBOL))
    except Exception as e:  # noqa: BLE001 - reported, the run fails
        return finish(EXIT_FAILED, reason=f"could not read back {REFERENCE_SYMBOL}'s index: {type(e).__name__}")
    status["reference_last_1m"] = last
    if not reaches_day(last, through):
        return finish(EXIT_FAILED, reason=f"{REFERENCE_SYMBOL}'s live index does not reach {through}")
    if state is not None:
        try:
            state.renew(LEASE_TTL_S)                              # never record on a lease that lapsed
        except lake_state.LeaseBusy as e:
            return finish(EXIT_FAILED, reason=f"lease lost before the ledger: {e}")
        state.put_json(lake_state.LEDGER, local_ledger)          # the shared ledger: what the bucket now holds
        state.put_digests(root / tree / "digests", digest_days or [], log=log)   # day_digest.py, never served
    tmp = root / "daily-state.json.tmp"
    tmp.write_text(json.dumps({"published_through": through, "at": now()}), encoding="utf-8")
    os.replace(tmp, root / "daily-state.json")
    (root / UNSENT_FILE).unlink(missing_ok=True)
    return finish(EXIT_OK, ok=True, reason=f"published through {through}")


# ── the nightly read-only checks (step 9) ───────────────────────────────────────────────────────────────────────

#: Once a night: the first verified publish at least this long after the last nightly pass...
NIGHTLY_EVERY_S = 20 * 3600
#: ... and never in these local hours (the production PC is on Central time: US market hours, no heavy local work).
NIGHTLY_QUIET_HOURS = (8, 16)
NIGHTLY_STAMP = "daily-nightly.json"
#: Step 9's wall clock (the events refresh stops at it; 10 failed reads in a row stop it sooner).
NIGHTLY_BUDGET_S = 15 * 60
#: Where master's table is read (run_daily.cmd exports only tools/history_lake; the repo it fetched holds the rest).
REPO_ENV = "LAKE_REPO"
REPO_DEFAULT = r"C:\Users\Patrick\uct-dashboard"
KEY_FILE = Path(r"C:\Users\Patrick\uct-intelligence\.env")
TABLE_PATH = "api/data/bars_series_start.json"


def master_table(env=os.environ) -> Optional[dict]:
    """origin/master's api/data/bars_series_start.json (the repo run_daily.cmd fetched), else a checkout's own copy."""
    try:
        out = subprocess.run(["git", "-C", env.get(REPO_ENV) or REPO_DEFAULT, "show", f"origin/master:{TABLE_PATH}"],
                             capture_output=True, timeout=60)
        if out.returncode == 0:
            return json.loads(out.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    local = HERE.parents[1] / TABLE_PATH
    try:
        return json.loads(local.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def nightly(root: Path, status: dict, *, log: Callable[[str], None] = print, now: Callable[[], float] = time.time,
            env=os.environ, read_table: Callable[[], Optional[dict]] = None, events_reader: Callable = None,
            read_indexes: Callable = None) -> Optional[dict]:
    """Step 9. Returns what it did (also in status["nightly"]), or None when it is not the night's turn. Never raises."""
    root = Path(root)
    t = now()
    try:
        last = float(json.loads((root / NIGHTLY_STAMP).read_text(encoding="utf-8")).get("at") or 0)
    except (OSError, ValueError, TypeError, AttributeError):
        last = 0.0
    hour = _dt.datetime.fromtimestamp(t).hour
    if NIGHTLY_QUIET_HOURS[0] <= hour < NIGHTLY_QUIET_HOURS[1] or t - last < NIGHTLY_EVERY_S:
        return None
    done: dict = {}
    status["nightly"] = done
    try:
        # imported here: nothing in step 9 can stop a daily run from starting (identity needs the tz database)
        if __package__ in (None, ""):
            import series_coverage  # type: ignore[no-redef]
            import ticker_events  # type: ignore[no-redef]
        else:
            from . import series_coverage, ticker_events
        indexes = (read_indexes or series_coverage.read_indexes)(root / "publish" / "v1" / "index")
    except Exception as e:  # noqa: BLE001 - reported; the run's publish stands
        done["error"] = f"not run ({type(e).__name__})"
        log(f"[lake-daily] nightly: {done['error']}")
        return done
    deadline = t + NIGHTLY_BUDGET_S
    alerts = []
    if series_coverage.enabled(env):
        try:
            table = (read_table or (lambda: master_table(env)))()
            if table is None:
                done["coverage"] = {"error": "no table"}
                alerts.append("series-start coverage: master's table could not be read")
            else:
                rep = series_coverage.run(root, indexes, table, now=t, log=log,
                                          poster=lambda text: series_coverage.post(text, env),
                                          refresh_on=ticker_events.enabled(env))
                done["coverage"] = {k: rep[k] for k in ("covered", "kept", "misses", "events_stale", "alert")}
                done["coverage"].update(new_misses=len(rep["new_misses"]), doubts=len(rep["doubts"]),
                                        posted=rep.get("posted"))
                if rep["alert"]:
                    alerts.append(rep["line"])
        except Exception as e:  # noqa: BLE001 - reported
            done["coverage"] = {"error": type(e).__name__}
            alerts.append(f"series-start coverage check failed ({type(e).__name__})")
    else:
        done["coverage"] = "off"
    if ticker_events.enabled(env):
        try:
            read = events_reader() if events_reader else ticker_events.vendor_events(ticker_events.key_from(KEY_FILE, env))
            st = ticker_events.refresh(root, indexes, read, limit=ticker_events.budget(env), deadline=deadline,
                                       log=log, clock=now)
            done["events"] = {k: st[k] for k in ("asked", "new", "changed", "failed", "stopped", "plan_diff", "pending")}
            done["events"]["downgrades"] = len(st["downgrades"])
            # a staged change is said in the log each night; it ALERTS (coverage check) only once it has waited
            # more than 7 days for `promote` (re-review of #6041: never a permanent alert)
        except Exception as e:  # noqa: BLE001 - the live file stands; the coverage check reports its age
            done["events"] = {"error": type(e).__name__}
            log(f"[lake-daily] ticker events not refreshed ({type(e).__name__})")
    else:
        done["events"] = "off"
    if alerts:
        # the line the morning checks read (no webhook is set on the production PC: series_coverage.WEBHOOK_ENVS)
        status["alert"] = " | ".join(alerts)
        log("[lake-daily] ALERT " + status["alert"])
    try:
        tmp = root / (NIGHTLY_STAMP + ".tmp")
        tmp.write_text(json.dumps({"at": t, "did": done}), encoding="utf-8")
        os.replace(tmp, root / NIGHTLY_STAMP)
    except OSError as e:
        log(f"[lake-daily] nightly stamp not written ({type(e).__name__}); the next run tries again")
    return done


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", type=Path, default=Path("D:/uct-history"))
    ap.add_argument("--tree", default="packs-7", help="the pack tree that holds the current periods")
    ap.add_argument("--bucket", default="uct-bars-snapshots")
    ap.add_argument("--prefix", default="hist/")
    ap.add_argument("--dry-run", action="store_true", help="decide and print, change nothing")
    ap.add_argument("--refold", default="",
                    help="held days to fold again this run (A..B and/or a comma list): every pack they touch is "
                         "rewritten, keeping only the session's bars, and published like a new day (not in market "
                         "hours: --force-publish)")
    ap.add_argument("--force-publish", action="store_true",
                    help="publish in market hours too, though no day is new (09:15-16:05 New York, weekdays)")
    ap.add_argument("--no-spike-repairs", action="store_true",
                    help="fold the vendor's bars as they are: do not read bars-api's spike repairs (nor plan the "
                         "days whose repairs changed)")
    ap.add_argument("--no-lease", action="store_true",
                    help="do not coordinate with the cloud runner (never while both are scheduled)")
    a = ap.parse_args(argv)
    state = None
    if not a.no_lease and not a.dry_run:
        import publish
        state = lake_state.LakeState(publish.s3_client_from_env(), a.bucket, a.prefix)
    def spike_fetch(folder):
        import publish
        return spike_repairs.fetch(publish.s3_client_from_env(), a.bucket, folder)
    return run(a.root, a.tree, a.bucket, a.prefix, dry_run=a.dry_run, state=state,
               holder=lake_state.holder_name("pc"), refold=expand_days(a.refold), force_publish=a.force_publish,
               spike_fetch=None if a.no_spike_repairs else spike_fetch, after=nightly)


if __name__ == "__main__":
    sys.exit(main())
