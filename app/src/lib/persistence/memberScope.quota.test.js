// 2026-12-22 — the member vault move on a FULL localStorage. Before: seal removed the live key, then the vault write
// threw and the member's key was gone (typedHistory, terminal history, tfHabit...). Now the vault copy is written first
// (safeSetItem evicts caches when full) and the live key goes only once its copy is stored; a restore with no room
// leaves the copy in the vault.
import { describe, it, expect, beforeEach } from 'vitest'
import { reconcileMemberStorage, sealMemberStorage, VAULT_PREFIX, claimUnclaimedTracings, UNCLAIMED } from './memberScope'
import { __resetMemberScopeForTests } from './memberOwner'
import { quotaStorage, fillWithTickerCaches, quotaError } from './__tests__/quotaStorage'

const A_DATA = {
  'uct.typedHistory': JSON.stringify(Array.from({ length: 40 }, (_, i) => `T${i}`)),
  'uct.terminal.history': '["DES NVDA","GP AMD"]',
  'uct.tfHabit.v1': '{"NVDA":"5"}',
  'uct-chart-drawings': '{"NVDA":[{"id":"a1"}]}',
  'study.outbox': '[{"answer":"A"}]',
  'uct.j2.notedraft.17': 'A unsaved draft',
}
const vaultOf = (ls, id, k) => ls.getItem(`${VAULT_PREFIX}${id}:${k}`)

beforeEach(() => { try { sessionStorage.clear() } catch { /* */ } __resetMemberScopeForTests() })

describe('the vault move never loses a member key on a full store', () => {
  it('seal (sign-out) on a full store: every key reaches the vault', () => {
    const ls = quotaStorage(400_000)
    reconcileMemberStorage('A', ls)
    for (const [k, v] of Object.entries(A_DATA)) ls.setItem(k, v)
    fillWithTickerCaches(ls, { n: 300 })
    expect(() => ls.setItem(`${VAULT_PREFIX}A:uct.typedHistory`, A_DATA['uct.typedHistory'])).toThrow(/quota/)
    sealMemberStorage(ls)
    for (const [k, v] of Object.entries(A_DATA)) {
      expect(ls.getItem(k), `live ${k}`).toBeNull()             // sealed: nobody else sees it
      expect(vaultOf(ls, 'A', k), `vault ${k}`).toBe(v)          // and nothing lost
    }
  })

  it('A -> B -> A on a full store: A gets every key back', () => {
    const ls = quotaStorage(400_000)
    reconcileMemberStorage('A', ls)
    for (const [k, v] of Object.entries(A_DATA)) ls.setItem(k, v)
    fillWithTickerCaches(ls, { n: 300 })
    reconcileMemberStorage('B', ls)
    for (const k of Object.keys(A_DATA)) expect(ls.getItem(k)).toBeNull()
    fillWithTickerCaches(ls, { n: 0 })                              // full again
    sealMemberStorage(ls)
    reconcileMemberStorage('A', ls)
    for (const [k, v] of Object.entries(A_DATA)) expect(ls.getItem(k), k).toBe(v)
  })

  it('a restore whose write FAILS keeps the copy in the vault, never drops it', () => {
    // (a vault key is longer than its live key, so freeing the vault copy first would usually make room: the case
    // this guards is a live write that fails anyway, e.g. the store filled by another tab between the two calls)
    const ls = quotaStorage(1e6)
    reconcileMemberStorage('A', ls)
    for (const [k, v] of Object.entries(A_DATA)) ls.setItem(k, v)
    sealMemberStorage(ls)
    const real = ls.setItem.bind(ls)
    ls.setItem = (k, v) => { if (!String(k).startsWith(VAULT_PREFIX) && k in A_DATA) throw quotaError(); return real(k, v) }
    reconcileMemberStorage('A', ls)
    for (const [k, v] of Object.entries(A_DATA)) expect(vaultOf(ls, 'A', k), k).toBe(v)
    ls.setItem = real                                              // room again: the next arrival restores them
    sealMemberStorage(ls)
    reconcileMemberStorage('A', ls)
    for (const [k, v] of Object.entries(A_DATA)) expect(ls.getItem(k), k).toBe(v)
  })

  it('claimUnclaimedTracings with no room keeps the unclaimed copy', () => {
    const ls = quotaStorage(3_000)
    reconcileMemberStorage('A', ls)
    const sheets = JSON.stringify({ v: 1, tracings: [{ id: 's', pad: 'p'.repeat(300) }] })
    ls.setItem(`${VAULT_PREFIX}${UNCLAIMED}:uct-chart-tracings`, sheets)
    for (let i = 0; ; i += 1) { try { ls.setItem(`uct.someSetting.${i}`, 'x'.repeat(40)) } catch { break } }
    expect(claimUnclaimedTracings('A', ls)).toBe(false)
    expect(ls.getItem(`${VAULT_PREFIX}${UNCLAIMED}:uct-chart-tracings`)).toBe(sheets)
  })
})
