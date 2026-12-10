// FIRST-CALL HEADROOM (#4167, routed budget 55 -> 57): backs the claim that the budget lets the two pending Charts actions —
// chart.setFund (#4153) and chart.setHeaderStatLook (#4157), both in `charts` — land with ZERO first-call ratchet losses.
// The two are registered here as stand-ins from their OWN manifest entries (name, summary, hints, args, read from their PR
// heads' manifest.golden.json: firstCallHeadroom.standins.json), so routing v2's index sees exactly the words they bring.
// Every request the first-call ratchet routes (the same sets, the same call) is routed through v1 and v2:
//   - at the CONTRACT budget (routingThreshold): no id the committed ratchet baseline holds as IN is OUT;
//   - SENSITIVITY CONTROL at 55 (the old budget): the same two actions DO cost baseline ids, so this pin can fail.
// Ids only, never request text.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { manifestFor, MANIFEST_CONTRACT, registerCapability } from '../capabilities'
import { routeManifest, routingNames, groupOfAction } from '../routing'
import { routeManifestV2 } from '../nlm1/routingV2'
import { correctTypos, lexiconFor } from '../nl/lexicon'
import dev from '../nlm1/dev/paraphrases.json'
import { WIDGET_HELD_OUT, LIST_HELD_OUT } from '../agentExecHeldOut.test.js'
import { WIDGET_TUNE, LIST_TUNE, WIDGET_TUNE2, JOURNAL_TUNE } from '../agentExecTune.js'
import { NAME_HELD_OUT, DOOR_HELD_OUT, JOURNAL_HELD_OUT } from '../agentExecHeldOut2.test.js'
import { SEARCH_HELD_OUT, SEARCH_CLEAR_HELD_OUT } from '../agentExecHeldOut7.test.js'
import { registerCatalog } from './capabilityRegression/testing/registry'
import STANDINS from './firstCallHeadroom.standins.json'

await registerCatalog()
for (const c of STANDINS) {
  registerCapability({ name: c.name, summary: c.summary, hints: c.hints, args: c.args, target: 'chart', surfaces: ['charts'],
    available: (ctx) => ctx.surface === 'charts', check: () => null, apply: (st) => st, describe: () => null })
}
const BASE = JSON.parse(fs.readFileSync(path.join(__dirname, 'firstCallRatchet.baseline.json'), 'utf8'))
const NL_DIR = path.join(__dirname, '..', '__fixtures__', 'nlIntent')
const NL_FILES = ['corpus.json', 'dev-nl1.json', 'heldout-v1.json', 'heldout-v2.json']

// the first-call ratchet's own request set (qa/firstCallRatchet.test.js requests()), built from the same sources
function requests() {
  const rows = []
  dev.cases.forEach((c, i) => rows.push({ id: `nlm1-dev[${i}]`, text: c.text, recentActions: c.recentActions, after: c.after, plans: c.needs ? [c.needs] : null }))
  for (const f of NL_FILES) {
    const data = JSON.parse(fs.readFileSync(path.join(NL_DIR, f), 'utf8'))
    for (const c of data.cases) {
      const turns = Array.isArray(c.turns) ? c.turns : [c]
      turns.forEach((t, i) => {
        const e = t.expect || {}
        const plans = [e.ops, ...(e.alt || [])].filter(p => Array.isArray(p) && p.length).map(p => p.map(o => o.a))
        rows.push({ id: `${f}:${c.id}${turns.length > 1 ? '#' + i : ''}`, text: t.text ?? t.say ?? t.message, plans: plans.length ? plans : null })
      })
    }
  }
  const ex = (name, cases, action) => cases.forEach((c, i) => rows.push({ id: `${name}[${i}]${c.row ? ':' + c.row : ''}`, text: c.text, plans: [[action]] }))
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

/** baseline-IN ids that are OUT of their first call at `budget`, per router. */
function lostAt(budget, rows) {
  const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
  const names = routingNames(null)
  const lex = lexiconFor(null)
  const correct = (t) => (correctTypos(t, lex) || []).map(v => v.text)
  const lost = { v1: [], v2: [] }
  for (const r of rows) {
    const opts = { enabled: true, recentActions: r.recentActions || [], pendingActions: [], limit: MANIFEST_CONTRACT.limits.maxCapabilities,
      budget, names, correct, ...(r.after ? { after: r.after } : {}) }
    for (const [router, fn] of [['v1', routeManifest], ['v2', routeManifestV2]]) {
      if (!BASE[router].includes(r.id)) continue
      const have = new Set(fn(full, r.text, opts).manifest.map(c => c.name))
      if (!r.plans.some(p => p.every(n => have.has(n)))) lost[router].push(r.id)
    }
  }
  return lost
}

describe('first-call headroom for the pending Charts actions (#4153, #4157)', () => {
  const rows = requests()
  it('the stand-ins are registered in `charts` from their own manifest entries', () => {
    const full = manifestFor({ surface: 'charts', createIndicator: true, manageIndicators: true })
    for (const c of STANDINS) {
      expect(full.map(x => x.name)).toContain(c.name)
      expect(groupOfAction(c.name)).toBe('charts')
    }
  })
  it('at the contract budget: zero first-call ratchet losses on v1 and v2', () => {
    expect(MANIFEST_CONTRACT.routingThreshold).toBe(57)
    expect(lostAt(MANIFEST_CONTRACT.routingThreshold, rows)).toEqual({ v1: [], v2: [] })
  }, 600000)
  it('SENSITIVITY CONTROL: at the old budget (55) the same two actions DO lose baseline ids', () => {
    const lost = lostAt(55, rows)
    expect(lost.v1.length + lost.v2.length).toBeGreaterThan(0)
  }, 600000)
})
