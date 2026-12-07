// MULTI-WORD company names, unit level (referents.nameSpans / nameLookups, tickers.groundSpans, resolveReferent `name`): one lookup per
// SPAN (contiguous words that could be a name), read against the member's whole words; AUDIT R3's budget (NAME_LOOKUPS_MAX per turn,
// one round). Never a guess: partial, ambiguous, two companies, no answer, over the cap → none. Invented ticker-search rows only.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { registerBuiltins } from './builtins'
import { createMemory } from './memory'
import { makeBoard } from './__fixtures__/board'
import { groundSpans, groundingInText, groundSymbols, _resetGrounding } from './nl/tickers'
import { resolveReferent, nameSpans, nameLookups, nameConflict, NAME_LOOKUPS_MAX } from './referents'

beforeAll(() => { registerBuiltins() })
beforeEach(() => { _resetGrounding() })

const TABLE = [
  { ticker: 'BAC', name: 'Bank of America Corp' }, { ticker: 'AMX', name: 'America Movil' }, { ticker: 'AMD', name: 'Advanced Micro Devices Inc' },
  { ticker: 'MCHP', name: 'Microchip Technology Inc' }, { ticker: 'BZA', name: 'Bank of Zentra Inc' }, { ticker: 'BZB', name: 'Bank of Zentra Corp' },
  { ticker: 'TSLA', name: 'Tesla Inc' }, { ticker: 'NVDA', name: 'NVIDIA Corporation' },
]
let queries = []
const fetchFn = async (u) => {
  const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(u)[1]).toLowerCase()
  queries.push(q)
  return { ok: true, json: async () => ({ results: TABLE.filter(r => r.ticker.toLowerCase() === q || r.name.toLowerCase().includes(q)) }) }
}
const board = (syms) => makeBoard(Object.keys(syms).map((id, i) => ({ id, type: 'chart', x: (i % 2) * 12, y: Math.floor(i / 2) * 10, w: 12, h: 10, color: 'N' })),
  Object.fromEntries(Object.entries(syms).map(([k, v]) => [`N:${k}`, v])))
const FOUR = () => board({ TL: 'SPY', TR: 'QQQ', BL: 'BAC', BR: 'AMD' })
const TF = (t, tf = 'W') => ({ action: 'chart.setTimeframe', target: t, args: { timeframe: tf } })
async function name(text, ops, b = FOUR()) {
  queries = []
  const nl = nameLookups(text, b.host)
  if (!nl.ceiling) await groundSpans(nl.lookups, text, { fetchFn })
  return resolveReferent({ host: b.host, text, ops, memory: createMemory(), epoch: null, selected: null })
}

describe('spans: contiguous words that could be a name, ONE lookup each (then the words of a multi-word span, while the cap lasts)', () => {
  it.each([
    ['make bank of america weekly', ['america']],
    ['put advanced micro devices on an hourly chart', ['micro devices', 'micro', 'devices']],
    ['make nvidia and tesla weekly', ['nvidia', 'tesla']],
    ['put tesla on a weekly chart', ['tesla']],
  ])('"%s" → %j', (t, want) => {
    expect(nameLookups(t, FOUR().host).lookups).toEqual(want)
  })
  it(`more than NAME_LOOKUPS_MAX (${NAME_LOOKUPS_MAX}) spans → the ceiling, nothing looked up`, () => {
    const nl = nameLookups('make tesla weekly, zorbly daily, quandix hourly and frimple monthly', FOUR().host)
    expect(nl.ceiling).toBe(true)
    expect(nl.lookups).toEqual([])
  })
  it('spans are joined only by spaces ("tesla, nvidia" is two)', () => {
    expect(nameSpans('make tesla, nvidia weekly', FOUR().host).map(x => x.phrase)).toEqual(['tesla', 'nvidia'])
  })
})

describe('multi-word names identify their one chart', () => {
  it('"make bank of america weekly" → name BAC (one search: "america")', async () => {
    const r = await name('make bank of america weekly', [TF('BL')])
    expect(r).toMatchObject({ kind: 'name', ticker: 'BAC' })
    expect([...r.charts]).toEqual(['BL'])
    expect(queries).toEqual(['america'])
  })
  it('"put advanced micro devices on an hourly chart" → name AMD', async () => {
    expect(await name('put advanced micro devices on an hourly chart', [TF('BR', '60')])).toMatchObject({ kind: 'name', ticker: 'AMD' })
  })
  it('the verdict holds for THAT text only: "america" in other words is read again', async () => {
    await name('make bank of america weekly', [TF('BL')])
    expect(groundingInText('america', 'make bank of america weekly')?.ticker).toBe('BAC')
    expect(groundingInText('america', 'what is america movil doing')).toBe(null)
  })
})

describe('multi-word names MUST ASK (never a guess)', () => {
  it('a single word of a multi-word name is never the company: "make micro weekly" → no name', async () => {
    expect((await name('make micro weekly', [TF('BR')])).kind).not.toBe('name')
    expect(groundingInText('micro', 'make micro weekly')?.kind).toBe('unknown')
  })
  it('PARTIAL: a company covering only part of the span ("tesla motors" → Tesla) → none (name-partial), and a write is asked', async () => {
    const b = board({ TL: 'TSLA', TR: 'QQQ' })
    expect(await name('make tesla motors weekly', [TF('TL')], b)).toEqual({ kind: 'none', why: 'name-partial' })
    expect(nameConflict({ host: b.host, text: 'make tesla motors weekly', ops: [TF('TL')] })?.ask?.text).toMatch(/Which chart do you mean/)
  })
  it('AMBIGUOUS multi-word ("bank of zentra": two companies) → none, asked with both', async () => {
    const b = board({ TL: 'AMD' })
    expect(await name('make bank of zentra weekly', [TF('TL')], b)).toEqual({ kind: 'none', why: 'name-ambiguous' })
    expect(nameConflict({ host: b.host, text: 'make bank of zentra weekly', ops: [TF('TL')] })?.ask?.text).toMatch(/BZA[^]*BZB/)
  })
  it('two spans naming DIFFERENT companies → none (names-several)', async () => {
    expect(await name('make bank of america and tesla weekly', [TF('BL')], board({ TL: 'TSLA', BL: 'BAC' }))).toEqual({ kind: 'none', why: 'names-several' })
  })
  it('a LOOK-ALIKE (BK shown) → none (name-not-on-board), and the BK write is asked naming BAC', async () => {
    const b = board({ TL: 'BK' })
    expect(await name('make bank of america weekly', [TF('TL')], b)).toEqual({ kind: 'none', why: 'name-not-on-board' })
    expect(nameConflict({ host: b.host, text: 'make bank of america weekly', ops: [TF('TL')] })?.ask?.text).toMatch(/BAC/)
  })
  it('NO answer in time (no verdict for the span) → none (name-unanswered)', () => {
    const b = FOUR()
    expect(resolveReferent({ host: b.host, text: 'make bank of america weekly', ops: [TF('BL')], memory: createMemory(), epoch: null, selected: null }))
      .toEqual({ kind: 'none', why: 'name-unanswered' })
  })
})

describe('multi-word names: pins from the mutant pass', () => {
  // a FUZZY search (as a real one may be): it returns companies whose name is only PART of the query, and noise
  const fuzzy = (extra) => async (u) => {
    const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(u)[1]).toLowerCase()
    const rows = TABLE.filter(r => r.ticker.toLowerCase() === q || r.name.toLowerCase().includes(q) || q.includes(r.name.toLowerCase().replace(/ inc$/, '')))
    return { ok: true, json: async () => ({ results: [...rows, ...(extra[q] || [])] }) }
  }
  it('PARTIAL with no word left to look up (3 spans: the cap): "tesla motors" → the search\'s Tesla covers only part → none (name-partial)', async () => {
    const t = 'make tesla motors, zorbly and quandix weekly'
    const b = board({ TL: 'TSLA', TR: 'QQQ' })
    expect(nameLookups(t, b.host).lookups).toEqual(['tesla motors', 'zorbly', 'quandix'])
    await groundSpans(nameLookups(t, b.host).lookups, t, { fetchFn: fuzzy({}) })
    expect(resolveReferent({ host: b.host, text: t, ops: [TF('TL')], memory: createMemory(), epoch: null, selected: null })).toEqual({ kind: 'none', why: 'name-partial' })
  })
  it('search NOISE: a company named in the words but not holding the span ("zorbly" → a Bank of America row) never names the span', async () => {
    const t = 'put zorbly on the bank of america chart weekly'
    const b = FOUR()
    await groundSpans(nameLookups(t, b.host).lookups, t, { fetchFn: fuzzy({ zorbly: [{ ticker: 'BAC', name: 'Bank of America Corp' }] }) })
    expect(groundingInText('zorbly', t)?.kind).toBe('unknown')
  })
  it('an EXACT one-word company AND a longer name in the words for another ("america" → AMER; "bank of america" → BAC) → ambiguous', async () => {
    const t = 'make bank of america weekly'
    await groundSpans(['america'], t, { fetchFn: fuzzy({ america: [{ ticker: 'AMER', name: 'America Inc' }] }) })
    expect(groundingInText('america', t)?.kind).toBe('ambiguous')
  })
  it('with no in-text verdict, an EXACT verdict already grounded (the "<name> chart" word, the ticker rail) is read', async () => {
    const b = board({ TL: 'AMD' })
    await groundSymbols(['microsoft'], { fetchFn: async () => ({ ok: true, json: async () => ({ results: [{ ticker: 'MSFT', name: 'Microsoft Corporation' }] }) }) })
    expect(nameConflict({ host: b.host, text: 'make Microsoft weekly', ops: [TF('TL')] })?.ask?.text).toMatch(/MSFT/)
  })
})

// AUDIT #4034 NO-GO: the indefinite is read before the matched NAME (not only its span), at EVERY word-bounded occurrence; and
// groundSpans' own row rules (a ticker word, a delisted / breadth row) each pinned.
describe('#4034: an indefinite before the matched NAME, at every occurrence → never the shown chart', () => {
  const BAC1 = () => board({ TL: 'SPY', BL: 'BAC' })
  it.each([
    'make a bank of america chart weekly',
    'put a bank of america chart on weekly',
  ])('multi-word indefinite: "%s" (BAC shown once) → never name, the BAC chart is not the target', async (t) => {
    expect((await name(t, [TF('BL')], BAC1())).kind).not.toBe('name')
  })
  it.each([
    'make a bank-of-america chart weekly',
    'make a bank.of.america chart weekly',
  ])('the name written with normName’s separators: "%s" (BAC shown once) → never name', async (t) => {
    expect((await name(t, [TF('BL')], BAC1())).kind).not.toBe('name')
  })
  it('control: "make bank of america weekly" (no indefinite) still names BAC', async () => {
    expect(await name('make bank of america weekly', [TF('BL')], BAC1())).toMatchObject({ kind: 'name', ticker: 'BAC' })
  })
  it('the same name again with a LATER indefinite: "make tesla weekly and then a tesla one hourly" → never name', async () => {
    expect((await name('make tesla weekly and then a tesla one hourly', [TF('TL')], board({ TL: 'TSLA', TR: 'QQQ' }))).kind).not.toBe('name')
  })
  it('word-bounded: the name inside a LONGER word earlier ("teslafans") does not hide the later "a tesla chart" → never name', async () => {
    expect((await name('for teslafans make a tesla chart weekly', [TF('TL')], board({ TL: 'TSLA', TR: 'QQQ' }))).kind).not.toBe('name')
  })
})

describe('#4034: groundSpans row rules (pins)', () => {
  const rowsFetch = (rows) => async (u) => {
    const q = decodeURIComponent(/[?&]q=([^&]*)/.exec(u)[1]).toLowerCase()
    return { ok: true, json: async () => ({ results: rows.filter(r => r.ticker.toLowerCase() === q || r.name.toLowerCase().includes(q)) }) }
  }
  const ground = async (t, rows, b) => {
    await groundSpans(nameLookups(t, b.host).lookups, t, { fetchFn: rowsFetch(rows) })
    return resolveReferent({ host: b.host, text: t, ops: [TF('TL')], memory: createMemory(), epoch: null, selected: null })
  }
  it('G1: a word that IS a ticker beside another row whose NAME equals it → a ticker verdict, never a name', async () => {
    const t = 'make zorb weekly'
    const b = board({ TL: 'ZRB', TR: 'QQQ' })
    const r = await ground(t, [{ ticker: 'ZORB', name: 'Quellcorp Inc' }, { ticker: 'ZRB', name: 'Zorb Inc' }], b)
    expect(groundingInText('zorb', t)?.kind).toBe('ticker')
    expect(r?.kind).not.toBe('name')
  })
  it.each([
    ['delisted', { delisted: true }],
    ['breadth', { breadth: true }],
  ])('G12: a %s row as the ONLY match → no name', async (_k, flag) => {
    const t = 'make zentrodel weekly'
    const b = board({ TL: 'ZDL', TR: 'QQQ' })
    const r = await ground(t, [{ ticker: 'ZDL', name: 'Zentrodel Inc', ...flag }], b)
    expect(groundingInText('zentrodel', t)?.kind).toBe('unknown')
    expect(r?.kind).not.toBe('name')
  })
})
