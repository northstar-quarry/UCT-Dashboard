// @vitest-environment jsdom
// Lane O1 (2026-12-20) — TRACINGS ON A SHARED BROWSER. Before Lane O the local sheets and the sync high-water mark were
// stored per DEVICE: account B signing in where account A had drawn found A's sheets as "this device's copy" and pushed
// them into B's ACCOUNT (Lane M's audit, #5557). Two accounts, one browser, one fake server per account. The page reload
// a change of member causes (AuthContext) is modelled as a fresh drawings store (`drawingsStore._reset()`).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import * as drawingsStore from './drawingsStore'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'
import { sealMemberStorage, reconcileMemberStorage, OWNER_KEY, VAULT_PREFIX, UNCLAIMED } from '../../lib/persistence/memberScope'
import { notePageMember, __resetMemberScopeForTests } from '../../lib/persistence/memberOwner'

// one preferences document per account; the hook reads and writes the signed-in account's
const servers = {}
let account = null
const setPref = vi.fn(async (key, value) => {
  servers[account] = { ...(servers[account] || {}), [key]: typeof value === 'string' ? value : JSON.stringify(value) }
  return true
})
vi.mock('../../hooks/usePreferences', async (orig) => {
  const actual = await orig()
  return { ...actual, default: () => ({ prefs: { ...(servers[account] || {}) }, setPref, loading: false, readFailed: false }) }
})
const { default: useTracingsSync } = await import('./useTracingsSync')

const hz = (price) => ({ type: 'horizontal', points: [{ price }] })
const pushedTo = (who) => servers[who]?.tracings_doc || ''

/** Sign `who` in on this browser, as AuthContext does: storage becomes theirs, the member is published. */
function signIn(who) {
  reconcileMemberStorage(who)
  const reload = notePageMember(who)
  account = who
  publishPrefsUser(who)
  if (reload) drawingsStore._reset()              // the reload: nothing of the last member stays in memory
  return { reload }
}
function signOut() {
  sealMemberStorage()
  publishPrefsUser(null)
  account = null
}
function draw(sym, price) {
  drawingsStore.subscribe(sym, () => {})
  drawingsStore.addDrawing(sym, hz(price))
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear()
  drawingsStore._reset()
  __resetPrefsSessionForTests(); __resetMemberScopeForTests()
  for (const k of Object.keys(servers)) delete servers[k]
  account = null
  setPref.mockClear()
  vi.useFakeTimers()
})
afterEach(() => { vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('tracings on a shared browser (Lane O1)', () => {
  it('R1 A draws and signs out, B signs in: B sees none of A\'s sheets and B\'s account never receives them; A gets them back', () => {
    signIn('A')
    const a = renderHook(() => useTracingsSync())
    draw('NVDA', 11)
    drawingsStore.createTracing({ name: 'A private board' })
    vi.advanceTimersByTime(5000)
    expect(pushedTo('A')).toContain('"price":11')
    a.unmount()
    signOut()

    expect(signIn('B').reload).toBe(true)          // another member in the same page: AuthContext reloads
    const b = renderHook(() => useTracingsSync())
    vi.advanceTimersByTime(10_000)
    expect(drawingsStore.peekDrawings('NVDA')).toEqual([])
    expect(drawingsStore.listTracings().map((t) => t.name)).not.toContain('A private board')
    expect(pushedTo('B')).not.toContain('"price":11')
    expect(pushedTo('B')).not.toContain('A private board')
    b.unmount()
    signOut()

    signIn('A')
    expect(drawingsStore.peekDrawings('NVDA').map((d) => d.points[0].price)).toEqual([11])
    expect(drawingsStore.listTracings().map((t) => t.name)).toContain('A private board')
  })

  it('R2 no sign-out at all (the session died): B arriving still seals A\'s sheets to A first', () => {
    signIn('A')
    draw('NVDA', 22)
    // no signOut(): /me simply names B next
    signIn('B')
    renderHook(() => useTracingsSync())
    vi.advanceTimersByTime(10_000)
    expect(drawingsStore.peekDrawings('NVDA')).toEqual([])
    expect(pushedTo('B')).not.toContain('"price":22')
    expect(localStorage.getItem(`${VAULT_PREFIX}A:uct-chart-drawings`)).toContain('22')
  })

  it('R3 the door that sends refuses storage recorded as another account\'s (fail closed)', () => {
    signIn('A')
    draw('NVDA', 33)
    // the member is B, but the live keys are still recorded as A's (the swap could not run)
    account = 'B'
    publishPrefsUser('B')
    renderHook(() => useTracingsSync())
    vi.advanceTimersByTime(10_000)
    expect(setPref).not.toHaveBeenCalled()
    expect(pushedTo('B')).toBe('')
    expect(localStorage.getItem(OWNER_KEY)).toBe('A')
  })

  it('R3 CONTROL: the same storage recorded as B\'s is pushed into B (the guard is not a blanket refusal)', () => {
    signIn('B')
    draw('NVDA', 34)
    renderHook(() => useTracingsSync())
    vi.advanceTimersByTime(10_000)
    expect(pushedTo('B')).toContain('"price":34')
  })

  describe('R4 a browser from before Lane O, whose owner nothing on the device recorded (UNCLAIMED)', () => {
    const legacy = () => {
      // the old layout: live keys, no owner mark, no auth record; one named sheet 's-legacy' with drawing 'd-legacy'
      localStorage.setItem('uct-chart-tracings', JSON.stringify({
        v: 1, tracings: [{ id: 'default', name: '', color: '#c9a84c', order: 0 }, { id: 's-legacy', name: 'Legacy board', color: '#5b9bd5', order: 1 }],
        activeId: 'default', visibleIds: ['default'], archive: { 's-legacy': { TSLA: [{ id: 'd-legacy', ...hz(77) }] } },
      }))
      localStorage.setItem('uct-chart-drawings', JSON.stringify({ NVDA: [{ id: 'd-live', ...hz(55) }] }))
      localStorage.setItem('uct-tracings-sync-hw', '10')   // the old sync's mark: this copy is newer than the server's (1)
    }
    const accountDoc = (sheetId) => JSON.stringify({ updatedAt: 1, doc: {
      v: 1, tracings: [{ id: sheetId, name: 'x', color: '#fff', order: 0 }], activeId: sheetId, visibleIds: [sheetId], byTracing: { [sheetId]: {} },
    } })

    it('signing in as an account whose server copy does NOT name those sheets: nothing of them shown or pushed', () => {
      legacy()
      servers.B = { tracings_doc: accountDoc('s-other') }
      signIn('B')
      renderHook(() => useTracingsSync())
      vi.advanceTimersByTime(10_000)
      expect(drawingsStore.peekDrawings('NVDA')).toEqual([])
      expect(drawingsStore.listTracings().map((t) => t.name)).not.toContain('Legacy board')
      expect(pushedTo('B')).not.toContain('Legacy board')
      expect(localStorage.getItem(`${VAULT_PREFIX}${UNCLAIMED}:uct-chart-tracings`)).toContain('s-legacy')
    })

    it('the account whose server copy names the same sheet gets them back (the server says whose they are)', () => {
      legacy()
      servers.A = { tracings_doc: accountDoc('s-legacy') }
      signIn('A')
      renderHook(() => useTracingsSync())
      expect(drawingsStore.peekDrawings('NVDA').map((d) => d.points[0].price)).toEqual([55])
      expect(drawingsStore.listTracings().map((t) => t.name)).toContain('Legacy board')
      expect(localStorage.getItem(`${VAULT_PREFIX}${UNCLAIMED}:uct-chart-tracings`)).toBeNull()
      vi.advanceTimersByTime(5000)
      expect(pushedTo('A')).toContain('Legacy board')      // and it syncs on as A's
    })

    it('a shared DEFAULT sheet id alone proves nothing: every account has one', () => {
      legacy()
      servers.B = { tracings_doc: accountDoc('default') }
      signIn('B')
      renderHook(() => useTracingsSync())
      expect(drawingsStore.peekDrawings('NVDA')).toEqual([])
    })
  })

  it('a device whose own records name A (the auth record): its legacy data is A\'s, never handed to B', () => {
    localStorage.setItem('uct-chart-drawings', JSON.stringify({ NVDA: [{ id: 'q', ...hz(66) }] }))
    localStorage.setItem('uct.meSnapshot.v1', JSON.stringify({ v: 1, userId: 'A', at: Date.now(), data: {} }))
    expect(reconcileMemberStorage('B')).toBe(true)
    expect(localStorage.getItem('uct-chart-drawings')).toBeNull()
    expect(localStorage.getItem(`${VAULT_PREFIX}A:uct-chart-drawings`)).toContain('66')
  })
})
