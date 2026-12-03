"""Retiring tickers from the rebuilt-history manifest without the local lake (tools/history_lake/daily_retire.py)."""
import json

import pytest

from api.services import bars_rebuild as R
from tools.history_lake import daily_retire as DR

PREV = {"version": 3, "end": "2026-11-17", "stage": "all", "symbols": ["ASB", "DHR", "IP", "MNST"],
        "retired": ["BALL"], "revs": {"ASB": 1, "DHR": 3, "IP": 2, "MNST": 2, "BALL": 2},
        "hashes": {"ASB": "a", "DHR": "d", "IP": "i", "MNST": "m"}}


def test_kept_tickers_keep_their_revs_and_retired_ones_get_the_new_version():
    new = DR.plan_retire(PREV, ["dhr", "IP"])
    assert new["version"] == 4 and new["symbols"] == ["ASB", "MNST"]
    assert new["retired"] == ["BALL", "DHR", "IP"]
    assert new["revs"] == {"ASB": 1, "MNST": 2, "BALL": 2, "DHR": 4, "IP": 4}
    assert new["hashes"] == {"ASB": "a", "MNST": "m"}
    assert new["end"] == "2026-11-17" and new["stage"] == "all"


def test_a_retired_tickers_epoch_rises_above_its_active_one(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv(R.ENV_SERVE, raising=False)
    saved = dict(R._state)
    try:
        import gzip
        for s, rv in (("DHR", 3), ("ASB", 1)):
            p = tmp_path / "bars_rebuild" / f"v{rv}" / f"{s}.json.gz"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(gzip.compress(json.dumps({"bars": [["2020-01-02", 1, 1, 1, 1, 1]]}).encode()))
        R._cache.clear()
        R._set_manifest(PREV)
        active = {s: R.history_epoch(s, "D") for s in ("DHR", "ASB")}
        R._set_manifest(DR.plan_retire(PREV, ["DHR"]))
        assert R.history_epoch("DHR", "D") > active["DHR"]
        assert R.history_epoch("ASB", "D") == active["ASB"]          # nobody else moves
        assert not R.active("DHR")
    finally:
        R._state.clear()
        R._state.update(saved)
        R._cache.clear()


@pytest.mark.parametrize("names", [["ZZZZ"], ["BALL"], [], [" "]])
def test_a_name_it_does_not_serve_or_nothing_is_refused(names):
    with pytest.raises(SystemExit):
        DR.plan_retire(PREV, names)


def test_a_version_that_does_not_rise_is_refused():
    with pytest.raises(SystemExit):
        DR.plan_retire(PREV, ["DHR"], version=3)


class _S3:
    def __init__(self, manifest):
        self.objs = {DR.MANIFEST_KEY: json.dumps(manifest).encode()}
        self.puts = []

    def get_object(self, Bucket, Key):
        import io
        return {"Body": io.BytesIO(self.objs[Key])}

    def put_object(self, Bucket, Key, Body, **kw):
        self.puts.append(Key)
        self.objs[Key] = Body


def test_dry_writes_nothing_and_a_run_writes_only_the_manifest():
    s3 = _S3(PREV)
    DR.main(["--retire", "DHR,IP", "--dry"], client=s3, bucket="b")
    assert s3.puts == []
    DR.main(["--retire", "DHR,IP", "--expect-version", "4"], client=s3, bucket="b")
    assert s3.puts == [DR.MANIFEST_KEY]
    assert json.loads(s3.objs[DR.MANIFEST_KEY])["retired"] == ["BALL", "DHR", "IP"]


def test_an_unexpected_version_writes_nothing():
    s3 = _S3(PREV)
    with pytest.raises(SystemExit):
        DR.main(["--retire", "DHR", "--expect-version", "9"], client=s3, bucket="b")
    assert s3.puts == []


def test_the_tool_never_imports_the_history_lake_pack_chain(tmp_path):
    """2026-12-01: `daily_retire` reached `daily_publish` -> `publish` -> the pack chain -> `brotli`, which no service
    image has, so it failed on all three pods. Run in a fresh interpreter where `brotli` cannot be imported."""
    import subprocess
    import sys
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    code = chr(10).join([
        "import sys, json, io",
        "sys.modules['brotli'] = None",                  # any `import brotli` now raises ImportError
        "from tools.history_lake import daily_retire as DR",
        "class S3:",
        "    objs = {DR.MANIFEST_KEY: json.dumps(%r).encode()}" % (PREV,),
        "    def get_object(self, Bucket, Key): return {'Body': io.BytesIO(self.objs[Key])}",
        "    def put_object(self, Bucket, Key, Body, **kw): self.objs[Key] = Body",
        "DR.main(['--retire', 'DHR', '--dry'], client=S3(), bucket='b')",
        "bad = [m for m in sys.modules if m.startswith('tools.history_lake.') and m.split('.')[-1] in "
        "('publish', 'daily_publish', 'pack', 'piece')]",
        "assert not bad, bad",
        "print('ok')",
    ])
    r = subprocess.run([sys.executable, "-c", code], cwd=str(root), capture_output=True, text=True)
    assert r.returncode == 0 and "ok" in r.stdout, r.stderr[-800:]
