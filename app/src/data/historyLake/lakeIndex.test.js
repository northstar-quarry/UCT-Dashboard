// data/historyLake/lakeIndex.js — the lake index the page boot asks beside the first chart's bars (2026-11-29).
// INVARIANTS: (1) ONE spelling: the store's history source asks exactly `lakeIndexUrl(lakeSymbol(sym))`, and piece.js
// encodes symbols through the leaf; (2) the source ADOPTS the boot's answer for its first read of that URL (one request in
// all), once, within a window; (3) a failed boot ask is no answer (the source fetches); (4) nothing is asked where the
// lake is off.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  lakeIndexUrl, lakeSymbol, symbolPath, startBootLakeIndex, takeBootLakeIndex, __resetBootLakeIndexForTests,
  BOOT_LAKE_INDEX_ADOPT_WINDOW_MS, HIST_BASE,
} from './lakeIndex'
import { createHistorySource, HIST_BASE as SOURCE_BASE, lakeSymbol as sourceLakeSymbol } from './source'
import { encodeSymbol } from './piece'
import { historyLakeEnabled as feedEnabled } from '../barStore/historyFeed'
import { historyLakeEnabled } from './lakeIndex'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../../lib/prefsSession'

const doc = (symbol) => ({ symbol, v: 1, series: { 5: {} } })
const ok = (body) => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } })
const on = () => true

beforeEach(() => { __resetBootLakeIndexForTests(); __resetPrefsSessionForTests(); publishPrefsUser('A') })
afterEach(() => { vi.useRealTimers() })

describe('one spelling', () => {
  it('the source asks exactly the leaf URL, and re-exports the leaf\'s base and symbol rule', async () => {
    const urls = []
    const src = createHistorySource({ fetch: vi.fn(async (u) => { urls.push(String(u)); return ok(doc('BRK.B')) }) })
    await src.loadIndex('brk-b')
    expect(urls).toEqual([lakeIndexUrl(lakeSymbol('brk-b'))])
    expect(urls[0]).toBe('/api/hist/v1/index/s-BRK_2EB.json')
    expect(SOURCE_BASE).toBe(HIST_BASE)
    expect(sourceLakeSymbol).toBe(lakeSymbol)
    expect(feedEnabled).toBe(historyLakeEnabled)
  })
  it('piece.encodeSymbol is the leaf spelling, and still refuses an empty symbol', () => {
    expect(encodeSymbol('BF/B')).toBe(symbolPath('BF/B'))
    expect(() => encodeSymbol('')).toThrow()
  })
})

describe('the source adopts the boot ask', () => {
  it('one request in all: the boot\'s; the source sends nothing for that URL', async () => {
    const early = vi.fn(async () => ok(doc('SPY')))
    expect(startBootLakeIndex('spy', { fetchImpl: early, enabled: on })).toBe(lakeIndexUrl('SPY'))
    const late = vi.fn(async () => { throw new Error('the source must not ask again') })
    const src = createHistorySource({ fetch: late })
    expect((await src.loadIndex('SPY')).symbol).toBe('SPY')
    expect(early).toHaveBeenCalledTimes(1)
    expect(early.mock.calls[0][1]).toEqual({ credentials: 'same-origin' })   // the source's own init
    expect(late).not.toHaveBeenCalled()
  })
  it('one use: a later read (after the source forgets it) asks for itself', async () => {
    startBootLakeIndex('SPY', { fetchImpl: vi.fn(async () => ok(doc('SPY'))), enabled: on })
    const late = vi.fn(async () => ok(doc('SPY')))
    const src = createHistorySource({ fetch: late })
    await src.loadIndex('SPY')
    src.refreshIndex('SPY')
    await src.loadIndex('SPY')
    expect(late).toHaveBeenCalledTimes(1)
  })
  it('a failed boot ask is no answer: the source fetches and gets its own', async () => {
    startBootLakeIndex('SPY', { fetchImpl: vi.fn(async () => { throw new Error('offline') }), enabled: on })
    const late = vi.fn(async () => ok(doc('SPY')))
    expect((await createHistorySource({ fetch: late }).loadIndex('SPY')).symbol).toBe('SPY')
    expect(late).toHaveBeenCalledTimes(1)
  })
  it('an answer not adopted within the window is never handed out', () => {
    vi.useFakeTimers()
    startBootLakeIndex('SPY', { fetchImpl: vi.fn(async () => ok(doc('SPY'))), enabled: on })
    vi.advanceTimersByTime(BOOT_LAKE_INDEX_ADOPT_WINDOW_MS + 1)
    expect(takeBootLakeIndex(lakeIndexUrl('SPY'))).toBe(null)
  })
  it('another symbol is never handed the answer', async () => {
    startBootLakeIndex('SPY', { fetchImpl: vi.fn(async () => ok(doc('SPY'))), enabled: on })
    const late = vi.fn(async () => ok(doc('QQQ')))
    await createHistorySource({ fetch: late }).loadIndex('QQQ')
    expect(late).toHaveBeenCalledTimes(1)
    expect(takeBootLakeIndex(lakeIndexUrl('SPY'))).not.toBe(null)
  })
})

describe('when nothing is asked', () => {
  it('the lake off in this browser, or a second ask of the same symbol', () => {
    const f = vi.fn(async () => ok(doc('SPY')))
    expect(startBootLakeIndex('SPY', { fetchImpl: f, enabled: () => false })).toBe(null)
    expect(f).not.toHaveBeenCalled()
    expect(startBootLakeIndex('SPY', { fetchImpl: f, enabled: on })).not.toBe(null)
    expect(startBootLakeIndex('spy', { fetchImpl: f, enabled: on })).toBe(null)
  })
})

describe('no retained answers', () => {
  it('an untaken index answer is dropped when the window closes, its body released', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const url = startBootLakeIndex('SPY', { fetchImpl: vi.fn(async () => ({ ...ok(doc('SPY')), body: { cancel } })), enabled: on })
    await vi.advanceTimersByTimeAsync(BOOT_LAKE_INDEX_ADOPT_WINDOW_MS + 1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(takeBootLakeIndex(url)).toBe(null)
  })
})

describe('review of #3278: never across members (the edge answers by entitlement)', () => {
  it('asked for A, taken while B is the page member: nothing handed, the body released, the source asks for itself', async () => {
    const cancel = vi.fn()
    startBootLakeIndex('SPY', { fetchImpl: vi.fn(async () => ({ ...ok(doc('SPY')), body: { cancel } })), enabled: on, user: 'A' })
    publishPrefsUser('B')
    const late = vi.fn(async () => ok(doc('SPY')))
    expect((await createHistorySource({ fetch: late }).loadIndex('SPY')).symbol).toBe('SPY')
    expect(late).toHaveBeenCalledTimes(1)
    await Promise.resolve(); await Promise.resolve()
    expect(cancel).toHaveBeenCalledTimes(1)
  })
  it('no member named: nothing is asked', () => {
    __resetPrefsSessionForTests()
    const f = vi.fn()
    expect(startBootLakeIndex('SPY', { fetchImpl: f, enabled: on })).toBe(null)
    expect(f).not.toHaveBeenCalled()
  })
})

