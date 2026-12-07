// TOOL-CHOICE LINT (2026-12-07; investigation C:/w/INVESTIGATION-3975-REAL-VS-SCRIPTED-1207.md §3a): two capabilities offered
// in the same request that claim the same trigger words make the model guess. In PR-check 1 the model, asked a study
// question, reached for the `stockStudies` group (the six one-stock records) instead of study.run. So:
//   RULE: every capability that declares `choose` ({ words, when, notWhen }) and shares a trigger WORD with another one
//   must name that other one — by capability name or by its routing group — in `notWhen`, both ways. A capability that
//   claims a word another declares without saying when not to pick it FAILS here.
//   SEED: study.run and the stockStudies six declare `choose`, and do overlap (so the rule covers the pair that failed).
// The `when` / `notWhen` lines reach the model as the manifest entry's own `choose` text, which the server prints on the
// action's catalog line (turn._catalog_lines, planner v1 and v2: tests/test_uct_agent_choose.py), never in summary / hints,
// which routing v2 and the typo lexicon read: routing and typo correction are unchanged.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { getCapability, allCapabilityNames, manifestFor, chooseText, MANIFEST_CONTRACT } from '../capabilities'
import { registerBuiltins, registerServerGatedBuiltins } from '../builtins'
import '../terminalWaves'
import { loadAgentConfig, _resetAgentConfig } from '../agentClient'
import { registerStudyCapabilities, _unregisterStudyForTest } from '../capabilities/study'
import { groupOfAction } from '../routing'
import { ROUTE_GROUP as STOCK_STUDIES } from '../capabilities/terminalDataWave10'
import { PROD_KINDS } from './capabilityRegression/testing/registry'

registerBuiltins()
const WAVE10_KINDS = ['stock.stats', 'stock.volumeFootprint', 'stock.factorExposure', 'stock.setupHistory', 'company.publicRecords', 'ownership.funds']
const realFetch = globalThis.fetch
beforeAll(async () => {
  _resetAgentConfig()
  globalThis.fetch = vi.fn(async (url) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/config') {
      return json({ stream: false, nl1: false, data: true, scan: true, planner: 'v1', study: true,
        data_kinds: [...PROD_KINDS, ...WAVE10_KINDS, 'catalog.describe', 'study.run'] })
    }
    return json({})
  })
  await loadAgentConfig()
  registerServerGatedBuiltins()
  registerStudyCapabilities()
})
afterAll(() => { _unregisterStudyForTest(); _resetAgentConfig(); globalThis.fetch = realFetch })

const declared = () => allCapabilityNames().map(getCapability).filter(c => c?.choose)
const words = (c) => new Set(c.choose.words.map(w => w.trim().toLowerCase()))
const names = (c, other) => Object.keys(c.choose.notWhen).some(k => k === other.name || k === groupOfAction(other.name))

/** Every pair that shares a trigger word without a disambiguating line, either way → ["a ↔ b: word"]. */
function toolChoiceProblems(caps) {
  const out = []
  for (let i = 0; i < caps.length; i++) {
    for (let j = i + 1; j < caps.length; j++) {
      const a = caps[i], b = caps[j]
      const shared = [...words(a)].filter(w => words(b).has(w))
      if (!shared.length) continue
      // two capabilities of the SAME routing group share their group's words by design: one group, one subject
      if (groupOfAction(a.name) && groupOfAction(a.name) === groupOfAction(b.name)) continue
      if (!names(a, b)) out.push(`${a.name} does not say when not to pick it instead of ${b.name} (shared: ${shared.join(', ')})`)
      if (!names(b, a)) out.push(`${b.name} does not say when not to pick it instead of ${a.name} (shared: ${shared.join(', ')})`)
    }
  }
  return out
}

describe('tool-choice lint: overlapping trigger words need a disambiguating line, both ways', () => {
  it('seed: study.run and the six stockStudies capabilities declare `choose` (armed), and they DO overlap', () => {
    const d = declared().map(c => c.name)
    expect(d).toContain('study.run')
    const six = allCapabilityNames().filter(n => groupOfAction(n) === STOCK_STUDIES)
    expect(six.length).toBe(6)
    for (const n of six) expect(d, n).toContain(n)
    const study = getCapability('study.run')
    for (const n of six) expect([...words(study)].some(w => words(getCapability(n)).has(w)), `${n} overlaps study.run`).toBe(true)
  })
  it('no registered pair shares a trigger word without a line naming the other (by name or group)', () => {
    expect(toolChoiceProblems(declared())).toEqual([])
  })
  it('the rule bites: a capability claiming study.run\'s words with no notWhen line fails', () => {
    const intruder = { name: 'zz.lintIntruder', choose: { words: ['backtest'], when: 'x', notWhen: {} } }
    const problems = toolChoiceProblems([...declared(), intruder])
    expect(problems.some(p => p.startsWith('zz.lintIntruder does not say'))).toBe(true)
    expect(problems.some(p => p.startsWith('study.run does not say'))).toBe(true)
  })
  it('UCT_AGENT_CHOOSE_LINES off (the default: no `chooseLines`): the manifest is master\'s, byte for byte — no `choose` key anywhere', () => {
    const ctx = { surface: 'terminal', createIndicator: true, manageIndicators: true }
    const off = manifestFor(ctx)
    expect(off.filter(e => 'choose' in e).map(e => e.name)).toEqual([])
    expect(JSON.stringify(manifestFor({ ...ctx, chooseLines: false }))).toBe(JSON.stringify(off))
    // on, only the declaring capabilities gain the key, and nothing else in any entry moves
    const on = manifestFor({ ...ctx, chooseLines: true })
    expect(JSON.stringify(on.map(({ choose: _c, ...e }) => e))).toBe(JSON.stringify(off))
    expect(on.filter(e => 'choose' in e).length).toBe(declared().filter(c => off.some(e => e.name === c.name)).length)
  })
  it('the lines reach the model as the entry\'s own `choose` (under maxChoose); summary and hints are untouched', () => {
    const m = manifestFor({ surface: 'terminal', createIndicator: true, manageIndicators: true, chooseLines: true })
    let seen = 0
    for (const c of declared()) {
      const e = m.find(x => x.name === c.name)
      if (!e) continue
      seen++
      expect(e.choose, c.name).toBe(chooseText(c.choose))
      expect(e.choose, c.name).toContain(`Use it for: ${c.choose.when}`)
      for (const line of Object.values(c.choose.notWhen)) expect(e.choose, c.name).toContain(line)
      expect(e.choose.length, c.name).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxChoose)
      expect(`${e.summary} ${e.hints || ''}`, c.name).not.toContain('Use it for:')
    }
    expect(seen, 'study.run and the six are in the terminal manifest').toBeGreaterThanOrEqual(7)
    expect(m.filter(e => 'choose' in e).length, 'only a declaring capability carries the key').toBe(seen)
  })
})
