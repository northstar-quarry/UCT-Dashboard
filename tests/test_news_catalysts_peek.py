"""`generate=False` is a PEEK: what is already written, never a generation.

The screener's catalyst strip reads the feed for every stock a member steps
past with the arrow keys. A plain read starts a background LLM generation for
any name that needs one (one unbounded thread per symbol), so a strip on the
ordinary read would start one per row walked. The peek returns the same merged
events and says `none` where nothing is written yet; the deliberate doors
(the research page, the /charts widget) keep generating as before.
"""
from fastapi.testclient import TestClient


def _wire(monkeypatch, nc, *, needs, rows):
    started = []
    monkeypatch.setattr(nc, "needs_catalysts", lambda sym: needs)
    monkeypatch.setattr(nc, "_gen_async", lambda sym: started.append(sym))
    monkeypatch.setattr(nc, "_combined_has_rows", lambda sym: bool(rows))
    monkeypatch.setattr(nc, "_combined", lambda sym, refresh=True: list(rows))
    return started


def test_a_peek_never_starts_a_generation(monkeypatch):
    from api.services.news_catalysts import service as nc
    started = _wire(monkeypatch, nc, needs=True, rows=[])
    out = nc.feed("ABC", generate=False)
    assert started == []
    assert out["status"] == "none" and out["events"] == []


def test_a_peek_returns_what_is_already_written(monkeypatch):
    from api.services.news_catalysts import service as nc
    ev = [{"type": "catalyst", "date": "2026-10-01", "title": "Guidance raised", "direction": "up"}]
    started = _wire(monkeypatch, nc, needs=True, rows=ev)
    out = nc.feed("ABC", generate=False)
    assert started == [] and out["status"] == "ready" and out["events"] == ev


def test_the_ordinary_read_still_generates(monkeypatch):
    """Control: the peek is opt-in; without it the endpoint behaves exactly as before."""
    from api.services.news_catalysts import service as nc
    started = _wire(monkeypatch, nc, needs=True, rows=[])
    out = nc.feed("ABC")
    assert started == ["ABC"] and out["status"] == "generating"


def test_the_route_passes_generate_0_through(monkeypatch):
    from fastapi import FastAPI
    from api.routers import news_catalysts as r
    app = FastAPI()
    app.include_router(r.router)
    from api.services.news_catalysts import service as nc
    seen = []
    monkeypatch.setattr(nc, "feed", lambda sym, generate=True: seen.append((sym, generate)) or {"status": "ready", "events": []})
    app.dependency_overrides[r.require_paid] = lambda: {"id": "u1"}
    c = TestClient(app)
    assert c.get("/api/news-catalysts/ABC?generate=0").status_code == 200
    assert c.get("/api/news-catalysts/ABC").status_code == 200
    assert seen == [("ABC", False), ("ABC", True)]


def _recent_rig(monkeypatch, nc):
    """The real feed -> _combined -> _recent_layer path, with the paid search and the other layers stubbed."""
    import threading
    searched = []
    done = threading.Event()

    def fake_search(sym):
        searched.append(sym)
        done.set()
        return [{"type": "catalyst", "date": "2026-12-01", "title": "Fresh from the web", "ts": 2}]

    hist = [{"type": "catalyst", "date": "2026-10-01", "title": "Guidance raised", "ts": 1}]
    monkeypatch.setattr(nc, "_recent_enabled", lambda: True)
    monkeypatch.setattr(nc, "_breaking_enabled", lambda: False)
    monkeypatch.setattr(nc, "_recent_catalysts", fake_search)
    monkeypatch.setattr(nc, "_hist_and_earnings", lambda sym: list(hist))
    monkeypatch.setattr(nc, "_combined_has_rows", lambda sym: True)
    monkeypatch.setattr(nc, "needs_catalysts", lambda sym: False)
    for k in ("news_recent_PEEKX", "news_recent_PEEKX_last"):
        nc.cache.invalidate(k)
    with nc._recent_lock:
        nc._recent_inflight.discard("PEEKX")
    return searched, done


def test_a_peek_of_a_covered_symbol_starts_no_web_search(monkeypatch):
    """The recent layer's refresh is a paid search on its own thread: a peek serves what is cached and starts nothing."""
    import threading
    from api.services.news_catalysts import service as nc
    searched, done = _recent_rig(monkeypatch, nc)
    out = nc.feed("PEEKX", generate=False)
    assert not done.wait(0.3), "the peek started the web search"
    assert searched == []
    assert [e["title"] for e in out["events"]] == ["Guidance raised"] and out["status"] == "ready"
    # CONTROL: the ordinary read of the same symbol does start it (once), and a later peek serves what it found
    nc.feed("PEEKX")
    assert done.wait(5), "the ordinary read no longer refreshes the recent layer"
    assert searched == ["PEEKX"]
    for _ in range(100):
        if nc.cache.get("news_recent_PEEKX") is not None:
            break
        threading.Event().wait(0.02)
    titles = [e["title"] for e in nc.feed("PEEKX", generate=False)["events"]]
    assert "Fresh from the web" in titles and searched == ["PEEKX"]


def test_a_peek_serves_the_last_known_recent_layer_when_the_fresh_one_lapsed(monkeypatch):
    from api.services.news_catalysts import service as nc
    searched, done = _recent_rig(monkeypatch, nc)
    nc.cache.set("news_recent_PEEKX_last", [{"type": "catalyst", "date": "2026-11-30", "title": "Last known", "ts": 3}], ttl=60)
    titles = [e["title"] for e in nc.feed("PEEKX", generate=False)["events"]]
    assert "Last known" in titles
    assert not done.wait(0.2) and searched == []
    nc.cache.invalidate("news_recent_PEEKX_last")
