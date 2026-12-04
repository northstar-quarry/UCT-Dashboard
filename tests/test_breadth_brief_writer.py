"""Today's brief, step 2 (owner 2026-12-02): Claude writes it from our facts; every number is checked; the
template stands in whenever a draft cannot be published. No network: a fake client."""
import json
from datetime import datetime

from api.services import breadth_brief_writer as w
from tests.test_breadth_brief import snap, _rows


class _Block:
    def __init__(self, text):
        self.type, self.text = "text", text


class _Resp:
    def __init__(self, payload, stop="end_turn"):
        self.content, self.stop_reason = [_Block(json.dumps(payload))], stop


class FakeClient:
    """Answers the drafts in order; records every request."""
    def __init__(self, *drafts):
        self.drafts, self.calls = list(drafts), []
        self.messages = self

    def create(self, **kw):
        self.calls.append(kw)
        d = self.drafts.pop(0)
        return d if isinstance(d, _Resp) else _Resp(d)


def _narrow():
    return snap({"advancing": 1600, "declining": 2400, "pct_above_50sma": 52, "market_phase": "Under Pressure",
                 "qqq_day_pct": 0.6}, rows=_rows(market_phase="Under Pressure"), spy=(606.0, 600.0))


GOOD = {"story": "The S&P gained 1.0% but the rally rode on few names, with more stocks falling than rising underneath. "
                 "That is the kind of lift that rarely lasts when the market is already under pressure. Until more "
                 "stocks join in, the strength in the index is narrow rather than broad.",
        # an ordinary under-pressure day has no watch fact (owner 2026-12-02: the FTD watch is for a rally attempt)
        "watch": "",
        "facts_used": ["divergence"]}


def setup_function():
    # every test gets its own version store (2026-12-03: versions are kept in a database)
    import os, tempfile
    fd, path = tempfile.mkstemp(suffix=".db")
    os.close(fd)
    os.remove(path)
    os.environ["BREADTH_BRIEF_DB"] = path
    w.reset()


def test_the_check_accepts_the_facts_numbers_rounded_and_rejects_any_other():
    b = w.bb.compose(_narrow())
    facts = w.writer_facts(b)
    assert w.check(GOOD["story"], GOOD["watch"], facts) is None
    bad = GOOD["story"].replace("1.0%", "1.4%")
    assert "1.4" in w.check(bad, GOOD["watch"], facts)
    # (owner 2026-12-03) plain words over stats: more than two numbers is sent back
    stats = GOOD["story"].replace("few names", "few names (40% up, 1,600 advancing, 2,400 declining)")
    assert "at most 3" in w.check(stats, GOOD["watch"], facts)
    assert "too short" in w.check("Narrow.", "", facts)
    long = " ".join(["word"] * 120)
    assert "75 or fewer" in w.check(long, "", facts)


def test_a_good_draft_is_published_as_claude():
    fc = FakeClient(GOOD)
    out = w.write(w.bb.compose(_narrow()), client=fc)
    assert out["source"] == "claude"
    assert out["story"] == GOOD["story"] and out["watch"] is None
    req = fc.calls[0]
    assert req["model"] == "claude-opus-5-5"
    assert req["output_config"]["effort"] == "low"
    assert req["output_config"]["format"]["type"] == "json_schema"
    sent = json.loads(req["messages"][0]["content"].split("\n", 1)[1])
    assert sent["verdict"] == "Narrow rally"
    assert any(f["id"] == "divergence" for f in sent["facts"])


def test_an_invented_number_is_sent_back_once_then_the_fix_is_published():
    bad = dict(GOOD, story=GOOD["story"].replace("1.0%", "1.4%"))
    fc = FakeClient(bad, GOOD)
    out = w.write(w.bb.compose(_narrow()), client=fc)
    assert out["source"] == "claude"
    assert "not in the facts: 1.4" in fc.calls[1]["messages"][0]["content"]


def test_two_bad_drafts_a_refusal_or_no_key_publish_the_template():
    bad = dict(GOOD, story=GOOD["story"].replace("1.0%", "1.4%"))
    assert w.write(w.bb.compose(_narrow()), client=FakeClient(bad, bad))["source"] == "template"
    assert w.write(w.bb.compose(_narrow()), client=FakeClient(_Resp({}, stop="refusal")))["source"] == "template"
    import os
    old = os.environ.pop("ANTHROPIC_API_KEY", None)
    try:
        assert w.write(w.bb.compose(_narrow()))["source"] == "template"
    finally:
        if old is not None:
            os.environ["ANTHROPIC_API_KEY"] = old


def test_checkpoints_from_the_session_clock():
    s = _narrow()
    for as_of, cp in (("9:12 AM", "pre"), ("9:45 AM", "open"), ("10:31 AM", "1000"), ("12:59 PM", "1130"),
                      ("1:00 PM", "1300"), ("3:59 PM", "1430"), ("4:05 PM", "close")):
        assert w.checkpoint(dict(s, as_of=as_of))[0] == cp
    assert w.checkpoint(dict(s, live=False, as_of="1:00 PM"))[0] == "close"


def test_one_write_per_checkpoint_fresh_chips_and_the_day_history():
    t = [1000.0]
    # the 1:00 draft reads that session's own +1.5% (a draft quoting the 11:30 +1.0% would be rejected)
    fc = FakeClient(GOOD, dict(GOOD, story=GOOD["story"].replace("1.0%", "1.5%")))
    s1 = dict(_narrow(), as_of="11:40 AM")
    a = w.current(s1, client=fc, clock=lambda: t[0])
    b = w.current(s1, client=fc, clock=lambda: t[0])        # same checkpoint: no second call
    assert len(fc.calls) == 1 and a["story"] == b["story"]
    s2 = dict(_narrow(), as_of="1:10 PM")
    s2["index"] = {"spy": {"now": 609.0, "prior": 600.0}, "qqq": {}}
    c = w.current(s2, client=fc, clock=lambda: t[0])
    assert len(fc.calls) == 2
    assert [h["label"] for h in c["history"]] == ["11:30", "1:00"]
    assert c["chips"][1]["value"] == "+1.5%"                  # numbers always fresh
    # the later write saw the earlier story, to lead with what changed
    assert "earlier_brief_today" in fc.calls[1]["messages"][0]["content"]
    assert w.version(s1["date"], "1130")["checkpoint"]["label"] == "11:30"


def test_a_new_major_fact_rewrites_early_but_not_more_than_every_15_minutes():
    t = [0.0]
    fc = FakeClient(GOOD, GOOD, GOOD)
    s = dict(_narrow(), as_of="1:05 PM")
    w.current(s, client=fc, clock=lambda: t[0])
    # breadth turns: McClellan oversold fires (a major fact) a few minutes later
    rows = _rows(market_phase="Under Pressure")
    s_new = dict(s, as_of="1:09 PM")
    s_new["today"] = {"uct": dict(s["today"]["uct"], mcclellan_osc=-95)}
    s_new["rows"] = rows
    t[0] = 240
    w.current(s_new, client=fc, clock=lambda: t[0])
    assert len(fc.calls) == 1                                  # too soon
    t[0] = 16 * 60
    out = w.current(s_new, client=fc, clock=lambda: t[0])
    assert len(fc.calls) == 2
    assert [h["label"] for h in out["history"]] == ["1:00"]   # replaced in place, not a new chip


def test_before_the_open_nothing_is_written():
    # (owner 2026-12-03) no pre-open write: the template serves until the 9:30 checkpoint
    fc = FakeClient(GOOD)
    out = w.current(dict(_narrow(), as_of="9:12 AM"), client=fc, clock=lambda: 0.0)
    assert fc.calls == [] and out["source"] == "template" and out["checkpoint"]["cp"] == "pre"
    out = w.current(dict(_narrow(), as_of="9:40 AM"), client=fc, clock=lambda: 0.0)
    assert len(fc.calls) == 1 and [h["label"] for h in out["history"]] == ["Open"]


def test_a_snapshot_without_history_is_served_but_never_kept():
    # (2026-12-03) a thin probe must not become the day's version for the rest of the session
    fc = FakeClient(GOOD)
    thin = dict(_narrow(), as_of="1:05 PM", rows=[])
    out = w.current(thin, client=fc, clock=lambda: 0.0)
    assert fc.calls == [] and out["note"] == "history not loaded" and out["history"] == []
    full = dict(_narrow(), as_of="1:06 PM")
    out = w.current(full, client=fc, clock=lambda: 0.0)
    assert len(fc.calls) == 1 and out["source"] == "claude"


def test_claude_is_told_the_tense_by_the_session():
    # (owner 2026-12-03) intraday briefs speak in the present tense; only the end-of-day brief is in the past
    fc = FakeClient(GOOD, GOOD)
    w.write(dict(w.bb.compose(_narrow()), live=True, as_of="1:05 PM"), client=fc)
    w.write(dict(w.bb.compose(_narrow()), live=False), client=fc)
    live_req = json.loads(fc.calls[0]["messages"][0]["content"].split("\n", 1)[1])
    closed_req = json.loads(fc.calls[1]["messages"][0]["content"].split("\n", 1)[1])
    assert live_req["session"] == "OPEN, as of 1:05 PM ET: write in the present tense"
    assert closed_req["session"] == "CLOSED: write in the past tense"
    assert "present tense" in fc.calls[0]["system"]



def test_the_mornings_versions_survive_a_restart():
    # (2026-12-03 readiness) a deploy or restart must not wipe the day's earlier versions
    fc = FakeClient(GOOD)
    s = dict(_narrow(), as_of="11:40 AM")
    w.current(s, client=fc, clock=lambda: 1000.0)
    w.reset()                                                  # the process restarts: memory gone, store kept
    out = w.current(s, client=FakeClient(), clock=lambda: 1001.0, may_write=False)
    assert [h["label"] for h in out["history"]] == ["11:30"] and out["source"] == "claude"
    assert w.version(s["date"], "1130")["story"] == GOOD["story"]


def test_a_members_read_never_waits_on_claude():
    # may_write=False (the route): no kept version yet → the template, and no call; the scheduler writes it
    fc = FakeClient(GOOD)
    s = dict(_narrow(), as_of="11:40 AM")
    first = w.current(s, client=fc, clock=lambda: 0.0, may_write=False)
    assert fc.calls == [] and first["source"] == "template" and first["history"] == []
    w.current(s, client=fc, clock=lambda: 0.0, may_write=True)    # the scheduler's tick
    after = w.current(s, client=fc, clock=lambda: 0.0, may_write=False)
    assert len(fc.calls) == 1 and after["source"] == "claude"


def test_the_switch(monkeypatch):
    for v, mode in (("", "off"), ("0", "off"), ("admin", "admin"), ("1", "all"), ("on", "all")):
        monkeypatch.setenv("BREADTH_BRIEF_ENABLED", v)
        assert w.enabled_for() == mode
    monkeypatch.setenv("BREADTH_BRIEF_ENABLED", "admin")
    assert w.served_to({"role": "admin"}) and not w.served_to({"role": "user"}) and not w.served_to(None)
    monkeypatch.setenv("BREADTH_BRIEF_ENABLED", "1")
    assert w.served_to({"role": "user"})
    monkeypatch.delenv("BREADTH_BRIEF_ENABLED")
    from api.routers import breadth_monitor as r
    assert r.brief_scheduler_tick() == {"ran": False, "reason": "off"}


def test_a_worker_sees_what_another_worker_wrote():
    # (2026-12-03, found live) the API runs several worker processes: a day this worker loaded EMPTY must still show
    # the version the scheduler's worker wrote to the store afterwards
    s = dict(_narrow(), as_of="11:40 AM")
    w.current(s, client=FakeClient(), clock=lambda: 0.0, may_write=False)     # this worker caches the day: empty
    w._save(s["date"], {"cp": "1130", "label": "11:30", "at": 1.0, "sig": "", "brief": dict(GOOD, source="claude")})
    out = w.current(s, client=FakeClient(), clock=lambda: 2.0, may_write=False)
    assert out["source"] == "claude" and [h["label"] for h in out["history"]] == ["11:30"]


class _Down:
    """The writer is unavailable (2026-12-03, found live: the API key ran out of credit)."""
    messages = None

    def __init__(self):
        self.messages = self

    def create(self, **kw):
        raise RuntimeError("credit balance is too low")


def test_a_checkpoint_the_template_covered_is_retried_once_the_writer_is_back():
    s = dict(_narrow(), as_of="11:40 AM")
    first = w.current(s, client=_Down(), clock=lambda: 0.0)
    assert first["source"] == "template"
    soon = w.current(s, client=FakeClient(GOOD), clock=lambda: w.FALLBACK_RETRY_S - 1.0)
    assert soon["source"] == "template"                    # not hammered: the retry waits its interval
    later = w.current(s, client=FakeClient(GOOD), clock=lambda: w.FALLBACK_RETRY_S + 1.0)
    assert later["source"] == "claude" and len(later["history"]) == 1    # the same checkpoint, now Claude's
