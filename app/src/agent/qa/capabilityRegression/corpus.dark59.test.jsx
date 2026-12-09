// CAPABILITY REGRESSION · the DARK corpus with ROUTING BUDGET 59 ON (UCT_AGENT_ROUTING_59_ENABLED, routing59.js) — the explicit
// flag-ON suite (#4153, AUDIT option B 12-07). The dark entries that NEED an action registered only behind that flag
// (routing59.ROUTING_59_ACTIONS: chart.setETF …) run here, at all three levels — (a) routing, (b) deterministic, (c) final
// state through the real panel — with every gated kind on AND the server's config saying `routing_59: true`, so the browser
// registers the gated actions and packs under the flag's budget, exactly as an owner gets it on flipping the flag.
// The switch is THIS FILE: configFor (the config the registry and the replay harness serve) gains `routing_59: true` here
// only; every other suite serves the base config. No model, no market value.
import { describe, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog, ALL_KINDS, isDarkFlagOn, configFor } from './testing/registry'
import { corpus, phrasingsOf, gapIt, deterministicReading, equivalent } from './testing/corpus'
import { routedNames } from './testing/route'
import { wordsSelect, groupOfAction } from '../../routing'
import { panelHost } from './testing/harness'
import { replay } from './testing/run'
import { pinClock, CLOCK } from './testing/clock'
import clockExpectations from './baseline/clockExpectations.json'
import { routing59On, routingBudget, ROUTING_59_ACTIONS } from '../../routing59'
import { studyArmed } from '../../capabilities/study'
import { MANIFEST_CONTRACT } from '../../capabilities'

// the replay harness reads configFor(kinds) for the panel's /api/agent/config: in THIS file it serves the flag on
vi.mock('./testing/registry', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, configFor: (kinds, o = {}) => m.configFor(kinds, { ...o, routing59: true }) }
})
vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

pinClock()
await registerCatalog(ALL_KINDS, { routing59: true })
afterEach(() => { vi.restoreAllMocks(); cleanup() })

// the dark entries that need an action registered only behind UCT_AGENT_ROUTING_59_ENABLED (registry.isDarkFlagOn; the
// flag-OFF dark suite runs exactly the rest: darkPartition.test.js)
const entries = corpus.intents.filter(isDarkFlagOn)

describe('the flag-ON dark suite serves routing_59 and holds every dark entry that needs a gated action', () => {
  const run = gapIt(null).run
  run('the config says routing_59, the flag reads on, and the gated actions are entries here', () => {
    expect(configFor(ALL_KINDS).routing_59).toBe(true)
    expect(routing59On()).toBe(true)
    expect(entries.length).toBeGreaterThan(0)
    for (const a of ROUTING_59_ACTIONS) expect(entries.some(e => e.needs.includes(a)), `${a}: no dark corpus entry needs it`).toBe(true)
  })
})

// the whole catalog serves `study` (configFor(ALL_KINDS)): this suite is an ARMED admin with the flag on, so each request packs
// under 58 (routing59.routingBudget({ extras }): 60 − study.catalog − study.run) and the armed study.* rides along, never dropped
describe('the flag-ON dark suite is an armed admin: budget 58, study.catalog + study.run on every request (#4153 joint NO-GO)', () => {
  const run = gapIt(null).run
  run('armed, flag on, budget 58 under the ceiling of 60', () => {
    expect(studyArmed()).toBe(true)
    expect(routingBudget({ extras: 2 })).toBe(MANIFEST_CONTRACT.limits.maxCapabilities - 2)
    expect(routingBudget({ extras: 2 })).toBe(58)
  })
  for (const intent of entries) {
    for (const ph of phrasingsOf(intent)) {
      for (const v2 of [false, true]) {
        run(`${intent.id} "${ph.text}" (${v2 ? 'v2' : 'v1'}): the gated action and study.* both ride, ≤ 58 routed + 2`, () => {
          const o = { host: panelHost(intent.board), recentActions: intent.recentActions || [], v2 }
          const sel = routedNames(ph.text, { ...o, outside: false }).names
          const req = routedNames(ph.text, o).names
          expect(sel.length).toBeLessThanOrEqual(58)
          expect(sel.some(n => n.startsWith('study.'))).toBe(false)
          for (const a of intent.needs) expect(req).toContain(a)
          expect(req.filter(n => n.startsWith('study.'))).toEqual(['study.catalog', 'study.run'])
          expect(req.length).toBeLessThanOrEqual(MANIFEST_CONTRACT.limits.maxCapabilities)
        })
      }
    }
  }
})

for (const intent of entries) {
  describe(`(a) routing · ${intent.id} [dark, routing 59]`, () => {
    for (const ph of phrasingsOf(intent)) {
      const { run, tag } = gapIt(ph.gaps?.a)
      run(`"${ph.text}" routes ${intent.needs.join(' + ')}${tag}`, () => {
        const host = panelHost(intent.board)
        const { names, overBudget } = routedNames(ph.text, { host, recentActions: intent.recentActions || [] })
        for (const a of intent.needs) expect(names, `"${ph.text}" → ${a}`).toContain(a)
        for (const a of intent.needs) expect(overBudget, `"${ph.text}": ${a}'s group was cut by the budget`).not.toContain(groupOfAction(a))
        for (const g of intent.ownWords || []) expect(wordsSelect(g, ph.text), `"${ph.text}" names the ${g} group by its own words`).toBe(true)
      })
    }
  })
  describe(`(b) deterministic · ${intent.id} [dark, routing 59]`, () => {
    for (const ph of phrasingsOf(intent)) {
      if (ph.prelude) continue
      const { run, tag } = gapIt(ph.gaps?.b)
      run(`"${ph.text}"${ph.det === 'required' ? ' (required)' : ''}${tag}`, () => {
        const r = deterministicReading(ph.text, panelHost(intent.board))
        if (ph.det === 'required') expect(r, `"${ph.text}" must be read without the model`).not.toBeNull()
        if (r && intent.deterministic) expect(equivalent(r, intent.deterministic), `"${ph.text}" read as ${JSON.stringify(r)}`).toBe(true)
        if (r && !intent.deterministic) expect(r.say || r.plan?.length === 0 || r.kind, `"${ph.text}" claimed by ${r.via} for an intent with no deterministic plan: ${JSON.stringify(r)}`).toBeFalsy()
      })
    }
  })
  // (c) final state through the real panel: the same steps testing/finalState.jsx replays
  describe(`(c) final state · ${intent.id} [routing 59]`, () => {
    for (const ph of phrasingsOf(intent)) {
      const { run, tag } = gapIt(ph.gaps?.c)
      run(`"${ph.text}"${tag}`, async () => {
        const byClock = clockExpectations.intents[intent.id]?.[CLOCK]?.expect
        await replay({ board: intent.board, seed: intent.seed, kinds: intent.kinds, steps: [...(intent.before || []), ...(ph.prelude || []).map(say => ({ say })),
          { say: ph.text, model: intent.model, expect: byClock || intent.expect, approve: byClock ? undefined : intent.approve, afterApprove: byClock ? undefined : intent.afterApprove }] }, `${intent.id} "${ph.text}"`)
      }, 40000)
    }
    if (intent.undo && !clockExpectations.intents[intent.id]?.[CLOCK]) {
      const first = phrasingsOf(intent).find(ph => !ph.gaps?.c) || phrasingsOf(intent)[0]
      const { run: undoRun, tag: undoTag } = gapIt(intent.undo.gap)
      undoRun(`undo: "${first.text}" then "${intent.undo.say}" puts it back${undoTag}`, async () => {
        const apply = intent.undo.applyFirst ? { approve: intent.approve, afterApprove: intent.afterApprove } : {}
        await replay({ board: intent.board, seed: intent.seed, kinds: intent.kinds, steps: [...(intent.before || []), { say: first.text, model: intent.model, expect: intent.expect, ...apply }, intent.undo] }, `${intent.id} undo`)
      }, 40000)
    }
  })
}
