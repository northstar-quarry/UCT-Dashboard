// (2026-12-29, the slow device's frame) A LETTER ITS LOGO COVERS IS NOT PAINTED. The letter tile under a loaded logo stood
// at opacity 0 and was still painted: text on its own opaque tile, which Chrome (at normal screen scaling) never merges with
// the row's other text, so a list beside a chart cost two compositor layers a row (219 of the Charts board's 294), walked
// again by every chart switch. `.baseCovered` takes the letter out of paint once the 140 ms fade has ended.
//   C1 (red first) covered by the load event itself: no timer, no transitionend (a cached picture included)
//   C2 another ticker: the letter is back in that same render;  C3 the same while the fade still runs, then covered again
//   C4 a picture that fails, or the 1x1 placeholder: never covered;  C5 the retry's real picture covers it
//   C6 the picture removed (no symbol): the letter tile stands
//   C7 the style: hidden exactly when the fade ends, and nothing delays the way back
//   C8 a ratio's two logos cover their own letters only;  a brand mark has no letter
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import CompanyLogo, { RETRY_BACKOFF } from './CompanyLogo'

const CSS = readFileSync(join(process.cwd(), 'src/components/CompanyLogo.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** the declarations of the one rule whose selector is exactly `sel` */
const rule = (sel) => {
  const hits = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === sel)
  expect(hits.length, `rules named ${sel}`).toBe(1)
  return Object.fromEntries(hits[0][2].split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()] }))
}
const transitions = (v) => Object.fromEntries(String(v || '').split(',').map((t) => { const p = t.trim().split(/\s+/); const ms = p.filter((x) => /^[\d.]+m?s$/.test(x)).map((x) => (x.endsWith('ms') ? parseFloat(x) : parseFloat(x) * 1000)); return [p[0], { duration: ms[0] ?? 0, delay: ms[1] ?? 0 }] }))

const load = (sym, width = 256) => {
  const img = screen.getByAltText(`${sym} logo`)
  Object.defineProperty(img, 'naturalWidth', { value: width, configurable: true })
  fireEvent.load(img)
}
const covered = (letter) => /baseCovered/.test(screen.getByText(letter).className)

// the clock never moves unless a test moves it: whatever is covered below is covered by the event alone
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('CompanyLogo: a covered letter is not painted', () => {
  it('C1 (red first) the load event itself covers the letter, with no time passing', () => {
    render(<CompanyLogo sym="NVDA" />)
    expect(covered('N'), 'covered before any picture').toBe(false)
    load('NVDA')
    expect(covered('N'), 'still painted under its logo').toBe(true)
    expect(screen.getByText('N')).toHaveStyle({ opacity: '0' })
  })

  it('C2 swapped for another ticker, the letter is back in the same render', () => {
    const { rerender } = render(<CompanyLogo sym="NVDA" />)
    load('NVDA')
    act(() => { vi.advanceTimersByTime(1000) })
    rerender(<CompanyLogo sym="AMD" />)
    expect(covered('A')).toBe(false)
    expect(screen.getByText('A')).toHaveStyle({ opacity: '1' })
  })

  it('C3 swapped while the fade runs: back at once, and covered again by the new picture', () => {
    const { rerender } = render(<CompanyLogo sym="NVDA" />)
    load('NVDA')
    act(() => { vi.advanceTimersByTime(60) })
    rerender(<CompanyLogo sym="AMD" />)
    expect(covered('A')).toBe(false)
    act(() => { vi.advanceTimersByTime(1000) })   // (nothing left over from the first fade hides the new letter)
    expect(covered('A')).toBe(false)
    load('AMD')
    expect(covered('A')).toBe(true)
  })

  it('C4 a picture that fails, or comes as the 1x1 placeholder, never covers the letter', () => {
    render(<CompanyLogo sym="ZZZZ" />)
    fireEvent.error(screen.getByAltText('ZZZZ logo'))
    expect(covered('Z')).toBe(false)
    load('ZZZZ', 1)
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(covered('Z')).toBe(false)
    expect(screen.getByText('Z')).toHaveStyle({ opacity: '1' })
  })

  it('C5 the real picture of a retry covers it', () => {
    render(<CompanyLogo sym="ZZZZ" />)
    fireEvent.error(screen.getByAltText('ZZZZ logo'))
    act(() => { vi.advanceTimersByTime(RETRY_BACKOFF[0] + 10) })
    expect(covered('Z')).toBe(false)
    load('ZZZZ')
    expect(covered('Z')).toBe(true)
  })

  it('C6 the picture removed (no symbol any more): the letter tile stands', () => {
    const { rerender } = render(<CompanyLogo sym="NVDA" />)
    load('NVDA')
    rerender(<CompanyLogo sym="" />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(covered('?')).toBe(false)
    expect(screen.getByText('?')).toHaveStyle({ opacity: '1' })
  })

  it('C7 the style: hidden exactly when the fade ends, and nothing delays the way back', () => {
    const base = rule('.base'), hid = rule('.baseCovered')
    expect(hid.visibility).toBe('hidden')
    const fade = transitions(base.transition), out = transitions(hid.transition)
    expect(fade.opacity.duration).toBeGreaterThan(0)
    expect(out.opacity, 'the fade itself changed').toEqual(fade.opacity)
    expect(out.visibility, 'the letter must leave when the fade ends, not before and not after').toEqual({ duration: 0, delay: fade.opacity.duration + fade.opacity.delay })
    // uncovered: visible at once. `.base` neither sets visibility nor puts a transition on it
    expect(base.visibility).toBeUndefined()
    expect(Object.keys(fade)).toEqual(['opacity'])
  })

  it('C8 a ratio covers each letter with its own logo; a brand mark has no letter', () => {
    render(<><CompanyLogo sym="QQQ/SPY" /><CompanyLogo sym="UCTB" brandMark /></>)
    load('SPY')
    expect(covered('S')).toBe(true)
    expect(covered('Q')).toBe(false)
    expect(screen.queryByText('U')).toBeNull()
  })
})
