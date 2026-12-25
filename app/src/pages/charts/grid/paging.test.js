// Multi Chart paging (owner 2026-12-23): the pure pieces — pages, sorting, labels, persisted shapes.
import { describe, it, expect, beforeEach } from 'vitest'
import { buildPages, sortSyms, metricLabel, sanitizeSrc, sortable, takeNewSince } from './pageSources'
import { sanitizePage, sanitizeDecks, sanitizeDeckRun, sanitizeState, gridTemplateLayout, makeDefaultState } from './gridLayouts'

describe('buildPages', () => {
  it('cuts a list into pages of the unpinned cells', () => {
    const pages = buildPages([{ label: 'L', syms: ['A', 'B', 'C', 'D', 'E'] }], 2)
    expect(pages.map(p => p.syms)).toEqual([['A', 'B'], ['C', 'D'], ['E']])
    expect(pages.map(p => p.start)).toEqual([0, 2, 4])
  })
  it('never lets a page span two sections (breadth pages by family)', () => {
    const pages = buildPages([{ label: 'MA', syms: ['M1', 'M2', 'M3'] }, { label: 'Mom', syms: ['X1'] }], 2)
    expect(pages.map(p => [p.label, p.syms])).toEqual([['MA', ['M1', 'M2']], ['MA', ['M3']], ['Mom', ['X1']]])
    expect(pages[2].start).toBe(3)
    expect(pages[2].section).toBe(1)
  })
})

describe('sortSyms', () => {
  it('orders best first and keeps symbols with no value last, in list order', () => {
    expect(sortSyms(['A', 'B', 'C', 'D'], 'rs', { A: 50, C: 90, D: 70 })).toEqual(['C', 'D', 'A', 'B'])
  })
  it('nearest the 52-week high first (distances are ≤ 0)', () => {
    expect(sortSyms(['A', 'B', 'C'], 'high', { A: -20, B: -1, C: -8 })).toEqual(['B', 'C', 'A'])
  })
  it('soonest upcoming earnings first; past dates are not "next"', () => {
    expect(sortSyms(['A', 'B', 'C'], 'earn', { A: '2999-02-01', B: '2000-01-01', C: '2999-01-15' })).toEqual(['C', 'A', 'B'])
  })
  it('list order is the source order', () => {
    expect(sortSyms(['B', 'A'], 'list', { A: 1 })).toEqual(['B', 'A'])
  })
})

describe('metricLabel', () => {
  it('reads the sort value in words', () => {
    expect(metricLabel('rs', 97.6)).toBe('RS 98')
    expect(metricLabel('today', 1.234)).toBe('+1.2% today')
    expect(metricLabel('high', -3.21)).toBe('3.2% off high')
    expect(metricLabel('high', 0)).toBe('At 52w high')
    expect(metricLabel('rs', undefined)).toBe('')
  })
})

describe('sources', () => {
  it('sanitizeSrc keeps known kinds only', () => {
    expect(sanitizeSrc({ kind: 'wl', id: 'x1', name: ' Leaders ' })).toEqual({ kind: 'wl', id: 'x1', name: 'Leaders' })
    expect(sanitizeSrc({ kind: 'nope', id: 'x' })).toBeNull()
    expect(sanitizeSrc({ kind: 'wl' })).toBeNull()
    // The scan library's UCT sectors and industry groups (owner 2026-12-23)
    expect(sanitizeSrc({ kind: 'sector', id: 'technology', name: 'Technology' })).toEqual({ kind: 'sector', id: 'technology', name: 'Technology' })
    expect(sanitizeSrc({ kind: 'industry', id: 'Semiconductors', name: 'Semiconductors' })?.kind).toBe('industry')
    expect(sortable({ kind: 'industry', id: 'x', name: 'Semiconductors' })).toBe(true)
  })
  it('breadth is not sorted like stocks', () => {
    expect(sortable({ kind: 'breadth', id: 'all', name: 'All breadth' })).toBe(false)
    expect(sortable({ kind: 'pb', id: '9', name: 'MA Breadth' })).toBe(false)
    expect(sortable({ kind: 'pb', id: '9', name: 'Nasdaq 100' })).toBe(true)
  })
})

describe('new since last visit', () => {
  beforeEach(() => localStorage.clear())
  it('nothing is new the first time; then only names added since', () => {
    expect([...takeNewSince('wl:1', ['A', 'B'])]).toEqual([])
    expect([...takeNewSince('wl:1', ['A', 'B', 'C'])]).toEqual(['C'])
    expect([...takeNewSince('wl:1', ['A', 'B', 'C'])]).toEqual([])
  })
})

describe('persisted paging state', () => {
  const src = { kind: 'pb', id: '7', name: 'Sector SPDRs' }
  it('sanitizePage bounds pins to the grid and keeps one cell flipping', () => {
    expect(sanitizePage({ src, at: 2, sort: 'rs', pins: [0, 0, 8, 99, -1] }, 9)).toEqual({ src, at: 2, sort: 'rs', pins: [0, 8] })
    expect(sanitizePage({ src, pins: [0, 1, 2, 3] }, 4).pins).toEqual([0, 1, 2])
    expect(sanitizePage({ src, sort: 'bogus' }).sort).toBe('list')
    expect(sanitizePage({ src: null })).toBeNull()
  })
  it('a deck needs steps; a run needs its deck', () => {
    const decks = sanitizeDecks([{ id: 'd1', name: 'Morning', steps: [{ src, layout: '4x3', sort: 'rs' }, { src: null }] }, { id: 'd2', steps: [] }])
    expect(decks).toEqual([{ id: 'd1', name: 'Morning', steps: [{ src, layout: '4x3', sort: 'rs' }] }])
    expect(sanitizeDeckRun({ id: 'd1', step: 5, auto: 10 }, decks)).toEqual({ id: 'd1', step: 0, auto: 10 })
    expect(sanitizeDeckRun({ id: 'gone' }, decks)).toBeNull()
  })
  it('sanitizeState carries paging and decks through a reload (allow-list)', () => {
    const s = sanitizeState({ ...makeDefaultState(), layout: '3x3', page: { src, at: 1, pins: [4] }, decks: [{ id: 'd1', name: 'M', steps: [{ src, layout: '3x3' }] }], deck: { id: 'd1', step: 0 } })
    expect(s.page).toEqual({ src, at: 1, sort: 'list', pins: [4] })
    expect(s.decks).toHaveLength(1)
    expect(s.deck).toEqual({ id: 'd1', step: 0, auto: 0 })
  })
  it('a saved grid that pages carries its list and sort', () => {
    const t = gridTemplateLayout({ ...makeDefaultState(), page: { src, at: 3, sort: 'rs', pins: [] } })
    expect(t.page).toEqual({ src, sort: 'rs', pins: [] })
    expect(gridTemplateLayout(makeDefaultState()).page).toBeNull()
  })
})
