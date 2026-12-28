/**
 * The version history card loads what compares two versions when it is opened, not with the page (2026-12-28; the card itself is in
 * IndicatorVersionHistory.test.jsx).
 *   L1 nothing is loaded before the card is opened; then it reads "Reading the saved versions…" until both the answer and the words are here
 *   L2 the words cannot be loaded: the card says so, offline or not, nothing is reloaded, and opening it again shows the list
 *   L3 the server's own refusal still shows as it did, words or not
 * Mutation proof: a plain `import` of versionSummary -> L1 red; the failure not told -> L2 red; one sentence for both -> L2 red; a failed load
 * remembered -> L2 red; the words asked about before the answer -> L3 red.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const st = vi.hoisted(() => ({ asked: 0, fails: false }))
const wordsAre = () => vi.doMock('./builder/authoring/versionSummary', async orig => {
  st.asked += 1
  if (st.fails) throw new Error('Failed to fetch dynamically imported module')
  return await orig()
})
const ID = 'u_0123456789ab'
const doc = n => ({ id: ID, version: 1, meta: { name: 'Mine' }, inputs: [], compute: { kind: 'ast', ast: { type: 'num', value: n } }, plots: [{ key: 'v', style: 'line' }] })
const versions = [1, 2].map(v => ({ version: v, created_at: 1765550000 + v * 60, definition: doc(v) }))
const online = v => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v })
const toggle = () => fireEvent.click(screen.getByTestId('indicator-version-history-toggle'))
const card = async readHistory => {
  const { default: Card } = await import('./IndicatorVersionHistory')
  render(<Card defId={ID} readHistory={readHistory} restore={vi.fn()} />)
}
beforeEach(() => { vi.resetModules(); st.asked = 0; st.fails = false; wordsAre(); sessionStorage.clear() })
afterEach(() => { cleanup(); delete navigator.onLine })

describe('the version history card, its words loaded late', () => {
  it('L1 loads them with the answer, under the same sentence', async () => {
    let answer
    await card(() => new Promise(r => { answer = r }))
    expect(st.asked).toBe(0)
    toggle()
    await waitFor(() => expect(st.asked).toBe(1))
    expect(screen.getByText('Reading the saved versions…')).toBeTruthy()
    answer({ ok: true, versions })
    await waitFor(() => expect(screen.getAllByTestId('indicator-version-row')).toHaveLength(2))
    expect(screen.queryByText('Reading the saved versions…')).toBeNull()
  })
  it('L2 says when they cannot be loaded, and asks again', async () => {
    st.fails = true; online(false)
    await card(async () => ({ ok: true, versions }))
    toggle()
    expect((await screen.findByRole('alert')).textContent).toMatch(/^You are offline/)
    expect([sessionStorage.length, screen.queryAllByTestId('indicator-version-row').length], 'no mark a reload leaves').toEqual([0, 0])
    toggle(); online(true); wordsAre() // (the test runner asks a module that failed only once: a new one stands for the browser asking again)
    toggle()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/reload the page when it suits you/))
    toggle(); st.fails = false; wordsAre()
    toggle()
    await waitFor(() => expect(screen.getAllByTestId('indicator-version-row')).toHaveLength(2))
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('L3 keeps the refusal of the server', async () => {
    st.fails = true
    await card(async () => ({ ok: false, error: 'Sign in again to read this.' }))
    toggle()
    expect((await screen.findByRole('alert')).textContent).toBe('Sign in again to read this.')
  })
})
