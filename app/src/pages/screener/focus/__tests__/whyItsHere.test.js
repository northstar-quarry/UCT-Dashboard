import { expect, test } from 'vitest'
import { whyItsHere, whyColumns, checkColumns } from '../whyItsHere'

const meta = [
  { key: 'rs_rank', label: 'RS Rank', type: 'range', unit: null, presets: [] },
  { key: 'price', label: 'Price', type: 'range', unit: '$', presets: [] },
  { key: 'above_50sma', label: 'Above 50 SMA', type: 'bool', presets: [] },
  { key: 'sector', label: 'Sector', type: 'enum', presets: [] },
  { key: 'base_structure', label: 'Structure', type: 'enum', presets: [] },
]
const row = { ticker: 'MU', rs_rank: 94, price: 956.12, above_50sma: 1, sector: 'Technology' }

test('checkable thresholds become checks with the row value', () => {
  const { items } = whyItsHere({ filters: { rs_rank: { op: 'gte', min: 80 } }, metaFilters: meta, row })
  expect(items).toEqual([{ kind: 'check', label: 'RS Rank ≥ 80', value: '94' }])
})
test('money values are formatted', () => {
  const { items } = whyItsHere({ filters: { price: { op: 'gte', min: 10 } }, metaFilters: meta, row })
  expect(items[0]).toEqual({ kind: 'check', label: 'Price ≥ $10', value: '$956.12' })
})
test('bool reads Yes', () => {
  const { items } = whyItsHere({ filters: { above_50sma: { op: 'eq', value: 1 } }, metaFilters: meta, row })
  expect(items[0]).toEqual({ kind: 'check', label: 'Above 50-day avg', value: 'Yes' })
})
test('universe is a pool, not a check', () => {
  const { items } = whyItsHere({ filters: { universe: { op: 'eq', value: 'uct', label: 'UCT Universe' } }, metaFilters: meta, row })
  expect(items).toEqual([{ kind: 'pool', label: 'In UCT Universe' }])
})
test('a list pool uses its label', () => {
  const { items } = whyItsHere({ filters: { list: { op: 'in', value: 'wl:3', label: 'Semis' } }, metaFilters: meta, row })
  expect(items).toEqual([{ kind: 'pool', label: 'In Semis' }])
})
test('scan join is a note', () => {
  const { items } = whyItsHere({ filters: { scan: { op: 'in', value: 'abc', label: 'Pocket pivots' } }, metaFilters: meta, row })
  expect(items).toEqual([{ kind: 'note', label: 'In My Scan Pocket pivots' }])
})
test('logic tree is a note not a check', () => {
  const { items } = whyItsHere({ filters: {}, logic: { any: [{ key: 'rs_rank', op: 'gte', min: 90 }] }, metaFilters: meta, row })
  expect(items).toEqual([{ kind: 'note', label: "Matches the screen's custom criteria" }])
})
test('rank is a note', () => {
  const { items } = whyItsHere({ filters: {}, rank: { criteria: [{ key: 'uct_composite' }], top_n: 50 }, metaFilters: [...meta, { key: 'uct_composite', label: 'UCT Composite', type: 'range', presets: [] }], row })
  expect(items).toEqual([{ kind: 'note', label: 'In the top 50 by UCT Composite' }])
  // Several columns are the screen's weights, whoever wrote them; with no cap it is only an order.
  const said = rank => whyItsHere({ filters: {}, rank, metaFilters: meta, row }).items[0].label
  expect(said({ criteria: [{ key: 'uct_composite' }, { key: 'rs_rank' }], top_n: 20 })).toBe("In the top 20 by the screen's weights")
  expect(said({ criteria: [{ key: 'rs_rank' }] })).toBe('Ranked by RS Rank')
  // with the row's own number it is ticked; the page asks for that number, and only for a single one
  const one = { criteria: [{ key: 'rs_rank' }], top_n: 50 }
  expect(whyItsHere({ filters: {}, rank: one, metaFilters: meta, row: { rs_rank: 97 } }).items[0]).toEqual({ kind: 'check', label: 'In the top 50 by RS Rank', value: '97' })
  expect(whyColumns({}, one)).toEqual(['rs_rank'])
  expect(whyColumns({}, { ...one, criteria: [...one.criteria, { key: 'adr_pct' }] })).toEqual([])
  expect(said({ criteria: [{ key: 'gone_col' }] })).toBe("Ranked by the screen's weights") // never a stored code
})
test('the volume rule of the ready-made screens is ticked with the number that met it', () => {
  const m = 1.5, rule = { any: [{ key: 'rvol_live', op: 'gte', min: m }, { all: [{ none: [{ key: 'rvol_live', op: 'gte', min: 0 }] }, { key: 'vol_ratio', op: 'gte', min: m }] }] }
  const said = (r, logic = rule) => whyItsHere({ filters: {}, logic, metaFilters: meta, row: r }).items[0]
  expect(said({ rvol_live: 2.31, vol_ratio: 0.4 })).toEqual({ kind: 'check', label: 'Volume 1.5×+ its usual', value: '2.3×' })
  expect(said({ rvol_live: null, vol_ratio: 1.8 })).toEqual({ kind: 'check', label: 'Volume 1.5×+ its usual', value: '1.8×' })
  // the live pace leads while there is one, and a number under the rule is never ticked
  expect(said({ rvol_live: 1.1, vol_ratio: 3 })).toEqual({ kind: 'note', label: 'Volume 1.5×+ its usual' })
  expect(said({})).toEqual({ kind: 'note', label: 'Volume 1.5×+ its usual' })
  // two different multiples are not that rule
  const other = structuredClone(rule); other.any[1].all[1].min = 3
  expect(said({ rvol_live: 2, vol_ratio: 3 }, other).label).toBe("Matches the screen's custom criteria")
})
test('a rule the row proves is ticked: the pattern the screen is about, and one column against another', () => {
  const defs = [{ key: 'base_structure', label: 'Base Structure', type: 'enum', presets: [{ label: 'Flat Base', op: 'contains', value: ',flat-base,' }] },
    { key: 'adr_pct_1w', label: 'ADR (1w)', type: 'range', unit: '%', presets: [] }, { key: 'adr_pct', label: 'ADR', type: 'range', unit: '%', presets: [] }]
  const one = (filters, r) => whyItsHere({ filters, metaFilters: defs, row: r }).items[0]
  const flat = { base_structure: { op: 'contains', value: ',flat-base,' } }
  expect(one(flat, { base_matches: ',vcp,flat-base,' })).toMatchObject({ kind: 'check', label: 'Has a Flat Base' })
  expect(one(flat, { base_matches: ',vcp,' }).kind).toBe('note')
  expect(one(flat, {}).kind).toBe('note')
  const quiet = { adr_pct_1w: { op: 'lt_col', other: 'adr_pct' } }
  expect(one(quiet, { adr_pct_1w: 2.1, adr_pct: 3.4 })).toEqual({ kind: 'check', label: 'Avg daily range (5-day) below avg daily range', value: '2.1% vs 3.4%' })
  expect(one(quiet, { adr_pct_1w: 3.4, adr_pct: 3.4 }).kind).toBe('note')
  expect(one(quiet, { adr_pct_1w: 2.1 }).kind).toBe('note')
  // a sentence that is not about the two numbers is ticked without them
  const through = one({ chg_pct_1d: { op: 'gte_col', other: 'base_pivot_dist_pct' } }, { chg_pct_1d: 3, base_pivot_dist_pct: 1.2 })
  expect(through).toEqual({ kind: 'check', label: 'Closed at or under the buy point the day before' })
  // the page asks for what proves them; "Why isn't a stock here?" judges the plain comparisons only
  expect(whyColumns({ ...flat, ...quiet })).toEqual(['base_matches', 'adr_pct_1w', 'adr_pct'])
  expect(checkColumns({ ...flat, ...quiet, adr_pct: { op: 'gte', min: 2 } })).toEqual(['adr_pct'])
})
test('structure contains is a note, never a check', () => {
  const { items } = whyItsHere({ filters: { base_structure: { op: 'contains', value: 'flat-base' } }, metaFilters: meta, row })
  expect(items[0].kind).toBe('note')
})
test('a column comparison op is a note', () => {
  const { items } = whyItsHere({ filters: { price: { op: 'gt_col', value: 'ema20' } }, metaFilters: meta, row })
  expect(items[0].kind).toBe('note')
})
test('missing row value is a note, not a check', () => {
  const { items } = whyItsHere({ filters: { rs_rank: { op: 'gte', min: 80 } }, metaFilters: meta, row: { ticker: 'X' } })
  expect(items[0]).toEqual({ kind: 'note', label: 'RS Rank ≥ 80', value: '—' })
})
test('null and NaN row values are notes with a dash', () => {
  const nul = whyItsHere({ filters: { rs_rank: { op: 'gte', min: 80 } }, metaFilters: meta, row: { rs_rank: null } })
  const nan = whyItsHere({ filters: { rs_rank: { op: 'gte', min: 80 } }, metaFilters: meta, row: { rs_rank: NaN } })
  expect(nul.items[0]).toEqual({ kind: 'note', label: 'RS Rank ≥ 80', value: '—' })
  expect(nan.items[0]).toEqual({ kind: 'note', label: 'RS Rank ≥ 80', value: '—' })
})
test('a bool requiring false reads Not, with the row state', () => {
  const { items } = whyItsHere({ filters: { above_50sma: { op: 'eq', value: 0 } }, metaFilters: meta, row })
  expect(items[0]).toEqual({ kind: 'check', label: 'Not above 50-day avg', value: 'Yes' })
})
test('bool row strings 0 and false read No, true reads Yes', () => {
  const f = { above_50sma: { op: 'eq', value: 1 } }
  expect(whyItsHere({ filters: f, metaFilters: meta, row: { above_50sma: '0' } }).items[0].value).toBe('No')
  expect(whyItsHere({ filters: f, metaFilters: meta, row: { above_50sma: 'false' } }).items[0].value).toBe('No')
  expect(whyItsHere({ filters: f, metaFilters: meta, row: { above_50sma: 'true' } }).items[0].value).toBe('Yes')
})
test('large money values compact to K, M and B with one decimal', () => {
  const v = p => whyItsHere({ filters: { price: { op: 'gte', min: 1 } }, metaFilters: meta, row: { price: p } }).items[0].value
  expect(v(5000000)).toBe('$5M')
  expect(v(1234567)).toBe('$1.2M')
  expect(v(12500)).toBe('$12.5K')
  expect(v(3200000000)).toBe('$3.2B')
})
test('values under 10000 are never compacted', () => {
  const v = (key, n) => whyItsHere({ filters: { [key]: { op: 'gte', min: 1 } }, metaFilters: meta, row: { [key]: n } }).items[0].value
  expect(v('price', 4500)).toBe('$4500')
  expect(v('price', 1234)).toBe('$1234')
  expect(v('rs_rank', 1234)).toBe('1234')
})
test('compaction picks the unit after rounding and keeps the sign', () => {
  const v = n => whyItsHere({ filters: { rs_rank: { op: 'gte', min: 1 } }, metaFilters: meta, row: { rs_rank: n } }).items[0].value
  expect(v(999999)).toBe('1M')
  expect(v(-2500000)).toBe('-2.5M')
})
test('an in-list label joins its values, a not_in label says not', () => {
  const sector = { op: 'in', values: ['Technology', 'Energy'] }
  const notIn = { op: 'not_in', values: ['Utilities'] }
  expect(whyItsHere({ filters: { sector }, metaFilters: meta, row }).items[0])
    .toEqual({ kind: 'check', label: 'Sector Technology, Energy', value: 'Technology' })
  expect(whyItsHere({ filters: { sector: notIn }, metaFilters: meta, row }).items[0].label)
    .toBe('Sector not Utilities')
})
test('caps at five, reports the rest', () => {
  const filters = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(k => [k, { op: 'gte', min: 1 }]))
  const m = Object.keys(filters).map(k => ({ key: k, label: k, type: 'range', presets: [] }))
  const out = whyItsHere({ filters, metaFilters: m, row: {} })
  expect(out.items).toHaveLength(5)
  expect(out.more).toBe(2)
})
test('whyColumns asks only for checkable keys', () => {
  expect(whyColumns({ rs_rank: { op: 'gte', min: 80 }, universe: { op: 'eq', value: 'uct' },
    scan: { op: 'in', value: 'x' }, price: { op: 'gt_col', value: 'ema20' } })).toEqual(['rs_rank'])
})

test('compact formats 5+ digit numbers', async () => {
  const { compact } = await import('../whyItsHere')
  expect(compact(20000000)).toBe('20M')
  expect(compact(1500000)).toBe('1.5M')
  expect(compact(25000)).toBe('25K')
  expect(compact(999)).toBeNull()
})

test('a large threshold in the strip label reads compactly, like the drawer pill', () => {
  const dv = { key: 'dollar_vol_30d', label: 'Dollar Volume (30d)', type: 'range', unit: '$', presets: [] }
  const { items } = whyItsHere({ filters: { dollar_vol_30d: { op: 'gte', min: 20000000 } }, metaFilters: [dv], row: { dollar_vol_30d: 2.5e9 } })
  expect(items[0].label).toBe('Trades $20M+ a day')
  expect(items[0].value).toBe('$2.5B')
})

// -- Task 3 --
test('B5: with a live price the strip checks and shows the live price', () => {
  const live = { price: 961.5, chg: 0.6, live: true }
  const { items } = whyItsHere({ filters: { price: { op: 'gte', min: 10 } }, metaFilters: meta, row, live, snapshotDate: '2026-10-12' })
  expect(items[0]).toEqual({ kind: 'check', label: 'Price ≥ $10', value: '$961.50' })
})
test('B5: a live price that no longer passes is never a tick', () => {
  const live = { price: 9.4, chg: -2, live: true }
  const { items } = whyItsHere({ filters: { price: { op: 'gte', min: 10 } }, metaFilters: meta, row: { price: 10.2 }, live, snapshotDate: '2026-10-13' })
  expect(items[0]).toEqual({ kind: 'note', label: 'Price ≥ $10', value: '$9.4 now (matched at Oct 12 close)' })
})
test('B5: without a live price the snapshot value says which close it is', () => {
  // snapshot_date is the BUILD date: a Tuesday build describes Monday's close
  const { items } = whyItsHere({ filters: { price: { op: 'gte', min: 10 } }, metaFilters: meta, row, live: { price: 956.12, live: false }, snapshotDate: '2026-10-13' })
  expect(items[0]).toEqual({ kind: 'check', label: 'Price ≥ $10', value: '$956.12 at Oct 12 close' })
  // a row's own bars_asof names its close directly
  const own = whyItsHere({ filters: { price: { op: 'gte', min: 10 } }, metaFilters: meta, row: { ...row, bars_asof: '20261009' }, snapshotDate: '2026-10-13' })
  expect(own.items[0].value).toBe('$956.12 at Oct 9 close')
})
test('plain words: a column reads as the list and sort menu name it', () => {
  const m = [...meta, { key: 'vol_ratio', label: 'Volume Ratio', type: 'range', presets: [] }]
  const { items } = whyItsHere({ filters: { vol_ratio: { op: 'gte', min: 1.5 } }, metaFilters: m, row: { vol_ratio: 2.1 } })
  expect(items[0].label).toBe('Volume vs avg ≥ 1.5')
})
test('P10: a structure screen says what the stock has, in plain words', () => {
  const m = [{ key: 'base_structure', label: 'Base Structure', type: 'enum', presets: [
    { label: 'Any' }, { label: 'Pocket Pivot', op: 'contains', value: ',pocket-pivot,' },
    { label: 'Cheat (3-C)', op: 'contains', value: ',cheat-3c,' }, { label: 'Inside Day', op: 'contains', value: ',inside-day,' }] }]
  const one = v => whyItsHere({ filters: { base_structure: { op: 'contains', value: v } }, metaFilters: m, row: {} }).items[0]
  expect(one(',pocket-pivot,')).toEqual({ kind: 'note', label: 'Has an up day on more volume than recent selling' })
  expect(one(',cheat-3c,').label).toBe('Has an early entry inside a cup (3-C)')
  expect(one(',inside-day,').label).toBe('Has an Inside Day')
  expect(one(',gone,').label).not.toMatch(/^Matches/)
})
test('P10: a trend shape reads as what the stock is doing, never "Has a Declining Structure"', () => {
  const m = [{ key: 'base_structure', label: 'Base Structure', type: 'enum', presets: [
    { label: 'Declining Structure', op: 'contains', value: ',declining-structure,' },
    { label: 'Undefined Structure', op: 'contains', value: ',undefined-structure,' }] }]
  const one = v => whyItsHere({ filters: { base_structure: { op: 'contains', value: v } }, metaFilters: m, row: {} }).items[0].label
  expect(one(',declining-structure,')).toBe('In a downtrend: lower highs and lows')
  expect(one(',undefined-structure,')).toBe('No clear trend in its swings')
})

test('7: the operator word reads lowercase mid-sentence, with the plain column name', () => {
  const m = [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%', presets: [{ label: 'Over 4%', op: 'gte', min: 4 }] }]
  const { items } = whyItsHere({ filters: { adr_pct: { op: 'gte', min: 4 } }, metaFilters: m, row: { ticker: 'MU', adr_pct: 5.2 } })
  expect(items[0].label).toBe('Avg daily range over 4%')
})

// A list of patterns is stored as codes (",hammer,"): the strip says the registry's words, for the rule and the stock.
test('a list filter over stored codes is said in words', () => {
  const candle = { key: 'candle_type', label: 'Candle Type', type: 'enum', presets: [
    { label: 'Hammer', op: 'contains', value: ',hammer,' }, { label: 'Morning Star', op: 'contains', value: ',morning-star,' }] }
  const [item] = whyItsHere({ filters: { candle_type: { op: 'in', values: [',hammer,', ',morning-star,'] } }, metaFilters: [candle], row: { candle_type: ',hammer,new-one,' } }).items
  expect([item.label, item.value]).toEqual(['Candle type Hammer, Morning Star', 'Hammer, New one'])
})

// ── a rule that compares two columns is said whole (2026-12-27; it read "Matches Change today") ──
test('a column-against-column rule names both sides, by their plain names', () => {
  const metaFilters = [{ key: 'adr_pct_1w', label: 'ADR % (1W)', presets: [] }, { key: 'made_up', label: 'Made up', presets: [] }]
  const say = (key, spec) => whyItsHere({ filters: { [key]: spec }, metaFilters, row: {} }).items[0]
  expect(say('chg_pct_1d', { op: 'gte_col', other: 'base_pivot_dist_pct' })).toMatchObject({ kind: 'note', label: 'Closed at or under the buy point the day before' })
  expect(say('chg_pct_1d', { op: 'lt_col', other: 'gap_pct' }).label).toBe('Change today below gap')
  expect(say('gap_pct', { op: 'gt_col', other: 'made_up' }).label).toBe('Gap above made up') // no plain name: the server's
})
test('a range with a negative end is joined by a word, never by a third dash', () => {
  const metaFilters = [{ key: 'base_pivot_dist_pct', label: 'Distance from Buy Point', unit: '%', type: 'range', presets: [] }]
  const say = (min, max) => whyItsHere({ filters: { base_pivot_dist_pct: { op: 'between', min, max } }, metaFilters, row: { base_pivot_dist_pct: -2 } }).items[0].label
  expect(say(-5, -1)).toBe('From the buy point -5% to -1%')
  expect(say(1, 5)).toBe('From the buy point 1%–5%')
  expect(say(-5, 0)).toBe('Up to 5% below the buy point')
})

test('the one word a rule asks for is not said again beside it; of several, which one it is', () => {
  const one = spec => whyItsHere({ filters: { sector: spec }, metaFilters: meta, row }).items[0]
  for (const spec of [{ op: 'in', values: ['Technology'] }, { op: 'eq', value: 'Technology' }]) expect(one(spec)).toEqual({ kind: 'check', label: 'Sector Technology' })
  for (const values of [['Energy', 'Technology'], ['Technology', 'Energy']]) expect(one({ op: 'in', values }).value).toBe('Technology')
  expect(one({ op: 'not_in', values: ['Energy'] }).value).toBe('Technology')
})
// ── its group today (2026-12-28) ──
test('a rule about its group is said in a sentence, with the row\'s own number', () => {
  const metaFilters = [['group_place_1d', null], ['group_chg_1d', '%'], ['vs_group_1d', '%']].map(([key, unit]) => ({ key, label: key, type: 'range', unit, presets: [] }))
  const said = (key, spec, v) => whyItsHere({ filters: { [key]: spec }, metaFilters, row: { [key]: v } }).items[0]
  expect(said('group_place_1d', { op: 'lte', max: 5 }, 2)).toEqual({ kind: 'check', label: 'In one of the 5 groups rising most today', value: '#2' })
  expect(said('group_chg_1d', { op: 'lt', max: 1 }, 0.2)).toEqual({ kind: 'check', label: 'Its group is up less than 1% today', value: '0.2%' })
  expect(said('vs_group_1d', { op: 'gte', min: 4 }, 6.31)).toEqual({ kind: 'check', label: '4%+ ahead of its group today', value: '6.31%' })
})
