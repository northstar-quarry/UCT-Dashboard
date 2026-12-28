// METR (2026-12-23): the code in the registry, its argument words, and the copies args.js keeps, pinned to their owner;
// and the panel's metrics, held to the server's own list.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { COLUMN_DEFS } from '../screener/columnDefs'
import { ARG_KINDS, METR_MAX_PEERS, METR_WORDS, applyArgs } from './args'
import { BY_CODE, FUNCTIONS, codesForWords, isCode, variantFor } from './functions'
import parseCommand from './parseCommand'
import { PANEL_IMPORTERS } from './panels'
import { writeBackCommand } from './panels/commandWriteBack'
import { metrCommandArgs, normChoice } from './panels/metricHistoryModel'
import * as words from './panels/metricHistoryWords'

const repo = (...p) => fs.readFileSync(path.join(process.cwd(), '..', ...p), 'utf8')
const run = (tokens) => applyArgs(BY_CODE.METR.ticker, tokens)

describe('METR in the registry', () => {
  it('is registered once, for one stock, and its panel loads', () => {
    expect(FUNCTIONS.filter((f) => f.code === 'METR')).toHaveLength(1)
    expect(variantFor('METR', true)).toMatchObject({ scope: 'ticker' })
    expect(variantFor('METR', false)).toEqual({ variant: null, reason: 'needs-ticker' })
    expect(typeof PANEL_IMPORTERS.MetricHistory).toBe('function')
    expect(codesForWords('metric history')[0]).toBe('METR')
  })

  it('neither the code nor any metric word is a stock in the site\'s universe, or another function', () => {
    const universe = new Set(JSON.parse(repo('api', 'data', 'cap_universe.json')))
    expect(universe.has('NVDA')).toBe(true)
    expect(universe.has('METR')).toBe(false)
    expect([...METR_WORDS].filter((w) => universe.has(w) || isCode(w))).toEqual([])
  })

  it('args.js holds the panel\'s own words and limit', () => {
    expect([...METR_WORDS].sort()).toEqual(words.METR_METRICS.map((m) => m.word).sort())
    expect(METR_MAX_PEERS).toBe(words.METR_MAX_PEERS)
    for (const w of words.METR_SPANS) expect(ARG_KINDS.chartSpan.parse(w)).toBe(w)
    for (const [w, k] of Object.entries(words.METR_GROUPS)) expect(ARG_KINDS.metrGroup.parse(w)).toBe(k)
  })

  it('reads a metric, a span, a group and other stocks in any order', () => {
    const want = { metric: 'PE', span: '10Y', group: 'industry', peers: ['AMD', 'AVGO'] }
    expect(run(['PE', '10Y', 'AMD', 'INDUSTRY', 'AVGO']).props).toEqual(want)
    expect(run(['AMD', 'INDUSTRY', 'AVGO', '10Y', 'PE']).props).toEqual(want)
    expect(run(['PE', 'NONSENSE!']).ignored).toEqual(['NONSENSE!'])
    expect(run(['A', 'B', 'C', 'D', 'E']).props.peers).toBeUndefined()
    expect(parseCommand('NVDA METR PE 10Y AMD')).toMatchObject({ sym: 'NVDA', code: 'METR' })
    expect(parseCommand('METR NVDA AMD')).toMatchObject({ sym: 'NVDA', code: 'METR' })
  })

  it('every choice writes back into the command and reads back the same', () => {
    for (const m of words.METR_METRICS) {
      const choice = normChoice({ metric: m.key, span: '10Y', group: 'sector', peers: ['AMD', 'BRK-B'] }, 'NVDA')
      const cmd = writeBackCommand('METR', metrCommandArgs(choice), 'NVDA')
      expect(cmd, m.key).toBeTruthy()
      expect(normChoice(run(cmd.split(' ').slice(2)).props, 'NVDA')).toEqual(choice)
    }
    expect(metrCommandArgs(normChoice({}, 'NVDA'))).toEqual([])
  })
})

describe('METR\'s metrics are the server\'s', () => {
  it('every metric is a Screener column with a format, and every column the server draws has a name here', () => {
    const src = repo('api', 'services', 'metric_history.py')
    const list = (from, to) => [...src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from))).matchAll(/"([a-z0-9_]+)"/g)].map((x) => x[1])
    const mine = list('COLUMNS = (', '\n)')
    const notDrawn = new Set(list('NOT_DRAWN = frozenset({', '})'))
    const readsSrc = repo('api', 'services', 'screener_series.py')
    // READS alone, as `drawn_columns()` takes it: SHARED_READS, the list after it, is for formulas and is not offered here
    const [first, next] = ['\nREADS: ', '\nSHARED_READS: '].map((name) => readsSrc.indexOf(name))
    expect(first > 0 && next > first).toBe(true)
    const reads = [...readsSrc.slice(first, next).matchAll(/^ {4}"([a-z0-9_]+)": \(/gm)].map((x) => x[1])
    expect(reads.length).toBeGreaterThan(40)
    const drawn = [...new Set([...mine, ...reads.filter((k) => !notDrawn.has(k))])].sort()
    expect(words.METR_METRICS.map((m) => m.key).sort()).toEqual(drawn)
    expect(words.METR_METRICS.filter((m) => !COLUMN_DEFS[m.key]?.fmt).map((m) => m.key)).toEqual([])
  })
})
