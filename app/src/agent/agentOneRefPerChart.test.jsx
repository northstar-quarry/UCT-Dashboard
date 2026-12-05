// ⭐ ONE REF PER CHART (fix 3, owner live tests (h) and (i), 2026-12-05) — through the REAL panel (panelHarness: AgentPanel + useAgent
// + registry, planner, policy, runtime, receipts) on the REAL board writer and the REAL Indicators interface. Stand-in: the model,
// scripted in the shapes a model writes for the owner's two compound sentences.
//
// The model is shown each chart three times: `charts` (c#), `indicators` (i#, WITH the indicator ids) and `indicatorEdits` (i#,
// without them). Every indicator write took ONLY the indicatorEdits ref, so the natural plan — the ref that lists the id — was
// "That target is not on the workspace." (i) or avoided by listing instead of removing (h). Now ANY ref of a chart names that
// chart for every action that acts on one entry per chart; the action's own target kind, checks, confirm rules and receipts
// are unchanged. And a clause of a compound request the plan carries no action for is reported, never silently dropped.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, waitFor, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { mergeChartSettings } from '../components/chart/chartDefaults'
import { registerTargetKind, registerCapability } from './capabilities'
import { sameChartTarget, translateRefs } from './useAgent'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p
beforeEach(() => { p = setupPanel() })
afterEach(() => { vi.restoreAllMocks(); cleanup() })

// 2x2: SPY (top-left) and QQQ (top-right) with the product's default overlays — EMA 9 (ovl:0), EMA 20 (ovl:1), SMA 50 (ovl:2),
// SMA 200 (ovl:3); NVDA (bottom-left) with an RSI 14; TSLA (bottom-right) bare
const cell = (id, x, y, settings) => ({ id, type: 'chart', x, y, w: 12, h: 10, color: 'N', opts: { settings } })
const GRID = () => [[
  cell('s', 0, 0, mergeChartSettings(null)), cell('q', 12, 0, mergeChartSettings(null)),
  cell('n', 0, 10, { ...bareSettings(), indicatorInstances: [{ instanceId: 'n:rsi', defId: 'rsi', inputs: { period: 14 } }] }),
  cell('t', 12, 10, bareSettings()),
], { 'N:s': 'SPY', 'N:q': 'QQQ', 'N:n': 'NVDA', 'N:t': 'TSLA' }]

// the refs the model was given for one chart, by symbol
const refOf = (b, section, sym) => (b.context[section] || []).find(e => e.symbol === sym)?.ref
const settingsOf = (m, id) => mergeChartSettings(JSON.stringify(m.board.state.widgets.find(w => w.id === id).opts.settings))
const inst = (m, id, iid) => p.instancesOn(m.board, id).find(i => i.instanceId === iid)
const rsi = (m) => inst(m, 'n', 'n:rsi')
const DEFAULT_EMA9 = (m) => JSON.stringify(inst(m, 'q', 'ovl:0'))   // QQQ's EMA 9 is never edited: SPY's must differ from it
const REFUSED = /not on the workspace|doesn['’]t apply to that/
const I_TEXT = 'Remove the SMA 200 from QQQ, change the EMA 9 on SPY to bright yellow, and change the RSI period on NVDA from 14 to 28. Leave TSLA untouched.'
const H_TEXT = 'Change SPY to a weekly chart, add RSI with a period of 14 to NVDA and TSLA, and remove the 200-day SMA from QQQ. Leave everything else unchanged.'

// approve every card the turn left (indicator.remove is always a proposal), until none is left
async function approveAll(m) {
  let out = ''
  for (let i = 0; i < 6 && p.st && document.querySelector('[data-testid=agent-proposal] button'); i++) {
    const btn = [...document.querySelectorAll('[data-testid=agent-proposal] button')].find(x => /^(apply|do it|approve|remove)/i.test(x.textContent.trim()))
    if (!btn) break
    out += await m.click(btn.textContent.trim())
  }
  return out
}

describe('(i) three indicator edits on three charts, each named by a ref of ITS chart', () => {
  const FORMS = {
    'the indicators ref (the one that lists the ids)': (b, sym) => refOf(b, 'indicators', sym),
    'the chart ref': (b, sym) => refOf(b, 'charts', sym),
    'the indicatorEdits ref (as before)': (b, sym) => refOf(b, 'indicatorEdits', sym),
  }
  it.each(Object.keys(FORMS))('targets = %s → all three land, TSLA untouched, nothing refused', async (form) => {
    const m = p.mount(...GRID())
    const tsla0 = JSON.stringify(settingsOf(m, 't'))
    const ref = FORMS[form]
    p.st.envelopes.push(b => p.env('apply', [
      { action: 'indicator.remove', target: ref(b, 'QQQ'), args: { instance: 'ovl:3' } },
      { action: 'indicatorStyle.set', target: ref(b, 'SPY'), args: { instance: 'ovl:0', property: 'color', value: 'yellow', output: null } },
      { action: 'indicator.update', target: ref(b, 'NVDA'), args: { instance: 'n:rsi', inputs: [{ key: 'period', value: 28 }] } },
    ]))
    let out = await m.say(I_TEXT)
    out += await approveAll(m)
    expect(out).not.toMatch(REFUSED)
    expect(inst(m, 'q', 'ovl:3'), out).toBeUndefined()
    expect(JSON.stringify(inst(m, 's', 'ovl:0')), out).not.toBe(DEFAULT_EMA9(m))
    expect(rsi(m)?.inputs?.period, out).toBe(28)
    expect(JSON.stringify(settingsOf(m, 't'))).toBe(tsla0)
    // the other charts' SMA 200 / EMA 9 are untouched
    expect(inst(m, 's', 'ovl:3')).toBeTruthy()
  }, 60000)
})

describe('(h) timeframe + RSI on two charts + a removal, refs as the model writes them', () => {
  it('chart ref for the timeframe, indicators refs for the indicator steps → every clause lands', async () => {
    const m = p.mount(...GRID())
    p.st.envelopes.push(b => p.env('apply', [
      { action: 'chart.setTimeframe', target: refOf(b, 'charts', 'SPY'), args: { timeframe: 'W' } },
      { action: 'indicator.add', target: refOf(b, 'indicators', 'NVDA'), args: { defId: 'rsi', inputs: [{ key: 'period', value: 14 }] } },
      { action: 'indicator.add', target: refOf(b, 'indicators', 'TSLA'), args: { defId: 'rsi', inputs: [{ key: 'period', value: 14 }] } },
      { action: 'indicator.remove', target: refOf(b, 'indicators', 'QQQ'), args: { instance: 'ovl:3' } },
    ]))
    let out = await m.say(H_TEXT)
    out += await approveAll(m)
    expect(out).not.toMatch(REFUSED)
    expect(inst(m, 'q', 'ovl:3'), out).toBeUndefined()
    expect(p.instancesOn(m.board, 't').some(i => i.defId === 'rsi'), out).toBe(true)
    expect(p.instancesOn(m.board, 'n').filter(i => i.defId === 'rsi')).toHaveLength(1)   // already there: not added twice
    expect(m.board.state.widgets.find(w => w.id === 's').opts.tf ?? m.h.charts.list().find(c => c.symbol === 'SPY')?.tf, out).toBe('W')
  }, 60000)

  // fix 7, NOT this PR: a plan that substitutes a READ for a requested write (QQQ's list instead of the removal) is reported only
  // by the model's own step items + accounting (ledger/items.js; dark). The deterministic remainder rule cannot say it: the
  // step reader reads none of these clauses on this board (measured 2026-12-05), and new phrase readers are frozen.
  it.todo('(fix 7) the plan LISTS QQQ’s indicators instead of removing the SMA 200 → that clause is reported as not done')
})

describe('the chart a ref names is the ONLY chart it can reach', () => {
  it('a removal on TSLA (by its chart ref) of an id TSLA does not have → refused there; QQQ’s SMA 200 (same id) untouched', async () => {
    const m = p.mount(...GRID())
    p.st.envelopes.push(b => p.env('apply', [{ action: 'indicator.remove', target: refOf(b, 'charts', 'TSLA'), args: { instance: 'ovl:3' } }]))
    let out = await m.say('remove the SMA 200 from TSLA')
    out += await approveAll(m)
    expect(inst(m, 'q', 'ovl:3'), out).toBeTruthy()
    expect(inst(m, 's', 'ovl:3'), out).toBeTruthy()
    expect(out).not.toMatch(/not on the workspace/)
  }, 60000)

  it('a target that is no ref at all is still refused as before (nothing guessed)', async () => {
    const m = p.mount(...GRID())
    p.st.envelopes.push(() => p.env('apply', [{ action: 'indicator.remove', target: 'ovl:3', args: { instance: 'ovl:3' } }]))
    const out = await m.say('remove the SMA 200')
    expect(out).toMatch(/not on the workspace/)
    expect(inst(m, 'q', 'ovl:3')).toBeTruthy()
    expect(inst(m, 's', 'ovl:3')).toBeTruthy()
  }, 60000)
})

// AUDIT control (T2): the re-address happens ONLY when the action's kind has exactly ONE entry for that chart. A kind with
// several entries per chart (drawings, per-instance kinds) is never guessed: the ref is left as sent (and refused as before).
describe('sameChartTarget — one entry per chart, or nothing', () => {
  const noop = () => null
  const kindWith = (name, perChart) => ({ name, list: (host) => host.charts.list().flatMap(c => Array.from({ length: perChart }, (_, i) => ({ ref: `${name}:${c.ref}:${i}`, chartRef: c.ref }))),
    read: noop, stateOf: (s) => s, patch: noop, commit: async () => ({}), landed: () => true, undoPatch: noop, fingerprint: () => '' })
  const capOn = (name, kind) => ({ name, target: kind, summary: 'test only', risk: 'local', args: { type: 'object', properties: {}, required: [], additionalProperties: false },
    check: noop, apply: (s) => s, describe: () => 'test' })
  it('a kind with ONE entry per chart → re-addressed; with TWO → left exactly as sent', () => {
    const undo = [registerTargetKind(kindWith('zzOnePerChart', 1)), registerTargetKind(kindWith('zzTwoPerChart', 2))]
    registerCapability(capOn('zzTest.one', 'zzOnePerChart'))
    registerCapability(capOn('zzTest.two', 'zzTwoPerChart'))
    try {
      const m = p.mount(...GRID())
      const hit = { kind: 'chart', ref: m.h.charts.list().find(c => c.symbol === 'QQQ').ref }
      expect(sameChartTarget({ action: 'zzTest.one' }, hit, m.h)).toBe(`zzOnePerChart:${hit.ref}:0`)
      expect(sameChartTarget({ action: 'zzTest.two' }, hit, m.h)).toBeNull()
      expect(translateRefs([{ action: 'zzTest.two', target: 'c9', args: {} }], { c9: hit }, m.h)[0].target).toBe(hit.ref)
      // the same kind as the action's: untouched; no host (callers that pass none): untouched
      expect(sameChartTarget({ action: 'chart.setTimeframe' }, hit, m.h)).toBeNull()
      expect(translateRefs([{ action: 'zzTest.one', target: 'c9', args: {} }], { c9: hit })[0].target).toBe(hit.ref)
    } finally { undo.forEach(u => u()) }
  })
})

// AUDIT O2 (#3996): a ref that names NO chart (a board / list / screen entry) on a per-chart action is never re-addressed — the
// `if (!chart) return null` guard. Against real kinds the guard is masked (every per-chart entry names its chart, so nothing
// matches `null`); the kill is a kind whose ONE entry names no chart: without the guard a chartless ref would be re-addressed
// to that unrelated entry. Named reason, not "a sibling catches it".
describe('a ref that names no chart is never re-addressed (AUDIT O2)', () => {
  const noop = () => null
  it('fake kind with ONE chartless entry: a non-chart ref is left exactly as sent', () => {
    const undo = [registerTargetKind({ name: 'zzChartless', list: () => [{ ref: 'zzChartless:only' }], read: noop, stateOf: (s) => s, patch: noop,
      commit: async () => ({}), landed: () => true, undoPatch: noop, fingerprint: () => '' })]
    registerCapability({ name: 'zzTest.chartless', target: 'zzChartless', summary: 'test only', risk: 'local',
      args: { type: 'object', properties: {}, required: [], additionalProperties: false }, check: noop, apply: (s) => s, describe: () => 'test' })
    try {
      const m = p.mount(...GRID())
      const hit = { kind: 'board', ref: 'board' }
      expect(sameChartTarget({ action: 'zzTest.chartless' }, hit, m.h)).toBeNull()
      expect(translateRefs([{ action: 'zzTest.chartless', target: 'b9', args: {} }], { b9: hit }, m.h)[0].target).toBe('board')
    } finally { undo.forEach(u => u()) }
  })

  it('real panel: indicator.remove addressed to a NON-chart ref stays as sent and is refused as before; nothing removed', async () => {
    const m = p.mount(...GRID())
    let used = null
    p.st.envelopes.push(b => {
      const per = new Set(['charts', 'indicators', 'indicatorEdits'])
      used = Object.entries(b.context).filter(([k]) => !per.has(k)).flatMap(([, v]) => (Array.isArray(v) ? v : [v])).map(e => e?.ref).find(r => typeof r === 'string')
      return p.env('apply', [{ action: 'indicator.remove', target: used, args: { instance: 'ovl:3' } }])
    })
    let out = await m.say('remove the SMA 200 from QQQ')
    out += await approveAll(m)
    expect(used, 'the board context carries a non-chart ref').toBeTruthy()
    expect(out).toMatch(REFUSED)
    for (const id of ['s', 'q']) expect(inst(m, id, 'ovl:3'), out).toBeTruthy()
  }, 60000)
})

// AUDIT O3 (#3996): the planner-v2 STEP RUNNER (steps.js) resolves each step's ref through translateRefs WITH the host too —
// the owner's (i) and (h) shapes, every indicator step addressed by its chart's own c# ref, under the v2 arm (testing/
// stepServer.js plays the server: the script IS the model). Without the host in steps.js, every step here is refused.
describe('planner v2 step runner: a chart’s own ref names it for the indicator steps (AUDIT O3)', () => {
  let srv
  beforeEach(() => { _resetAgentConfig() })
  afterEach(() => { srv?.uninstall?.(); _resetAgentConfig() })
  const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 }) }
  const chartRef = (sym) => (c) => (c.body.context.charts || []).find(e => e.symbol === sym)?.ref
  const step = (action, sym, args) => (c) => ({ action, target: chartRef(sym)(c), args })

  it('(i) under v2: SMA 200 off QQQ, SPY EMA 9 yellow, NVDA RSI 14→28 — all by c# refs; TSLA untouched', async () => {
    srv = installStepServer(p, [
      step('indicatorStyle.set', 'SPY', { instance: 'ovl:0', property: 'color', value: 'yellow', output: null }),
      step('indicator.update', 'NVDA', { instance: 'n:rsi', inputs: [{ key: 'period', value: 28 }] }),
      step('indicator.remove', 'QQQ', { instance: 'ovl:3' }),
      { reply: 'Done.' },
    ])
    const m = p.mount(...GRID())
    const tsla0 = JSON.stringify(settingsOf(m, 't'))
    await m.say(I_TEXT)
    await settled()
    if (srv.results.some(r => r.status === 'proposed')) { await m.say('do it'); await settled() }
    expect(srv.results.length, 'the v2 step runner ran').toBeGreaterThanOrEqual(3)
    const statuses = [...srv.results.map(r => r.status), ...srv.resumes.map(r => r.status)]
    expect(statuses.filter(s => s === 'refused'), JSON.stringify([srv.results, srv.resumes])).toEqual([])
    expect(srv.results.map(r => r.refusal || '').join(' ')).not.toMatch(REFUSED)
    expect(JSON.stringify(inst(m, 's', 'ovl:0'))).not.toBe(DEFAULT_EMA9(m))
    expect(rsi(m)?.inputs?.period).toBe(28)
    expect(inst(m, 'q', 'ovl:3'), p.transcript()).toBeUndefined()
    expect(inst(m, 's', 'ovl:3')).toBeTruthy()
    expect(JSON.stringify(settingsOf(m, 't'))).toBe(tsla0)
  }, 60000)

  it('(h) under v2: SPY weekly by its chart ref, RSI 14 added to TSLA by its chart ref', async () => {
    srv = installStepServer(p, [
      step('chart.setTimeframe', 'SPY', { timeframe: 'W' }),
      step('indicator.add', 'TSLA', { defId: 'rsi', inputs: [{ key: 'period', value: 14 }] }),
      { reply: 'Done.' },
    ])
    const m = p.mount(...GRID())
    await m.say(H_TEXT)
    await settled()
    if (srv.results.some(r => r.status === 'proposed')) { await m.say('do it'); await settled() }
    expect(srv.results.map(r => r.refusal || '').join(' ')).not.toMatch(REFUSED)
    expect(srv.results.length, 'the v2 step runner ran').toBe(2)
    expect(p.instancesOn(m.board, 't').some(i => i.defId === 'rsi'), JSON.stringify(srv.results)).toBe(true)
  }, 60000)
})
