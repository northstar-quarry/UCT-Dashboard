// The "What's new" list (Release 6 spec B6): its three states, its head and foot, and when it says it has been shown.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WhatsNewView from './WhatsNewView'

afterEach(cleanup)

const beside = (name) => fileURLToPath(new URL(name, import.meta.url).href)
const WEEKS = [
  {
    week: '2026-12-21', label: 'Week of December 21',
    groups: [
      { key: 'new', label: 'New', items: [{ line: 'Send a report from Discord with /report.', credit: false }] },
      { key: 'improved', label: 'Improved', items: [{ line: 'Charts open faster on a phone.', credit: true }] },
      { key: 'fixed', label: 'Fixed', items: [{ line: 'The earnings date no longer shows a day early.', credit: true }] },
    ],
  },
  {
    week: '2025-12-29', label: 'Week of December 29',
    groups: [{ key: 'fixed', label: 'Fixed', items: [{ line: 'The watchlist keeps its order.', credit: false }] }],
  },
]
const show = (props) => render(<WhatsNewView weeks={WEEKS} state="ready" thisYear={2026} {...props} />)
const region = () => screen.getByRole('region', { name: 'What’s new' })

describe('ready: the weeks', () => {
  it('newest first, each under its heading; the year is added when the week is not of this year', () => {
    show()
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Week of December 21', 'Week of December 29, 2025'])
    expect(document.querySelectorAll('[data-whats-new-week]')).toHaveLength(2)
    const first = document.querySelector('[data-whats-new-week]')
    expect(within(first).getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['New', 'Improved', 'Fixed'])
    expect(within(first).getByText('Charts open faster on a phone.')).toBeTruthy()
    expect(first.querySelectorAll('[data-whats-new-credit]')).toHaveLength(2)
    // the weeks are inside the part that scrolls, and it is not busy
    expect(region().contains(first)).toBe(true)
    expect(region().hasAttribute('aria-busy')).toBe(false)
  })

  it('no weeks: "Nothing new yet."', () => {
    show({ weeks: [] })
    expect(within(region()).getByText('Nothing new yet.')).toBeTruthy()
    expect(document.querySelector('[data-whats-new-week]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})

describe('loading: three grey lines', () => {
  it('the scrolling part is busy and holds three bars, with no weeks and no failure line', () => {
    show({ state: 'loading', weeks: [] })
    expect(region().getAttribute('aria-busy')).toBe('true')
    const wait = document.querySelector('[data-whats-new-wait]')
    expect(wait.children).toHaveLength(3)
    expect(wait.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByText('Nothing new yet.')).toBeNull()
    expect(screen.queryByText('We couldn’t load what’s new.')).toBeNull()
  })

  it('weeks held from before are not drawn under the grey lines', () => {
    show({ state: 'loading' })
    expect(document.querySelector('[data-whats-new-week]')).toBeNull()
  })
})

describe('failed', () => {
  it('"We couldn\'t load what\'s new." with "Try again", which asks again', () => {
    const onRetry = vi.fn()
    show({ state: 'failed', weeks: [], onRetry })
    expect(within(screen.getByRole('alert')).getByText('We couldn’t load what’s new.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(region().hasAttribute('aria-busy')).toBe(false)
    expect(document.querySelector('[data-whats-new-wait]')).toBeNull()
  })
})

describe('the head', () => {
  it('a back button named "Back to Help" and the title "What\'s new" as a heading', () => {
    const onBack = vi.fn()
    show({ onBack })
    expect(screen.getByRole('heading', { level: 2, name: 'What’s new' })).toBeTruthy()
    const back = screen.getByRole('button', { name: 'Back to Help' })
    expect(back.getAttribute('type')).toBe('button')
    fireEvent.click(back)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('arriving puts focus on the title', () => {
    show()
    const title = screen.getByRole('heading', { level: 2, name: 'What’s new' })
    expect(title.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(title)
  })

  it('a close button only where the sheet asks for one', () => {
    show()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    cleanup()
    const onClose = vi.fn()
    show({ onClose })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the icons are decoration and are not gold', () => {
    show({ onClose: () => {} })
    const icons = [...document.querySelectorAll('[data-whats-new-view] button svg')]
    expect(icons).toHaveLength(2)
    for (const svg of icons) {
      expect(svg.getAttribute('aria-hidden')).toBe('true')
      expect(svg.getAttribute('stroke')).toBe('currentColor')
    }
  })
})

describe('the foot', () => {
  it.each(['ready', 'loading', 'failed'])('"Something missing or broken?" and "Report a problem", in the %s state too', (state) => {
    const onReport = vi.fn()
    show({ state, onReport })
    expect(screen.getByText('Something missing or broken?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }))
    expect(onReport).toHaveBeenCalledTimes(1)
  })
})

describe('the part that scrolls', () => {
  it('is a named region a keyboard can reach, between the head and the foot', () => {
    show()
    expect(region().getAttribute('tabindex')).toBe('0')
    const view = document.querySelector('[data-whats-new-view]')
    const [head, scroll, foot] = view.children
    expect(view.children).toHaveLength(3)
    expect(scroll).toBe(region())
    expect(head.contains(screen.getByRole('button', { name: 'Back to Help' }))).toBe(true)
    expect(foot.contains(screen.getByRole('button', { name: 'Report a problem' }))).toBe(true)
    // the head and the foot are outside it: they stay put while it scrolls
    expect(scroll.contains(head)).toBe(false)
    expect(scroll.contains(foot)).toBe(false)
  })
})

describe('onShown: the list has been on screen', () => {
  it('is said once when the weeks are drawn, however often they are drawn again', () => {
    const onShown = vi.fn()
    const view = show({ onShown })
    expect(onShown).toHaveBeenCalledTimes(1)
    view.rerender(<WhatsNewView weeks={[...WEEKS]} state="ready" thisYear={2026} onShown={onShown} />)
    view.rerender(<WhatsNewView weeks={WEEKS} state="ready" thisYear={2026} onShown={() => onShown()} />)
    expect(onShown).toHaveBeenCalledTimes(1)
  })

  it('is not said while loading, after a failure, or for an empty list', () => {
    const onShown = vi.fn()
    for (const props of [{ state: 'loading' }, { state: 'failed' }, { state: 'ready', weeks: [] }]) {
      show({ onShown, ...props })
      cleanup()
    }
    expect(onShown).not.toHaveBeenCalled()
  })

  it('is said when the weeks arrive after the grey lines', () => {
    const onShown = vi.fn()
    const view = show({ onShown, state: 'loading', weeks: [] })
    expect(onShown).not.toHaveBeenCalled()
    view.rerender(<WhatsNewView weeks={WEEKS} state="ready" thisYear={2026} onShown={onShown} />)
    expect(onShown).toHaveBeenCalledTimes(1)
  })
})

describe('it reads nothing itself', () => {
  it('no request: the menu hands it the weeks', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('WhatsNewView fetched') })
    try {
      show()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally { fetchSpy.mockRestore() }
    expect(readFileSync(beside('./WhatsNewView.jsx'), 'utf8')).not.toMatch(/useSWR|fetch\(|usePreferences|addEventListener/)
  })
})

describe('the stylesheet', () => {
  const css = readFileSync(beside('./WhatsNewView.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (sel) => {
    const at = css.indexOf('\n' + sel + ' {')
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
  }

  it('the head and the foot never shrink or scroll; the weeks between them do', () => {
    expect(rule('.head')).toMatch(/flex: none/)
    expect(rule('.foot')).toMatch(/flex: none/)
    expect(rule('.scroll')).toMatch(/flex: 1 1 auto; min-height: 0/)
    expect(rule('.scroll')).toMatch(/overflow-y: auto/)
    expect(rule('.view')).toMatch(/display: flex; flex-direction: column/)
    expect(rule('.view')).toMatch(/min-height: 0/)
  })

  it('every control is a finger\'s size at 1024 and narrower, and on any coarse pointer', () => {
    const touch = /@media \(max-width: 1024px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || ''
    expect(touch).toMatch(/\.iconBtn \{[^}]*min-width: var\(--tap-min\); min-height: var\(--tap-min\)/)
    expect(touch).toMatch(/\.btn \{[^}]*min-height: var\(--tap-min\)/)
    const coarse = /@media \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || ''
    expect(coarse).toMatch(/\.iconBtn \{[^}]*min-height: var\(--tap-min\)/)
    expect(coarse).toMatch(/\.btn \{[^}]*min-height: var\(--tap-min\)/)
  })

  it('only the two canonical breakpoints, nothing that animates, no gold and no green', () => {
    const widths = [...css.matchAll(/@media[^{]*?(?:max|min)-width:\s*(\d+)px/g)].map((m) => Number(m[1]))
    expect(widths.sort((a, b) => a - b)).toEqual([640, 1024])
    expect(css).not.toMatch(/infinite|@keyframes|animation/)
    expect(css).not.toMatch(/--ut-gold|--set-good|--gain|green|gold/)
    expect(css).toMatch(/prefers-reduced-motion: reduce/)
  })

  it('a focused control has a ring that works (an outline, never the box-shadow token)', () => {
    for (const sel of ['.iconBtn:focus-visible', '.btn:focus-visible', '.scroll:focus-visible']) {
      expect(rule(sel), sel).toMatch(/outline: 2px solid var\(--signature-dim\)/)
    }
    expect(css).not.toMatch(/outline:[^;]*var\(--focus-ring/)
  })
})
