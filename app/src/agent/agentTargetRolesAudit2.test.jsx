// TARGET vs REFERENCE — AUDIT-2 HOLD pins (12-09, d0f2021d): X2 the config reader, X6/X7 each half of R3, X8a R2's `unique`,
// X11 the v1 choice order, X14 MATCH2_RE, X18 v2 candidates never hold a written chart, X19 fail-OPEN (kept: roles is additive —
// the v1 rails and the v2 target check still run after it), X20 a query op is never objected to.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO, FOUR } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import * as agentClient from './agentClient'
import { chartRoles } from './conversation'

const sw = vi.hoisted(() => ({ breakHost: false }))
vi.mock('./targetRoles', async (importOriginal) => {
  const m = await importOriginal()
  const broken = (host) => ({ ...host, charts: { ...host.charts, list: () => { throw new Error('board unreadable') } } })
  return { ...m, targetRoleVerdict: (a) => m.targetRoleVerdict(sw.breakHost ? { ...a, host: broken(a.host) } : a) }
})
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { sw.breakHost = false; vi.restoreAllMocks(); cleanup() })

const { targetRoleVerdict } = await vi.importActual('./targetRoles')
const hostOf = (board, sel = null) => {
  const p = setupPanel(); const { h } = p.mount(...board); if (sel) p.select(sel)
  const charts = h.charts.list()
  const at = (pos) => charts.find(c => c.position === pos)?.ref
  const ref = (sym) => charts.find(c => String(c.symbol).toUpperCase() === sym)?.ref
  return { h, at, ref, charts }
}
const ixe = (r) => `ixe:${r}`
const copyTo = (to, from) => ({ action: 'indicatorCopy.copyTo', target: ixe(to), args: { from, instances: [] } })
const tf = (on) => ({ action: 'chart.setTimeframe', target: on, args: { timeframe: 'W' } })

describe('X2: the config reader turns roles on ONLY for the boolean true', () => {
  it.each([[true, true], ['1', false], ['yes', false], ['true', false], [1, false], [null, false]])('target_roles = %j → %j', async (val, want) => {
    agentClient._resetAgentConfig()
    const prev = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(val === null ? {} : { target_roles: val }), { status: 200, headers: { 'content-type': 'application/json' } }))
    try { await agentClient.loadAgentConfig() } finally { globalThis.fetch = prev }
    expect(agentClient.serverTargetRoles()).toBe(want)
  })
})

describe('X6 / X7: each half of R3', () => {
  it('(a) a copy whose target is NOT a named destination, its `from` not one either → R3', () => {
    const { h, at } = hostOf(FOUR())
    const text = 'copy the indicators from the top left chart to the top right one'
    expect(chartRoles(text, { host: h })).toEqual({ kind: 'copy', targets: [at('top-right')], reference: null })
    expect(targetRoleVerdict({ host: h, ops: [copyTo(at('bottom-left'), at('top-left'))], text })?.rule).toBe('R3')
  })
  it('(b) X7 decision: a `from` that is ALSO a destination is NOT judged — "to all my charts" includes the source, the copy is correct', () => {
    const { h, at } = hostOf(FOUR())
    const text = 'copy the indicators from the top left chart to all my charts'
    expect(chartRoles(text, { host: h })?.targets).toContain(at('top-left'))
    expect(targetRoleVerdict({ host: h, ops: [copyTo(at('top-right'), at('top-left')), copyTo(at('bottom-left'), at('top-left'))], text })).toBe(null)
  })
})

describe('X8a: R2 `unique` — one target is unique (v2 HARD), two or more are not (v2 SOFT)', () => {
  it('one target', () => {
    const { h, ref } = hostOf(TWO())
    expect(targetRoleVerdict({ host: h, ops: [tf(ref('AMD'))], text: 'make the left chart look like the right one' })).toMatchObject({ rule: 'R2', unique: true })
  })
  it('three targets', () => {
    const { h, charts } = hostOf(FOUR(), 'c0')
    const v = targetRoleVerdict({ host: h, ops: [tf(charts.find(c => c.ref === 'c0').ref)], text: 'make all my charts match this one' })
    expect(v).toMatchObject({ rule: 'R2', unique: false })
    expect(v.targets.length).toBe(3)
  })
})

describe('X14: a MATCH2_RE sentence', () => {
  it('"match the left chart to the right one" → match roles', () => {
    const { h, ref } = hostOf(TWO())
    expect(chartRoles('match the left chart to the right one', { host: h })).toEqual({ kind: 'match', targets: [ref('NVDA')], reference: ref('AMD') })
  })
})

describe('X20: a query op is never objected to', () => {
  it('a read of the reference chart under a match sentence → no verdict', () => {
    const { h, ref } = hostOf(TWO())
    const read = { action: 'indicator.list', target: `ind:${ref('AMD')}`, args: {} }
    expect(targetRoleVerdict({ host: h, ops: [read], text: 'make the left chart look like the right one' })).toBe(null)
  })
})

describe('X19: fail-OPEN (kept) — an unreadable board gives no role objection, and the other checks still run', () => {
  it('the verdict itself → null', () => {
    const { h } = hostOf(TWO())
    const broken = { ...h, charts: { ...h.charts, list: () => { throw new Error('x') } } }
    expect(targetRoleVerdict({ host: broken, ops: [tf('cl')], text: 'make the left chart look like the right one' })).toBe(null)
    // the OUTER catch (the per-kind and reader catches handle an unreadable board themselves): a malformed plan that throws
    // before any of them → still no objection
    expect(targetRoleVerdict({ host: h, ops: { not: 'a list' }, text: 'make the left chart look like the right one' })).toBe(null)
    expect(targetRoleVerdict({ host: h, ops: 'x', text: 'make the left chart look like the right one' })).toBe(null)
  })
  it('v1: the turn proceeds to its existing rails (the target-ticker rail still asks)', async () => {
    agentClient._resetAgentConfig()
    vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
    sw.breakHost = true
    const p = setupPanel()
    const { say } = p.mount(...TWO())
    p.st.envelopes.push(b => p.env('apply', [{ action: 'chart.setTimeframe', target: b.context.charts.find(c => c.label.includes('(NVDA)')).ref, args: { timeframe: 'W' } }]))
    const out = await say('retune the AMD chart like the NVDA chart')
    expect(out).toContain('Did you mean Chart (AMD)?')
    expect(out).not.toContain('as the chart to')
  }, 30000)
  it('v2: the target check still runs (its own rails object)', async () => {
    agentClient._resetAgentConfig()
    vi.spyOn(agentClient, 'serverV2TargetCheck').mockImplementation(() => 'card')
    vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
    sw.breakHost = true
    const p = setupPanel()
    const srv = installStepServer(p, [(c) => tf(c.body.context.charts.find(x => x.label.includes('(NVDA)')).ref), { reply: 'ok' }])
    const { say } = p.mount(...TWO())
    await say('retune the AMD chart like the NVDA chart')
    await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 10000 })
    expect(srv.results.map(r => r.status)).toEqual(['refused'])
    expect(srv.results[0].refusal).toContain('Target check')
    expect(srv.results[0].refusal).not.toContain('as the chart to change')
    srv.uninstall?.()
  }, 30000)
})

describe('X11 / X18: the v1 choice order and the v2 candidates', () => {
  const chOf = (b, pos) => b.context.charts.find(c => c.position === pos)?.ref
  const ixeOf = (b, pos) => (b.context.indicatorEdits || []).find(x => x.position === pos)?.ref
  it('X11 v1: the named destination first, the reference last', async () => {
    agentClient._resetAgentConfig()
    vi.spyOn(agentClient, 'serverTargetRoles').mockImplementation(() => true)
    const p = setupPanel()
    const { say } = p.mount(...FOUR())
    // (the plan writes the top-left chart, which the words name — no earlier rail objects — copying from the bottom-left one)
    p.st.envelopes.push(b => p.env('apply', [{ action: 'indicatorCopy.copyTo', target: ixeOf(b, 'top-left'), args: { from: chOf(b, 'bottom-left'), instances: [] } }]))
    await say('copy the indicators from the top left chart to the top right one')
    const qs = screen.getAllByTestId('agent-question')
    const labels = [...qs[qs.length - 1].querySelectorAll('button')].map(b => b.textContent)
    expect(labels).toEqual(['Chart (QQQ)', 'Chart (NVDA)'])                         // top-right (the destination), then bottom-left (the reference)
  }, 30000)
  it('X18 property: over every role verdict the pins produce, the candidates never hold a chart the plan wrote', () => {
    const { h, at } = hostOf(FOUR(), 'c0')
    const cases = [
      [[copyTo(at('bottom-left'), at('top-left'))], 'copy the indicators from the top left chart to the top right one'],
      [[copyTo(at('top-left'), at('bottom-left'))], 'copy the indicators from the top left chart to the top right one'],
      [[tf('c0')], 'make all my charts match this one'],
      [[tf(at('top-left'))], 'x', at('top-left')],
    ]
    for (const [ops, text, declared] of cases) {
      const v = targetRoleVerdict({ host: h, ops, text, declared: declared || null })
      expect(v).not.toBe(null)
      expect(v.targets.filter(c => v.wrote.includes(c))).toEqual([])
    }
  })
})
