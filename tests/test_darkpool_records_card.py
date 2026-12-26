"""Dark Pool RECORDS card — ranked by multiple over the ticker's own prior, with
marginal records and same-session re-records suppressed, as ONE embed.

Before this, `_alert` looped and posted one Discord message per record, unbatched
and uncapped, sorted by absolute notional. On 12/18/2026 that printed a wall of 25
near-identical siren lines led by AVGO at $6.89B (only 2.6x its own prior) while
LNG, which beat its prior by 12.0x, sat near the bottom.
"""
import pytest

from api import darkpool_records as dr

D = "12/18/2026"


def _ev(ticker, notional, prev, prev_date=D.replace("18", "01"), date=D):
    return {"ticker": ticker, "notional": notional, "prev_notional": prev,
            "prev_date": prev_date, "date": date, "price": 10.0}


def test_ranks_by_multiple_not_notional():
    """The real 12/18 pair: AVGO is 3.4x the dollars but a third of the event."""
    avgo = _ev("AVGO", 6.89e9, 2.64e9)      # 2.6x
    lng = _ev("LNG", 1.02e9, 84.7e6)        # 12.0x
    ranked, _, _ = dr.rank_records([avgo, lng], 100e6, 1.15)
    assert [r["ticker"] for r in ranked] == ["LNG", "AVGO"]
    assert ranked[0]["multiple"] == pytest.approx(12.04, rel=1e-3)


def test_suppresses_marginal_records():
    """ALL at 1.01x and MNST at 1.01x are rounding, not news."""
    keep = _ev("LNG", 1.02e9, 84.7e6)
    ranked, marginal, _ = dr.rank_records(
        [keep, _ev("ALL", 178e6, 176e6), _ev("MNST", 177e6, 175e6)], 100e6, 1.15)
    assert [r["ticker"] for r in ranked] == ["LNG"]
    assert {m["ticker"] for m in marginal} == {"ALL", "MNST"}


def test_suppresses_same_session_re_records():
    """ROIV fired twice on 12/18: the second alert beat a 'prior' it had set hours
    earlier the same day. prev_date == date means we already pinged this name."""
    ranked, _, resets = dr.rank_records(
        [_ev("ROIV", 411e6, 369e6, prev_date=D)], 100e6, 1.15)
    assert ranked == []
    assert [r["ticker"] for r in resets] == ["ROIV"]


def test_respects_the_absolute_floor():
    ranked, _, _ = dr.rank_records([_ev("TINY", 9e6, 1e6)], 100e6, 1.15)
    assert ranked == []


def test_record_without_a_prior_sorts_last():
    """Defensive only: `_apply` stores a first-ever ticker SILENTLY and never
    emits an event for it, so every real event carries a prior. If one ever
    arrives with no baseline it has no multiple to rank on, so it goes last
    rather than inheriting the top slot."""
    ranked, _, _ = dr.rank_records(
        [_ev("BIG", 5e9, 2e9), _ev("NEW", 200e6, 0)], 100e6, 1.15)
    assert [r["ticker"] for r in ranked] == ["BIG", "NEW"]
    assert ranked[-1]["multiple"] is None


def test_card_is_one_embed_with_overflow_and_suppression_notes():
    events = [_ev(f"T{i:02d}", (30 - i) * 100e6, 10e6) for i in range(14)]
    events += [_ev("ALL", 178e6, 176e6), _ev("ROIV", 411e6, 369e6, prev_date=D)]
    ranked, marginal, resets = dr.rank_records(events, 100e6, 1.15)
    emb = dr._build_embed(ranked, marginal, resets, {}, "2026-12-18T20:10:00+00:00")
    d = emb["description"]
    assert emb["title"].endswith("New dark-pool records")
    assert d.count("```") == 2                 # exactly ONE table, not 16 messages
    assert "+4 more above" in d                # 14 ranked, cap 10
    assert "1 marginal" in d and "ALL" in d
    assert "1 same-session re-record" in d and "ROIV" in d
    assert len(d) <= 4096


def test_card_shows_where_and_the_close_tag_from_context():
    ranked, marginal, resets = dr.rank_records([_ev("ODFL", 977e6, 102e6)], 100e6, 1.15)
    ctx = {"ODFL": {"lo": 168.94, "hi": 168.94, "prints": 18,
                    "t0": 16 * 60, "t1": 16 * 60 + 32, "close_pct": 100.0}}
    d = dr._build_embed(ranked, marginal, resets, ctx,
                        "2026-12-18T20:10:00+00:00")["description"]
    assert "168.94 x18" in d          # 18 prints, one price: a rebalance cross
    assert "close" in d


def test_card_header_aligns_with_data_rows():
    ranked, _, _ = dr.rank_records([_ev("LNG", 1.02e9, 84.7e6)], 100e6, 1.15)
    d = dr._build_embed(ranked, [], [], {}, "2026-12-18T20:10:00+00:00")["description"]
    head = next(l for l in d.splitlines() if "TICKER" in l)
    data = next(l for l in d.splitlines() if " LNG " in l)
    assert head.index("TICKER") == data.index("LNG")


def test_alert_posts_nothing_when_everything_is_suppressed(monkeypatch):
    posts = []
    monkeypatch.setattr(dr, "_post_card", lambda p, c: posts.append(p) or True)
    monkeypatch.setattr(dr, "_post_embed", lambda e: posts.append(e) or True)
    monkeypatch.setattr(dr, "print_context", lambda *a, **k: {}, raising=False)
    assert dr._alert([_ev("ALL", 178e6, 176e6)]) == 0
    assert posts == []


def test_alert_posts_exactly_one_card(monkeypatch):
    posts = []
    monkeypatch.setattr(dr, "_post_card", lambda p, c: posts.append(p) or True)
    import api.darkpool_bigblock as bb
    monkeypatch.setattr(bb, "print_context", lambda *a, **k: {})
    events = [_ev(f"T{i:02d}", 1e9, 50e6) for i in range(25)]
    assert dr._alert(events) == 25
    assert len(posts) == 1            # was 25 separate messages
    assert posts[0][:8] == b"\x89PNG\r\n\x1a\n"   # a real PNG, not an embed dict


def test_alert_falls_back_to_the_embed_when_the_card_will_not_render(monkeypatch):
    """A broken renderer must not silence the alert. PIL, a font or an asset can
    fail in production; an ugly alert beats a missing one."""
    embeds, cards = [], []
    monkeypatch.setattr(dr, "build_card", lambda *a, **k: (_ for _ in ()).throw(
        RuntimeError("no font")))
    monkeypatch.setattr(dr, "_post_card", lambda p, c: cards.append(p) or True)
    monkeypatch.setattr(dr, "_post_embed", lambda e: embeds.append(e) or True)
    import api.darkpool_bigblock as bb
    monkeypatch.setattr(bb, "print_context", lambda *a, **k: {})
    assert dr._alert([_ev("LNG", 1.02e9, 84.7e6)]) == 1
    assert cards == [] and len(embeds) == 1


def _table_rows(desc):
    inb, out = False, []
    for line in desc.splitlines():
        if line.startswith("```"):
            inb = not inb
            continue
        if inb:
            out.append(line)
    return out


def test_rows_fit_one_line_in_discord():
    """REGRESSION, PR #5638 test post: at ~54 chars the trailing `close` wrapped
    onto its own line in the embed, once per row. The budget is 46."""
    events = [_ev("BRK.B", 2.55e9, 791e6), _ev("ODFL", 977e6, 102e6)]
    ranked, _, _ = dr.rank_records(events, 100e6, 1.15)
    ctx = {"BRK.B": {"lo": 566.62, "hi": 576.18, "prints": 9, "t0": 570,
                     "t1": 1096, "close_pct": 100.0},
           "ODFL": {"lo": 168.94, "hi": 168.94, "prints": 18, "t0": 960,
                    "t1": 992, "close_pct": 100.0}}
    d = dr._build_embed(ranked, [], [], ctx, "2026-12-18T20:10:00+00:00")["description"]
    assert max(len(r) for r in _table_rows(d)) <= 46


def test_dashboard_link_lands_on_the_dark_pool_tab():
    """The site root dropped the reader on Stocks; the cards link to the tab."""
    assert dr._dashboard_url().endswith("/options-flow?view=darkpool")


def test_records_card_caption_carries_every_ticker_for_search():
    """Same regression as the blocks card: a PNG is invisible to Discord search."""
    events = [_ev("LNG", 1.02e9, 84.7e6), _ev("GM", 1.91e9, 165e6),
              _ev("MDLN", 977e6, 86.7e6)]
    ranked, marginal, resets = dr.rank_records(events, 100e6, 1.15)
    _png, caption = dr.build_card(ranked, marginal, resets, {}, "12/18/2026")
    assert _png[:8] == b"\x89PNG\r\n\x1a\n"
    for t in ("LNG", "GM", "MDLN"):
        assert t in caption, f"{t} is unsearchable: not in the message text"
