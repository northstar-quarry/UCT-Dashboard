"""refresh.compact_divergences: the SEC divergence reports keep their bytes and lose fourteen fifteenths of their size.
2026-12-23: 55 of them were 34.7 GB of the worker's 137 GB volume, and all of its growth."""
import gzip
import json
import os
import stat

import pytest

from api.services.marketcap import refresh as RF, sec_authority as SA

BODY = json.dumps([{"kind": "SEC_METADATA_DIVERGENCE", "source": "inputs.db", "cik": i, "accn": f"0001171843-26-{i:06d}",
                    "fields": {"accepted": ["2026-01-15T14:03:41+00:00", "2026-01-15T19:03:41+00:00"]}}
                   for i in range(3000)], indent=1).encode()


def _version(st, vid, sealed=True, body=BODY):
    st.write_once(vid, "divergence.json", body=body)
    if sealed:
        st.seal(vid, {"format": SA.FORMAT, "version_id": vid, "kind": "APPEND", "parent": None, "content_sha256": {}})
    return st.path(vid, "divergence.json")


@pytest.fixture
def st(tmp_path):
    return SA.Store(str(tmp_path))


def test_the_same_bytes_come_back_and_the_original_is_gone(st, tmp_path):
    paths = [_version(st, f"SEC-APPEND-2026121{i}-aa") for i in range(3)]
    r = RF.compact_divergences(st.vdir, str(tmp_path))
    assert (r["compacted"], r["failed"], r["left"]) == (3, [], 0) and r["bytes_after"] * 10 < r["bytes_before"]
    for p in paths:
        assert not os.path.exists(p) and gzip.open(p + ".gz", "rb").read() == BODY
        assert not os.stat(p + ".gz").st_mode & stat.S_IWUSR, "still write-once"
        assert sorted(os.listdir(os.path.dirname(p))) == ["divergence.json.gz", "manifest.json"]
        assert st.manifest(os.path.basename(os.path.dirname(p)))["kind"] == "APPEND", "the version still verifies"
    assert RF.compact_divergences(st.vdir, str(tmp_path))["compacted"] == 0


def test_an_unfinished_version_and_a_provisioned_file_are_left_alone(st, tmp_path):
    writing, held, free = (_version(st, "SEC-APPEND-20261223-bb", sealed=False), _version(st, "SEC-APPEND-20261006-cc"),
                           _version(st, "SEC-APPEND-20261222-dd"))
    json.dump({"items": [{"dst": held}]}, open(tmp_path / "PROVISIONED.json", "w"))
    assert RF.compact_divergences(st.vdir, str(tmp_path))["compacted"] == 1
    assert os.path.exists(writing) and os.path.exists(held) and not os.path.exists(free)


def test_a_copy_that_does_not_read_back_keeps_the_original(st, tmp_path, monkeypatch):
    p = _version(st, "SEC-APPEND-20261222-ee")
    real = gzip.open
    monkeypatch.setattr(RF.gzip, "open", lambda f, m="rb", *a, **k: real(_other(tmp_path), m))
    r = RF.compact_divergences(st.vdir, str(tmp_path))
    assert r["failed"] == ["SEC-APPEND-20261222-ee"] and r["compacted"] == 0
    assert open(p, "rb").read() == BODY and sorted(os.listdir(os.path.dirname(p))) == ["divergence.json", "manifest.json"]


def _other(tmp_path):
    p = str(tmp_path / "other.gz")
    open(p, "wb").write(gzip.compress(b"not the same"))
    return p


def test_a_run_stopped_between_the_two_steps_is_finished_by_the_next(st, tmp_path):
    p = _version(st, "SEC-APPEND-20261222-ff")
    open(p + ".gz", "wb").write(b"half")
    os.chmod(p + ".gz", stat.S_IREAD)
    assert RF.compact_divergences(st.vdir, str(tmp_path))["compacted"] == 1
    assert not os.path.exists(p) and gzip.open(p + ".gz", "rb").read() == BODY


def test_the_time_limit_leaves_the_rest_for_the_next_run(st, tmp_path):
    for i in range(3):
        _version(st, f"SEC-APPEND-2026122{i}-gg")
    r = RF.compact_divergences(st.vdir, str(tmp_path), budget_s=-1)
    assert (r["compacted"], r["left"]) == (0, 3)
