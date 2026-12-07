// WALKTHROUGH CATALOG through the REAL panel (outcomeHarness: AgentPanel + useAgent + the guide capability), scripted model.
// "how do I set placement and levels" is a teaching question NO walkthrough's own words reach on the instant path (pinned
// here), so it goes to the model. The script is a correct planner FROM THIS REQUEST ONLY: it picks the walkthrough whose
// catalog rows name what was asked, and FAILS (the harness's rule) when the request does not carry it.
//   flag ON  (UCT_AGENT_GUIDE_CATALOG): the request carries the catalog → guide.show runs that walkthrough (builderAction);
//   flag OFF (the default): the request carries only the bare ids → nothing to read the walkthrough from; nothing starts.
// ⛔ THE MODEL IS SCRIPTED: this proves what the request gives a model and what the panel does with its choice; whether a
// real model picks the walkthrough is a paid check.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { open, outcomeSuite, afterEachOutcome, chart } from './outcomeHarness'
import { getCapability } from '../../capabilities'
import * as agentClient from '../../agentClient'
import { guideState, _resetGuide } from '../../guide/guideStore'
import { guideFeature } from '../../guide/registry'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(() => { afterEachOutcome(); _resetGuide() })

const ASK = 'how do I set placement and levels'
const board = () => open([chart('c1', 0, 0, 24, 20)], { 'N:c1': 'NVDA' })
const rowsName = (w) => (w.rows || []).some(r => /placement/i.test(r) && /levels/i.test(r))

describe('a teaching question the instant words miss reaches its walkthrough through the model', () => {
  it('the instant path does not reach any walkthrough for it (so the model is asked)', () => {
    expect(getCapability('guide.show').fast({ raw: ASK, host: { surface: 'charts' } })).toBeNull()
  })

  it('flag ON: the request carries the catalog; the walkthrough the script reads from it is the one that starts', async () => {
    vi.spyOn(agentClient, 'serverGuideCatalog').mockReturnValue(true)
    const m = board()
    let sent = null
    const out = await m.say(ASK, (ctx) => {
      sent = ctx.guide?.[0] || null
      const w = (sent?.walkthroughs || []).find(rowsName)
      if (!w) throw new Error('the request has no walkthrough naming placement and levels')
      return [{ action: 'guide.show', target: sent.ref, args: { feature: w.id, detail: null } }]
    })
    expect(sent.walkthroughs.find(rowsName).id).toBe('builderAction')
    // the panel ran THAT walkthrough: this harness has no chart canvas to ring, so it answers with the walkthrough's own
    // registry explanation (guide.show's "can't see the control" path) — the Formula Builder's, read from the registry
    expect(out).toContain(guideFeature('builderAction').explain)
  }, 40000)

  it('flag OFF (the default): the request has only the bare ids, so the script cannot read the walkthrough; nothing starts', async () => {
    agentClient._resetAgentConfig()
    const m = board()
    let sent = null
    const out = await m.say(ASK, (ctx) => {
      sent = ctx.guide?.[0] || null
      return []                                    // a planner with no walkthrough to read answers in words
    })
    expect(sent).not.toBeNull()
    expect(sent.walkthroughs).toBeUndefined()
    expect(Object.keys(sent).sort()).toEqual(['features', 'label', 'ref'])
    expect(guideState()).toBeNull()
    expect(out).not.toContain(guideFeature('builderAction').explain)
  }, 40000)
})
