// SC-6 scanning → execution: "run my momentum scan and open the top 4 that are within 5% of their highs on a 2x2".
// Stacked on #3802 (the exclude-symbol gate): its reader of the member's set-aside symbols is REUSED here, never duplicated.
//
// One composed plan the model writes from general capabilities (no phrase reader):
//   screener.run {base: <saved id>, filters: [the post-filter], sort_field: <the rank>, as: "screen1"}
//   → chartGrid.set {symbols: {from: "screen1", top: 4}, layout: "grid"}     (an explicit grid shape)
//   → or widget.addCharts {symbols: {from, top}}                             (charts placed in free space, as before)
// What this family adds, and these tests pin:
//   (1) chartGrid.set takes a screen's (or a list's) ordered results, {from, top}, like widget.addCharts: nothing runs before
//       Apply; at Apply the screen runs once, fresh, and its first N fill an even grid (the board's charts reused first);
//       a grid of more than MAX_GRID_CHARTS, or "all of them", is refused or asked BEFORE any card, nothing run;
//   (2) "the top 4 … but not T12": a set-aside symbol is skipped BEFORE the top-N cut (the next in the screen's order takes its
//       place), read by #3802's own reader (chartRail.symbolsSetAside); it is said, and #3802's gate stays the backstop.
// The harness engine applies the wire filters and sort to a synthetic universe (T01..T18: adr_pct 2+i, chg_pct_3m 30+2i,
// dist_52w_high_pct -0.4i for T01–T12). Momentum Scan (ADR > 5%) + within 5% of the high (≥ -5%) → T05..T12; by 3-month
// change, highest first → T12, T11, T10, T09, T08 … No market values.
import { describe, it, expect } from 'vitest'
import { replay } from './qa/capabilityRegression/testing/run'

const SCREENS = [{ id: 7, name: 'Momentum Scan', spec: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }] } }]
const seed = { screens: SCREENS, sortRows: true }
const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const RUN = (args) => ({ action: 'screener.run', target: '$screener', args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, ...args } })
const SCREEN = RUN({ base: '7', filters: [F('dist_52w_high_pct', 'gte', -5)], sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' })
const GRID = (top, extra = {}) => ({ action: 'chartGrid.set', target: '$board', args: { symbols: { from: 'screen1', top }, timeframe: null, layout: 'grid', new_charts: null, watchlist: null, replace: null, ...extra } })
const CHARTS = (top, from = 'screen1') => ({ action: 'widget.addCharts', target: '$workspace', args: { symbols: { from, top }, timeframe: null, chart_type: null, exact: null } })
const NO_SCAN = ['^POST /api/screener/scan', 'screen\\.run']
const READ = '^POST /api/screener/scan .*"key":"adr_pct".*"key":"dist_52w_high_pct","op":"gte","min":-5.*"sort":\\{"key":"chg_pct_3m","dir":"desc"\\}'

describe('a screen\'s top N on an explicit grid (chartGrid.set fed by {from, top})', () => {
  it.each([
    'run my momentum scan and open the top 4 that are within 5% of their highs on a 2x2',
    'momentum scan, only names within 5% of the high, best 3 month change first, top four in a 2 by 2 grid',
    'put the 4 strongest 3-month movers from my momentum scan that are near their highs (within 5%) in a 2x2',
  ])('%s', async (say) => {
    await replay({ board: 'SCAN', seed, steps: [{
      say, model: { disposition: 'propose', ops: [SCREEN, GRID(4)] },
      // the card: the saved screen named, the grid said; nothing has run, nothing changed
      expect: { proposal: true, unchanged: true, proposalSays: ['Momentum Scan', 'top 4', '4 charts in a 2×2 grid'], noCalls: NO_SCAN },
      approve: true,
      // Apply: ONE fresh scan; its first four, in order, fill an even 2×2 (the board's chart reused top-left)
      afterApprove: { receipt: true, reads: [READ], charts: { count: 4, symbols: ['T12', 'T11', 'T10', 'T09'], sameSize: true } },
    }] }, say)
  }, 40000)

  it('more charts than one grid holds: refused before any card, nothing run', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and put the top 12 in a grid', model: { disposition: 'propose', ops: [SCREEN, GRID(12)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ['more than 9 charts in one grid'] },
    }] }, 'too many')
  }, 40000)

  it('exactly the most one grid holds (9) is allowed', async () => {
    const WIDE = RUN({ base: '7', sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' })        // ADR > 5% → T05..T18
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and put the top 9 in a grid', model: { disposition: 'propose', ops: [WIDE, GRID(9)] },
      expect: { proposal: true, proposalSays: ['9 charts in a 3×3 grid'] }, approve: true,
      // (a 3×3 on this board's height isn't equal-sized: the grid planner's own rounding, said as a 3×3 without "evenly")
      afterApprove: { receipt: true, charts: { count: 9, symbols: ['T18', 'T17', 'T16', 'T15', 'T14', 'T13', 'T12', 'T11', 'T10'] } },
    }] }, 'nine')
  }, 40000)

  it('G5: a board with no room for the grid is refused BEFORE any card — nothing run, nothing written', async () => {
    await replay({ board: 'SCAN_FULL', seed, steps: [{
      say: 'run my momentum scan and open the top 4 that are within 5% of their highs on a 2x2', model: { disposition: 'propose', ops: [SCREEN, GRID(4)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ['no empty space for 4 charts'] },
    }] }, 'no room')
  }, 40000)

  it('two grids in one request: refused before any card, nothing run', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'grid the top 4 of my momentum scan, and also the top 2', model: { disposition: 'propose', ops: [SCREEN, GRID(4), GRID(2)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ['One chart grid at a time'] },
    }] }, 'two grids')
  }, 40000)

  it('"all of them" on a grid: asked how many, nothing run', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and grid all of them', model: { disposition: 'propose', ops: [SCREEN, GRID(null)] },
      expect: { proposal: false, unchanged: true, noCalls: NO_SCAN, says: ['how many charts'] },
    }] }, 'all')
  }, 40000)

  it('Dismiss: nothing runs, nothing changes', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and open the top 4 within 5% of their highs on a 2x2', model: { disposition: 'propose', ops: [SCREEN, GRID(4)] },
      expect: { proposal: true }, dismiss: true, afterDismiss: { unchanged: true, noCalls: NO_SCAN },
    }] }, 'dismiss')
  }, 40000)

  it('the plain chain still places the top 4 in free space (widget.addCharts), post-filter and order kept', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and open the top 4 that are within 5% of their highs', model: { disposition: 'propose', ops: [SCREEN, CHARTS(4)] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN }, approve: true,
      afterApprove: { receipt: true, reads: [READ], charts: { count: 5, symbols: ['NVDA', 'T12', 'T11', 'T10', 'T09'] } },
    }] }, 'addCharts')
  }, 40000)
})

describe('"…but not T12": the set-aside symbol is skipped BEFORE the top-N cut (#3802\'s reader)', () => {
  it('free-space charts: the next in the screen\'s order takes its place — still four, and it is said', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and open the top 4 within 5% of their highs, but not T12',
      model: { disposition: 'propose', ops: [SCREEN, CHARTS(4)] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN }, approve: true,
      afterApprove: { receipt: true, charts: { count: 5, symbols: ['NVDA', 'T11', 'T10', 'T09', 'T08'] }, says: ['Left out T12, as you asked', 'the next in its order took its place'] },
    }] }, 'not T12')
  }, 40000)

  it('on a 2×2: the same four, skipping the set-aside one', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and open the top 4 within 5% of their highs on a 2x2 except T11',
      model: { disposition: 'propose', ops: [SCREEN, GRID(4)] },
      expect: { proposal: true, unchanged: true, noCalls: NO_SCAN }, approve: true,
      afterApprove: { receipt: true, charts: { count: 4, symbols: ['T12', 'T10', 'T09', 'T08'], sameSize: true }, says: ['Left out T11, as you asked'] },
    }] }, 'except T11 grid')
  }, 40000)

  it('fewer left than asked: says so with the count, never pads', async () => {
    // within 1% of the high: T01..T03 (dist 0, -0.4, -0.8) — ADR > 5% leaves none of them; use the raw ADR screen instead:
    // ADR > 17% → T17, T18 only; "top 4 but not T18" → T17 alone
    const NARROW = RUN({ filters: [F('adr_pct', 'gt', 17)], sort_field: 'chg_pct_3m', sort_dir: 'desc', as: 'screen1' })
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'find stocks with ADR over 17% and chart the top 4, not T18', model: { disposition: 'propose', ops: [NARROW, CHARTS(4)] },
      expect: { proposal: true }, approve: true,
      afterApprove: { receipt: true, charts: { count: 2, symbols: ['NVDA', 'T17'] }, says: ['Left out T18, as you asked\\. That leaves 1 of the 2'] },
    }] }, 'short')
  }, 40000)

  it('the LAST screen (a standing source): the card already says it, and the next one is charted', async () => {
    await replay({ board: 'SCAN', seed, steps: [
      { say: 'run my momentum scan with only names within 5% of the high, by 3 month change', model: { ops: [RUN({ base: '7', filters: [F('dist_52w_high_pct', 'gte', -5)], sort_field: 'chg_pct_3m', sort_dir: 'desc' })] }, expect: { says: ['Momentum Scan'] } },
      { say: 'chart the top 4 of those but not T12', model: { disposition: 'propose', ops: [CHARTS(4, 'lastScreen')] },
        expect: { proposal: true, says: ['Left out T12, as you asked\\. The next in its order took its place'] }, approve: true,
        afterApprove: { receipt: true, charts: { count: 5, symbols: ['NVDA', 'T11', 'T10', 'T09', 'T08'] } } },
    ] }, 'lastScreen')
  }, 40000)

  it('a set-aside symbol the cut never reaches changes nothing and is not claimed as left out', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and open the top 4 within 5% of their highs on a 2x2, not T05',
      model: { disposition: 'propose', ops: [SCREEN, GRID(4)] },
      expect: { proposal: true }, approve: true,
      afterApprove: { charts: { count: 4, symbols: ['T12', 'T11', 'T10', 'T09'] }, saysNot: ['Left out'] },
    }] }, 'beyond the cut')
  }, 40000)

  it('no exclusion words: exactly the top four, nothing said about leaving anything out', async () => {
    await replay({ board: 'SCAN', seed, steps: [{
      say: 'run my momentum scan and open the top 4 within 5% of their highs on a 2x2', model: { disposition: 'propose', ops: [SCREEN, GRID(4)] },
      expect: { proposal: true }, approve: true,
      afterApprove: { charts: { count: 4, symbols: ['T12', 'T11', 'T10', 'T09'] }, saysNot: ['Left out'] },
    }] }, 'none')
  }, 40000)
})
