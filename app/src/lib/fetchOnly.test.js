// A part of the app fetched, and nothing of it run (lib/fetchOnly.js). The build's half, whose list the links are, is __tests__/leanPreload.test.js.
//   Mutation proof: the links not waited for -> 1 red; a link that was there before waited for -> 1 red (it never lands here); an error not taken for
//   an answer -> 1 red; asked in a browser without such links -> 2 red; no bound -> 3 red.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FETCH_ONLY_MAX_MS, fetchOnly } from './fetchOnly'

const link = (href) => { const l = document.createElement('link'); l.rel = 'modulepreload'; l.href = href; document.head.appendChild(l); return l }
// What Vite's preload helper does for an import(): the links first, in the call itself, then the import.
const vite = (...hrefs) => { const links = []; return { links, call: vi.fn(() => { for (const h of hrefs) links.push(link(h)); return Promise.resolve({ default: true }) }) } }
const state = async (p) => { let is = 'waiting'; p.then(() => { is = 'here' }, () => { is = 'failed' }); await vi.advanceTimersByTimeAsync(1); return is }
let can
beforeEach(() => { vi.useFakeTimers(); can = true; Object.defineProperty(HTMLLinkElement.prototype, 'relList', { configurable: true, get: () => ({ supports: (r) => can && r === 'modulepreload' }) }) })
afterEach(() => { vi.useRealTimers(); delete HTMLLinkElement.prototype.relList; document.head.querySelectorAll('link').forEach((l) => l.remove()) })

describe('fetchOnly', () => {
  it('1 is done when every file it asked for has landed or failed, and waits for no other', async () => {
    link('/old.js')
    const part = vite('/a.js', '/b.js'), done = fetchOnly(part.call)
    expect(await state(done)).toBe('waiting')
    part.links[0].dispatchEvent(new Event('load'))
    expect(await state(done)).toBe('waiting')
    part.links[1].dispatchEvent(new Event('error'))
    expect(await state(done)).toBe('here')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('2 asks nothing where the browser would run what it fetches or not fetch it at all', async () => {
    can = false
    const part = vite('/a.js')
    expect(await state(fetchOnly(part.call))).toBe('here')
    expect(part.call).not.toHaveBeenCalled()
  })
  it('3 does not wait for ever, and says when it could not ask', async () => {
    const done = fetchOnly(vite('/a.js').call)
    await vi.advanceTimersByTimeAsync(FETCH_ONLY_MAX_MS - 10)
    expect(await state(done)).toBe('waiting')
    await vi.advanceTimersByTimeAsync(20)
    expect(await state(done)).toBe('here')
    expect(await state(fetchOnly(() => Promise.reject(new TypeError('offline'))))).toBe('failed')
  })
})
