// A plan as the Create panel shows it: a line for each part, and the screen without the parts taken out.
import { describe, expect, test } from 'vitest'
import { aboutPlan, afterCut, leftOf, listOptions, onList, onNamed, openScreen, planParts, planSpec, screenItem, shownSo } from '../createPlan'

const meta = { filters: [
  { key: 'rs_rank', label: 'RS Rank', type: 'range', column: 'rs_rank', presets: [{ label: 'Any' }] },
  { key: 'market_cap', label: 'Market Cap', type: 'range', column: 'market_cap', presets: [] },
  { key: 'sector', label: 'Sector', type: 'enum', column: 'sector', presets: [{ label: 'Technology', value: 'Technology', op: 'eq' }] }] }
const LOGIC = { all: [{ key: 'price', op: 'gt', min: 5 }, { any: [{ key: 'rs_rank', op: 'gte', min: 90 }, { key: 'price', op: 'lt', max: 9 }] }] }
const plan = {
  kind: 'screen', name: 'Mine', columns: ['short_ratio', 'gone'], lists: ['Swing Ideas'],
  rules: [{ text: 'NOT: Price is above 5', sub: [] }, { text: 'Any of the following:', sub: ['RS Rank is at least 90', 'Price is below 9'] }],
  spec: {
    filters: [{ key: 'sector', op: 'in', values: ['Technology'] }, { key: 'list', op: 'in', value: 'wl:7' }, { key: 'universe', op: 'eq', value: 'uct' },
      { key: 'tickers', op: 'in', values: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] }, { key: 'scan', op: 'in', value: 'abc' }],
    logic: LOGIC, sort: { key: 'market_cap', dir: 'asc' }, rank: null } }

test('every part of the plan is one line in words', () => {
  expect(planParts(plan, meta).map(p => p.text)).toEqual(['Sector: Technology', 'On your list Swing Ideas', 'Liquid stocks only (the UCT Universe)',
    'Only A, B, C, D, E, F, G and 3 more', 'Passes your scan', 'Not: Price is above 5', 'Any of the following:', 'Ordered by Market Cap, lowest first'])
  expect(planParts(plan, meta)[6].sub).toHaveLength(2)
})
test('a ranking says how many and by what, and stands for the order', () => {
  const spec = { filters: [], sort: { key: 'price', dir: 'desc' }, rank: { criteria: [{ key: 'market_cap' }, { key: 'sector' }], top_n: 20 } }
  expect(planParts({ spec }, meta).map(p => p.text)).toEqual(['The top 20 by Market Cap and Sector'])
  expect(planParts({ spec: { ...spec, rank: { criteria: [{ key: 'market_cap' }] } } }, meta)[0].text).toBe('Ranked by Market Cap')
})

describe('taking a part out', () => {
  const ids = Object.fromEntries(planParts(plan, meta).map(p => [p.text, p.id]))
  test('takes out that part only', () => {
    const left = planSpec(plan, new Set([ids['Sector: Technology'], ids['Not: Price is above 5']]))
    expect(left.filters.map(f => f.key)).toEqual(['list', 'universe', 'tickers', 'scan'])
    expect(left.logic).toEqual({ all: [LOGIC.all[1]] })
    expect(left.sort).toEqual({ key: 'market_cap', dir: 'asc' })
    expect(planSpec(plan)).toEqual({ filters: plan.spec.filters, logic: LOGIC, sort: plan.spec.sort })
  })
  test('all of them leaves no screen', () => {
    expect(planSpec(plan, new Set(planParts(plan, meta).map(p => p.id)))).toBeNull()
  })
  test('a group that is the whole logic goes as one', () => {
    const one = { spec: { filters: [{ key: 'price', op: 'gt', min: 1 }], logic: LOGIC.all[1] }, rules: [plan.rules[1]] }
    expect(planSpec(one).logic).toEqual(LOGIC.all[1])
    expect(planSpec(one, new Set(['l0']))).toEqual({ filters: one.spec.filters })
  })
})

test('a plan becomes a widget: its columns only when a table was asked for', () => {
  const spec = { filters: [] }
  expect(listOptions(plan, { ...screenItem('Mine'), spec })).toEqual({ spec, screen: { id: 'made-Mine', name: 'Mine', kind: 'made', spec } })
  const table = listOptions(plan, { ...screenItem('Mine'), spec }, { rows: 'table' })
  expect([table.rows, table.cols, table.spec.columns]).toEqual(['table', ['short_ratio'], ['short_ratio']])
})
test('as charts, and on a past day, where nothing is only part of it', () => {
  const spec = planSpec(plan), item = { ...screenItem('Mine'), spec }
  expect(listOptions(plan, item, { rows: 'charts', day: '2026-12-01' })).toEqual({ spec, screen: item, rows: 'charts', asOf: '2026-12-01' })
  expect(listOptions(plan, item, { rows: 'list' })).toEqual({ spec, screen: item }) // what a new list is anyway
  expect(listOptions({ ...plan, only: [{ key: 'sector', op: 'in', values: ['Technology'] }] }, item, { day: '2026-12-01' }, meta)).not.toHaveProperty('part')
})
test('a plan on show, shown another way, is that plan without the parts taken out of it', () => {
  const left = leftOf(plan, new Set(['f0', 'l0']))
  expect(left.spec).toEqual({ filters: plan.spec.filters.slice(1), logic: { all: [LOGIC.all[1]] }, sort: plan.spec.sort, rank: plan.spec.rank })
  expect(left.rules).toEqual([plan.rules[1]])
  expect(leftOf({ ...plan, item: { name: 'X' } }, new Set(['f0'])).item).toBeUndefined()
  expect(leftOf({ ...plan, item: { name: 'X' } }, new Set()).item).toEqual({ name: 'X' })
  expect(shownSo(left, { columns: ['price', 'short_ratio'], rows: null, day: null, notes: ['n'] })).toEqual({ ...left, columns: ['short_ratio', 'price'], rows: 'table', day: undefined, notes: ['n'] })
  expect(shownSo({ ...left, rows: 'table' }, { columns: [], rows: 'charts', day: '2026-12-01' })).toMatchObject({ columns: ['short_ratio'], rows: 'charts', day: '2026-12-01' })
  expect(shownSo({ ...left, rows: 'charts', day: '2026-12-01' }, { columns: [], rows: null, day: null })).toMatchObject({ rows: 'charts', day: '2026-12-01' })
})
test('the open screen as the server reads it', () => {
  expect(openScreen('X', { filters: [{ key: 'price' }] }, ['price', 'gone'])).toEqual({ name: 'X', filters: [{ key: 'price' }], logic: null, sort: null, rank: null, columns: ['price'] })
  expect(openScreen('X', null)).toBeNull()
})

describe('a plan about screens by name', () => {
  const GAPS = { id: 'gaps', name: 'Gap Movers', kind: 'starter', spec: { view: 'momentum', filters: [{ key: 'gap_pct', op: 'gte', min: 8 }, { key: 'price', op: 'gte', min: 3 }],
    logic: { any: [{ key: 'rvol_live', op: 'gte', min: 3 }] }, sort: { key: 'gap_pct', dir: 'desc' } } }
  const TIGHT = { id: 7, name: 'Tight', kind: 'saved', spec: { filters: [{ key: 'adr_pct', op: 'lte', max: 3 }] } }
  const find = name => [GAPS, TIGHT].find(s => s.name === name)
  const said = (over = {}) => ({ kind: 'screen', name: 'Tech gaps', screens: ['Gap Movers'], rules: [], columns: [], spec: { filters: [], logic: null, sort: null, rank: null }, ...over })

  test('with nothing added it is that screen, opened as itself', () => {
    const p = onNamed(said(), find), spec = planSpec(p)
    expect([p.item, p.name]).toEqual([GAPS, 'Gap Movers'])
    expect(aboutPlan(p, spec, 'x')).toBe(GAPS)
    expect(listOptions(p, aboutPlan(p, spec, 'x'))).toEqual({ spec: GAPS.spec, screen: GAPS })
    // A part taken out of it makes it another screen.
    const less = aboutPlan(p, planSpec(p, new Set(['f1'])), 'Mine', new Set(['f1']))
    expect([less.kind, less.name, less.spec.filters]).toEqual(['made', 'Mine', [GAPS.spec.filters[0]]])
  })
  test('what is added joins its rules, and wins where both have a rule for a field', () => {
    const p = onNamed(said({ spec: { filters: [{ key: 'sector', op: 'in', values: ['Technology'] }, { key: 'price', op: 'gte', min: 10 }], logic: null, sort: null, rank: null } }), find)
    expect(p.item).toBeUndefined()
    expect(p.spec).toEqual({ filters: [GAPS.spec.filters[0], { key: 'sector', op: 'in', values: ['Technology'] }, { key: 'price', op: 'gte', min: 10 }],
      logic: GAPS.spec.logic, sort: GAPS.spec.sort, rank: null })
    expect(planParts(p, meta).map(x => x.text)).toContain('A rule of Gap Movers')
  })
  test('a limit on one side leaves the other side of the screen\'s own', () => {
    const price = (own, added) => { const s = { ...TIGHT, spec: { filters: [{ key: 'price', ...own }] } }; return onNamed(said({ screens: ['Tight'], spec: { filters: [{ key: 'price', ...added }], logic: null } }), () => s).spec }
    const one = spec => ({ filters: [{ key: 'price', ...spec }], logic: null })
    expect(price({ op: 'gte', min: 5 }, { op: 'lte', max: 20 })).toMatchObject(one({ op: 'between', min: 5, max: 20 }))
    expect(price({ op: 'between', min: 5, max: 50 }, { op: 'gte', min: 10 })).toMatchObject(one({ op: 'between', min: 10, max: 50 }))
    expect(price({ op: 'gte', min: 10 }, { op: 'gte', min: 5 })).toMatchObject(one({ op: 'gte', min: 5 })) // said out loud, so it wins
    expect(price({ op: 'gte', min: 10 }, { op: 'lt', max: 5 })).toMatchObject(one({ op: 'lt', max: 5 })) // both could never hold
    expect(price({ op: 'gte', min: 5 }, { op: 'between', min: 1, max: 2 })).toMatchObject(one({ op: 'between', min: 1, max: 2 }))
    // one rule cannot say "under 20 but not 20, from 5", so there are two
    const two = price({ op: 'gte', min: 5 }, { op: 'lt', max: 20 })
    expect(two).toMatchObject({ filters: [{ key: 'price', op: 'lt', max: 20 }], logic: { all: [{ key: 'price', op: 'gte', min: 5 }] } })
    expect(planParts({ spec: two, rules: [{ text: null }] }, meta).map(p => p.text).join('; ')).toMatch(/20.*; .*5/)
  })
  test('groups of rules from both must all hold; one side alone is not wrapped', () => {
    const more = { any: [{ key: 'price', op: 'lt', max: 9 }] }
    const p = onNamed(said({ rules: [{ text: 'Price is below 9', sub: [] }], spec: { filters: [], logic: more, sort: null, rank: null } }), find)
    expect(p.spec.logic).toEqual({ all: [GAPS.spec.logic, more] })
    expect(planParts(p, meta).filter(x => x.id[0] === 'l').map(x => x.text)).toEqual(['A rule of Gap Movers', 'Price is below 9'])
  })
  test('a ranking of its own replaces the order', () => {
    const rank = { criteria: [{ key: 'market_cap' }], top_n: 20 }
    expect(onNamed(said({ spec: { filters: [], logic: null, sort: null, rank } }), find).spec).toMatchObject({ sort: null, rank })
  })
  describe('a screen that keeps its best few', () => {
    const RANK = { criteria: [{ key: 'rs_rank', weight: 1 }], top_n: 50 }
    const BEST = { id: 'uct50', name: 'UCT 50', kind: 'starter', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], logic: null, sort: null, rank: RANK } }
    const TECH = { key: 'sector', op: 'in', values: ['Technology'] }
    const add = (spec, over) => onNamed(said({ screens: ['UCT 50'], spec: { filters: [], logic: null, sort: null, rank: null, ...spec }, ...over }), () => BEST)
    test('"UCT 50 by market cap" is those fifty in that order', () => {
      const p = add({ sort: { key: 'market_cap', dir: 'desc' } })
      expect(planSpec(p)).toEqual({ filters: BEST.spec.filters, rank: RANK, sort: { key: 'market_cap', dir: 'desc', in_rank: true } })
      expect(planParts(p, meta).map(x => x.text)).toEqual([expect.stringMatching(/^price/i), 'The top 50 by RS Rank', expect.stringMatching(/^Ordered by market cap, highest first$/i)])
      expect(planSpec(p, new Set(['sort']))).toEqual({ filters: BEST.spec.filters, rank: RANK })
      expect(planSpec(p, new Set(['rank']))).toEqual({ filters: BEST.spec.filters, sort: { key: 'market_cap', dir: 'desc' } }) // every stock, in that order
    })
    test('"UCT 50, but only tech" is the technology stocks of those fifty', () => {
      const p = add({ filters: [TECH, { key: 'price', op: 'lte', max: 20 }] })
      expect(planSpec(p)).toEqual({ filters: BEST.spec.filters, rank: RANK }) // picked as it always is
      expect(p.only).toEqual([TECH, { key: 'price', op: 'lte', max: 20 }])
      expect(planParts(p, meta).map(x => x.text)).toEqual([expect.stringMatching(/^price/i), 'The top 50 by RS Rank', 'Of those, only Sector: Technology', expect.stringMatching(/^Of those, only price/i)])
      expect(aboutPlan(p, planSpec(p), 'x')).toBe(BEST)
      expect(listOptions(p, BEST, {}, meta)).toMatchObject({ screen: BEST, part: { text: expect.stringContaining('Sector: Technology'), filters: p.only } })
    })
    test('one of those can be taken out; the screen is still that screen', () => {
      const p = add({ filters: [TECH] }), out = new Set(['o0'])
      expect(aboutPlan(p, planSpec(p, out), 'x', out)).toBe(BEST)
      expect(listOptions(p, BEST, {}, meta, out)).not.toHaveProperty('part')
      expect(aboutPlan(p, planSpec(p, new Set(['rank'])), 'Mine', new Set(['rank'])).kind).toBe('made')
    })
    test('where that cannot be said it says what it does instead', () => {
      expect(add({ logic: { any: [TECH, { key: 'price', op: 'lt', max: 9 }] } }).notes).toEqual(['Picks the best 50 again from the stocks that pass, so some may not be in UCT 50.'])
      expect(add({ rank: { criteria: [{ key: 'market_cap' }], top_n: 10 } }).notes).toEqual(['Ranks every stock that passes the rules of UCT 50, not only the 50 on it.'])
      const w = add({ filters: [TECH] }, { kind: 'widget', widget: 'screenGroups', notes: ['One.'] })
      expect([w.only, w.notes]).toEqual([undefined, ['One.', 'Picks the best 50 again from the stocks that pass, so some may not be in UCT 50.']])
    })
    test('the same for the open list, whatever the server gives back unchanged', () => {
      const open = { name: 'UCT 50', ...BEST.spec }
      const change = (spec, had) => afterCut({ kind: 'screen', from_open: true, notes: [], rules: [], spec: { ...BEST.spec, ...spec } }, open, had)
      const same = { key: 'price', op: 'gte', min: 5, max: null }
      const p = change({ filters: [TECH, same], rank: { criteria: [{ key: 'rs_rank', weight: 1, ascending: false }], top_n: 50 } })
      expect([p.only, p.spec, p.notes]).toEqual([[TECH], BEST.spec, []])
      expect(change({ filters: [{ key: 'price', op: 'gte', min: 20 }] }).only).toEqual([{ key: 'price', op: 'gte', min: 20 }]) // tighter
      // What was already picked out of it stays, unless the new rule is about the same thing.
      const LOW = { key: 'market_cap', op: 'lte', max: 9 }
      expect(change({ filters: [TECH, same] }, [LOW, { key: 'sector', op: 'in', values: ['Energy'] }]).only).toEqual([LOW, TECH])
      // A change to the screen itself is one.
      for (const spec of [{ filters: [TECH] }, { filters: [{ key: 'price', op: 'gte', min: 1 }] }]) {
        const q = change(spec)
        expect([q.only, q.spec.filters, q.notes]).toEqual([undefined, spec.filters, ['Picks the best 50 again from the stocks that pass, so some may not be on the list now.']])
      }
      expect(change({ filters: [same], rank: { ...RANK, top_n: 10 } })).toMatchObject({ spec: { rank: { top_n: 10 } }, notes: [] })
      expect(afterCut({ kind: 'screen', from_open: true, spec: { filters: [TECH] } }, { filters: [] })).toEqual({ kind: 'screen', from_open: true, spec: { filters: [TECH] } })
    })
  })
  test('a screen that is gone is said by name', () => {
    expect(onNamed(said({ screens: ['Old one'] }), find)).toMatchObject({ kind: 'cannot', say: 'There is no screen called Old one any more.' })
  })
  test('a widget about the list in use follows that list', () => {
    const w = onNamed({ kind: 'widget', widget: 'screenGroups', screens: ['Gap Movers'], spec: null }, find)
    expect(onList(w, 'Gap Movers')).toMatchObject({ item: null, spec: null })
    expect(onList(w, 'Tight')).toBe(w)
    const two = onNamed({ kind: 'widget', widget: 'screenCompare', screens: ['Gap Movers', 'Tight'] }, find)
    expect(onList(two, 'Gap Movers')).toMatchObject({ named: [TIGHT], item: TIGHT })
    expect(onList(two, 'Other').named).toEqual([GAPS, TIGHT])
  })
})
