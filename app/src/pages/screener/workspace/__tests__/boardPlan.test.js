// A whole board from one sentence: where its widgets stand, and what an answer about a board already on show leaves of it.
import { describe, expect, test } from 'vitest'
import { arrange, boardFrom, boardSaid, listsOf, ontoBoard, share, wholeBoard, widgetsLeft } from '../boardPlan'
import { onNamed } from '../createPlan'
import { COLS, ROWS, cleanWidgets, overlaps } from '../boardModel'
import { COMPARE, CONTRACT, CONTRACTS, GROUPS, HEAT, MENU_TYPES, NUMBERS, PHONE_TYPES, RESULTS, SCREENS, TYPES, VOLUME, WHY } from '../widgetTypes'

const on = (widget, more = {}) => ({ widget, fields: [], measures: [], past_days: 0, changes: false, of_list: 1, ...more })
const SPEC = { filters: [{ key: 'industry', op: 'in', values: ['Biotechnology'] }], logic: null, sort: { key: 'rs_rank', dir: 'desc' }, rank: null }
const TECH = { filters: [{ key: 'sector', op: 'in', values: ['Technology'] }], logic: null, sort: null, rank: null }
const plan = (board, more = {}) => ({ kind: 'board', name: 'Biotech board', notes: [], columns: [], rows: null, from_open: false, spec: SPEC, rules: [], more: [], board, ...more })
const FIELDS = { of: key => ({ industry: { key, type: 'enum', label: 'Industry' }, market_cap: { key, type: 'range', unit: '$', label: 'Market cap' }, chg_pct_1d: { key, type: 'range', label: 'Change' }, rs_rank: { key, type: 'range', label: 'RS Rank' } }[key]) }
const has = { fields: FIELDS, meta: { filters: [] }, types: TYPES }
const at = (board, type) => board.widgets.find(w => w.type === type)
const box = w => [w.x, w.y, w.w, w.h]

describe('sharing out', () => {
  test('uses every cell, gives nobody less than they need, and says when it cannot', () => {
    expect(share(17, [{ min: 5, weight: 1 }, { min: 5, weight: 1 }, { min: 5, weight: 1 }]).reduce((a, b) => a + b)).toBe(17)
    expect(share(20, [{ min: 12, weight: 1 }, { min: 3, weight: 9 }])).toEqual([12, 8])
    expect(share(9, [{ min: 5, weight: 1 }, { min: 5, weight: 1 }])).toBeNull()
    // one over: it comes off a part that was rounded up the most, never off the one that is owed
    expect(share(10, [{ min: 1, weight: 2.6 }, { min: 1, weight: 2.6 }, { min: 1, weight: 4.8 }])).toEqual([2, 3, 5])
  })
})

describe('where they stand', () => {
  const stand = (...types) => arrange(types.map(t => (Array.isArray(t) ? { type: t[0], of: t[1] } : { type: t, of: 0 })), TYPES)
  const of = (all, type) => box(all.find(w => w.type === type))
  test('the chart is the biggest, the list beside it as on the ready-made board, the news under the list', () => {
    const all = stand(RESULTS, HEAT, 'chart', 'news')
    expect(of(all, 'chart')).toEqual([0, 0, 17, 12])
    expect(of(all, HEAT)).toEqual([0, 12, 17, 8])
    expect(of(all, RESULTS)).toEqual([17, 0, 7, 13])
    expect(of(all, 'news')).toEqual([17, 13, 7, 7])
  })
  test('a list, a chart and the reasons are the ready-made board itself', () => {
    const all = stand('chart', RESULTS, WHY)
    expect([of(all, 'chart'), of(all, RESULTS), of(all, WHY)]).toEqual([[0, 0, 17, 20], [17, 0, 7, 13], [17, 13, 7, 7]])
  })
  test('two lists stand on either side, each with its own reasons under it', () => {
    const all = stand([RESULTS, 0], [RESULTS, 1], ['chart', 0], [WHY, 1])
    const [one, two] = all.filter(w => w.type === RESULTS).sort((a, b) => a.of - b.of), why = all.find(w => w.type === WHY)
    expect([one.x, two.x + two.w]).toEqual([0, COLS])
    expect([why.x, why.y]).toEqual([two.x, two.h])
  })
  test('widgets that need the width stand in fewer to a row', () => {
    const wide = Object.fromEntries(['a', 'b', 'c', 'd'].map(t => [t, { minW: 10, minH: 4 }]))
    const all = arrange(Object.keys(wide).map(type => ({ type, of: 0 })), wide)
    expect(all.map(w => w.w >= 10)).toEqual([true, true, true, true])
    expect(new Set(all.map(w => w.y)).size).toBe(2)
  })
  test('figures are a strip across the top', () => expect(of(stand(RESULTS, NUMBERS, 'chart', GROUPS), NUMBERS)).toEqual([0, 0, 17, 4]))
  test('any two to eight of the widgets there are fill the board: nothing overlaps, nothing is too small', () => {
    let seed = 7, wrong = []
    const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    for (let i = 0; i < 4000; i++) {
      const lists = rand(4), more = Math.max(1, 1 + rand(8 - lists))
      const all = [...Array.from({ length: lists }, (_, n) => ({ type: RESULTS, of: n })), ...Array.from({ length: more }, () => ({ type: MENU_TYPES[rand(MENU_TYPES.length)], of: rand(Math.max(1, lists)) }))].filter((w, n) => n < lists || w.type !== RESULTS)
      for (const how of [{}, { tablet: true }, { wide: true }]) {
        const placed = all.length ? arrange(all, TYPES, how) : []
        const ok = placed && placed.length === all.length && placed.every((a, n) => a.x >= 0 && a.y >= 0 && a.x + a.w <= COLS && a.y + a.h <= ROWS && a.w >= TYPES[a.type].minW && a.h >= TYPES[a.type].minH && !placed.slice(n + 1).some(b => overlaps(a, b)))
        const full = placed?.reduce((t, w) => t + w.w * w.h, 0) === (all.length ? COLS * ROWS : 0)
        if (!ok || !full) wrong.push(all.map(w => w.type).join(' '))
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('the plan as a board', () => {
  test('every widget is set to what was said, on the colour of its list', () => {
    const p = wholeBoard(plan([on(HEAT, { fields: ['industry', 'market_cap', 'chg_pct_1d'] }), on('chart')], { more: [{ kind: 'screen', name: 'Tech', spec: TECH, rules: [] }] }), null)
    expect(p.board.map(w => [w.widget, w.of_list])).toEqual([[RESULTS, 1], [RESULTS, 2], [HEAT, 1], ['chart', 1]]) // each list is on it, though the plan named none
    const b = boardFrom(p, 'Biotech board', has)
    expect(b.name).toBe('Biotech board')
    expect(at(b, HEAT)).toMatchObject({ color: 'A', opts: { by: 'industry', size: 'market_cap', tint: 'chg_pct_1d' } })
    const [one, two] = b.widgets.filter(w => w.type === RESULTS).sort((x, y) => (x.color < y.color ? -1 : 1))
    expect(one).toMatchObject({ color: 'A', opts: { rows: 'line', spec: { filters: SPEC.filters, sort: SPEC.sort }, screen: { name: 'Biotech', kind: 'made' } } })
    expect(two).toMatchObject({ color: 'B', opts: { spec: { filters: TECH.filters }, screen: { name: 'Tech' } } })
    expect(cleanWidgets(b.widgets.map((w, i) => ({ ...w, id: `w-${i}` })), TYPES).map(box)).toEqual(b.widgets.map(box)) // the board takes it as it is
  })
  test('what is taken out is not on it, and a list without its widget is still what the others are about', () => {
    const p = plan([on(RESULTS), on(GROUPS), on('chart')])
    expect(widgetsLeft(p, new Set(['w0', 'f0'])).map(w => w.widget)).toEqual([GROUPS, 'chart'])
    expect(boardFrom(p, 'x', { ...has, out: new Set(['w1']) }).widgets.map(w => w.type).sort()).toEqual([RESULTS, 'chart'].sort())
    expect(boardFrom(p, 'x', { ...has, out: new Set(['w0', 'w1', 'w2']) })).toBeNull()
    expect(boardFrom(p, 'x', { ...has, out: new Set(['f0']) }).widgets.find(w => w.type === RESULTS).opts.spec).toEqual({ filters: [], sort: SPEC.sort })
  })
  test('a screen by name is that screen, until a rule of it is taken out', () => {
    const LEADERS = { id: 's-1', name: 'Leaders', kind: 'starter', spec: TECH }
    const p = wholeBoard(onNamed(plan([on('chart')], { spec: undefined, screens: ['Leaders'] }), n => (n === 'Leaders' ? LEADERS : null)), null)
    expect(listsOf(p, new Set(['w1']), 'Mine')[0]).toBe(LEADERS)
    expect(listsOf({ ...p, spec: { ...TECH, sort: SPEC.sort } }, new Set(['f0']), 'Mine')[0]).toMatchObject({ name: 'Leaders', kind: 'made' })
    expect(onNamed(plan([on('chart')], { more: [{ kind: 'screen', name: '', screens: ['Gone'], rules: [] }] }), () => null)).toMatchObject({ kind: 'cannot', say: 'There is no screen called Gone any more.' })
  })
  test('its list has a name of its own when the answer gives one, whatever the board is called', () => {
    const p = wholeBoard(plan([on('chart')], { list_name: 'Strongest biotech' }), null)
    expect(listsOf(p, new Set(), 'My mornings')[0].name).toBe('Strongest biotech')
    // said again about the list on show, it stays that list
    expect(ontoBoard({ ...p, listName: 'Strongest biotech' }, { kind: 'board', from_open: true, spec: TECH, list_name: 'Tech', board: p.board, more: [] }).listName).toBe('Strongest biotech')
  })
  test('two screens compared on it are the two lists of the board', () => {
    const b = boardFrom(wholeBoard(plan([on(COMPARE)], { more: [{ kind: 'screen', name: 'Tech', spec: TECH, rules: [] }] }), null), 'x', has)
    expect(at(b, COMPARE).opts.with).toMatchObject({ name: 'Tech', spec: { filters: TECH.filters } })
  })
  test('about options: the first of their lists is the tall column at the left, a stock that was named is on a colour of its own', () => {
    const p = plan([on(VOLUME, { options: { floor: 10000 } }), on('chart'), on(CONTRACTS, { stock: 'NVDA', options: { of: 'stock', set: 'near_the_money', junk: 1 } }), on(CONTRACT, { stock: 'NVDA' })], { spec: undefined })
    const whole = wholeBoard(p, null)
    expect(whole.board.map(w => w.widget)).toEqual([VOLUME, 'chart', CONTRACTS, CONTRACT]) // no Results widget: nothing on it reads a list
    const b = boardFrom(whole, 'NVDA options', has), color = at(b, CONTRACTS).color
    expect(box(at(b, VOLUME))).toEqual([0, 0, 9, ROWS])
    expect([at(b, VOLUME).opts, at(b, CONTRACTS).opts]).toEqual([{ floor: 10000 }, { of: 'stock', set: 'near_the_money' }])
    expect(at(b, CONTRACT).color).toBe(color)
    expect(at(b, VOLUME).color).not.toBe(color)
    expect(b.stocks).toEqual({ [color]: 'NVDA' })
    expect(cleanWidgets(b.widgets.map((w, i) => ({ ...w, id: `w-${i}` })), TYPES).map(box)).toEqual(b.widgets.map(box))
  })
  test('options of the stocks on a list bring that list', () => {
    const p = wholeBoard(plan([on(CONTRACTS, { options: { of: 'list' } }), on('chart')]), null)
    expect(p.board.map(w => w.widget)).toEqual([RESULTS, CONTRACTS, 'chart'])
  })
  test('about the open list, it takes that list, under its name', () => {
    const open = { name: 'My leaders', spec: { ...TECH, view: 'x' }, item: null }
    const p = wholeBoard(plan([on(GROUPS)], { spec: undefined, from_open: true }), open)
    expect(p.spec).toEqual(TECH)
    expect(listsOf(p, new Set(), 'Whatever')[0].name).toBe('My leaders')
    expect(wholeBoard(plan([on('news'), on('chart')], { spec: undefined }), open)).not.toHaveProperty('spec.filters') // nothing on it reads a list
  })
  test('on a phone it is one strip, the lists first, with what a phone can draw', () => {
    const b = boardFrom(plan([on('chart'), on(GROUPS), on(RESULTS), on(SCREENS)]), 'x', { ...has, types: PHONE_TYPES, tier: 'phone' })
    expect(b.widgets.map(w => [w.type, w.y, w.w, w.h])).toEqual([[RESULTS, 0, 24, 1], [GROUPS, 1, 24, 1], [SCREENS, 2, 24, 1]])
  })
})

describe('a change to the plan on show', () => {
  const shown = { ...plan([on(RESULTS), on('chart')], { more: [{ kind: 'screen', name: 'Tech', spec: TECH, rules: [] }] }), listName: 'Biotech', columns: ['price'] }
  test('is sent with the plan: its widgets, and the rules of its other lists', () => {
    expect(boardSaid(shown, 'My biotech')).toEqual({ name: 'My biotech', widgets: [on(RESULTS), on('chart')], more: [{ name: 'Tech', ...TECH }] })
  })
  test('a board that says nothing about its list keeps it; one that narrows it keeps its name', () => {
    const news = { kind: 'board', name: 'Biotech board', from_open: true, board: [on(RESULTS), on('chart'), on('news')], more: [], notes: [] }
    expect(ontoBoard(shown, news)).toMatchObject({ spec: SPEC, listName: 'Biotech', columns: ['price'], board: news.board })
    expect(ontoBoard(shown, { ...news, spec: TECH, columns: [] })).toMatchObject({ spec: TECH, listName: 'Biotech' })
    expect(ontoBoard(shown, { ...news, from_open: false, spec: TECH }).listName).toBeUndefined()
  })
  test('one widget, a narrower list or more columns go onto the same board', () => {
    expect(ontoBoard(shown, { kind: 'widget', widget: HEAT, fields: ['industry'], notes: [] }).board.at(-1)).toEqual(on(HEAT, { fields: ['industry'] }))
    expect(ontoBoard(shown, { kind: 'screen', from_open: true, spec: TECH, rules: [], columns: [], notes: ['n'] })).toMatchObject({ kind: 'board', board: shown.board, spec: TECH, columns: ['price'], notes: ['n'] })
    expect(ontoBoard(shown, { kind: 'columns', columns: ['rs_rank'], rows: null })).toMatchObject({ columns: ['price', 'rs_rank'], rows: 'table', spec: SPEC })
    expect(ontoBoard(shown, { kind: 'screen', from_open: false, spec: TECH })).toBeNull() // another list altogether
  })
})
