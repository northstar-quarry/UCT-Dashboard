// WALKTHROUGH CATALOG (guide/registry.walkthroughCatalog, 2026-12-07; inventory C:/w/WALKTHROUGH-COVERAGE-1207.md):
//   OFF (UCT_AGENT_GUIDE_CATALOG unset, the default): the guide context entry is master's, byte for byte.
//   ON: a teaching question's guide entry also lists what each walkthrough on this page teaches — every id the entry's
//   `features` names, in the same order, each with its registry title (`what`) and its own rows' labels — bounded, and
//   compacted (rows left out, said so) when the request's context is over budget. Data from the registry only.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { registerBuiltins } from './builtins'
import { buildContext, CONTEXT_BUDGET_BYTES } from './capabilities'
import * as agentClient from './agentClient'
import { featuresOn, walkthroughCatalog, CATALOG_ROWS_MAX, CATALOG_LABEL_MAX, CATALOG_WHAT_MAX } from './guide/registry'
import { SLOTS } from './guide/slots'
import { compactGuide } from './capabilities/guide'
import { makeBoard } from './__fixtures__/board'

beforeAll(() => { registerBuiltins() })
afterEach(() => { vi.restoreAllMocks() })

const TEACH = 'how do I set placement and levels'
const board = () => makeBoard([{ id: 'L', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'NVDA' })
const guideEntry = (message = TEACH) => buildContext(board().host, { surface: 'charts', message }).context.guide
const on = (v = true) => vi.spyOn(agentClient, 'serverGuideCatalog').mockReturnValue(v)

describe('OFF (the default): the guide entry is master\'s', () => {
  it('no `walkthroughs`: exactly ref, label and features', () => {
    agentClient._resetAgentConfig()
    const [e] = guideEntry()
    expect(Object.keys(e).sort()).toEqual(['features', 'label', 'ref'])
    expect(e.features).toBe(featuresOn('charts').map(f => f.id).join(', '))
  })
  it.each([['"true" (string)', 'true'], ['1', 1], ['a throw', null]])('the reader is strict: %s reads off', (_l, v) => {
    if (v === null) vi.spyOn(agentClient, 'serverGuideCatalog').mockImplementation(() => { throw new Error('x') })
    else on(v)
    expect(Object.keys(guideEntry()[0])).not.toContain('walkthroughs')
  })
  it('a message that is no teaching question carries no guide entry, on or off (as before)', () => {
    on()
    expect(guideEntry('make this chart weekly')).toBeUndefined()
  })
})

describe('ON: what each walkthrough teaches, from the registry', () => {
  it('every id `features` names, in its order, and nothing else of the entry moves', () => {
    agentClient._resetAgentConfig()
    const off = guideEntry()[0]
    on()
    const e = guideEntry()[0]
    expect(e.walkthroughs.map(w => w.id).join(', ')).toBe(e.features)
    const { walkthroughs: _w, ...rest } = e
    expect(rest).toEqual(off)
  })
  it('each `what` and every row label is registry data, within its bounds', () => {
    const cat = walkthroughCatalog('charts')
    const labels = new Set()
    for (const f of featuresOn('charts')) for (const n of f.slots || []) for (const r of (SLOTS[n]?.rows || [])) {
      const l = r?.label || r?.name
      if (l) labels.add(String(l).trim().slice(0, CATALOG_LABEL_MAX))
    }
    for (const w of cat) {
      expect(w.what.length, w.id).toBeGreaterThan(0)
      expect(w.what.length, w.id).toBeLessThanOrEqual(CATALOG_WHAT_MAX)
      for (const r of w.rows || []) expect(labels.has(r), `${w.id}: ${r}`).toBe(true)
      expect((w.rows || []).length, w.id).toBeLessThanOrEqual(CATALOG_ROWS_MAX)
    }
    // the row this file's question is about IS in the catalog, under the family the registry gives it
    expect(cat.find(w => (w.rows || []).some(r => /placement/i.test(r) && /levels/i.test(r)))?.id).toBe('builderAction')
  })
  it('the request\'s context stays inside the client budget; over it, the rows are left out and SAID', () => {
    on()
    const { context } = buildContext(board().host, { surface: 'charts', message: TEACH })
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(CONTEXT_BUDGET_BYTES)
    // the provider's own compaction (capabilities.buildContext calls it only over budget)
    const full = guideEntry()
    const c = compactGuide(full)
    expect(c[0].walkthrough_rows_left_out).toBe(true)
    expect(c[0].walkthroughs.map(w => w.id)).toEqual(full[0].walkthroughs.map(w => w.id))
    expect(c[0].walkthroughs.every(w => !('rows' in w) && w.what)).toBe(true)
    expect(JSON.stringify(c).length).toBeLessThan(JSON.stringify(full).length)
  })
  it('compaction of an entry WITHOUT a catalog (the flag off) changes nothing', () => {
    agentClient._resetAgentConfig()
    const off = guideEntry()
    expect(JSON.stringify(compactGuide(off))).toBe(JSON.stringify(off))
  })
})
