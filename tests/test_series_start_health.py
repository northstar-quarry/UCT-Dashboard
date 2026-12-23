"""tools/series_start_health.py: the in-pod compare of one service's processes (review of #6020, R2)."""
from tools import series_start_health as H


def _ans(pid, **kw):
    ss = {"mode": "1", "term": 4, "high_water": 4, "hw_file": 4, "hw_state": "ok", "version": 2, "floor": 0,
          "hw_on_volume": True, "pid": pid}
    ss.update(kw)
    return {"series_start": ss}


def test_each_service_expects_its_own_process_count():
    assert H.expected_processes({"BARS_API_ENABLED": "1", "BARS_API_WORKERS": "14"}) == ("bars-api", 14)
    assert H.expected_processes({"WORKER_ENABLED": "1", "WEB_WORKERS": "4"}) == ("worker", 1)
    assert H.expected_processes({"WEB_WORKERS": "4"}) == ("web", 4)
    assert H.expected_processes({}) == ("web", 1)


def test_agree_split_and_incomplete():
    assert H.summarize([_ans(1), _ans(2), _ans(1)], 2)[0] == 0
    code, lines = H.summarize([_ans(1), _ans(2, term=5, mode="0")], 2)
    assert code == 1 and lines[-1].startswith("SPLIT")
    assert H.summarize([_ans(1), _ans(2, hw_file=0)], 2)[0] == 1          # (the file behind on one process: a split)
    assert H.summarize([_ans(1)], 2)[0] == 2                              # one process never answered
    assert H.summarize([_ans(1), _ans(2), {"error": "URLError"}], 2)[0] == 2
    assert H.summarize([_ans(1), {"series_start": {"error": "KeyError"}}], 1)[0] == 2


def test_it_asks_until_every_process_answered_then_stops(capsys):
    seen = iter([_ans(7), _ans(7), _ans(8), _ans(9)])
    calls = []

    def fetch(port):
        calls.append(port)
        return next(seen)
    code = H.main([], env={"BARS_API_ENABLED": "1", "BARS_API_WORKERS": "2", "PORT": "8080"}, fetch=fetch)
    assert code == 0 and calls == [8080, 8080, 8080]
    out = capsys.readouterr().out
    assert "bars-api: 3 health call(s), 2 process(es) expected" in out and "AGREE: 2 of 2" in out


def test_it_never_imports_the_app():
    """Reading the switch in a pod shell writes the service's high-water for good: the probe only speaks HTTP."""
    import ast
    import inspect
    names = set()
    for node in ast.walk(ast.parse(inspect.getsource(H))):
        if isinstance(node, ast.Import):
            names |= {a.name for a in node.names}
        elif isinstance(node, ast.ImportFrom):
            names.add(node.module or "")
    assert not any(n == "api" or n.startswith("api.") for n in names), names
