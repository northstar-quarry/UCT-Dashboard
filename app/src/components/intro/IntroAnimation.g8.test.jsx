// The weekly intro is G8 (owner's pick, 2026-12-05): the course's 3D mark huge and dim behind "Welcome back, <name>",
// turning; it faces you, brightens and flies onto the sidebar logo as the app appears. ~3.9 s.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'

let user = { display_name: 'Pat Smith' }
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user, loading: false }),
  AuthProvider: ({ children }) => children,
}))
const live = { face: vi.fn(), dispose: vi.fn() }
const mountIntroMark = vi.fn(() => live)
vi.mock('./introMarkScene', () => ({ mountIntroMark: (...a) => mountIntroMark(...a) }))

import IntroAnimation, { TOTAL_RUNTIME_MS, FACE_AT_MS, FLY_AT_MS, FLY_MS, HANDOFF_MS, flightTransform, introDateLine } from './IntroAnimation'

beforeEach(() => {
  user = { display_name: 'Pat Smith' }
  vi.useFakeTimers()
  window.sessionStorage.clear()
  window.localStorage.clear()
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })))
  mountIntroMark.mockClear(); live.face.mockClear(); live.dispose.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete Element.prototype.animate
  document.body.innerHTML = ''
})

const film = () => screen.queryByRole('dialog', { name: 'Welcome' })
// The intro import()s the live mark. The module's FIRST load stalls under fake timers (the loader waits on a timer),
// so it is loaded once up front with real timers; after that the intro's import() settles in a few microtasks.
beforeAll(async () => { await import('./introMarkScene') })
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }) }

describe('G8: the 3D mark intro', () => {
  it('greets by first name, with the date', () => {
    render(<IntroAnimation />)
    expect(screen.getByText('Welcome back, Pat')).toBeTruthy()
    expect(document.querySelector('[data-intro-date]').textContent).toBe(introDateLine(new Date()))
  })

  it('no name: just "Welcome back" (never an email handle or a placeholder)', () => {
    user = { email: 'someone@example.com' }
    render(<IntroAnimation />)
    expect(screen.getByText('Welcome back')).toBeTruthy()
    expect(screen.queryByText(/someone/)).toBeNull()
  })

  it('signed out: no intro (it says "Welcome back"); it plays once they sign in, and spends the week then', () => {
    user = null
    const view = render(<IntroAnimation />)
    expect(film()).toBeNull()
    expect(document.documentElement.hasAttribute('data-intro-mark')).toBe(false)
    user = { display_name: 'Pat Smith' }
    view.rerender(<IntroAnimation />)
    expect(film()).not.toBeNull()
    expect(screen.getByText('Welcome back, Pat')).toBeTruthy()
  })

  it('the date line is the Eastern date: 02:00 UTC on the 6th is still Saturday the 5th in New York', () => {
    expect(introDateLine(new Date('2026-12-06T02:00:00Z'))).toBe('Saturday, December 5')
  })

  it('shows the baked face at once, mounts the live 3D mark, faces it, and frees it at the end', async () => {
    render(<IntroAnimation />)
    expect(document.querySelector('[data-intro-mark-still]')).not.toBeNull()
    await flush()
    expect(mountIntroMark).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(FACE_AT_MS) })
    expect(live.face).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(TOTAL_RUNTIME_MS - FACE_AT_MS) })
    expect(film()).toBeNull()
    expect(live.dispose).toHaveBeenCalledTimes(1)
  })

  it('runs ~3.9 s, not the old 9.3 s film', () => {
    expect(TOTAL_RUNTIME_MS).toBeLessThanOrEqual(4200)
    expect(FACE_AT_MS).toBeLessThan(FLY_AT_MS)
    expect(FLY_AT_MS).toBeLessThan(TOTAL_RUNTIME_MS)
  })

  it('hides the sidebar still while it plays, and gives it back when skipped', () => {
    render(<IntroAnimation />)
    expect(document.documentElement.hasAttribute('data-intro-mark')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Skip intro' }))
    expect(film()).toBeNull()
    expect(document.documentElement.hasAttribute('data-intro-mark')).toBe(false)
  })

  it('flies the mark onto the sidebar logo when there is one', () => {
    const logo = document.createElement('img')
    logo.setAttribute('data-brand-logo', '')
    logo.getBoundingClientRect = () => ({ left: 7, top: 10, width: 46, height: 46, right: 53, bottom: 56 })
    document.body.appendChild(logo)
    const animate = vi.fn(() => ({ cancel() {} }))
    Element.prototype.animate = animate
    render(<IntroAnimation />)
    act(() => { vi.advanceTimersByTime(FLY_AT_MS) })
    const frames = animate.mock.calls.map((c) => c[0]).find((kf) => String(kf.at(-1).transform).includes('scale'))
    expect(frames).toBeTruthy()
    // The last HANDOFF_MS: the sidebar's crisp still comes back under the flying mark, which fades off it (a live canvas
    // shrunk to 46 px aliases, and its floor shadow would sit beside the logo).
    expect(document.documentElement.hasAttribute('data-intro-mark')).toBe(true)
    act(() => { vi.advanceTimersByTime(FLY_MS - HANDOFF_MS) })
    expect(film()).not.toBeNull()
    expect(document.documentElement.hasAttribute('data-intro-mark')).toBe(false)
    expect(animate.mock.calls.some(([kf]) => kf.at(-1).opacity === 0)).toBe(true)
    // the overlay stops catching presses once the app is showing (review minor 2)
    expect(screen.getByRole('dialog', { name: 'Welcome' }).style.pointerEvents).toBe('none')
    // ... nor keys: the first Space typed into a note was swallowed here (2026-12-23)
    expect(fireEvent.keyDown(document.body, { key: ' ', code: 'Space' })).toBe(true)
    expect(film()).not.toBeNull()
  })

  it('skipped before three.js arrives: the live mark is never built', async () => {
    render(<IntroAnimation />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip intro' }))
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
    expect(mountIntroMark).not.toHaveBeenCalled()
  })

  it('three.js arriving after the turn to face: the baked face plays the part (never lands edge-on)', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    render(<IntroAnimation />)
    now.mockReturnValue(1000 + FACE_AT_MS + 1)
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
    expect(mountIntroMark).not.toHaveBeenCalled()
  })

  it('reduced motion: no live mark, the sidebar logo is never hidden', async () => {
    vi.stubGlobal('matchMedia', vi.fn((q) => ({ matches: q.includes('reduce'), addEventListener() {}, removeEventListener() {} })))
    render(<IntroAnimation />)
    expect(film()).not.toBeNull()
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
    expect(mountIntroMark).not.toHaveBeenCalled()
    expect(document.documentElement.hasAttribute('data-intro-mark')).toBe(false)
  })
})

describe('flightTransform: the live mark lands exactly on the sidebar logo', () => {
  const crop = { cx: 0.5, cy: 0.5, side: 0.8 }
  it('maps the logo square onto the cropped part of the camera frame', () => {
    const box = { left: 100, top: 50, width: 800, height: 800 }
    const nav = { left: 7, top: 10, width: 46, height: 46 }
    const t = flightTransform(box, nav, crop)
    const side = 46 / 0.8                       // the whole frame at landing
    expect(t.scale).toBeCloseTo(side / 800, 6)
    expect(t.x).toBeCloseTo(30 - 0.5 * side - 100, 6)   // the frame's centre lands on the logo's centre
    expect(t.y).toBeCloseTo(33 - 0.5 * side - 50, 6)
  })
  it('no visible logo (phones, a collapsed rail): null, and the intro fades the mark instead', () => {
    expect(flightTransform({ left: 0, top: 0, width: 800, height: 800 }, { left: 0, top: 0, width: 0, height: 0 }, crop)).toBeNull()
    expect(flightTransform({ left: 0, top: 0, width: 800, height: 800 }, null, crop)).toBeNull()
  })
})
