"""Chart IQ v6 nightly pack builder (roadmap item 5). Runs on the BUILD PC after the bars sync, never on the web pod.

What it does, in order:
  1. Points the site pipeline at the local stores (read-only): CHART_IQ_BARS_DB=<data-dir>/bars.db (immutable),
     INDUSTRY_MAP_DB_PATH, DATA_DIR (the context strip's held reads: screener RS ratings, the earnings calendar).
  2. The universe: the screener's cap universe (api/data/cap_universe.json, the file groups.cap_universe_set() reads) plus
     every ticker with a daily bar on the latest session (the population the screener's nightly RS rating ranks over,
     screener/rs_history.ranking_universe), so a member's latest-session ask is one lookup for any stock that traded.
     About 4.5k names. --limit N keeps the first N (a dry run), --tickers A,B names them.
  3. Holds the heavy lock (uct-clips/tools/heavy_lock.py, SHARED: no timing is measured) and runs
     pipeline.analyze_v6(ticker) (the route's own call for a latest-session ask) in --procs worker processes.
  4. Writes a fresh pack file: `reads` (the full payload, zlib JSON) + the `state` rows (api/services/chart_iq/state.py)
     for the newest --history sessions + `meta`. The state HISTORY lives in a master file in --work-dir
     (state_master.db, --keep-history sessions); a missing master (a new PC) is seeded from the published pack in R2.
  5. With --upload: refuses fewer than pack_v6.MIN_ROWS reads or a partial universe (--limit / --tickers), then uploads
     chart_iq_v6/<ts>.db.gz, chart_iq_v6/latest_day.txt, then chart_iq_v6/latest.txt LAST, keeps the newest KEEP packs, and
     only then commits tonight's rows into the master. Without --upload it builds, reports and changes nothing durable:
     a dry run never uploads and never writes the master.

usage:
  python tools/chart_iq_nightly_v6.py --limit 50                       dry run on 50 names, prints timing / size
  python tools/chart_iq_nightly_v6.py --upload                         the nightly (skips when this session + engine
                                                                       version already shipped; --force rebuilds)
  python tools/chart_iq_nightly_v6.py --check                          exit 1 when the published pack is behind the local
                                                                       bars or built by another engine version
  options: --procs N (4) --data-dir DIR (env DATA_DIR or C:/data) --work-dir DIR (~/.uct/chart_iq_v6) --repo DIR (the engine
           checkout; default this repo) --history N (20) --keep-history N (260) --no-lock (only inside an outer heavy_lock
           run) --heavy-lock PATH (env HEAVY_LOCK_PY)
Credentials for --upload / --check: DATA_SYNC_ENDPOINT_URL / _ACCESS_KEY / _SECRET_KEY / _BUCKET (the bars and brain packs' own).
Runbook: docs/runbooks/chart-iq-nightly.md.
"""
from __future__ import annotations

import datetime
import gzip
import json
import multiprocessing as mp
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_REPO = os.path.dirname(HERE)
DEFAULT_HEAVY_LOCK = os.path.join(os.path.expanduser("~"), "uct-clips", "tools", "heavy_lock.py")
KEEP = 5
BUILD_MEM_MAX = 4000
RANKABLE = re.compile(r"^[A-Z0-9][A-Z0-9.\-]{0,9}$")     # screener/rs_history._RANKABLE_SYMBOL: no $SPX / ^VIX / X:BTCUSD
LOCK_LABEL = "chart-iq nightly v6 pack (build, no timing)"


def _arg(name, default=None, cast=str):
    a = sys.argv
    return cast(a[a.index(name) + 1]) if name in a else default


def _flag(name) -> bool:
    return name in sys.argv


def setup_env(data_dir: str, repo: str) -> None:
    """Before any api import: the site pipeline reads these at call time (engine/_db.py)."""
    os.environ["DATA_DIR"] = data_dir
    os.environ["CHART_IQ_BARS_DB"] = os.path.join(data_dir, "bars.db")
    os.environ.setdefault("INDUSTRY_MAP_DB_PATH", os.path.join(data_dir, "industry_map.db"))
    os.environ["CHART_IQ_SQLITE_IMMUTABLE"] = "1"
    if repo not in sys.path:
        sys.path.insert(0, repo)


# --------------------------------------------------------------------------------------------- worker processes

def _init(data_dir: str, repo: str) -> None:
    setup_env(data_dir, repo)
    try:
        from api.services.chart_iq.engine import _db
        _db.MEM_MAX = min(_db.MEM_MAX, BUILD_MEM_MAX)    # the rows cache per worker stays small
    except Exception:  # noqa: BLE001
        pass


def _one(t: str):
    """(ticker, body blob | None, state row | None, info, asof): info is the error text, else the engine version."""
    from api.services.chart_iq import pack_v6, pipeline, state
    try:
        p = pipeline.analyze_v6(t)          # asof None: exactly the route's latest-session call
    except Exception as e:  # noqa: BLE001
        return t, None, None, "exception %s" % type(e).__name__, None
    if not isinstance(p, dict) or "error" in p:
        err = str((p or {}).get("error", "no payload"))
        return t, None, None, ("stale" if "no daily bars since" in err else err[:80]), None
    try:
        row = state.row_from_payload(p)
    except Exception as e:  # noqa: BLE001  the read still ships; the state row is missing
        row = None
        sys.stderr.write("state row failed for %s: %s\n" % (t, e))
    return t, pack_v6.encode_body(p), row, p.get("version") or "", p.get("asof")


# ------------------------------------------------------------------------------------------------------- universe

def universe(repo: str, bars_db: str) -> tuple[list, str]:
    """(tickers, latest day): the cap universe first (file order), then every rankable ticker with a daily bar on SPY's
    latest session."""
    out, seen = [], set()
    for u in json.load(open(os.path.join(repo, "api", "data", "cap_universe.json"), encoding="utf-8")):
        t = u if isinstance(u, str) else (u.get("ticker") or u.get("symbol"))
        t = str(t or "").upper()
        if t and t not in seen:
            seen.add(t); out.append(t)
    ro = sqlite3.connect("file:%s?mode=ro&immutable=1" % bars_db.replace("\\", "/"), uri=True)
    try:
        last = ro.execute("SELECT max(ts) FROM ohlcv WHERE tf='D' AND ticker='SPY'").fetchone()[0]
        if not last:
            raise SystemExit("no SPY daily bars in %s" % bars_db)
        for (t,) in ro.execute("SELECT ticker FROM ohlcv WHERE tf='D' AND ts=? ORDER BY ticker", (last,)):
            t = str(t or "").upper()
            if t and t not in seen and RANKABLE.match(t):
                seen.add(t); out.append(t)
    finally:
        ro.close()
    s = str(last)
    return out, "%s-%s-%s" % (s[:4], s[4:6], s[6:8])


# --------------------------------------------------------------------------------------------------------- R2

def _s3():
    from api.services.brain_sync import _s3_client
    return _s3_client()


def _r2_text(s3, key: str):
    try:
        return s3.get_object(Bucket=os.environ["DATA_SYNC_BUCKET"], Key=key)["Body"].read().decode().strip()
    except Exception:  # noqa: BLE001
        return None


def seed_master_from_r2(master: str, s3) -> int:
    """A new build PC has no master: take the state history from the published pack. Returns rows seeded."""
    from api.services.chart_iq import pack_v6, state
    ts = _r2_text(s3, pack_v6.R2_PREFIX + "latest.txt")
    if not ts:
        return 0
    blob = s3.get_object(Bucket=os.environ["DATA_SYNC_BUCKET"], Key=pack_v6.R2_PREFIX + "%s.db.gz" % ts)["Body"].read()
    fd, tmp = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    try:
        with open(tmp, "wb") as fh:
            fh.write(gzip.decompress(blob))
        m = sqlite3.connect(master)
        try:
            state.ensure_schema(m)
            m.execute("ATTACH DATABASE ? AS pub", (tmp,))
            n = m.execute("INSERT OR IGNORE INTO state SELECT * FROM pub.state").rowcount
            m.commit()
            m.execute("DETACH DATABASE pub")
        finally:
            m.close()
        return n
    finally:
        os.remove(tmp)


def upload(blob: bytes, day: str, s3) -> str:
    from api.services.chart_iq import pack_v6
    bucket = os.environ["DATA_SYNC_BUCKET"]
    ts = int(time.time())
    s3.put_object(Bucket=bucket, Key=pack_v6.R2_PREFIX + "%d.db.gz" % ts, Body=blob)
    s3.put_object(Bucket=bucket, Key=pack_v6.R2_PREFIX + "latest_day.txt", Body=day.encode())
    s3.put_object(Bucket=bucket, Key=pack_v6.R2_PREFIX + "latest.txt", Body=str(ts).encode())   # the pointer moves LAST
    def _ts(k):
        try:
            return int(k[len(pack_v6.R2_PREFIX):-len(".db.gz")])
        except ValueError:
            return -1
    keys = sorted((o["Key"] for o in s3.list_objects_v2(Bucket=bucket, Prefix=pack_v6.R2_PREFIX).get("Contents", [])
                   if o["Key"].endswith(".db.gz")), key=_ts)          # by upload time, never by string
    for k in keys[:-KEEP]:
        s3.delete_object(Bucket=bucket, Key=k)
    return "%s%d.db.gz" % (pack_v6.R2_PREFIX, ts)


# --------------------------------------------------------------------------------------------------------- main

def check(data_dir: str, repo: str) -> int:
    """The freshness check (pack_v6.alert_text over R2's latest_day.txt vs the local bars' latest session)."""
    setup_env(data_dir, repo)
    from api.services.chart_iq import pack_v6
    s3 = _s3()
    _, day = universe(repo, os.path.join(data_dir, "bars.db"))
    last = json.load(open(_last_upload_file(), encoding="utf-8")) if os.path.exists(_last_upload_file()) else {}
    rep = {"pack_day": _r2_text(s3, pack_v6.R2_PREFIX + "latest_day.txt"), "market_day": day,
           "rows": last.get("ok"), "source": "pc", "version": last.get("version"),
           "serving_version": pack_v6.engine_version()}
    text = pack_v6.alert_text(rep)
    print(json.dumps(rep))
    print(text or "OK: the published v6 pack is current")
    return 1 if text else 0


def _work_dir() -> str:
    return _arg("--work-dir", os.path.join(os.path.expanduser("~"), ".uct", "chart_iq_v6"))


def _last_upload_file() -> str:
    return os.path.join(_work_dir(), "last_upload.json")


def _write_json(path: str, obj) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=1)
    os.replace(tmp, path)


def build(data_dir: str, repo: str, work: str) -> int:
    setup_env(data_dir, repo)
    from api.services.chart_iq import pack_v6, state
    procs = _arg("--procs", 4, int)
    limit = _arg("--limit", None, int)
    hist = _arg("--history", pack_v6.HISTORY_SESSIONS, int)
    keep_hist = _arg("--keep-history", 260, int)
    do_upload = _flag("--upload")
    names = [t.strip().upper() for t in (_arg("--tickers", "") or "").split(",") if t.strip()]
    uni, day = universe(repo, os.path.join(data_dir, "bars.db"))
    partial = bool(limit or names)
    uni = names or (uni[:limit] if limit else uni)
    if do_upload and partial:
        print("REFUSING TO UPLOAD a partial universe (--limit / --tickers)"); return 2
    version = pack_v6.engine_version()
    last = json.load(open(_last_upload_file(), encoding="utf-8")) if os.path.exists(_last_upload_file()) else {}
    if do_upload and not _flag("--force") and last.get("day") == day and last.get("version") == version:
        print("already shipped %s with %s (pass --force to rebuild)" % (day, version)); return 0

    os.makedirs(work, exist_ok=True)
    out_dir = tempfile.mkdtemp(prefix="ciq_v6_pack_", dir=work)
    db_path = os.path.join(out_dir, "pack.db")
    c = sqlite3.connect(db_path)
    pack_v6.ensure_schema(c)
    t0 = time.time()
    ok = err = 0
    errs: dict = {}
    rows = []
    versions: dict = {}
    body_bytes = 0
    with mp.Pool(procs, initializer=_init, initargs=(data_dir, repo)) as pool:
        for k, (t, blob, row, info, asof) in enumerate(pool.imap_unordered(_one, uni, chunksize=8)):
            if blob is None:
                err += 1
                errs[info] = errs.get(info, 0) + 1
                continue
            c.execute("INSERT OR REPLACE INTO reads (ticker, asof, version, body, built) VALUES (?,?,?,?,?)",
                      (t, asof or day, info, blob, time.time()))
            body_bytes += len(blob)
            versions[info] = versions.get(info, 0) + 1
            if row:
                if row.get("asof") != day:     # the state table is keyed by the pack's SESSION, so a diff of two sessions
                    row["extra"] = dict(row.get("extra") or {}, chart_asof=row.get("asof"))   # sees every ticker;
                    row["asof"] = day          # a name whose last bar is older keeps that date in extra.chart_asof
                rows.append(row)
            ok += 1
            if k % 200 == 0:
                c.commit()
                print("  %d / %d  (%.0f s)" % (k, len(uni), time.time() - t0), flush=True)
    secs = round(time.time() - t0, 1)
    if len(versions) > 1:
        print("WARNING: more than one engine version in one pack: %s" % versions)

    # state: tonight's rows + the master's history (read-only here; the master is committed only after an upload)
    master = os.path.join(work, "state_master.db")
    if do_upload and not os.path.exists(master):
        print("no state master in %s: seeded %d rows from the published pack" % (work, seed_master_from_r2(master, _s3())))
    state.write_rows(c, rows)
    c.commit()                                  # ATTACH cannot run inside the open write transaction
    if os.path.exists(master):
        c.execute("ATTACH DATABASE ? AS m", (master,))
        keep_days = [d for (d,) in c.execute("SELECT DISTINCT asof FROM m.state WHERE asof < ? ORDER BY asof DESC LIMIT ?",
                                             (day, max(0, hist - 1)))]
        if keep_days:
            c.execute("INSERT OR IGNORE INTO state SELECT * FROM m.state WHERE asof IN (%s)" % ",".join("?" * len(keep_days)),
                      keep_days)
        c.commit()
        c.execute("DETACH DATABASE m")
    n_state = c.execute("SELECT count(*) FROM state").fetchone()[0]
    n_sess = c.execute("SELECT count(DISTINCT asof) FROM state").fetchone()[0]
    meta = {"day": day, "ok": ok, "errors": err, "seconds": secs, "source": "pc", "version": version,
            "engine_versions": json.dumps(versions), "history": n_sess, "universe": len(uni),
            "built_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
    pack_v6.put_meta(c, meta)
    c.commit(); c.execute("VACUUM"); c.close()
    raw = open(db_path, "rb").read()
    blob = gzip.compress(raw, 6)
    report = dict(meta, state_rows=n_state, per_chart_s=round(secs / max(1, len(uni)), 3),
                  procs=procs, db_mb=round(len(raw) / 1e6, 2), gz_mb=round(len(blob) / 1e6, 2),
                  body_kb_avg=round(body_bytes / max(1, ok) / 1e3, 1),
                  top_errors=dict(sorted(errs.items(), key=lambda x: -x[1])[:5]), pack_file=db_path)
    print(json.dumps(report, indent=1))
    _write_json(os.path.join(work, "last_run.json"), report)
    if not do_upload:
        print("dry run: built only, nothing uploaded, the state master untouched:", db_path)
        return 0
    if ok < pack_v6.MIN_ROWS:
        print("REFUSING TO UPLOAD: only %d reads" % ok); return 1
    try:   # the same checks the pod's installer runs, before anything leaves this PC
        pack_v6.check_file(db_path)
    except ValueError as e:
        print("REFUSING TO UPLOAD: %s" % e); return 1
    key = upload(blob, day, _s3())
    print("uploaded %s (%s, %s)" % (key, day, version))
    m = sqlite3.connect(master)
    try:
        state.write_rows(m, rows)
        state.prune(m, keep_hist)
        m.commit()
    finally:
        m.close()
    _write_json(_last_upload_file(), {"day": day, "version": version, "ok": ok, "key": key,
                                      "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")})
    shutil.rmtree(out_dir, ignore_errors=True)
    return 0


def main() -> int:
    data_dir = _arg("--data-dir", os.environ.get("DATA_DIR") or "C:/data")
    repo = os.path.abspath(_arg("--repo", DEFAULT_REPO))
    work = _work_dir()
    if _flag("--check"):
        return check(data_dir, repo)
    if _flag("--no-lock"):
        return build(data_dir, repo, work)
    lock_py = _arg("--heavy-lock", os.environ.get("HEAVY_LOCK_PY") or DEFAULT_HEAVY_LOCK)
    if not os.path.isfile(lock_py):
        print("heavy_lock not found at %s: pass --heavy-lock PATH (or --no-lock inside an outer heavy_lock run)" % lock_py)
        return 2
    sys.path.insert(0, os.path.dirname(lock_py))
    import heavy_lock   # noqa: E402  uct-clips/tools/heavy_lock.py: one heavy job at a time on this box
    with heavy_lock.heavy(LOCK_LABEL, shared=True):
        return build(data_dir, repo, work)


if __name__ == "__main__":
    sys.exit(main())
