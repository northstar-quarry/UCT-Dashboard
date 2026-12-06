// REFERENT RESOLVER family 3 (C:/w/REFERENT-RESOLVER.md rev 2 "Ticker-search verdict"; C:/w/NEEDLESS-ASK-INVENTORY.md #3): a COMPANY
// NAME in the words ("put tesla on a weekly chart", "make the nvidia one hourly") identifies the one chart showing the ticker the
// app's own ticker search grounds it to — `{ kind: 'name' }` — when the plan writes exactly that chart. Never a guess: two charts
// showing it, a company not on the board, a look-alike ("Microsoft" with AMD shown), an ambiguous name, no answer in time, or more
// than 3 words to ground (AUDIT R3) → none, and a plan that writes another chart is ASKED (nameConflict). Invented rows only.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { createMemory } from './memory'
import { makeBoard } from './__fixtures__/board'
import { groundSymbols, groundSpans, _resetGrounding } from './nl/tickers'
import { resolveReferent, nameCandidates, nameConflict, nameLookups } from './referents'

beforeAll(() => { registerBuiltins() })
beforeEach(() => { _resetGrounding() })

// the ticker search's rows: invented, the app's own /api/ticker-search shape
const ROWS = {
  tesla: [{ ticker: 'TSLA', name: 'Tesla Inc' }],
  nvidia: [{ ticker: 'NVDA', name: 'NVIDIA Corporation' }],
  netflix: [{ ticker: 'NFLX', name: 'Netflix Inc' }],
  microsoft: [{ ticker: 'MSFT', name: 'Microsoft Corporation' }],
  zentra: [{ ticker: 'ZENA', name: 'Zentra Inc' }, { ticker: 'ZENB', name: 'Zentra Corp' }],
}
const fetchFn = async (u) => {
  const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(u)[1]).toLowerCase()
  return { ok: true, json: async () => ({ results: ROWS[q] || [] }) }
}
const ground = (words) => groundSymbols(words, { fetchFn })

const board = (syms = { TL: 'SPY', TR: 'QQQ', BL: 'NVDA', BR: 'TSLA' }) => makeBoard(Object.keys(syms).map((id, i) => (
  { id, type: 'chart', x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, color: 'N' })), Object.fromEntries(Object.entries(syms).map(([k, v]) => [`N:${k}`, v])))
const TF = (t, tf = 'W') => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: tf } })
const LOG = (t) => ({ action: 'chart.setScale', target: t, args: { scale: 'log' } })
const SYM = (t, s) => ({ action: 'chart.setSymbol', target: t, args: { symbol: s } })
const resolve = (b, text, ops, extra = {}) => resolveReferent({ host: b.host, text, ops, memory: createMemory(), epoch: null, selected: null, ...extra })
async function name(text, ops, b = board()) {
  const nl = nameLookups(text, b.host)
  if (!nl.ceiling) await groundSpans(nl.lookups, text, { fetchFn })
  return resolve(b, text, ops)
}

describe('family 3: a company name identifies the one chart showing its ticker', () => {
  it.each([
    ['put tesla on a weekly chart', [TF('BR')], 'BR', 'TSLA'],
    ['make the nvidia one hourly', [TF('BL', '60')], 'BL', 'NVDA'],
    ['switch nvidia to log', [LOG('BL')], 'BL', 'NVDA'],
    ['give tesla a log scale', [LOG('BR')], 'BR', 'TSLA'],
    ['tesla on candles please', [{ action: 'chart.setType', target: 'BR', args: { type: 'candles' } }], 'BR', 'TSLA'],
    ['use bars for Nvidia', [{ action: 'chart.setType', target: 'BL', args: { type: 'bars' } }], 'BL', 'NVDA'],
  ])('"%s" → name', async (text, ops, ref, ticker) => {
    const r = await name(text, ops)
    expect(r.kind).toBe('name')
    expect([...r.charts]).toEqual([ref])
    expect(r.ticker).toBe(ticker)
  })
  it('a name that is the plan\'s VALUE is never a target: "change nvidia to tesla" re-symbols the NVDA chart', async () => {
    const r = await name('change nvidia to tesla', [SYM('BL', 'TSLA')])
    expect(r.kind).toBe('name')
    expect([...r.charts]).toEqual(['BL'])
  })
  it('the words\' candidates: board tickers, the app\'s own words and the ordinary words are never grounded', () => {
    const b = board()
    expect(nameCandidates('put tesla on a weekly chart', b.host)).toEqual(['tesla'])
    expect(nameCandidates('now log scale as well', b.host)).toEqual([])
    expect(nameCandidates('make the nvda chart weekly', b.host)).toEqual([])
  })
})

describe('family 3 MUST ASK: never a guess between candidates', () => {
  it('the name\'s ticker on TWO charts → none (name-on-several)', async () => {
    expect(await name('make tesla weekly', [TF('BR')], board({ TL: 'TSLA', TR: 'QQQ', BL: 'NVDA', BR: 'TSLA' })))
      .toEqual({ kind: 'none', why: 'name-on-several' })
  })
  it('a company NOT on the board → none (name-not-on-board)', async () => {
    expect(await name('make netflix weekly', [TF('BL')])).toEqual({ kind: 'none', why: 'name-not-on-board' })
  })
  it('a LOOK-ALIKE: "Microsoft" with AMD shown → none, and a plan on the AMD chart is asked', async () => {
    const b = board({ TL: 'AMD' })
    expect(await name('make Microsoft weekly', [TF('TL')], b)).toEqual({ kind: 'none', why: 'name-not-on-board' })
    const ask = nameConflict({ host: b.host, text: 'make Microsoft weekly', ops: [TF('TL')] })
    expect(ask?.ask?.text).toMatch(/MSFT/)
    expect(ask?.ask?.text).toMatch(/Nothing has changed/)
  })
  it('an AMBIGUOUS name (two companies) → none, and the plan is asked with both candidates', async () => {
    const b = board({ TL: 'ZENA', TR: 'QQQ' })
    expect(await name('make zentra weekly', [TF('TL')], b)).toEqual({ kind: 'none', why: 'name-ambiguous' })
    expect(nameConflict({ host: b.host, text: 'make zentra weekly', ops: [TF('TL')] })?.ask?.text).toMatch(/ZENA[^]*ZENB/)
  })
  it('NO ANSWER in time (no verdict) → none (name-unanswered)', () => {
    expect(resolve(board(), 'make tesla weekly', [TF('BR')])).toEqual({ kind: 'none', why: 'name-unanswered' })
  })
  it('more than 3 SPANS to look up (AUDIT R3) → none (name-ceiling), nothing looked up', async () => {
    const t = 'make tesla weekly, zorbly daily, quandix hourly and frimple monthly'
    const nl = nameLookups(t, board().host)
    expect(nl.ceiling).toBe(true)
    expect(nl.lookups).toEqual([])
    expect(await name(t, [TF('BR')])).toEqual({ kind: 'none', why: 'name-ceiling' })
  })
  it('a run of unknown words beside a name is ONE span (then its words while the cap of 3 lasts), and never a name', async () => {
    const t = 'make tesla zorbly quandix frimple weekly'
    expect(nameLookups(t, board().host).lookups).toEqual(['tesla zorbly quandix frimple', 'tesla', 'zorbly'])
    expect(await name(t, [TF('BR')])).toEqual({ kind: 'none', why: 'name-partial' })
  })
  it('two companies named → none (names-several)', async () => {
    expect(await name('make nvidia and tesla weekly', [TF('BL'), TF('BR')])).toEqual({ kind: 'none', why: 'names-several' })
  })
  it('a plan on ANOTHER chart than the name\'s → none (plan-not-name), and it is asked', async () => {
    const b = board()
    expect(await name('make tesla weekly', [TF('BL')], b)).toEqual({ kind: 'none', why: 'plan-not-name' })
    expect(nameConflict({ host: b.host, text: 'make tesla weekly', ops: [TF('BL')] })?.ask?.text).toMatch(/TSLA/)
  })
  it('never broadened: the name\'s chart plus another → none (plan-not-name)', async () => {
    expect((await name('make tesla weekly', [TF('BR'), TF('BL')])).kind).toBe('none')
  })
  it.each(['make tesla on the left weekly', 'make tesla weekly but leave the first', 'make all the tesla charts weekly'])('a name beside a place / exclusion / set: "%s" → never `name`', async (t) => {
    expect((await name(t, [TF('BR')])).kind).not.toBe('name')
  })
  it.each(['open a new tesla chart', 'make another tesla chart weekly'])('an indefinite chart: "%s" → never `name` (indefinite)', async (t) => {
    expect(await name(t, [TF('BR')])).toEqual({ kind: 'none', why: 'indefinite' })
  })
  it('a live click → click (today\'s rule)', async () => {
    expect((await name('make tesla weekly', [TF('BR')], board(), )).kind).toBe('name')
    const b = board(); await ground(['tesla'])
    expect(resolve(b, 'make tesla weekly', [TF('BR')], { selected: 'TL' }).kind).toBe('click')
  })
  it('nameConflict: the plan on the name\'s chart, or the name only a VALUE → no question', async () => {
    const b = board(); await ground(['tesla', 'nvidia'])
    expect(nameConflict({ host: b.host, text: 'make tesla weekly', ops: [TF('BR')] })).toBe(null)
    expect(nameConflict({ host: b.host, text: 'change nvidia to tesla', ops: [SYM('BL', 'TSLA')] })).toBe(null)
  })
})

describe('family 3: nameConflict leaves alone a write the words already account for (the target-ticker rail\'s rule)', () => {
  it('a chart named by its place beside an unrelated company word → no question', async () => {
    const b = board(); await ground(['microsoft'])
    expect(nameConflict({ host: b.host, text: 'make the top left chart weekly and tell me about microsoft', ops: [TF('TL')] })).toBe(null)
  })
  it('a chart named by its ticker ("the SPY chart … and then buy microsoft") → no question', async () => {
    const b = board(); await ground(['microsoft'])
    expect(nameConflict({ host: b.host, text: 'put my SPY chart on the weekly and then buy microsoft', ops: [TF('TL')] })).toBe(null)
  })
  it('the words outside the change ("…, not netflix") are never a candidate', () => {
    expect(nameCandidates('make tesla weekly, not netflix', board().host)).toEqual(['tesla'])
  })
})

describe('family 3 pins (mutant pass)', () => {
  it('the plan carrying the NAME itself as its value ("Tesla") is no target either', async () => {
    const r = await name('change nvidia to tesla', [SYM('BL', 'Tesla')])
    expect(r.kind).toBe('name')
    expect([...r.charts]).toEqual(['BL'])
  })
  it('"put tesla on a different chart" (another chart) → none (indefinite)', async () => {
    expect(await name('put tesla on a different chart', [TF('BR')])).toEqual({ kind: 'none', why: 'indefinite' })
  })
  it('nameConflict: a chart the member already PICKED answers it → no question', async () => {
    const b = board({ TL: 'AMD' }); await ground(['microsoft'])
    expect(nameConflict({ host: b.host, text: 'make Microsoft weekly', ops: [TF('TL')], pickedRefs: ['chart:TL'] })).toBe(null)
  })
  it('nameConflict: a written chart whose ticker the words say bare ("switch SPY to weekly and then buy microsoft") → no question', async () => {
    const b = board(); await ground(['microsoft'])
    expect(nameConflict({ host: b.host, text: 'switch SPY to weekly and then buy microsoft', ops: [TF('TL')] })).toBe(null)
  })
  it('nameConflict: a board ticker on TWO charts that the words say (no chart reader names either) still accounts for the write — which SPY is for the other rails to ask, never "You named microsoft"', async () => {
    const b = board({ TL: 'SPY', TR: 'SPY', BL: 'NVDA', BR: 'TSLA' }); await ground(['microsoft'])
    expect(nameConflict({ host: b.host, text: 'switch SPY to weekly and then buy microsoft', ops: [TF('TL')] })).toBe(null)
  })
  it('a word grounded only as a TICKER (no company name: "couple" → COUPLE) is no name: no referent, no nameConflict ask', async () => {
    const b = board()
    await groundSymbols(['couple'], { fetchFn: async () => ({ ok: true, json: async () => ({ results: [{ ticker: 'COUPLE' }] }) }) })
    const t = 'could you make a couple of these a bit slower for me'
    expect(nameConflict({ host: b.host, text: t, ops: [TF('TL'), TF('TR')] })).toBe(null)
    expect((await name(t, [TF('TL')])).kind).not.toBe('name')
  })
})
