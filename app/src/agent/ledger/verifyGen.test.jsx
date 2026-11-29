// M1 PR4 · GENERATED verification rows over REAL panel runs (criterion E): every target kind's reader × every fault
// variant, through the real useAgent / capabilities / runtime with the ledger in shadow.
//   target kind / aspect   chart: timeframe · symbol · look · indicatorEdits: indicators · paneOrder · paneHeight ·
//                          workspace: chartCount (a new chart)
//   variant                clean   — verified, no extra line
//                          revert  — a late writer puts the board back while the save is out (a reverting host)
//                          late    — a late writer puts the board back after the commit, as the outcome is recorded
//                          unsaved — the save fails
//                          stray   — the host's writer also writes the other chart (a misrouted commit)
// ⛔ A fault row is NEVER reported as done-and-verified: every step is either not done, or its verification (recorded on the
//   row as step.verify) says mismatch / NOT saved. In shadow the outcome itself is not changed (that is `on`).
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog, kindsFor } from '../qa/capabilityRegression/testing/registry'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { mountCase, BOARDS } from '../qa/capabilityRegression/testing/harness'
import { _setLedgerTestMode } from './flag'
import { ledgerCensus, _resetLedger } from './ledger'
import { _lastVerify, _resetVerify, isMismatch, templateOf } from './verify'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _resetVerify(); _setLedgerTestMode('shadow') })
afterEach(() => { _setLedgerTestMode(null); vi.restoreAllMocks(); cleanup() })

// boards with an OPEN LAYOUT (the epoch that makes a change a board save) and an RSI on each chart
const RSI = () => ({ settings: { indicatorInstances: [{ instanceId: 'inst:rsi:1', defId: 'rsi', inputs: { period: 14 } }] } })
const cell = (id, x, w) => ({ id, type: 'chart', x, y: 0, w, h: 20, color: 'N', opts: RSI() })
const withLayout = (ws, syms) => [ws, syms, { layouts: { entries: [{ id: 1, name: 'Main', kind: 'yours', scope: 'user' }], boards: { 1: ws }, active: 1 } }]
BOARDS.M1V_HALF = () => withLayout([cell('c1', 0, 12)], { 'N:c1': 'NVDA' })
BOARDS.M1V_TWO = () => withLayout([cell('c1', 0, 12), cell('c2', 12, 12)], { 'N:c1': 'NVDA', 'N:c2': 'AMD' })

const ROWS = [
  { kind: 'chart', aspect: 'timeframe', one: 'weekly', two: 'make the left chart weekly' },
  { kind: 'chart', aspect: 'symbol', one: 'switch to TSLA', two: 'switch the left chart to TSLA' },
  { kind: 'chart', aspect: 'look', one: 'make it a line chart', two: 'make the left chart a line chart' },
  { kind: 'indicatorEdits', aspect: 'indicators', one: 'add macd', two: 'add macd to the left chart' },
  { kind: 'indicatorEdits', aspect: 'paneOrder', one: 'move rsi to the top', two: null },
  { kind: 'indicatorEdits', aspect: 'paneHeight', one: 'make the rsi pane taller', two: null },
  { kind: 'workspace', aspect: 'chartCount', one: 'open a new chart of AMD', two: null },
]
const VARIANTS = ['clean', 'revert', 'late', 'unsaved', 'stray']

const snapBoard = (m) => JSON.parse(JSON.stringify({ widgets: m.board.state.widgets, groupSyms: m.board.state.groupSyms }))
const lastSend = () => ledgerCensus().rows.filter(r => r.entry === 'send').at(-1)
const verified = (v) => !!v && v.checked && v.inPlace && v.onTarget && v.saved !== 'no' && !v.supersededBy

const cases = ROWS.flatMap(r => VARIANTS.filter(v => (v === 'stray' ? !!r.two : true)).map(v => ({ ...r, variant: v })))

for (const c of cases) {
  it(`${c.kind}/${c.aspect} · ${c.variant}`, async () => {
    const m = mountCase(c.variant === 'stray' ? 'M1V_TWO' : 'M1V_HALF', { kinds: kindsFor({}) })
    const before = snapBoard(m)
    if (c.variant === 'revert') {
      m.p.st.persist = async () => { m.board.state.widgets = before.widgets; m.board.state.groupSyms = before.groupSyms; return { ok: true } }
    }
    if (c.variant === 'late') {
      // the first outcome record of the change (after commitPlan's own read-back, before the row ends) reverts the board
      const f0 = globalThis.fetch
      let armed = true
      globalThis.fetch = (u, i) => { if (armed && String(u) === '/api/agent/record') { armed = false; m.board.state.widgets = before.widgets; m.board.state.groupSyms = before.groupSyms } return f0(u, i) }
    }
    if (c.variant === 'unsaved') m.p.st.persist = async () => ({ ok: false, reason: 'not-saved' })
    if (c.variant === 'stray') {
      const commit0 = m.h.charts.commit
      m.h.charts.commit = (ref, patch) => { const ok = commit0(ref, patch); if (ok && ref === 'c1') commit0('c2', patch); return ok }
    }
    await m.say(c.variant === 'stray' ? c.two : c.one)
    await m.p.idle()
    const row = lastSend()
    const run = _lastVerify()
    const vs = run?.row === row.id ? run.vs : []
    const byStep = new Map(vs.map(v => [v.step, v]))
    const done = row.steps.filter(s => s.outcome?.outcome === 'done' && s.outcome.cause === 'applied')
    if (c.variant === 'clean') {
      // the capability ran and was re-read on its own aspect, verified, with no extra line
      expect(done.length, 'the clean request is done').toBeGreaterThan(0)
      expect(run.landings.some(l => l.kind === c.kind && l.checked && l.aspects.includes(c.aspect)), 'its aspect was re-read').toBe(true)
      for (const s of done) {
        expect(verified(byStep.get(s.id)), `step ${s.id} verified`).toBe(true)
        expect(templateOf(byStep.get(s.id))).toBe(null)
        expect(s.verify).toMatchObject({ checked: true, inPlace: true, onTarget: true })
      }
      return
    }
    // a fault: never done-and-verified — and not vacuous: the request ran (done, or the runtime itself caught the fault)
    const caught = row.steps.filter(s => s.outcome?.outcome === 'refused' && ['failed', 'verify-mismatch'].includes(s.outcome.cause))
    expect(done.length + caught.length, 'the faulted request ran').toBeGreaterThan(0)
    console.log('GEN', c.kind, c.aspect, c.variant, done.length ? `verify:${done.map(s => templateOf(byStep.get(s.id))).join(',')}` : `runtime:${caught.map(s => s.outcome.cause).join(',')}`)
    for (const s of done) {
      const v = byStep.get(s.id)
      expect(v, `step ${s.id} carries a verification`).toBeTruthy()
      expect(verified(v), `step ${s.id} is NOT verified (${c.variant})`).toBe(false)
      if (c.variant === 'unsaved') expect(v.saved === 'no' || isMismatch(v)).toBe(true)
      else expect(isMismatch(v), `step ${s.id} is a mismatch (${c.variant})`).toBe(true)
      if (c.variant === 'stray') expect(v.onTarget).toBe(false)
      expect(templateOf(v)).not.toBe(null)
      // the row RECORDS it (step.verify, content-free); in shadow the outcome stays master's (AUDIT rev 3: enforcing is `on`)
      expect(s.verify).toMatchObject({ checked: v.checked, inPlace: v.inPlace, onTarget: v.onTarget, saved: v.saved })
    }
  }, 30000)
}
