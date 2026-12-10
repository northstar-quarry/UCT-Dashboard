"""Chart IQ v7 gap area (api/services/chart_iq/v6/gap.py): Deepvue "DV - Drendel Gaps" plus PEG / ER Gapper / HVE.

SYNTHETIC bars only, built here (the repo is public: no real market data). Spec: lab chart_iq_rebuild/v7/specs/gap.md.
Each rule is pinned from both sides: the case that must be drawn and the near miss that must not be.
"""
import datetime as dt
import re

from api.services.chart_iq.v6 import common as C
from api.services.chart_iq.v6 import contract as K
from api.services.chart_iq.v6 import gap as G

M = 1_000_000


# ------------------------------------------------------------------------------------------------------------ fixtures

class Bars:
    """A bar list built bar by bar; dates are weekdays from 2023-01-02, assigned by .done()."""

    def __init__(self):
        self.rows = []

    @property
    def last(self):
        return self.rows[-1][3]

    def add(self, o, h, l, c, v=M):
        self.rows.append((o, h, l, c, v))
        return len(self.rows) - 1

    def flat(self, n, p, half=0.5, v=M):
        for _ in range(n):
            self.add(p, p + half, p - half, p, v)
        return self

    def done(self):
        out, day = [], dt.date(2023, 1, 2)
        for o, h, l, c, v in self.rows:
            while day.weekday() >= 5:
                day += dt.timedelta(days=1)
            out.append({"t": day.isoformat(), "o": o, "h": h, "l": l, "c": c, "v": v})
            day += dt.timedelta(days=1)
        return out


def run(bars, opts=None):
    S = C.build(bars)
    ctx = C.make_ctx(S, "TEST", opts=opts)
    res = G.find(S, ctx)
    dates = {b["t"] for b in bars}
    for m in res["marks"]:                              # every mark is a valid contract mark
        assert K.validate_mark(m, ctx.asof, dates) == [], m
        assert m["type"] == "band" and m["tag"] is False and m["id"] == "gap:" + m["d0"]
        assert m["lo"] <= m["hi"] and m.get("d1") is None
        assert m["detail"]["state"] in ("untagged", "support", "resistance", "today_up", "today_down")
        blob = " ".join([m["label"], m["hover"]["title"], m["hover"]["text"], str(m["detail"].get("tag_text"))])
        assert not re.search(r"\bEP\b|episodic", blob, re.I), blob          # owner 12/07: never the word EP
    assert len(res["marks"]) <= G.GAP_LIMIT
    return S, ctx, res


def at(res, d):
    return next((m for m in res["marks"] if m["d0"] == d), None)


def gap_up(tail=None, v=3 * M, o=106, h=108, l=105, c=107, base=60):
    """`base` quiet sessions at 100 (close 100, high 100.5), then a gap-up bar (low 105 > prior close 100), then `tail`."""
    b = Bars().flat(base, 100)
    k = b.add(o, h, l, c, v)
    for row in (tail if tail is not None else [(107, 107.5, 106.5, 107)] * 3):
        b.add(*row)
    bars = b.done()
    return bars, bars[k]["t"]


def gap_down(tail=None, v=3 * M, base=60):
    """60 quiet sessions at 100 (close 100, low 99.5), then a gap-down bar (high 95 < prior close 100), then `tail`."""
    b = Bars().flat(base, 100)
    k = b.add(94, 95, 92, 93, v)
    for row in (tail if tail is not None else [(93, 93.5, 92.5, 93)] * 3):
        b.add(*row)
    bars = b.done()
    return bars, bars[k]["t"]


# ------------------------------------------------------------------------------------------------ 1. what a gap is

def test_drendel_gap_up_zone_is_prior_close_to_gap_low():
    # Deepvue measures from the prior CLOSE (SKE 3/3 box top = the 3/2 close), not the prior high
    bars, d = gap_up()
    _, _, res = run(bars)
    m = at(res, d)
    assert m is not None and m["role"] == "support"
    assert (m["lo"], m["hi"]) == (100, 105)
    assert m["detail"]["dir"] == "up" and m["detail"]["state"] == "untagged"


def test_low_above_the_prior_close_but_inside_the_prior_range_is_still_a_gap():
    # low 100.4 < prior high 100.5 but > prior close 100: Deepvue draws 100-100.4 (SKE 11/23, NVDA 11/23)
    bars, d = gap_up(o=104, h=106, l=100.4, c=105)
    _, _, res = run(bars)
    m = at(res, d)
    assert m is not None and (m["lo"], m["hi"]) == (100, 100.4)


def test_a_bar_that_trades_back_to_the_prior_close_is_not_a_gap():
    bars, d = gap_up(o=104, h=106, l=99.9, c=105)              # low 99.9 <= prior close 100: no zone
    _, _, res = run(bars)
    assert at(res, d) is None
    bars, d = gap_up(o=104, h=106, l=100.0, c=105)             # touching the close exactly is no gap either
    _, _, res = run(bars)
    assert at(res, d) is None


def test_drendel_gap_down_zone_is_gap_high_to_prior_close():
    bars, d = gap_down()
    _, _, res = run(bars)
    m = at(res, d)
    assert m is not None and m["role"] == "resistance"
    assert (m["lo"], m["hi"]) == (95, 100)
    assert m["detail"]["state"] == "untagged"


def test_a_tiny_gap_is_drawn_and_flagged_thin():
    b = Bars().flat(60, 100)
    k = b.add(100.6, 101.2, 100.05, 101)          # 0.05 over the prior close: no minimum size (Deepvue SKE)
    b.flat(3, 101.5)
    bars = b.done()
    _, _, res = run(bars)
    m = at(res, bars[k]["t"])
    assert m is not None and m["detail"]["thin"] is True


# --------------------------------------------------------------------------------------- 2. tag, trim, fill, today

def test_wick_tags_gap_up_green_and_close_outside_keeps_it_whole():
    bars, d = gap_up(tail=[(107, 107.5, 106.5, 107), (106, 106.5, 104, 106)])      # low 104 < top 105, close 106
    _, _, res = run(bars)
    m = at(res, d)
    assert m["detail"]["state"] == "support" and m["detail"]["tagged"] is True
    assert (m["lo"], m["hi"]) == (100, 105) and m["status"] == "active"
    assert m["d_fill"] == bars[-1]["t"]


def test_untouched_gap_stays_gray():
    bars, d = gap_up(tail=[(107, 108, 105.5, 107)] * 5)      # low 105.5 never reaches the 105 top
    _, _, res = run(bars)
    assert at(res, d)["detail"]["state"] == "untagged"


def test_close_inside_trims_to_the_still_open_part():
    bars, d = gap_up(tail=[(106, 106.5, 102, 103), (104, 106, 103.5, 105)])     # close 103 inside 100-105
    _, _, res = run(bars)
    m = at(res, d)
    assert (m["lo"], m["hi"]) == (100, 103) and m["status"] == "partial"
    assert m["detail"]["trimmed"] is True and m["detail"]["orig_hi"] == 105


def test_trim_only_shrinks():
    bars, d = gap_up(tail=[(106, 106.5, 101, 102), (103, 104, 102.5, 104)])     # later close 104 does not regrow it
    _, _, res = run(bars)
    assert at(res, d)["hi"] == 102


def test_a_wick_through_never_fills():
    bars, d = gap_up(tail=[(106, 106.5, 99, 106)])          # low 99 through the whole zone, close back at 106
    _, _, res = run(bars)
    m = at(res, d)
    assert m is not None and (m["lo"], m["hi"]) == (100, 105)


def test_a_close_through_fills_and_removes():
    bars, d = gap_up(tail=[(106, 106.5, 99, 99.5), (100, 101, 99.5, 100.5)])   # close 99.5 < bottom 100
    _, _, res = run(bars)
    assert at(res, d) is None


def test_a_close_exactly_at_the_far_edge_fills():
    bars, d = gap_up(tail=[(106, 106.5, 99.8, 100)])           # close 100 = the prior close: filled
    _, _, res = run(bars)
    assert at(res, d) is None
    bars, d = gap_up(tail=[(106, 106.5, 99.8, 100.2)])         # 0.2 above it: trimmed to 100-100.2, still drawn
    _, _, res = run(bars)
    assert (at(res, d)["lo"], at(res, d)["hi"]) == (100, 100.2)


def test_gap_down_tag_trim_fill_mirror():
    bars, d = gap_down(tail=[(93, 96, 92.5, 93)])                  # wick 96 into 95-99.5 -> red
    _, _, res = run(bars)
    assert at(res, d)["detail"]["state"] == "resistance"
    bars, d = gap_down(tail=[(93, 98, 92.5, 97)])                  # close 97 inside -> 97-100
    _, _, res = run(bars)
    assert (at(res, d)["lo"], at(res, d)["hi"]) == (97, 100)
    bars, d = gap_down(tail=[(93, 100.5, 92.5, 100)])              # close 100 >= 100 -> filled
    _, _, res = run(bars)
    assert at(res, d) is None


def test_todays_gap_is_today_up_or_down_and_dotted():
    bars, d = gap_up(tail=[])
    _, _, res = run(bars)
    m = at(res, d)
    assert m["detail"]["state"] == "today_up" and m["detail"]["dotted"] is True
    bars, d = gap_down(tail=[])
    _, _, res = run(bars)
    assert at(res, d)["detail"]["state"] == "today_down"


# ------------------------------------------------------------------------------------------------- 3. what is kept

def test_lookback_is_252_sessions():
    bars, d = gap_up(tail=[(107, 107.5, 106.5, 107)] * 251)
    _, _, res = run(bars)
    assert at(res, d) is not None                              # gap bar is the 252nd session back
    bars, d = gap_up(tail=[(107, 107.5, 106.5, 107)] * 252)
    _, _, res = run(bars)
    assert at(res, d) is None                                  # one more and it drops off


def test_gap_limit_50_drops_the_oldest():
    b = Bars().flat(30, 100)
    p = 100.0
    for _ in range(60):                                        # a staircase of 60 unfilled gaps up
        b.add(p + 2, p + 2.5, p + 1.5, p + 2)
        p += 2
    bars = b.done()
    _, _, res = run(bars)
    assert len(res["marks"]) == 50
    kept = sorted(m["d0"] for m in res["marks"])
    assert kept[0] == bars[-50]["t"]                           # the newest 50


def test_no_labels_on_plain_zones():
    bars, d = gap_up(v=M)
    _, _, res = run(bars)
    m = at(res, d)
    assert m["label"] == C.gap_label("Gap", d) and m["detail"]["show_label"] is False
    assert m["detail"]["tag_text"] is None and m["detail"]["event"] is None


# ------------------------------------------------------------------------------------------ 5. PEG / ER Gapper / HVE

def test_peg_on_a_confirmed_earnings_gap_up_with_volume_and_strong_close():
    bars, d = gap_up(v=3 * M)                                  # +6% open, 3x volume, close 107 in the upper half
    _, _, res = run(bars, opts={"earnings": [d]})
    m = at(res, d)
    assert m["label"] == C.gap_label("PEG", d) and m["detail"]["tag_text"] == "PEG"
    assert m["detail"]["show_label"] is True and m["detail"]["er_source"] == "confirmed"
    assert m["hover"]["title"].startswith("PEG ")


def test_earnings_gap_up_that_faded_is_an_er_gapper_not_a_peg():
    bars, d = gap_up(o=106, h=108, l=105, c=105.2, v=3 * M)    # closed at the bottom of its range
    _, _, res = run(bars, opts={"earnings": [d]})
    assert at(res, d)["detail"]["tag_text"] == "ER Gapper"


def test_earnings_gap_down_is_er_gap_down_never_an_er_gapper():
    # r15 H10: in this school an ER Gapper gaps UP; a gap down on earnings prints "ER gap down"
    bars, d = gap_down(v=3 * M)
    _, _, res = run(bars, opts={"earnings": [d]})
    m = at(res, d)
    assert m["detail"]["tag_text"] == "ER gap down" and m["hover"]["title"].startswith("ER gap down ")
    assert m["label"] == C.gap_label("ER gap down", d) and len(m["label"]) <= C.LABEL_MAX
    assert C.check(m["label"], label=True, allow_date=True) == [] and "Gapper" not in m["label"]
    up, du = gap_up(o=106, h=108, l=105, c=105.2, v=3 * M)
    _, _, res = run(up, opts={"earnings": [du]})
    assert at(res, du)["detail"]["tag_text"] == "ER Gapper"          # the up side keeps its word


def test_a_confirmed_report_session_prints_an_er_word_only_on_a_real_gap():
    # r16 N4: a -0.4% / +1% open on a report day is not an "ER gap down" / "ER Gapper": the word needs an open at least
    # max(3%, 0.75 prior ATR) away on 1.5x+ volume
    small, ds = gap_up(o=101.0, h=101.6, l=100.8, c=101.2, v=3 * M)       # a 1% Drendel gap on big volume
    _, _, res = run(small, opts={"earnings": [ds]})
    assert at(res, ds)["detail"]["event"] is None and not at(res, ds)["label"].startswith(("ER", "PEG"))
    quiet, dq = gap_up(v=int(1.2 * M))                                    # a 6% gap on ordinary volume
    _, _, res = run(quiet, opts={"earnings": [dq]})
    assert at(res, dq)["detail"]["event"] is None
    big, db = gap_up(v=3 * M)
    _, _, res = run(big, opts={"earnings": [db]})
    assert at(res, db)["detail"]["event"] == "PEG"


def test_after_close_report_reacts_next_session():
    bars, d = gap_up(v=3 * M)
    prev = bars[[b["t"] for b in bars].index(d) - 1]["t"]
    _, _, res = run(bars, opts={"earnings": [{"date": prev, "timing": "amc"}]})
    assert at(res, d)["detail"]["tag_text"] == "PEG"
    _, _, res = run(bars, opts={"earnings": [{"date": prev, "timing": "bmo"}]})
    assert at(res, d)["detail"]["event"] is None


def test_hve_needs_the_highest_volume_ever_and_no_earnings():
    bars, d = gap_up(v=5 * M, base=150)                        # 5x, never seen before, >= 120 sessions of history
    _, _, res = run(bars)
    m = at(res, d)
    assert m["detail"]["tag_text"] == "HVE" and m["detail"]["hve"] is True
    b = Bars().flat(100, 100)
    b.add(100, 100.5, 99.5, 100, 9 * M)                        # an older, bigger session
    b.flat(49, 100)
    k = b.add(106, 108, 105, 107, 5 * M)
    b.flat(3, 107)
    bars = b.done()
    _, _, res = run(bars)
    assert at(res, bars[k]["t"])["detail"]["event"] is None   # big volume, not the highest: just a gap


def test_short_history_is_never_hve():
    bars, d = gap_up(v=5 * M, base=60)
    _, _, res = run(bars)
    assert at(res, d)["detail"]["event"] is None


def _quarterly(n_years=3, react=True, last_open=1.06):
    """Quiet bars with one big-volume gap every 65 sessions (a report rhythm); the last one is a gap up."""
    b = Bars()
    p = 100.0
    ks = []
    for i in range(n_years * 4):
        b.flat(64, p)                                          # 65 sessions ~ 91 calendar days
        if react:
            k = b.add(p * last_open, p * last_open + 2, p * last_open - 1, p * last_open + 1.5, 4 * M)
            ks.append(k)
            p = p * last_open + 1.5
    b.flat(3, p)
    return b.done(), ks


def test_inferred_earnings_from_a_quarterly_volume_rhythm():
    bars, ks = _quarterly()
    S = C.build(bars)
    ords = [G._date(x["t"]).toordinal() for x in bars]
    got = G.inferred_sessions(S, ords)
    assert ks[-1] in got
    _, _, res = run(bars)
    m = at(res, bars[ks[-1]]["t"])
    # judge 12/07: an inferred report date was never printed (NVDA 11/23 and an S&P-inclusion gap were named PEG).
    # r17 S8 (owner plan): it IS printed when the quarterly rhythm is proved by 2+ earlier reactions ~63 sessions apart
    # in a chain before it (this fixture's quarterly spikes), and the hover says the date is inferred
    assert m["detail"]["er_source"] == "inferred"
    assert G.quarterly_rhythm(G.spike_sessions(S), ks[-1])
    assert m["detail"]["event"] == "PEG" and m["detail"]["show_label"] is True
    assert "inferred" in m["hover"]["text"] and C.check(m["hover"]["text"]) == []
    assert (res["card"] or {}).get("gap_events")


def test_a_lone_big_gap_without_rhythm_is_not_earnings():
    b = Bars().flat(500, 100)
    k = b.add(106, 108, 105, 107, 4 * M)
    b.flat(3, 107)
    bars = b.done()
    _, _, res = run(bars)
    m = at(res, bars[k]["t"])
    assert m["detail"]["er_source"] is None and m["detail"]["tag_text"] in (None, "HVE")


def test_card_names_the_events_and_recent_fills():
    bars, d = gap_up(v=3 * M, tail=[(107, 107.5, 106.5, 107)] * 3)
    _, _, res = run(bars, opts={"earnings": [d]})
    assert res["card"]["gap_events"][0]["word"] == "PEG" and res["card"]["gap_events"][0]["source"] == "confirmed"
    b = Bars().flat(60, 100)
    k = b.add(106, 108, 105, 107)
    b.add(106, 106.5, 99, 100)                                 # filled by this close
    b.flat(2, 100)
    bars = b.done()
    _, _, res = run(bars)
    assert any(s.startswith("Gap up %s filled" % C.md(bars[k]["t"])) for s in res["card"]["gap_fills"])


# ------------------------------------------------------------------------------------------------- guards and shape

def test_one_bar_bad_print_island_is_not_drawn():
    b = Bars().flat(60, 100)
    k = b.add(130, 131, 129, 130, 0.5 * M)                     # +30% on half volume, straight back next bar
    b.add(100, 100.5, 99.5, 100, 0.5 * M)
    b.flat(3, 100)
    bars = b.done()
    _, _, res = run(bars)
    assert at(res, bars[k]["t"]) is None and at(res, bars[k + 1]["t"]) is None


def test_no_lookahead_marks_as_of_a_day_ignore_later_bars():
    bars, d = gap_up(tail=[(107, 107.5, 106.5, 107), (106, 106.5, 104, 106), (106, 106.5, 99, 100)])
    cut = bars[:-1]                                            # as of the day before the fill
    _, _, res = run(cut)
    m = at(res, d)
    assert m is not None and m["detail"]["state"] == "support"
    _, _, res = run(bars)
    assert at(res, d) is None


def test_ids_are_stable_day_to_day():
    bars, d = gap_up()
    _, _, a = run(bars[:-1])
    _, _, b = run(bars)
    assert at(a, d)["id"] == at(b, d)["id"] == "gap:" + d


def test_priority_prefers_newer_and_event_gaps():
    b = Bars().flat(60, 100)
    k1 = b.add(106, 108, 105, 107)
    b.flat(100, 107)
    k2 = b.add(113, 115, 112, 114)
    b.flat(3, 114)
    bars = b.done()
    _, _, res = run(bars)
    assert at(res, bars[k2]["t"])["priority"] > at(res, bars[k1]["t"])["priority"]


def test_under_the_floor_returns_nothing():
    bars = Bars().flat(5, 100).done()
    S = C.build(bars)
    assert G.find(S, C.make_ctx(S, "TEST"))["marks"] == []


# ------------------------------------------------------------------------------------- fix round (judge 12/07)

def test_confirmed_dates_cover_their_span_so_nothing_near_them_is_inferred():
    """NVDA 11/23: a big gap 5 days after a confirmed report is NOT a second report, whatever the rhythm says."""
    bars, ks = _quarterly()
    last = ks[-1]
    conf = [bars[k]["t"] for k in ks[:-1]] + [bars[last - 3]["t"]]   # the real report was 3 sessions earlier
    _, _, res = run(bars, opts={"earnings": conf})
    m = at(res, bars[last]["t"])
    assert m["detail"]["er_source"] is None and m["detail"]["er_guess"] is None and m["detail"]["event"] is None


def test_an_untimed_report_names_one_session_the_one_that_reacted():
    bars, d = gap_up(v=3 * M)
    i = [b["t"] for b in bars].index(d)
    prev = bars[i - 1]["t"]
    S = C.build(bars)
    assert G.confirmed_sessions(S, [prev]) == {i}             # date = the day before, timing unknown: the gap day
    _, _, res = run(bars, opts={"earnings": [{"report_date": prev}]})   # the platform's history rows parse too
    assert at(res, d)["detail"]["tag_text"] == "PEG"


def test_a_rescheduled_report_is_one_report():
    bars, d = gap_up(v=3 * M)
    i = [b["t"] for b in bars].index(d)
    S = C.build(bars)
    assert G.confirmed_sessions(S, [bars[i - 5]["t"], d]) == {i}  # the calendar's old date and the new one


def test_event_word_sits_beyond_the_bar_away_from_the_zone_and_box_starts_at_the_prior_bar():
    bars, d = gap_up(v=3 * M)
    _, _, res = run(bars, opts={"earnings": [d]})
    m = at(res, d)
    i = [b["t"] for b in bars].index(d)
    assert m["detail"]["tag_at"] == "high" and m["detail"]["x0_d"] == bars[i - 1]["t"]
    bars, d = gap_down(v=3 * M)
    _, _, res = run(bars, opts={"earnings": [d]})
    assert at(res, d)["detail"]["tag_at"] == "low"


def test_a_sliver_is_flagged_for_a_quiet_hairline_and_a_real_zone_is_not():
    bars, d = gap_up(o=100.7, h=101.5, l=100.1, c=101, v=M, tail=[(101, 101.4, 100.8, 101)] * 3)   # 0.1 wide
    _, _, res = run(bars)
    assert at(res, d)["detail"]["sliver"] is True
    bars, d = gap_up()
    _, _, res = run(bars)
    assert at(res, d)["detail"]["sliver"] is False


def test_every_big_gap_states_its_open_and_volume_in_the_hover():
    bars, d = gap_up(v=3 * M)                                  # +6%, 3x, no earnings, not the HVE (base 60)
    _, _, res = run(bars)
    m = at(res, d)
    assert m["detail"]["event"] is None and m["hover"]["text"].startswith("Opened +6.0% on 3.0x volume.")
    bars, d = gap_up(o=104, h=106, l=103, c=105, v=3 * M)      # +4%: under the 5% line, no facts sentence
    _, _, res = run(bars)
    assert not at(res, d)["hover"]["text"].startswith("Opened")


def test_hve_is_the_highest_volume_we_hold_and_says_how_far_back_that_is():
    bars, d = gap_up(v=5 * M, base=150)
    _, _, res = run(bars)
    m = at(res, d)
    assert m["detail"]["tag_text"] == "HVE" and "Highest volume since" in m["hover"]["text"]
    bars2 = bars + []
    b = Bars()
    for r in bars:
        b.add(r["o"], r["h"], r["l"], r["c"], r["v"])
    b.add(107, 107.5, 106.5, 107, 6 * M)                       # a later, bigger session takes the word away
    bars2 = b.done()
    _, _, res = run(bars2)
    assert at(res, d)["detail"]["event"] is None


def test_events_is_the_one_authority_for_the_other_areas():
    bars, d = gap_up(v=3 * M, tail=[(107, 107.5, 106.5, 107), (106, 106.5, 99, 100), (100, 100.5, 99.5, 100)])
    S = C.build(bars)
    ctx = C.make_ctx(S, "TEST", opts={"earnings": [d]})
    ev = G.events(S, ctx)
    assert [(e["d"], e["word"], e["drawn"], e["source"]) for e in ev] == [(d, "PEG", False, "confirmed")]
    assert G.events(S, C.make_ctx(S, "TEST")) == []            # no confirmed date: nothing is named


# ------------------------------------------------------------------------------- v8: significance and the team view

def test_a_big_gap_outranks_a_newer_sliver():
    """The team draws the big gaps (v8 train: the drawn gap ranked first on 10 of 13 charts once size led): a 5% gap on
    4x volume 40 sessions ago outranks a 0.1-wide hairline from yesterday."""
    b = Bars().flat(60, 100)
    big = b.add(106, 108, 105, 107, 4 * M)
    b.flat(40, 107)
    small = b.add(107.2, 107.8, 107.1, 107.5)
    b.flat(1, 107.6)
    bars = b.done()
    _, _, res = run(bars)
    mb, ms = at(res, bars[big]["t"]), at(res, bars[small]["t"])
    assert mb["priority"] > ms["priority"]
    assert mb["detail"]["sig"] > ms["detail"]["sig"]


def test_key_marks_at_most_three_zones_near_the_close_and_never_a_sliver_on_average_volume():
    b = Bars().flat(30, 100)
    p = 100.0
    ks = []
    for _ in range(5):                                         # five big gaps on 4x volume
        ks.append(b.add(p + 6, p + 8, p + 5, p + 7, 4 * M))
        p += 7
        b.flat(10, p)
    s = b.add(p + 0.2, p + 0.8, p + 0.1, p + 0.5)              # one hairline on normal volume
    b.flat(2, p + 0.6)
    bars = b.done()
    _, _, res = run(bars)
    keys = [m for m in res["marks"] if m["detail"]["key"]]
    assert len(keys) <= G.KEY_MAX
    assert all(m["detail"]["dist_atr"] <= G.KEY_NEAR_ATR and m["detail"]["key_why"] == "near" for m in keys)
    assert at(res, bars[s]["t"])["detail"]["key"] is False


# ------------------------------------------------------------------ v9 (owner 12/08): the ALL view's key gaps

def test_key_is_the_live_gap_nearest_the_close_not_the_biggest_far_one():
    """Judge 12/08 defect 1 (10-25 historical boxes far from price): a big 4x-volume gap 4 daily ranges under the close
    is not key; a smaller live gap price sits just over is."""
    b = Bars().flat(30, 100)
    far = b.add(106, 108, 105, 107, 4 * M)                    # zone 100-105, big
    b.flat(20, 107)
    near = b.add(108.6, 109.5, 108.2, 109, 2 * M)             # zone 107-108.2
    b.flat(5, 109)
    bars = b.done()
    _, ctx, res = run(bars)
    mf, mn = at(res, bars[far]["t"]), at(res, bars[near]["t"])
    assert mf["detail"]["dist_atr"] > G.KEY_NEAR_ATR >= mn["detail"]["dist_atr"]
    assert (mn["detail"]["key"], mn["detail"]["key_why"]) == (True, "near")
    assert (mf["detail"]["key"], mf["detail"]["key_why"]) == (False, None)
    assert mf["detail"]["team_score"] > 0                    # still drawn in the Gaps view (the full Deepvue set)


def test_one_box_per_move_the_bigger_of_two_touching_gaps_is_key():
    """KRE 8/02 + 8/05: two same-direction zones of one move within 0.5 ATR; the trader draws the bigger one."""
    b = Bars().flat(30, 100)
    big = b.add(103, 104, 102.5, 103.5, 4 * M)                # zone 100-102.5 on 4x volume
    b.flat(3, 102.9)
    small = b.add(103.8, 104.5, 103.5, 104)                   # zone 102.9-103.5, 0.4 over the big one
    b.flat(3, 103.6)
    bars = b.done()
    _, ctx, res = run(bars)
    mb, ms = at(res, bars[big]["t"]), at(res, bars[small]["t"])
    assert ms["lo"] - mb["hi"] <= G.KEY_TOUCH_ATR * ctx.atr
    assert mb["detail"]["key"] is True and ms["detail"]["key"] is False


def test_mark_keys_caps_at_three_nearest_first():
    def m(lo, hi, dist, score, d="up"):
        return {"lo": lo, "hi": hi, "detail": {"dist_atr": dist, "dist_open_atr": dist, "team_score": score, "sliver": False,
                                               "dir": d, "key": False, "key_why": None}}
    ms = [m(10, 11, 1.4, .9), m(20, 21, 0.1, .2), m(30, 31, 0.5, .3, "down"), m(40, 41, 0.9, .4, "down"),
          m(50, 51, 1.6, .99)]
    keys = G.mark_keys(ms, 1.0)
    assert [k["lo"] for k in keys] == [20, 30, 40]            # nearest first, at most 3, 1.6 ATR is never key
    assert ms[0]["detail"]["key"] is False and ms[4]["detail"]["key"] is False
