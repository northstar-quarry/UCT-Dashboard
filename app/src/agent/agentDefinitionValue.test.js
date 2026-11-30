// H15 "Everywhere" — the Compass answers "what does my Tight Pullback say on NVDA?" (`capabilities/definitionValue.js`).
//
// CLAIMED, each against an in-memory server (the member's list, the server's column catalog, the cells):
//   * the value is the SERVER's cell for that indicator's outputs on that symbol, dated on its closed bar; a signal reads
//     Yes / No; a refused cell says the server's word and sentence and NO number;
//   * the outputs asked are exactly the ones the server's catalog names for that indicator (never another member's);
//   * the proof line is G10's own words for that definition (`proofOf` + `PIT_TEXT`), not restated;
//   * a word that is not a ticker, an unknown name, two names the words could mean and a lapsed plan are each refused
//     by name, and nothing is computed;
//   * it is a read the planner may pick on every page, with no instant-path phrase reader (the phrase freeze).
import { describe, it, expect, beforeEach } from 'vitest'
import {
  resolveIndicator, answerValue, setDefinitionValueDeps, REFUSALS, CAPABILITY, registerDefinitionValueCapability,
} from './capabilities/definitionValue'
import { getCapability } from './capabilities'
import { proofOf, PIT_TEXT } from '../components/chart/engine/proofBadges'

const SMA3 = { type: 'call', name: 'sma', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 3 }] }
const doc = (name, shortName = null, plots = [{ key: 'value', style: 'line', role: 'primary' }]) => ({
  schemaVersion: 1, version: 1, meta: { name, ...(shortName ? { shortName } : {}) },
  compute: { kind: 'ast', ast: SMA3 }, placement: { target: 'overlay' }, plots, inputs: [],
})
const TP = { def_id: 'u_0123456789ab', definition: doc('Tight Pullback', 'TP', [{ key: 'value', style: 'line' }, { key: 'fire', style: 'markers' }]) }
const RS = { def_id: 'u_aaaaaaaaaaaa', definition: doc('RS Line') }
const RS2 = { def_id: 'u_bbbbbbbbbbbb', definition: doc('RS Line Weekly') }
const OTHER = 'u_ffffffffffff'   // another member's id: never in this member's catalog

function server({ rows = [TP, RS, RS2], listStatus = 200, cells = {} } = {}) {
  const asked = []
  const catalog = [
    { key: `ind:${TP.def_id}.value`, label: 'TP: value', group: 'Your indicators' },
    { key: `ind:${TP.def_id}.fire`, label: 'TP: fire', group: 'Your indicators' },
    { key: `ind:${RS.def_id}.value`, label: 'RS Line', group: 'Your indicators' },
    { key: `ind:${RS2.def_id}.value`, label: 'RS Line Weekly', group: 'Your indicators' },
    { key: 'ind:h:rsi', label: 'RSI', group: 'UCT indicators' },
  ]
  setDefinitionValueDeps({
    readRows: async () => (listStatus === 200 ? { ok: true, rows } : { ok: false, status: listStatus }),
    readCatalog: async () => ({ ok: true, columns: catalog }),
    readColumns: async (keys, sym) => {
      asked.push({ keys, sym })
      return Object.fromEntries(keys.map((k) => [k, { label: k, cells: { [sym]: cells[k] } }]))
    },
  })
  return asked
}

beforeEach(() => { setDefinitionValueDeps(null) })

describe('the sentence', () => {
  it('names one indicator, or refuses: two it could mean is never a pick', () => {
    const rows = [TP, RS, RS2].map((r) => ({ def_id: r.def_id, name: r.definition.meta.name, shortName: r.definition.meta.shortName || null }))
    expect(resolveIndicator('tight pullback', rows).row.def_id).toBe(TP.def_id)
    expect(resolveIndicator('TP', rows).row.def_id).toBe(TP.def_id)
    expect(resolveIndicator('rs line', rows).row.def_id).toBe(RS.def_id)          // the exact name wins over a longer one
    expect(resolveIndicator('weekly', rows).row.def_id).toBe(RS2.def_id)
    expect(resolveIndicator('rs', rows)).toEqual({ ok: false, reason: 'ambiguous', names: ['RS Line', 'RS Line Weekly'] })
    expect(resolveIndicator('breakout', rows)).toEqual({ ok: false, reason: 'notFound' })
  })
})

describe('the answer', () => {
  it('is the server\'s cell for every output the catalog names, on the newest closed bar', async () => {
    const asked = server({ cells: {
      [`ind:${TP.def_id}.value`]: { state: 'value', value: 198.004, t: '2026-11-27' },
      [`ind:${TP.def_id}.fire`]: { state: 'signal', fired: true, t: '2026-11-27' },
    } })
    const a = await answerValue({ indicator: 'Tight Pullback', ticker: 'nvda' })
    expect(asked).toEqual([{ keys: [`ind:${TP.def_id}.value`, `ind:${TP.def_id}.fire`], sym: 'NVDA' }])
    expect(asked[0].keys.some((k) => k.includes(OTHER))).toBe(false)
    const lines = a.text.split('\n')
    expect(lines[0]).toBe('Your “Tight Pullback” on NVDA, on the newest closed daily bar:')
    expect(lines[1]).toBe('• value: 198.0 (on the 2026-11-27 close).')
    expect(lines[2]).toBe('• fire: Yes (on the 2026-11-27 close).')
    const p = proofOf(TP.definition, {})
    expect(lines[3]).toBe(`Proof: ${p.verdict.label} · ${PIT_TEXT[p.pointInTime.state]}.`)
    expect(a.table.rows).toEqual([{ output: 'value', reads: '198.0', bar: '2026-11-27' }, { output: 'fire', reads: 'Yes', bar: '2026-11-27' }])
  })

  it('a refused cell says the server\'s word and sentence, and never a number', async () => {
    const why = 'the newest daily bar on this server is 2026-11-24; the next session\'s was due 2026-11-25 and is still missing'
    server({ cells: { [`ind:${RS.def_id}.value`]: { state: 'refused', reason: 'data-late', word: 'Late', why } } })
    const a = await answerValue({ indicator: 'RS Line', ticker: 'AMD' })
    expect(a.text.split('\n')[1]).toBe(`• RS Line: Late — ${why}. No value is stated.`)
    expect(a.table.rows[0].reads).toBe('Late')
    expect(a.text.split('\n').slice(1, 2).join(' ')).not.toMatch(/\d+\.\d{2}\b/)
  })

  it('refuses by name, and computes nothing, when it cannot name one indicator on one ticker', async () => {
    let asked = server()
    expect(await answerValue({ indicator: 'Tight Pullback', ticker: 'not a ticker' })).toBe(REFUSALS.noSymbol('not a ticker'))
    expect(await answerValue({ indicator: 'Breakout', ticker: 'NVDA' })).toBe(REFUSALS.notFound('Breakout'))
    expect(await answerValue({ indicator: 'RS', ticker: 'NVDA' })).toBe(REFUSALS.ambiguous('RS', ['RS Line', 'RS Line Weekly']))
    expect(await answerValue({ indicator: '', ticker: 'NVDA' })).toBe(REFUSALS.noIndicator())
    expect(asked).toEqual([])
    asked = server({ listStatus: 402 })
    expect(await answerValue({ indicator: 'Tight Pullback', ticker: 'NVDA' })).toBe(REFUSALS.paid())
    asked = server({ listStatus: 500 })
    expect(await answerValue({ indicator: 'Tight Pullback', ticker: 'NVDA' })).toBe(REFUSALS.unreadable(500))
    expect(asked).toEqual([])
  })
})

describe('the capability', () => {
  it('is a read offered on every page, for the planner only (no instant-path claim)', () => {
    registerDefinitionValueCapability()
    const cap = getCapability(CAPABILITY)
    expect(cap.query).toBe(true)
    expect(cap.surfaces).toEqual(['*'])
    expect(cap.target).toBe('market')
    expect(cap.fast).toBe(undefined)
    expect(cap.args.required.sort()).toEqual(['indicator', 'ticker'])
  })
})
