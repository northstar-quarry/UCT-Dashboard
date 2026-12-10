// Chart IQ r19 B4 (engine v6.21): context chips from the platform's own sources. The RS line chip carries the blue dot, each
// chip its hover sentence; a stale chip says its date (engine text); nothing renders for a missing fact. Focus draws the
// one reference line nearest the close within 1 ATR, and the AVWAP behind an "AVWAP reclaim" trigger (compose.focus_marks
// is the reference; the two must agree). SYNTHETIC payloads only.
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import FIX from './__fixtures__/syntheticV6.json'
import ChartIqContextStrip from './ChartIqContextStrip'
import { KEY } from './ChartIqPanel'
import { FOCUS_AREAS, FOCUS_REF_ATR, focusMarks, refPrice, wilderAtr } from './chartIqPlan'

const ITEMS = [
  { key: 'rs', text: 'RS 94' },
  { key: 'rs_line', text: 'RS line new high before price', dot: true,
    title: "The RS line (close over SPY's close) made a 52-week high today, before price reached its own." },
  { key: 'group', text: 'Group 12/197, up 19 in 4w', title: 'Synthetic Widgets: industry rank 12 of 197.' },
  { key: 'leaders', text: 'Leaders setting up: AAA, BBB' },
  { key: 'market', text: 'Market: FTD 11/26, 4 dist. days (as of 12/1)', title: 'Follow-through day 11/26.' },
]
const WITH = { ...FIX, context: { items: ITEMS, line: ITEMS.map((i) => i.text).join(' · ') } }

describe('B4 context chips', () => {
  it('draws the blue dot on the RS line chip only, and gives each chip its hover sentence', () => {
    render(<ChartIqContextStrip data={WITH} />)
    const el = screen.getByTestId('chart-iq-context')
    expect(el.textContent).toBe(ITEMS.map((i) => i.text).join(' · '))
    const dots = el.querySelectorAll('[data-dot]')
    expect(dots.length).toBe(1)
    expect(el.querySelector('[data-ctx="rs_line"]').contains(dots[0])).toBe(true)
    expect(el.querySelector('[data-ctx="group"]').getAttribute('title')).toBe(ITEMS[2].title)
    expect(el.querySelector('[data-ctx="leaders"]').hasAttribute('title')).toBe(false)
    expect(el.querySelector('[data-ctx="market"]').textContent).toMatch(/\(as of 12\/1\)$/)
  })
  // owner 12/09 reversed "no power trend": it is a concept in the Setups & signals switch now, never a context chip
  it('renders no empty chip and no power trend chip', () => {
    const data = { ...FIX, context: { items: [{ key: 'market', text: '' }, { key: 'group' }, ITEMS[0]] } }
    render(<ChartIqContextStrip data={data} />)
    expect([...screen.getByTestId('chart-iq-context').querySelectorAll('[data-ctx]')].map((s) => s.getAttribute('data-ctx')))
      .toEqual(['rs'])
    expect(screen.getByTestId('chart-iq-context').textContent).not.toMatch(/power trend/i)
  })
  it('names the new chips in the legend', () => {
    const k = KEY.join(' ')
    expect(k).toMatch(/Blue dot/)
    expect(k).toMatch(/Group chip/)
    expect(k).toMatch(/Market chip/)
  })
})

describe('B4 Focus reference line', () => {
  const bars = FIX.bars
  const close = bars[bars.length - 1].c
  const atr = wilderAtr(bars)
  const ON = Object.fromEntries(FOCUS_AREAS.map((a) => [a, 3]))
  const avwap = (i, now) => ({ id: `ref:avwap:${i}`, area: 'ref', type: 'line', role: 'neutral', sens: 1, detail: { kind: 'avwap', now } })
  const pay = (ref, trigger) => ({ ...FIX, plan: trigger ? { ...(FIX.plan || {}), atr, trigger: { mark_id: trigger } } : { ...(FIX.plan || {}), atr },
    areas: { sr: [], pattern: [], gap: [], trend: [], ref } })

  it('draws the one nearest within 1 ATR, none farther, none with the switch off', () => {
    const near = avwap(1, close + 0.5 * atr), far = avwap(2, close - 3 * atr)
    const wl = { id: 'ref:w:1', area: 'ref', type: 'level', role: 'resistance', price: close + 0.8 * atr, sens: 3 }
    expect(refPrice(wl)).toBe(wl.price)
    expect(focusMarks(pay([far, wl, near]), ON).map((m) => m.id)).toEqual(['ref:avwap:1'])
    expect(focusMarks(pay([far]), ON)).toEqual([])
    expect(focusMarks(pay([near]), { ...ON, ref: 0 })).toEqual([])
    expect(FOCUS_REF_ATR).toBe(1)
  })
  it('always draws the AVWAP behind an AVWAP reclaim trigger', () => {
    const trig = avwap(3, close + 1.4 * atr)
    expect(focusMarks(pay([trig], trig.id), ON).map((m) => m.id)).toEqual([trig.id])
  })
})
