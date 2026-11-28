// The new-panels batch (2026-11-28): CAP, CIQ, NHNL, DLST, ECOS in the registry, their argument kinds (args.js's
// copies pinned to the models that own the words), how the commands parse, the write-back, the share classes, and
// that no code is a stock the site follows or takes another code's spelling.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { ARG_KINDS, CHART_SPAN_WORDS, ECON_SYMBOL_RE, applyArgs } from './args'
import { BY_CODE, FUNCTIONS, isCode } from './functions'
import { isTickerCollision } from './grammar'
import parseCommand from './parseCommand'
import { rankCandidates } from './ranking'
import { PANEL_IMPORTERS } from './panels'
import { writeBackCommand } from './panels/commandWriteBack'
import { shareClassOf } from './share/shareRule'
import { SPAN_LABELS, SPAN_YEARS } from './panels/seriesLineModel'
import { ECOS_SYMBOL_RE } from './panels/econSeriesModel'
import { capCommandArgs } from './panels/capModel'
import { ecosCommandArgs } from './panels/econSeriesModel'

const CODES = ['CAP', 'CIQ', 'NHNL', 'DLST', 'ECOS']
const universe = () => new Set(JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'api', 'data', 'cap_universe.json'), 'utf8')))

describe('the five codes in the registry', () => {
  it('each registered once, with its panel and no switch in the registry (each panel says when its data is off)', () => {
    for (const c of CODES) expect([c, FUNCTIONS.filter((f) => f.code === c).length]).toEqual([c, 1])
    expect(BY_CODE.CAP.ticker).toEqual({ panel: 'MarketCapHistory', args: [{ kind: 'chartSpan', prop: 'span' }] })
    expect(BY_CODE.CAP.market).toBeUndefined()
    expect(BY_CODE.CIQ.ticker).toEqual({ panel: 'ChartIq' })
    expect(BY_CODE.NHNL.market).toEqual({ panel: 'NewHighsLows' })
    expect(BY_CODE.DLST.ticker).toEqual({ panel: 'Delisted' })
    expect(BY_CODE.DLST.market).toEqual({ panel: 'Delisted' })
    expect(BY_CODE.ECOS.market).toEqual({ panel: 'EconSeries', args: [{ kind: 'econSymbol', prop: 'symbol' }, { kind: 'chartSpan', prop: 'span' }] })
    for (const name of ['MarketCapHistory', 'ChartIq', 'NewHighsLows', 'Delisted', 'EconSeries']) expect(typeof PANEL_IMPORTERS[name]).toBe('function')
    for (const c of CODES) expect([c, BY_CODE[c].ticker?.flag, BY_CODE[c].market?.flag]).toEqual([c, undefined, undefined])
  })

  it('no code is a stock the site follows, and each finds itself first', () => {
    const u = universe()
    expect(u.has('NVDA')).toBe(true)
    for (const c of CODES) {
      expect([c, u.has(c), isTickerCollision(c)]).toEqual([c, false, false])
      expect(rankCandidates(c, { limit: 6 })[0]).toMatchObject({ kind: 'function', value: c })
    }
    // the codes nearest CAP and CIQ keep their own spelling
    for (const c of ['CAL', 'CF', 'CN', 'CHK', 'HILO', 'H52', 'ECON', 'DES']) expect(rankCandidates(c, { limit: 6 })[0]).toMatchObject({ kind: 'function', value: c })
  })

  it('the share classes: ECOS public (the econ agencies), CAP / CIQ / NHNL derived, DLST vendor', () => {
    expect(CODES.map(shareClassOf)).toEqual(['derived', 'derived', 'derived', 'vendor', 'public'])
  })
})

describe('the arguments', () => {
  it('the span words are the shared model\'s, word for word; ALL and MAX (listed stocks) are not span words', () => {
    expect(Object.keys(CHART_SPAN_WORDS)).toEqual(Object.keys(SPAN_YEARS))
    for (const [w, v] of Object.entries(CHART_SPAN_WORDS)) {
      expect(v).toBe(w)
      expect(ARG_KINDS.chartSpan.describe(v).toLowerCase()).toBe(SPAN_LABELS[w].toLowerCase())
    }
    const u = universe()
    for (const w of Object.keys(CHART_SPAN_WORDS)) expect([w, isCode(w), u.has(w)]).toEqual([w, false, false])
    for (const no of ['ALL', 'MAX', '3Y', '', 'toString']) expect(ARG_KINDS.chartSpan.parse(no)).toBeNull()
  })

  it('the series symbol shape is the model\'s; no stock the site follows and no function code reads as a series', () => {
    expect(ECON_SYMBOL_RE.source).toBe(ECOS_SYMBOL_RE.source)
    for (const t of universe()) expect([t, ARG_KINDS.econSymbol.parse(t)]).toEqual([t, null])
    for (const f of FUNCTIONS) expect([f.code, ARG_KINDS.econSymbol.parse(f.code), ARG_KINDS.chartSpan.parse(f.code)]).toEqual([f.code, null, null])
    // the econ registry's own enabled symbols all read as series
    const reg = JSON.parse(fs.readFileSync(path.join(process.cwd(), '..', 'api', 'services', 'econ', 'registry', 'series.json'), 'utf8'))
    const enabled = (Array.isArray(reg) ? reg : reg.series).filter((s) => s.status === 'enabled').map((s) => s.symbol)
    expect(enabled.length).toBeGreaterThan(100)
    for (const s of enabled) expect([s, ARG_KINDS.econSymbol.parse(s)]).toEqual([s, s])
  })

  it('the commands parse and apply every token; a stray one is echoed', () => {
    const cap = parseCommand('NVDA CAP 10Y')
    expect(cap).toMatchObject({ ok: true, code: 'CAP', sym: 'NVDA' })
    expect(applyArgs(BY_CODE.CAP.ticker, cap.args)).toMatchObject({ props: { span: '10Y' }, ignored: [] })
    const ecos = parseCommand('ECOS USUNRATE 20Y')
    expect(ecos).toMatchObject({ ok: true, code: 'ECOS' })
    expect(applyArgs(BY_CODE.ECOS.market, ecos.args)).toMatchObject({ props: { symbol: 'USUNRATE', span: '20Y' }, ignored: [] })
    expect(applyArgs(BY_CODE.ECOS.market, ['NVDA']).ignored).toEqual(['NVDA'])
    expect(parseCommand('LEH DLST')).toMatchObject({ ok: true, code: 'DLST', sym: 'LEH' })
    expect(parseCommand('NHNL')).toMatchObject({ ok: true, code: 'NHNL' })
  })

  it('the panels\' chips write back a command the registry takes', () => {
    expect(writeBackCommand('CAP', capCommandArgs({ span: '20Y' }), 'NVDA')).toBe('NVDA CAP 20Y')
    expect(writeBackCommand('CAP', capCommandArgs({ span: '5Y' }), 'NVDA')).toBe('NVDA CAP')
    expect(writeBackCommand('ECOS', ecosCommandArgs({ symbol: 'USICSA', span: 'HISTORY' }))).toBe('ECOS USICSA HISTORY')
  })
})
