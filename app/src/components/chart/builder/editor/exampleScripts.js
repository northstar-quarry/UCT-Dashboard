// app/src/components/chart/builder/editor/exampleScripts.js
//
// ─── PROGRAMS TO START FROM (2026-12-30) ────────────────────────────────────────────────────────────
//
// THE GAP. "Write the code myself" opens on one average. What else a program can be (a dashboard, a map of colours, a
// projection past the last bar, a tested rule) was a list of functions to read, never something to open and change.
//
// WHAT THIS IS. One short program for each kind of display, written to be read: settings at the top, one idea each.
// `studio/ScriptExamples.jsx` lists them under the Code tab's editor and puts the chosen one in it. Nothing is saved.
//
// ⛔ EVERY ONE RUNS AND DRAWS. `exampleScripts.test.js` puts each through the real sandbox on made-up bars and checks what
// it shows against a second calculation. ⛔ Loaded on demand (`import()`): a member who never opens the list pays nothing.

export const EXAMPLE_SCRIPTS = Object.freeze([
  {
    id: 'dashboard', name: 'Dashboard', shows: 'A table with small charts and gauges: this symbol beside others you choose.',
    source: `indicator({
  name: 'Dashboard',
  pane: 'price',
  inputs: {
    one: { type: 'symbol', default: 'SPY', label: 'Compare with' },
    two: { type: 'symbol', default: 'QQQ', label: 'And with' },
    days: { type: 'int', default: 40, min: 10, max: 120, label: 'Bars in each small chart' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    range: { type: 'value', legend: true, label: 'Place in 252-bar range', format: 'percent' },
  },
  compute(bar) {
    // keep the newest values of a series in bar.state, for a small chart
    const keep = (name, value) => {
      const list = (bar.state[name] || []).concat([value]).slice(-bar.input.days)
      bar.state[name] = list
      return list
    }
    const change = (list) => {
      const first = list.find((v) => v !== null), last = list[list.length - 1]
      return first && last !== null ? (last / first - 1) * 100 : null
    }
    const say = (v, end = '%') => (v === null ? 'n/a' : (v > 0 && end === '%' ? '+' : '') + v.toFixed(1) + end)

    const own = keep('own', bar.close)
    const before = bar.past('close', 1)
    const moves = keep('moves', before === null ? null : bar.close - before)
    // the others, without the symbol already on the chart
    const others = [bar.input.one, bar.input.two].filter((t) => t !== bar.ticker).map((t) => [t, keep('sym ' + t, bar.symbol(t))])

    const rsi = bar.ta.rsi('close', 14)
    const high = bar.ta.highest('high', 252), low = bar.ta.lowest('low', 252)
    const range = high === null || high === low ? null : (bar.close - low) / (high - low) * 100

    if (bar.isLast) {
      bar.table('desk', null, [
        [{ text: 'Last ' + own.length + ' bars', span: 3, bold: true }],
        [bar.ticker || 'This symbol', { spark: { values: own, style: 'area', color: '#2962ff' } }, say(change(own))],
        ['Each bar', { spark: { values: moves, style: 'bars', color: '#26a69a', down: '#ef5350' } }, ''],
        ['RSI 14', { meter: rsi }, say(rsi, '')],
        ['252-bar range', { meter: range }, say(range)],
        ...others.map(([t, list]) => [t, { spark: list }, say(change(list))]),
      ])
    }
    return { range }
  },
})`,
  },
  {
    id: 'two-panes', name: 'Oscillator with signals on the candles', shows: 'RSI in its own pane, its crosses marked on the price chart.',
    source: `indicator({
  name: 'RSI with signals',
  pane: 'own',
  scale: { min: 0, max: 100 },
  inputs: {
    length: { type: 'int', default: 14, min: 2, max: 200, label: 'Length' },
    low: { type: 'float', default: 30, min: 1, max: 50, label: 'Oversold' },
    high: { type: 'float', default: 70, min: 50, max: 99, label: 'Overbought' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#a78bfa' },
    lowLine: { type: 'hline', price: 'low', color: '#787b86' },
    highLine: { type: 'hline', price: 'high', color: '#787b86' },
    // pane: 'price' draws this one on the candles
    up: { type: 'marker', label: 'Back above oversold', pane: 'price', position: 'below', shape: 'triangleUp', color: '#22d3ee' },
    down: { type: 'marker', label: 'Back below overbought', pane: 'price', position: 'above', shape: 'triangleDown', color: '#f59e0b' },
  },
  compute(bar) {
    const rsi = bar.ta.rsi('close', bar.input.length)
    return {
      rsi,
      up: bar.ta.crossover(rsi, bar.input.low),
      down: bar.ta.crossunder(rsi, bar.input.high),
    }
  },
})`,
  },
  {
    id: 'heatmap', name: 'Heatmap', shows: 'A band of colour for each length: which averages the price is above, over time.',
    source: `const ROWS = 10            // how many averages, one row each

const outputs = {}
for (let i = 0; i <= ROWS; i++) outputs['edge' + i] = { type: 'value' }
for (let i = 0; i < ROWS; i++) {
  outputs['row' + i] = { type: 'fill', between: ['edge' + i, 'edge' + (i + 1)], label: 'Row ' + (i + 1), color: '#787b86' }
}
outputs.above = { type: 'value', legend: true, label: 'Averages below the price', decimals: 0 }

indicator({
  name: 'Average heatmap',
  pane: 'own',
  inputs: {
    step: { type: 'int', default: 10, min: 1, max: 50, label: 'Bars added per row' },
  },
  data: [], symbols: [], timeframes: [],
  outputs,
  compute(bar) {
    const out = { edge0: 0, above: 0 }
    for (let i = 0; i < ROWS; i++) {
      const average = bar.ta.ema('close', (i + 1) * bar.input.step)
      out['edge' + (i + 1)] = i + 1
      if (average === null) { out['row' + i] = null; continue }
      const away = (bar.close / average - 1) * 100
      const strength = Math.round(60 + Math.min(1, Math.abs(away) / 10) * 195).toString(16).padStart(2, '0')
      out['row' + i] = (away >= 0 ? '#26a69a' : '#ef5350') + strength    // further away is a deeper colour
      if (away >= 0) out.above++
    }
    return out
  },
})`,
  },
  {
    id: 'projection', name: 'Projection', shows: 'Where price could go: many random paths past the last bar, and the middle half of them.',
    source: `indicator({
  name: 'Projection',
  pane: 'price',
  inputs: {
    ahead: { type: 'int', default: 20, min: 5, max: 60, label: 'Bars ahead' },
    paths: { type: 'int', default: 200, min: 20, max: 500, label: 'Paths' },
    look: { type: 'int', default: 100, min: 20, max: 500, label: 'Bars of history to draw from' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    middle: { type: 'value', legend: true, label: 'Middle path ends at' },
  },
  compute(bar) {
    if (!bar.isLast) return { middle: null }
    // each step of a path repeats the change of one past bar, picked at random
    const changes = []
    for (let k = 0; k < bar.input.look; k++) {
      const now = bar.past('close', k), before = bar.past('close', k + 1)
      if (now !== null && before) changes.push(now / before)
    }
    if (!changes.length) return { middle: null }
    const at = Array.from({ length: bar.input.ahead + 1 }, () => [])
    for (let p = 0; p < bar.input.paths; p++) {
      let price = bar.close
      at[0].push(price)
      for (let i = 1; i <= bar.input.ahead; i++) {
        price *= changes[Math.floor(Math.random() * changes.length)]
        at[i].push(price)
      }
    }
    // the value a share of the paths end below, bar by bar
    const line = (share) => at.map((list, i) => {
      const sorted = list.slice().sort((a, b) => a - b)
      return [bar.index + i, sorted[Math.floor(share * (sorted.length - 1))]]
    })
    const low = line(0.25), mid = line(0.5), high = line(0.75)
    bar.polyline('band', high.concat(low.slice().reverse()), { color: '#a78bfa', fill: '#a78bfa33', closed: true })
    bar.polyline('middle', mid, { color: '#a78bfa', width: 2 })
    const end = mid[mid.length - 1]
    bar.label('end', end[0], end[1], end[1].toFixed(2), { style: 'left', color: '#a78bfa', textColor: '#111111' })
    return { middle: end[1] }
  },
})`,
  },
  {
    id: 'levels', name: 'Levels that hold until broken', shows: 'Swing highs and lows as lines, each ended by the close that breaks it.',
    source: `indicator({
  name: 'Swing levels',
  pane: 'price',
  inputs: {
    side: { type: 'int', default: 5, min: 2, max: 50, label: 'Bars each side of a swing' },
    most: { type: 'int', default: 6, min: 1, max: 30, label: 'Most open levels each way' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    open: { type: 'value', legend: true, label: 'Open levels', decimals: 0 },
  },
  compute(bar) {
    const side = bar.input.side
    let levels = bar.state.levels || []
    // a swing is known only once 'side' bars have passed after it
    const high = bar.ta.pivothigh('high', side, side), low = bar.ta.pivotlow('low', side, side)
    if (high !== null) levels.push({ id: 'high' + bar.index, from: bar.index - side, price: high, up: true })
    if (low !== null) levels.push({ id: 'low' + bar.index, from: bar.index - side, price: low, up: false })
    levels = levels.filter((l) => {
      const broken = l.up ? bar.close > l.price : bar.close < l.price
      bar.line(l.id, l.from, l.price, bar.index, l.price, { color: l.up ? '#ef5350' : '#26a69a', style: broken ? 'dotted' : 'solid' })
      return !broken
    })
    // past the most, the oldest is taken off the chart
    for (const up of [true, false]) {
      while (levels.filter((l) => l.up === up).length > bar.input.most) {
        const oldest = levels.find((l) => l.up === up)
        bar.remove(oldest.id)
        levels = levels.filter((l) => l !== oldest)
      }
    }
    bar.state.levels = levels
    return { open: levels.length }
  },
})`,
  },
  {
    id: 'placed', name: 'Set by clicking the chart', shows: 'An anchored VWAP that starts at the bar you click, and a target you place at a price.',
    source: `indicator({
  name: 'Anchored VWAP',
  pane: 'price',
  inputs: {
    // once this is saved to the chart, its menu there has "Set Start on chart" and "Set Target on chart"; drag the target after
    start: { type: 'date', default: '2000-01-01', label: 'Start' },
    target: { type: 'price', label: 'Target' },         // no value (null) until it is placed
    width: { type: 'float', default: 1, min: 0, max: 5, label: 'Band width' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    vwap: { type: 'line', label: 'Anchored VWAP', color: '#22d3ee', width: 2 },
    upper: { type: 'line', label: 'Upper band', color: '#787b86' },
    lower: { type: 'line', label: 'Lower band', color: '#787b86' },
    target: { type: 'line', label: 'Target', color: '#f59e0b' },
    reached: { type: 'marker', label: 'Target reached', position: 'above', shape: 'circle', color: '#f59e0b' },
    left: { type: 'value', legend: true, label: 'Left to target', format: 'percent' },
  },
  compute(bar) {
    if (bar.session.day < bar.input.start) return {}
    const s = bar.state
    const price = (bar.high + bar.low + bar.close) / 3
    s.volume = (s.volume || 0) + bar.volume
    s.sum = (s.sum || 0) + price * bar.volume
    s.squares = (s.squares || 0) + price * price * bar.volume
    if (!s.volume) return {}
    const vwap = s.sum / s.volume
    const band = bar.input.width * Math.sqrt(Math.max(0, s.squares / s.volume - vwap * vwap))

    const target = bar.input.target
    const reached = target !== null && !s.done && bar.low <= target && bar.high >= target
    if (reached) {
      s.done = true                                      // said once, at the first bar that touches it
      bar.alert(bar.ticker + ' reached ' + target.toFixed(2))
    }
    return { vwap, upper: vwap + band, lower: vwap - band, target, reached,
      left: target === null ? null : (target / bar.close - 1) * 100 }
  },
})`,
  },
  {
    id: 'trade-plan', name: 'Trade planner', shows: 'Entry, stop and target you place and drag on the chart: the shares, the risk and the reward follow.',
    source: `indicator({
  name: 'Trade plan',
  pane: 'price',
  inputs: {
    // set each from this indicator's menu on the chart, then drag its handle at the right edge
    entry: { type: 'price', label: 'Entry' },
    stop: { type: 'price', label: 'Stop' },
    target: { type: 'price', label: 'Target' },
    account: { type: 'int', default: 100000, min: 1, max: 1000000000, label: 'Account' },
    risk: { type: 'float', default: 1, min: 0.01, max: 100, label: 'Risk, % of account' },
    most: { type: 'float', default: 25, min: 1, max: 100, label: 'Largest position, % of account' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    entry: { type: 'line', label: 'Entry', color: '#e5e9f0' },
    stop: { type: 'line', label: 'Stop', color: '#ef5350' },
    target: { type: 'line', label: 'Target', color: '#26a69a' },
    shares: { type: 'value', legend: true, label: 'Shares', decimals: 0 },
  },
  compute(bar) {
    const { entry, stop, target, account, risk, most } = bar.input
    const before = bar.past('close')
    for (const [name, price] of [['entry', entry], ['stop', stop], ['target', target]]) {
      // said on the bar whose close moves to the other side of the price
      if (price !== null && before !== null && (before < price) !== (bar.close < price)) {
        bar.alert(bar.ticker + ' crossed the ' + name + ' at ' + price.toFixed(2))
      }
    }

    const per = entry === null || stop === null ? 0 : Math.abs(entry - stop)
    const shares = per ? Math.floor(Math.min(account * risk / 100 / per, account * most / 100 / entry)) : null
    if (bar.isLast) {
      const money = (v) => '$' + Math.round(v).toLocaleString()
      const rows = shares === null ? [['Set Entry and Stop on the chart']] : [
        ['Shares', String(shares)],
        ['Cost', money(shares * entry)],
        ['Risk', money(shares * per) + ' (' + (per / entry * 100).toFixed(1) + '%)'],
      ]
      if (shares !== null && target !== null) {
        const gain = (target - entry) * Math.sign(entry - stop)     // a stop above the entry is a short
        rows.push(['Reward', { text: (gain / per).toFixed(1) + ' R', color: gain > 0 ? '#26a69a' : '#ef5350' }])
      }
      bar.table('plan', 'top_right', rows)
    }
    return { entry, stop, target, shares }
  },
})`,
  },
  {
    id: 'candles', name: 'Candles of your own', shows: 'Heikin Ashi candles drawn in place of the chart’s.',
    source: `indicator({
  name: 'Heikin Ashi',
  pane: 'price',
  inputs: {
    up: { type: 'color', default: '#26a69a', label: 'Up' },
    down: { type: 'color', default: '#ef5350', label: 'Down' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    // a clear colour on every bar hides the chart's own candles
    hide: { type: 'barcolor', color: '#00000000', label: 'Hide the chart’s candles' },
    ha: { type: 'candles', label: 'Heikin Ashi' },
  },
  compute(bar) {
    const s = bar.state
    const close = (bar.open + bar.high + bar.low + bar.close) / 4
    const open = s.open === undefined ? (bar.open + bar.close) / 2 : (s.open + s.close) / 2
    s.open = open
    s.close = close
    return {
      hide: true,
      ha: {
        open, close,
        high: Math.max(bar.high, open, close),
        low: Math.min(bar.low, open, close),
        color: close >= open ? bar.input.up : bar.input.down,
      },
    }
  },
})`,
  },
  {
    id: 'relative', name: 'Against another symbol', shows: 'This symbol divided by one you choose, filled above and below its average.',
    source: `indicator({
  name: 'Relative strength',
  pane: 'own',
  inputs: {
    versus: { type: 'symbol', default: 'SPY', label: 'Compare with' },
    instead: { type: 'symbol', default: 'QQQ', label: 'On that symbol itself, compare with' },
    length: { type: 'int', default: 50, min: 2, max: 500, label: 'Average length' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    ratio: { type: 'line', label: 'Ratio', color: '#22d3ee', decimals: 4 },
    average: { type: 'line', label: 'Average', color: '#787b86', decimals: 4 },
    gap: { type: 'fill', between: ['ratio', 'average'], color: '#26a69a33' },
  },
  compute(bar) {
    const versus = bar.input.versus === bar.ticker ? bar.input.instead : bar.input.versus
    const other = bar.symbol(versus)              // null on a bar the other symbol did not trade
    const ratio = other ? bar.close / other : null
    const average = bar.ta.sma(ratio, bar.input.length)
    return {
      ratio, average,
      gap: ratio === null || average === null ? null : ratio >= average ? '#26a69a33' : '#ef535033',
    }
  },
})`,
  },
  {
    id: 'tested-rule', name: 'A rule, tested', shows: 'Buys and sells marked on the chart with a stop, and how the rule did.',
    source: `indicator({
  name: 'Tested rule',
  pane: 'price',
  inputs: {
    fast: { type: 'int', default: 10, min: 2, max: 200, label: 'Fast average' },
    slow: { type: 'int', default: 30, min: 3, max: 400, label: 'Slow average' },
    stop: { type: 'float', default: 5, min: 0.5, max: 50, label: 'Stop, % below the entry' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    fastLine: { type: 'line', label: 'Fast', color: '#22d3ee' },
    slowLine: { type: 'line', label: 'Slow', color: '#a78bfa' },
    buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp', color: '#22d3ee' },
    sell: { type: 'marker', label: 'Sell', position: 'above', shape: 'triangleDown', color: '#f59e0b', text: 'result' },
    result: { type: 'value', label: 'Result of the trade', format: 'signedPercent' },
  },
  compute(bar) {
    const fast = bar.ta.sma('close', bar.input.fast), slow = bar.ta.sma('close', bar.input.slow)
    const up = bar.ta.crossover(fast, slow), down = bar.ta.crossunder(fast, slow)
    if (down) bar.trade.exit()
    const buy = up && bar.trade.enter('long', { stop: bar.close * (1 - bar.input.stop / 100) })
    const closed = bar.trade.last                           // the trade that ended on this bar, or null
    if (bar.isLast) {
      const r = bar.trade.stats()
      const n = (v, d) => (v === null ? 'n/a' : v.toFixed(d) + '%')
      bar.table('results', null, [
        ['Closed trades', String(r.trades)],
        ['Won', n(r.winRate, 0)],
        ['Average trade', n(r.avgPct, 2)],
        ['Each result', { spark: { values: bar.trade.trades(40).map((x) => x.pct).reverse(), style: 'bars', color: '#22d3ee', down: '#f59e0b' } }],
      ])
    }
    return { fastLine: fast, slowLine: slow, buy, sell: !!closed, result: closed ? closed.pct : null }
  },
})`,
  },
  {
    id: 'own-filter', name: 'Your own maths', shows: 'A Kalman filter written from scratch: a line that follows price with little lag.',
    source: `indicator({
  name: 'Kalman line',
  pane: 'price',
  inputs: {
    speed: { type: 'float', default: 0.05, min: 0.0001, max: 1, label: 'Speed (higher follows closer)' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    line: { type: 'line', label: 'Kalman', color: '#787b86', barColor: true, width: 2 },
  },
  compute(bar) {
    const s = bar.state                                     // kept from bar to bar
    if (s.value === undefined) { s.value = bar.close; s.doubt = 1 }
    const before = s.value
    s.doubt += bar.input.speed                              // a new bar: less sure than before
    const trust = s.doubt / (s.doubt + 1)                   // how far to move toward the new close
    s.value += trust * (bar.close - s.value)
    s.doubt *= 1 - trust
    return { line: { value: s.value, color: s.value >= before ? '#22d3ee' : '#f59e0b' } }
  },
})`,
  },
  {
    id: 'message-alert', name: 'An alert that says why', shows: 'A mark on each bar with unusual volume, and an alert with your own words.',
    source: `indicator({
  name: 'Volume alert',
  pane: 'price',
  inputs: {
    length: { type: 'int', default: 50, min: 5, max: 500, label: 'Average volume over' },
    times: { type: 'float', default: 2, min: 1.1, max: 20, label: 'Times the average' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    big: { type: 'marker', label: 'Unusual volume', position: 'below', shape: 'circle', color: '#22d3ee' },
    ratio: { type: 'value', legend: true, label: 'Volume, times average' },
  },
  compute(bar) {
    const average = bar.ta.sma('volume', bar.input.length)
    const ratio = average ? bar.volume / average : null
    const big = ratio !== null && ratio >= bar.input.times
    // arm it in Set an alert, as "the script's bar.alert() messages"
    if (big) bar.alert(bar.ticker + ' traded ' + ratio.toFixed(1) + ' times its average, closing at ' + bar.close.toFixed(2))
    return { big, ratio }
  },
})`,
  },
])
