/**
 * ⭐⭐ ENGINE 153 [B-EXTREMES] — A STRATEGY'S WORST FALL AND BEST RISE, AND EACH TRADE'S, as TradingView's emulator keeps them.
 *
 * MEASURED on NYSE:RDDT 1D from its listing (`hist-check-531`, `-532`, `-536` to `-540`: 694 bars each, every bar), and not stated
 * by any text:
 *   · equity is read at each price the emulator walks a bar through (open, the nearer extreme, the other, close) and at each fill;
 *   · a fall is measured from the highest CLOSED equity (capital plus closed trades, less every fee paid), a rise from the lowest:
 *     what an open trade was once worth never sets either;
 *   · they move at a close, and at every later price of that same bar: the high to the lower of closed and running equity, the low to
 *     the higher of the two. An entry moves only the low: at its fill by the same comparison, and at each later price of its bar to the
 *     running equity where that is above the closed (`hist-check-542`, 2025-11-12: a second short beside one in profit, the low set at
 *     that bar's high; `-532`, `-540`: beside one losing, the later prices leave it where it was);
 *   · the fall's percent is of the high it is measured from, the rise's of the equity it reached;
 *   · a trade's own two count its entry fee and not the fee of leaving; part of a trade closed takes its share of both;
 *   · of two fills on one tick the buy counts first, and what was held at most is counted so too (`hist-check-539`).
 *
 * The broker feeds it and owns every refusal; nothing here is asked what a price means.
 */
export function createExtremes(capital) {
  let closedNet = 0
  let high = capital
  let low = capital
  let closedThisBar = false
  let enteredThisBar = false
  const most = { drawdown: 0, drawdownPercent: 0, runup: 0, runupPercent: 0, long: 0, short: 0 }

  const gainOf = (t, price, pointvalue) => (price - t.price) * t.dir * t.qty * pointvalue
  /** what the trades held are worth at `price`, and each one's own worst and best there */
  const worth = (open, price, pointvalue, keep) => {
    let sum = 0
    for (const t of open) {
      const gain = gainOf(t, price, pointvalue)
      sum += gain
      if (keep) {
        t.worst = Math.max(t.worst, t.fee - gain)
        t.best = Math.max(t.best, gain - t.fee)
      }
    }
    return sum
  }
  const mark = (openGain, entry = false) => {
    const closed = capital + closedNet
    const equity = closed + openGain
    if (closedThisBar) high = Math.max(high, Math.min(closed, equity))
    if (closedThisBar || entry) low = Math.min(low, Math.max(closed, equity))
    else if (enteredThisBar && equity > closed) low = Math.min(low, equity)
    const fall = high - equity
    const rise = equity - low
    most.drawdown = Math.max(most.drawdown, fall)
    most.drawdownPercent = Math.max(most.drawdownPercent, (fall / high) * 100)
    most.runup = Math.max(most.runup, rise)
    most.runupPercent = Math.max(most.runupPercent, (rise / equity) * 100)
  }
  const opened = (open, t, pointvalue) => {
    closedNet -= t.fee
    const side = t.dir > 0 ? 'long' : 'short'
    most[side] = Math.max(most[side], open.reduce((s, x) => s + (x.dir === t.dir ? x.qty : 0), 0))
    enteredThisBar = true
    mark(worth(open, t.price, pointvalue, false), true)
  }

  /** The fills of one tick, while it lasts: TradingView buys before it sells (`hist-check-439`, `-440`, `-539`), so what the account was worth
   *  between two of them is read off in that order, on copies of the trades. */
  let tick = null
  return {
    most,
    beginBar() { closedThisBar = false; enteredThisBar = false },
    /** a price the walk reaches */
    reach(open, price, pointvalue) { if (open.length) mark(worth(open, price, pointvalue, true)) },
    beginTick(open) { tick = { held: new Map(open.map((t) => [t, { ...t }])), fills: [] } },
    endTick(pointvalue) {
      const { held, fills } = tick
      tick = null
      // a trade this tick both opened and closed (a market entry and the order that turns it, at one open) leaves after it entered: the fills as made
      const made = new Set(fills.filter((f) => f.entry).map((f) => f.t))
      const inside = fills.some((f) => !f.entry && made.has(f.t))
      for (const f of inside ? fills : fills.sort((a, b) => b.side - a.side)) {
        if (f.entry) {
          held.set(f.t, f.entry)
          opened([...held.values()], f.entry, pointvalue)
          continue
        }
        const t = held.get(f.t)
        mark(worth(held.values(), f.price, pointvalue, false))
        t.qty -= f.units
        if (t.qty <= 0) held.delete(f.t)
        closedNet += f.made
        closedThisBar = true
        mark(worth(held.values(), f.price, pointvalue, false))
      }
    },
    /** trade `t` has just opened (it is in `open`) */
    entered(open, t, pointvalue) {
      t.worst = 0
      t.best = 0
      worth(open, t.price, pointvalue, true)
      if (tick) tick.fills.push({ side: t.dir, t, entry: { ...t } })
      else opened(open, t, pointvalue)
    },
    /** trade `t`, or a part of it, is about to close at `price` */
    leaving(open, price, pointvalue) {
      const gain = worth(open, price, pointvalue, true)
      if (!tick) mark(gain)
    },
    /** `units` of `t` have: `made` is what they made after the fee of leaving (their entry's was taken at the entry) */
    left(open, price, pointvalue, t, units, made) {
      if (tick) { tick.fills.push({ side: -t.dir, t, units, price, made }); return }
      closedNet += made
      closedThisBar = true
      mark(worth(open, price, pointvalue, false))
    },
  }
}
