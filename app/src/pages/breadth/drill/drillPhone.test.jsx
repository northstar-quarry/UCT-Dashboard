// The breadth drill on a phone and in Safari (2026-12-23, seen in WebKit on production):
//   P1 the full-bleed window is over the site's own top bar and tab bar (they covered its list name, date and axis)
//   P2 List | Chart shows in Focus only: over the Grid it was a second underlined tab that did nothing
//   P3 the Replay chip's mark is drawn: U+23EE is painted as a blue emoji on iPhone and iPad
//   P4 the Sort box draws its own box and arrow: Safari kept its white button under our light text
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {} }) }))
vi.mock('./BreadthDrillBoard', () => ({ default: () => <div data-testid="board" /> }))
vi.mock('./scan/ScanGrid', () => ({ default: () => <div data-testid="grid" /> }))
vi.mock('../../charts/popout/PopoutWindow', () => ({ default: () => null }))
vi.mock('../../charts/popout/PopoutShell', () => ({ default: ({ children }) => children }))
vi.mock('../../charts/WidgetHost', () => ({ default: () => null }))

import BreadthDrillModal from './BreadthDrillModal'
import DayTools from './DayTools'

const css = (f) => readFileSync(resolve(process.cwd(), 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const phone = (f) => { const s = css(f); return s.slice(s.indexOf('@media (max-width: 640px)')) }
const token = (name) => Number(new RegExp(`--${name}:\\s*(\\d+)`).exec(css('styles/tokens.css'))[1])

describe('the breadth drill on a phone', () => {
  it.each(['BreadthDrillModal', 'BreadthReadingModal'])('P1 %s is over the site bars, under the hub and every menu', (f) => {
    const overlay = /\.overlay\s*\{([^}]*)\}/.exec(phone(`pages/breadth/drill/${f}.module.css`))[1]
    expect(overlay).toMatch(/z-index:\s*calc\(var\(--z-nav\) \+ 1\)/)
    expect(token('z-nav') + 1).toBeLessThan(token('z-fab'))
    expect(css('components/MobileNav.module.css')).toMatch(/z-index:\s*var\(--z-nav\)/)   // CONTROL: the bars are on that rung
    expect(overlay).toMatch(/safe-area-inset-top/)
    expect(overlay).toMatch(/safe-area-inset-bottom/)
  })
  it('P2 the List | Chart toggle is there in Focus and gone in Grid', async () => {
    render(<BreadthDrillModal drill={{ items: [{ t: 'AEHR', pct: 13.1 }], label: 'Up 4%+', date: '2026-09-04' }} onClose={() => {}} />)
    expect(await screen.findByTestId('board')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Show list or chart' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }))
    expect(await screen.findByTestId('grid')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Show list or chart' })).toBe(null)
  })
  it('P3 the Replay chip has a drawn mark and no emoji character', () => {
    render(<DayTools markDay={false} replay={false} onToggle={() => {}} />)
    const chip = screen.getByRole('button', { name: 'Replay' })
    expect(chip.querySelector('svg')).toBeTruthy()
    expect(chip.textContent).toBe('Replay')
  })
  it('P4 the Sort box is ours in every browser', () => {
    const rule = /\.select\s*\{([^}]*)\}/.exec(css('pages/breadth/drill/scan/ScanDeck.module.css'))[1]
    expect(rule).toMatch(/-webkit-appearance:\s*none/)
    expect(rule).toMatch(/background-image:\s*linear-gradient/)
  })
})
