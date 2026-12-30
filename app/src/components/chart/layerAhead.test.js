/**
 * The ticker a chart's hidden chart is first built on, beside what lists have named (components/chart/layerAhead.js, 2026-12-28; the waiting itself is in
 * pages/terminal/panels/ChartPanel.rows.test.jsx P9 to P11).
 *   E1 given once every waiting chart is ready, gone with the last of them
 *   E2 a list has named the rows around the security: nothing is given, and nothing of the list's is taken away
 *   E3 a list names its rows while the ticker stands: they stay when the wait ends
 *   E4 a ticker typed or rested on while it stands leads it, and is not taken for a list's row
 * Mutation proof: `listed` never looked at -> E2, E3 red; the typed ticker counted as a list's -> E4 red; every -> some -> E1 red.
 */
import { afterEach, beforeEach, expect, test } from 'vitest'
import { awaitLayer } from './layerAhead'
import { __resetScanForTests, __setNeighborFramesForTests, publishScanNeighbors, publishTypedNext, scanNeighborsFor } from './neighborFrames'

const open = new Set()
const wait = (sym, chart, ready) => { const stop = awaitLayer(sym, chart, ready); const end = () => { open.delete(end); stop() }; open.add(end); return end }
beforeEach(() => { __setNeighborFramesForTests(true); __resetScanForTests() })
afterEach(() => { for (const end of [...open]) end(); __setNeighborFramesForTests(null) })
const names = () => scanNeighborsFor('NVDA')
const one = {}, two = {}

test('E1 for all of them, until the last', () => {
  const end1 = wait('NVDA', one, true), end2 = wait('NVDA', two, false)
  end1(); end2()
  const a = wait('NVDA', one, true), b = wait('NVDA', two, false)
  expect(names(), 'one is not ready').toEqual([])
  b(); const c = wait('NVDA', two, true)
  expect(names()).toEqual(['SPY'])
  a()
  expect(names(), 'the other still waits').toEqual(['SPY'])
  c()
  expect(names()).toEqual([])
})
test('E2 beside a list', () => {
  publishScanNeighbors('NVDA', ['AMD', 'ARM'])
  const end = wait('NVDA', one, true)
  expect(names()).toEqual(['AMD', 'ARM'])
  end()
  expect(names()).toEqual(['AMD', 'ARM'])
})
test('E3 a list that comes later', () => {
  const end = wait('NVDA', one, true)
  publishScanNeighbors('NVDA', ['AMD', 'ARM'])
  end()
  expect(names()).toEqual(['AMD', 'ARM'])
})
test('E4 a typed ticker', () => {
  const end = wait('NVDA', one, true)
  publishTypedNext('NVDA', 'AMD')
  expect(names()).toEqual(['AMD', 'SPY'])
  end()
  expect(names()).toEqual(['AMD'])
})
