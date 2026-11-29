"""X-UCT-App: 1 on every answer of web and bars-api (api/app_response_stamp.py): the deploy ride-throughs retry only
UNSTAMPED 502/503s (a gateway's), never the app's own."""
from fastapi import FastAPI
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.testclient import TestClient

from api.app_response_stamp import AppResponseStamp


def _app():
    app = FastAPI()
    app.add_middleware(AppResponseStamp)

    @app.get("/ok")
    def ok():
        return {"ok": True}

    @app.get("/upstream")
    def upstream():
        return JSONResponse({"detail": "broker down"}, status_code=502)

    @app.get("/stream")
    def stream():
        return StreamingResponse(iter([b"a", b"b", b"c"]), media_type="text/plain")

    @app.get("/boom")
    def boom():
        raise RuntimeError("x")
    return app


def test_every_answer_is_stamped_once_including_app_502s_streams_and_404s():
    c = TestClient(_app(), raise_server_exceptions=False)
    for path, code in (("/ok", 200), ("/upstream", 502), ("/stream", 200), ("/nope", 404)):
        r = c.get(path)
        assert r.status_code == code
        assert r.headers.get("x-uct-app") == "1", path
        assert r.headers.get_list("x-uct-app") == ["1"], "exactly one stamp"
    assert c.get("/stream").text == "abc", "a stream passes through untouched"


def test_web_and_bars_api_install_the_stamp():
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[1]
    assert "app.add_middleware(_AppResponseStamp)" in (root / "api" / "main.py").read_text(encoding="utf-8")
    assert "app.add_middleware(AppResponseStamp)" in (root / "api" / "bars_api_main.py").read_text(encoding="utf-8")


def test_bars_api_answers_carry_the_stamp():
    from api import bars_api_main as bam
    c = TestClient(bam._build_app(), raise_server_exceptions=False)
    assert c.get("/internal/health").headers.get("x-uct-app") == "1"
