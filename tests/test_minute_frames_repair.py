"""The minute-frame publisher repairs its own hole (2026-12-09): api/services/minute_frame_publisher.py, the header's
"THE PUBLISHER REPAIRS ITS OWN HOLE". A restart leaves seqs never published (and an incomplete first frame); once
the feed is whole again the publisher reads the vendor's 1m aggregates for every symbol, PROVEN complete, and puts
the repaired frames into today.bin (the chain whole again), declaring it in head.json. Strict: one unproven symbol,
or one repaired frame that does not decode to the vendor rows, and nothing is published.

  R1 a restart's hole (two seqs never published + an incomplete first frame) is repaired into today.bin: the chain is
     whole, the repaired rows are the vendor's 1m exactly, head.json declares it, no minute file is rewritten
  R2 one symbol unproven (a DELAYED answer; an empty answer without the server's zero count; reads that keep
     failing): nothing is published, the hole stays declared, and it is tried again later (bounded)
  R3 the rows equal bars-api's own 1m read (`bars_fetch._fetch_intraday_range`) on the same vendor answers, pages
     and the strict empty rule included, and the URL is that read's
  R4 a repaired frame that does not decode to the vendor rows (an encoder that lost a digit) refuses the repair
  R5 the incomplete frame keeps its late news for minutes NOT repaired and its daily section; a later frame's
     correction for a repaired minute is taken out; the stream's late news for a minute under repair is not carried
  R6 a repair is started only when the feed is whole, the hole settled, on a session day; never with the flag off
"""
from __future__ import annotations

import json
import re

import pytest

from api.services import minute_frame_publisher as mfp
from api.services import minute_frames as mf
from tests import minute_frames_fixture as fx

DAY = "2026-11-18"                       # a Wednesday, a full session
DAYI = 20261118


class R2:
    def __init__(self):
        self.objects, self.log = {}, []

    def put(self, key, body, ctype):
        self.objects[key] = bytes(body)
        self.log.append(key)
        return True

    def get(self, key):
        return self.objects.get(key)


def _am(m, c=10.0, v=100.0, av=None):
    bar = {"t": m * 60000, "o": c, "h": c + 0.05, "l": c - 0.05, "c": c, "v": v}
    if av is not None:
        bar["av"] = av
    return bar


class Vendor:
    """The vendor's REST answers: a whole-market snapshot and each ticker's 1m aggregates (`bars[ticker]` = raw
    vendor bars, `t` in ms). `answer[ticker]` overrides one ticker's answer (a callable or a dict)."""

    def __init__(self, bars, tickers=None, page=None):
        self.bars, self.answer, self.asked, self.page = bars, {}, [], page
        self.tickers = tickers if tickers is not None else sorted(bars)

    def get(self, path, params):
        self.asked.append(path)
        if path == mfp.SNAPSHOT_PATH:
            return {"status": "OK", "count": len(self.tickers), "tickers": [{"ticker": t} for t in self.tickers]}
        m = re.fullmatch(r"/v2/aggs/ticker/([^/]+)/range/1/minute/(\d+)/(\d+)", path)
        assert m and params == {"adjusted": "true", "sort": "asc", "limit": 50000}, (path, params)
        t, lo, hi = m.group(1), int(m.group(2)), int(m.group(3))
        if t in self.answer:
            a = self.answer[t]
            return a() if callable(a) else a
        rows = [b for b in self.bars.get(t, []) if lo <= b["t"] <= hi]
        if not rows:
            return {"status": "OK", "resultsCount": 0, "ticker": t}
        if self.page and len(rows) > self.page:
            return {"status": "OK", "resultsCount": self.page, "results": rows[:self.page],
                    "next_url": f"https://api.massive.com/next/{t}/{self.page}"}
        return {"status": "OK", "resultsCount": len(rows), "results": rows}

    def get_next(self, url):
        t, k = url.rsplit("/", 2)[-2:]
        rows = self.bars[t]
        k = int(k)
        rest = rows[k:k + self.page]
        out = {"status": "OK", "resultsCount": len(rest), "results": rest}
        if k + self.page < len(rows):
            out["next_url"] = f"https://api.massive.com/next/{t}/{k + self.page}"
        return out


def _no_sleep(s):
    pass


def _sync_repair(vendor, calls=None):
    def repair(job, done):
        if calls is not None:
            calls.append(job)
        done(mfp.build_repair(job, get=vendor.get, get_next=vendor.get_next,
                              to_vendor=lambda s: s.replace("-", "."), workers=2, per_min=6e6, sleep=_no_sleep))
    return repair


def _pub(r2, clock, epoch, **kw):
    kw.setdefault("with_av", False)
    kw.setdefault("grace_max_s", 0)          # every frame at the grace (THE BURST's rules need a busy minute's rows: N1..)
    return mfp.Publisher(put=r2.put, get=r2.get, live=lambda: True, grace_s=5, roll_every=5, epoch=epoch,
                         now_ms=lambda: clock["ms"], prefix="live1m/", **kw)


def _run_to(pub, clock, s):
    clock["ms"] = s * 1000
    d = pub.day_needed()
    if d is not None:
        pub.start_day(pub.load_day(d))
    built = pub.tick()
    if built:
        pub.encode_pending()
    pub.flush_uploads()
    return built


M0 = fx._unix(DAY, 9, 50) // 60          # seq 350 (RTH): 09:50
S0 = 350


def _vendor_minute(m, sym, c):
    return {"t": m * 60000, "o": c, "h": c + 0.123456, "l": c - 0.1, "c": c + 0.01, "v": 1234.0, "vw": c, "n": 7}


def _restart_day(vendor_extra=None, repair=True, calls=None, **kw):
    """A (epoch 42) publishes 09:50-09:55; a deploy; B (epoch 43) comes up at 09:59:01, so 09:56 and 09:57 are never
    published and 09:58 is INCOMPLETE. Returns (r2, clock, b, vendor)."""
    r2, clock = R2(), {"ms": 0}
    a = _pub(r2, clock, 42)
    m4 = fx._unix(DAY, 4, 0) // 60                 # the day from 04:00, every minute published
    clock["ms"] = (m4 + 1) * 60000
    a.on_am("AAPL", _am(m4, 9.0))
    for t in range((m4 + 1) * 60 + 5, M0 * 60 + 5, 50 * 60):
        _run_to(a, clock, t)
    _run_to(a, clock, M0 * 60 + 5)
    for k in range(6):
        clock["ms"] = (M0 + k + 1) * 60000
        a.on_am("AAPL", _am(M0 + k, 10.0 + k))
        _run_to(a, clock, (M0 + k + 1) * 60 + 5)
    bars = {"AAPL": [_vendor_minute(M0 + k, "AAPL", 10.0 + k) for k in range(12)],
            "BRK.B": [_vendor_minute(M0 + 6, "BRK.B", 400.0)],       # only the vendor knows it traded in the hole
            "QUIET": []}
    bars.update(vendor_extra or {})
    vendor = Vendor(bars)
    clock["ms"] = (M0 + 9) * 60000 + 1000
    b = _pub(r2, clock, 43, repair=_sync_repair(vendor, calls) if repair else None, **kw)
    b.on_am("AAPL", _am(M0 + 8, 18.0))
    _run_to(b, clock, (M0 + 9) * 60 + 5)
    return r2, clock, b, vendor


def _today(r2):
    return mf.decode_today(r2.objects[f"live1m/{DAY}/today.bin"])


def _head(r2):
    return json.loads(r2.objects[f"live1m/{DAY}/head.json"])


@pytest.fixture(autouse=True)
def _session_day(monkeypatch):
    monkeypatch.setattr(mfp, "REPAIR_SETTLE_S", 90.0)
    monkeypatch.setattr(mfp, "REPAIR_RETRY_S", 300.0)
    monkeypatch.setattr(mfp, "REPAIR_MAX_PER_DAY", 6)


def test_r1_a_restart_hole_is_repaired_into_today_with_the_vendor_rows_and_declared():
    r2, clock, b, vendor = _restart_day()
    assert sorted(b.unproven) == [S0 + 6, S0 + 7, S0 + 8]
    file_0958 = r2.objects[f"live1m/{DAY}/0958.bin"]
    assert mf.decode_frame(file_0958)["prev_seq"] == S0 + 5
    assert mf.decode_frame(file_0958)["flags"] & mf.FLAG_INCOMPLETE
    assert _head(r2)["unproven"] == [[S0 + 6, S0 + 8]] and _head(r2)["repaired_at_ms"] is None
    _run_to(b, clock, (M0 + 10) * 60 + 5)          # 09:59 complete, but 09:58's end + 90 s is 10:00:30: not yet
    assert vendor.asked == [] and b.repair_job is None
    for k in (11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    # the repair ran after 10:00 (feed whole, settled) and went in with the 10:01 frame, which rolled today.bin
    assert b.stats.get("repaired") == 1 and b.unproven == set()
    t = _today(r2)
    seqs = [f["seq"] for f in t["frames"]]
    assert seqs == list(range(0, S0 + 12))                                    # the chain is whole
    assert [f["prev_seq"] for f in t["frames"]] == [mf.NO_SEQ] + seqs[:-1]
    by = {f["seq"]: f for f in t["frames"]}
    for k in (6, 7, 8):
        f = by[S0 + k]
        assert f["flags"] & mf.FLAG_INCOMPLETE == 0 and f["epoch"] == 43
        want = {"AAPL": mfp.server_minute_row(_vendor_minute(M0 + k, "AAPL", 10.0 + k))}
        if k == 6:
            want["BRK-B"] = mfp.server_minute_row(_vendor_minute(M0 + 6, "BRK.B", 400.0))
        assert f["blocks"][0] == {"minute": M0 + k, "kind": mf.KIND_ONTIME, "rows": want}
    assert by[S0 + 5]["epoch"] == 42                                          # the morning is the morning
    head = _head(r2)
    assert head["unproven"] == [] and head["repaired_at_ms"] == b.repaired_at_ms
    assert head["today_seq"] == S0 + 11 and head["rolled"] is True
    # the repair lives in today.bin: no minute file of the hole is written, the published one is never rewritten
    assert f"live1m/{DAY}/0956.bin" not in r2.objects and r2.objects[f"live1m/{DAY}/0958.bin"] == file_0958
    # today.bin is written before the head that declares the repair
    last = lambda name: max(i for i, k in enumerate(r2.log) if k.endswith(name))   # noqa: E731
    assert last("today.bin") < last("head.json")
    # every ticker of the snapshot was asked, each for the hole's span only
    asked = [p for p in vendor.asked if p != mfp.SNAPSHOT_PATH]
    assert sorted(p.split("/")[4] for p in asked) == ["AAPL", "BRK.B", "QUIET"]
    lo, hi = (M0 + 6) * 60000, (M0 + 8) * 60000
    assert all(p.endswith(f"/{lo}/{hi}") for p in asked)


def test_r1b_a_repair_stays_declared_across_a_restart_and_never_into_the_next_day():
    """(2026-12-10) A restart resumes a today.bin that holds the repair, and its head said it was never repaired: a device
    that kept its frames from before the repair (dayKeep.js) took them for the day's again."""
    r2, clock, b, vendor = _restart_day()
    for k in (10, 11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    at = b.repaired_at_ms
    assert at and _head(r2)["repaired_at_ms"] == at
    clock["ms"] = (M0 + 14) * 60000 + 1000
    c = _pub(r2, clock, 44, repair=_sync_repair(vendor))
    c.on_am("AAPL", _am(M0 + 13, 40.0))
    _run_to(c, clock, (M0 + 14) * 60 + 5)
    head = _head(r2)
    assert head["epoch"] == 44 and head["unproven"] == [[S0 + 12, S0 + 13]]      # its own hole is not the repaired one
    assert head["repaired_at_ms"] == at
    # another day's head, or one that cannot be read, declares nothing of this one; nor does a new day keep it
    for other in (json.dumps({**head, "day": DAYI + 1}).encode(), b"{", json.dumps({**head, "repaired_at_ms": True}).encode()):
        r2.objects[f"live1m/{DAY}/head.json"] = other
        assert "repaired_at_ms" not in c.load_day(DAYI)
    c.start_day({"day": DAYI + 1, "today": mf.TodayWriter(day=DAYI + 1, epoch=44), "floor": -1, "resumed": 0})
    assert c.repaired_at_ms is None


@pytest.mark.parametrize("bad", ["delayed", "empty-without-count", "keeps-failing", "pages-not-ok"])
def test_r2_one_unproven_symbol_publishes_nothing_and_the_hole_stays_declared(bad):
    calls = []
    r2, clock, b, vendor = _restart_day(calls=calls)

    def boom():
        raise OSError("vendor read failed")

    vendor.answer["QUIET"] = {
        "delayed": {"status": "DELAYED", "resultsCount": 0},
        "empty-without-count": {"status": "OK"},
        "keeps-failing": boom,
        "pages-not-ok": {"status": "OK", "results": [], "next_url": "https://api.massive.com/next/QUIET/0"},
    }[bad]
    if bad == "pages-not-ok":
        vendor.get_next = lambda url: {"status": "ERROR", "results": []}
    before = r2.objects[f"live1m/{DAY}/today.bin"]
    for k in (10, 11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert len(calls) == 1 and b.stats.get("repair_failed") == 1 and not b.stats.get("repaired")
    assert sorted(b.unproven) == [S0 + 6, S0 + 7, S0 + 8]
    assert "unproven" in b.stats["repair_last"]["why"] or "QUIET" in b.stats["repair_last"]["why"]
    t = {f["seq"]: f for f in _today(r2)["frames"]}
    assert S0 + 6 not in t and S0 + 7 not in t and t[S0 + 8]["flags"] & mf.FLAG_INCOMPLETE
    assert r2.objects[f"live1m/{DAY}/today.bin"] != before            # it went on rolling, unrepaired
    assert _head(r2)["unproven"] == [[S0 + 6, S0 + 8]] and _head(r2)["repaired_at_ms"] is None
    # tried again only after REPAIR_RETRY_S, and then (the vendor answering) repaired
    vendor.answer.clear()
    if bad == "pages-not-ok":
        vendor.get_next = Vendor.get_next.__get__(vendor)
    for k in range(13, 16):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert len(calls) == 1                                            # under 300 s since the first try
    for k in range(16, 18):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert len(calls) == 2 and b.stats.get("repaired") == 1 and b.unproven == set()
    assert [f["seq"] for f in _today(r2)["frames"]] == list(range(0, S0 + 17))


def test_r2b_the_attempts_a_day_are_bounded(monkeypatch):
    monkeypatch.setattr(mfp, "REPAIR_RETRY_S", 0.0)
    monkeypatch.setattr(mfp, "REPAIR_MAX_PER_DAY", 2)
    calls = []
    r2, clock, b, vendor = _restart_day(calls=calls)
    vendor.answer["QUIET"] = {"status": "DELAYED"}
    for k in range(10, 20):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert len(calls) == 2 and sorted(b.unproven) == [S0 + 6, S0 + 7, S0 + 8]


class _FakeClient:
    _api_key = "k"

    def __init__(self, pages):
        self.pages, self.urls = pages, []

    def _get(self, url, timeout=None):
        self.urls.append(url)
        return self.pages[len(self.urls) - 1]


ANSWERS = [
    # one page, awkward prices and volumes (more than 4 dp, a float volume, a null volume)
    [{"status": "OK", "resultsCount": 3, "results": [
        {"t": (M0 + 6) * 60000, "o": 1.234567, "h": 1.30005, "l": 1.11114, "c": 1.2, "v": 1500.7},
        {"t": (M0 + 7) * 60000, "o": 0.00015, "h": 0.00019, "l": 0.0001, "c": 0.00016, "v": None},
        {"t": (M0 + 8) * 60000, "o": 412.3, "h": 412.99999, "l": 411.00001, "c": 412.5, "v": 3e6}]}],
    # two pages
    [{"status": "OK", "resultsCount": 1, "next_url": "https://api.massive.com/v2/aggs/x?cursor=1",
      "results": [{"t": (M0 + 6) * 60000, "o": 5, "h": 6, "l": 4, "c": 5.5, "v": 10}]},
     {"status": "OK", "resultsCount": 1, "results": [{"t": (M0 + 8) * 60000, "o": 7, "h": 8, "l": 6, "c": 7.5, "v": 20}]}],
    # the strict empty answer
    [{"status": "OK", "resultsCount": 0}],
]


@pytest.mark.parametrize("pages", ANSWERS)
def test_r3_the_rows_are_bars_apis_own_1m_read_of_the_same_answer(pages, monkeypatch):
    from api.services import bars_fetch
    client = _FakeClient(pages)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: client)
    lo, hi = (M0 + 6) * 60000, (M0 + 8) * 60000
    facts = {}
    server = bars_fetch._fetch_intraday_range("AAPL", "1", lo, hi, raise_errors=True, facts=facts)

    from urllib.parse import parse_qsl
    from api.services.massive import _REST_BASE
    path, _, query = client.urls[0][len(_REST_BASE):].partition("?")
    mine_path, mine_params = mfp.minute_aggs_path("AAPL", lo, hi)
    assert path == mine_path, "the URL is the server's"
    assert dict(parse_qsl(query)) == {**{k: str(v) for k, v in mine_params.items()}, "apiKey": "k"}

    def get(p, params):
        return pages[0]

    mine = mfp.vendor_minute_bars(get, lambda url: pages[1], "AAPL", lo, hi)
    assert {r["t"] // 60: (r["o"], r["h"], r["l"], r["c"], float(r["v"])) for r in server} == \
        {b["t"] // 60000: mfp.server_minute_row(b) for b in mine}
    if not server:
        assert facts.get("clean_empty") is True and mine == []


def test_r3b_an_empty_answer_the_server_would_not_call_clean_is_refused(monkeypatch):
    from api.services import bars_fetch
    for pages in ([{"status": "OK"}], [{"status": "DELAYED", "resultsCount": 0}],
                  [{"status": "OK", "resultsCount": 0, "results": [], "next_url": "https://api.massive.com/x"},
                   {"status": "OK", "resultsCount": 0}]):
        client = _FakeClient(pages)
        monkeypatch.setattr(bars_fetch, "_get_client", lambda: client)
        facts = {}
        assert bars_fetch._fetch_intraday_range("AAPL", "1", 0, 60000, raise_errors=True, facts=facts) == []
        assert facts.get("clean_empty") is False
        with pytest.raises(mfp.RepairUnproven):
            mfp.vendor_minute_bars(lambda p, q: pages[0], lambda u: pages[1], "AAPL", 0, 60000)


def test_r4_a_repaired_frame_that_does_not_decode_to_the_vendor_rows_refuses_the_repair(monkeypatch):
    real = mf.encode_frame

    def lossy(**kw):
        kw["blocks"] = [(m, k, {s: (r[0], round(r[1], 2)) + tuple(r[2:]) for s, r in rows.items()})
                        for m, k, rows in kw["blocks"]]
        return real(**kw)

    r2, clock, b, vendor = _restart_day()
    monkeypatch.setattr(mf, "encode_frame", lossy)          # the encoder loses digits: the publish must not happen
    for k in (10, 11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert b.stats.get("repair_failed") == 1 and not b.stats.get("repaired")
    assert "does not decode" in b.stats["repair_last"]["why"]
    assert sorted(b.unproven) == [S0 + 6, S0 + 7, S0 + 8]


def test_r5_late_news_daily_and_later_corrections_around_a_repaired_minute():
    day = DAYI
    m = {k: M0 + k for k in range(12)}
    row = lambda c: (c, c + 1, c - 1, c, 100.0)   # noqa: E731
    # the INCOMPLETE frame at S0+8: its own minute, a LATE for 09:55 (not repaired) and a REPLACE for 09:57 (repaired)
    orig = mf.encode_frame(day=day, seq=S0 + 8, prev_seq=S0 + 5, epoch=43, minute=m[8], complete=False,
                           blocks=[(m[8], mf.KIND_ONTIME, {"AAPL": row(18.0)}),
                                   (m[5], mf.KIND_LATE, {"MSFT": row(50.0)}),
                                   (m[7], mf.KIND_REPLACE, {"AAPL": row(97.0)})],
                           daily={"AAPL": (10.0, 20.0, 9.0, 18.0, 5000.0, 9.5)})
    # a complete frame after the hole that corrects 09:56 (repaired) and 09:55 (not)
    follower = mf.encode_frame(day=day, seq=S0 + 9, prev_seq=S0 + 8, epoch=43, minute=m[9],
                               blocks=[(m[9], mf.KIND_ONTIME, {"AAPL": row(19.0)}),
                                       (m[6], mf.KIND_REPLACE, {"AAPL": row(99.0)}),
                                       (m[5], mf.KIND_REPLACE, {"MSFT": row(51.0)})])
    vendor = Vendor({"AAPL": [_vendor_minute(m[k], "AAPL", 10.0 + k) for k in (6, 7, 8)]})
    job = {"day": day, "seqs": [S0 + 6, S0 + 7, S0 + 8], "epochs": {S0 + 6: 43, S0 + 7: 43, S0 + 8: 43},
           "originals": {S0 + 8: orig}, "symbols": ["AAPL", "MSFT"]}
    res = mfp.build_repair(job, get=vendor.get, get_next=vendor.get_next, to_vendor=lambda s: s, workers=1,
                           per_min=6e6, sleep=_no_sleep)
    assert res["ok"], res
    f8 = mf.decode_frame(res["frames"][S0 + 8])
    assert [(bl["minute"], bl["kind"]) for bl in f8["blocks"]] == [(m[8], mf.KIND_ONTIME), (m[5], mf.KIND_LATE)]
    assert f8["blocks"][0]["rows"] == {"AAPL": mfp.server_minute_row(_vendor_minute(m[8], "AAPL", 18.0))}
    assert f8["daily"] == {"AAPL": (10.0, 20.0, 9.0, 18.0, 5000.0, 9.5)} and f8["prev_seq"] == S0 + 7
    # MSFT is in today's frames but not in the snapshot: asked all the same (it traded today)
    assert any("/ticker/MSFT/" in p for p in vendor.asked)
    # a later frame: its correction of a repaired minute (09:56) is taken out, the rest kept exactly
    f9 = mf.decode_frame(mfp.strip_repaired_minutes(follower, {m[6], m[7], m[8]}))
    assert [(bl["minute"], bl["kind"]) for bl in f9["blocks"]] == [(m[9], mf.KIND_ONTIME), (m[5], mf.KIND_REPLACE)]
    assert f9["prev_seq"] == S0 + 8 and f9["flags"] & mf.FLAG_INCOMPLETE == 0
    assert f9["blocks"][1]["rows"] == {"MSFT": row(51.0)}
    quiet = mf.encode_frame(day=day, seq=S0 + 10, prev_seq=S0 + 9, epoch=43, minute=m[10],
                            blocks=[(m[10], mf.KIND_ONTIME, {"AAPL": row(20.0)})])
    assert mfp.strip_repaired_minutes(quiet, {m[6], m[7], m[8]}) is None      # nothing to take out: kept as is


def test_r5d_a_frame_encoded_while_the_repair_ran_loses_its_correction_of_a_repaired_minute():
    """The race (review of #4396): today.bin is read when the repair STARTS, so a frame encoded after that and carrying
    a REPLACE for a repaired minute must be stripped when the repair is APPLIED."""
    holder = {}
    r2, clock, b, vendor = _restart_day(repair=True)
    real = b.repair
    b.repair = lambda job, done: holder.update(job=job, done=done, real=real)
    for k in (10, 11):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert "job" in holder
    held, b.repairing = b.repairing, frozenset()            # the race: news for 09:58 slips into a later frame
    b.on_am("AAPL", _am(M0 + 8, 77.0))
    b.on_am("AAPL", _am(M0 + 11, 31.0))
    built = _run_to(b, clock, (M0 + 12) * 60 + 5)
    assert (M0 + 8, mf.KIND_REPLACE) in [(bl[0], bl[1]) for bl in built[0]["blocks"]]
    b.repairing = held
    holder["real"](holder["job"], holder["done"])           # the repair answers now
    b.on_am("AAPL", _am(M0 + 12, 32.0))
    _run_to(b, clock, (M0 + 13) * 60 + 5)
    assert b.stats.get("repaired") == 1 and b.stats.get("repair_stripped") == 1
    by = {f["seq"]: f for f in _today(r2)["frames"]}
    assert [(bl["minute"], bl["kind"]) for bl in by[S0 + 11]["blocks"]] == [(M0 + 11, mf.KIND_ONTIME)]
    assert by[S0 + 8]["blocks"][0]["rows"]["AAPL"] == mfp.server_minute_row(_vendor_minute(M0 + 8, "AAPL", 18.0))


def test_r5b_the_streams_late_news_for_a_minute_under_repair_is_not_carried():
    holder = {}
    r2, clock, b, vendor = _restart_day(repair=True)
    b.repair = lambda job, done: holder.update(job=job, done=done)     # in flight until we say
    for k in (10, 11):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert "job" in holder and (M0 + 8) in b.repairing
    b.on_am("AAPL", _am(M0 + 8, 77.0))                 # a rebroadcast of 09:58 (published incomplete): REPLACE
    b.on_am("MSFT", _am(M0 + 8, 50.0))                 # a bar 09:58 never carried: LATE
    b.on_am("AAPL", _am(M0 + 11, 31.0))
    built = _run_to(b, clock, (M0 + 12) * 60 + 5)
    assert [bl[0] for bl in built[0]["blocks"]] == [M0 + 11]


def test_r6_no_repair_while_the_feed_is_broken_off_session_or_with_the_flag_off(monkeypatch):
    calls = []
    r2, clock, b, vendor = _restart_day(calls=calls)
    b.live = lambda: False                              # the socket is down: every frame incomplete
    for k in (10, 11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert calls == [] and S0 + 11 in b.unproven
    monkeypatch.setattr(mfp, "_is_trading_day", lambda day: False)
    b.live = lambda: True
    for k in (13, 14, 15):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert calls == []
    monkeypatch.setenv("MINUTE_FRAMES_REPAIR", "0")
    assert mfp._repair_on() is False
    monkeypatch.setenv("MINUTE_FRAMES_REPAIR", "1")
    assert mfp._repair_on() is True


def test_r6b_session_days():
    assert mfp._is_trading_day(20261118) and not mfp._is_trading_day(20261121)      # Wed / Sat
    assert not mfp._is_trading_day(20261126)                                        # Thanksgiving


def test_the_publisher_wires_the_child_repair_only_with_its_flag(monkeypatch):
    monkeypatch.setenv("MINUTE_FRAMES_WITH_DAILY", "0")
    for flag, want in (("1", mfp.spawn_repair), ("0", None)):
        monkeypatch.setenv("MINUTE_FRAMES_REPAIR", flag)
        mfp._reset_for_tests()
        assert mfp.publisher().repair is want
    mfp._reset_for_tests()


def test_load_day_finds_every_unproven_seq_of_the_morning():
    r2, clock, b, vendor = _restart_day(repair=False)
    for k in (10, 11):
        b.on_am("AAPL", _am(M0 + k - 1))
        _run_to(b, clock, (M0 + k) * 60 + 5)            # 10:00 rolls today.bin (S0+10) with the hole inside
    c = _pub(r2, clock, 44)
    prepared = c.load_day(DAYI)
    assert sorted(prepared["unproven"]) == [S0 + 6, S0 + 7, S0 + 8]
    assert prepared["floor"] == S0 + 10


def test_the_child_reads_the_vendor_on_its_own_budget_and_answers_once(monkeypatch):
    import queue
    from api.services import massive, massive_adapter
    r2, clock, b, vendor = _restart_day(repair=False)
    for k in (10, 11):
        b.on_am("AAPL", _am(M0 + k - 1))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    jobs = []
    b.repair = lambda job, done: jobs.append(job)
    b.on_am("AAPL", _am(M0 + 11))
    _run_to(b, clock, (M0 + 12) * 60 + 5)
    assert len(jobs) == 1
    monkeypatch.setenv("MASSIVE_RATE_LIMIT_PER_MIN", "300")
    monkeypatch.setattr(massive, "_MASSIVE_RATE_LIMIT_PER_MIN", 300.0)

    class _Res:
        def __init__(self, v):
            self.value = v

    seen = {}
    monkeypatch.setattr(massive_adapter, "get", lambda path, **kw: (seen.update(kw), _Res(vendor.get(path, kw["params"])))[1])
    monkeypatch.setattr(massive_adapter, "get_next", lambda url, **kw: _Res(vendor.get_next(url)))
    q = queue.Queue()
    monkeypatch.setattr(massive, "_bucket_tokens", 300.0)
    assert jobs[0]["per_min"] == mfp.REPAIR_PER_MIN_RTH == 600.0            # 10:01 ET: the regular session's pace
    mfp._repair_child(q, jobs[0], 2)
    # (2026-12-21) its proven batch first (the patch: the never-published 09:56 and 09:57 only), then the one answer
    batch = q.get_nowait()
    assert batch["batch"] == 0 and batch["id"] == jobs[0]["id"] and sorted(batch["symbols"]) == ["AAPL", "BRK-B", "QUIET"]
    assert sorted(batch["rows"]) == [M0 + 6, M0 + 7]
    res = q.get_nowait()
    assert res["ok"] and sorted(res["frames"]) == [S0 + 6, S0 + 7, S0 + 8] and q.empty()
    assert massive._MASSIVE_RATE_LIMIT_PER_MIN == pytest.approx(660.0) and seen["data_class"] == "bars"
    assert massive._bucket_tokens <= 1.0                                    # never a full bucket: no burst
    # a child that breaks answers too (the waiter is never left without an answer)
    from api.services import provider_errors as pe

    def refused(path, **kw):
        raise pe.ProviderAuthError("key refused", vendor="massive", status=403)

    monkeypatch.setattr(massive_adapter, "get", refused)
    mfp._repair_child(q, jobs[0], 2)
    assert q.get_nowait()["ok"] is False


def test_r5c_late_news_held_when_a_repair_starts_is_not_carried_either():
    r2, clock, b, vendor = _restart_day(repair=True)
    b.repair = lambda job, done: None                  # in flight
    b.on_am("AAPL", _am(M0 + 9, 30.0))
    _run_to(b, clock, (M0 + 10) * 60 + 5)              # 09:59 published (with AAPL)
    b.on_am("AAPL", _am(M0 + 10, 31.0))
    b.on_am("AAPL", _am(M0 + 8, 66.0))                 # a correction of 09:58 arrives before the repair starts...
    built = _run_to(b, clock, (M0 + 11) * 60 + 5)      # ...10:00 carries it, then the repair starts (10:01:05)
    assert (M0 + 8, mf.KIND_REPLACE) in [(bl[0], bl[1]) for bl in built[0]["blocks"]]
    b.replace.setdefault(M0 + 8, {})["AAPL"] = (1.0, 1.0, 1.0, 1.0, 1.0)   # one more, already held when it started
    b.on_am("AAPL", _am(M0 + 11, 32.0))
    built = _run_to(b, clock, (M0 + 12) * 60 + 5)
    assert b.repair_job is not None and [bl[0] for bl in built[0]["blocks"]] == [M0 + 11]


# ── pacing (review of #4396): never a burst, a local refusal waits, a 429 backs off, the first failure stops ──────

def _market(n):
    """n symbols, each with one 1m bar in a 09:56 hole: a full-market answer set made on the fly."""
    syms = [f"S{i:05d}" for i in range(n)]
    return syms, [S0 + 6]


class _BucketVendor:
    """The vendor behind the REAL massive bucket: every read takes a token the way `_typed_get` does, and a refusal
    raises what it raises (ProviderRateLimited, no status)."""

    def __init__(self, syms, fail_at=None):
        from api.services import massive, provider_errors as pe
        self.massive, self.pe, self.syms = massive, pe, syms
        self.sheds = self.served = 0
        self.fail_at = fail_at
        import threading
        self.lock = threading.Lock()

    def _token(self):
        if not self.massive._take_token():
            with self.lock:
                self.sheds += 1
            raise self.pe.ProviderRateLimited("local Massive budget exhausted", vendor="massive")
        with self.lock:
            self.served += 1

    def get(self, path, params):
        self._token()
        if path == mfp.SNAPSHOT_PATH:
            return {"status": "OK", "count": len(self.syms), "tickers": [{"ticker": t} for t in self.syms]}
        t = path.split("/")[4]
        if self.fail_at is not None and t == self.syms[self.fail_at]:
            return {"status": "DELAYED", "resultsCount": 0}
        m = M0 + 6
        return {"status": "OK", "resultsCount": 1,
                "results": [{"t": m * 60000, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.25, "v": 300}]}

    def get_next(self, url):
        raise AssertionError("one page each")


def _job(seqs, syms=()):
    return {"day": DAYI, "seqs": seqs, "epochs": {s: 43 for s in seqs}, "originals": {}, "symbols": list(syms)}


class _VClock:
    """Virtual time for the bucket AND the pacer: a sleep moves it on (a thread never moves it back)."""

    def __init__(self):
        import threading
        self.t, self.lock, self.mine = 1000.0, threading.Lock(), threading.local()

    def now(self):
        with self.lock:
            self.mine.seen = self.t
            return self.t

    def sleep(self, d):
        # until (the time this thread last read) + d: the pacer's own target, whatever other threads did meanwhile
        with self.lock:
            self.t = max(self.t, getattr(self.mine, "seen", self.t) + max(0.0, d))


def test_p1_a_full_market_repair_through_the_real_bucket_is_paced_and_never_starved(monkeypatch):
    """12,000 symbols through the REAL `massive._take_token` at the child's setting (the bucket a tenth above the pace,
    never starting full), at the production RTH pace, on virtual time. Paced, the bucket refuses (almost) nothing,
    every symbol is proven, and the reads take what the pace says: 12,001 reads at 600/min, 20 minutes. (Unpaced, 8
    workers emptied a full bucket in ~20 s and every later symbol was refused at once: review of #4396.)"""
    import types
    from api.services import massive
    vc = _VClock()
    rate = mfp.REPAIR_PER_MIN_RTH
    monkeypatch.setattr(massive, "time", types.SimpleNamespace(monotonic=vc.now))
    monkeypatch.setattr(massive, "_MASSIVE_RATE_LIMIT_PER_MIN", rate * 1.1)
    monkeypatch.setattr(massive, "_bucket_tokens", 1.0)
    monkeypatch.setattr(massive, "_bucket_updated", vc.now())
    syms, seqs = _market(12_000)
    v = _BucketVendor(syms)
    t0 = vc.now()
    res = mfp.build_repair(_job(seqs), get=v.get, get_next=v.get_next, to_vendor=lambda s: s, workers=4,
                           per_min=rate, clock=vc.now, sleep=vc.sleep)
    took = vc.now() - t0
    assert res["ok"], res["why"]
    assert res["rows"] == 12_000 and v.served == 12_001
    assert v.sheds <= 12, v.sheds                        # paced: the bucket (almost) never says no
    assert 12_000 / (rate / 60) * 0.99 <= took <= 12_001 / (rate / 60) * 1.01     # 20 minutes, never faster


def test_p2_a_local_refusal_waits_a_token_and_a_429_backs_off_1_4_10():
    from api.services import provider_errors as pe
    slept = []
    tries = {"n": 0}

    def shedding():
        tries["n"] += 1
        if tries["n"] <= 50:
            raise pe.ProviderRateLimited("local", vendor="massive")          # our bucket: never an attempt
        return ["ok"]

    assert mfp._read_proven(shedding, "X", sleep=slept.append, shed_wait=0.1) == ["ok"]
    assert slept == [0.1] * 50
    slept.clear()
    tries["n"] = 0

    def throttled():
        tries["n"] += 1
        raise pe.ProviderRateLimited("429", vendor="massive", status=429)

    with pytest.raises(mfp.RepairUnproven):
        mfp._read_proven(throttled, "X", sleep=slept.append, shed_wait=0.1)
    assert tries["n"] == 3 and slept == [1.0, 4.0]
    tries["n"] = 0
    with pytest.raises(mfp.RepairUnproven):            # a refused key is never asked again
        mfp._read_proven(lambda: (tries.__setitem__("n", tries["n"] + 1),
                                  (_ for _ in ()).throw(pe.ProviderAuthError("403", vendor="massive")))[1],
                         "X", sleep=slept.append, shed_wait=0.1)
    assert tries["n"] == 1


def test_p3_the_first_unproven_symbol_stops_the_repair(monkeypatch):
    from api.services import massive
    monkeypatch.setattr(massive, "_MASSIVE_RATE_LIMIT_PER_MIN", 1e9)
    monkeypatch.setattr(massive, "_bucket_tokens", 1e9)
    syms, seqs = _market(3_000)
    v = _BucketVendor(syms, fail_at=100)
    res = mfp.build_repair(_job(seqs), get=v.get, get_next=v.get_next, to_vendor=lambda s: s, workers=4,
                           per_min=6e6)
    assert res["ok"] is False and "S00100" in res["why"]
    assert v.served < 200, v.served                       # not 3,001 reads for a repair already lost


def test_p5_the_pace_is_the_regular_sessions_inside_it():
    at = lambda hh, mm, day=DAY: fx._unix(day, hh, mm) * 1000                 # noqa: E731
    assert mfp.repair_rate(at(10, 0)) == mfp.REPAIR_PER_MIN_RTH == 600.0
    assert mfp.repair_rate(at(15, 59)) == 600.0
    assert mfp.repair_rate(at(8, 0)) == mfp.REPAIR_PER_MIN == 1800.0
    assert mfp.repair_rate(at(16, 0)) == 1800.0 and mfp.repair_rate(at(11, 0, "2026-11-21")) == 1800.0


def test_p4_every_symbol_is_read_whatever_its_snapshot_says():
    """No snapshot field is a proof that a ticker did not print in the hole (review of #4396): an old `lastTrade.t`
    does not spare the read."""
    lo = (M0 + 6) * 60000
    snap = {"status": "OK", "count": 2, "tickers": [{"ticker": "OLD", "lastTrade": {"t": 1}, "min": {"t": 0}},
                                                   {"ticker": "NEW", "lastTrade": {"t": lo * 1_000_000}}]}
    vendor = Vendor({"OLD": [], "NEW": []})
    vendor.get = (lambda orig: (lambda p, q: snap if p == mfp.SNAPSHOT_PATH else orig(p, q)))(vendor.get)
    res = mfp.build_repair(_job([S0 + 6]), get=vendor.get, get_next=vendor.get_next, to_vendor=lambda s: s,
                           workers=1, per_min=6e6, sleep=_no_sleep)
    assert res["ok"] and sorted(p.split("/")[4] for p in vendor.asked if p != mfp.SNAPSHOT_PATH) == ["NEW", "OLD"]


# ── THE PATCHES (2026-12-21): the repair publishes each proven batch, member interest first ─────────────────────────

def _sync_repair_patching(vendor, calls=None):
    """A repair that hands every proven batch to `done` before its answer, as spawn_repair's waiter does."""
    def repair(job, done):
        if calls is not None:
            calls.append(job)
        done(mfp.build_repair(job, get=vendor.get, get_next=vendor.get_next, to_vendor=lambda s: s.replace("-", "."),
                              workers=2, per_min=6e6, sleep=_no_sleep, on_batch=done))
    return repair


def _patch(r2, job_id, k):
    import gzip
    return json.loads(gzip.decompress(r2.objects[f"live1m/{DAY}/patch-{job_id}-{k}.json"]))


def _patched_day(monkeypatch, vendor_answer=None, first=("QUIET",)):
    monkeypatch.setattr(mfp, "REPAIR_BATCHES", (1, 1))
    monkeypatch.setattr(mfp, "REPAIR_BATCH_MAX", 5)
    calls = []
    r2, clock, b, vendor = _restart_day(repair=False)
    b.repair = _sync_repair_patching(vendor, calls)
    b.interest = lambda: list(first)
    vendor.answer.update(vendor_answer or {})
    for k in (10, 11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    return r2, clock, b, vendor, calls


def test_r7_each_proven_batch_is_a_patch_member_interest_first_and_the_head_lists_them(monkeypatch):
    r2, clock, b, vendor, calls = _patched_day(monkeypatch)
    assert len(calls) == 1 and b.stats.get("repaired") == 1          # the full repair is unchanged
    job_id = calls[0]["id"]
    # the hole's NEVER-PUBLISHED minutes only (09:58 was published incomplete: only the whole frame replaces it)
    want_minutes = [[M0 + 6, M0 + 7]]
    assert b.patches == [{"id": job_id, "n": 3, "minutes": want_minutes}]
    p = [_patch(r2, job_id, k) for k in range(3)]
    # member interest first (QUIET: a member's chart holds it), then the rest (no snapshot volume here: by name)
    assert [x["symbols"] for x in p] == [["QUIET"], ["AAPL"], ["BRK-B"]]
    assert [x["k"] for x in p] == [0, 1, 2] and all(x["day"] == DAYI and x["minutes"] == want_minutes for x in p)
    # a proven symbol that did not trade in the hole: in the patch, with no row (proven empty, never "silence")
    assert p[0]["rows"] == {}
    assert p[1]["rows"] == {str(M0 + k): {"AAPL": list(mfp.server_minute_row(_vendor_minute(M0 + k, "AAPL", 10.0 + k)))}
                            for k in (6, 7)}
    assert p[2]["rows"] == {str(M0 + 6): {"BRK-B": list(mfp.server_minute_row(_vendor_minute(M0 + 6, "BRK.B", 400.0)))}}
    # the patch values are the repaired frame's, exactly
    t = {f["seq"]: f for f in _today(r2)["frames"]}
    for k in (6, 7):
        for sym, row in t[S0 + k]["blocks"][0]["rows"].items():
            got = next(x for x in p if sym in x["symbols"])["rows"][str(M0 + k)][sym]
            assert tuple(got) == tuple(row)
    # each patch is written before any head that names it, and never rewritten
    log = r2.log
    first_head_naming = min(i for i, k in enumerate(log) if k.endswith("head.json")
                            and i > log.index(f"live1m/{DAY}/patch-{job_id}-2.json"))
    assert all(log.index(f"live1m/{DAY}/patch-{job_id}-{k}.json") < first_head_naming for k in range(3))
    assert sum(1 for k in log if "/patch-" in k) == 3
    head = _head(r2)
    assert head["patches"] == [{"id": job_id, "n": 3, "minutes": want_minutes}] and head["patching"] is False


def test_r8_an_unproven_symbol_keeps_the_proven_batches_and_is_in_no_patch(monkeypatch):
    r2, clock, b, vendor, calls = _patched_day(monkeypatch, {"BRK.B": {"status": "DELAYED", "resultsCount": 0}})
    assert b.stats.get("repair_failed") == 1 and not b.stats.get("repaired")
    assert sorted(b.unproven) == [S0 + 6, S0 + 7, S0 + 8]               # the hole stays declared
    job_id = calls[0]["id"]
    assert b.patches[0]["n"] == 2
    syms = [_patch(r2, job_id, k)["symbols"] for k in range(2)]
    assert syms == [["QUIET"], ["AAPL"]] and f"live1m/{DAY}/patch-{job_id}-2.json" not in r2.objects


def test_r9_no_patch_for_a_hole_of_incomplete_frames_only(monkeypatch):
    monkeypatch.setattr(mfp, "REPAIR_BATCHES", (1,))
    r2, clock, b, vendor = _restart_day(repair=False)
    b.unproven = {S0 + 8}                                              # only the incomplete 09:58
    calls = []
    b.repair = _sync_repair_patching(vendor, calls)
    for k in (10, 11, 12):
        b.on_am("AAPL", _am(M0 + k - 1, 30.0 + k))
        _run_to(b, clock, (M0 + k) * 60 + 5)
    assert len(calls) == 1 and calls[0]["patch_minutes"] == [] and b.stats.get("repaired") == 1
    assert b.patches == [] and not any("/patch-" in k for k in r2.objects) and _head(r2)["patches"] == []


def test_r10_the_patches_stay_listed_across_a_restart(monkeypatch):
    r2, clock, b, vendor, calls = _patched_day(monkeypatch)
    listed = _head(r2)["patches"]
    clock["ms"] = (M0 + 14) * 60000 + 1000
    c = _pub(r2, clock, 44)
    c.on_am("AAPL", _am(M0 + 13, 40.0))
    _run_to(c, clock, (M0 + 14) * 60 + 5)
    assert _head(r2)["patches"] == listed
    for bad in ([{"id": "x", "n": 1, "minutes": [[1, 2]]}], [{"id": 1, "n": -1, "minutes": [[1, 2]]}],
                [{"id": 1, "n": 1, "minutes": [[2, 1]]}], "all", [{"id": 1, "n": 1, "minutes": []}]):
        assert mfp._valid_patches(bad) == []


def test_r11_the_order_is_member_interest_then_dollar_volume():
    snap = {"tickers": [{"ticker": "AAA", "day": {"v": 10, "c": 1.0}}, {"ticker": "BBB", "day": {"v": 5, "c": 100.0}},
                        {"ticker": "CCC", "day": {"v": 0, "c": 0}, "prevDay": {"v": 100, "c": 2.0}},
                        {"ticker": "BRK.B", "day": {"v": 1, "c": 1.0}}]}
    universe = {"AAA": "AAA", "BBB": "BBB", "CCC": "CCC", "BRK-B": "BRK.B", "ZZZ": "ZZZ"}
    got = [s for s, _ in mfp.repair_order(universe, snap, ["ZZZ", "BRK.B", "NOPE", "ZZZ"])]
    assert got == ["ZZZ", "BRK-B", "BBB", "CCC", "AAA"]
    assert [len(x) for x in mfp.repair_batches(list(range(2600)))] == [100, 200, 400, 800, 1000, 100]


def test_r12_a_batch_that_is_not_its_repairs_is_never_written(monkeypatch):
    r2, clock, b, vendor, calls = _patched_day(monkeypatch)
    job_id, minute = calls[0]["id"], M0 + 6
    n0 = b.patches[0]["n"]
    good = {"batch": 9, "id": job_id, "day": DAYI, "symbols": ["X"], "rows": {minute: {"X": (1.0, 1.0, 1.0, 1.0, 1.0)}}}
    for bad in ({**good, "id": job_id + 1}, {**good, "day": DAYI + 1},
                {**good, "rows": {M0 + 8: {"X": (1.0, 1.0, 1.0, 1.0, 1.0)}}},      # an INCOMPLETE minute: never patched
                {**good, "rows": {minute: {"Y": (1.0, 1.0, 1.0, 1.0, 1.0)}}},      # a row of a symbol not proven
                {**good, "rows": {minute: {"X": (1.0, 1.0, 1.0, 1.0)}}}):
        b._repair_done(bad)
    assert b._publish_patches() == 0 and b.stats["patches_dropped"] == 5 and b.patches[0]["n"] == n0
    b._repair_done(good)
    assert b._publish_patches() == 1 and b.patches[0]["n"] == n0 + 1


def test_r13_a_hole_longer_than_patch_minutes_max_is_not_patched_the_whole_repair_covers_it(monkeypatch):
    """(review of #5720) A patch's size grows with the hole: a hole of more never-published minutes than
    PATCH_MINUTES_MAX gets no patches at all (no patch written, none listed); the whole repair is unchanged."""
    assert mfp.PATCH_MINUTES_MAX == 3
    monkeypatch.setattr(mfp, "PATCH_MINUTES_MAX", 1)                    # this day's hole has 2 never-published minutes
    r2, clock, b, vendor, calls = _patched_day(monkeypatch)
    assert len(calls) == 1 and calls[0]["patch_minutes"] == [] and b.stats.get("repaired") == 1
    assert b.stats.get("patch_skipped_long_hole") == 1
    assert b.patches == [] and not any("/patch-" in k for k in r2.objects) and _head(r2)["patches"] == []
    # CONTROL: at the hole's own length it is patched
    monkeypatch.setattr(mfp, "PATCH_MINUTES_MAX", 2)
    r2, clock, b, vendor, calls = _patched_day(monkeypatch)
    assert calls[0]["patch_minutes"] == [M0 + 6, M0 + 7] and b.patches[0]["n"] == 3


# ── A BURST THAT NEVER CAME (minute_frame_publisher.py header, 2026-12-21) goes down the same road ────────────────

def _never_came_day(monkeypatch, holes=(6,), vendor_answer=None, **kw):
    """One publisher, the day from 04:00, 09:50 on published with AAPL; NOTHING comes for 09:50 + k, k in `holes`
    (regular-session minutes: `busy_rows` 1). Runs through 09:50 + max(holes) at its bound. Returns
    (r2, clock, pub, vendor, calls)."""
    monkeypatch.setattr(mfp, "REPAIR_BATCHES", (1, 1))
    monkeypatch.setattr(mfp, "REPAIR_BATCH_MAX", 5)
    r2, clock, calls = R2(), {"ms": 0}, []
    bars = {"AAPL": [_vendor_minute(M0 + k, "AAPL", 10.0 + k) for k in range(40)],
            "BRK.B": [_vendor_minute(M0 + 6, "BRK.B", 400.0)],       # only the vendor knows it traded at 09:56
            "QUIET": []}
    vendor = Vendor(bars)
    vendor.answer.update(vendor_answer or {})
    a = _pub(r2, clock, 42, repair=_sync_repair_patching(vendor, calls), busy_rows=1, grace_max_s=15, early_s=0,
             interest=lambda: ["QUIET"], **kw)
    m4 = fx._unix(DAY, 4, 0) // 60
    m930 = fx._unix(DAY, 9, 30) // 60
    clock["ms"] = (m4 + 1) * 60000
    a.on_am("AAPL", _am(m4, 9.0))
    for t in range((m4 + 1) * 60 + 5, m930 * 60 + 5, 50 * 60):      # the pre-market: empty frames
        _run_to(a, clock, t)
    _run_to(a, clock, m930 * 60 + 5)
    for m in range(m930, M0):                                      # the regular session: every minute has its bar
        clock["ms"] = (m + 1) * 60000
        a.on_am("AAPL", _am(m, 9.5))
        _run_to(a, clock, (m + 1) * 60 + 5)
    assert a.unproven == set() and a.stats["burst_missing"] == 0     # NON-VACUITY: the day is whole through 09:49
    for k in range(max(holes) + 1):
        if k not in holes:
            clock["ms"] = (M0 + k + 1) * 60000
            a.on_am("AAPL", _am(M0 + k, 10.0 + k))
            _run_to(a, clock, (M0 + k + 1) * 60 + 5)
        else:
            _run_to(a, clock, (M0 + k + 1) * 60 + 5)
            _run_to(a, clock, (M0 + k + 1) * 60 + 15)
    return r2, clock, a, vendor, calls


def _go_on(a, clock, ks):
    for k in ks:
        clock["ms"] = (M0 + k + 1) * 60000
        a.on_am("AAPL", _am(M0 + k, 10.0 + k))
        _run_to(a, clock, (M0 + k + 1) * 60 + 5)


def test_n1_a_burst_that_never_came_is_a_hole_the_repair_patches_and_proves(monkeypatch):
    """(12-18: the closing minute's bars never came, and its frame said COMPLETE with zero rows.) No frame is
    published for the minute; it is unproven; the repair reads the vendor's 1m for it, PATCHES it (a never-published
    minute: members' symbols first), and puts the vendor's rows into today.bin. The chain is whole again."""
    r2, clock, a, vendor, calls = _never_came_day(monkeypatch)
    assert f"live1m/{DAY}/0956.bin" not in r2.objects and a.unproven == {S0 + 6} and a.stats["burst_missing"] == 1
    _go_on(a, clock, (7,))
    f = mf.decode_frame(r2.objects[f"live1m/{DAY}/0957.bin"])
    assert f["prev_seq"] == S0 + 5 and f["flags"] & mf.FLAG_INCOMPLETE == 0     # links past the hole
    assert _head(r2)["unproven"] == [[S0 + 6, S0 + 6]] and calls == []          # not settled yet
    _go_on(a, clock, (8, 9, 10))
    assert len(calls) == 1 and calls[0]["seqs"] == [S0 + 6] and calls[0]["patch_minutes"] == [M0 + 6]
    job_id = calls[0]["id"]
    assert a.patches == [{"id": job_id, "n": 3, "minutes": [[M0 + 6, M0 + 6]]}]
    p = [_patch(r2, job_id, k) for k in range(3)]
    assert [x["symbols"] for x in p] == [["QUIET"], ["AAPL"], ["BRK-B"]]                # member interest first
    assert p[1]["rows"] == {str(M0 + 6): {"AAPL": list(mfp.server_minute_row(_vendor_minute(M0 + 6, "AAPL", 16.0)))}}
    assert a.stats.get("repaired") == 1 and a.unproven == set()
    t = _today(r2)
    seqs = [f["seq"] for f in t["frames"]]
    assert seqs == list(range(0, S0 + 10)) and [f["prev_seq"] for f in t["frames"]] == [mf.NO_SEQ] + seqs[:-1]   # (rolled with 09:59)
    hole = {f["seq"]: f for f in t["frames"]}[S0 + 6]
    assert hole["flags"] & mf.FLAG_INCOMPLETE == 0
    assert hole["blocks"][0] == {"minute": M0 + 6, "kind": mf.KIND_ONTIME, "rows": {
        "AAPL": mfp.server_minute_row(_vendor_minute(M0 + 6, "AAPL", 16.0)),
        "BRK-B": mfp.server_minute_row(_vendor_minute(M0 + 6, "BRK.B", 400.0))}}
    head = _head(r2)
    assert head["unproven"] == [] and head["repaired_at_ms"] == a.repaired_at_ms
    assert f"live1m/{DAY}/0956.bin" not in r2.objects              # the minute file is still never written
    assert (a.repair_attempts, a.repair_attempts_burst) == (0, 1)  # its own budget


def test_n2_a_burst_that_never_came_has_its_own_repair_budget(monkeypatch):
    """REPAIR_MAX_PER_DAY (6) counts every start: seven separated burst-missing minutes would have left the rest
    unrepaired. A start for one no repair has tried yet is counted against MINUTE_FRAMES_REPAIR_MAX_BURST_PER_DAY."""
    monkeypatch.setattr(mfp, "REPAIR_MAX_PER_DAY", 0)              # the general budget is spent
    r2, clock, a, vendor, calls = _never_came_day(monkeypatch)
    _go_on(a, clock, (7, 8, 9, 10))
    assert len(calls) == 1 and a.stats.get("repaired") == 1 and a.unproven == set()
    # a SECOND, separate one, after the retry spacing: its own start again
    _go_on(a, clock, (11, 12, 13))
    _run_to(a, clock, (M0 + 15) * 60 + 5)
    _run_to(a, clock, (M0 + 15) * 60 + 15)
    assert a.unproven == {S0 + 14} and a.stats["burst_missing"] == 2
    _go_on(a, clock, (15, 16, 17, 18))
    assert len(calls) == 2 and calls[1]["seqs"] == [S0 + 14] and a.unproven == set()
    assert (a.repair_attempts, a.repair_attempts_burst) == (0, 2)
    # ...bounded by its own number
    r2, clock, a, vendor, calls = _never_came_day(monkeypatch, repair_max_burst=0)
    _go_on(a, clock, (7, 8, 9, 10))
    assert calls == [] and a.unproven == {S0 + 6}


def test_n3_a_retry_of_a_failed_burst_repair_is_the_general_budgets(monkeypatch):
    bad = {"BRK.B": {"status": "DELAYED", "resultsCount": 0}}
    for general, starts in ((0, 1), (6, 2)):
        monkeypatch.setattr(mfp, "REPAIR_MAX_PER_DAY", general)
        r2, clock, a, vendor, calls = _never_came_day(monkeypatch, vendor_answer=bad)
        _go_on(a, clock, range(7, 16))                             # 09:57 .. 10:05: past the retry spacing (300 s)
        assert a.stats.get("repair_failed") == starts and len(calls) == starts, general
        assert a.unproven == {S0 + 6}, general                     # the hole stays declared
        assert (a.repair_attempts, a.repair_attempts_burst) == (starts - 1, 1), general


def test_n4_a_stall_longer_than_patch_minutes_max_is_proved_by_the_whole_repair_alone(monkeypatch):
    """(a market-wide halt reads the same: every minute of it a hole, then PROVEN by the repair.)"""
    r2, clock, a, vendor, calls = _never_came_day(monkeypatch, holes=(6, 7, 8, 9))
    assert a.unproven == {S0 + 6, S0 + 7, S0 + 8, S0 + 9} and a.stats["burst_missing"] == 4
    assert a.stats["frames_held"] == 1                             # only the first was held to its bound
    _go_on(a, clock, (10, 11, 12, 13))
    assert len(calls) == 1 and calls[0]["seqs"] == [S0 + 6, S0 + 7, S0 + 8, S0 + 9] and calls[0]["patch_minutes"] == []
    assert a.stats.get("repaired") == 1 and a.unproven == set() and a.repair_attempts_burst == 1
    seqs = [f["seq"] for f in _today(r2)["frames"]]
    assert seqs == list(range(0, seqs[-1] + 1)) and seqs[-1] >= S0 + 9
