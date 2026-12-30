// The one picture behind a trade's, a day's, a month's and the Edge score's (cardPicture.js).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { contrastRatio } from '../../../lib/theme'
import { DASH, drawPicture, toneOf } from './cardPicture'
import { DARK_PAIR } from './planColors'

const root = document.documentElement
/** A canvas that remembers what was written, where and in what ink; a letter is half as wide as it is tall. */
function paper() {
  const wrote = [], filled = []
  const ctx = { font: '', fillStyle: '', textAlign: '', textBaseline: '' }
  const px = () => Number(/(\d+)px/.exec(ctx.font)[1])
  ctx.measureText = (t) => ({ width: String(t).length * px() * 0.5 })
  ctx.fillText = (words, x, y) => wrote.push({ words, x, y, px: px(), ink: ctx.fillStyle, width: String(words).length * px() * 0.5 })
  ctx.fillRect = (x, y, w, h) => filled.push({ x, y, w, h, ink: ctx.fillStyle })
  return { ctx, wrote, filled }
}
const CARD = { aside: 'Closed Dec 22, 2026', title: 'NVDA', note: 'Long, win', figure: { label: 'Net P&L', text: '+$3,450.12' }, beside: { text: '+10.07%' }, cells: [{ label: 'Setup', text: 'Pullback to 21 EMA' }, { label: 'Hold time', text: '6 days' }] }
const draw = (over) => { const p = paper(); drawPicture(p.ctx, { ...CARD, figure: { ...CARD.figure, ink: toneOf(1) }, ...over }); return p }
afterEach(() => { delete root.dataset.updown; vi.restoreAllMocks() })

describe('a picture a member can share', () => {
  it.each(Object.keys(DARK_PAIR))('draws gains and losses in the member\'s own colours: %s', (pair) => {
    root.dataset.updown = pair
    expect([toneOf(12), toneOf(-3)]).toEqual(DARK_PAIR[pair])
    expect(draw().wrote.find((w) => w.words === '+$3,450.12').ink).toBe(DARK_PAIR[pair][0])
    const { filled } = draw({ days: [5, -5, 0], daysNote: '1 of 3 days with a gain' })
    expect(filled.slice(1, 4).map((f) => f.ink)).toEqual([DARK_PAIR[pair][0], DARK_PAIR[pair][1], '#a9a59b'])
  })
  it('says nothing by colour where nothing was won or lost', () => {
    expect(new Set([toneOf(0), toneOf(null), toneOf(NaN), toneOf(undefined)])).toEqual(new Set([toneOf(0)]))
    expect(Object.values(DARK_PAIR).flat()).not.toContain(toneOf(0))
  })
  it('a trade\'s side and how it ended are plain words, never in a colour that means money', () => {
    const { wrote } = draw()
    expect(Object.values(DARK_PAIR).flat()).not.toContain(wrote.find((w) => w.words === 'Long, win').ink)
  })
  it('every word can be read on its ground, and only the wordmark is in capitals', () => {
    const { wrote, filled } = draw({ days: [1], daysNote: '1 of 1 days with a gain', line: 'A sentence' })
    for (const w of wrote) expect(contrastRatio(w.ink, filled[0].ink), w.words).toBeGreaterThanOrEqual(3)
    expect(wrote.filter((w) => /[A-Z]{5}/.test(w.words)).map((w) => w.words)).toEqual(['UCT INTELLIGENCE'])
  })
  it('a long name gets smaller and is then cut, and never runs into its neighbour', () => {
    const long = 'Consolidation breakout after earnings on the weekly chart with volume'
    const { wrote } = draw({ cells: [{ label: 'Setup', text: long }, { label: 'Hold time', text: '6 days' }] })
    const setup = wrote.find((w) => w.words.startsWith('Consolidation')), next = wrote.find((w) => w.words === 'Hold time')
    expect(setup.px).toBe(20)
    expect(setup.words).toMatch(/…$/)
    expect(setup.x + setup.width).toBeLessThan(next.x)
    const title = draw({ title: 'Wednesday, September 23, 2026 and more words than there is room for', note: null }).wrote.find((w) => w.words.startsWith('Wednesday'))
    expect(title.x + title.width).toBeLessThanOrEqual(1200 - 64)
  })
  it('a month of traded days stays on the card, with the words behind them', () => {
    const { filled, wrote } = draw({ days: Array(31).fill(1), daysNote: '31 of 31 days with a gain' })
    const said = wrote.find((w) => w.words.startsWith('31 of 31'))
    expect(filled.filter((f) => f.y === 382)).toHaveLength(31)
    expect(said.x).toBeGreaterThan(filled[31].x + filled[31].w)
    expect(said.x + said.width).toBeLessThanOrEqual(1200 - 64)
  })
  it('a name nobody knows is a dash', () => {
    expect(draw({ title: null, note: '' }).wrote.some((w) => w.words === DASH)).toBe(true)
  })
})
