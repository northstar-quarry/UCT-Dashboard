// The Options Flow widget parses and normalises an answer once (2026-12-02, zero-network item 6): optionsFlowParsed.js
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rowsOf, parsedOnce, TEXT_KEEP, __resetOptionsFlowParsedForTests } from './optionsFlowParsed'

beforeEach(() => { __resetOptionsFlowParsedForTests() })

describe('OP1 rowsOf: one normalise per answer object', () => {
  it('the same object: once, and the same rows array; a new object: once more', () => {
    const normalise = vi.fn((d) => d.rows.map((r) => ({ id: r })))
    const a = { kind: 'csv', rows: [1, 2] }
    const first = rowsOf(a, normalise)
    expect(rowsOf(a, normalise)).toBe(first)
    expect(rowsOf(a, normalise)).toBe(first)
    expect(normalise).toHaveBeenCalledTimes(1)
    const b = { kind: 'csv', rows: [1, 2] }                      // equal content, another object (a new answer)
    expect(rowsOf(b, normalise)).not.toBe(first)
    expect(normalise).toHaveBeenCalledTimes(2)
    expect(rowsOf(a, normalise)).toBe(first)                     // back on the first: still not normalised again
    expect(normalise).toHaveBeenCalledTimes(2)
  })
  it('each object answers its own rows; nothing and a non-object answer no rows', () => {
    const normalise = (d) => d.rows.map((r) => r.toUpperCase())
    const nvda = { rows: ['nvda'] }
    const amd = { rows: ['amd'] }
    expect(rowsOf(nvda, normalise)).toEqual(['NVDA'])
    expect(rowsOf(amd, normalise)).toEqual(['AMD'])
    expect(rowsOf(nvda, normalise)).toEqual(['NVDA'])
    expect(rowsOf(null, normalise)).toEqual([])
    expect(rowsOf(undefined, normalise)).toEqual([])
    expect(rowsOf({ rows: [] }, () => null)).toEqual([])
  })
})

describe('OP2 parsedOnce: an unchanged poll parses nothing', () => {
  const U = (s) => `/api/flow/ticker/${s}?source=stocks&days=1`
  it('the same text of the same URL: one parse, the same object; a changed text: parsed again', () => {
    const parse = vi.fn((t) => ({ kind: 'csv', rows: t.split('\n') }))
    const first = parsedOnce(U('NVDA'), 'h\n1', parse)
    expect(parsedOnce(U('NVDA'), 'h\n1', parse)).toBe(first)
    expect(parse).toHaveBeenCalledTimes(1)
    const next = parsedOnce(U('NVDA'), 'h\n1\n2', parse)
    expect(next).not.toBe(first)
    expect(next.rows).toEqual(['h', '1', '2'])
    expect(parse).toHaveBeenCalledTimes(2)
    expect(parsedOnce(U('NVDA'), 'h\n1', parse)).not.toBe(first)   // only the LAST text of a URL is kept
    expect(parse).toHaveBeenCalledTimes(3)
  })
  it('the same text under another URL is another symbol: parsed for itself, never shared', () => {
    const parse = vi.fn((t) => ({ rows: [t] }))
    const nvda = parsedOnce(U('NVDA'), 'same', parse)
    const amd = parsedOnce(U('AMD'), 'same', parse)
    expect(amd).not.toBe(nvda)
    expect(parse).toHaveBeenCalledTimes(2)
  })
  it('keeps the last text of TEXT_KEEP URLs, the least recently used out first', () => {
    const parse = vi.fn((t) => ({ t }))
    for (let i = 0; i < TEXT_KEEP; i++) parsedOnce(U(`S${i}`), 'x', parse)
    parsedOnce(U('S0'), 'x', parse)                               // used: now the most recent
    parsedOnce(U('NEW'), 'x', parse)                              // one past the cap: S1 goes
    const n = parse.mock.calls.length
    parsedOnce(U('S0'), 'x', parse)
    expect(parse).toHaveBeenCalledTimes(n)
    parsedOnce(U('S1'), 'x', parse)
    expect(parse).toHaveBeenCalledTimes(n + 1)
  })
})

describe('OP3 the widget goes through both', () => {
  it('OptionsFlowWidget.jsx normalises through rowsOf and parses through parsedOnce, and nowhere else', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, 'OptionsFlowWidget.jsx'), 'utf8').replace(/\/\/.*$/gm, '')
    expect(src.includes('rowsOf(data, normaliseAnswer)')).toBe(true)
    expect(src.match(/parseCSV\(/g)?.length, 'parseCSV is called outside parsedOnce').toBe(1)
    expect(/parsedOnce\(url, text, \(t\) => \(\{ kind: 'csv', rows: parseCSV\(t\) \}\)\)/.test(src)).toBe(true)
    expect(src.match(/\.map\(normCsv\)/g)?.length).toBe(1)
    expect(src.match(/\.map\(normAlert\)/g)?.length).toBe(1)
  })
})
