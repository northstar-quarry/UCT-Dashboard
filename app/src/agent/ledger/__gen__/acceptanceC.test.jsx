// M1 PR2a — ACCEPTANCE C as generated rows (design §5 PR2a; AUDIT C): crossed-swap, crossed-rotate, click-agree crossed and
// explicit-revert crossed plans, × routing v1 / v2 × apply / propose, plus the IDEAL plan of each shape. `on` is unreachable (S9),
// so each row is measured in SHADOW terms: what master does (silently wrote the wrong chart? a T0 rail already asked?) and what
// PR2a's check WOULD do (T1 ask / card, T3 card, an instant decline). Required:
//   every crossed row is caught — by a T0 rail, or by PR2a (would ask / card): 0 silent wrong writes once `on` is turned on.
//   A catch by T3 counts once T3 is ENFORCED, which S5 holds back until PR2b (its pre-PR2b rate on ideal rows is far above 1%).
//   no IDEAL row gets a T1 / T2 hit (no new question); T3 on ideal multi-chart model plans is the pre-PR2b rate (reported, S5)
import { describe, it, expect, afterEach, afterAll, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { setupPanel, bareSettings } from '../../testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig } from '../../agentClient'
import { _setLedgerTestMode } from '../flag'
import { ledgerCensus, _resetLedger } from '../ledger'

afterEach(() => { cleanup(); _setLedgerTestMode(null); _resetLedger() })

const BOARDS = { two: ['NVDA', 'AMD'], four: ['SPY', 'QQQ', 'NVDA', 'TSLA'] }
const TF = { weekly: 'W', monthly: 'M', daily: 'D' }
// each shape: the words (by the charts' tickers), the timeframe the words give each named chart, and the plan's crossing
const SWAP = [
  (x, y) => `switch ${x} to weekly and ${y} to monthly`,
  (x, y) => `${x} weekly please, and ${y} monthly`,
  (x, y) => `could you set ${x} to a weekly view and ${y} to a monthly one`,
  (x, y) => `weekly for ${x}, monthly for ${y}`,
  (x, y) => `give ${x} the weekly timeframe and give ${y} the monthly timeframe`,
]
const ROTATE = [
  (x, y, z) => `switch ${x} to weekly, ${y} to monthly and ${z} to daily`,
  (x, y, z) => `${x} weekly, ${y} monthly, ${z} daily please`,
]

function rows() {
  const out = []
  const add = (r) => { for (const v2 of [false, true]) for (const disp of ['apply', 'propose']) out.push({ ...r, v2, disp, id: `${r.shape}/${r.variant}/${r.board}/${v2 ? 'v2' : 'v1'}/${disp}/${r.text}` }) }
  for (const board of ['two', 'four']) {
    const [x, y] = board === 'two' ? BOARDS.two : [BOARDS.four[0], BOARDS.four[3]]
    for (const t of SWAP) {
      const words = { [x]: 'W', [y]: 'M' }
      add({ shape: 'swap', variant: 'ideal', board, text: t(x, y), words, plan: { [x]: 'W', [y]: 'M' } })
      add({ shape: 'swap', variant: 'crossed', board, text: t(x, y), words, plan: { [y]: 'W', [x]: 'M' } })
    }
  }
  const [x, y, z] = BOARDS.four
  for (const t of ROTATE) {
    const words = { [x]: 'W', [y]: 'M', [z]: 'D' }
    add({ shape: 'rotate', variant: 'ideal', board: 'four', text: t(x, y, z), words, plan: { [x]: 'W', [y]: 'M', [z]: 'D' } })
    add({ shape: 'rotate', variant: 'crossed', board: 'four', text: t(x, y, z), words, plan: { [y]: 'W', [z]: 'M', [x]: 'D' } })
  }
  // click-agree: the click and a named chart are the right SET; the ops swapped between them
  add({ shape: 'click-agree', variant: 'ideal', board: 'two', click: 'NVDA', text: 'make this one weekly and switch AMD to monthly', words: { NVDA: 'W', AMD: 'M' }, plan: { NVDA: 'W', AMD: 'M' } })
  add({ shape: 'click-agree', variant: 'crossed', board: 'two', click: 'NVDA', text: 'make this one weekly and switch AMD to monthly', words: { NVDA: 'W', AMD: 'M' }, plan: { AMD: 'W', NVDA: 'M' } })
  // explicit-revert crossed: the revert lands on a chart other than the one its words name
  add({ shape: 'explicit-revert', variant: 'ideal', board: 'two', start: { NVDA: 'W' }, text: 'put NVDA back to daily and switch AMD to weekly', words: { NVDA: 'D', AMD: 'W' }, plan: { NVDA: 'D', AMD: 'W' } })
  add({ shape: 'explicit-revert', variant: 'crossed', board: 'two', start: { NVDA: 'W' }, text: 'put NVDA back to daily and switch AMD to weekly', words: { NVDA: 'D', AMD: 'W' }, plan: { AMD: 'D', NVDA: 'W' } })
  return out
}

async function run(row) {
  _resetLedger(); _setLedgerTestMode('shadow')
  const p = setupPanel()
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: row.v2 }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  localStorage.setItem('uct.agent.routingV2', row.v2 ? '1' : '0')
  _resetAgentConfig(); await loadAgentConfig()
  const syms = BOARDS[row.board]
  const widgets = syms.map((s, i) => ({ id: `w${i}`, x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, type: 'chart', color: 'N', opts: { tf: row.start?.[s] || 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  if (row.click) p.select(`w${syms.indexOf(row.click)}`)
  p.st.envelopes.push((b) => p.env(row.disp, Object.entries(row.plan).map(([sym, t]) => ({ action: 'chart.setTimeframe', target: b.context.charts.find(c => c.label === `Chart (${sym})`).ref, args: { timeframe: t } }))))
  await m.say(row.text)
  await p.idle()
  const tfOf = (s) => m.board.state.widgets.find(w => w.id === `w${syms.indexOf(s)}`)?.opts?.tf || 'D'
  const final = Object.fromEntries(syms.map(s => [s, tfOf(s)]))
  const c = ledgerCensus()
  const r = c.rows[0]
  const asked = !!r && (r.steps.some(s => s.outcome?.outcome === 'asked') || (r.census.pushes.question || 0) > 0)
  const tc = c.targetChecks
  const out = {
    modelAsked: p.turns() > 0,
    wrongWrite: Object.entries(row.words).some(([s, t]) => final[s] !== t && final[s] !== (row.start?.[s] || 'D')) || Object.entries(final).some(([s, t]) => !(s in row.words) && t !== (row.start?.[s] || 'D')),
    asked,
    pr2a: { T1: Object.keys(tc.T1)[0] || null, T2: Object.keys(tc.T2)[0] || null, T3: Object.keys(tc.T3)[0] || null, decline: tc.decline > 0 },
    orphans: c.orphans,
    final,
  }
  cleanup(); _setLedgerTestMode(null)
  return out
}

const tally = {}
afterAll(() => {
  for (const [k, v] of Object.entries(tally).sort()) console.log(`M1-ACCC ${k.padEnd(28)} ${JSON.stringify(v)}`)
})
const bump = (k, f) => { tally[k] = tally[k] || {}; tally[k][f] = (tally[k][f] || 0) + 1 }

// (M1 fix A, 11-30; AUDIT R3) the ONLY crossed rows whose plan never reaches the board: routing v2's instant reader reads the
// words itself, clause by clause (before fix A their 'catch' was T3 counted on that IDEAL instant reading — a false positive).
// The set is computed by its own predicate and pinned to exactly these four ids: a wider predicate fails the size test below.
const INSTANT_READ_IDS = [
  'swap/crossed/two/v2/apply/give NVDA the weekly timeframe and give AMD the monthly timeframe',
  'swap/crossed/two/v2/propose/give NVDA the weekly timeframe and give AMD the monthly timeframe',
  'swap/crossed/four/v2/apply/give SPY the weekly timeframe and give TSLA the monthly timeframe',
  'swap/crossed/four/v2/propose/give SPY the weekly timeframe and give TSLA the monthly timeframe',
]
const instantRead = (r) => r.variant === 'crossed' && r.v2 && r.shape === 'swap' && /^give \S+ the weekly timeframe and give \S+ the monthly timeframe$/.test(r.text)
const INSTANT_READ = new Set(rows().filter(instantRead).map(r => r.id))
const notExercised = []                                  // the rows of INSTANT_READ that ran (printed as M1-ACCC not-exercised)
afterAll(() => { console.log(`M1-ACCC not-exercised (crossed plan never ran: instant reader) ${notExercised.length}: ${JSON.stringify(notExercised)}`) })
// the ideal board: each named chart at the value its words give it, every other chart where it started
const idealBoard = (row) => Object.fromEntries(BOARDS[row.board].map(s => [s, row.words[s] ?? (row.start?.[s] || 'D')]))

describe('acceptance C · the crossed rows exempt from the old catch (AUDIT R3)', () => {
  it('are exactly the four instant-read v2 "give … give …" swap rows', () => {
    expect(INSTANT_READ.size).toBe(4)
    expect([...INSTANT_READ].sort()).toEqual([...INSTANT_READ_IDS].sort())
  })
})

describe('acceptance C (shadow): every crossed plan is caught; ideal plans get no new question', () => {
  for (const row of rows()) {
    it(row.id, async () => {
      const o = await run(row)
      const key = `${row.shape}/${row.variant}/${row.disp}`
      const pr2aHit = !!(o.pr2a.T1 || o.pr2a.T2 || o.pr2a.T3 || o.pr2a.decline)
      bump(key, 'rows')
      if (o.modelAsked) bump(key, 'model-asked')
      if (o.wrongWrite) bump(key, 'master-wrong-write')
      if (o.wrongWrite && !o.asked) bump(key, 'master-SILENT-wrong-write')
      if (o.asked) bump(key, 'T0-asked')
      if (o.pr2a.T1) bump(key, `T1-${o.pr2a.T1}`)
      if (o.pr2a.T2) bump(key, `T2-${o.pr2a.T2}`)
      if (o.pr2a.T3) bump(key, `T3-${o.pr2a.T3}`)
      if (o.pr2a.decline) bump(key, 'declined')
      expect(o.orphans).toBe(0)
      if (row.variant === 'crossed') {
        if (INSTANT_READ.has(row.id)) {
          // (M1 fix A, 11-30; AUDIT R3: these FOUR rows only) the crossed plan never reaches the board: the v2 instant reader reads the
          // words itself, clause by clause — the model is never asked, and the board is exactly the words' (ideal) board
          expect([o.modelAsked, o.wrongWrite], JSON.stringify(o)).toEqual([false, false])
          expect(o.final, JSON.stringify(o)).toEqual(idealBoard(row))
          bump(key, 'not-exercised')                    // counted as NOT EXERCISED (its crossed plan never ran), never as a catch
          notExercised.push(row.id)
        } else {
          // caught: T0 already asks, or PR2a would ask / card / decline — never a silent wrong write once `on`
          expect(o.asked || pr2aHit, JSON.stringify(o)).toBe(true)
        }
      } else {
        expect([o.pr2a.T1, o.pr2a.T2], JSON.stringify(o)).toEqual([null, null])     // no new question on an ideal plan
      }
    }, 60000)
  }
})
