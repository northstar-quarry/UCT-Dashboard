"""The W / M EXT packs (2026-12-10, api/services/ffseed.py `wm_ext_enabled`): weekly / monthly rows for the symbols outside the
cap universe. The device held W for 3,564 of ~13,000 symbols and M for 1,526, so a weekly chart of nearly any other name
read the network. DARK: FFSEED_WM_EXT=1.

  E1 on: each of W and M has an ext pack of exactly the ext symbols, served like a main one (`tail` daily, whole)
  E2 off (the default): the manifest and the packs are what they were
  E3 a failing ext pack (its upload, its build) costs itself: the main W, D and the ext D are published
  E4 no ext pack without its own main pack
"""
import pytest

from api.services import ffseed, ffseed_format as fmt
from tests.test_ffseed_wm import WED, _seed, store  # noqa: F401 -- `store` is a fixture


def _build(**kw):
    return ffseed.build(tfs=("D", "W", "M"), symbols=["AAA"], ext_symbols=["BBB"], asof=WED, comp="raw", min_symbols=1,
                        workers=1, **kw)


@pytest.fixture
def both(store, monkeypatch):  # noqa: F811
    for sym in ("AAA", "BBB"):
        _seed("W", sym=sym)
        _seed("M", sym=sym)
    monkeypatch.setenv("FFSEED_WM_EXT", "1")
    return monkeypatch


def test_E1_each_of_w_and_m_has_an_ext_pack_of_the_ext_symbols(both):
    built = _build()
    m = built["manifest"]
    for tf in ("W", "M"):
        e = m["ext"][tf]
        assert e["symbols"] == 1 and e["tail"] == "daily" and e["whole"] == {"partial": 0}
        assert e["key"] == f"ffseed/{m['build']}/ext/{tf}.ffs"
        main, ext = fmt.read_trailer(built["packs"][tf]), fmt.read_trailer(built["packs"][f"ext/{tf}"])
        assert set(main["symbols"]) == {"AAA"} and set(ext["symbols"]) == {"BBB"}
        assert ext["tf"] == tf and ext["build"] == m["build"]


def test_E2_off_by_default(both):
    for v in (None, "0"):
        if v is None:
            both.delenv("FFSEED_WM_EXT")
        else:
            both.setenv("FFSEED_WM_EXT", v)
        built = _build()
        assert set(built["manifest"]["ext"]) == {"D"}, "NON-VACUITY: the build made its ext packs"
        assert sorted(built["packs"]) == ["D", "M", "W", "ext/D"]
    both.setenv("FFSEED_WM_EXT", "1")
    both.setenv("FFSEED_WM", "0")
    assert not ffseed.wm_ext_enabled(), "the W / M kill switch takes these too"


def test_E3_a_failing_ext_pack_costs_only_itself(both):
    got = []

    def on_ext(tf, data, entry):
        if tf == "W":
            raise OSError("upload refused")
        got.append(tf)
    m = _build(on_pack=lambda tf, data, entry: got.append(tf), on_ext=on_ext)["manifest"]
    assert set(m["tfs"]) == {"D", "W", "M"} and set(m["ext"]) == {"D", "M"}
    assert "W" in got and "refused_wm" not in m


def test_E4_no_ext_pack_without_its_main_pack(both):
    def on_pack(tf, data, entry):
        if tf == "W":
            raise OSError("upload refused")
    m = _build(on_pack=on_pack, on_ext=lambda *a: None)["manifest"]
    assert "W" in m["refused_wm"] and "W" not in m["ext"] and "M" in m["ext"]
