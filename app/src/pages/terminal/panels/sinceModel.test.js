import { describe, it, expect } from 'vitest'
import { readSince, sinceUrl, sinceSpan, SINCE_WORDS, SINCE_GROUPS } from './sinceModel'
import { ARG_KINDS } from '../args'
import { isCode } from '../functions'

const c = (group, text) => ({ group, tone: 'up', text })
const BODY = { rows: [
  { symbol: 'AAA', move: 2, changes: [c('price', 'x'), c('ratings', 'y')] },
  { symbol: 'BBB', move: null, changes: [c('reports', 'Reported earnings')] },
  { symbol: 'CCC', move: 1, changes: [] },
], absent: ['ZZZ'] }

describe('SINCE model', () => {
  it('a report leads, then the most changes; quiet and missing names are named', () => {
    const r = readSince(BODY)
    expect(r.changed.map((x) => x.sym)).toEqual(['BBB', 'AAA'])
    expect([r.quiet, r.absent]).toEqual([['CCC'], ['ZZZ']])
    expect(r.groups.map((g) => [g.id, g.n])).toEqual([['reports', 1], ['price', 1], ['ratings', 1]])
  })
  it('one kind of change keeps only those changes, and a filtered-out name is not called quiet', () => {
    const r = readSince(BODY, 'price')
    expect(r.changed.map((x) => [x.sym, x.changes.length])).toEqual([['AAA', 1]])
    expect(r.quiet).toEqual(['CCC'])
  })
  it('nothing readable is nothing, never a crash', () => {
    for (const b of [null, {}, { rows: 'x' }]) expect(readSince(b).changed).toEqual([])
  })
  it('the address is the same for the same names, and none without names', () => {
    expect(sinceUrl(['nvda', 'AAPL', 'NVDA'], 'week')).toBe('/api/research/since?symbols=AAPL%2CNVDA&span=week')
    expect(sinceUrl([], 'day')).toBe(null)
    expect(sinceSpan('year')).toBe('day')
  })
  it("the command's words are the model's, and none is a command", () => {
    for (const [w, id] of Object.entries(SINCE_WORDS)) expect([w, ARG_KINDS.sinceSpan.parse(w), isCode(w)]).toEqual([w, id, false])
    expect(new Set(SINCE_GROUPS.map((g) => g.id)).size).toBe(7)
  })
})
