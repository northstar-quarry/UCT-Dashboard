# Chart IQ v6: the area API

Six areas, one file each, written in parallel: `v6/gap.py`, `v6/sr.py`, `v6/trend.py`, `v6/pattern.py`, `v6/candle.py`,
`v6/cycle.py`. Tests: `tests/test_chart_iq_v6_<area>.py` (synthetic bars only; the repo is public). Do not edit
`common.py`, `contract.py` or `compose.py`; ask the lead if you need a helper there. The plan is
`lab/chart_iq_rebuild/specs/BUILD-PLAN.md`; its section 3 (C1-C12) and the decisions D1-D10 win over the area specs.

## The one function

```python
from . import common as C
from . import contract as K

USES_PREV = True            # optional; True = the composer also runs you on yesterday's bars and passes the marks as prev

def find(S: C.Series, ctx: C.Ctx, prev: list | None = None) -> dict:
    return {"marks": [...], "note": None, "card": None, "now": None}     # a bare list of marks is accepted too
```

The composer imports your module on first use. A missing module, a module without `find`, or a `find` that raises gives
your area `[]` and a logged error; it never takes the chart down. Keep `find` pure: no I/O, no globals written, no
clock, no database (the gap area's confirmed earnings dates are the one exception the lead will route in through
`ctx.opts`; ask first).

## What you receive

**`S`** (`common.Series`, the v5 series re-exported; bars already cleaned, last bar = the as-of session):
`S.bars` (`[{"t": "YYYY-MM-DD", "o","h","l","c","v"}]`), `S.o S.h S.l S.c S.v`, `S.e9 S.e10 S.e20` (EMA),
`S.s50 S.s200` (SMA, `None` while warming up), `S.atr` (Wilder 14), `S.av50`, `S.n`, `S.t(k)` (date of bar k),
`S.idx()` (date -> k). Up to 1260 bars (`C.N_BARS`, five years). **No index past `S.n - 1` exists**, so there is no lookahead unless you build it.

**`ctx`** (`common.Ctx`): `ticker`, `asof` (= `S.t(ctx.k)`), `k` (as-of index, `S.n - 1`), `w0` (first bar of the
252-bar visible window), `window` (252), `regime` (`common.regime(S)`: `state` up|down|sideways, `label`, `downtrend`,
`stage4`, `s50_rising`), `atr` (`S.atr[k]`), `close`, `is_prev` (True on the yesterday run), `opts` (empty in production),
`ctx.in_window(j)`.

**`prev`**: only when `USES_PREV = True`: your own marks from the same chart one session earlier (`None` on that
yesterday run itself and when there is no yesterday). Use it for the plan's section 1.5 hooks only: keep a mark that
still passes your HARD rules and relax only the SOFT gates (score ties, distance cap, reach, recency buckets). Match by
`mark["id"]` (`C.prev_ids(prev)`) or by price (`C.prev_near(prev, price, 0.25 * ctx.atr)`). Pattern and gap: leave
`USES_PREV` unset.

Your area is skipped (returns `[]`) under its floor: `C.FLOORS` = sr 30, trend 40, candle 21, cycle 60, pattern 10, gap 11.

## What you return

- `marks`: a list of Mark dicts. **Build every one with `K.mark(...)`** and every label with the `C.*_label` builders.
  ```python
  K.mark("sr", "band", "support", C.sr_label("support", lo, hi), anchors=(lo,), lo=lo, hi=hi,
         d0=S.t(first_test), d_fill=S.t(latest_test), priority=80,
         hover_title="Support %s\u2013%s" % (C.px(lo), C.px(hi)), hover_text="Held 4 times since Sep 28.",
         detail={"tests": 4})
  ```
- `note`: one plain sentence for the card (pattern's "Downtrend: no long pattern"), else `None`.
- `card`: a dict merged into the payload's `card` (pattern: `{"prior_base": ...}`; gap: `{"gap_fills": [...]}`).
- `now`: cycle returns `{"phase", "line", "tone": bull|bear|neutral}` (-> `cycle_now`); candle returns `{"text"}`
  (-> `candle_now`). Others `None`.

## Mark rules the validator enforces (contract.validate_mark)

| field | rule |
|---|---|
| `id` | `"<area>:<anchor>"`, stable day to day: `C.mark_id(area, *anchors)`; floats go through `px`. Unique in the payload (a duplicate keeps the higher priority). Anchor on what does not move when a bar is appended (the swing date or the level price, not a score or an index). |
| `type` | sr: level, band · trend: line, channel · pattern: box, bowl, w, pivot, marker · candle, cycle: marker · gap: band |
| `role` | support, resistance, pivot, bull, bear, neutral |
| `status` | active, forming, broken, partial, confirmed, pending |
| `label` | the closed vocabulary below, at most 18 characters, no %, no x-volume, no dates (gap labels carry M/D) |
| `tag` | True only for S/R and the pattern pivot (C7); `K.mark` sets it |
| `priority` | int 0-100; the composer keeps the highest within your budget, the client drops the lowest first |
| `yields_to` | ids whose visibility hides this mark's text (C3: plain-gap candles, and a PEG / ER Gapper / HVE catalyst whose gap prints the same word, yield to the gap id `gap:<date>`) |
| geometry | level/pivot: `price`, `d0` · band: `lo <= hi`, `d0` (`d_fill` = latest test, C7) · line: `pts` >= 2 · channel: `pts` + `pts2` · box: `pts` >= 2 corners · bowl: `pts` >= 3 (support envelope) · w: exactly 5 `pts` · marker: `d0`, `at` low/high. `d1` null = to the right edge; broken trend: `status` broken, `dash` True, `ext_to` date. |
| dates | `YYYY-MM-DD`, a real session, never after `ctx.asof` |
| hover | `title` (<= 48 chars) required, `text` <= 160 chars; facts allowed (prices, dates, % moves, volume multiples) |
| text | never: odds, record, n=, random, score, ATR, R multiples, stop, target, size, position, persona names. Say "a close under X ends it". |

**Budget (desktop, `C.BUDGET`)**: see `C.BUDGET` (v7: sr 10, trend 4 with at most 2 channels, pattern 4, candle 8,
cycle 12, gap 50). Over it the composer keeps your highest `priority`; return what you mean to draw, ranked.

**Vocabulary** (`C.LABEL_RES`): S/R `R 433.23` / `S 338.30–342.99` (en dash) · pivot `Pivot 360.83` · trend
`C.TREND_LABELS` · pattern `Flat base Nw`, `Cup Nw`, `Cup w/ handle Nw`, `Double bottom Nw`, `Flag Nd|Nw`,
`High tight flag Nw`, `PEG flag Nd|Nw`, `Base Nw` (`C.pattern_label`) and setups `C.SETUP_LABELS` · candle
`C.CANDLE_LABELS` · cycle `C.CYCLE_LABELS` · gap `<C.GAP_WORDS> M/D` (`C.gap_label`) or `Gaps M/D + M/D` (`C.gaps_label`).

## Helpers to use (common.py)

- Series and volume: `C.true_range(S)`, `C.atr_prior(S, k)` (the PRIOR bar's Wilder ATR: candle and gap thresholds),
  `S.atr[k]` (levels, lines), `C.avg_volume(S, k, n=50, min_n=10)` and `C.vol_mult(S, k)` (the IPO fallback is the
  `min_n`), `C.ema`, `C.sma`.
- Swings: `C.fractal(S, f, kind="H"|"L"|"both", k_end=None)` -> `Swing(k, p, kind, f, confirmed=k+f)` (only confirmed
  swings; ties allowed; your area keeps its own `f`), `C.fractal_order`, `C.reaction`, `C.approach`, `C.zigzag(S, mult)`.
- Regime: `ctx.regime` (do not recompute "Downtrend" yourself).
- Text: `C.px`, `C.rp` (rounding for geometry), `C.md(date)`, `C.check(s)`; label builders `C.sr_label`, `C.pivot_label`,
  `C.pattern_label`, `C.weeks`, `C.gap_label`, `C.gaps_label`.
- Contract: `K.mark(...)`, `K.validate_mark(m, asof, dates)` (call it in your tests on every mark you build).

## Running your area locally (small python, never pytest here)

```sh
set CHART_IQ_BARS_DB=C:/data/bars.db
set PYTHONPATH=C:/Users/Patrick/uct-worktrees/chart-iq-v5
python -c "from api.services.chart_iq.v6 import compose; p = compose.analyze('TSLA', debug=True); print(p['areas']['sr'], p.get('debug'))"
```

`debug=True` adds `debug.errors` (your exceptions), `debug.dropped` (marks the validator refused, with the reason) and
`debug.capped`. `compose.analyze(ticker, asof='2026-09-15')` runs point in time; `bars=` runs a fixture.

## Sensitivity levels (v6.13, owner 12/08)

The member sets each area to Off or a level 1-5 (default 3). Every shipped mark carries `sens`, the lowest level it shows
at; **compose stamps it, never the area** (`stamp_base_sens` / `stamp_extra_sens`, the count ladders in
`C.BUDGET["sens"]`). Your `marks` are the level 1-3 read and must stay what you draw today: compose ranks them by
`priority` (level 3 never trims them). Return the weaker candidates your soft gates drop (a cap, a trim, a recency or
score floor; never a hard rule, never a made-up mark) under `"extra"`, each with `sens` 4 (mildly relaxed) or 5 (the
widest), ranked by `priority` below your drawn marks. Compose runs them through C1-C15 beside the drawn marks (they lose
every tie) and ships them in the same payload, so the client switches levels without a refetch. The plan card, Focus and
the state row read only the default level (`compose.at_default` / `default_areas`). Today: sr (select() with
`SENS_RELAX`), trend (the candidate pool through `line_geometry`), pattern (past named bases cut by count / distance /
downtrend), candle (select() with `SENS_RELAX`), cycle (deduped stages the sparse read leaves out); gap has none (the
non-key gaps are its levels 4-5).

## What the composer does to your marks (U7, compose.py)

After the per-area cap the composer applies C1-C5 (see the compose.py docstring). It may: remove an S/R mark absorbed
into the pivot (C1, evidence in the pivot's `detail.absorbed` + hover); drop a trend mark inside a named pattern or
reduce a channel to `Uptrend line` / `Downtrend line` with the same id (C2a/b); add `yields_to` (C2c Base box -> channel,
C3 catalyst / plain-gap candle -> gap, C5 cycle / candle / trend text); append a sentence to a hover; turn
a box given as top rail `pts` + bottom rail `pts2` into 4 corners (pattern: emit the corners yourself); split a shared
`Gaps M/D + M/D` label into two `Gap M/D` when the pair is no longer two drawn bands. Your area test should compare
marks by id / geometry, not whole dicts, when it runs through the composer.

v11 (judge 12/08 defects 2-5) adds, after C1: C14 hygiene (two same-direction trend marks within 1 ATR at the right edge
are one; a trend line at a level's price drops the unstructural level; a level the last 15 bars made within 0.25 ATR of
the close goes unless `detail.structural` is a hold kind or it has 3+ tests; two horizontals within 0.5 ATR are one tag)
and C15 (a pivot the close has left 3+ ATR and 8% below is not drawn; an unnamed range box over 100 sessions or 30% deep
is not drawn). Inside the areas: trend.find passes every line through `trend.line_geometry` (3+ touches or 15+ bars, or
the short trigger line off the latest swing high; never a rising line on the last 3 bars); sr.find tags
`detail.structural` (`sr.tag_structural`) and adds the prior-day / inside-day high trigger (`sr.trigger_level`,
`detail.trigger`); pattern brackets put their top at the shelf (`pattern.shelf_top`), not a 1-2 day spike. The
projection reach is `compose.PROJ_MAX_BARS` = 10.

## Settled (lead, U7)

- Gap labels carry M/D without a year, also for an earlier year; the year is in the hover (`C.md(d, ref=ctx.asof)`). The
  label sits at the band's left end, on the gap day, so the chart's own date axis places it.
- `Breakaway gap 11/24` / `Breakdown gap 12/31` stay at 19 characters (`C.GAP_LABEL_MAX`).
- v7 (12/07): the word "EP" is gone from the vocabulary and refused by `C.check`; catalysts are `PEG`, `ER Gapper`,
  `ER gap down`, `HVE`. C4 is retired: every unfilled gap is drawn (Deepvue); an S/R band over a gap only names it in its
  hover. Confirmed earnings dates reach `ctx.opts["earnings"]` from `pipeline.earnings_dates` (calendar_dates.db).

## r13 (v6.14, owner grade 5.3/10)

- Focus (`compose.focus_marks`, client `focusMarks`) adds the top-priority trendline and one second support (structural
  first, more than `FOCUS_SUPPORT2_ATR` from every drawn horizontal, within `FOCUS_SUPPORT2_DEPTH` of the close).
- `compose.declutter`: a candle / cycle / pattern event marker shows at levels 1-3 only from the last
  `DECLUTTER_SESSIONS` sessions and not older than the current base (Exhaustion ext., Inside day, the plan's trigger mark
  and the latest catalyst within 40 sessions keep their own rules); the rest ships at level 4 / 5 inside the ladder.
- `pattern.name_from_rails` names every two-rail pattern; `cycle_now.state` reads the leg as a state; the wedge drop is
  a level-4 mark; a structure stop is always under the tight stop (`plan.find_structure`).

## r15 hardening (v6.15, two 100-stock stress audits)

- Bad data (H1): the pipeline runs `bars_sanitize.sanitize_daily_bars` on its read; `common.data_break` finds an
  unadjusted split / reverse split, a run of missing sessions or a +300% day in the window; compose reads only the
  sessions after it, `payload.notice` and the read line say so, and the plan is withheld.
- Tapes: `common.pinned` (a month of sub-0.6% days in a narrow range: read says pinned, compose C16 drops the setups,
  no plan) and `common.extreme` (ADR over 15% or under $3: `regime` reads the 10/20 EMA, levels only, no plan).
  `regime`'s Uptrend also needs the close not under a falling (or overhead) 200-day.
- States: `pattern.today_state` re-checks every breakout against today's close (buy zone only pivot..+5%, failed is
  dated, a bear pattern "broke down" only under its level); in a downtrend a breakout is "broke out" with no buy zone.
  A failed past base price closed back over reads "reclaimed"; level 1 is the current pattern's only.
- Geometry: high tight flag pole +100%, double bottom undercut at most 5%, flat base at most 15% (`name_guard`),
  ascending base pullbacks 10-20%, inverse H&S pivot capped at the higher neckline peak, no classic pattern across a
  catalyst gap (`gap_inside`), one current shape per span (`same_span`), triangle names hold a day (`hold_name`,
  pattern now USES_PREV).
- Plan (`plan.withheld`): no long trigger on a data notice, pinned / extreme tape, downtrend, broken-down bear pattern,
  failed bull pattern, the cycle's extension / bear / chop phases or its "too wide / no longs / no edge" words, or 2+
  ATR over the 10 EMA; the cycle's "next buy is a pullback to X" is the trigger (source "pullback"); a stop within
  max(0.25%, 0.2 ATR) is noise (next swing low, else `stop_note` and no size); a room under the risk is said.
- Compose: the window's biggest gap event always shows at the default level (`biggest_event`); yields_to resolves only
  against marks at the yielder's level or lower (raising a level never hides a mark); a trend line that disagrees with
  a pattern rail from the same anchor goes (C17); S/R levels keep yesterday's id (`sr.hold_identity`); far S/R (50%+)
  is level 4; ladders S/R 2/3/6/9/14, gap 1/2/3/6/50.

## r17 STRUCTURES round (v6.16, the structure example library as a permanent eval)

Every rule below was kept only after both lab gates (the v8 truth set and the structure library's train split: no
structure's level-3 recall down by more than max(2 points, 1 example), no near-miss / confusable false-name rate up by
more than 5 points) and only when it moved its target structure.
- Bear side (`pattern._edge_bear_flag`, read()): a bear flag at the right edge (a 15%+ / 3.5 ATR drop within 5 weeks,
  a 3-20 session bounce retracing <= 50% on a rising or flat floor, price under the 21 EMA or the 50-day) is "Bear flag"
  (role bear); a rising wedge / H&S top is a second mark beside a bull base that has not broken out while price is weak
  (a bearish second is not demoted by the same-span rule).
- Double bottom (`_edge_double_bottom`): a W whose second low is in the last 5 weeks, price over its midpoint, beats a
  falling wedge / descending triangle laid on the same lows; a W after a shallower advance counts near the 52w high.
- Flags: a flag under 4 sessions (was 5) may lay its floor on the pole's last lows.
- Cup with handle (`_cup_with_edge_handle`): an edge flag at the cup's rim, in its upper half, <= 15% deep is the handle.
- Candles: the kicker outranks the other team words and a plain gap reading of its bar; a pattern setup marker never
  takes a candle's label (C5).
- Failed breakout: a dated "Failed breakout" marker (role bear) on the first close 3%+ under the pivot within 15
  sessions of the breakout (FAIL_CUT 8% stays the base's own fail rule); a failure price has reclaimed is level 4.
- PEG / ER Gapper: an inferred report gap prints its word when 2+ earlier reactions sit 63 +-4 sessions apart in a chain
  before it (hover: inferred); the HVE word stays on its day; a rhythm-only PEG is no flag pole. Never "EP".
- 3 weeks tight: a pattern line over 3 ISO-week closes within 1.5% after a 20%+ advance (uptrend); dropped on a pinned
  tape (C16). Slingshot, Exhaustion gap and the gap-type words (Breakaway / Runaway gap, Island) are built and tested
  but OFF (`SLINGSHOT_ON`, `EXHAUSTION_ON`, `gap.GAP_TYPES_ON`): their false names failed the gate; owner to rule.
- Base ladder: a 20-22 session range <= 15% deep after an advance is a Flat base, not a flag.

## r18 (v6.17, the weakest structures of the library)

Same gates as r17 (truth set; structure library train split: no level-3 recall drop over max(2 points, 1 example), no
false-name rate up over 5 points). Each rule has a switch in pattern.py and was switched on in its own gated commit.
- Coarse swings (`_coarse_swings`): a percent zigzag at the classic-pattern scale (2.5x the median ATR% of 500
  sessions, kept in 4-15%). The 1.5-ATR swings (`swings`) cut a 4-month wedge or a shoulder into several swings.
- Rising wedge (`_rising_wedge`, `RW_ON`): regression lines through the highs and the lows of the last 6 coarse swings
  from the lowest swing low in them (`RW_FROM_LOW`); top +3%+ (flatter is an ascending triangle), floor +4%+ and faster, converging under 75%, 90% of
  closes within 0.5 ATR of the rails. Role bear, the floor is the breakdown level.
- H&S top / inverse H&S (`_coarse_hs`, `HS2_ON`, `IHS2_ON`): five alternating coarse swings, the right shoulder in the
  last 20 sessions, the head 3%+ beyond both shoulders, shoulders within 10% and 1/3-3x in time, a 12% move into it,
  price at the neckline (top: at most 2% over it; inverse: at most 5% under). A right shoulder on lighter volume is
  said in the hover.
- Placement: a rising wedge or H&S top is the read when nothing else is, else a second mark (`WARN_SECOND`) ranked at
  `WARN_PRIORITY` 74, under the setup, the words and a recent catalyst (at 88 it pushed 3 weeks tight to level 4). An
  inverse H&S is the read when nothing else is, else a second (level 4 beside a bull read on the same span).
- Pennant (`_lsq_pennant`, `PN_ON`): a 4+ session edge flag whose regression line through every high falls 0.03+ ATR a
  session and through every low after the high rises 0.03+, converging under 60%, is a Pennant drawn on those rails.
- Flat base name guard reads the reported depth (from the higher of the left high and the pivot) (`FLAT_GUARD_PIVOT`).
- Measured and OFF: the bear-flag pole guard over the 200-day (`BF_UP_POLE` 0; at 3 it cut library bear flags 45.6 ->
  37.8%).

## r19 B1 (v6.18, facts on the chart)

Facts, never a score: each is a check that passed or did not, a date, or a percentile of the chart's own history. One
module, `v6/facts.py`, pure; the held RS reads reach it through `ctx.opts` (the pipeline computes them).
- Breakout day (`facts.breakout`, item 1): on the current bull base's pivot (`detail.breakout`, the hover) and on the
  Breakout setup marker: volume against the 50 sessions before it, where it closed in its range, whether it opened over
  the pivot, and whether the RS line made a new 52-week high that day (`ctx.opts["rs"]["nh"]`: the dates
  `relative_strength.compute_phase1_columns` marks rsNH; absent = not said). `detail.pivot_state` = active / extended /
  failed / broke out (downtrend) with the day it began; the pivot's hover title carries the date when not active.
- Fact row (`payload.facts`, contract OPTIONAL key, item 3/6/10): the 8 trend-template checks (`template`, ok True /
  False / None; RS 70+ from `ctx.opts["rs_rating"]`, the nightly rating `context.read_rs_rating`; never a "k/8"), the
  stage on the 30-week average of ISO-week closes with the week its run began (`stage`; 2 = over a rising 30-week, 4 =
  under a falling one, 1 / 3 the flat stretch after a 4 / a 2; a one-week interruption does not restart it), and the
  tightness: the last 5 sessions' range as a percentile of the past year's 5-session ranges (`tight`; a window holding a
  gap day is left out of the reference, and a gap in the current window reads only the sessions after it, 3+, else none).
  `facts.items` [{key, text}] is what the client lays out; the contract runs every text through `C.check`.
- Short history (item 10): under 252 bars with no data break, `facts.history` says so, the 52-week / 200-day checks are
  None and the stage needs 34 weeks. 192 short-history charts (every bars.db name under a year + 5 IPOs cut at 25-260
  bars) build with no area error and a non-empty read.
- 3 weeks tight is a plan trigger candidate (`plan.TWT_ADDON`): a move over the tight weeks' high joins the earliest
  valid call rule as a setup (fail price: the tight weeks' low).
- Ants (12+ up closes of the last 15, `facts.ants`) is a now-chip word only. Upside reversal, Outside day and Oops
  reversal reach the now chip through `candle_now` (the candle area's own detectors). Slingshot, Exhaustion gap and the
  gap-type words stay OFF.
- The RS line in the context strip is `relative_strength.compute_phase1_columns` (rsNH / rsNHbeforePx); the v4 copy
  (0.999 tolerance, 63-bar lookback) is gone. `context.adr_pct` reads `common.adr_pct_at`.

## r19 B2 (v6.19, holding the stock + state over time)

Dated facts for the trader who already owns the stock, never advice words ("sell", "exit" never appear).
- Health marks (`v6/health.py`, item 2): cycle-area markers (role bear, over the bar, `detail.kind = "health"`), at most
  one per family, its latest causal event inside 126 sessions. 50-day break (first close under the 50-day after 20+
  closes over it, on the heaviest down-day volume of that run and 1.0x+ the 50-day average); 10-week break (a COMPLETED
  week's close under the 10-week line after 6+ weeks over; the running week is never judged); Climax run (the largest
  up day since the advance's low, at a 52-week high, 25%+ in 15 sessions after a 50%+ advance; the opening gap is a
  number in the hover, the word "exhaustion" stays OFF with `EXHAUSTION_ON`); Largest down day (since the latest
  breakout on the chart: the pattern area's `breakout_d`, one authority); Far over 200-day (first close of the run
  70%+ over the 200-day, with the peak); Late-stage base (the pattern area's base count, 3+). A split-artefact bar
  (sr's split rule) and averages reaching over one are never an event. Sensitivity: each family has a home level (the
  50-day break 2, the rest 3); only the strongest LIVE mark (an event in the last 20 sessions, or a state that still
  holds) shows at its home level, the next live ones at 4, the rest at 5. The cycle ladder holds at every level: where a
  level is full, the oldest level-4/5 history steps up a level (off level 5 it is not shipped); nothing a level <= 3
  shows moves. The strongest live fact is also the fact row's `health` item; `facts.health` lists every event. The
  client draws them as a hollow bear diamond and never paints the cycle ribbon with them.
- Base count (`pattern._stage`): a bear leg in the market (SPY's held closes, `ctx.opts["market"]["closes"]`, the
  pipeline routes them in; a close 15%+ under its 252-session high close, `pattern.BEAR_DD`) after the prior base ended
  and before this one ends restarts the count at 1. Without held market closes (lab bars-only runs) nothing changes.
- Life stage (`facts.life`, item 8): forming (since the base start) -> actionable (closes within 5% under the pivot) ->
  triggered (the breakout session and the next) -> working | extended (pivot_state's date) -> failed (pivot_state's
  fail day) / expired (a past base that neither failed nor worked, the day it left the current read, 15 sessions
  after its breakout). Built on `pivot_state` (one reading of the close against the pivot); on the pivot's and the
  shape's `detail.life` as {stage, since, path: [{stage, d}]}. "A refit gets a new id" was built (the anchor bar in
  the pivot id) and measured: +11 on-off-on flickers on each 100-stock rotation (fits that alternate between two
  anchor bars day to day), so the id stays `pattern:pivot:<base start>` and the anchor bar is `detail.pivot_d`. The
  alternating fit is the defect to fix (pattern hysteresis). After a breakout the pivot price is frozen where the
  namer pins it (triangles and wedges at the breakout bar); a flag re-fits each day.
- S/R touch count and recency (item 9): `detail.touches`, `reactions` (pivot turns among the touches), `last_touch`,
  `last_ago` (sessions); the hover head says "Tested 4 times since Mar 3, last 41 sessions ago". Ranking: the level
  strength already counts recency-weighted touches (`_w`) and subtracts the age of the last touch (`AGE_PEN`); an extra
  `RECENT_REACT_BONUS` for a reaction in the last 63 sessions measured -1.7 truth objects on the Focus S/R row at 0.4,
  so it ships at 0.0 (the knob stays for the lab).
- Request cost (B1 follow-ups): the RS columns are computed once in the pipeline and handed to the context strip
  (`context.build(rs_cols=...)`); SPY's bars come from a 5-minute per-session cache (`pipeline._spy_daily`) instead of
  a 1260-bar read per chart; `common.avg_volume` is O(1) over prefix sums kept on the Series (it was ~300k 50-bar
  slices per chart, the largest single cost).
- Bars: `common.clean` drops any bar whose open / high / low / close is not a finite number and zeroes a non-finite
  volume before v5's cleaner (a NaN price passed its truthiness test, reached the payload, and the route's JSON
  encoder refuses NaN: a 500).

## r19 B3 (v6.20, reference lines)

A seventh area, `ref` (client switch "AVWAP & weekly levels", Off | 1-5 like the others; a member's saved levels from
before it keep every saved level and get the new switch at the default). It has no `find`: `compose.build_ref` calls
`v6/ref.py build(S, ctx, areas)` after the cross-area pass and before the plan, because it reads what the other areas
found. Ladder `BUDGET["sens"]["ref"]` = [1, 2, 3, 4, 4]; desktop budget 3, phone 1.
- Anchored VWAP (item 4), at most two lines, each the ONE authority `indicator_compute.compute_avwap_raw` (an instant
  anchor at the session; daily bars; no second formula). `event`: the latest PEG / ER Gapper / HVE session in the window
  (`pattern._events`, now memoised on the Series with `_suspects`, so the pattern area and the lines read one answer).
  `anchor`: the 52-week high while the close is 8%+ under it and at most 5% over that line (a correction: the line to
  reclaim), else the base low (the
  lowest low since that high, else of the last 63 sessions; "undercut low" when it took out a swing low of the 40
  sessions before it and price closed back over it). Price alone decides, so the choice moves only when price does
  (choosing by closes against the line flickered in the rotation). A second line on the first one's anchor or within
  0.25 ATR of it on average over the sessions both cover is not drawn. Type `line`, one `pts` point a session; labels
  `AVWAP PEG | ER Gapper | HVE | 52w high | undercut low | base low`; the hover says the anchor and its date,
  where price is against the line and since when; `detail.kind = "avwap"`, `slot`, `anchor`, `anchor_d`, `now`.
- AVWAP reclaim: `plan.find_trigger` candidate 7 (source `avwap`, label "AVWAP reclaim"): a default-level AVWAP within
  1.5 ATR (and 15%) over the close that price closed on or over within 10 sessions, with no drawn resistance over it
  closer than the trigger-day risk; its fail price is the low since it lost the line; it joins the earliest-valid-call
  rule; a pivot / setup / trigger level within 1 ATR over it keeps the call (the AVWAP moves every session).
- Weekly levels (item 13), from the ONE weekly resample (`bars_fetch._resample_weekly_iso`): a completed week's high (low)
  over (under) the two weeks each side with no completed weekly close through it since, within 20% of the close; the
  LATEST high and the latest low (latest, not nearest: the pick changes when a week completes, not when the daily close
  moves), labelled by the side of the close they sit on. The running week is never judged (a Friday as-of completes it). The level is anchored on the
  DAILY bar that made the week's extreme (`d0`), never on the weekly bar's date (the calendar Friday: a holiday, or a day
  after the as-of). Within max(0.5 ATR, 1%) of a default-level S/R level or the pivot it JOINS that mark
  (`detail.weekly` + one hover sentence; the client's tag adds "· W"). Otherwise a `level` labelled `W R 123.45` /
  `W S 98.10` (a level-4/5 S/R extra at its price gives way to it: the extras never move the default level), tagged (TAG_TYPES gains ("ref", "level")), long-dashed (`STYLE["ref"]["weekly_dash"]`); the overhead one
  is the level-3 one when a swing high is drawn, the other level 4.
- Volume-by-price shelves (item 14): `v6/vprofile.py` is a line-for-line port of
  `app/src/components/chart/volumeProfileCompute.js` (parity cases in `tests/test_chart_iq_v6_b3.py`). `sr.add_shelves`
  takes the point of control and the top 2 high-volume nodes (>= 55% of the POC row) of the last 252 sessions (40 rows,
  from the split start): a shelf within max(tolerance, 0.5 ATR) of a candidate level JOINS it (tag `vp-poc` / `vp-node`,
  `detail.shelf`, a hover phrase; its strength is its own, `VP_HOST_BONUS` off: on, it re-ranked levels the rotation
  then found drawn off their touches), else it is its own candidate on a real price (the high or low of the year inside
  the row nearest its middle, one `P` touch) with `VP_BONUS` as its strength. No histogram. sr's own log-binned `Profile` stays the internal heavy-volume bonus.
- The two authorities are imported lazily (heavy imports the web process already holds); without one there is no line,
  never a local formula. The lab loads them beside an extracted engine (`lab/.../eval/authorities.py`).

## r19 B4 (v6.21, context chips from the existing authorities)

No new area and no new payload key: everything rides `payload["context"]` (v6/context.py), built by the pipeline from
held reads, each from ONE existing authority and cached per session (never per chart). Each strip item is
`{key, text, title?, dot?}`: `title` is its hover sentence (<= 160, passes `common.check`), `dot` the RS line's blue dot.
A fact that is not held is left out (no empty chip); a held read more than `STALE_SESSIONS` (1) sessions behind the chart
says "(as of M/D)" in its text.
- RS line (item 5): `relative_strength.compute_phase1_columns` (unchanged since B1) and the authority's own `last_rs_high`
  and `DEFAULT_LOOKBACK`; nothing here defines an RS line. `rs_line.last_high` {d, before_price, ago}: the latest rsNH (the
  blue dot), shown while `RS_RECENT` (5) sessions old or newer ("RS line new high[ before price][ M/D]"). Else
  `rs_line.divergence` {d, rs_off_pct, ago}: the authority's pxNH (price at its 52-week high) on a day the RS line sat
  `RS_DIV_PCT` (3%)+ under its own 52-week high, in the last `RS_DIV_SESSIONS` (10), no RS new high since ("Price high
  M/D, RS line 4.1% under"). B1's breakout-day "RS line new high that day" stays in the pivot card only.
- Market (item 7): `breadth_monitor.get_history(90, end=)` (the Monitor's own default window, one shared 5-minute cache
  entry; point in time for a past date): the newest row's `qqq_dist_days` / `spy_dist_days` (the Morning Wire's count) and
  the newest `is_ftd` (O'Neil, `breadth_bottoming`). The regime label only for the latest session, read with
  `voice_regime_held.held_regime` (never computed, never a vendor call) in `voice_regime_classifier.label_of`'s words.
  "Market: <label>, FTD 11/26, 4 dist. days" (Nasdaq 100 count; the hover gives both). POWER TREND IS NOT SHOWN (owner
  direction 2026-04-17, pending a ruling).
- Group (item 12): GRPS's rank as before (`read_group_fields`, latest session only) plus, from `group_stats.held_answer`,
  the industry's name and its breadth shares (over the 50- / 200-day, within 5% of the 52-week high) in the hover, and
  the 4-week rank change in the text ("Group 12/197, up 19 in 4w"). Leaders setting up: the group's members on the
  nightly at-a-trigger list (`state.scan`, `daily.MAX_DIST_ATR`, the Tonight list's read) with an RS rating of
  `LEADER_RS` (80)+, at most 3 ("Leaders setting up: AAA, BBB"). GRPS holds no group STAGE: none is shown (no second
  authority invented here).
- The nightly pack is built on the build PC, which holds no Breadth Monitor, GRPS answer or pack state: the route re-reads
  the market / group / leaders on the serving pod for a packed read (`pipeline.v6_rehold` -> `context.rehold`).
Owner additions 12/09 (each gated):
- (a) `pattern._hs_prior_ok`: an H&S top needs an advance of `HS_PRIOR_ADV` (25%) from the lowest low of the 60 sessions
  before its left shoulder, or the shoulder over a 200-day that rose over the prior 22 sessions; an inverse one a
  `HS_PRIOR_DEC` (25%) decline into its left shoulder (both coarse-swing and edge readers).
- (b) `health.largest_down`: 1.5x+ the 50-day volume (`DOWN_VOL`, was 1.0) and, when SPY's closes are held
  (`ctx.opts["market"]`), at least `DOWN_VS_MKT` (2x) the market's drop that day.
- (c) Focus (`compose.focus_marks` / client `focusMarks`): the ref area joins `FOCUS_AREAS`; the AVWAP behind an "AVWAP
  reclaim" trigger is the trigger item; else the one reference line (AVWAP's today value, a weekly level's price) nearest
  the close within `FOCUS_REF_ATR` (1 ATR) is drawn, outside the `FOCUS_MAX` items.

## r19 B6 + B7 (v6.22, level 5 sees everything; the named setups and signals)
Owner grade 12/09 6.1/10: "even the highest sensitivity misses a lot of stuff and doesn't include a lot of really important
concepts". Measured: level 5 added marks, not recall, because `pattern.read` kept one current shape + a runner-up and threw
every other detected shape away at every level.
- B6 (`pattern._level5`, `L5_ON` / `L5_MAX` 10): every shape a detector found (`read()["pool"]`: segments, extra, inner,
  classic, flag, cup w/ handle, edge lines, flat top, double bottom, bear flag, H&S, rising wedge, inverse H&S) that no level
  drew ships at sens 5, newest first, deduped against drawn shapes by name + half the span. Slingshot and exhaustion gap
  (off at levels 1-4) show at 5. `BUDGET["sens"]["pattern"]` level 5: 6 -> 16. Levels 1-4 never change.
- B7, the `concepts` area (`v6/concepts.py`, switch "Setups & signals", `FLOORS` 60): dated markers, `sens` by age
  (3: the last `LIVE` 3 sessions, 4: within `RECENT` 20, 5: the window), at most `MAX_PER_CONCEPT` (3) of each kind.
  `find` returns the level-3 marks bare (compose stamps `sens`) and the rest as extras with their hint.
  Kinds (detail.kind / kind_label): ma_pullback, launch_pad (+ bear pad), reclaim (50- / 200-day), higher_low (d1 / d2),
  go_signal, dry_up, stage1, power_trend (Webster; owner 12/09 reversed the 2026-04-17 "not shown"), shakeout3,
  dr_buyback, stalling (level 4+). `OFF` / `CONCEPTS_ON` are the engine switches; the client's `layers.off` (saved with
  the levels under `uct.chartIq.sens`) hides a kind per member, one tick box per kind the chart has.
- Every hover passes the contract's banned words (a launch pad that said "ATR" was dropped whole before v6.22).
- Round 2: slingshot_setup (live state, trigger = the 4-EMA of the highs), delayed_er (confirmed report dates only),
  rubber_band, capitulation, rs_new_high (the RS line from the held SPY closes). `MIN_LEVEL` demotes a concept that fires
  on too many charts: higher_low shows at level 4+ (lab control: recall 42% vs 35% on uncalled dates).

## r20 B6b (v6.23): trend level 5 shows every pool line

- `trend.sens_extras` keeps the level-4 pass (12 pool lines through the v11 proof) and adds `_level5_lines`: up to
  `SENS5_MAX` 12 more of the first `SENS5_POOL_CAP` 40 pool lines, without the proof (a 3-8 bar flag line has neither
  3 touches nor a 15-bar span). A line is dropped only when it IS a shown line (`_pool_dup`, or the same two anchors).
  These carry `detail.l5` and `sens` 5. Switch: `SENS5_ALL`.
- `compose.c14_hygiene` (C14a): an `l5` line ending at a drawn line's price is that line only when its start agrees too.
- Ladders: trend level 5 8 -> 20, cycle level 5 14 -> 24 (cycle filled 14 on the average chart).
- Lab (train, 104 charts, level 5): trend recall 47.8% -> 61.3% (55/88 trader lines), 3.0 -> 9.5 lines per chart.
  A tangent-line generator (major high across the lower highs) was tried and dropped: 60.7%, more clutter.

## r20 B9 (v6.24): Oops trigger (Setups & signals)

- `concepts.oops_trigger`: opened under the prior session's low and traded back over it (the trader's intraday Oops;
  the close need not hold). Only on the last `OOPS_LIVE` 2 bars (older ones fire on most charts). Label "Oops trigger",
  kind `oops_trigger`, bull. The candle area's closing "Oops reversal" is unchanged.
- Lab, half A: Oops calls 10.0% -> 67.5% recall, 20.0% on the same tickers' random dates (lift 3.4).

## r20 (v6.25): Go signal shows at level 5 only

- `concepts.MIN_LEVEL["go_signal"] = 5`: on the sealed half B it fired on 8% of the calls and 12% of random dates (an
  intraday read the daily bars cannot see). Demoted, never deleted (owner rule).

## r20 C19 (v6.26): one idea, one mark per bar (pre-review audit, 95 charts)

- `compose.c19_concept_said_once` (in `cross_area`): a Setups & signals marker whose idea another area already names on
  the same bar is dropped (`CONCEPT_SAID`: MA pullback vs "Pullback 21 EMA", Oops trigger vs "Oops reversal", slingshot,
  capitulation); a candle mark with the same label as a pattern marker on the bar ("Inside day") yields to the pattern.
- Cycle level 5 back to 14 (the v6.23 raise to 24 added ~9 marks a chart with no measured gain).
- Audit (v6.25 -> v6.26): same-idea pairs on one bar 7 -> 0 at level 3; bars with 4+ markers at level 3 15 -> 11;
  level 5 marks per chart 91.6 -> 82.7 (v6.21: 52.9). No hover-text defects; 0 invalid payloads; 0.33 s median a chart.
- `concepts._one_per_episode` (`EPISODE` 5 sessions): the same Setups & signals kind again within 5 sessions is one
  episode and only its newest mark is drawn (Higher low d1 then d2; a pullback two days running). Audit: 66 of 281
  higher lows and 30-44 of the pullbacks / dry-ups / launch pads were such repeats. Half-A recall unchanged
  (day1/2 42.5, launch pad 37.5, pullback 95, oops 67.5, slingshot 72.5, stage 1 37.5).
- Lab note: the context strip's "RS line x% under" chip (master) matches the scorer's rs_leader regex on most charts
  (rs_leader null 20 -> 60%); read rs_leader through that.
