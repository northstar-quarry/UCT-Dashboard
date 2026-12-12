"""The Breadth Pack (2026-10-10): sealed recent bars of every breadth series, versioned."""
import gzip
import json

from api.services import breadth_pack as bp


def _bars(n, last="2026-10-09"):
    out = []
    for i in range(n):
        out.append({"t": f"2026-09-{10 + i:02d}" if i < n - 1 else last, "o": i, "h": i, "l": i, "c": i})
    return out


def test_pack_builds_versioned_shards_and_drops_the_developing_bar(monkeypatch):
    monkeypatch.setattr(bp, "_today_et", lambda: "2026-10-09")
    monkeypatch.setattr(bp, "_symbols", lambda: [("UCTA50", "uct", "base"), ("NYSE:A50", "nyse", "base"),
                                                 ("NASDAQ:MCS", "nasdaq", "indicator")])
    monkeypatch.setattr(bp, "_bars_for", lambda sym, kind: _bars(5))
    bp._state.update(version=None, shards={}, manifest=None)
    r = bp.refresh()
    assert r["ok"] and r["series"] == 3
    m = bp.manifest()
    assert m["available"] and m["ticker_count"] == 3 and len(m["shards"]) == 4
    doc = json.loads(gzip.decompress(bp.shard(m["version"], 0)))
    cols = doc["tickers"]["UCTA50"]["D"]
    assert cols["t"][-1] < "2026-10-09" and len(cols["t"]) == 4      # today's bar dropped
    assert "NASDAQ:MCS" in json.loads(gzip.decompress(bp.shard(m["version"], 3)))["tickers"]
    # unchanged inputs → same version, no rebuild
    assert bp.refresh().get("unchanged")
    # a change → new version; the previous one stays addressable
    old = m["version"]
    monkeypatch.setattr(bp, "_bars_for", lambda sym, kind: _bars(6))
    assert bp.refresh()["version"] != old
    assert bp.shard(old, 0) is not None and bp.shard("bnope", 0) is None


def test_manifest_names_its_own_series_as_the_presence_sample(monkeypatch):
    """(2026-12-12) a browser's presence probe asks for the breadth pack's OWN series by name (never stock tickers)."""
    monkeypatch.setattr(bp, "_today_et", lambda: "2026-10-09")
    syms = [(f"S{i:03d}", "uct", "base") for i in range(70)] + [("EMPTY", "uct", "base")]
    monkeypatch.setattr(bp, "_symbols", lambda: syms)
    monkeypatch.setattr(bp, "_bars_for", lambda sym, kind: [] if sym == "EMPTY" else _bars(5))
    bp._state.update(version=None, shards={}, manifest=None)
    assert bp.refresh()["ok"]
    m = bp.manifest()
    assert m["sample"] == [f"S{i:03d}" for i in range(bp.PRESENCE_SAMPLE)]
    assert "EMPTY" not in m["sample"]          # a series the pack did not build is never named
