"""The member-facing bodies survive a deploy (2026-11-30: on a web pod 3 minutes old the Breadth Monitor's 90-day
window, its pre-serialised bodies and the RS rankings answered in 12-30 s, because the snapshot skipped them: over the
256 KB cap, `(bytes, nrows)` bodies that are not JSON, and an RS cache the snapshot never saw)."""
import time

from api.services import cache_snapshot as cs
from api.services.cache import TTLCache


def _round_trip(tmp_path, src, dst):
    path = str(tmp_path / "snap.json")
    stats = cs.save(src, path)
    cs.restore(dst, path)
    return stats


def test_a_body_with_bytes_round_trips_byte_identically(tmp_path):
    src, dst = TTLCache(max_size=100), TTLCache(max_size=100)
    body = b'{"rows":[' + b",".join(b'{"d":"2026-11-%02d","v":%d}' % (i % 28 + 1, i) for i in range(20000)) + b"]}"
    assert len(body) > cs.MAX_VALUE_BYTES                     # the 90-day class: over the ordinary cap
    src.set("breadth_history_body_90_latest_le", (body, 90), ttl=300)
    _round_trip(tmp_path, src, dst)
    got = dst.get("breadth_history_body_90_latest_le")
    assert got == (body, 90) and isinstance(got, tuple) and isinstance(got[0], bytes)


def test_a_big_non_priority_value_is_still_skipped(tmp_path):
    src, dst = TTLCache(max_size=100), TTLCache(max_size=100)
    src.set("bars_GKOS_D_8000", ["x" * 100] * 4000, ttl=300)
    stats = _round_trip(tmp_path, src, dst)
    assert stats["skipped_big"] == 1 and dst.get("bars_GKOS_D_8000") is None


def test_priority_bodies_win_the_budget(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "MAX_TOTAL_BYTES", 60_000)
    src, dst = TTLCache(max_size=100), TTLCache(max_size=100)
    for i in range(5):
        src.set(f"bars_X{i}_D_8000", "y" * 20_000, ttl=300)  # inserted FIRST, ordinary
    src.set("breadth_history_90_v2:x", [{"d": "2026-11-30", "v": "z" * 30_000}], ttl=300)
    _round_trip(tmp_path, src, dst)
    assert dst.get("breadth_history_90_v2:x") is not None     # saved before the bars ate the budget


def test_an_extra_cache_round_trips_even_when_it_registers_after_the_restore(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "_EXTRA", {})
    monkeypatch.setattr(cs, "_PENDING", {})
    rs_src = TTLCache(max_size=2)
    rs_src.set("rs_rankings", {"rows": [{"sym": "NVDA", "rs": 99}]}, ttl=600)
    cs.register_extra("rs_ranking", rs_src)
    path = str(tmp_path / "snap.json")
    cs.save(TTLCache(max_size=10), path)
    monkeypatch.setattr(cs, "_EXTRA", {})                    # a new process: nothing registered yet
    cs.restore(TTLCache(max_size=10), path)
    rs_dst = TTLCache(max_size=2)
    cs.register_extra("rs_ranking", rs_dst)                  # rs_ranking imported later
    assert rs_dst.get("rs_rankings") == {"rows": [{"sym": "NVDA", "rs": 99}]}


def test_the_rs_rankings_cache_is_registered():
    from api.services import rs_ranking
    assert cs._EXTRA.get("rs_ranking") is rs_ranking._rs_cache


def test_a_restored_entry_keeps_its_original_deadline(tmp_path):
    src, dst = TTLCache(max_size=10), TTLCache(max_size=10)
    src.set("breadth_history_body_30_latest_le", (b"{}", 30), ttl=60)
    _round_trip(tmp_path, src, dst)
    (_k, _v, exp_src), = [e for e in src.items_with_expiry()]
    (_k2, _v2, exp_dst), = [e for e in dst.items_with_expiry()]
    assert abs(exp_src - exp_dst) < 1.0


def test_a_write_after_the_save_still_refuses_restored_bodies():
    """The Monitor serves a body only under the live generation; the generation key rides the snapshot, and a breadth
    write deletes it, so a restored body from before the write is never served (unchanged behaviour, pinned here)."""
    from api.routers import breadth_monitor as bm
    from api.services.cache import cache
    cache.set(bm._GEN_KEY, "gen-before", ttl=600)
    slot = {"gen": "gen-before"}
    assert slot["gen"] == bm._history_generation(create=False)
    cache.invalidate(bm._GEN_KEY)                            # a writer's wipe
    assert slot["gen"] != bm._history_generation(create=False)


def test_plain_values_and_old_snapshots_are_unchanged():
    assert cs._dec(cs._enc({"a": [1, "x", None]})) == {"a": [1, "x", None]}
    assert cs._dec({"a": 1}) == {"a": 1}                      # an old snapshot's plain dict


# ── review of #3476 ─────────────────────────────────────────────────────────────────────────────────────────────
def test_f1_an_unchanged_entry_is_never_encoded_twice(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "_BLOBS", {})
    src = TTLCache(max_size=100)
    for i in range(20):
        src.set(f"breadth_history_body_{i}", (b"x" * 1000, i), ttl=600)
        src.set(f"plain_{i}", {"v": i}, ttl=600)
    first = cs.save(src, str(tmp_path / "a.json"))
    second = cs.save(src, str(tmp_path / "b.json"))
    assert first["encoded"] == 40 and second["encoded"] == 0
    assert (tmp_path / "a.json").read_bytes() .split(b',"entries":')[1] == \
        (tmp_path / "b.json").read_bytes().split(b',"entries":')[1]
    src.set("plain_3", {"v": "changed"}, ttl=600)            # a new value object: re-encoded, alone
    assert cs.save(src, str(tmp_path / "c.json"))["encoded"] == 1


def test_f1_the_file_is_valid_json_and_restores_everything(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "_BLOBS", {})
    src, dst = TTLCache(max_size=100), TTLCache(max_size=100)
    src.set("breadth_history_body_90_latest_le", (b'{"rows":[1,2]}', 2), ttl=600)
    src.set("movers", {"up": ["A", "B"], "n": 2}, ttl=600)
    p = str(tmp_path / "s.json")
    cs.save(src, p)
    import json
    json.loads(open(p, encoding="utf-8").read())               # one well-formed document
    cs.restore(dst, p)
    assert dst.get("movers") == {"up": ["A", "B"], "n": 2}
    assert dst.get("breadth_history_body_90_latest_le") == (b'{"rows":[1,2]}', 2)


def test_f2_a_follower_restores_no_member_bodies(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "_BLOBS", {})
    src, dst = TTLCache(max_size=100), TTLCache(max_size=100)
    src.set("breadth_history_body_90_latest_le", (b"{}", 1), ttl=600)
    src.set("movers", {"n": 1}, ttl=600)
    p = str(tmp_path / "s.json")
    cs.save(src, p)
    stats = cs.restore(dst, p, priority=False)
    assert dst.get("movers") == {"n": 1} and dst.get("breadth_history_body_90_latest_le") is None
    assert stats["skipped_priority"] == 1


def test_f2_the_follower_lifespan_restores_without_priority():
    import inspect
    from api.services import web_follower
    assert "restore(_shared_cache, priority=False)" in inspect.getsource(web_follower.startup)


def test_hardening_a_store_write_after_the_save_drops_the_breadth_bodies(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "_BLOBS", {})
    db = tmp_path / "breadth.db"
    db.write_bytes(b"v1")
    monkeypatch.setattr(cs, "STORE_STAMPS", {"breadth_": ("tests.test_cache_snapshot_member_bodies:_fake_db",)})
    globals()["_FAKE_DB"] = str(db)
    src = TTLCache(max_size=100)
    src.set("breadth_history_body_90_latest_le", (b"{}", 1), ttl=600)
    src.set("movers", {"n": 1}, ttl=600)
    p = str(tmp_path / "s.json")
    cs.save(src, p)
    same = TTLCache(max_size=100)
    cs.restore(same, p)
    assert same.get("breadth_history_body_90_latest_le") == (b"{}", 1)      # the store did not move
    db.write_bytes(b"v2 - a write")                                          # a write after the save
    import os
    os.utime(db, ns=(time.time_ns() + 10**9, time.time_ns() + 10**9))
    moved = TTLCache(max_size=100)
    stats = cs.restore(moved, p)
    assert moved.get("breadth_history_body_90_latest_le") is None and moved.get("movers") == {"n": 1}
    assert stats["dropped_stale_store"] == 1


def _fake_db():
    return globals()["_FAKE_DB"]


def test_hardening_the_generation_key_is_never_restored(tmp_path, monkeypatch):
    monkeypatch.setattr(cs, "_BLOBS", {})
    monkeypatch.setattr(cs, "STORE_STAMPS", {})
    src, dst = TTLCache(max_size=10), TTLCache(max_size=10)
    src.set("breadth_history_generation", "g1", ttl=600)
    p = str(tmp_path / "s.json")
    cs.save(src, p)
    cs.restore(dst, p)
    assert dst.get("breadth_history_generation") is None
