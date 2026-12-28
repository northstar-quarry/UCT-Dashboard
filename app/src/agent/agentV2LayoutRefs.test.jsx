// V2 LAYOUT REFS (C:/w/pl-notes/V2-CHART-REFS-1210.md + both AUDITs' rulings 12-10; DARK, admin): the layout the model is shown
// (grid / neighbors / last_change_charts), the flag-off wire identity, and the verifier that checks the model's chart ids.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { createHash } from 'node:crypto'
import { registerBuiltins } from './builtins'
import { setupPanel, FOUR } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { boardLayout, withLayout } from './capabilities/chart'
import { lastChangeChartsFresh, layoutPositives, asSubjectWords } from './useAgent'
import * as agentClient from './agentClient'
import * as indicatorAuthoring from './capabilities/indicatorAuthoring'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const cell = (x, y, w = 1, h = 1) => ({ cell: { x, y, w, h } })

// ── the layout: neighbors == f(grid); lists, never a pick; no clean tiling → null ─────────────────────────────────────────────
describe('boardLayout', () => {
  it('a 2×2 board: grid and neighbors', () => {
    const L = boardLayout([cell(0, 0), cell(1, 0), cell(0, 1), cell(1, 1)])
    expect(L.map(l => l.grid)).toEqual([
      { row: 0, col: 0, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }, { row: 0, col: 1, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 },
      { row: 1, col: 0, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }, { row: 1, col: 1, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }])
    expect(L.map(l => l.neighbors)).toEqual([
      { above: null, below: [2], left: null, right: [1] }, { above: null, below: [3], left: [0], right: null },
      { above: [0], below: null, left: null, right: [3] }, { above: [1], below: null, left: [2], right: null }])
  })
  it('a 4-wide board with interior cells and a spanning chart: every neighbor listed, none picked', () => {
    // row 0: four charts; row 1: one chart spanning columns 0-1, then two single ones
    const L = boardLayout([cell(0, 0), cell(1, 0), cell(2, 0), cell(3, 0), cell(0, 1, 2), cell(2, 1), cell(3, 1)])
    expect(L[1]).toEqual({ grid: { row: 0, col: 1, rows: 2, cols: 4, rowSpan: 1, colSpan: 1 }, neighbors: { above: null, below: [4], left: [0], right: [2] } })
    expect(L[2].neighbors).toEqual({ above: null, below: [5], left: [1], right: [3] })
    expect(L[4]).toEqual({ grid: { row: 1, col: 0, rows: 2, cols: 4, rowSpan: 1, colSpan: 2 }, neighbors: { above: [0, 1], below: null, left: null, right: [5] } })
    expect(L[5].neighbors).toEqual({ above: [2], below: null, left: [4], right: [6] })
  })
  it('a tall chart beside two: both listed on its side', () => {
    const L = boardLayout([cell(0, 0, 1, 2), cell(1, 0), cell(1, 1)])
    expect(L[0]).toEqual({ grid: { row: 0, col: 0, rows: 2, cols: 2, rowSpan: 2, colSpan: 1 }, neighbors: { above: null, below: null, left: null, right: [1, 2] } })
    expect(L[2].neighbors).toEqual({ above: [1], below: null, left: [0], right: null })
  })
  it('no clean tiling → no layout (overlap, gap, a missing or degenerate cell)', () => {
    expect(boardLayout([cell(0, 0, 2), cell(1, 0)])).toBeNull()                              // overlap
    expect(boardLayout([cell(0, 0), cell(1, 0), cell(0, 1)])).toBeNull()                    // gap in the bounding box
    expect(boardLayout([cell(0, 0, 2), cell(1, 0), cell(0, 1)])).toBeNull()                 // overlap whose area balances a gap
    expect(boardLayout([cell(0, 0), {}])).toBeNull()                                        // missing
    expect(boardLayout([cell(0, 0, 0, 1)])).toBeNull()                                      // degenerate
    const rows = withLayout([cell(0, 0, 2), cell(1, 0)], [{ ref: 'c1' }, { ref: 'c2' }])
    expect(rows).toEqual([{ ref: 'c1', grid: null, neighbors: null }, { ref: 'c2', grid: null, neighbors: null }])
  })
  it('withLayout maps neighbors to the model refs', () => {
    const rows = withLayout([cell(0, 0), cell(1, 0)], [{ ref: 'c1' }, { ref: 'c2' }])
    expect(rows.map(r => r.neighbors)).toEqual([{ above: null, below: null, left: null, right: ['c2'] }, { above: null, below: null, left: ['c1'], right: null }])
  })
})

describe('the config reader: v2_layout_refs is on for `true` only', () => {
  const load = async (v) => {
    const f0 = globalThis.fetch
    globalThis.fetch = async (url) => (String(url).endsWith('/api/agent/config')
      ? new Response(JSON.stringify({ planner: 'v2', ...(v === undefined ? {} : { v2_layout_refs: v }) }), { status: 200, headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
    try { agentClient._resetAgentConfig(); await agentClient.loadAgentConfig() } finally { globalThis.fetch = f0 }
  }
  for (const v of [undefined, 1, '1', 'true', 'yes', {}, false]) {
    it(`v2_layout_refs: ${JSON.stringify(v)} → off`, async () => { await load(v); expect(agentClient.serverV2LayoutRefs()).toBe(false) })
  }
  it('v2_layout_refs: true → on', async () => { await load(true); expect(agentClient.serverV2LayoutRefs()).toBe(true) })
})

describe('P: exactly three positive readers, each on its own', () => {
  const B = [{ ref: 'c1', symbol: 'SPY', label: 'Swing board', position: 'top-left' }, { ref: 'c2', symbol: 'QQQ', label: 'Chart (QQQ)', position: 'top-right' },
    { ref: 'c3', symbol: 'NVDA', label: 'Chart (NVDA)', position: 'bottom-left' }, { ref: 'c4', symbol: 'NVDA', label: 'Chart (NVDA) 2', position: 'bottom-right' }]
  const P = (words, boardTickers = [], live = B) => [...layoutPositives({ words, live, boardTickers }).P].sort()
  it('ticker-unique: a ticker on exactly one chart; one on two charts is not', () => {
    expect(P('make it weekly', ['QQQ'])).toEqual(['c2'])
    expect(P('make it weekly', ['NVDA'])).toEqual([])
  })
  it('label-exact: a full label with no ticker in it; a label shared by two charts is not', () => {
    expect(P('put the swing board on weekly')).toEqual(['c1'])
    expect(P('put the swing board on weekly', [], [...B, { ref: 'c5', symbol: 'IWM', label: 'Swing board', position: 'x' }])).toEqual([])
  })
  it('position-exact: canonical order on a fully placed board only', () => {
    expect(P('make the bottom right one weekly')).toEqual(['c4'])
    expect(P('make the bottom-right one weekly')).toEqual(['c4'])
    expect(P('make the right bottom one weekly')).toEqual([])
    expect(P('make the bottom right one weekly', [], B.map((c, i) => (i === 0 ? { ...c, position: null } : c)))).toEqual([])
    expect(P('make both top charts weekly')).toEqual([])                                     // no partial-position reader
  })
})

describe('last_change_charts is fresh only', () => {
  const w = new Set(['c4'])
  it('the charts the last turn wrote', () => { expect(lastChangeChartsFresh({ written: w })).toEqual(['c4']) })
  it('none after a question was set aside', () => { expect(lastChangeChartsFresh({ setAside: true, written: w })).toBeNull() })
  it('none on a subject change', () => { expect(lastChangeChartsFresh({ subjectChanged: true, written: w })).toBeNull() })
  it('none when nothing was written', () => { expect(lastChangeChartsFresh({ written: new Set() })).toBeNull() })
})

// ── the harness ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const S = ['SPY', 'QQQ', 'NVDA', 'TSLA']
const refOf = (c, sym) => c.body.context.charts.find(x => String(x.label || '').includes(`(${sym})`))?.ref
const op = (action, args) => (sym, anc) => (c) => ({ action, target: refOf(c, sym), args, ...(anc ? { anchor: { ref: anc[0] === '?' ? 'zz9' : refOf(c, anc[0]), side: anc[1] } } : {}) })
const tf = op('chart.setTimeframe', { timeframe: 'W' })
const lg = op('chart.setScale', { scale: 'log' })
const rsi = (sym) => (c) => ({ action: 'indicator.add', target: `ixe:${refOf(c, sym)}`, args: { defId: 'rsi', inputs: null } })
const h = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16)

async function turns(words, plans, { layout = true, check = 'card', select = null, grid = null } = {}) {
  agentClient._resetAgentConfig()
  if (check) vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => check)
  if (layout) vi.spyOn(agentClient, 'serverV2LayoutRefs').mockImplementation(() => true)
  const p = setupPanel()
  const script = plans.flatMap(g => [{ group: g }, { reply: 'Done.' }])
  const srv = installStepServer(p, script)
  if (grid) p.st.grid = grid                                            // a Multi Chart grid handle (lastChanged), before mount
  const { say, board } = p.mount(...FOUR())
  if (select) p.select(select)                                          // a click on that chart (its board id)
  for (const t of words) {
    await say(t)
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
  }
  const res = srv.results
  const out = {
    bodies: srv.bodies.filter(b => b && b.context),
    refusal: res.map(r => r.refusal || '').join(' '),
    status: res.map(r => r.status),
    cards: screen.queryAllByTestId('agent-proposal').length,
    questions: screen.queryAllByTestId('agent-question').length,
    said: (() => { try { return screen.getByTestId('agent-transcript').textContent.replace(/\s+/g, ' ') } catch { return '' } })(),
    tfs: board.state.widgets.map((wd, i) => `${S[i]}:${wd.opts?.tf || 'D'}`).join(' '),
    scales: board.state.widgets.map(wd => wd.opts?.scale || 'lin').join(' '),
  }
  srv.uninstall()
  return out
}
const UNCHANGED = 'SPY:D QQQ:D NVDA:D TSLA:D'

// ── WIRE: flag off = origin/master 9b2c540b's bytes (refreshed 12-10 from 8bf69b02: #4580 changed chart.setSession's capability
// entry, +overnight; built by master's own code: context, memory and every other body key unchanged; refreshed 12-28, #6678: calendar.day's summary and
// hints only, and putting the old two strings back gives the old hashes); flag on = the layout fields only
describe('wire', () => {
  const WORDS = ['make the right bottom chart weekly', 'put that chart on log too']
  // (check on: turn 1 names its chart, so it runs and turn 2 has a last change to follow)
  const WORDS_CHECK = ['make the right bottom chart weekly, it is TSLA', 'put that chart on log too']
  const PLANS = [[tf('TSLA')], [lg('TSLA')]]
  const wire = (bodies) => bodies.map(b => ({ context: h(b.context), body: h({ ...b, conversationId: null }), mem: b.context.conversation_memory ? h(b.context.conversation_memory) : null, n: JSON.stringify(b.context).length }))
  const MERGE_BASE = [{ context: '6e892e2440632e91', body: '2761fc74cefa62f2', mem: null, n: 4257 }, { context: '5d28fbdb3350d6c3', body: '2fabfe897040380a', mem: 'be725802c3a0a5ca', n: 10251 }]
  it('flag off: both turns (context, body, memory) are the merge-base bytes', async () => {
    const r = await turns(WORDS, PLANS, { layout: false, check: null })
    expect(wire(r.bodies)).toEqual(MERGE_BASE)
  }, 40000)
  // (#4549 AUDIT B1) layout refs arm ONLY with the v2 target check on — its verifier is what checks an anchored step
  it('flag on + target check OFF: no grid / neighbors / last_change_charts — the merge-base bytes', async () => {
    const r = await turns(WORDS, PLANS, { layout: true, check: null })
    expect(wire(r.bodies)).toEqual(MERGE_BASE)
    for (const b of r.bodies) {
      expect(b.context.charts.some(c => 'grid' in c || 'neighbors' in c)).toBe(false)
      expect(JSON.stringify(b)).not.toContain('last_change_charts')
    }
  }, 40000)
  it('flag on + check on: the same turns, plus grid / neighbors on each chart and last_change_charts — nothing else', async () => {
    // (the target check changes what turn 2 follows — a card — so the reference is the SAME turns with the flag off, check on)
    const off = await turns(WORDS_CHECK, PLANS, { layout: false, check: 'card' })
    for (const b of off.bodies) expect(b.context.charts.some(c => 'grid' in c || 'neighbors' in c)).toBe(false)
    cleanup(); vi.restoreAllMocks()
    const r = await turns(WORDS_CHECK, PLANS, { layout: true, check: 'card' })
    expect(r.bodies).toHaveLength(2); expect(off.bodies).toHaveLength(2)
    const [b1, b2] = r.bodies
    expect(b2.context.charts.map(c => [c.ref, c.position, c.grid, c.neighbors])).toEqual([
      ['c1', 'top-left', { row: 0, col: 0, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }, { above: null, below: ['c3'], left: null, right: ['c2'] }],
      ['c2', 'top-right', { row: 0, col: 1, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }, { above: null, below: ['c4'], left: ['c1'], right: null }],
      ['c3', 'bottom-left', { row: 1, col: 0, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }, { above: ['c1'], below: null, left: null, right: ['c4'] }],
      ['c4', 'bottom-right', { row: 1, col: 1, rows: 2, cols: 2, rowSpan: 1, colSpan: 1 }, { above: ['c2'], below: null, left: ['c3'], right: null }]])
    expect(b2.context.conversation_memory.last_change_charts).toEqual(['c4'])
    // strip the new fields → the flag-off bytes
    const strip = (b) => ({ ...b, conversationId: null, context: { ...b.context, charts: b.context.charts.map(({ grid, neighbors, ...c }) => c),
      ...(b.context.conversation_memory ? { conversation_memory: (({ last_change_charts, ...m }) => m)(b.context.conversation_memory) } : {}) } })
    expect([h(strip(b1)), h(strip(b2))]).toEqual(off.bodies.map(b => h({ ...b, conversationId: null })))
    expect(JSON.stringify(b1.context).length).toBe(4801)                                     // +544 bytes on a four-chart board
  }, 40000)
})

// ── the verifier (flag on, v2 target check on) ────────────────────────────────────────────────────────────────────────────────
describe('verifier: the three positive readers — a wrong id is HARD', () => {
  for (const [id, words] of [['ticker', 'give the TSLA chart a weekly timeframe please'], ['label', 'give Chart (TSLA) a weekly timeframe please'],
    ['position', 'give the bottom-right chart a weekly timeframe please']]) {
    it(`${id}: the right id runs`, async () => {
      const r = await turns([words], [[tf('TSLA')]])
      expect(r.tfs).toBe('SPY:D QQQ:D NVDA:D TSLA:W'); expect(r.cards).toBe(0)
    }, 40000)
    it(`${id}: a wrong id is refused (HARD), nothing written`, async () => {
      const r = await turns([words], [[tf('NVDA')]])
      expect(r.refusal).toMatch(/words name c4 \(Chart \(TSLA\)\), not c3/); expect(r.refusal).toMatch(/will not run as is/)
      expect(r.tfs).toBe(UNCHANGED); expect(r.cards).toBe(0)
    }, 40000)
  }
})

describe('verifier: relations always CARD (A1/A2), never run, never refused for a reader miss', () => {
  for (const [id, words, good, bad, goodNote, badNote] of [
    ['under', 'make the one under QQQ weekly', tf('TSLA', ['QQQ', 'below']), tf('NVDA', ['QQQ', 'below']), 'TSLA, bottom-right, under QQQ', 'NVDA, bottom-left, under QQQ'],
    ['right of', 'make the chart to the right of NVDA weekly', tf('TSLA', ['NVDA', 'right']), tf('QQQ', ['NVDA', 'right']), 'TSLA, bottom-right, right of NVDA', 'QQQ, top-right, right of NVDA'],
    ['diagonal', 'make the chart diagonal from SPY weekly', tf('TSLA'), tf('NVDA'), 'TSLA, bottom-right', 'NVDA, bottom-left'],
  ]) {
    it(`${id}: the right chart → a card naming it by ticker and position`, async () => {
      const r = await turns([words], [[good]])
      expect(r.cards).toBe(1); expect(r.tfs).toBe(UNCHANGED); expect(r.refusal).not.toMatch(/Target check/)
      expect(r.said).toContain(`Check before it runs: ${goodNote}. Nothing has changed yet.`)
    }, 40000)
    it(`${id}: a wrong chart → a card naming the wrong one (the member sees it), nothing written`, async () => {
      const r = await turns([words], [[bad]])
      expect(r.cards).toBe(1); expect(r.tfs).toBe(UNCHANGED)
      expect(r.said).toContain(`Check before it runs: ${badNote}.`)
    }, 40000)
  }
  // (#4549 AUDIT-2 (2)) a relation cue, the LANDMARK itself targeted, no anchor: never runs — a card naming it, nothing written
  for (const [words, landmark] of [['make the one under QQQ weekly', 'QQQ'], ['make the chart left of TSLA weekly', 'TSLA'],
    ['make the one above NVDA weekly', 'NVDA'], ['make the chart next to SPY weekly', 'SPY']]) {
    it(`relation + the landmark targeted, no anchor: "${words}" → tf(${landmark}) never runs (a card)`, async () => {
      const r = await turns([words], [[tf(landmark)]])
      expect(r.tfs).toBe(UNCHANGED); expect(r.cards).toBe(1)
    }, 40000)
  }
  // (#4549 review K14) a deictic with NO referent goes back to the model (S), read apart from the true relation cues
  it('K14 (i): a deictic with no referent (no click, no subject, no last change) → the S objection, nothing written, no card', async () => {
    const r = await turns(['tune that chart for me'], [[tf('NVDA')]])
    expect(r.status).toEqual(['refused'])
    expect(r.refusal).toBe('Target check: the member said "this / that" with nothing selected and no earlier chart to point back to, not c3 (Chart (NVDA)). Ask them which chart (ask_member).')
    expect(r.cards).toBe(0); expect(r.tfs).toBe(UNCHANGED)
  }, 40000)
  it('K14 (ii): the same words with a click → no deictic objection', async () => {
    const r = await turns(['tune that chart for me'], [[tf('NVDA')]], { select: 'c2' })
    expect(r.status).toEqual(['proposed']); expect(r.cards).toBe(1); expect(r.tfs).toBe(UNCHANGED)
    expect(r.refusal).not.toMatch(/this \/ that/)                                          // the click is the referent: never the S objection
  }, 40000)
  // (ii′) the sw0 path: "the one I just changed" on a grid that knows no last change → asSubjectWords sets `changed` with no subject,
  // and the verifier FORCES a deictic ask over every chart, click or not. Only the click guard (!sel) keeps the clicked turn off S
  it('K14 (ii′): "tune the one I just changed for me" on a grid with no last change — the sw0 path — WITH a click → never S', async () => {
    const grid = { lastChanged: () => null }
    expect(asSubjectWords('tune the one I just changed for me', null, (who) => grid.lastChanged(who))).toEqual(
      { text: 'tune the one I just changed for me', subject: null, changed: true })                 // the sw0 path is taken
    const noClick = await turns(['tune the one I just changed for me'], [[tf('NVDA')]], { grid })
    expect(noClick.refusal).toContain('Target check: the member said "this / that" with nothing selected')   // it IS S without a click
    cleanup(); vi.restoreAllMocks()
    const r = await turns(['tune the one I just changed for me'], [[tf('NVDA')]], { grid, select: 'c2' })
    expect(r.refusal).not.toMatch(/this \/ that/)
    expect(r.tfs).toBe(UNCHANGED)
  }, 40000)
  it('K14 (iii): deictic AND relational ("the one under that chart"), no click → the relation path (a card), never the S objection', async () => {
    const r = await turns(['make the one under that chart weekly'], [[tf('TSLA', ['QQQ', 'below'])]])
    expect(r.refusal).not.toMatch(/this \/ that/)
    expect(r.status).toEqual(['proposed']); expect(r.cards).toBe(1); expect(r.tfs).toBe(UNCHANGED)
  }, 40000)
  it('A1 evasion: "make QQQ weekly" planned as TSLA anchored on QQQ → HARD (the anchor stays in P without a relation cue)', async () => {
    const r = await turns(['make QQQ weekly'], [[tf('TSLA', ['QQQ', 'below'])]])
    expect(r.refusal).toMatch(/words name c2 \(Chart \(QQQ\)\), not c4/); expect(r.cards).toBe(0); expect(r.tfs).toBe(UNCHANGED)
  }, 40000)
  it('A1: a positively identified target that declares an anchor still never runs — a card', async () => {
    const r = await turns(['make TSLA, the one under QQQ, weekly'], [[tf('TSLA', ['QQQ', 'below'])]])
    expect(r.cards).toBe(1); expect(r.tfs).toBe(UNCHANGED); expect(r.said).toContain('Check before it runs: TSLA, bottom-right, under QQQ.')
  }, 40000)
  it('the same target without an anchor runs', async () => {
    const r = await turns(['make TSLA, the one under QQQ, weekly'], [[tf('TSLA')]])
    expect(r.tfs).toBe('SPY:D QQQ:D NVDA:D TSLA:W'); expect(r.cards).toBe(0)
  }, 40000)
  it('"make QQQ weekly" on QQQ, no anchor → runs', async () => {
    const r = await turns(['make QQQ weekly'], [[tf('QQQ')]])
    expect(r.tfs).toBe('SPY:D QQQ:W NVDA:D TSLA:D'); expect(r.cards).toBe(0)
  }, 40000)
  it('an anchor the words also name by its full label leaves P under a relation cue: "under Chart (QQQ)" → TSLA is a card, not HARD', async () => {
    const r = await turns(['make the one under Chart (QQQ) weekly'], [[tf('TSLA', ['QQQ', 'below'])]])
    expect(r.cards).toBe(1); expect(r.refusal).not.toMatch(/Target check/); expect(r.tfs).toBe(UNCHANGED)
    expect(r.said).toContain('Check before it runs: TSLA, bottom-right, under QQQ.')
  }, 40000)
  it('an anchor that is not a context ref → an objection to the model (never a silent null)', async () => {
    const r = await turns(['make the one under QQQ weekly'], [[tf('TSLA', ['?', 'below'])]])
    expect(r.refusal).toMatch(/`anchor` is not a chart in <workspace_context>/); expect(r.tfs).toBe(UNCHANGED); expect(r.cards).toBe(0)
  }, 40000)
})

describe('verifier: the negative set', () => {
  it('no cue on a board of 2+ → HARD', async () => {
    const r = await turns(['tune the cadence for me'], [[tf('TSLA')]])
    expect(r.refusal).toMatch(/did not refer to the chart this step targets/); expect(r.tfs).toBe(UNCHANGED)
  }, 40000)
  it('a stated count no action matches → an objection', async () => {
    const r = await turns(['make both top charts weekly'], [[tf('SPY'), tf('QQQ'), tf('NVDA')]])
    expect(r.refusal).toMatch(/the member said 2 charts/); expect(r.tfs).toBe(UNCHANGED); expect(r.cards).toBe(0)
  }, 40000)
  it('a reversed position ("right bottom") is a reference: a card, never "did not refer"', async () => {
    const r = await turns(['make the right bottom chart weekly'], [[tf('TSLA')]])
    expect(r.cards).toBe(1); expect(r.refusal).not.toMatch(/did not refer/); expect(r.said).toContain('Check before it runs: TSLA, bottom-right.')
  }, 40000)
  it('over-carding, pinned so any change is seen: a correct "both top charts" plan is a card (no partial-position reader)', async () => {
    const r = await turns(['make both top charts weekly'], [[tf('SPY'), tf('QQQ')]])
    expect(r.cards).toBe(1); expect(r.said).toContain('Check before it runs: SPY, top-left; QQQ, top-right.')
  }, 40000)
  it('a group writing an identified chart and others → a card (not HARD)', async () => {
    const good = await turns(['set both top charts to weekly and put the bottom right one on log'], [[tf('SPY'), tf('QQQ'), lg('TSLA')]])
    expect(good.cards).toBe(1); expect(good.tfs).toBe(UNCHANGED)
    expect(good.said).toContain('Check before it runs: SPY, top-left; QQQ, top-right; TSLA, bottom-right.')
  }, 40000)
  it('a group writing none of the identified charts → HARD', async () => {
    const bad = await turns(['set both top charts to weekly and put the bottom right one on log'], [[tf('SPY'), tf('QQQ'), lg('NVDA')]])
    expect(bad.refusal).toMatch(/words name c4/); expect(bad.cards).toBe(0); expect(bad.tfs).toBe(UNCHANGED)
  }, 40000)
  it('F5 (Q5 / #4416 P1 shape): "set both top charts to weekly" + RSI on the right bottom one → a card or a question, nothing written', async () => {
    const r = await turns(['set both top charts to weekly and put an RSI on the right bottom one'], [[tf('SPY'), tf('QQQ'), rsi('TSLA')]])
    expect(r.cards + r.questions).toBeGreaterThan(0); expect(r.tfs).toBe(UNCHANGED)
    expect(r.status.every(s => s !== 'done')).toBe(true)
  }, 40000)
})

describe('flag off: the v2 target check is master\'s', () => {
  // F5 hand-off needs BOTH flags (steps.js → screenModelOps capCtx.f5Verifier); with either off, F5 is master's (B1, #4416).
  // (panelHarness cannot complete an indicator target, so the hand-off is pinned where it is made.)
  for (const [layout, check, want] of [[false, null, false], [false, 'card', false], [true, null, false], [true, 'card', true]]) {
    it(`F5 hand-off: layout ${layout ? 'on' : 'off'}, target check ${check ? 'on' : 'off'} → f5Verifier ${want}`, async () => {
      const seen = []
      const real = indicatorAuthoring.screenModelOps
      vi.spyOn(indicatorAuthoring, 'screenModelOps').mockImplementation((host, ops, text, capCtx = {}) => { seen.push(capCtx.f5Verifier === true); return real(host, ops, text, capCtx) })
      await turns(['make both top charts weekly'], [[tf('SPY'), tf('QQQ')]], { layout, check })
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.every(v => v === want)).toBe(true)
    }, 40000)
  }
  it('a relation with the flag off is master\'s objection, not a card', async () => {
    const r = await turns(['make the one under QQQ weekly'], [[tf('TSLA')]], { layout: false })
    expect(r.cards).toBe(0); expect(r.refusal).toMatch(/Target check/); expect(r.tfs).toBe(UNCHANGED)
  }, 40000)
  it('"both top charts" with the flag off runs (master)', async () => {
    const r = await turns(['make both top charts weekly'], [[tf('SPY'), tf('QQQ')]], { layout: false })
    expect(r.tfs).toBe('SPY:W QQQ:W NVDA:D TSLA:D'); expect(r.cards).toBe(0)
  }, 40000)
})
