/* The phone chart's scrub readout: the bar under the finger while a hold scrubs the chart (components/chart/
 * useTouchScrub.js), shown by the symbol strip in place of the live quote (Robinhood: the header price and date
 * follow the finger).
 *
 * A tiny store, not React state: the bar changes on every crosshair move, and only the strip reads it, so only the
 * strip re-renders (useSyncExternalStore). Putting it in the shell's state would re-render the whole chart shell per
 * bar crossed.
 */

export function createScrubStore() {
  let value = null
  const subs = new Set()
  return {
    get: () => value,
    set: (next) => {
      const v = next || null
      if (v === value) return
      value = v
      for (const fn of subs) { try { fn() } catch { /* a reader mid-unmount */ } }
    },
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) },
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The bar's date (and its time for an intraday bar), in ET.
 *  Intraday chart times are unix seconds already shifted to ET wall-clock (chart/barTime.toChartTime), so their UTC
 *  parts ARE the ET wall clock; a D/W/M time is a 'YYYY-MM-DD' string or a business-day object. */
export function formatScrubTime(time) {
  if (time == null) return ''
  if (typeof time === 'number' && Number.isFinite(time)) {
    const d = new Date(time * 1000)
    let h = d.getUTCHours()
    const m = d.getUTCMinutes()
    const ap = h >= 12 ? 'PM' : 'AM'
    h = h % 12 || 12
    // "ET": the market's clock, said where the time is shown (top-tier audit round 2 §1).
    return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${h}:${String(m).padStart(2, '0')} ${ap} ET`
  }
  let y, mo, dd
  if (typeof time === 'object' && Number.isFinite(time.year)) {
    y = time.year; mo = time.month; dd = time.day
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(time))
    if (!m) return ''
    y = Number(m[1]); mo = Number(m[2]); dd = Number(m[3])
  }
  return `${MONTHS[(mo || 1) - 1]} ${dd}, ${y}`
}

/** What the strip shows for a scrubbed bar: its close, and the change from the first bar on screen. */
export function scrubQuote(bar) {
  if (!bar || !Number.isFinite(bar.close)) return null
  const base = Number.isFinite(bar.base) && bar.base !== 0 ? bar.base : null
  return {
    price: bar.close,
    change: base != null ? bar.close - base : null,
    changePct: base != null ? ((bar.close - base) / base) * 100 : null,
    label: formatScrubTime(bar.time),
  }
}
