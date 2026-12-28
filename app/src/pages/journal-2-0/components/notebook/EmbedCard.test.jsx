// The head every kept widget has in a note: its name, one small date, and nothing twice.
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import EmbedCard from './EmbedCard'
import usePlacedTheme from '../../../../hooks/usePlacedTheme'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'

const site = vi.hoisted(() => ({ theme: 'oled' }))
vi.mock('../../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: { theme: site.theme }, setPref: () => {} }) }))

// A date of this year is written without its year, so the year stands still here.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-28T15:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

const attrs = { widgetId: 'breadth', params: {}, capturedAt: '2026-09-30T14:42:00Z' }
const card = (props) => { render(<EmbedCard attrs={attrs} title="Breadth" {...props}><p>body</p></EmbedCard>); return screen.getByRole('figure') }

describe('EmbedCard', () => {
  it('is a figure named by the embed\'s own caption, and holds the widget', () => {
    const it_ = card({ at: attrs.capturedAt })
    expect(it_).toHaveAccessibleName(embedAutoCaption(attrs))
    expect(it_).toHaveTextContent('body')
  })

  it('its head is the name and one small date, the full moment behind it', () => {
    const head = card({ at: attrs.capturedAt }).firstElementChild
    expect([...head.children].map((n) => n.textContent)).toEqual(['Breadth', 'as of Sep 30, 10:42 AM'])
    expect(head.lastElementChild).toHaveAttribute('title', 'Sep 30, 2026, 10:42 AM ET')
  })

  it('a date of another year says its year', () => {
    vi.setSystemTime(new Date('2027-01-04T15:00:00Z'))
    expect(card({ at: attrs.capturedAt }).firstElementChild.lastElementChild).toHaveTextContent('as of Sep 30, 2026, 10:42 AM')
  })

  it('what the widget says about its own day takes the date\'s place', () => {
    const head = card({ at: attrs.capturedAt, stamp: 'Week of Sep 28', aside: 'S&P 500' }).firstElementChild
    expect([...head.children].map((n) => n.textContent)).toEqual(['Breadth', 'S&P 500', 'Week of Sep 28'])
  })

  it('without a date it says none', () => {
    expect([...card({}).firstElementChild.children].map((n) => n.textContent)).toEqual(['Breadth'])
  })

  it('the widget in it follows the theme of the page at once (on Charts it keeps the one it was placed in)', () => {
    function Widget() { return <output>{usePlacedTheme()}</output> }
    site.theme = 'oled'
    const tree = () => <EmbedCard attrs={attrs} title="Breadth"><Widget /></EmbedCard>
    const { rerender } = render(tree())
    expect(screen.getByRole('status')).toHaveTextContent('oled')
    site.theme = 'light'
    rerender(tree())
    expect(screen.getByRole('status')).toHaveTextContent('light')
  })

  it('the widget\'s own bar and foot are left out, unless the card asks for them', () => {
    const plain = card({}).className
    const kept = render(<EmbedCard attrs={attrs} title="Calendar" keepBar keepFoot />).container.firstElementChild.className
    expect(plain).toMatch(/noBar/)
    expect(plain).toMatch(/noFoot/)
    expect(kept).not.toMatch(/noBar|noFoot/)
  })
})
