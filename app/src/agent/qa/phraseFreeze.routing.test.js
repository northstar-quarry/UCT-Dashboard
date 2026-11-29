// PHRASE-READER FREEZE — the routing words a FULLY REGISTERED catalog arms (docs/agent/PHRASE_FREEZE.md).
// A capability may add its OWN word regexes to an existing routing group while it is registered (the Terminal data
// waves' *_ROUTE_WORDS, coach / cot / catalysts / knowledge / rsLeadership): those are phrase-specific routing rules like
// routing.js's own. Every capability is registered here, dark ones included (the capability-regression ALL_KINDS), and
// the words across GROUPS are counted. Same baseline, same rule and exceptions as phraseFreeze.test.js; this file owns
// only the `registered*` metrics. It is separate because importing the whole catalog costs ~10 s; the rest stays ~1 s.
import { describe, it, expect } from 'vitest'
import { REGISTERED_METRICS } from './phraseFreeze'
import { freezeSuite, measureSources, groupWords, ROUTING_FILE } from './phraseFreezeRepo'
import { GROUPS } from '../routing'
import { registerCatalog, ALL_KINDS } from './capabilityRegression/testing/registry'

await registerCatalog(ALL_KINDS)

describe('phrase freeze: the routing words a fully registered catalog arms', () => {
  freezeSuite({
    it, expect, label: 'registered routing',
    owns: (k) => REGISTERED_METRICS.includes(k),
    measure: (baseline) => {
      const r = measureSources(baseline)
      const w = groupWords(GROUPS)
      r.metrics[ROUTING_FILE] = { ...(r.metrics[ROUTING_FILE] || {}), registeredWords: w.words, registeredWordAlternatives: w.wordAlternatives }
      return r
    },
  })
})
