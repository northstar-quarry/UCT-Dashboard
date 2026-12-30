"""The pack a publish replaces stays readable at `<key>.prev`, so no ticker is refused while the indexes go up (2026-12-30).

A ticker whose new index is not up yet has one that names places in the old pack. The edge looks there before it answers
409 (edge/bars-edge-router/history.js PREV; its own rails: history.test.mjs, lake_tier.test.mjs). Here, for both writers:
the copy is made before the pack goes, it can fail without stopping the publish, and no listing takes it for a pack.

Run: python -m pytest tests/test_history_lake_prev_pack.py -q -p no:cacheprovider
"""
import json

import pytest

from tests.test_history_lake_cloud_daily import CD, DAYS_B, PREFIX, NoSuchKey, world  # noqa: F401 (the fixture)
from tests.test_history_lake_publish_gap import LS, PUB, TUE, Listed, _at, _pc_publish, _rewritten, _served


class Copying(Listed):
    """Listed that also copies on the server, and notes what happens to the packs in order."""
    fail = None

    def __init__(self, objects=None):
        super().__init__(objects)
        self.order = []

    def copy_object(self, Bucket, Key, CopySource):
        assert CopySource["Bucket"] == Bucket
        if self.fail:
            raise self.fail
        if CopySource["Key"] not in self.objects:
            raise NoSuchKey(CopySource["Key"])
        self.order.append(("copy", Key))
        self.objects[Key] = self.objects[CopySource["Key"]]

    def upload_file(self, path, bucket, key, ExtraArgs=None):
        self.order.append(("put", key))
        super().upload_file(path, bucket, key, ExtraArgs)


class IndexesFail(Copying):
    down = True

    def put_object(self, Bucket, Key, Body, **kw):
        if self.down and "/v1/index/" in Key:
            raise OSError("R2 is away")
        return super().put_object(Bucket, Key, Body, **kw)


def packs_of(objects):
    return {k: v for k, v in objects.items() if k.endswith(".pack")}


def previous(objects):
    return {k[:-len(PUB.PREV)]: v for k, v in objects.items() if k.endswith(PUB.PREV)}


def named(objects):
    """Every piece the live indexes name: (its pack's key, its place in it, its bytes)."""
    out = []
    for k, data in objects.items():
        if "/v1/index/" in k:
            for s, periods in json.loads(data)["series"].items():
                for p, e in periods.items():
                    key, at = f"{PREFIX}{CD.pack.pack_relpath(s, p)}", slice(e["off"], e["off"] + e["bytes"])
                    out.append((key, at, objects[key][at]))
    return out


def refused(pieces, objects):
    """Those the edge answers 409 for: at their place in neither the pack nor its .prev."""
    return [key for key, at, data in pieces
            if data not in (objects.get(key, b"")[at], objects.get(key + PUB.PREV, b"")[at])]


def test_every_ticker_stays_readable_when_the_packs_are_new_and_no_index_is(world, monkeypatch):  # noqa: F811
    """The worst moment of a publish (all packs replaced, not one index up), held still by a bucket that refuses indexes."""
    monkeypatch.setattr(PUB, "INDEX_RETRY_BASE_S", 0)
    tmp_path, whole, vend = _rewritten(world)
    r2 = IndexesFail(whole.objects)
    pieces, before = named(r2.objects), packs_of(r2.objects)
    assert refused(pieces, r2.objects) == []
    with pytest.raises(PUB.BuildError):
        _at(tmp_path, r2, vend, TUE, 3, 0)
    changed = {k for k, v in packs_of(r2.objects).items() if before.get(k) != v}
    assert changed and {k: before[k] for k in changed} == {k: previous(r2.objects)[k] for k in changed}
    assert refused(pieces, r2.objects) == []
    assert refused(pieces, packs_of(r2.objects)), "without the .prev packs the edge would refuse some"

    # the run that finishes it leaves .prev alone: the indexes still missing name THAT pack, not the one just replaced
    kept = previous(r2.objects)
    r2.down, r2.order = False, []
    assert _at(tmp_path, r2, vend, TUE, 10, 0) == CD.EXIT_OK
    assert previous(r2.objects) == kept and not [k for what, k in r2.order if what == "copy"]


def test_both_writers_copy_every_pack_before_the_first_one_goes(world, monkeypatch, capsys):  # noqa: F811
    tmp_path, whole, vend = _rewritten(world)
    for run in ("pc", "cloud"):
        r2 = Copying(whole.objects)
        before = packs_of(r2.objects)
        if run == "pc":
            # a tree of its own whose packs differ from the bucket's: all of them sent (--force-since 0)
            assert _pc_publish(r2, tmp_path / "pc", monkeypatch) == 0
        else:
            assert _at(tmp_path, r2, vend, TUE, 3, 0) == CD.EXIT_OK
        sent = [k for what, k in r2.order if what == "put"]
        copied = [k for what, k in r2.order if what == "copy"]
        assert sent and sorted(copied) == sorted(k + PUB.PREV for k in sent if k in before), run
        assert [what for what, _k in r2.order] == ["copy"] * len(copied) + ["put"] * len(sent), run
        assert previous(r2.objects) == {k: before[k] for k in sent if k in before}, run
        assert f"{len(copied)} of {len(sent)} packs kept as .prev" in capsys.readouterr().out, run


def test_a_copy_that_fails_is_said_and_the_publish_goes_on(world, capsys):  # noqa: F811
    tmp_path, whole, vend = _rewritten(world)
    r2, ok = Copying(whole.objects), Copying(whole.objects)
    r2.fail = OSError("https://account.example/bucket")
    assert _at(tmp_path, r2, vend, TUE, 3, 0) == CD.EXIT_OK
    out, n = capsys.readouterr().out, len(CD.daily.touched_packs([DAYS_B[1]]))
    assert f"0 of {n} packs kept" in out and f"{n} FAILED (OSError)" in out and "account.example" not in out
    assert _at(tmp_path, ok, vend, TUE, 3, 0) == CD.EXIT_OK
    assert _served(r2.objects) == _served(ok.objects) and previous(r2.objects) == {}


def test_a_new_periods_first_pack_has_nothing_to_keep_and_nothing_is_wrong(world, capsys):  # noqa: F811
    tmp_path, raw, old, vend = world                  # 2027-01-04 opens a new month, quarter and year
    r2 = Copying(old.objects)
    assert _at(tmp_path, r2, vend, TUE, 3, 0) == CD.EXIT_OK
    out = capsys.readouterr().out
    assert "not in the bucket yet" in out and "FAILED" not in out
    assert previous(r2.objects) and set(previous(r2.objects)) < set(packs_of(r2.objects))


def test_no_listing_takes_a_kept_pack_for_a_pack(world, monkeypatch):  # noqa: F811
    tmp_path, raw, old, vend = world
    r2 = Copying(old.objects)
    packs = packs_of(r2.objects)
    r2.objects.update({k + PUB.PREV: v for k, v in packs.items()})
    # a period no index names: were it taken for a pack, the publish would be refused (history lost)
    r2.objects[f"{PREFIX}packs/1/2019-05.pack{PUB.PREV}"] = b"old"
    for k in packs:
        assert PUB.pack_key_of(k, PREFIX) and PUB.pack_key_of(k + PUB.PREV, PREFIX) is None
    held = LS.LakeState(r2, "bkt", PREFIX).pack_keys()
    assert len(held) == len(packs) and not [k for k in held if PUB.PREV in k]
    PUB.refuse_lost_history(r2, "bkt", PREFIX, [PUB.pack_key_of(k, PREFIX) for k in packs], {})
    assert _at(tmp_path, r2, vend, TUE, 3, 0) == CD.EXIT_OK                      # the runner's whole run over them
    assert _pc_publish(r2, tmp_path / "pc", monkeypatch) == 0                    # and the PC's
    assert not [k for k in r2.objects if k.endswith(PUB.PREV + PUB.PREV)]
