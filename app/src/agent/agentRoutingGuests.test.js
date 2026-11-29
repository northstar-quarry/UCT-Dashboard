// ⭐ (AUDIT of #3066) GUEST ACTIONS ACROSS WAVES. Terminal data waves 14, 15 and 16 have no group of their own (all 56 of
// turn.MAX_GROUPS are in use): each capability is a GUEST of an existing words-only group (routing.js setGuestAction),
// listed there, word-armed there and named in its title only while it is registered. This suite holds the rule for every
// guest of every wave together:
//   G1 dark: every host is exactly routing.js's (the size its own wave pins, its own title); no group lists a guest
//   G2 every mix of every wave's guests on a host gives a title under the server's 160-character cut that names each guest
//      on it and none off it
//   G3 all three waves served together: each host holds its own members plus exactly its guests (no action in two groups),
//      its title names them all, and taking the three waves back leaves every host exactly routing.js's
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import './terminalWaves'
import { registerBuiltins, registerServerGatedBuiltins } from './builtins'
import { loadAgentConfig, _resetAgentConfig } from './agentClient'
import { GROUPS, GUEST_LEADS, groupOfAction, guestTitle } from './routing'
import * as w14 from './capabilities/terminalDataWave14'
import * as w15 from './capabilities/terminalDataWave15'
import * as w16 from './capabilities/terminalDataWave16'

registerBuiltins()

// each wave's guests: { key, action, host, phrase }
const guestsOf = (w, hostOf) => Object.keys(w.CAPABILITIES).map(k => ({ key: k, action: w.CAPABILITIES[k], host: hostOf(k), phrase: w.GUEST_PHRASES[k], kind: w.KINDS[k] }))
const GUESTS = [
  ...guestsOf(w14, k => w14.ROUTE_GROUPS[k]),
  ...guestsOf(w15, () => w15.ROUTE_GROUP),
  ...guestsOf(w16, k => w16.ROUTE_GROUPS[k]),
]
const HOSTS = [...new Set(GUESTS.map(g => g.host))]
// each host as routing.js lists it: its own wave's size (wave 3's four, wave 12's six, wave 4's three, wave 11's seven)
const BASE_SIZE = { marketBoards: 4, stockResearch: 6, marketViews: 3, marketTables: 7 }
const group = (id) => GROUPS.find(x => x.id === id)
const BASE = Object.fromEntries(HOSTS.map(id => [id, { actions: [...group(id).actions], title: group(id).title }]))

const reset = () => { _resetAgentConfig(); w14._resetTerminalWave14ForTest(); w15._resetTerminalWave15ForTest(); w16._resetTerminalWave16ForTest() }
const realFetch = globalThis.fetch
function wire(kinds) {
  globalThis.fetch = vi.fn(async (url) => new Response(JSON.stringify(String(url).endsWith('/api/agent/config')
    ? { stream: false, nl1: false, data: true, scan: false, data_kinds: kinds } : {}), { status: String(url).endsWith('/api/agent/config') ? 200 : 404, headers: { 'content-type': 'application/json' } }))
}

describe('guest actions across waves 14, 15 and 16', () => {
  beforeEach(() => { reset(); vi.restoreAllMocks() })
  afterEach(() => { reset(); globalThis.fetch = realFetch })

  it('G1 dark: every host is routing.js\'s own (its wave\'s size, its own title), and no group lists a guest', () => {
    expect(HOSTS.sort()).toEqual(Object.keys(GUEST_LEADS).sort())
    for (const id of HOSTS) {
      expect(group(id).actions, id).toHaveLength(BASE_SIZE[id])
      expect(group(id).title, id).toBe(guestTitle(id, []))
      expect(group(id).wordsOnly && group(id).fillLast, id).toBe(true)
    }
    for (const g of GUESTS) {
      for (const x of GROUPS) expect(x.actions || [], `${x.id}: ${g.action}`).not.toContain(g.action)
      expect(groupOfAction(g.action), g.action).not.toBe(g.host)
    }
  })

  it('G2 every mix of every wave\'s guests on a host: under 160 characters, each guest on it named, none off it', () => {
    for (const id of HOSTS) {
      const mine = GUESTS.filter(g => g.host === id)
      expect(mine.every(g => typeof g.phrase === 'string' && g.phrase.length > 0), id).toBe(true)
      for (let mask = 1; mask < 1 << mine.length; mask++) {
        const on = mine.filter((_, i) => mask & (1 << i))
        const t = guestTitle(id, on.map(g => g.phrase))
        const label = `${id}: ${on.map(g => g.key).join(',')}`
        expect(t.length, label).toBeLessThanOrEqual(160)
        expect(t.startsWith(GUEST_LEADS[id]), label).toBe(true)
        for (const g of mine) expect(t.includes(`; ${g.phrase}`), `${label} names ${g.key}`).toBe(on.includes(g))
      }
    }
  })

  it('G3 the three waves served together: each host holds its members and exactly its guests; taken back, routing.js\'s own', async () => {
    wire(GUESTS.map(g => g.kind))
    await loadAgentConfig()
    registerServerGatedBuiltins()
    for (const id of HOSTS) {
      const mine = GUESTS.filter(g => g.host === id)
      expect([...group(id).actions].sort(), id).toEqual([...BASE[id].actions, ...mine.map(g => g.action)].sort())
      for (const g of mine) {
        expect(groupOfAction(g.action), g.action).toBe(id)
        expect(group(id).title, `${id}: ${g.key}`).toContain(`; ${g.phrase}`)
      }
      expect(group(id).title.length, id).toBeLessThanOrEqual(160)
    }
    const all = GROUPS.flatMap(x => x.actions || [])
    expect(all.length).toBe(new Set(all).size)
    reset()
    for (const id of HOSTS) expect({ actions: group(id).actions, title: group(id).title }, id).toEqual(BASE[id])
    for (const g of GUESTS) expect(groupOfAction(g.action), g.action).not.toBe(g.host)
  })
})
