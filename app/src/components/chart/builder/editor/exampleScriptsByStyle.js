// app/src/components/chart/builder/editor/exampleScriptsByStyle.js
//
// ─── PROGRAMS TO START FROM, BY WAY OF TRADING (2026-12-30) ──────────────────────────────────────────────────────────────
//
// `exampleScripts.js` has one program for each kind of DISPLAY. These are the jobs members ask for, by how they trade: an
// opening range, a pullback, a base's buy point, a squeeze, a volume profile, a year of months, a position's size. Each is one
// idea, its settings at the top, written to be read and changed.
//
// ⛔ EVERY ONE RUNS AND DRAWS, on the chart it is for (`needs`), in the real sandbox: `exampleScriptsByStyle.test.js`.
// ⛔ Loaded on demand with the others.

export const EXAMPLE_SCRIPTS_BY_STYLE = Object.freeze([
  // ── Day trading ──
  {
    id: 'opening-range', group: 'Day trading', needs: 'intraday', name: 'Opening range', shows: 'The first minutes of the day as a box, its two lines carried to the close, and the first break of each side.',
    source: `indicator({
  name: 'Opening range',
  pane: 'price',
  inputs: {
    minutes: { type: 'int', default: 30, min: 5, max: 120, label: 'Minutes after the open' },
    color: { type: 'color', default: '#22d3ee', label: 'Colour' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    top: { type: 'line', label: 'Range high', color: '#22d3ee' },
    bottom: { type: 'line', label: 'Range low', color: '#22d3ee' },
    up: { type: 'marker', label: 'Break up', position: 'below', shape: 'triangleUp', color: '#22d3ee' },
    down: { type: 'marker', label: 'Break down', position: 'above', shape: 'triangleDown', color: '#f59e0b' },
    wide: { type: 'value', legend: true, label: 'Range, % of price', format: 'percent' },
  },
  compute(bar) {
    const s = bar.state, now = bar.session.minute
    if (now === null || !(bar.session.regular || bar.session.opens)) return {}      // a daily chart has no opening range
    if (bar.session.opens) Object.assign(s, { day: bar.session.day, high: bar.high, low: bar.low, from: bar.index, up: false, down: false })
    if (s.day !== bar.session.day) return {}
    const building = now < 570 + bar.input.minutes                                  // 570 is 09:30
    if (building) { s.high = Math.max(s.high, bar.high); s.low = Math.min(s.low, bar.low) }
    bar.box('range ' + s.day, s.from, s.high, building ? bar.index : s.until, s.low, { border: bar.input.color, bg: bar.input.color + '22' })
    if (building) { s.until = bar.index; return {} }
    const up = !s.up && bar.close > s.high, down = !s.down && bar.close < s.low
    if (up) { s.up = true; bar.alert(bar.ticker + ' broke its opening range up at ' + bar.close.toFixed(2)) }
    if (down) { s.down = true; bar.alert(bar.ticker + ' broke its opening range down at ' + bar.close.toFixed(2)) }
    return { top: s.high, bottom: s.low, up, down, wide: (s.high / s.low - 1) * 100 }
  },
})`,
  },
  {
    id: 'day-levels', group: 'Day trading', needs: 'intraday', name: 'Yesterday’s levels', shows: 'The last session’s high, low and close and today’s open, drawn across today and named.',
    source: `indicator({
  name: 'Day levels',
  pane: 'price',
  inputs: {
    names: { type: 'bool', default: true, label: 'Show names' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    fromClose: { type: 'value', legend: true, label: 'Change since the last close', format: 'signedPercent' },
  },
  compute(bar) {
    const d = bar.day                                  // this session so far, and the last finished one
    if (d.prevClose === null) return {}
    if (bar.session.isNew || bar.state.from === undefined) bar.state.from = bar.index
    if (bar.isLast) {
      const levels = [['Prior high', d.prevHigh, '#26a69a'], ['Prior low', d.prevLow, '#ef5350'],
        ['Prior close', d.prevClose, '#e5e9f0'], ['Open', d.open, '#f59e0b']]
      for (const [name, price, color] of levels) {
        if (price === null) continue
        bar.line(name, bar.state.from, price, bar.index + 5, price, { color, style: 'dashed' })
        if (bar.input.names) bar.label(name + ' name', bar.index + 5, price, name + ' ' + price.toFixed(2), { style: 'left', color: '#00000000', textColor: color })
      }
    }
    return { fromClose: (bar.close / d.prevClose - 1) * 100 }
  },
})`,
  },
  {
    id: 'session-vwap', group: 'Day trading', needs: 'intraday', name: 'Session VWAP and its reclaims', shows: 'VWAP with bands that restart each day, and each close back above it after time below.',
    source: `indicator({
  name: 'VWAP reclaim',
  pane: 'price',
  inputs: {
    width: { type: 'float', default: 2, min: 0.5, max: 5, label: 'Band width' },
    below: { type: 'int', default: 6, min: 1, max: 100, label: 'Bars below before a reclaim counts' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    vwap: { type: 'line', label: 'VWAP', color: '#22d3ee', width: 2 },
    upper: { type: 'line', label: 'Upper band', color: '#787b86' },
    lower: { type: 'line', label: 'Lower band', color: '#787b86' },
    reclaim: { type: 'marker', label: 'Reclaimed', position: 'below', shape: 'triangleUp', color: '#22d3ee' },
  },
  compute(bar) {
    const v = bar.ta.vwapBands('hlc3', 'D', bar.input.width)
    if (!v || v.vwap === null) return {}
    if (bar.session.isNew) bar.state.under = 0
    const reclaim = bar.close > v.vwap && (bar.state.under || 0) >= bar.input.below
    bar.state.under = bar.close < v.vwap ? (bar.state.under || 0) + 1 : 0
    if (reclaim) bar.alert(bar.ticker + ' is back above its VWAP at ' + bar.close.toFixed(2))
    return { vwap: v.vwap, upper: v.upper, lower: v.lower, reclaim }
  },
})`,
  },
  {
    id: 'pace', group: 'Day trading', needs: 'intraday', name: 'Volume pace', shows: 'Today’s volume so far against the usual by this time of day, from cold to hot.',
    source: `indicator({
  name: 'Volume pace',
  pane: 'own',
  inputs: {
    days: { type: 'int', default: 20, min: 5, max: 60, label: 'Sessions to compare with' },
    hot: { type: 'float', default: 2, min: 1.1, max: 10, label: 'Hot at, times usual' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    pace: { type: 'histogram', label: 'Times the usual pace', color: '#787b86', barColor: true },
    usual: { type: 'hline', price: 1, color: '#787b86' },
  },
  compute(bar) {
    const pace = bar.ta.rvol(bar.input.days)           // same time of day, session by session
    if (pace === null) return {}
    return { pace: { value: pace, color: pace >= bar.input.hot ? '#f59e0b' : pace >= 1 ? '#22d3ee' : '#787b86' } }
  },
})`,
  },

  // ── Swing trading ──
  {
    id: 'pullback', group: 'Swing trading', name: 'Pullback in an uptrend', shows: 'The first touch of a rising average after a run above it, and the bar that turns back up.',
    source: `indicator({
  name: 'Pullback',
  pane: 'price',
  inputs: {
    fast: { type: 'int', default: 21, min: 3, max: 100, label: 'Pullback average' },
    slow: { type: 'int', default: 50, min: 10, max: 300, label: 'Trend average' },
    above: { type: 'int', default: 5, min: 1, max: 60, label: 'Bars above before the touch' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    fastLine: { type: 'line', label: 'Pullback average', color: '#22d3ee' },
    slowLine: { type: 'line', label: 'Trend average', color: '#a78bfa' },
    touch: { type: 'marker', label: 'Touch', position: 'below', shape: 'circle', color: '#787b86' },
    turn: { type: 'marker', label: 'Turn up', position: 'below', shape: 'triangleUp', color: '#22d3ee' },
  },
  compute(bar) {
    const s = bar.state
    const fast = bar.ta.ema('close', bar.input.fast), slow = bar.ta.sma('close', bar.input.slow)
    if (fast === null || slow === null) return { fastLine: fast, slowLine: slow }
    const trend = fast > slow && bar.close > slow
    const touch = trend && bar.low <= fast && (s.run || 0) >= bar.input.above
    if (touch) s.waiting = bar.high                    // the turn is a close above the touching bar's high
    if (!trend) s.waiting = null
    const turn = !touch && s.waiting != null && bar.close > s.waiting
    if (turn) s.waiting = null
    s.run = bar.low > fast ? (s.run || 0) + 1 : 0
    return { fastLine: fast, slowLine: slow, touch, turn }
  },
})`,
  },
  {
    id: 'trailing-stop', group: 'Swing trading', name: 'Trailing stop', shows: 'A stop that follows price by its own volatility and changes side when it is hit.',
    source: `indicator({
  name: 'Trailing stop',
  pane: 'price',
  inputs: {
    times: { type: 'float', default: 3, min: 0.5, max: 10, label: 'Average ranges away' },
    length: { type: 'int', default: 14, min: 2, max: 100, label: 'Range length' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    stop: { type: 'line', label: 'Stop', color: '#26a69a', barColor: true, width: 2 },
    flip: { type: 'marker', label: 'Changed side', position: 'above', shape: 'diamond', color: '#f59e0b' },
    risk: { type: 'value', legend: true, label: 'Distance to the stop', format: 'percent' },
  },
  compute(bar) {
    const s = bar.state, atr = bar.ta.atr(bar.input.length)
    if (atr === null) return {}
    const away = bar.input.times * atr
    if (s.stop === undefined) { s.up = true; s.stop = bar.close - away }
    let flip = false
    if (s.up ? bar.close < s.stop : bar.close > s.stop) {
      s.up = !s.up
      s.stop = s.up ? bar.close - away : bar.close + away
      flip = true
      bar.alert(bar.ticker + ' hit its trailing stop at ' + bar.close.toFixed(2))
    } else {
      s.stop = s.up ? Math.max(s.stop, bar.close - away) : Math.min(s.stop, bar.close + away)     // it only ever moves closer
    }
    return { stop: flip ? null : { value: s.stop, color: s.up ? '#26a69a' : '#ef5350' }, flip, risk: Math.abs(bar.close / s.stop - 1) * 100 }
  },
})`,
  },
  {
    id: 'weekly-trend', group: 'Swing trading', needs: 'daily', name: 'Weekly trend on a daily chart', shows: 'The daily chart shaded by the last closed week: above its weekly average or below.',
    source: `indicator({
  name: 'Weekly trend',
  pane: 'price',
  inputs: {
    length: { type: 'int', default: 10, min: 2, max: 60, label: 'Weekly average length' },
  },
  data: [], symbols: [], timeframes: ['W'],
  outputs: {
    average: { type: 'step', label: 'Weekly average', color: '#22d3ee' },
    regime: { type: 'background', label: 'Weekly trend', color: '#26a69a1a' },
  },
  compute(bar) {
    // finished weeks only: k = 0 is the last closed one, so a day never sees its own week's close
    let sum = 0
    for (let k = 0; k < bar.input.length; k++) {
      const close = bar.tf('W', 'close', k)
      if (close === null) return {}
      sum += close
    }
    const average = sum / bar.input.length
    return { average, regime: bar.tf('W', 'close') > average ? '#26a69a1a' : '#ef53501a' }
  },
})`,
  },
  {
    id: 'tight-days', group: 'Swing trading', name: 'Tight days', shows: 'Inside days and the narrowest day of the last seven, with the price that breaks each one up.',
    source: `indicator({
  name: 'Tight days',
  pane: 'price',
  inputs: {
    span: { type: 'int', default: 7, min: 3, max: 30, label: 'Narrowest of the last' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    inside: { type: 'barcolor', label: 'Inside day', color: '#f59e0b' },
    narrow: { type: 'marker', label: 'Narrowest range', position: 'below', shape: 'diamond', color: '#a78bfa' },
    trigger: { type: 'value', legend: true, label: 'Breaks up over' },
  },
  compute(bar) {
    const range = bar.high - bar.low
    bar.set('range', range)
    const high = bar.past('high'), low = bar.past('low')
    const inside = high !== null && bar.high < high && bar.low > low
    const least = bar.ta.lowest('range', bar.input.span)
    const narrow = least !== null && range <= least
    if (inside || narrow) bar.state.trigger = bar.high
    if (inside && narrow) bar.alert(bar.ticker + ' made an inside day that is also its narrowest of ' + bar.input.span)
    return { inside: inside ? true : null, narrow, trigger: bar.state.trigger ?? null }
  },
})`,
  },

  // ── Leaders and breakouts ──
  {
    id: 'bases', group: 'Leaders and breakouts', name: 'Bases and buy points', shows: 'Flat bases, cups with handles and double bottoms, each with its buy point and the breakout.',
    source: `indicator({
  name: 'Bases',
  pane: 'price',
  inputs: {
    prior: { type: 'int', default: 20, min: 5, max: 100, label: 'Advance before the base, %' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    breakout: { type: 'marker', label: 'Breakout', position: 'below', shape: 'triangleUp', color: '#22d3ee' },
    away: { type: 'value', legend: true, label: 'From the buy point', format: 'signedPercent' },
  },
  compute(bar) {
    const b = bar.ta.bases({ priorGain: bar.input.prior })
    if (!b || !b.kind) return {}
    const id = 'base ' + b.start, names = { flat: 'Flat base', 'cup-handle': 'Cup with handle', 'double-bottom': 'Double bottom' }
    if (b.age === 0 || b.breakout) {
      if (b.points.length > 1) bar.polyline(id, b.points, { color: '#a78bfa', width: 2 })
      bar.line(id + ' buy', b.start, b.pivot, bar.index, b.pivot, { color: '#f59e0b', style: 'dashed' })
      bar.label(id + ' name', b.lowIndex, b.low, names[b.kind] + ', ' + b.weeks + ' weeks, ' + b.depth.toFixed(0) + '% deep',
        { style: 'up', color: '#00000000', textColor: '#a78bfa' })
    }
    if (b.breakout) bar.alert(bar.ticker + ' closed above its buy point, ' + b.pivot.toFixed(2))
    return { breakout: b.breakout, away: (bar.close / b.pivot - 1) * 100 }
  },
})`,
  },
  {
    id: 'new-highs', group: 'Leaders and breakouts', name: 'New highs on volume', shows: 'Each first close at a 52-week high, larger and brighter when the volume was unusual.',
    source: `indicator({
  name: 'New highs',
  pane: 'price',
  inputs: {
    span: { type: 'int', default: 252, min: 20, max: 1000, label: 'Bars for a new high' },
    quiet: { type: 'int', default: 20, min: 1, max: 250, label: 'Bars without one before it counts again' },
    volume: { type: 'float', default: 1.5, min: 1, max: 10, label: 'Unusual volume, times the average' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    high: { type: 'line', label: 'Highest close', color: '#787b86' },
    strong: { type: 'marker', label: 'New high on volume', position: 'below', shape: 'triangleUp', size: 'large', color: '#22d3ee' },
    plain: { type: 'marker', label: 'New high', position: 'below', shape: 'triangleUp', color: '#787b86' },
  },
  compute(bar) {
    const s = bar.state, most = bar.ta.highest('close', bar.input.span), usual = bar.ta.sma('volume', 50)
    if (most === null || !usual) return {}
    const made = bar.close >= most
    const first = made && (s.last === undefined || bar.index - s.last >= bar.input.quiet)
    if (made) s.last = bar.index
    const strong = first && bar.volume >= usual * bar.input.volume
    return { high: most, strong, plain: first && !strong }
  },
})`,
  },
  {
    id: 'rs-leads', group: 'Leaders and breakouts', name: 'Relative strength leads price', shows: 'The strength line against the index, with a dot where it makes a new high before price does.',
    source: `indicator({
  name: 'RS leads',
  pane: 'own',
  inputs: {
    index: { type: 'symbol', default: 'SPY', label: 'Index' },
    instead: { type: 'symbol', default: 'QQQ', label: 'On the index itself, use' },
    span: { type: 'int', default: 126, min: 20, max: 500, label: 'Bars for a new high' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    line: { type: 'line', label: 'Strength line', color: '#22d3ee', decimals: 4, width: 2 },
    leads: { type: 'marker', label: 'New high before price', position: 'top', shape: 'circle', color: '#f59e0b' },
  },
  compute(bar) {
    const index = bar.symbol(bar.input.index === bar.ticker ? bar.input.instead : bar.input.index)
    const line = index ? bar.close / index : null
    bar.set('line', line)
    const bestLine = bar.ta.highest('line', bar.input.span), bestPrice = bar.ta.highest('high', bar.input.span)
    return { line, leads: line !== null && bestLine !== null && bestPrice !== null && line >= bestLine && bar.high < bestPrice }
  },
})`,
  },
  {
    id: 'checklist', group: 'Leaders and breakouts', name: 'Trend checklist', shows: 'Seven conditions of a strong uptrend, each ticked or not today, and the score over time.',
    source: `indicator({
  name: 'Trend checklist',
  pane: 'price',
  inputs: {
    need: { type: 'int', default: 7, min: 1, max: 7, label: 'Shade when at least this many hold' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    score: { type: 'value', legend: true, label: 'Conditions met', decimals: 0 },
    strong: { type: 'background', label: 'Strong trend', color: '#22d3ee14' },
  },
  compute(bar) {
    const a50 = bar.ta.sma('close', 50), a150 = bar.ta.sma('close', 150), a200 = bar.ta.sma('close', 200)
    bar.set('a200', a200)
    const month = bar.past('a200', 21), high = bar.ta.highest('high', 252), low = bar.ta.lowest('low', 252)
    if (month === null || high === null) return {}
    const list = [
      ['Above the 50', bar.close > a50],
      ['Above the 150', bar.close > a150],
      ['Above the 200', bar.close > a200],
      ['50 above 150 above 200', a50 > a150 && a150 > a200],
      ['200 rising for a month', a200 > month],
      ['30% off the 52-week low', bar.close >= low * 1.3],
      ['Within 25% of the high', bar.close >= high * 0.75],
    ]
    const score = list.filter(([, yes]) => yes).length
    if (bar.isLast) {
      bar.table('list', null, [[{ text: 'Trend checklist', span: 2, bold: true }],
        ...list.map(([name, yes]) => [name, { text: yes ? '✓' : '✗', color: yes ? '#26a69a' : '#ef5350' }])])
    }
    return { score, strong: score >= bar.input.need }
  },
})`,
  },

  // ── Mean reversion ──
  {
    id: 'squeeze', group: 'Mean reversion', name: 'Squeeze and release', shows: 'Dots while volatility is squeezed, and momentum as bars that build when it lets go.',
    source: `indicator({
  name: 'Squeeze',
  pane: 'own',
  inputs: {
    length: { type: 'int', default: 20, min: 5, max: 100, label: 'Length' },
    bands: { type: 'float', default: 2, min: 1, max: 4, label: 'Bollinger width' },
    channel: { type: 'float', default: 1.5, min: 0.5, max: 4, label: 'Keltner width' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    momentum: { type: 'histogram', label: 'Momentum', color: '#22d3ee', barColor: true },
    squeeze: { type: 'line', label: 'Squeeze', style: 'circles', color: '#787b86', barColor: true, width: 3 },
    release: { type: 'marker', label: 'Released', position: 'bottom', shape: 'triangleUp', color: '#a78bfa' },
  },
  compute(bar) {
    const n = bar.input.length
    const bb = bar.ta.bb('close', n, bar.input.bands), kc = bar.ta.kc('close', n, bar.input.channel)
    const high = bar.ta.highest('high', n), low = bar.ta.lowest('low', n)
    if (!bb || !kc || bb.upper === null || kc.upper === null) return {}
    const on = bb.upper < kc.upper && bb.lower > kc.lower          // the bands are inside the channel
    // how far price is from the middle of its range and average, smoothed by a straight-line fit
    bar.set('away', bar.close - ((high + low) / 2 + bb.basis) / 2)
    const momentum = bar.ta.linreg('away', n), before = bar.state.momentum ?? null
    const release = bar.state.on === true && !on
    bar.state.on = on
    bar.state.momentum = momentum
    if (momentum === null) return { squeeze: { value: 0, color: on ? '#f59e0b' : '#787b86' } }
    const building = before !== null && Math.abs(momentum) > Math.abs(before)
    return {
      momentum: { value: momentum, color: (momentum >= 0 ? '#22d3ee' : '#ef5350') + (building ? 'ff' : '80') },
      squeeze: { value: 0, color: on ? '#f59e0b' : '#787b86' },
      release,
    }
  },
})`,
  },
  {
    id: 'stretched', group: 'Mean reversion', name: 'How stretched is it', shows: 'Distance from the average in standard deviations, with what followed each past extreme.',
    source: `indicator({
  name: 'Stretched',
  pane: 'own',
  inputs: {
    length: { type: 'int', default: 50, min: 10, max: 300, label: 'Average length' },
    edge: { type: 'float', default: 2, min: 1, max: 4, label: 'An extreme is' },
    later: { type: 'int', default: 10, min: 1, max: 60, label: 'Bars later' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    z: { type: 'line', label: 'Deviations from the average', color: '#22d3ee' },
    top: { type: 'hline', price: 'edge', color: '#787b86' },
    zero: { type: 'hline', price: 0, color: '#787b86' },
    low: { type: 'marker', label: 'Stretched down', position: 'bottom', shape: 'triangleUp', color: '#26a69a' },
    high: { type: 'marker', label: 'Stretched up', position: 'top', shape: 'triangleDown', color: '#ef5350' },
  },
  compute(bar) {
    const z = bar.ta.zscore('close', bar.input.length)
    const low = bar.ta.crossunder(z, -bar.input.edge), high = bar.ta.crossover(z, bar.input.edge)
    bar.set('low1', low)
    bar.set('high1', high)
    const down = bar.ta.eventStats('low1', bar.input.later), up = bar.ta.eventStats('high1', bar.input.later)
    if (bar.isLast) {
      const say = (s, name) => [name, String(s.count), bar.fmt(s.avgPct, 'signedPct'), bar.fmt(s.winRate, 'pct')]
      bar.table('after', null, [[{ text: bar.input.later + ' bars later', bold: true }, 'Times', 'Average', 'Higher'],
        say(down, 'After stretched down'), say(up, 'After stretched up')])
    }
    return { z, low, high }
  },
})`,
  },
  {
    id: 'divergence', group: 'Mean reversion', name: 'RSI divergence', shows: 'Price makes a new low and RSI does not (and the reverse), joined by lines on the candles.',
    source: `indicator({
  name: 'RSI divergence',
  pane: 'own',
  scale: { min: 0, max: 100 },
  inputs: {
    length: { type: 'int', default: 14, min: 2, max: 100, label: 'RSI length' },
    side: { type: 'int', default: 5, min: 2, max: 20, label: 'Bars each side of a swing' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#a78bfa' },
    middle: { type: 'hline', price: 50, color: '#787b86' },
    bull: { type: 'marker', label: 'Bullish divergence', pane: 'price', position: 'below', shape: 'triangleUp', color: '#26a69a' },
    bear: { type: 'marker', label: 'Bearish divergence', pane: 'price', position: 'above', shape: 'triangleDown', color: '#ef5350' },
  },
  compute(bar) {
    const rsi = bar.ta.rsi('close', bar.input.length)
    bar.set('rsi', rsi)
    const d = bar.ta.divergence('rsi', { left: bar.input.side, right: bar.input.side })
    // known only once the newer swing is confirmed, so the mark stands on that later bar
    if (d.bull) bar.line('bull ' + bar.index, d.low.from.index, d.low.from.price, d.low.to.index, d.low.to.price, { color: '#26a69a', width: 2, pane: 'price' })
    if (d.bear) bar.line('bear ' + bar.index, d.high.from.index, d.high.from.price, d.high.to.index, d.high.to.price, { color: '#ef5350', width: 2, pane: 'price' })
    return { rsi, bull: d.bull, bear: d.bear }
  },
})`,
  },

  // ── Volume ──
  {
    id: 'profile', group: 'Volume', name: 'Volume profile', shows: 'Volume by price drawn beside the newest bar, with the busiest price and the value area.',
    source: `indicator({
  name: 'Volume profile',
  pane: 'price',
  inputs: {
    bars: { type: 'int', default: 120, min: 20, max: 1000, label: 'Bars counted' },
    rows: { type: 'int', default: 30, min: 5, max: 80, label: 'Rows' },
    width: { type: 'int', default: 30, min: 5, max: 80, label: 'Widest row, in bars' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    poc: { type: 'value', legend: true, label: 'Busiest price' },
  },
  compute(bar) {
    if (!bar.isLast) return { poc: null }
    const p = bar.ta.volumeProfile(bar.input.bars, bar.input.rows)
    if (!p) return { poc: null }
    const most = Math.max(...p.rows.map((r) => r.volume)), from = bar.index + 2
    p.rows.forEach((r, i) => {
      if (!r.volume) return
      const middle = (r.low + r.high) / 2, inside = middle <= p.vah && middle >= p.val
      const long = Math.max(1, Math.round(r.volume / most * bar.input.width))
      bar.box('row ' + i, from, r.high, from + long, r.low, { border: '#00000000', bg: inside ? '#22d3ee80' : '#787b8666' })
    })
    bar.line('poc', p.start, p.poc, from + bar.input.width, p.poc, { color: '#f59e0b', width: 2 })
    return { poc: p.poc }
  },
})`,
  },
  {
    id: 'distribution-days', group: 'Volume', name: 'Distribution days', shows: 'Down days on rising volume counted over five weeks, dropped once price has left them behind.',
    source: `indicator({
  name: 'Distribution days',
  pane: 'own',
  inputs: {
    drop: { type: 'float', default: 0.2, min: 0.05, max: 5, label: 'A fall of at least, %' },
    keep: { type: 'int', default: 25, min: 5, max: 100, label: 'Counted for, in bars' },
    gone: { type: 'float', default: 5, min: 1, max: 30, label: 'Dropped after a rise of, %' },
    many: { type: 'int', default: 5, min: 2, max: 15, label: 'Warn at' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    count: { type: 'histogram', label: 'Distribution days', color: '#787b86', barColor: true, decimals: 0 },
    warn: { type: 'hline', price: 'many', color: '#ef5350' },
    day: { type: 'marker', label: 'Distribution', pane: 'price', position: 'above', shape: 'circle', color: '#f59e0b' },
  },
  compute(bar) {
    const close = bar.past('close'), volume = bar.past('volume')
    const day = close !== null && bar.close <= close * (1 - bar.input.drop / 100) && bar.volume > volume
    let days = bar.state.days || []
    if (day) days.push({ at: bar.index, close: bar.close })
    days = days.filter((d) => bar.index - d.at < bar.input.keep && bar.high < d.close * (1 + bar.input.gone / 100))
    bar.state.days = days
    return { count: { value: days.length, color: days.length >= bar.input.many ? '#ef5350' : '#787b86' }, day }
  },
})`,
  },
  {
    id: 'pocket-pivot', group: 'Volume', name: 'Pocket pivot', shows: 'An up day whose volume beats every down day of the last ten, near its averages.',
    source: `indicator({
  name: 'Pocket pivot',
  pane: 'price',
  inputs: {
    look: { type: 'int', default: 10, min: 3, max: 50, label: 'Down days of the last' },
    near: { type: 'float', default: 6, min: 0.5, max: 30, label: 'At most this far above the 10, %' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    ten: { type: 'line', label: '10 average', color: '#22d3ee' },
    fifty: { type: 'line', label: '50 average', color: '#a78bfa' },
    pivot: { type: 'marker', label: 'Pocket pivot', position: 'below', shape: 'diamond', color: '#22d3ee' },
  },
  compute(bar) {
    const ten = bar.ta.sma('close', 10), fifty = bar.ta.sma('close', 50)
    let most = 0
    for (let k = 1; k <= bar.input.look; k++) {
      const close = bar.past('close', k), before = bar.past('close', k + 1)
      if (close !== null && before !== null && close < before) most = Math.max(most, bar.past('volume', k))
    }
    const close = bar.past('close')
    if (ten === null || fifty === null || close === null) return { ten, fifty }
    const pivot = bar.close > close && most > 0 && bar.volume > most && bar.close > fifty
      && bar.close >= ten && bar.close <= ten * (1 + bar.input.near / 100)
    return { ten, fifty, pivot }
  },
})`,
  },

  // ── Levels and patterns ──
  {
    id: 'gaps', group: 'Levels and patterns', name: 'Fair value gaps', shows: 'The gaps price has not traded back through, as zones that end when they are filled.',
    source: `indicator({
  name: 'Fair value gaps',
  pane: 'price',
  inputs: {
    least: { type: 'float', default: 0.5, min: 0, max: 20, label: 'Smallest gap, % of price' },
    keep: { type: 'int', default: 8, min: 1, max: 30, label: 'Most open zones' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    open: { type: 'value', legend: true, label: 'Open gaps', decimals: 0 },
  },
  compute(bar) {
    const zones = bar.ta.fvg(bar.input.least, bar.input.keep).open
    const now = new Set()
    for (const z of zones) {
      const id = 'gap ' + z.side + z.bar, up = z.side === 'bull' || z.side === 'up'
      now.add(id)
      bar.box(id, z.bar - 1, z.top, bar.index, z.bottom, { border: '#00000000', bg: up ? '#26a69a33' : '#ef535033' })
    }
    // a zone that is no longer open was filled, or made room for newer ones: off the chart
    for (const id of bar.state.shown || []) if (!now.has(id)) bar.remove(id)
    bar.state.shown = [...now]
    return { open: zones.length }
  },
})`,
  },
  {
    id: 'patterns', group: 'Levels and patterns', name: 'Chart patterns', shows: 'Double tops, head and shoulders, triangles and wedges, each named with its target when it breaks.',
    source: `indicator({
  name: 'Chart patterns',
  pane: 'price',
  inputs: {
    side: { type: 'int', default: 5, min: 2, max: 20, label: 'Bars each side of a swing' },
    apart: { type: 'float', default: 3, min: 0.5, max: 10, label: 'Tops may differ by, %' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    target: { type: 'value', legend: true, label: 'Newest target' },
  },
  compute(bar) {
    const p = bar.ta.chartPatterns(bar.input.side, bar.input.side, bar.input.apart)
    for (const one of p.confirmed) {
      const color = one.dir === 'up' ? '#26a69a' : '#ef5350', id = one.kind + ' ' + bar.index
      one.lines.forEach((l, i) => bar.line(id + i, l.x1, l.y1, l.x2, l.y2, { color, width: 2 }))
      bar.polyline(id, one.points.map((q) => [q.index, q.price]), { color: color + '99' })
      bar.label(id + ' name', bar.index, bar.close, one.kind.replace(/-/g, ' ') + ', target ' + one.target.toFixed(2),
        { style: one.dir === 'up' ? 'up' : 'down', color, textColor: '#111111' })
      bar.alert(bar.ticker + ': ' + one.kind.replace(/-/g, ' ') + ' broke ' + one.dir + ', target ' + one.target.toFixed(2))
      bar.state.target = one.target
    }
    return { target: bar.state.target ?? null }
  },
})`,
  },
  {
    id: 'swings', group: 'Levels and patterns', name: 'Swings measured', shows: 'A zigzag through each swing, with how far and how long every leg ran.',
    source: `indicator({
  name: 'Swings',
  pane: 'price',
  inputs: {
    turn: { type: 'float', default: 8, min: 0.5, max: 50, label: 'A turn is at least, %' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    leg: { type: 'value', legend: true, label: 'This leg so far', format: 'signedPercent' },
  },
  compute(bar) {
    const s = bar.state, z = bar.ta.zigzag(bar.input.turn)
    if (!z || z.index === null) return {}
    if (s.at !== z.index) {                            // a new swing has been confirmed
      if (s.at !== undefined) {
        const up = z.price > s.price, color = up ? '#26a69a' : '#ef5350', pct = (z.price / s.price - 1) * 100
        bar.line('leg ' + s.at, s.at, s.price, z.index, z.price, { color, width: 2 })
        bar.label('end ' + z.index, z.index, z.price, (pct > 0 ? '+' : '') + pct.toFixed(1) + '%, ' + (z.index - s.at) + ' bars',
          { style: up ? 'down' : 'up', color: '#00000000', textColor: color })
      }
      s.at = z.index
      s.price = z.price
    }
    if (bar.isLast) bar.line('now', s.at, s.price, bar.index, bar.close, { color: '#787b86', style: 'dashed' })
    return { leg: (bar.close / s.price - 1) * 100 }
  },
})`,
  },

  // ── Statistics ──
  {
    id: 'year-of-months', group: 'Statistics', needs: 'daily', name: 'Every month of every year', shows: 'A table of monthly returns, a row a year, each cell coloured by how large it was.',
    source: `indicator({
  name: 'Monthly returns',
  pane: 'price',
  inputs: {
    years: { type: 'int', default: 6, min: 1, max: 15, label: 'Years shown' },
    full: { type: 'float', default: 15, min: 1, max: 100, label: 'Deepest colour at, %' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    month: { type: 'value', legend: true, label: 'This month so far', format: 'signedPercent' },
  },
  compute(bar) {
    const s = bar.state, key = bar.session.day.slice(0, 7)
    if (s.key !== key) { s.start = bar.past('close'); s.key = key }           // a month starts from the last one's close
    const change = s.start ? (bar.close / s.start - 1) * 100 : null
    s.months = s.months || {}
    s.months[key] = change
    if (bar.isLast) {
      const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      const shade = (v) => (v >= 0 ? '#26a69a' : '#ef5350')
        + Math.round(Math.min(1, Math.abs(v) / bar.input.full) * 200 + 25).toString(16).padStart(2, '0')
      const last = +key.slice(0, 4), rows = [['', ...names]]
      for (let y = last; y > last - bar.input.years; y--) {
        const cells = names.map((_, m) => s.months[y + '-' + String(m + 1).padStart(2, '0')])
        if (cells.every((v) => v == null)) break
        rows.push([String(y), ...cells.map((v) => (v == null ? '' : { text: v.toFixed(1), bg: shade(v), color: '#ffffff' }))])
      }
      bar.table('months', null, rows)
    }
    return { month: change }
  },
})`,
  },
  {
    id: 'spread-of-moves', group: 'Statistics', name: 'How moves are spread', shows: 'Every bar’s change counted into columns, with the newest one lit: is today unusual?',
    source: `indicator({
  name: 'Spread of moves',
  pane: 'own',
  inputs: {
    look: { type: 'int', default: 500, min: 50, max: 2000, label: 'Bars counted' },
    columns: { type: 'int', default: 25, min: 9, max: 99, label: 'Columns' },
    wide: { type: 'int', default: 2, min: 1, max: 10, label: 'Bars wide, each column' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    rank: { type: 'value', legend: true, label: 'Larger than this share of moves', format: 'percent' },
  },
  compute(bar) {
    const before = bar.past('close'), move = before ? (bar.close / before - 1) * 100 : null
    const moves = bar.state.moves || (bar.state.moves = [])
    if (move !== null) { moves.push(move); if (moves.length > bar.input.look) moves.shift() }
    if (!bar.isLast || moves.length < 20) return { rank: null }
    const size = moves.map(Math.abs).sort((a, b) => a - b)
    const edge = size[Math.floor(size.length * 0.98)] || 1, n = bar.input.columns, step = edge * 2 / n
    const column = (v) => Math.max(0, Math.min(n - 1, Math.floor((v + edge) / step)))     // the few past the edge share the end columns
    const counts = new Array(n).fill(0)
    for (const v of moves) counts[column(v)]++
    const from = bar.index - n * bar.input.wide, today = column(move)
    counts.forEach((c, i) => {
      const x = from + i * bar.input.wide, up = -edge + (i + 0.5) * step >= 0
      if (c) bar.box('column ' + i, x, c, x + bar.input.wide, 0, { border: '#111111', bg: i === today ? '#f59e0b' : up ? '#26a69a99' : '#ef535099' })
    })
    const words = (v) => (v > 0 ? '+' : '') + v.toFixed(1) + '%'
    for (const [i, v] of [[0, -edge], [Math.floor(n / 2), 0], [n - 1, edge]]) {
      bar.label('mark ' + i, from + Math.round((i + 0.5) * bar.input.wide), 0, words(v), { style: 'up', color: '#00000000', textColor: '#a3a6af' })
    }
    return { rank: size.filter((v) => v < Math.abs(move)).length / size.length * 100 }
  },
})`,
  },
  {
    id: 'scatter', group: 'Statistics', name: 'Scatter against an index', shows: 'Each dot is one bar: the index’s move across, this symbol’s move up, and the line through them.',
    source: `indicator({
  name: 'Scatter',
  pane: 'own',
  inputs: {
    index: { type: 'symbol', default: 'SPY', label: 'Against' },
    instead: { type: 'symbol', default: 'QQQ', label: 'On that symbol itself, against' },
    dots: { type: 'int', default: 120, min: 20, max: 250, label: 'Bars shown' },
    wide: { type: 'int', default: 50, min: 20, max: 300, label: 'Width, in bars' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    beta: { type: 'value', legend: true, label: 'Moves this much for each 1% of the index' },
  },
  compute(bar) {
    const s = bar.state, index = bar.symbol(bar.input.index === bar.ticker ? bar.input.instead : bar.input.index)
    s.pairs = s.pairs || []
    if (s.index && s.close && index) s.pairs.push([(index / s.index - 1) * 100, (bar.close / s.close - 1) * 100])
    if (s.pairs.length > bar.input.dots) s.pairs.shift()
    s.index = index
    s.close = bar.close
    if (!bar.isLast || s.pairs.length < 10) return { beta: null }
    const mean = (k) => s.pairs.reduce((t, p) => t + p[k], 0) / s.pairs.length
    const mx = mean(0), my = mean(1)
    let top = 0, under = 0
    for (const [x, y] of s.pairs) { top += (x - mx) * (y - my); under += (x - mx) ** 2 }
    const beta = under ? top / under : 0, most = Math.max(...s.pairs.map((p) => Math.abs(p[0]))) || 1
    const middle = bar.index - bar.input.wide / 2, at = (x) => Math.round(middle + x / most * bar.input.wide / 2)
    s.pairs.forEach(([x, y], i) => bar.label('dot ' + i, at(x), y, '●',
      { style: 'center', size: 'tiny', color: '#00000000', textColor: i === s.pairs.length - 1 ? '#f59e0b' : '#22d3ee' }))
    bar.line('fit', at(-most), my + beta * (-most - mx), at(most), my + beta * (most - mx), { color: '#a78bfa', width: 2 })
    bar.line('across', at(-most), 0, at(most), 0, { color: '#787b86', style: 'dotted' })
    return { beta }
  },
})`,
  },

  // ── Risk ──
  {
    id: 'position-size', group: 'Risk', name: 'Position size', shows: 'A stop under the last swing low and the shares that risk what you choose, worked out on every bar.',
    source: `indicator({
  name: 'Position size',
  pane: 'price',
  inputs: {
    account: { type: 'int', default: 100000, min: 100, max: 1000000000, label: 'Account' },
    risk: { type: 'float', default: 1, min: 0.05, max: 10, label: 'Risk, % of account' },
    side: { type: 'int', default: 3, min: 1, max: 20, label: 'Bars each side of a swing low' },
    room: { type: 'float', default: 0.25, min: 0, max: 5, label: 'Room under it, average ranges' },
  },
  data: [], symbols: [], timeframes: [],
  outputs: {
    stop: { type: 'step', label: 'Stop', color: '#ef5350' },
    shares: { type: 'value', legend: true, label: 'Shares', decimals: 0 },
  },
  compute(bar) {
    const low = bar.ta.support(bar.input.side), atr = bar.ta.atr(14)       // the nearest swing low no close has broken
    if (low === null || atr === null) return {}
    const stop = low - bar.input.room * atr
    const shares = stop < bar.close ? bar.size({ account: bar.input.account, riskPct: bar.input.risk, stop }) : null
    if (bar.isLast) {
      bar.rows('size', null, [['Stop', stop, 'price'], ['Distance', (1 - stop / bar.close) * 100, 'pct'], ['Shares', shares, 'shares'],
        ['Cost', shares === null ? null : shares * bar.close, 'big'], ['At risk', shares === null ? null : shares * (bar.close - stop), 'big']])
    }
    return { stop, shares }
  },
})`,
  },

  // ── UCT data ──
  {
    id: 'earnings-moves', group: 'UCT data', needs: 'daily', name: 'Earnings moves', shows: 'Each report marked with the gap it opened on, and how the stock has moved after them.',
    source: `indicator({
  name: 'Earnings moves',
  pane: 'price',
  inputs: {
    later: { type: 'int', default: 10, min: 1, max: 60, label: 'Bars after the report' },
  },
  data: ['EV-FRD-D0'], symbols: [], timeframes: [],
  outputs: {
    report: { type: 'marker', label: 'Reported', position: 'below', shape: 'square', color: '#f59e0b', text: 'gap' },
    gap: { type: 'value', label: 'Opening gap', format: 'signedPercent' },
  },
  compute(bar) {
    const e = bar.earnings()                           // the session each report is first traded on
    bar.set('report', e.reported)
    // from the close before the report, so the gap itself is counted
    const s = bar.ta.eventStats('report', bar.input.later, { base: 'before' })
    if (bar.isLast) {
      bar.rows('after', null, [['Reports counted', s.count, 'shares'], ['Average after ' + bar.input.later + ' bars', s.avgPct, 'signedPct'],
        ['Higher', s.winRate, 'pct'], ['Best', s.bestPct, 'signedPct'], ['Worst', s.worstPct, 'signedPct']])
    }
    return { report: e.reported, gap: e.reported ? e.gap : null }
  },
})`,
  },
  {
    id: 'insiders', group: 'UCT data', needs: 'daily', name: 'Insider buying', shows: 'Dollars insiders bought and sold, from their filings, as bars with a running total.',
    source: `indicator({
  name: 'Insiders',
  pane: 'own',
  inputs: {
    over: { type: 'int', default: 20, min: 1, max: 250, label: 'Total over, in bars' },
  },
  data: ['EV-FIN-D0'], symbols: [], timeframes: [],
  outputs: {
    net: { type: 'histogram', label: 'Bought less sold', color: '#26a69a', barColor: true, format: 'volume' },
    total: { type: 'line', label: 'Total', color: '#22d3ee', format: 'volume' },
  },
  compute(bar) {
    const net = bar.data('EV-FIN-D0')                  // null before UCT holds this symbol's filings
    bar.set('net', net)
    return { net: net === null ? null : { value: net, color: net >= 0 ? '#26a69a' : '#ef5350' }, total: bar.ta.sum('net', bar.input.over) }
  },
})`,
  },
  {
    id: 'market-behind', group: 'UCT data', needs: 'daily', name: 'Is the market behind it', shows: 'The chart shaded by how many stocks are above their 50-day average.',
    source: `indicator({
  name: 'Market behind it',
  pane: 'price',
  inputs: {
    strong: { type: 'float', default: 60, min: 1, max: 99, label: 'Strong at or above, %' },
    weak: { type: 'float', default: 40, min: 1, max: 99, label: 'Weak at or below, %' },
  },
  data: ['UCTA50'], symbols: [], timeframes: [],
  outputs: {
    share: { type: 'value', legend: true, label: 'Stocks above their 50-day', format: 'percent' },
    shade: { type: 'background', label: 'Market', color: '#26a69a1a' },
  },
  compute(bar) {
    const share = bar.data('UCTA50')
    if (share === null) return {}
    return { share, shade: share >= bar.input.strong ? '#26a69a1a' : share <= bar.input.weak ? '#ef53501a' : null }
  },
})`,
  },
])
