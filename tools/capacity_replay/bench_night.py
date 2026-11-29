"""bench-bars ONLY: the REAL nightly path beside the resident bars-api processes, to measure the memory peak it adds
(production's single process peaks at ~26 GB between 07:00 and 09:15Z).

Production's nightly job is `data_sync.merge_snapshot(ts)`: stream-extract the R2 snapshot tarball
(`_extract_tar_stream`), `PRAGMA integrity_check` it (`_verify_snapshot_db`), merge newer-wins into the live store
(`_merge_ohlcv_from`), bump the connection epoch. The bench has no R2, so the same functions run on a LOCAL tarball:
  1. a writable copy of the served store with its newest DAYS trading days removed ("last night's store");
  2. a .tar.gz of the full served store ("tonight's snapshot");
  3. extract (streamed) -> verify -> merge into the copy (adopts DAYS days of rows for every ticker and tf).
(Run 6 built a second store and then `bars_cluster.cluster_copy` refused: the synthetic store is already clustered,
and adoption is a one-shot, not the nightly path.) Everything is on WRITABLE copies under /tmp/bench/night: the served
store stays read-only. Prints each step's seconds and rows. Refuses outside capacity-bench.
"""
import os
import shutil
import sqlite3
import sys
import tarfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
NIGHT = os.environ.get("BENCH_NIGHT_DIR", "/tmp/bench/night")
SERVED = os.environ.get("BENCH_NIGHT_SERVED", "/tmp/bench/store/bars.db")
DAYS = int(os.environ.get("BENCH_NIGHT_DAYS", "2") or 2)


def _drop_newest_days(db: str, days: int) -> int:
    """Remove each series' newest `days` trading days (D keyed YYYYMMDD; intraday unix seconds) from `db`."""
    c = sqlite3.connect(db)
    try:
        dates = [r[0] for r in c.execute("SELECT DISTINCT ts FROM ohlcv WHERE tf='D' ORDER BY ts DESC LIMIT ?",
                                         (days,))]
        if not dates:
            return 0
        cut_ymd = min(dates)
        from datetime import datetime
        cut_unix = int(datetime.strptime(str(cut_ymd), "%Y%m%d").timestamp())
        n = c.execute("DELETE FROM ohlcv WHERE tf='D' AND ts >= ?", (cut_ymd,)).rowcount
        n += c.execute("DELETE FROM ohlcv WHERE tf IN ('1','5','15','30','60') AND ts >= ?", (cut_unix,)).rowcount
        c.commit()
        return n
    finally:
        c.close()


def _served(stage: str) -> None:
    """The merge INTO the served store (production's nightly shape: the leader merges into the LIVE bars.db while
    every process reads it). `prepare` (before the load): a tarball of the full served store, then the newest DAYS
    trading days removed from the SERVED store, checkpointed; `merge` (under load): extract, verify, merge newer-wins
    into the served store, then the production checkpointer's PASSIVE + TRUNCATE checkpoint."""
    os.makedirs(NIGHT, exist_ok=True)
    tgz = os.path.join(NIGHT, "snapshot.tar.gz")
    if stage in ("prepare", "all"):
        t = time.time()
        with tarfile.open(tgz, "w:gz", compresslevel=1) as tar:
            tar.add(SERVED, arcname="bars.db")
        print("[night] snapshot tarball of the served store %.0f MB, %.0f s"
              % (os.path.getsize(tgz) / 1e6, time.time() - t), flush=True)
        t = time.time()
        dropped = _drop_newest_days(SERVED, DAYS)
        c = sqlite3.connect(SERVED)
        try:
            c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            c.close()
        print("[night] served store: %d rows of the newest %d days removed, %.0f s" % (dropped, DAYS, time.time() - t),
              flush=True)
    if stage in ("merge", "all"):
        from api.services import data_sync
        tmpdir = os.path.join(NIGHT, "extract")
        shutil.rmtree(tmpdir, ignore_errors=True)
        os.makedirs(tmpdir)
        t = time.time()
        with open(tgz, "rb") as body:
            data_sync._extract_tar_stream(body, tmpdir)
        src = os.path.join(tmpdir, "bars.db")
        print("[night] extract (streamed) %.0f s" % (time.time() - t), flush=True)
        t = time.time()
        if not data_sync._verify_snapshot_db(src):
            sys.exit("[night] the snapshot failed integrity_check")
        print("[night] integrity_check %.0f s" % (time.time() - t), flush=True)
        t = time.time()
        n = data_sync._merge_ohlcv_from(src, SERVED)
        print("[night] merge INTO the served store (newer-wins): %s rows adopted, %.0f s" % (n, time.time() - t),
              flush=True)
        if not n or n < 0:
            sys.exit("[night] the merge adopted nothing (%s)" % n)
        t = time.time()
        c = sqlite3.connect(SERVED, timeout=30)
        try:
            p = c.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone()
            tr = c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        finally:
            c.close()
        print("[night] checkpoint passive %s truncate %s, %.1f s" % (p, tr, time.time() - t), flush=True)
        shutil.rmtree(NIGHT, ignore_errors=True)
        print("[night] done", flush=True)


def main():
    if os.environ.get("RAILWAY_ENVIRONMENT_NAME", "") != "capacity-bench":
        sys.exit("bench_night refuses to run outside the capacity-bench environment")
    if "--into" in sys.argv and sys.argv[sys.argv.index("--into") + 1] == "served":
        os.environ["DATA_DIR"] = NIGHT
        os.environ["TMPDIR"] = NIGHT
        sys.path.insert(0, REPO)
        stage = sys.argv[sys.argv.index("--stage") + 1] if "--stage" in sys.argv else "all"
        _served(stage)
        if stage == "prepare":
            print("[night] prepared", flush=True)
        return
    shutil.rmtree(NIGHT, ignore_errors=True)
    os.makedirs(NIGHT)
    os.environ["DATA_DIR"] = NIGHT
    os.environ["TMPDIR"] = NIGHT
    sys.path.insert(0, REPO)
    local = os.path.join(NIGHT, "bars.db")
    t = time.time()
    shutil.copy(SERVED, local)
    dropped = _drop_newest_days(local, DAYS)
    print("[night] last night's store: copy + %d rows of the newest %d days removed, %.0f s"
          % (dropped, DAYS, time.time() - t), flush=True)
    t = time.time()
    tgz = os.path.join(NIGHT, "snapshot.tar.gz")
    with tarfile.open(tgz, "w:gz", compresslevel=1) as tar:
        tar.add(SERVED, arcname="bars.db")
    print("[night] snapshot tarball %.0f MB, %.0f s" % (os.path.getsize(tgz) / 1e6, time.time() - t), flush=True)
    from api.services import bars_sqlite, data_sync
    bars_sqlite._DB_PATH = local
    tmpdir = os.path.join(NIGHT, "extract")
    os.makedirs(tmpdir)
    t = time.time()
    with open(tgz, "rb") as body:
        data_sync._extract_tar_stream(body, tmpdir)
    print("[night] extract (streamed) %.0f s" % (time.time() - t), flush=True)
    src = os.path.join(tmpdir, "bars.db")
    t = time.time()
    ok = data_sync._verify_snapshot_db(src)
    print("[night] integrity_check %s, %.0f s" % (ok, time.time() - t), flush=True)
    if not ok:
        sys.exit("[night] the snapshot failed integrity_check")
    t = time.time()
    n = data_sync._merge_ohlcv_from(src, local)
    print("[night] merge (newer-wins): %s rows adopted, %.0f s" % (n, time.time() - t), flush=True)
    if not n or n < 0:
        sys.exit("[night] the merge adopted nothing (%s): the measurement would be empty" % n)
    try:
        bars_sqlite.bump_db_epoch()
    except Exception:  # noqa: BLE001
        pass
    shutil.rmtree(NIGHT, ignore_errors=True)
    print("[night] done", flush=True)


if __name__ == "__main__":
    main()
