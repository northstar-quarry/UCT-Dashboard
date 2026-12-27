// The box in plain words: what a trader types, and what Enter opens. The table is the twenty lines tried on 2026-12-27.
import { describe, expect, it } from 'vitest'
import { FUNCTIONS } from './functions'
import readPlain, { SAID, symsIn } from './plainWords'
import { toolGroups } from './panels/toolsModel'

const groups = toolGroups({ auth: { loading: true } })
const read = (t, o) => readPlain(t, { groups, ...o })
const enter = (t, o) => { const r = read(t, o); return r == null ? null : r.kind === 'ask' ? 'ASK' : r.command }

describe('everyday lines', () => {
  it.each([
    ['why is NVDA moving', 'NVDA MOVE'], ["what's moving today", 'MOST'], ['strongest groups', 'GRPS'], ['best stocks right now', 'RSL'],
    ['who reports this week', 'ERNS'], ['who is buying NVDA', 'NVDA OWN'], ['unusual options activity', 'FLWL'], ['how big should my position be', 'SIZE'],
    ['set an alert on NVDA at 150', 'NVDA ALRT 150'], ['alert me when apple goes above 250.5', 'AAPL ALRT >250.5'], ['is the market healthy', 'REGM'], ['compare NVDA and AMD', 'NVDA REL AMD'],
    ['nvidia', 'NVDA'], ['chart', 'SPY GP'], ['earnings', 'ERNS'], ['short squeeze', 'SHRTS'], ['breakouts', 'BRKO'], ['insider buying', 'INS'], ['nvidia chart', 'NVDA GP'],
  ])('%s opens %s', (line, command) => expect(enter(line)).toBe(command))

  it.each(['is NVDA safe to hold into earnings', 'find stocks with growing sales', 'why did oil fall in 2014?', 'what should I do about my wife'])('%s goes to the assistant', (line) => {
    expect(read(line)).toMatchObject({ kind: 'ask', question: line })
  })

  it('reads a line typed in capitals (a phone keyboard) the same way', () => {
    expect(enter('WHY IS NVDA MOVING')).toBe('NVDA MOVE')
    expect(enter('WHO REPORTS THIS WEEK')).toBe('ERNS')
    expect(enter('BEST STOCKS RIGHT NOW')).toBe('RSL')
  })

  it('never leaves the Terminal on Enter, and says so on a row that would', () => {
    for (const w of [...Object.keys(SAID), 'compare NVDA and AMD']) {
      const r = read(w, { linked: 'AMD' })
      for (const [i, o] of [r, ...(r?.others || [])].filter((x) => x?.code).entries()) {
        const f = FUNCTIONS.find((x) => x.code === o.code)
        const v = o.command.includes(' ') && f.ticker ? f.ticker : f.market
        if (v?.leavesTerminal) { expect(i, `${w}: ${o.command}`).toBeGreaterThan(0); expect(o.about).toBe('Opens another page') }
      }
    }
  })

  it('a tool about one stock uses the stock named, then the one the board is on, and is never offered without one', () => {
    expect(enter('price target', { linked: 'AMD' })).toBe('AMD ANR')
    expect(enter('price target for tesla', { linked: 'AMD' })).toBe('TSLA ANR')
    expect(read('price target')).toMatchObject({ kind: 'need', example: 'NVDA ANR' })
    for (const w of Object.keys(SAID)) for (const o of [read(w), ...(read(w)?.others || [])].filter((x) => x?.code && x.code !== 'GP')) expect(FUNCTIONS.find((f) => f.code === o.code).market, `${w}: ${o.code}`).toBeTruthy()
  })
})

describe('a command stays a command', () => {
  it.each(['NVDA', 'nvda', 'nvda gp', 'NVDA GP W', 'GP NVDA', 'CAL', 'cal tomorrow', 'WHO NVDA', 'NVDA WHO', 'PCHG QTD', 'TSRC guidance', 'GRP TECH', 'IMOV AI / GPU Chips', 'NVDA/AMD', 'nvda alrt 150', 'L:12', '3', '@2 NVDA GP',
    '$CHART', 'HELP', '?', 'ASK why is NVDA down', 'BOARD GP NVDA AMD', 'NVDA STOCK', 'ALIAS X = NVDA GP', 'NVDA AMD MSFT TSLA', 'NVDA GPX', 'nvda gpx', 'ZZZZ', 'plug', ''])('%s', (line) => expect(read(line)).toBeNull())
  it("a member's own alias wins over a phrase", () => expect(read('chart', { aliases: { CHART: 'NVDA GP W' } })).toBeNull())
  // Every code of the registry, alone and on a stock.
  it('every function code', () => {
    for (const f of FUNCTIONS) for (const line of [f.code, f.code.toLowerCase(), `NVDA ${f.code}`]) expect(read(line), line).toBeNull()
  })
})

describe('the phrase list', () => {
  it('names only real functions', () => {
    const codes = new Set(FUNCTIONS.map((f) => f.code))
    for (const [w, list] of Object.entries(SAID)) for (const c of list) expect(codes.has(c), `${w}: ${c}`).toBe(true)
  })
  it('never offers a tool this account cannot open', () => {
    const few = groups.map((g) => ({ ...g, tools: g.tools.filter((t) => t.code !== 'BRKO') }))
    const r = readPlain('breakouts', { groups: few })
    expect(r == null || r.command !== 'BRKO').toBe(true)
  })
  it('never offers the trader archive', () => {
    for (const line of ['who said buy NVDA', 'trader archive', 'who is who']) expect(JSON.stringify(read(line) || {})).not.toContain('"WHO"')
  })
})

it('symsIn reads names, tickers, recents and $', () => {
  expect(symsIn('compare Tesla and $CAL, or amd')).toEqual(['TSLA', 'CAL', 'AMD'])
  expect(symsIn('is it a good day for zzqa', ['ZZQA'])).toEqual(['ZZQA'])
  expect(symsIn('IS IT GOOD NOW')).toEqual([])
})

describe('a request to DO something, for an account with UCT Agent', () => {
  const kind = (t, o) => read(t, { agent: true, ...o })
  it.each(['put NVDA gamma next to my watchlist', 'build me a board for earnings week', 'open NVDA chart and options flow side by side', 'make a table of semis with sales growth', 'remove panel 2',
    'find stocks with growing sales', 'add short interest and insider buying for AMD'])('%s goes to the Agent', (line) => expect(kind(line)).toMatchObject({ kind: 'do', question: line }))
  it.each([['show me the strongest groups', 'GRPS'], ['open the NVDA chart', 'NVDA GP'], ['find breakouts right now', 'BRKO'], ['set an alert on NVDA at 150', 'NVDA ALRT 150'], ['why is NVDA moving', 'NVDA MOVE']])(
    '%s is one tool, opened at once', (line, command) => expect(kind(line)?.command).toBe(command))
  it('a question stays a question, and an account without the Agent never sees one offered', () => {
    expect(kind('should I add to NVDA here?')?.kind).toBe('ask')
    expect(read('put NVDA gamma next to my watchlist')?.kind).not.toBe('do')
  })
  it('a command is still a command', () => {
    for (const f of FUNCTIONS) for (const line of [f.code, f.code.toLowerCase(), `NVDA ${f.code}`]) expect(kind(line), line).toBeNull()
  })
})

describe('a request, however it is started, and stocks held to a number', () => {
  const read = (t, more = {}) => readPlain(t, { groups: toolGroups({}), agent: true, ...more })
  it.each([
    'build a table of stocks under $50 with heavy volume', 'find stocks under $50 with heavy volume', 'show me stocks above $10 up on heavy volume',
    'can you build a table of stocks over $100', 'please make me a board for earnings week', 'i want a table of cheap stocks', "i'd like a list of software stocks near highs",
    'give me stocks under 20 dollars breaking out', 'which stocks are up 5% today on volume', 'list stocks with big short interest under $30',
  ])('%s: goes to UCT Agent whole', (t) => expect(read(t)).toMatchObject({ kind: 'do', question: t }))
  it.each([
    ['can you show me why NVDA is moving', 'NVDA MOVE'], ['why is $NVDA moving', 'NVDA MOVE'], ['alert me when NVDA is over $200', 'NVDA ALRT >200'],
  ])('%s: still one tool, at once and free', (t, command) => expect(read(t)).toMatchObject({ kind: 'tool', command }))
  it.each(['ALIAS X = $1 GP', '$NVDA', '$1 GP', 'NVDA ALRT >200'])('%s: a typed command, untouched', (t) => expect(read(t)).toBeNull())
  it('without the Agent, such a line is a question, never a tool that drops the number', () => {
    expect(read('find stocks under $50 with heavy volume', { agent: false })?.kind).toBe('ask')
    expect(read('give me stocks under 20 dollars breaking out', { agent: false })?.kind).toBe('ask')
  })
})
