import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/builtWidgets', () => ({ drillBuilt: vi.fn() }))
const { drillBuilt } = await import('../lib/builtWidgets')
const { isTradeList, tradeOfRow } = await import('./oneTrade')

const LIST = { view: 'list', sourceKey: 'closed_trades', def: { measures: [{ key: 'net_pnl' }, { key: 'total_r' }] }, measures: [{ fmt: 'money' }, { fmt: 'r' }], rows: [] }
const answer = rows => drillBuilt.mockResolvedValue({ ok: true, data: { rows } })
beforeEach(() => { drillBuilt.mockReset() })

describe('one row of a list of trades', () => {
  it('is a trade only where each row is one', () => {
    expect(isTradeList(LIST)).toBe(true)
    expect(isTradeList({ ...LIST, view: 'table' })).toBe(false)
    expect(isTradeList({ ...LIST, sourceKey: 'open_positions' })).toBe(false)
    expect(isTradeList({ ...LIST, def: { split: { by: 'symbol' } } })).toBe(false)
    expect(isTradeList(null)).toBe(false)
  })
  it('gives the page of the trade behind it', async () => {
    answer([{ id: 't-1', symbol: 'META', net: 10, r: 1 }])
    await expect(tradeOfRow(LIST, { label: 'META', label2: '2026-10-21' }, { v1: 10, v2: 1 })).resolves.toBe('/journal-2-0/trade/t-1')
    expect(drillBuilt).toHaveBeenCalledWith(LIST, { label: 'META', label2: '2026-10-21' })
  })
  it('tells two trades of one day apart by their result', async () => {
    answer([{ id: 't-1', net: 10, r: 1 }, { id: 't-2', net: -4.25, r: null }])
    await expect(tradeOfRow(LIST, {}, { v1: -4.25, v2: null })).resolves.toBe('/journal-2-0/trade/t-2')
  })
  it('says nothing where it cannot be sure, or nothing came back', async () => {
    answer([{ id: 't-1', net: 10, r: 1 }, { id: 't-2', net: 10, r: 1 }])
    await expect(tradeOfRow(LIST, {}, { v1: 10, v2: 1 })).resolves.toBeNull()
    answer([])
    await expect(tradeOfRow(LIST, {}, { v1: 10 })).resolves.toBeNull()
    drillBuilt.mockResolvedValue({ ok: false, code: 'failed' })
    await expect(tradeOfRow(LIST, {}, { v1: 10 })).resolves.toBeNull()
    drillBuilt.mockRejectedValue(new Error('offline'))
    await expect(tradeOfRow(LIST, {}, { v1: 10 })).resolves.toBeNull()
  })
})
