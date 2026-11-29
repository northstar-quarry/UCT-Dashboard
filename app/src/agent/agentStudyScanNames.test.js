// S5 scan.find: the server's saved-screen name match (api/services/uct_agent/study/names.py) is a port of the browser's
// (nl/match.js matchName, capabilities/screener.js resolveSaved). PARITY: the shared vectors in
// contract/studyScanNames.contract.json; tests/test_uct_agent_study_scan.py holds the server to the same rows.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchName, normText } from './nl/match'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const C = JSON.parse(fs.readFileSync(path.join(HERE, 'contract', 'studyScanNames.contract.json'), 'utf8'))

describe('studyScanNames contract (browser side)', () => {
  it('has rows for every tier', () => {
    const kinds = new Set(C.match.map(r => r.expect.kind))
    for (const k of ['exact', 'fuzzy', 'none']) expect(kinds.has(k)).toBe(true)
    const tiers = new Set(C.resolve.map(r => r.expect.tier))
    for (const t of ['exact', 'fuzzy', 'contains']) expect(tiers.has(t)).toBe(true)
  })
  for (const row of C.match) {
    it(`matchName(${JSON.stringify(row.query)}) is the server's answer`, () => {
      expect(matchName(row.query, C.names)).toEqual(row.expect)
    })
  }
  it('a several-way tie is a question, the same on both sides', () => {
    expect(matchName('gap ups', ['Gap Ups', 'gap ups'])).toEqual({ kind: 'several', names: ['Gap Ups', 'gap ups'] })
  })
  it('the browser tiers of `resolve` agree with matchName on the library names', () => {
    const names = C.library.map(s => s.name)
    for (const row of C.resolve.filter(r => r.expect.tier === 'fuzzy')) {
      const m = matchName(row.query, names)
      expect(m.kind === 'fuzzy' ? m.name : null).toBe(row.expect.name ?? null)
    }
    for (const row of C.resolve.filter(r => r.expect.tier === 'exact' && !/^(my|the) | (scan|screen)$/i.test(r.query))) {
      expect(names.filter(n => normText(n) === normText(row.query) || normText(n) === normText(`${row.query} screen`))).toEqual([row.expect.name])
    }
  })
})
