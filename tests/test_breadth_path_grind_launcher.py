"""The runner launcher of the breadth intraday-history grind (`api/services/breadth_path_grind.py`): off unless
BREADTH_PATH_GRIND=1, resumes an existing run, idles once finished, and reads UCT's pre-2026-03-23 lists from the
ledger that actually covers them."""
import json

from api.services import breadth_path_grind as bpg


def test_off_by_default(monkeypatch):
    monkeypatch.delenv("BREADTH_PATH_GRIND", raising=False)
    assert bpg.enabled() is False and bpg.start_thread() is None


def test_the_uct_ledger_is_the_one_that_covers_the_history(tmp_path, monkeypatch):
    monkeypatch.delenv("BREADTH_PATH_GRIND_UCT_LEDGER", raising=False)
    monkeypatch.setattr(bpg, "UCT_PIT_ROOT", str(tmp_path))
    (tmp_path / "pit_uct_ledger.json").write_text(json.dumps({"dates": {"2026-03-23": {"tickers": ["A"]},
                                                                        "2026-03-24": {"tickers": ["A"]}}}))
    (tmp_path / "uct_rebuilt_ledger.json").write_text(json.dumps({"dates": {"2008-01-02": {"tickers": ["A"]},
                                                                           "2015-06-01": ["B"]}}))
    assert bpg.choose_uct_ledger().endswith("uct_rebuilt_ledger.json")
    monkeypatch.setenv("BREADTH_PATH_GRIND_UCT_LEDGER", str(tmp_path / "missing.json"))
    assert bpg.choose_uct_ledger() is None


def test_command_runs_the_grind_under_the_exchange_engine_and_resumes(monkeypatch):
    monkeypatch.setenv("BREADTH_PATH_GRIND_TAG", "t1")
    cmd = bpg.command("/x/uct.json", resume=True)
    assert cmd[1].replace("\\", "/").endswith("tools/breadth_exch/run_overlay.py")
    assert cmd[2].replace("\\", "/").endswith("tools/breadth_exch/path_grind.py")
    assert cmd[3:7] == ["t1", bpg.DEFAULT_LEDGER, "2009-06-11", "2008-01-02"]
    assert cmd[-3:] == ["--uct-ledger", "/x/uct.json", "--resume"]
    assert "--resume" not in bpg.command("/x/uct.json", resume=False)


def test_finished_reads_the_progress_state():
    assert bpg.finished({"state": "finished {}"}) and not bpg.finished({"state": "running"}) and not bpg.finished(None)


def test_publish_once_waits_for_the_grind_files(tmp_path, monkeypatch):
    monkeypatch.setattr(bpg, "BASE", str(tmp_path))
    assert bpg.publish_once() == {"skipped": "no paths yet"}
