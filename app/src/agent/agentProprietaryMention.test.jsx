// PROPRIETARY MENTION (owner decision 2026-12-09; UCT_AGENT_PROPRIETARY_MENTION_ENABLED, default OFF): the browser half. With the
// flag on, the screener's fast path no longer CLAIMS a screen-shaped request merely because its words name a hidden field — the
// request goes to the planner, and an actual USE is refused at the field level (buildSpec / the server's spec.validate). The
// field-level refusal itself is unchanged, flag on or off. Off: master's word-level claim.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { getCapability } from './capabilities'
import * as agentClient from './agentClient'
import { isHidden, refusalFor, RATINGS_REFUSAL } from './capabilities/scanHidden'

await registerCatalog()
afterEach(() => { vi.restoreAllMocks() })

const fast = (lower) => getCapability('screener.run')?.fast?.({ lower, typed: lower, raw: lower, host: null })
const USE = ['show me stocks with an rs rank of 90 or better', 'now only the ones with rs rank over 90', 'stocks with a uct composite over 90']

describe('the fast-path claim', () => {
  it.each(USE)('flag OFF: "%s" is claimed with the hidden key (master: refused at once, no model call)', (t) => {
    vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => false)
    const a = fast(t)
    expect(a?.filters?.[0]?.field && isHidden(a.filters[0].field)).toBe(true)
  })
  it.each(USE)('flag ON: "%s" is NOT claimed — the planner plans, the field-level check refuses an actual use', (t) => {
    vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => true)
    expect(fast(t)).toBe(null)
  })
  it('a definition question is never claimed either way', () => {
    for (const on of [false, true]) {
      vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => on)
      expect(fast('what is rs rank')).toBe(null)
      vi.restoreAllMocks()
    }
  })
})

describe('the field-level refusal is unchanged (flag on or off)', () => {
  it.each([false, true])('flag %s: every hidden key is still refused with the licensing sentence', (on) => {
    vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => on)
    for (const k of ['rs_rank', 'rs_return', 'uct_composite', 'rating_eps']) {
      expect(isHidden(k)).toBe(true)
      expect(refusalFor([k])).toBe(RATINGS_REFUSAL)
    }
  })
})

describe('the config reader', () => {
  it.each([[true, true], ['1', false], ['yes', false], [1, false], [null, false]])('proprietary_mention = %j → %j', async (val, want) => {
    agentClient._resetAgentConfig()
    const prev = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(val === null ? {} : { proprietary_mention: val }), { status: 200, headers: { 'content-type': 'application/json' } }))
    try { await agentClient.loadAgentConfig() } finally { globalThis.fetch = prev }
    expect(agentClient.serverProprietaryMention()).toBe(want)
  })
})

describe('"strongest" does not NAME a proprietary field (owner 12-09 follow-up)', () => {
  it.each(['show me my strongest stocks', 'what are the strongest names', 'strongest stocks'])('"%s": flag OFF claimed as an RS Rank sort; flag ON left to the planner', (t) => {
    vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => false)
    expect(fast(t)?.sort_field).toBe('rs_rank')
    vi.restoreAllMocks()
    vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => true)
    expect(fast(t)).toBe(null)
  })
  it.each(['show me the rs leaders', 'highest rs rank stocks', 'rank them by rs rank'])('"%s" NAMES RS: claimed (an actual use, refused) with the flag on or off', (t) => {
    for (const on of [false, true]) {
      vi.spyOn(agentClient, 'serverProprietaryMention').mockImplementation(() => on)
      expect(fast(t)?.sort_field).toBe('rs_rank')
      vi.restoreAllMocks()
    }
  })
})
