// @vitest-environment node
// THE MORNING-FIRST SWITCH AS THE PAGE READS IT (2026-12-29, morningFirst.js): a cookie the server writes, read once.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { MORNING_FIRST_COOKIE, morningFirst, morningFirstOf, __resetMorningFirstForTests } from './morningFirst'

afterEach(() => { vi.unstubAllGlobals(); __resetMorningFirstForTests() })

describe('the morning-first switch', () => {
  it('order and 1 turn it on; 0, nothing, and anything else are off', () => {
    expect(MORNING_FIRST_COOKIE).toBe('uct_morning_first')
    expect(morningFirstOf('uct_morning_first=order')).toBe('order')
    expect(morningFirstOf('uct_morning_first=1')).toBe('start')
    expect(morningFirstOf('a=b; uct_morning_first=1 ; uct_chart_speed=0')).toBe('start')
    for (const jar of ['', null, undefined, 'uct_morning_first=0', 'uct_morning_first=', 'uct_morning_first=true', 'uct_morning_first=start',
      'uct_morning_first=ORDER', 'xuct_morning_first=1', 'uct_morning_first_x=1', 'uct_chart_speed=1']) {
      expect(morningFirstOf(jar), String(jar)).toBeNull()
    }
  })

  it('is read ONCE per page load, and is off where there is no cookie jar (a worker, a blocked document)', () => {
    expect(morningFirst(), 'no document here').toBeNull()
    __resetMorningFirstForTests()
    let reads = 0
    vi.stubGlobal('document', { get cookie() { reads += 1; return 'uct_morning_first=order' } })
    expect([morningFirst(), morningFirst(), morningFirst()]).toEqual(['order', 'order', 'order'])
    expect(reads).toBe(1)
    __resetMorningFirstForTests()
    vi.stubGlobal('document', { get cookie() { throw new Error('blocked') } })
    expect(morningFirst()).toBeNull()
  })

  it('costs the client chunk only itself: no import', () => {
    const src = readFileSync(new URL('./morningFirst.js', import.meta.url), 'utf8')
    expect(src).not.toMatch(/^\s*import\s/m)
  })
})
