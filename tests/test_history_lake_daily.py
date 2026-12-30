"""tools/history_lake/daily.py: keep the history lake current (2026-11-17)."""
import datetime as dt
import json
import sys

import pytest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "history_lake"))
import daily as D  # noqa: E402


def test_only_days_after_the_newest_held_day_are_folded_in_date_order():
    raw = ["2026-11-10", "2026-11-12", "2026-11-13", "2026-11-16", "2026-11-17"]
    assert D.new_days(raw, ["2026-11-12", "2026-11-13"]) == ["2026-11-16", "2026-11-17"]
    assert D.new_days(raw, ["2026-11-13", "2026-11-12", "2026-11-10"]) == ["2026-11-16", "2026-11-17"]
    # a hole BEFORE the newest held day is never folded (the builder works in date order)
    assert D.new_days(["2026-11-11", "2026-11-16"], ["2026-11-13"]) == ["2026-11-16"]
    assert D.new_days(raw, raw) == []
    assert D.new_days(raw, []) == raw


def test_the_packs_a_day_rewrites_are_its_month_quarter_and_year():
    assert D.touched_packs(["2026-11-16"]) == sorted([
        "1/2026-11.pack", "5/2026Q4.pack", "15/2026.pack", "30/2026.pack", "60/2026.pack", "60e/2026.pack"])
    assert "1/2026-12.pack" in D.touched_packs(["2026-11-30", "2026-12-01"])
    assert D.period_of("2026-01-02", "5") == "2026Q1" and D.period_of("2026-07-01", "5") == "2026Q3"


def test_trading_days_behind_counts_weekdays_between():
    assert D.trading_days_between("2026-11-13", dt.date(2026, 11, 17)) == 1      # Fri -> Tue: Monday
    assert D.trading_days_between("2026-11-13", dt.date(2026, 11, 16)) == 0      # the weekend
    assert D.trading_days_between("2026-11-13", dt.date(2026, 11, 19)) == 3


def test_reaches_day_reads_the_bar_in_new_york():
    mon_evening = int(dt.datetime(2026, 11, 17, 0, 59, tzinfo=dt.timezone.utc).timestamp())   # Mon 19:59 ET
    assert D.reaches_day(mon_evening, "2026-11-16")
    assert not D.reaches_day(mon_evening, "2026-11-17")
    assert not D.reaches_day(None, "2026-11-16")
    assert D.newest_1m_bar({"series": {"1": {"2026-10": {"last": 5}, "2026-11": {"last": 9}}}}) == 9
    assert D.newest_1m_bar({"series": {}}) is None


def test_days_to_fold_new_holes_and_rewritten_days():
    ledger = {"2026-11-10": {"size": 10}, "2026-11-11": {"size": 11}, "2026-11-13": {"size": 13}}
    sizes = {"2026-11-10": 10, "2026-11-11": 99, "2026-11-12": 12, "2026-11-13": 13, "2026-11-16": 16}
    plan = D.days_to_fold(sizes, ledger)
    assert plan["new"] == ["2026-11-16"]
    assert plan["holes"] == ["2026-11-12"]                  # present now, never folded: not left behind
    assert plan["changed"] == ["2026-11-11"]                # the vendor rewrote it: refold
    # a rewrite older than the revisit window is not re-checked; an empty ledger folds everything
    assert D.days_to_fold(sizes, ledger, revisit=1)["changed"] == []
    assert D.days_to_fold({"2026-11-16": 1}, {}) == {"new": ["2026-11-16"], "holes": [], "changed": [], "session": [],
                                                    "asked": [], "repaired": [],
                                                    "volume": []}


def test_days_folded_before_the_lake_kept_the_servers_session_are_folded_again():
    """(2026-12-17) From 2026-12-07 the vendor files the overnight session's 00:00-03:59 with the day, and the lake
    kept it while bars-api serves 04:00-20:00. A held day from then on that was folded under another rule is folded
    again (build.py drops those bars from every piece it rewrites), however far back it is; a day before 12-07 never
    held such a bar and is left alone, and a day folded under the rule is never folded twice."""
    rule = D.bucketing.SESSION_RULE
    ledger = {"2026-12-04": {"size": 4}, "2026-12-07": {"size": 7}, "2026-12-08": {"size": 8, "session": "old"},
              "2026-12-09": {"size": 9, "session": rule}, "2026-12-10": {"size": 10}}
    sizes = {d: v["size"] for d, v in ledger.items()} | {"2026-12-10": 99, "2026-12-11": 11}
    plan = D.days_to_fold(sizes, ledger, revisit=1)                # 12-07 is far outside the revisit window
    assert plan["session"] == ["2026-12-07", "2026-12-08"]
    assert plan["changed"] == ["2026-12-10"] and plan["new"] == ["2026-12-11"]
    assert D.plan_days(plan) == ["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11"]
    # a day the PC no longer has the file of is never asked for (the builder could not fold it)
    assert D.days_to_fold({k: v for k, v in sizes.items() if k != "2026-12-07"}, ledger)["session"] == ["2026-12-08"]


def _world(tmp_path, held, raw, published=None):
    root = tmp_path / "lake"
    tree = root / "packs-7"
    (tree / "packs").mkdir(parents=True)
    (tree / "ledger.json").write_text(json.dumps({"v": 1, "days": {d: {"size": 1} for d in held}}))
    if published:
        (root / "daily-state.json").write_text(json.dumps({"published_through": published}))
    for rel in D.touched_packs(["2026-11-16"]):
        p = tree / "packs" / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"pack")
    for d in raw:
        f = root / "raw" / d[:4] / f"{d}.csv.gz"
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(b"x")                                 # 1 byte: the size the ledger recorded
    (root / "packs-1" / "packs").mkdir(parents=True)
    return root


def test_refold_folds_held_days_of_any_year_again_and_publishes_them_like_a_new_day(tmp_path):
    """(2026-12-17) `--refold`: the lake's own path for a one-off repair (the stray prints outside the session that
    packs built before the rule still hold). Held days of another year are found on disk, built with --rebuild
    (they are held at their size: a plain build would skip them), and the packs they rewrote are sent and checked."""
    root = _world(tmp_path, ["2025-03-03", "2026-11-13"], ["2025-03-03", "2026-11-13"], published="2026-11-13")
    for rel in D.touched_packs(["2025-03-03"]):
        (root / "packs-7" / "packs" / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / "packs-7" / "packs" / rel).write_bytes(b"pack")
    calls = []
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
                 read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}}, log=lambda *_: None,
                 refold=D.expand_days("2025-03-01..2025-03-04, 2024-01-02"), force_publish=True)
    assert code == D.EXIT_OK
    build = next(c for c in calls if any(x.endswith("build.py") for x in c))
    assert build[build.index("--days") + 1] == "2025-03-03" and "--rebuild" in build   # not held / no file: left out
    pub = next(c for c in calls if any(x.endswith("publish.py") for x in c))
    assert "--force-since" in pub and "--check-since" in pub and "--no-check" not in pub
    backup = next(root.glob("backup-*"))
    assert (backup / "1" / "2025-03.pack").exists() and (backup / "60" / "2025.pack").exists()
    assert json.loads((root / "daily-status.json").read_text())["plan"]["asked"] == ["2025-03-03"]
    # without --refold nothing is folded and nothing is rebuilt
    calls.clear()
    D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
          read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}}, log=lambda *_: None)
    assert not any(x.endswith("build.py") for c in calls for x in c)
    assert D.expand_days("") == [] and D.expand_days("2026-12-31..2027-01-01") == ["2026-12-31", "2027-01-01"]
    with pytest.raises(ValueError):
        D.expand_days("2026-12-02..2026-12-01")


def _runner(calls, fail_on=None):
    def run(cmd, log, low_priority=False):
        calls.append([str(c) for c in cmd])
        return 1 if fail_on and any(fail_on in str(c) for c in cmd) else 0
    return run


MON_EVENING = int(dt.datetime(2026, 11, 17, 0, 59, tzinfo=dt.timezone.utc).timestamp())


def test_a_new_day_is_backed_up_built_published_and_proven_on_the_bucket(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls = []
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
                 read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}}, log=lambda *_: None)
    assert code == D.EXIT_OK
    flat = [" ".join(c) for c in calls]
    assert any("download_minute_aggs.py" in c for c in flat)
    assert any("fetch_splits.py" in c for c in flat)
    build = next(c for c in calls if any(x.endswith("build.py") for x in c))
    assert "heavy_lock.py" in " ".join(build) and build[build.index("--days") + 1] == "2026-11-16"
    # production work queues as "high" on the shared heavy lock (never behind test runs), build AND publish
    assert build[build.index("--priority") + 1] == "high"
    pub = next(c for c in calls if any(x.endswith("publish.py") for x in c))
    assert pub[pub.index("--priority") + 1] == "high"
    assert pub[pub.index("--as-of") + 1] == "2026-11-16" and "--force-since" in pub and "--upload" in pub
    # only the packs this run rebuilt are checked (the rest were checked when written)
    assert pub[pub.index("--check-since") + 1] == pub[pub.index("--force-since") + 1] and "--no-check" not in pub
    assert str(root / "packs-1") in pub and str(root / "packs-7") in pub          # every tree's indexes
    assert flat.index(" ".join(build)) < flat.index(" ".join(pub))                 # build before publish
    backups = list(root.glob("backup-*"))
    assert len(backups) == 1 and (backups[0] / "1" / "2026-11.pack").exists() and (backups[0] / "ledger.json").exists()
    st = json.loads((root / "daily-status.json").read_text())
    assert st["ok"] is True and st["days"] == ["2026-11-16"] and st["exit"] == 0
    # only a VERIFIED publish records what the bucket holds
    assert json.loads((root / "daily-state.json").read_text())["published_through"] == "2026-11-16"


def test_a_day_whose_download_failed_is_folded_once_its_file_arrives(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-16"], ["2026-11-12", "2026-11-13", "2026-11-16"], published="2026-11-16")
    calls = []
    D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
          read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}}, log=lambda *_: None)
    build = next(c for c in calls if any(x.endswith("build.py") for x in c))
    assert build[build.index("--days") + 1] == "2026-11-13"


def test_a_failed_build_never_publishes(tmp_path):
    root = _world(tmp_path, ["2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls = []
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls, fail_on="build.py"),
                 today=dt.date(2026, 11, 17), read_index=lambda *a: {}, log=lambda *_: None)
    assert code == D.EXIT_FAILED
    assert not any(any(x.endswith("publish.py") for x in c) for c in calls)
    assert json.loads((root / "daily-status.json").read_text())["step"] == "build"


def test_a_build_whose_publish_failed_is_published_again_next_run_without_rebuilding(tmp_path):
    """The ledger records a day once it is BUILT; the bucket may still lack it (a publish that died).
    The next run sees `published_through` behind the ledger and publishes again, nothing rebuilt."""
    root = _world(tmp_path, ["2026-11-13", "2026-11-16"], ["2026-11-13", "2026-11-16"], published="2026-11-13")
    calls = []
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
                 read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}}, log=lambda *_: None)
    assert code == D.EXIT_OK
    assert not any(any(x.endswith("build.py") for x in c) for c in calls)
    pub = next(c for c in calls if any(x.endswith("publish.py") for x in c))
    assert pub[pub.index("--as-of") + 1] == "2026-11-16" and "--force-since" not in pub and "--no-check" in pub   # nothing rebuilt: nothing re-read
    assert json.loads((root / "daily-state.json").read_text())["published_through"] == "2026-11-16"


def test_a_failed_publish_never_advances_what_the_bucket_is_said_to_hold(tmp_path):
    root = _world(tmp_path, ["2026-11-13"], ["2026-11-13", "2026-11-16"], published="2026-11-13")
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner([], fail_on="publish.py"),
                 today=dt.date(2026, 11, 17), read_index=lambda *a: {}, log=lambda *_: None)
    assert code == D.EXIT_FAILED
    assert json.loads((root / "daily-state.json").read_text())["published_through"] == "2026-11-13"


def test_a_publish_the_bucket_does_not_show_is_a_failure(tmp_path):
    root = _world(tmp_path, ["2026-11-13"], ["2026-11-13", "2026-11-16"])
    friday = int(dt.datetime(2026, 11, 14, 0, 59, tzinfo=dt.timezone.utc).timestamp())
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner([]), today=dt.date(2026, 11, 17),
                 read_index=lambda *a: {"series": {"1": {"2026-11": {"last": friday}}}}, log=lambda *_: None)
    assert code == D.EXIT_FAILED
    assert "does not reach 2026-11-16" in json.loads((root / "daily-status.json").read_text())["reason"]
    assert not (root / "daily-state.json").exists()        # nothing is claimed for the bucket


def test_nothing_new_is_current_or_behind(tmp_path):
    root = _world(tmp_path, ["2026-11-13", "2026-11-16"], ["2026-11-13", "2026-11-16"], published="2026-11-16")
    calls = []
    assert D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
                 read_index=lambda *a: {}, log=lambda *_: None) == D.EXIT_OK
    assert not any(any(x.endswith("build.py") for x in c) for c in calls)
    # Thursday, and the vendor has published nothing after Monday: two trading days behind
    assert D.run(root, "packs-7", "bkt", "hist/", runner=_runner([]), today=dt.date(2026, 11, 19),
                 read_index=lambda *a: {}, log=lambda *_: None) == D.EXIT_BEHIND
    assert json.loads((root / "daily-status.json").read_text())["step"] == "nothing-new"


# ── coordination with the cloud runner (lake_state; review G1/G2, 2026-11-28) ──────────────────────

import lake_state as LS  # noqa: E402


class FakeState:
    """lake_state.LakeState's surface over dicts: the lease, the shared ledger and the references."""

    def __init__(self, *, busy=False, remote_days=None, splits=b'{"rows": [1]}', lose_on_renew=None):
        self.busy, self.log, self.lose_on_renew, self.renews = busy, [], lose_on_renew, 0
        self.holder = "pc:test"
        self.docs = {"ledger.json": {"v": 1, "days": {d: {"size": 1} for d in (remote_days or [])}}}
        self.refs = {"splits.json": splits}

    def take(self, holder, ttl):
        self.log.append("take")
        if self.busy:
            raise LS.LeaseBusy("held by cloud:x")

    def release(self):
        self.log.append("release")
        return True

    def assert_held(self):
        self.log.append("assert_held")

    def renew(self, ttl):
        self.renews += 1
        self.log.append(f"renew{self.renews}")
        if self.lose_on_renew == self.renews:
            raise LS.LeaseBusy("the lease is no longer ours (held by cloud)")

    def get_json(self, name):
        return self.docs.get(name)

    def put_json(self, name, doc):
        self.log.append(f"put_json:{name}")
        self.docs[name] = doc

    def put_ref(self, name, data, by):
        self.log.append(f"put_ref:{name}")
        self.refs[name] = data

    def get_ref(self, name):
        return self.refs[name]

    def put_digests(self, folder, days, log=None):
        """The day digests sent (day_digest.py); kept apart from `log`, which the rails read as the write order."""
        self.digests_sent = list(days)
        return len(days)

    packs = ()

    def pack_keys(self):
        return list(self.packs)




def _go(root, state, calls):
    return D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17), state=state,
                 holder="pc:test", read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}},
                 log=lambda *_: None)


def test_while_the_cloud_holds_the_lake_the_pc_neither_builds_nor_publishes(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls, st = [], FakeState(busy=True)
    assert _go(root, st, calls) == D.EXIT_OK
    assert not any(x.endswith(("build.py", "publish.py")) for c in calls for x in c)
    assert json.loads((root / "daily-status.json").read_text())["step"] == "lease"
    assert "release" not in st.log


def test_the_pc_never_publishes_over_days_the_bucket_holds_and_it_lacks(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls, st = [], FakeState(remote_days=["2026-11-12", "2026-11-13", "2026-11-14", "2026-11-16"])
    assert _go(root, st, calls) == D.EXIT_OK
    assert not any(x.endswith("publish.py") for c in calls for x in c), "published over the cloud's newer lake"
    assert "put_json:ledger.json" not in st.log and st.log[-1] == "release"


def test_a_pc_that_lacks_packs_the_bucket_holds_publishes_with_them_read_from_the_bucket(tmp_path):
    """2026-12-17: the cutover PC holds 2025 on, the bucket 1m from 2003. It used to stop (`whole-lake`) and the lake
    stopped at 12-04; now it builds and publishes, and its publish indexes the bucket-only packs from their trailers
    there (publish.py --bucket-trailers; publish.refuse_lost_history still refuses a publish that drops one)."""
    for sub, here in (("lacks", []), ("holds", ["packs-1/packs/1/2019-04.pack"])):
        root = _world(tmp_path / sub, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
        for rel in here:                                          # any packs-* folder counts, not only the current tree
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_bytes(b"x")
        calls, st = [], FakeState(remote_days=["2026-11-12", "2026-11-13"])
        st.packs = ["1/2019-04.pack"]
        assert _go(root, st, calls) == D.EXIT_OK, sub
        status = json.loads((root / "daily-status.json").read_text())
        assert status["ok"] and status["bucket_only_packs"] == (0 if here else 1), sub
        assert any(x.endswith("build.py") for c in calls for x in c), sub
        pub = next(c for c in calls if any(x.endswith("publish.py") for x in c))
        assert "--bucket-trailers" in pub and "--upload" in pub, sub
        assert "put_json:ledger.json" in st.log and st.log[-1] == "release", sub


def test_under_the_lease_the_pc_shares_its_references_and_records_the_ledger_after_the_verify(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    (root / "ref").mkdir()
    (root / "ref" / "splits.json").write_bytes(b'{"rows": ["pc"]}')
    (root / "ref" / "ticker_events.jsonl").write_bytes(b"{}\n")
    calls, st = [], FakeState(remote_days=["2026-11-12", "2026-11-13"])
    assert _go(root, st, calls) == D.EXIT_OK
    assert st.log[0] == "take" and st.log[-1] == "release"
    assert {"put_ref:splits.json", "put_ref:ticker_events.jsonl", "renew1", "renew2", "put_json:ledger.json"} <= set(st.log)
    assert st.log.index("renew2") < st.log.index("put_json:ledger.json")
    pub = next(c for c in calls if any(x.endswith("publish.py") for x in c))
    assert pub[pub.index("--lease-holder") + 1] == "pc:test", "publish.py renews before packs and indexes"
    assert (root / "ref" / "splits.json").read_bytes() == st.refs["splits.json"], "publishes the R2 copy"
    # (review of #6233, F5) the identity inputs the cloud writer applies: shared, and the ones this publish reads
    assert "put_ref:identity.json" in st.log and pub[pub.index("--liquid-ref") + 1] == str(root / "ref" / "identity.json")
    assert (root / "ref" / "identity.json").read_bytes() == st.refs["identity.json"]
    # the arbiter's day digests (day_digest.py): built with the days, sent after the ledger for the days folded
    build = next(c for c in calls if any(x.endswith("build.py") for x in c))
    assert "--digests" in build
    assert st.digests_sent == build[build.index("--days") + 1].split(",")
    assert st.docs["ledger.json"] == json.loads((root / "packs-7" / "ledger.json").read_text())


def test_a_reference_refused_by_its_hash_stops_the_pc_before_any_publish(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls, st = [], FakeState()

    def bad(name):
        raise LS.RefMismatch("splits.json: bytes in R2 are not the manifest's")

    st.get_ref = bad
    assert _go(root, st, calls) == D.EXIT_FAILED
    assert not any(x.endswith(("build.py", "publish.py")) for c in calls for x in c)
    assert st.log[-1] == "release"


def test_a_lease_lost_while_waiting_for_the_publish_lock_means_no_publish(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls, st = [], FakeState(remote_days=["2026-11-12", "2026-11-13"], lose_on_renew=1)
    assert _go(root, st, calls) == D.EXIT_FAILED
    assert not any(x.endswith("publish.py") for c in calls for x in c)
    assert "put_json:ledger.json" not in st.log


def test_a_lease_lost_during_the_publish_means_no_ledger_is_recorded(tmp_path):
    root = _world(tmp_path, ["2026-11-12", "2026-11-13"], ["2026-11-13", "2026-11-16"])
    calls, st = [], FakeState(remote_days=["2026-11-12", "2026-11-13"], lose_on_renew=2)
    assert _go(root, st, calls) == D.EXIT_FAILED
    assert "put_json:ledger.json" not in st.log, "recorded the ledger on a lapsed lease"
    assert not (root / "daily-state.json").exists() or "2026-11-16" not in (root / "daily-state.json").read_text()

def test_a_run_drops_the_backups_older_than_the_keep_days_and_keeps_the_newer_ones(tmp_path):
    """(2026-12-22) Each backup is ~1.5-1.8 GB on the production PC and a run makes one three times a day. A backup
    older than BACKUP_KEEP_DAYS goes when the next one is made; a newer one and the run's own stay."""
    import os, time
    assert D.BACKUP_KEEP_DAYS == 2
    root = _world(tmp_path, ["2025-03-03", "2026-11-13"], ["2025-03-03", "2026-11-13"], published="2026-11-13")
    for rel in D.touched_packs(["2025-03-03"]):
        (root / "packs-7" / "packs" / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / "packs-7" / "packs" / rel).write_bytes(b"pack")
    old, fresh = root / "backup-20200101-0000", root / "backup-20200102-0000"
    for b, age_days in ((old, D.BACKUP_KEEP_DAYS + 1), (fresh, D.BACKUP_KEEP_DAYS - 1)):
        b.mkdir()
        (b / "ledger.json").write_text("{}")
        t = time.time() - age_days * 86400
        os.utime(b, (t, t))
    calls = []
    code = D.run(root, "packs-7", "bkt", "hist/", runner=_runner(calls), today=dt.date(2026, 11, 17),
                 read_index=lambda b, p, s: {"series": {"1": {"2026-11": {"last": MON_EVENING}}}}, log=lambda *_: None,
                 refold=D.expand_days("2025-03-03"), force_publish=True)
    assert code == D.EXIT_OK
    assert not old.exists() and fresh.exists()
    made = [b for b in root.glob("backup-*") if b not in (old, fresh)]
    assert len(made) == 1 and (made[0] / "ledger.json").exists()
