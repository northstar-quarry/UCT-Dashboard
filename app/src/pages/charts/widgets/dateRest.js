// app/src/pages/charts/widgets/dateRest.js
//
// ⭐ A CALENDAR DAY RESTED ON IS WARMED LIKE A TYPED DATE, FROM THE EDGE ONLY (2026-12-02, never-seen paths row 7).
// The date box warms a date while it is typed (chart/dateWarm.js). A date PICKED in the calendar popover (a day, a
// year) had no warm at all: the click then paid the history lake's index and pieces (cold 380-650 ms, measured
// 2026-11-28) or the race's origin read. The popover now names the day or year the pointer or focus RESTED on
// (ChartDateNav CALENDAR_REST_MS), and this hands it to the same warm.
//
// ⛔ EDGE ONLY. `dateWarm.draft` primes the lake's index and pieces (immutable edge objects; no origin is asked) for
// every key, and ALSO reads the front pane's own window through the store when it is told the pane's timeframe (`tf`).
// That read asks the lake first and the ORIGIN when the lake is short or refuses. A hover is not a decision to go
// anywhere, so this never names `tf`: nothing a rested day does can reach the origin, at any member count.
// ⛔ A REST NEVER STOPS A TYPED DRAFT (review of #3748). The widget's one warm holds one draft at a time; a rest is sent
// as `rest: true`, so it never aborts a live typed draft's prime and read-ahead (dateWarm.draft `rest`).
// (The popover's own typed field is a typed date: it goes through the widget's `onDraft`, like the header field.)

/**
 * @param {{draft: Function}} dateWarm the widget's date warm (chart/dateWarm.js createDateWarm)
 * @param {{sym?: string, tf?: string, tfs?: Iterable<string>}|null} ctx the widget's symbol, timeframe and linked timeframes
 * @param {number} ms the day rested on (UTC midnight)
 * @param {{neighbors?: (sym: string) => string[], showExtended?: boolean}} [o]
 * @returns {string[]} the keys primed (none when nothing was due)
 */
export function restWarm(dateWarm, ctx, ms, { neighbors = () => [], showExtended = false } = {}) {
  if (!dateWarm?.draft || !ctx?.sym || !Number.isFinite(ms)) return []
  const tfs = [ctx.tf, ...Array.from(ctx.tfs || [])].filter(Boolean)
  let near = []
  try { near = neighbors(ctx.sym) || [] } catch { near = [] }
  try {
    return dateWarm.draft(ms, { sym: ctx.sym, neighbors: near, tfs, showExtended: !!showExtended, rest: true }) || []
  } catch { return [] }
}
