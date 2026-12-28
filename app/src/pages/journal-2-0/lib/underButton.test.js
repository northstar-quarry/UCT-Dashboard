import { afterEach, describe, it, expect, vi } from 'vitest'
import underButton from './underButton'

const button = (r) => ({ getBoundingClientRect: () => r })
afterEach(() => vi.unstubAllGlobals())

describe('underButton: where a menu fixed to the window goes', () => {
  it('under its button, its left edges in line', () => {
    vi.stubGlobal('innerWidth', 1440)
    expect(underButton(button({ left: 300.4, bottom: 71.6 }), { offsetWidth: 220 })).toEqual({ top: 76, left: 300 })
  })
  it('one that would run past the window\'s edge moves left, 8 px from it', () => {
    vi.stubGlobal('innerWidth', 390)
    expect(underButton(button({ left: 260, bottom: 100 }), { offsetWidth: 220 })).toEqual({ top: 104, left: 390 - 220 - 8 })
  })
  it('one wider than the window starts 8 px from its left edge', () => {
    vi.stubGlobal('innerWidth', 320)
    expect(underButton(button({ left: 260, bottom: 100 }), { offsetWidth: 400 }).left).toBe(8)
  })
  it('no button, no place', () => { expect(underButton(null, { offsetWidth: 10 })).toBeNull() })
})
