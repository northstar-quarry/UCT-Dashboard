// What a shared Terminal board carries, and what never leaves with it.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ARG_KINDS } from './args'
import { FUNCTIONS } from './functions'
import { arrangementOf, setArrangement } from './boardLayout'
import { defaultLayout, normalizeLayout, setCount } from './boardModel'
import { decodeSpec } from '../screener/shell/specUrl'
import { tableOfScreen } from './panels/buildTableModel'
import { STARTER_BOARDS, buildStarterBoard } from './starterBoards'
import { PRIVATE_KINDS, fromShared, sharedTable, sharedWords, tableLinkOf, toShared } from './sharedBoard'

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../../tests/fixtures/terminal_shared_boards.json')
const A_TABLE = { v: 3, count: 1, arr: '1a', panels: [{ code: 'TABLE', table: {
  filters: [{ key: 'universe', op: 'eq', value: 'uct' }, { key: 'price', op: 'lte', max: 50 }, { key: 'sector', op: 'in', values: ['Technology', 'Health Care'] }],
  sort: { key: 'rs_rank', dir: 'desc' }, columns: ['ticker', 'price', 'rs_rank'] } }] }
const board = (...panels) => normalizeLayout({ ...setCount(defaultLayout(), panels.length), panels: panels.map((p, i) => ({ id: `p${i + 1}`, channel: 'A', sym: null, args: [], ...p })) })

describe('what leaves', () => {
  it('tools, settings, the arrangement, sort, hidden columns and filters', () => {
    const l = setArrangement(board({ code: 'GP', args: ['W'] }, { code: 'SHRTS', view: { sort: { key: 'pct_float', dir: 'desc' }, cols: { hidden: ['float_shares'] }, filters: { min: 5 } } }), '2b')
    expect(toShared(l)).toEqual({ v: 3, count: 2, arr: '2b', panels: [{ code: 'GP', args: ['W'] },
      { code: 'SHRTS', view: { sort: { key: 'pct_float', dir: 'desc' }, cols: { hidden: ['float_shares'] }, filters: { min: 5 } } }] })
  })
  it('never a stock, a comparison, a saved table, typed words, or anything else on the board', () => {
    const l = board({ code: 'GP', sym: 'SECRT', channel: null, args: ['W'] }, { code: 'REL', args: ['SECRT', 'SECRB'] }, { code: 'TABLE', args: ['SECRET-TABLE'] },
      { code: 'TSRC', args: ['SECRET', 'WORDS'], view: { filters: { q: 'my secret words' } } })
    const text = JSON.stringify(toShared({ ...l, closed: [{ panel: { id: 'x', code: 'GP', sym: 'SECRC' } }] }))
    expect(text).not.toMatch(/SECR|secret/)
    expect(JSON.parse(text).panels.map((p) => p.code)).toEqual(['GP', 'REL', 'TABLE', 'TSRC'])
  })
  it('every kind of argument has been put on one side: a new one must be added here or to PRIVATE_KINDS', () => {
    const settings = Object.keys(ARG_KINDS).filter((k) => !PRIVATE_KINDS.has(k)).sort()
    expect([...PRIVATE_KINDS].filter((k) => !ARG_KINDS[k])).toEqual([])
    expect(settings).toMatchInlineSnapshot(`
      [
        "analystKind",
        "anlgCount",
        "cadence",
        "calendarDay",
        "callThemesList",
        "callThemesMonth",
        "chartSpan",
        "code",
        "confluenceLean",
        "contribWindow",
        "cotMarketName",
        "dpView",
        "earningsDay",
        "earningsSession",
        "econSymbol",
        "eehscMetric",
        "eehscWindow",
        "ernscMetric",
        "ernscSeason",
        "etDate",
        "feedForm",
        "flowList",
        "ftdRank",
        "fundMetric",
        "fundMetrics",
        "gexBasis",
        "gexDte",
        "groupName",
        "groupsKind",
        "groupsView",
        "hiloGroup",
        "hiloSide",
        "idxcIndex",
        "insSide",
        "insView",
        "insWindow",
        "ipoView",
        "lineRange",
        "longRunLens",
        "lookback",
        "marketView",
        "metrGroup",
        "metrMetric",
        "mkthIndex",
        "moversLens",
        "oiSide",
        "oicView",
        "oscrView",
        "periodDate",
        "periodRange",
        "periodSide",
        "periodUnit",
        "pubrView",
        "repeatOrder",
        "rotationSide",
        "rsScreen",
        "scatUniverse",
        "scatX",
        "scatY",
        "seasMeasure",
        "segPeriod",
        "segView",
        "shortRank",
        "sinceSpan",
        "themeName",
        "tideScope",
        "timeframe",
        "topFlowDirection",
        "topFlowSort",
        "topFlowStatus",
        "unvolMin",
        "unvolSide",
      ]
    `)
  })
})

describe('opening one', () => {
  it('gives the same tools on this member\'s own stock, and round-trips', () => {
    const shared = toShared(board({ code: 'GP', args: ['W'] }, { code: 'CAL' }, { code: 'SCR' }))
    const got = fromShared(defaultLayout(), toShared(board({ code: 'GP', args: ['W'] }, { code: 'FA' })))
    expect(got.left).toBe(0)
    expect(got.board.panels.slice(0, 2).map((p) => [p.code, p.args, p.sym])).toEqual([['GP', ['W'], null], ['FA', [], null]])
    expect(toShared(got.board)).toEqual({ v: 3, count: 2, arr: '2a', panels: [{ code: 'GP', args: ['W'] }, { code: 'FA' }] })
    const one = fromShared(defaultLayout(), shared)                            // the calendar and the Screener both own the address bar: one stays
    expect([one.left, one.board.panels.slice(0, one.board.count).map((p) => p.code)]).toEqual([1, ['GP', 'CAL']])
  })
  it('keeps the arrangement, and leaves out a tool this release or account does not have', () => {
    const shared = { v: 3, count: 4, arr: '4b', panels: ['GP', 'FLOW', 'NEWS', 'SHRTS'].map((code) => ({ code })) }
    expect(arrangementOf(fromShared(defaultLayout(), shared).board).id).toBe('4b')
    const some = fromShared(defaultLayout(), { ...shared, panels: [{ code: 'GP' }, { code: 'NOTREAL' }, { code: 'NEWS' }, { code: '__proto__' }] })
    expect([some.board.count, some.left]).toEqual([2, 2])
    expect(fromShared(defaultLayout(), { v: 3, count: 1, arr: '1a', panels: [{ code: 'NOTREAL' }] })).toBeNull()
    for (const bad of [null, {}, { v: 2, panels: [] }, { v: 3 }]) expect(fromShared(defaultLayout(), bad)).toBeNull()
  })
  it('a setting a changed client sent is read again here: a stock in the arguments is not opened', () => {
    const got = fromShared(defaultLayout(), { v: 3, count: 1, arr: '1a', panels: [{ code: 'REL', args: ['NVDA', 'AMD'] }] })
    expect(got.board.panels[0].args).toEqual([])
  })
  it('says what is on it in plain names', () => expect(sharedWords({ panels: 'abcdef'.split('').map((code) => ({ code })) }, (c) => c)).toBe('a, b, c, d and 2 more'))
})

it('the ready-made boards as this writes them are the server\'s fixture (tests/test_terminal_shared_board.py takes each whole)', () => {
  const now = Object.fromEntries(STARTER_BOARDS.map((s) => [s.id, toShared(buildStarterBoard(defaultLayout(), s))]))
  now['a-table'] = A_TABLE
  if (globalThis.process?.env.WRITE_FIXTURE) fs.writeFileSync(FIXTURE, `${JSON.stringify(now, null, 1)}\n`)
  expect(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))).toEqual(now)
  expect(FUNCTIONS.length).toBeGreaterThan(100)
})

describe('a table\'s setup', () => {
  const table = (more = {}) => ({ filters: [{ key: 'universe', op: 'eq', value: 'uct' }, { key: 'price', op: 'lte', max: 50 }, { key: 'sector', op: 'in', values: ['Technology', 'Health Care'] }],
    sort: { key: 'rs_rank', dir: 'desc' }, columns: ['ticker', 'price', 'rs_rank'], indicators: ['ind:SECRET'], rest: {}, ...more })
  const CLEAN = { filters: table().filters, sort: table().sort, columns: table().columns }
  it('columns, order and conditions leave with the first TABLE panel, never its name or number', () => {
    const got = toShared(board({ code: 'GP' }, { code: 'TABLE', args: ['12'] }, { code: 'TABLE', args: ['13'] }), () => table())
    expect(got.panels).toEqual([{ code: 'GP' }, { code: 'TABLE', table: CLEAN }, { code: 'TABLE' }])
    expect(toShared(board({ code: 'TABLE', args: ['12'] })).panels).toEqual([{ code: 'TABLE' }])
  })
  it('the member\'s own stocks become the UCT universe', () => {
    for (const own of [{ key: 'tickers', op: 'in', values: ['SECRT'] }, { key: 'list', op: 'in', value: 'SECRET' }]) {
      const got = sharedTable(table({ filters: [own, { key: 'price', op: 'lte', max: 50 }] }))
      expect(JSON.stringify(got)).not.toContain('SECR')
      expect(got.filters).toEqual([{ key: 'universe', op: 'eq', value: 'uct' }, { key: 'price', op: 'lte', max: 50 }])
    }
  })
  it('a table that cannot leave whole does not leave', () => {
    for (const more of [{ rest: { logic: { all: [] } } }, { rest: { rank: {} } }, { filters: [{ key: 'scan', op: 'in', value: 'abc' }] },
      { filters: [{ key: 'price', op: 'lte', max: {} }] }, { filters: [{ key: 'a b', op: 'eq', value: 1 }] }, { columns: [] }]) expect(sharedTable(table(more))).toBeNull()
  })
  it('opening one hands back the table and an ordinary panel; a damaged one opens the board without it', () => {
    const shared = toShared(board({ code: 'TABLE' }), () => table())
    const got = fromShared(defaultLayout(), shared)
    expect(got.table).toEqual(CLEAN)
    expect(got.board.panels[0]).toMatchObject({ code: 'TABLE', args: [] })
    expect(fromShared(defaultLayout(), { ...shared, panels: [{ code: 'TABLE', table: { filters: 'x' } }] })).not.toHaveProperty('table')
  })
  it('the panel gets the same table back: conditions, order and columns', () => {
    expect(tableOfScreen(decodeSpec(tableLinkOf(CLEAN)))).toEqual({ ...CLEAN, indicators: [], rest: {} })
  })
  it('the fixture the server test reads is what this file writes', () => {
    expect(A_TABLE.panels[0]).toEqual({ code: 'TABLE', table: CLEAN })
    expect(toShared(board({ code: 'TABLE' }), () => table())).toEqual(A_TABLE)
  })
})
