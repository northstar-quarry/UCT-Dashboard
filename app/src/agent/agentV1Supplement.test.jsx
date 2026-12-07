// V1 SUPPLEMENT (UCT_AGENT_V1_SUPPLEMENT_ENABLED, default OFF; nlm1/v1Supplement.js, routing.js routeManifest `opts.supplement`):
//   (a) the two measured misses are IN with the flag on and OUT with it off (a chart-grid request whose "chart" is a verb; a
//       calendar request whose "list" is a verb);
//   (b) the first-call ratchet with the flag on: 0 baseline-IN ids lost and 0 ids that are IN with the flag off lost, on EVERY
//       set; the request bytes it adds stay inside the measured band (median first call, flag on);
//   (c) the supplement never displaces the message's own groups (every group selected off is selected on), never adds
//       agent or undo, and does nothing when v1's own words matched nothing;
//   (d) the flag: absent from the config = no supplement on the useAgent v1 request; on = the supplemented request; only the
//       boolean true reads on.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { manifestFor, plannerV1Manifest, MANIFEST_CONTRACT } from './capabilities'
import { routeManifest, routingNames, selectGroups, GROUPS } from './routing'
import { correctTypos, lexiconFor } from './nl/lexicon'
import { v1Supplement, v2Band } from './nlm1/v1Supplement'
import { routedNames } from './qa/capabilityRegression/testing/route'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import * as agentClient from './agentClient'
import { v1SupplementOn } from './carryover'
import dev from './nlm1/dev/paraphrases.json'
import { WIDGET_HELD_OUT, LIST_HELD_OUT } from './agentExecHeldOut.test.js'
import { WIDGET_TUNE, LIST_TUNE, WIDGET_TUNE2, JOURNAL_TUNE } from './agentExecTune.js'
import { NAME_HELD_OUT, DOOR_HELD_OUT, JOURNAL_HELD_OUT } from './agentExecHeldOut2.test.js'
import { SEARCH_HELD_OUT, SEARCH_CLEAR_HELD_OUT } from './agentExecHeldOut7.test.js'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const GRID = dev.cases[45]                                   // nlm1-dev[45]: needs chartGrid.set; v1 selects `charts` alone
const CAL = 'list the after close reporters this week'       // needs calendar.day; v1 selects `lists` alone ("list" the verb)

const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
const pool = plannerV1Manifest(full).pool
const lex = lexiconFor(null)
const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
const names = routingNames(null)
const optsFor = (r = {}) => ({ enabled: true, recentActions: r.recentActions || [], pendingActions: [], limit: MANIFEST_CONTRACT.limits.maxCapabilities,
  budget: MANIFEST_CONTRACT.routingThreshold, names, correct, ...(r.after ? { after: r.after } : {}) })
const route = (text, r, on) => routeManifest(full, text, { ...optsFor(r), ...(on ? { supplement: v1Supplement(pool, correct) } : {}) })
const has = (x, name) => x.manifest.some(c => c.name === name)

/** The first-call ratchet's own requests (qa/firstCallRatchet.test.js requests()), same ids. */
function requests() {
  const rows = []
  dev.cases.forEach((c, i) => rows.push({ id: `nlm1-dev[${i}]`, set: 'nlm1 dev paraphrases', text: c.text, recentActions: c.recentActions, after: c.after, plans: c.needs ? [c.needs] : null }))
  const dir = path.join(__dirname, '__fixtures__', 'nlIntent')
  for (const f of ['corpus.json', 'dev-nl1.json', 'heldout-v1.json', 'heldout-v2.json']) {
    for (const c of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).cases) {
      const turns = Array.isArray(c.turns) ? c.turns : [c]
      turns.forEach((t, i) => {
        const e = t.expect || {}
        const plans = [e.ops, ...(e.alt || [])].filter(p => Array.isArray(p) && p.length).map(p => p.map(o => o.a))
        rows.push({ id: `${f}:${c.id}${turns.length > 1 ? '#' + i : ''}`, set: f, text: t.text ?? t.say ?? t.message, plans: plans.length ? plans : null })
      })
    }
  }
  const ex = (name, cases, action) => cases.forEach((c, i) => rows.push({ id: `${name}[${i}]${c.row ? ':' + c.row : ''}`, set: name, text: c.text, plans: [[action]] }))
  ex('agentExec widget held-out', WIDGET_HELD_OUT, 'widget.setOption')
  ex('agentExec widget tune', WIDGET_TUNE, 'widget.setOption')
  ex('agentExec widget tune2', WIDGET_TUNE2, 'widget.setOption')
  ex('agentExec list held-out', LIST_HELD_OUT, 'chart.setSetting')
  ex('agentExec list tune', LIST_TUNE, 'chart.setSetting')
  ex('agentExec name held-out2', NAME_HELD_OUT, 'widget.setOption')
  ex('agentExec door held-out2', DOOR_HELD_OUT, 'widget.setOption')
  ex('agentExec journal held-out2', JOURNAL_HELD_OUT, 'widget.sendToJournal')
  ex('agentExec journal tune2', JOURNAL_TUNE, 'widget.sendToJournal')
  ex('agentExec search held-out7', [...SEARCH_HELD_OUT, ...SEARCH_CLEAR_HELD_OUT], 'widget.setOption')
  return rows.filter(r => r.plans && typeof r.text === 'string')
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0 }

describe('(a) the two measured misses', () => {
  it('a chart-grid request whose "chart" is a verb: chartGrid.set OUT off, IN on', () => {
    expect(GRID.needs).toEqual(['chartGrid.set'])
    expect(has(route(GRID.text, GRID, false), 'chartGrid.set')).toBe(false)
    expect(has(route(GRID.text, GRID, true), 'chartGrid.set')).toBe(true)
    expect(routedNames(GRID.text).names).not.toContain('chartGrid.set')                     // the capreg builder: off by default
    expect(routedNames(GRID.text, { supplement: true }).names).toContain('chartGrid.set')
  })
  it('a calendar request whose "list" is a verb: calendar.day OUT off, IN on', () => {
    expect(has(route(CAL, {}, false), 'calendar.day')).toBe(false)
    expect(has(route(CAL, {}, true), 'calendar.day')).toBe(true)
    expect(routedNames(CAL, { supplement: true }).names).toContain('calendar.day')
  })
})

describe('(b) the first-call ratchet with the flag on', () => {
  const rows = requests()
  const base = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, 'qa', 'firstCallRatchet.baseline.json'), 'utf8')).v1)
  const calls = rows.map(r => {
    const off = route(r.text, r, false), on = route(r.text, r, true)
    const isIn = (x) => { const n = new Set(x.manifest.map(c => c.name)); return r.plans.some(p => p.every(a => n.has(a))) }
    return { r, off, on, inOff: isIn(off), inOn: isIn(on) }
  })
  it('0 IN lost on every set: neither a baseline-IN id nor an id IN with the flag off', () => {
    const lost = calls.filter(c => !c.inOn && (c.inOff || base.has(c.r.id))).map(c => `${c.r.id} (${c.r.set})`)
    expect(lost).toEqual([])
    const sets = [...new Set(rows.map(r => r.set))]
    expect(sets.length).toBeGreaterThanOrEqual(15)
    const gained = calls.filter(c => c.inOn && !c.inOff).length
    console.log(`[v1 supplement] ${rows.length} requests in ${sets.length} sets · IN off ${calls.filter(c => c.inOff).length} · on ${calls.filter(c => c.inOn).length} · gained ${gained} · lost 0`)
    expect(gained).toBeGreaterThan(0)
  })
  it('the bytes it adds stay inside the measured band (the band, never the wider relative cut)', () => {
    const bytes = (x) => JSON.stringify(x.manifest).length
    const offMed = median(calls.map(c => bytes(c.off))), onMed = median(calls.map(c => bytes(c.on)))
    const changed = calls.filter(c => bytes(c.on) !== bytes(c.off)).length
    console.log(`[v1 supplement] median first-call bytes ${offMed} → ${onMed} · first calls changed ${changed} of ${calls.length}`)
    expect(onMed).toBeLessThanOrEqual(Math.round(offMed * 1.35))
    expect(changed).toBeLessThanOrEqual(Math.round(calls.length * 0.25))
  })
})

describe('(c) never displaces, never agent/undo, nothing when nothing matched', () => {
  const rows = requests()
  it('every group selected with the flag off is still selected with it on', () => {
    const bad = []
    for (const r of rows) {
      const off = route(r.text, r, false), on = route(r.text, r, true)
      const offSel = off.routing ? off.routing.selected : GROUPS.map(g => g.id)
      const onSel = new Set(on.routing ? on.routing.selected : GROUPS.map(g => g.id))
      if (offSel.some(id => !onSel.has(id))) bad.push(r.id)
    }
    expect(bad).toEqual([])
  })
  it('the band never names agent or undo, and a supplement that does is ignored', () => {
    for (const r of rows) expect(v2Band(pool, r.text, { correct }).filter(id => id === 'agent' || id === 'undo')).toEqual([])
    const msg = GRID.text
    const plain = routeManifest(full, msg, optsFor(GRID))
    const forced = routeManifest(full, msg, { ...optsFor(GRID), supplement: () => ['undo', 'agent', 'nope'] })
    expect(forced).toEqual(plain)
  })
  it('a message v1\'s own words did not match routes exactly as master (no supplement asked)', () => {
    const unmatched = rows.filter(r => !selectGroups(r.text, optsFor(r)).matched)
    expect(unmatched.length).toBeGreaterThan(0)
    const spy = vi.fn(() => ['chartGrid', 'calendar'])
    for (const r of unmatched) expect(routeManifest(full, r.text, { ...optsFor(r), supplement: spy })).toEqual(route(r.text, r, false))
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('(d) the flag on the useAgent v1 request', () => {
  const firstBody = async (on) => {
    agentClient._resetAgentConfig()
    if (on !== null) vi.spyOn(agentClient, 'serverV1Supplement').mockImplementation(() => on)
    const p = setupPanel()
    const { say } = p.mount(...TWO())
    await say(GRID.text)
    const body = p.lastTurnBody ? p.lastTurnBody() : null
    return body
  }
  it.each([
    ['true (boolean)', () => true, true],
    ['"true" (string)', () => 'true', false],
    ['1', () => 1, false],
    ['a throw', () => { throw new Error('config broke') }, false],
  ])('the reader: %s', (_l, impl, want) => {
    vi.spyOn(agentClient, 'serverV1Supplement').mockImplementation(impl)
    expect(v1SupplementOn()).toBe(want)
  })
  it('the server default (config answered without `v1_supplement`) reads off', () => {
    agentClient._resetAgentConfig()
    expect(v1SupplementOn()).toBe(false)
  })
  it('off (no key): the v1 request carries no supplement group; on: it carries chartGrid.set', async () => {
    const offBody = await firstBody(null)
    expect(offBody?.capabilities?.length).toBeGreaterThan(0)
    expect(offBody.capabilities.map(c => c.name)).not.toContain('chartGrid.set')
    cleanup()
    const onBody = await firstBody(true)
    expect(onBody.capabilities.map(c => c.name)).toContain('chartGrid.set')
  }, 60000)
})
