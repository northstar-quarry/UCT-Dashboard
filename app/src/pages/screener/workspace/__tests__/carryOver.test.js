import { describe, it, expect } from 'vitest'
import { carryOver } from '../carryOver'
import { PRESETS, TABLET_PRESETS } from '../presets'
import { TYPES, RESULTS, WHY, SCREENS } from '../widgetTypes'
import * as old from '../../focus/board/boardModel'

const CTX = { presets: PRESETS, types: TYPES }
const run = (board, chart = null, ctx = CTX) => carryOver({ board, chart }, ctx)
const boxes = ws => ws.map(({ type, x, y, w, h }) => ({ type, x, y, w, h }))
const TYPE = { results: RESULTS, details: WHY, screens: SCREENS, chart: 'chart', news: 'news' }
const asNew = ws => ws.map(({ type, x, y, w, h }) => ({ type: TYPE[type], x, y, w, h }))
const open = s => s.boards.find(b => b.id === s.boardId)
const TALLER = b => (b.type === RESULTS ? { ...b, h: 13 } : b.type === WHY ? { ...b, y: 13, h: 7 } : b)

describe('a member who had the scan board', () => {
  it.each(old.PRESETS.map(p => [p.id, p]))('on the untouched %s preset opens on the same page', (id, p) => {
    const b = open(run(old.serialize(old.pickLayout(old.sanitize(null), id))))
    expect(b).toMatchObject({ name: p.name, preset: id, changed: false })
    // the same arrangement, except that "Board" has given its list one more row since (presets.js, 2026-12-24)
    const now = id === 'board' ? asNew(p.widgets).map(TALLER) : asNew(p.widgets)
    expect(boxes(b.widgets)).toEqual(now)
    // the new preset of that id is that arrangement too, so "back to preset" goes where they were
    expect(boxes(PRESETS.find(q => q.id === id).widgets)).toEqual(now)
  })
  it('keeps every saved layout by name, and opens on the one they were on', () => {
    let s = old.saveMine(old.pickLayout(old.sanitize(null), 'three'), 'Swing', 'm-1')
    s = old.saveMine(old.pickLayout(s, 'list'), 'Day', 'm-2')
    s = old.pickLayout(s, 'm-1')
    const out = run(old.serialize(s))
    expect(out.boards.map(b => b.name)).toEqual(['Swing', 'Day'])
    expect(open(out).name).toBe('Swing')
    expect(boxes(open(out).widgets)).toEqual(asNew(old.PRESETS[1].widgets))
  })
  it('keeps an arrangement they never saved beside the layout it came from', () => {
    let s = old.saveMine(old.sanitize(null), 'Swing', 'm-1')
    s = old.removeWidget(s, 'details')
    const out = run(old.serialize(s))
    expect(out.boards.map(b => b.name)).toEqual(['Swing', 'Swing (2)'])
    expect(open(out).widgets).toHaveLength(2)
    expect(out.boards[1].widgets).toHaveLength(3)
  })
  it('puts the switches and the row style on the Results widget they changed', () => {
    let s = old.setRows(old.sanitize(null), 'cards')
    s = old.setOption(old.setOption(s, 'logos', true), 'spark', true)
    const r = open(run(old.serialize(s))).widgets.find(w => w.type === RESULTS)
    expect(r.opts).toEqual({ rows: 'cards', logos: true, spark: true })
  })
  it('brings a tablet its own layouts', () => {
    const s = old.pickLayout(old.sanitize(null, 'tablet'), 'stack')
    const b = open(run(old.serialize(s), null, { ...CTX, presets: TABLET_PRESETS, tier: 'tablet' }))
    expect(b.preset).toBe('stack')
    expect(boxes(b.widgets)).toEqual(asNew(old.TABLET_PRESETS[1].widgets))
  })
})

describe('the chart and the news widget', () => {
  const chart = JSON.stringify({ opts: { tf: '60', settings: { bg: '#000' } }, news: { filter: 'high' }, extras: [] })
  it('keep their own setup, and never a copy of the main chart settings', () => {
    const out = run(old.serialize(old.pickLayout(old.sanitize(null), 'three')), chart)
    expect(open(out).widgets.find(w => w.type === 'chart').opts).toEqual({ tf: '60' })
    expect(open(out).widgets.find(w => w.type === 'news').opts).toEqual({ filter: 'high' })
  })
  it('are carried for a member who never had a scan board', () => {
    const out = run(null, chart)
    expect(out.boards.map(b => b.preset)).toEqual(['board', 'compare'])
    for (const b of out.boards) for (const w of b.widgets.filter(x => x.type === 'chart')) expect(w.opts.tf).toBe('60')
  })
})

it.each([null, '', '{', '7', '[]', '{"mine":"x"}'])('opens a usable board whatever was stored: %s', raw => {
  const out = run(raw, raw)
  expect(open(out).widgets.length).toBeGreaterThan(1)
})
