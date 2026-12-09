// ROUTING BUDGET 59 (UCT_AGENT_ROUTING_59_ENABLED, routing59.js) × the capability-regression harness (#4153, AUDIT option B 12-07):
//   • PARTITION: the flag-OFF dark suite (corpus.dark.test.jsx) runs exactly the dark entries that need NO flag-gated action,
//     the flag-ON dark suite (corpus.dark59.test.jsx) exactly the ones that need one — together all of the dark corpus, no
//     overlap; counts pinned (flag-OFF = the base's 88 dark intents; flag-ON = the 2 chart.setETF entries);
//   • the switch is EXPLICIT: configFor(kinds) without options never carries routing_59;
//   • the flag-OFF whole catalog (registerCatalog(ALL_KINDS)) registers no gated action — it is the base's catalog — and the
//     flag-ON one (registerCatalog(ALL_KINDS, { routing59: true })) is that plus exactly the gated actions.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { registerCatalog, ALL_KINDS, PROD_KINDS, configFor, isDark, isDarkFlagOff, isDarkFlagOn, needsRouting59 } from './testing/registry'
import { corpus, golden } from './testing/corpus'
import { allCapabilityNames } from '../../capabilities'
import { _resetChartRouting59ForTest } from '../../capabilities/chart'
import { ROUTING_59_ACTIONS } from '../../routing59'
import contract from './coverage/contract.json'
import { pinClock } from './testing/clock'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const src = (f) => fs.readFileSync(path.join(HERE, f), 'utf8')

pinClock()                   // one fixed instant (testing/clock.js), as every capreg file (inventory §8)
const flagOff = await registerCatalog(ALL_KINDS)
const offNames = allCapabilityNames()
_resetChartRouting59ForTest()
await registerCatalog(ALL_KINDS, { routing59: true })
const onNames = allCapabilityNames()

describe('the dark corpus is split between the flag-OFF and the flag-ON dark suites', () => {
  const dark = corpus.intents.filter(isDark)
  const off = corpus.intents.filter(isDarkFlagOff)
  const on = corpus.intents.filter(isDarkFlagOn)
  it('a partition: off ∪ on = every dark intent, no overlap', () => {
    expect([...off, ...on].map(e => e.id).sort()).toEqual(dark.map(e => e.id).sort())
    expect(off.filter(e => on.includes(e))).toEqual([])
  })
  it('counts: flag-OFF = the base\'s 88 dark intents, flag-ON = the 2 chart.setETF entries', () => {
    expect(off.length).toBe(88)
    expect(on.map(e => e.id).sort()).toEqual(['chart.setETF.long', 'chart.setETF.short'])
  })
  it('needsRouting59 reads `needs` against the gated actions; no golden workflow or refusal needs one', () => {
    expect(needsRouting59({ needs: ['chart.setSymbol'] })).toBe(false)
    for (const a of ROUTING_59_ACTIONS) expect(needsRouting59({ needs: ['chart.setSymbol', a] })).toBe(true)
    expect([...golden.workflows, ...(corpus.refusals || [])].filter(needsRouting59).map(e => e.id)).toEqual([])
  })
  it('the suites read the partition: the flag-OFF dark suite filters isDarkFlagOff, the flag-ON one isDarkFlagOn', () => {
    expect(src('corpus.dark59.test.jsx')).toMatch(/corpus\.intents\.filter\(isDarkFlagOn\)/)
    expect(src('corpus.dark.test.jsx')).toMatch(/corpus\.intents\.filter\(isDarkFlagOff\)/)
  })
})

describe('the flag switch is explicit', () => {
  it('configFor without options never says routing_59; with { routing59: true } it does', () => {
    for (const k of [ALL_KINDS, PROD_KINDS]) {
      expect(Object.prototype.hasOwnProperty.call(configFor(k), 'routing_59')).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(configFor(k, {}), 'routing_59')).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(configFor(k, { routing59: 'true' }), 'routing_59')).toBe(false)
      expect(configFor(k, { routing59: true }).routing_59).toBe(true)
    }
  })
  it('flag OFF, the whole catalog is the base\'s: no gated action registered; the pinned contract less the gated actions', () => {
    for (const a of ROUTING_59_ACTIONS) expect(offNames).not.toContain(a)
    expect([...offNames].sort()).toEqual(Object.keys(contract.capabilities).filter(n => !ROUTING_59_ACTIONS.includes(n)).sort())
    expect(flagOff.all.length).toBe(offNames.length)
  })
  it('flag ON, the whole catalog is that plus exactly the gated actions', () => {
    expect([...onNames].sort()).toEqual([...offNames, ...ROUTING_59_ACTIONS].sort())
  })
})
