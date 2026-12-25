import calendar
import datetime

import pytest

from api.services.econ import store as st
from api.services.econ import validate as va
from api.services.econ.model import FetchResult, RawObs

NOW = 1_790_000_000          # 2026-09-21
T0 = 1_700_000_000


@pytest.fixture
def s(tmp_path):
    db = st.connect(str(tmp_path / "econ.db"))
    yield db
    db.close()


def spec(sym="USCPI", freq="M", rev="seasonal_factor_revision", anchor="", **kw):
    d = {"symbol": sym, "frequency": freq, "week_anchor": anchor, "revision": {"type": rev},
         "units": {"raw": "Index", "display": "Index", "fmt": "num1", "scale": 1}}
    d.update(kw)
    return d


def mon(y, m):
    return f"{y:04d}-{m:02d}-01", f"{y:04d}-{m:02d}-{calendar.monthrange(y, m)[1]:02d}"


def series(n=36, y0=2023, base=300.0, step=0.5, sym="USCPI"):
    out, y, m = [], y0, 1
    for i in range(n):
        ps, pe = mon(y, m)
        out.append(RawObs(sym, ps, pe, base + i * step + (0.05 if i % 2 else -0.05)))
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def fr(obs):
    return FetchResult(adapter="bls", request_key="bls:test", observations=list(obs))


def store_obs(s, obs, sym="USCPI"):
    r = s.upsert_release("seed", None, "backfill", None, None)
    s.write_observations(sym, r, [(o.period_start, o.period_end, o.value, o.flag, T0, "rule", "L", None, None)
                                  for o in obs])


def test_clean_payload_accepted(s):
    obs = series()
    acc, reasons = va.validate_fetch(spec(), fr(obs), s, now=NOW, mode="history")
    assert reasons == [] and len(acc) == 36
    store_obs(s, obs)
    nxt = obs + [RawObs("USCPI", *mon(2026, 1), obs[-1].value + 0.4)]
    acc, reasons = va.validate_fetch(spec(), fr(nxt), s, now=NOW, mode="history")
    assert reasons == [] and len(acc) == 37


def test_malformed_period_rejected(s):
    bad = [RawObs("USCPI", "2026-8-01", "2026-08-31", 1.0)]
    acc, reasons = va.validate_fetch(spec(), fr(bad), s, now=NOW)
    assert acc == [] and reasons[0].startswith("schema:")
    for o in (RawObs("USCPI", "2026-08-02", "2026-08-31", 1.0),          # off-grid month
              RawObs("USCPI", "2026-08-01", "2026-07-31", 1.0)):         # end < start
        assert va.validate_fetch(spec(), fr([o]), s, now=NOW)[1]
    q = spec(freq="Q")
    assert va.validate_fetch(q, fr([RawObs("USCPI", "2026-02-01", "2026-04-30", 1.0)]), s, now=NOW)[1]
    assert not va.validate_fetch(q, fr([RawObs("USCPI", "2026-04-01", "2026-06-30", 1.0)]), s, now=NOW)[1]


def test_weekly_anchor_and_daily_weekend(s):
    w = spec(freq="W", anchor="SAT", rev="minor_routine")
    ok = RawObs("USCPI", "2026-09-13", "2026-09-19", 1.0)
    bad = RawObs("USCPI", "2026-09-12", "2026-09-18", 1.0)
    assert va.validate_fetch(w, fr([ok]), s, now=NOW)[1] == []
    assert "not a SAT" in va.validate_fetch(w, fr([bad]), s, now=NOW)[1][0]
    d = spec(freq="D", rev="none")
    assert va.validate_fetch(d, fr([RawObs("USCPI", "2026-09-07", "2026-09-07", 4.0)]), s, now=NOW)[1] == []  # Labor Day ok
    assert "weekend" in va.validate_fetch(d, fr([RawObs("USCPI", "2026-09-12", "2026-09-12", 4.0)]), s, now=NOW)[1][0]
    d2 = spec(freq="D", rev="none", validation={"allow_weekend": True})
    assert va.validate_fetch(d2, fr([RawObs("USCPI", "2026-09-12", "2026-09-12", 4.0)]), s, now=NOW)[1] == []


def test_nan_and_non_numeric_rejected(s):
    for v in (float("nan"), float("inf"), "3.1", True):
        acc, reasons = va.validate_fetch(spec(), fr([RawObs("USCPI", *mon(2026, 1), v)]), s, now=NOW)
        assert acc == [] and reasons[0].startswith("numeric:"), v
    # explicit NA is allowed
    assert va.validate_fetch(spec(), fr([RawObs("USCPI", *mon(2026, 1), None)]), s, now=NOW)[1] == []


def test_duplicate_conflicting_period_rejects_payload(s):
    obs = [RawObs("USCPI", *mon(2026, 1), 1.0), RawObs("USCPI", *mon(2026, 2), 2.0),
           RawObs("USCPI", *mon(2026, 1), 1.5)]
    acc, reasons = va.validate_fetch(spec(), fr(obs), s, now=NOW)
    assert acc == [] and reasons[0].startswith("duplicate:")
    same = [RawObs("USCPI", *mon(2026, 1), 1.0), RawObs("USCPI", *mon(2026, 1), 1.0)]
    acc, reasons = va.validate_fetch(spec(), fr(same), s, now=NOW)
    assert reasons == [] and len(acc) == 1


def test_identity(s):
    obs = [RawObs("USCPI", *mon(2026, 1), 1.0), RawObs("USPPI", *mon(2026, 1), 1.0)]
    assert va.validate_fetch(spec(), fr(obs), s, now=NOW)[1][0].startswith("identity:")
    acc, reasons = va.validate_fetch(spec(), fr(obs), s, now=NOW, requested_ids=["USCPI", "USPPI"])
    assert reasons == [] and [o.series_id for o in acc] == ["USCPI"]


def test_scale_slip_million_vs_billion(s):
    lvl = spec(sym="USRETAIL", rev="annual_benchmark")
    hist = [RawObs("USRETAIL", o.period_start, o.period_end, 700_000.0 + i * 500) for i, o in enumerate(series())]
    store_obs(s, hist, "USRETAIL")
    slip = [RawObs("USRETAIL", *mon(2026, 1), 701.0)]            # $bn where $M was expected
    acc, reasons = va.validate_fetch(lvl, fr(slip), s, now=NOW)
    assert acc == [] and reasons[0].startswith("scale:")
    assert "701" not in reasons[0]                                # never echoes payload values
    fine = [RawObs("USRETAIL", *mon(2026, 1), 718_000.0)]
    assert va.validate_fetch(lvl, fr(fine), s, now=NOW)[1] == []


def test_history_mutation_outside_window_none_series(s):
    none = spec(sym="USCPINSA", rev="none")
    hist = [RawObs("USCPINSA", o.period_start, o.period_end, o.value) for o in series()]
    store_obs(s, hist, "USCPINSA")
    mutated = list(hist)
    mutated[5] = RawObs("USCPINSA", hist[5].period_start, hist[5].period_end, hist[5].value + 0.1)
    # revision.type none: the agency says it never revises, so the change is HELD on its own -- never written,
    # but it no longer refuses the other 35 periods (it used to block the whole payload)
    a = va.assess_fetch(none, fr(mutated), s, now=NOW, mode="history")
    assert a.reasons == [] and list(a.held) == [hist[5].period_start] and a.landed == []
    assert len(a.accepted) == 35 and hist[5].period_start not in {o.period_start for o in a.accepted}
    assert a.events(none)[0][0] == "quarantine" and a.events(none)[0][1][0].startswith("revision:")
    # even the newest period is outside a 0-period window
    last = list(hist)
    last[-1] = RawObs("USCPINSA", hist[-1].period_start, hist[-1].period_end, hist[-1].value + 0.1)
    assert list(va.assess_fetch(none, fr(last), s, now=NOW).held) == [hist[-1].period_start]
    # minor_routine: last 3 periods are inside the window, the 4th is not -- and a revision-sized change there
    # LANDS (a vintage), flagged by a warn event, instead of refusing the payload
    mr = spec(sym="USCPINSA", rev="minor_routine")
    ok = list(hist)
    ok[-3] = RawObs("USCPINSA", hist[-3].period_start, hist[-3].period_end, hist[-3].value + 0.1)
    a = va.assess_fetch(mr, fr(ok), s, now=NOW)
    assert a.reasons == [] and a.landed == [] and a.held == {}
    bad = list(hist)
    bad[-4] = RawObs("USCPINSA", hist[-4].period_start, hist[-4].period_end, hist[-4].value + 0.1)
    a = va.assess_fetch(mr, fr(bad), s, now=NOW)
    assert a.reasons == [] and a.landed == [hist[-4].period_start] and len(a.accepted) == 36
    assert [e[0] for e in a.events(mr)] == ["warn"]
    # a registry window override moves the boundary: 4 periods admits the 4th back as in-window
    assert va.assess_fetch(spec(sym="USCPINSA", rev="minor_routine", revision={"type": "minor_routine",
                                                                              "window_periods": 4}),
                           fr(bad), s, now=NOW).landed == []
    # seasonal-factor revision reaches back 5 years; comprehensive is unlimited
    assert va.validate_fetch(spec(sym="USCPINSA"), fr(mutated), s, now=NOW)[1] == []
    assert va.validate_fetch(spec(sym="USCPINSA", rev="comprehensive"), fr(mutated), s, now=NOW)[1] == []
    assert va.validate_fetch(spec(sym="USCPINSA", rev="???"), fr(hist), s, now=NOW)[1][0].startswith("mutation:")


def test_partial_tail_drop(s):
    hist = series()
    store_obs(s, hist)
    acc, reasons = va.validate_fetch(spec(), fr(hist[:-2]), s, now=NOW, mode="history")
    assert acc == [] and reasons[0].startswith("partial:") and "2 stored period" in reasons[0]
    # a bounded history window only has to cover its own range
    assert va.validate_fetch(spec(), fr(hist[:-2]), s, now=NOW, mode="history",
                             end=hist[-3].period_start)[1] == []
    # 'latest' fetches are not held to the full history
    assert va.validate_fetch(spec(), fr(hist[-2:]), s, now=NOW, mode="latest")[1] == []


def test_future_period_rejected(s):
    acc, reasons = va.validate_fetch(spec(), fr([RawObs("USCPI", *mon(2026, 12), 1.0)]), s, now=NOW)
    assert acc == [] and reasons[0].startswith("ordering:")
    d = spec(freq="D", rev="none")
    tomorrow_ok = RawObs("USCPI", "2026-09-21", "2026-09-21", 1.0)
    assert va.validate_fetch(d, fr([tomorrow_ok]), s, now=NOW)[1] == []
    far = RawObs("USCPI", "2026-09-01", "2026-09-30", 1.0)       # month still running
    assert va.validate_fetch(spec(), fr([far]), s, now=NOW)[1][0].startswith("ordering:")


def test_plausibility_quarantine(s):
    hist = series()
    store_obs(s, hist)
    spike = hist + [RawObs("USCPI", *mon(2026, 1), hist[-1].value + 40.0)]
    acc, reasons = va.validate_fetch(spec(), fr(spike), s, now=NOW)
    assert acc == [] and reasons[0].startswith("plausibility:")
    assert va.severity(reasons) == "quarantine"
    assert va.severity(["scale: x"]) == "reject" and va.severity([]) == "ok"


def test_reasons_never_carry_secrets(s):
    fr_ = FetchResult(adapter="bls", request_key="bls:v2:?registrationkey=SECRET123",
                      observations=[RawObs("USCPI", "garbage-SECRET123", "x", 1.0)])
    _, reasons = va.validate_fetch(spec(), fr_, s, now=NOW)
    assert reasons and all("SECRET" not in r and "registrationkey" not in r and "garbage" not in r
                           for r in reasons)


def test_partial_tolerates_a_dropped_daily_holiday_null_only(s):
    """A pre-fix DB holds ND holiday rows (value None) of a daily series; the adapter now drops
    them, so a history payload omitting ONLY those nulls is complete. Omitting a VALUED day
    (or a null of a monthly series) is still partial."""
    d = spec(sym="UST10Y", freq="D", rev="none")
    days = [("2026-09-03", 4.1), ("2026-09-04", 4.2), ("2026-09-07", None), ("2026-09-08", 4.3)]
    held = [RawObs("UST10Y", p, p, v) for p, v in days]
    store_obs(s, held, sym="UST10Y")
    no_holiday = [o for o in held if o.value is not None]
    assert va.validate_fetch(d, fr(no_holiday), s, now=NOW, mode="history")[1] == []
    # negative control: dropping a valued day is still refused
    r = va.validate_fetch(d, fr([o for o in no_holiday if o.period_start != "2026-09-04"]), s, now=NOW,
                          mode="history")[1]
    assert r and r[0].startswith("partial:") and "1 stored period" in r[0]
    # negative control: a stored null of a MONTHLY series must still be covered
    hist = series(n=6)
    hist[2] = RawObs("USCPI", hist[2].period_start, hist[2].period_end, None)
    store_obs(s, hist)
    r = va.validate_fetch(spec(), fr([o for i, o in enumerate(hist) if i != 2]), s, now=NOW, mode="history")[1]
    assert r and r[0].startswith("partial:")


def test_plausibility_exemption_is_period_exact_and_needs_evidence(s):
    """A registry-documented extreme (e.g. USMFGNFP 1945-09, end of WWII) is accepted for THAT
    period only; an entry without evidence exempts nothing; a spike elsewhere still quarantines."""
    hist = series()
    store_obs(s, hist)
    jan = mon(2026, 1)[0]
    spike = hist + [RawObs("USCPI", *mon(2026, 1), hist[-1].value + 40.0)]
    ok = spec(validation={"plausibility_exempt": [{"period": jan, "evidence": "documented"}]})
    acc, reasons = va.validate_fetch(ok, fr(spike), s, now=NOW)
    assert reasons == [] and len(acc) == len(spike)
    bare = spec(validation={"plausibility_exempt": [{"period": jan}]})
    assert va.validate_fetch(bare, fr(spike), s, now=NOW)[1][0].startswith("plausibility:")
    other = spec(validation={"plausibility_exempt": [{"period": "2025-12-01", "evidence": "x"}]})
    assert va.validate_fetch(other, fr(spike), s, now=NOW)[1][0].startswith("plausibility:")


def test_usmfgnfp_exemption_is_the_only_one_and_is_evidenced():
    from api.services.econ import registry
    ex = {e["symbol"]: e["validation"]["plausibility_exempt"] for e in registry.load_registry()
          if (e.get("validation") or {}).get("plausibility_exempt")}
    assert list(ex) == ["USMFGNFP"]
    assert [x["period"] for x in ex["USMFGNFP"]] == ["1945-09-01"] and "BLS" in ex["USMFGNFP"][0]["evidence"]


# ── a rate that moves in steps; a survey published inside its own month (2026-12-24) ──

def _entry(sym):
    from api.services.econ import registry
    return next(e for e in registry.load_registry() if e["symbol"] == sym)


def _days(sym, value, n, first="2026-01-02"):
    d, out = datetime.date.fromisoformat(first), []
    while len(out) < n:
        if d.weekday() < 5:
            out.append(RawObs(sym, d.isoformat(), d.isoformat(), value))
        d += datetime.timedelta(days=1)
    return out


def _quiet_year(sym, old=3.75, new=4.0):
    """The stored rate as it stood on 2026-12-09: 250 business days with ONE quarter-point step, on 2026-09-17."""
    return [RawObs(sym, o.period_start, o.period_end, new if o.period_start >= "2026-09-17" else old)
            for o in _days(sym, old, 400, "2025-12-15") if o.period_start <= "2026-12-09"]


DEC24 = 1_798_113_600          # 2026-12-24 12:00Z


@pytest.mark.parametrize("sym", ["USEFFR", "USFEDFUNDSU", "USFEDFUNDSL", "USDISCRATE", "USPRIME", "USSOFR"])
def test_the_feds_next_quarter_point_lands_after_a_quiet_year(s, sym):
    """The real case: the step effective 2026-12-10 was 15.5 sigma of a year with one earlier step."""
    e = _entry(sym)
    store_obs(s, _quiet_year(sym), sym=sym)
    pay = [RawObs(sym, o.period_start, o.period_end, 4.25) for o in _days(sym, 0, 9, "2026-12-10")]
    acc, reasons = va.validate_fetch(e, fr(pay), s, now=DEC24)
    assert reasons == [] and len(acc) == 9
    bare = {k: v for k, v in e.items() if k != "validation"}               # without the declaration: the bug
    r = va.validate_fetch(bare, fr(pay), s, now=DEC24)[1]
    assert r and r[0].startswith("plausibility: 1 change(s)") and "2026-12-10 at 15." in r[0]


def test_a_step_larger_than_the_declared_one_is_still_held(s):
    e = _entry("USFEDFUNDSU")
    store_obs(s, _quiet_year("USFEDFUNDSU"), sym="USFEDFUNDSU")
    big = [RawObs("USFEDFUNDSU", "2026-12-10", "2026-12-10", 5.25)]
    assert va.validate_fetch(e, fr(big), s, now=DEC24)[1][0].startswith("plausibility:")
    edge = [RawObs("USFEDFUNDSU", "2026-12-10", "2026-12-10", 5.0)]
    assert va.validate_fetch(e, fr(edge), s, now=DEC24)[1] == []


@pytest.mark.parametrize("bad", [{"max_abs": 1.0}, {"evidence": "x"}, {"max_abs": "1", "evidence": "x"},
                                 {"max_abs": -1.0, "evidence": "x"}, {"max_abs": True, "evidence": "x"}, "1.0", None])
def test_a_step_without_a_number_or_evidence_allows_nothing(s, bad):
    assert va.step_limit(spec(validation={"step_moves": bad})) == 0.0


def test_the_step_allowance_is_declared_for_the_feds_rates_only():
    from api.services.econ import registry
    got = {e["symbol"]: va.step_limit(e) for e in registry.load_registry() if va.step_limit(e)}
    assert got == {k: 1.0 for k in ("USEFFR", "USFEDFUNDSU", "USFEDFUNDSL", "USDISCRATE", "USPRIME", "USSOFR")}


def test_the_empire_survey_lands_on_its_release_day_and_no_other_running_month_does(s):
    dec15 = 1_797_341_460                                                     # 2026-12-15 13:31Z, its release
    e = _entry("USEMPIRE")
    dec = RawObs("USEMPIRE", "2026-12-01", "2026-12-31", 7.0)
    assert va.validate_fetch(e, fr([dec]), s, now=dec15)[1] == []
    jan = RawObs("USEMPIRE", "2027-01-01", "2027-01-31", 7.0)                 # a month that has not begun
    assert "starts after the fetch time" in va.validate_fetch(e, fr([jan]), s, now=dec15)[1][0]
    from api.services.econ import registry
    assert [x["symbol"] for x in registry.load_registry() if va.published_inside_period(x)] == ["USEMPIRE"]
    cpi = _entry("USCPI")
    r = va.validate_fetch(cpi, fr([RawObs("USCPI", "2026-12-01", "2026-12-31", 330.0)]), s, now=dec15)[1]
    assert "ends in the future" in r[0]
