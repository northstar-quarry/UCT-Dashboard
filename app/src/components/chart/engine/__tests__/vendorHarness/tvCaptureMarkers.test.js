// tools/vendor_harness/tv_capture.js · readStrategyMarkers, against a STAND-IN orders pane view (not the vendor).
//
// MK-LOOK-3 (2026-12-11): a sell exit and a sell ENTRY filling at one bar and one price (mk3-fill-order S10,
// s1q-q-s1d-close-and-enter) matched two buckets when an order was matched by bar + price alone, and the whole
// markers read was refused. An order's bucket is its own identity (`e` entry command, `b` buy), and the item's label
// is its comment `c`. The stand-in fills `_items` the way TradingView's view does (one item per filled order, in
// order, bucketed by role and side), so the test runs the snippet's real code path end to end.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { REPO } from './harness'

const SNIPPET = fs.readFileSync(path.join(REPO, 'tools/vendor_harness/tv_capture.js'), 'utf8')

function load() {
  window._exposed_chartWidgetCollection = { activeChartWidget: { value: () => ({ model: () => ({ model: () => ({}) }) }) } }
  expect((0, eval)(SNIPPET)).toMatch(/ready/)
  return window.__uctVH
}

// bars 0..9, high = 20 + i, low = 10 + i
const BARS = Array.from({ length: 10 }, (_, i) => [1700000000 + i * 86400, 15 + i, 20 + i, 10 + i, 15 + i, 100])

function standIn(orders, idx, { relabel = null, viewIdx = null } = {}) {
  const P = {
    _updateImpl() {
      const ts = this._model.timeScale()
      const ps = this._series.priceScale()
      for (const [i, o] of this._study.ordersData().entries()) {
        const bucket = o.e === true ? (o.b ? 'entryBuy' : 'entrySell') : 'exit'
        const bi = (viewIdx || this._study.barsIndexes())[i]
        const bar = BARS[bi]
        const tip = o.b ? bar[3] : bar[2]
        this._items[bucket].push({
          orderPoint: { x: ts.indexToCoordinate(bi), y: ps.priceToCoordinate(tip) + (o.b ? 11 : -11) },
          pricePoint: { x: ts.indexToCoordinate(bi), y: ps.priceToCoordinate(o.p) },
          label: relabel && relabel[i] !== undefined ? relabel[i] : o.c, qty: (o.b ? '+' : '-') + o.q, pos: o.b ? 'below' : 'above', type: o.b ? 'buy' : 'sell',
        })
      }
    },
    _strategyOrdersRenderer() { return { _data: { buyColor: '#2962FF', sellColor: '#FF1744', exitColor: '#D500F9', labelColor: '#000000', bgColor: 'white', orderArrow: {}, priceArrow: {}, text: {} } } },
    _labelAndQtyVisibility() { return [true, true] },
  }
  const pv = Object.create(P)
  Object.assign(pv, { _orderArrow: {}, _priceArrow: {}, _previousFont: '', _text: {} })
  const ds = { _strategyOrdersPaneView: pv, ordersData: () => orders, barsIndexes: () => idx }
  const series = {
    bars: () => ({ firstIndex: () => 0, lastIndex: () => BARS.length - 1, valueAt: (i) => BARS[i] }),
    priceScale: () => ({ isInverted: () => false }),
  }
  const mm = { timeScale: () => ({ barSpacing: () => 2.5, width: () => 600 }) }
  return { ds, series, mm }
}

describe('readStrategyMarkers matches each fill to ITS bucket and label', () => {
  // S10's shape: long 2 entered on bar 3; on bar 6 a sell exit "A" and a sell entry "S10" fill at one price
  const ORDERS = [
    { b: true, e: true, c: 'P10', id: 'P10', p: 14, q: 2, tp: 'MARKET' },
    { b: false, e: false, c: 'A', id: 'A', p: 21, q: 2, tp: 'LIMIT' },
    { b: false, e: true, c: 'S10', id: 'S10', p: 21, q: 3, tp: 'LIMIT' },
    { b: true, e: null, c: 'Margin call', id: 'Close position order', p: 25, q: 1, tp: 'MARKET' },
  ]
  const IDX = [3, 6, 6, 9]

  it('a sell exit and a sell entry on one bar at one price both read, each in its own bucket', () => {
    const vh = load()
    const { ds, series, mm } = standIn(ORDERS, IDX)
    const r = vh._readStrategyMarkers(ds, series, mm, null)
    expect(r.status).toBe('ok')
    expect(r.markers.map((m) => [m.order, m.bucket, m.label, m.qty])).toEqual([
      [0, 'entryBuy', 'P10', '+2'], [1, 'exit', 'A', '-2'], [2, 'entrySell', 'S10', '-3'], [3, 'exit', 'Margin call', '+1'],
    ])
    // the output fields the rails read by name are all present
    for (const k of ['bucket', 'side', 'pos', 'time', 'fillPrice', 'tipAt', 'stackPx', 'label', 'qty']) expect(r.markers[1]).toHaveProperty(k)
    expect(r.markers[1].tipAt).toBe('high')
    vh.cleanup()
  })

  it('🔴 CONTROL: an item whose label is not the order\'s comment still refuses by name', () => {
    const vh = load()
    const { ds, series, mm } = standIn(ORDERS, IDX, { relabel: { 1: 'NOT-A' } })
    const r = vh._readStrategyMarkers(ds, series, mm, null)
    expect(r.status).toBe('refused')
    expect(r.reason).toMatch(/^mk-look:unmatched: order 1 \(exit\) matched 0 buckets/)
    vh.cleanup()
  })

  it('🔴 CONTROL: a fill with no item on its bar refuses by name', () => {
    const vh = load()
    const { ds, series, mm } = standIn(ORDERS, IDX, { viewIdx: [3, 6, 7, 9] }) // the view drew S10 on bar 7, the order says 6
    const r = vh._readStrategyMarkers(ds, series, mm, null)
    expect(r.status).toBe('refused')
    expect(r.reason).toMatch(/^mk-look:unmatched: order 2 \(entrySell\) matched 0 buckets/)
    vh.cleanup()
  })
})
