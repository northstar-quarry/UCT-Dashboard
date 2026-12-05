import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as Shell from './AuthShell'
const { default: AuthShell, prefersReducedMotion } = Shell

const shell = (props = {}) => render(
  <MemoryRouter><AuthShell {...props}><p>form here</p></AuthShell></MemoryRouter>,
)

describe('the intro plays once per visit', () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('the shell is the ONE way to claim the intro (no second exported claimer)', () => {
    expect(Shell.takeIntro).toBeUndefined()
  })

  it('a second sign-in screen in the same visit shows the mark without its intro', () => {
    const a = shell()
    expect(a.container.querySelector('[data-auth-mark]').getAttribute('data-intro')).toBe('true')
    a.unmount()
    const b = shell()
    expect(b.container.querySelector('[data-auth-mark]').getAttribute('data-intro')).toBe('false')
  })

  it('blocked storage (Safari private mode) never breaks the page: no intro, no throw', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError') })
    let r
    expect(() => { r = shell() }).not.toThrow()
    expect(r.container.querySelector('[data-auth-mark]').getAttribute('data-intro')).toBe('false')
  })
})

describe('reduced motion', () => {
  const realMM = window.matchMedia
  afterEach(() => { window.matchMedia = realMM; sessionStorage.clear() })

  it('a browser without matchMedia counts as no preference', () => {
    window.matchMedia = undefined
    expect(prefersReducedMotion()).toBe(false)
  })

  it('reduced motion: no intro, even on the first screen of a visit', () => {
    window.matchMedia = (q) => ({ matches: /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} })
    expect(prefersReducedMotion()).toBe(true)
    expect(shell().container.querySelector('[data-auth-mark]').getAttribute('data-intro')).toBe('false')
  })
})

describe('the shell', () => {
  it('holds the form in the window, with the lockup linking home and the Terms · Privacy line', () => {
    shell()
    const win = screen.getByTestId('auth-window')
    expect(win).toHaveTextContent('form here')
    expect(screen.getByRole('link', { name: /uncharted territory/i })).toHaveAttribute('href', '/')
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms')
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy')
  })

  it('celebrating marks the mark for its success flare', () => {
    const { container } = shell({ celebrating: true })
    expect(container.querySelector('[data-auth-mark]').getAttribute('data-celebrating')).toBe('true')
  })
})
