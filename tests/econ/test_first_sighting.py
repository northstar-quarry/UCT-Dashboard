"""A period our own checks refused is placed where the refused payload first carried it (`ingest.place_first_sightings`).

2026-12-24, production: the quarter point of 2026-12-10 came with the New York Fed's file at its scheduled minute
(12-11 09:00 ET) and was quarantined by the 12-sigma rule until that rule was fixed on 12-24. Accepted then, all ten days
were 'detected' on 12-24: the chart put the move two weeks late. The refused files are archived, so the sighting is READ.

The real adapter, the real registry entry, the real calendar and a real store; only the HTTP answers are made up.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services.econ import calendar as cal, ingest, registry, store as st, validate as va
from api.services.econ.adapters.base import SeriesSpec
from api.services.econ.adapters.nyfed import NyFedAdapter
from api.services.econ.http import Response

ET = ZoneInfo("America/New_York")
SYMS = ("USEFFR", "USFEDFUNDSU", "USFEDFUNDSL")
RAISED = {"USEFFR": 4.14, "USFEDFUNDSU": 4.25, "USFEDFUNDSL": 4.0}


def at(d: date, hh=9, mm=0) -> int:
    return int(datetime(d.year, d.month, d.day, hh, mm, tzinfo=ET).timestamp())


def days(first: date, last: date) -> list[date]:
    d, out = first, []
    while d <= last:
        if d.weekday() < 5 and d not in (date(2026, 11, 26), date(2026, 12, 25)):
            out.append(d)
        d += timedelta(days=1)
    return out


def doc(ds, **over) -> bytes:
    rows = []
    for d in ds:
        # one earlier quarter point in the last 240 days, as in production: a move of 0.25 is then 15.5 sigma
        up = 0.25 if d >= date(2026, 12, 10) or d < date(2026, 3, 19) else 0.0
        rows.append({"effectiveDate": d.isoformat(), "type": "EFFR", "percentRate": round(3.89 + up, 2),
                     "targetRateFrom": 3.75 + up, "targetRateTo": 4.0 + up,
                     "revisionIndicator": "", **over.get(d.isoformat(), {})})
    return json.dumps({"refRates": rows[::-1]}).encode()


class Http:
    body = b""

    def get(self, url, params=None, headers=None, conditional_key=None, defer_validators=True):
        return Response(status=200, headers={"content-type": "application/json"}, content=self.body, url_redacted="nyfed")

    def commit_validators(self, *a):
        return None


HIST = days(date(2026, 1, 2), date(2026, 12, 9))
LATE = days(date(2026, 12, 10), date(2026, 12, 22))           # the days that were refused, one poll a day
LANDED = at(date(2026, 12, 24), 8, 58)


@pytest.fixture
def s(tmp_path, monkeypatch):
    monkeypatch.setenv("ECON_ARCHIVE", "local")
    monkeypatch.setenv("ECON_ARCHIVE_DIR", str(tmp_path / "arch"))
    db = st.connect(str(tmp_path / "econ.db"))
    cal.refresh(db, at(date(2026, 12, 11)), feeds=False)
    yield db
    db.close()


def entries():
    return [registry.get(x) for x in SYMS]


def poll(s, now, ds, mode="latest", **over):
    h = Http()
    h.body = doc(ds, **over)
    cal.refresh(s, now, feeds=False)
    out = ingest.run_fetch(s, entries(), mode, now, h, NyFedAdapter(), entries=entries(), publish=False)
    assert out.ok, out.error
    return out


def next_day(d: date) -> date:
    d += timedelta(days=1)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def refused_for_two_weeks(s, monkeypatch, **over):
    """History, then a daily poll at the scheduled minute under the rule of before 12-24 (no declared step): refused."""
    poll(s, at(date(2026, 12, 10), 9, 1), HIST, mode="history")
    with monkeypatch.context() as m:
        m.setattr(va, "step_limit", lambda spec: 0.0)
        for i, d in enumerate(LATE):
            out = poll(s, at(next_day(d)) + 5, (HIST + LATE[:i + 1])[-10:], **over)
            assert {out.series[x].status for x in SYMS} == {"rejected"}


def firsts(s, sym="USEFFR") -> dict:
    return {r.period_start: (r.first_available_at, r.value) for r in s.latest_rows(sym, start="2026-12-10")}


def test_the_days_we_refused_stand_where_their_file_first_came_in(s, monkeypatch):
    refused_for_two_weeks(s, monkeypatch)
    poll(s, LANDED, (HIST + LATE)[-12:])
    for sym in SYMS:
        assert firsts(s, sym) == {d.isoformat(): (at(next_day(d)), RAISED[sym]) for d in LATE}, sym
    # as-of 12-15: what was public then, not the rate of before
    asof = {r.period_start: r.value for r in s.latest_rows("USEFFR", start="2026-12-09", asof=at(date(2026, 12, 15), 12))}
    assert asof == {"2026-12-09": asof["2026-12-09"], "2026-12-10": 4.14, "2026-12-11": 4.14, "2026-12-14": 4.14}
    # append-only: the late vintage stays, and is the latest one
    v = [o for o in s.vintages("USEFFR") if o.period_start == "2026-12-10"]
    assert sorted(o.available_at for o in v) == [at(date(2026, 12, 11)), LANDED] and {o.value for o in v} == {4.14}


def test_the_boot_places_what_an_earlier_version_stored_late_once(s, monkeypatch):
    refused_for_two_weeks(s, monkeypatch)
    with monkeypatch.context() as m:
        m.setattr(ingest, "place_first_sightings", lambda *a: 0)             # the version of 12-24 13:58Z
        poll(s, LANDED, (HIST + LATE)[-12:])
    assert set(firsts(s).values()) == {(LANDED, 4.14)}
    published = []
    kw = dict(entries=entries(), publisher=lambda store, sym, now=None: published.append(sym))
    assert ingest.place_all_first_sightings(s, LANDED + 60, lambda name: NyFedAdapter(), **kw) == dict.fromkeys(SYMS, len(LATE))
    assert firsts(s)["2026-12-10"] == (at(date(2026, 12, 11)), 4.14) and sorted(published) == sorted(SYMS)
    n = len(s.vintages("USEFFR"))
    assert ingest.place_all_first_sightings(s, LANDED + 120, lambda name: NyFedAdapter(), **kw) == {}
    assert len(s.vintages("USEFFR")) == n


def test_a_refused_file_with_another_value_or_no_file_proves_nothing(s, monkeypatch, tmp_path):
    # every refused file said 4.99 for 12-10: that is not the figure that was accepted
    refused_for_two_weeks(s, monkeypatch, **{"2026-12-10": {"percentRate": 4.99}})
    for f in (tmp_path / "arch" / "nyfed").glob("*.bin"):                    # and the files that first carried 12-16 are gone
        if b'"2026-12-16"' in f.read_bytes():
            f.unlink()
    poll(s, LANDED, (HIST + LATE)[-12:])
    got = firsts(s)
    assert got["2026-12-10"] == (LANDED, 4.14)                               # stays where it was accepted
    assert got["2026-12-11"][0] == at(date(2026, 12, 14))
    assert {got[d.isoformat()][0] for d in LATE if d >= date(2026, 12, 16)} == {LANDED}


def test_a_late_period_that_was_never_refused_is_left(s):
    poll(s, at(date(2026, 12, 10), 9, 1), HIST, mode="history")
    poll(s, LANDED, (HIST + LATE)[-12:])                                     # the service was down for two weeks
    assert {a for a, _ in firsts(s).values()} == {LANDED}


def test_a_row_stored_long_ago_is_not_looked_at_again(s, monkeypatch):
    refused_for_two_weeks(s, monkeypatch)
    with monkeypatch.context() as m:
        m.setattr(ingest, "place_first_sightings", lambda *a: 0)
        poll(s, LANDED, (HIST + LATE)[-12:])
    ad = NyFedAdapter()
    spec = SeriesSpec(registry.get("USEFFR"))
    assert ingest.place_first_sightings(s, spec, ad, LANDED + (ingest.LATE_ROW_DAYS + 1) * 86400) == 0
    assert ingest.place_first_sightings(s, spec, ad, LANDED + (ingest.LATE_ROW_DAYS - 1) * 86400) == len(LATE)


def test_an_archive_ref_never_leaves_the_archive(tmp_path, monkeypatch):
    monkeypatch.setenv("ECON_ARCHIVE_DIR", str(tmp_path / "arch"))
    (tmp_path / "arch").mkdir()
    (tmp_path / "secret").write_bytes(b"x")
    (tmp_path / "arch" / "a.bin").write_bytes(b"y")
    assert ingest._archived("local:a.bin") == b"y"
    assert [ingest._archived(r) for r in ("local:../secret", "r2:a.bin", None, "local:gone.bin")] == [None] * 4


def test_the_boot_of_the_service_runs_it():
    import inspect
    from api.services.econ import service
    src = inspect.getsource(service.EconService.boot)
    assert src.index("republish_pending") < src.index("place_all_first_sightings") < src.index("_refresh_states")
    assert SeriesSpec(registry.get("USEFFR")).adapter == "nyfed"


def test_a_kept_file_answers_every_request_the_real_client_can_make():
    """2026-12-24, production: the Labor Department's adapter asks by POST, the kept file only knew GET, so 65 refused files
    'did not parse' and three periods of USPPIFDNSA and USIMPPRICE stayed on the day they were let through."""
    import inspect
    from api.services.econ.http import HttpClient
    kept = ingest._KeptPayload(b"{}")
    asks = [n for n, f in vars(HttpClient).items() if inspect.isfunction(f) and not n.startswith("_") and "url" in inspect.signature(f).parameters]
    assert {"get", "post_json", "post_form"} <= set(asks)
    for n in asks:
        want = list(inspect.signature(getattr(HttpClient, n)).parameters)[1:]
        assert list(inspect.signature(getattr(kept, n)).parameters) == want, n
        assert getattr(kept, n)(*(["https://x"] + [{}] * (len(want) - 1))).content == b"{}", n


def test_the_labor_departments_kept_file_is_read_again():
    from api.services.econ.adapters.bls import BlsAdapter, series_id_of
    spec = SeriesSpec(registry.get("USIMPPRICE"))
    rows = [{"year": "2026", "period": "M10", "periodName": "October", "value": "153.8", "footnotes": [{}]},
            {"year": "2026", "period": "M09", "periodName": "September", "value": "152.2", "footnotes": [{}]}]
    body = json.dumps({"status": "REQUEST_SUCCEEDED", "responseTime": 1, "message": [],
                       "Results": {"series": [{"seriesID": series_id_of(spec), "data": rows}]}}).encode()
    got = BlsAdapter(clock=lambda: LANDED).fetch([spec], mode="latest", http=ingest._KeptPayload(body))
    assert {o.period_start: o.value for r in got for o in r.observations} == {"2026-10-01": 153.8, "2026-09-01": 152.2}


def test_files_that_do_not_parse_are_one_log_line(s, monkeypatch, tmp_path, caplog):
    refused_for_two_weeks(s, monkeypatch)
    for f in (tmp_path / "arch" / "nyfed").glob("*.bin"):
        f.write_bytes(b"<html>")
    with caplog.at_level("INFO", logger=ingest.log.name):
        poll(s, LANDED, (HIST + LATE)[-12:])
    lines = [r.getMessage() for r in caplog.records if "do not parse" in r.getMessage()]
    assert len(lines) == len(SYMS) and all(f"{len(LATE)} archived payload(s)" in x for x in lines), lines
    assert {a for a, _ in firsts(s).values()} == {LANDED}
