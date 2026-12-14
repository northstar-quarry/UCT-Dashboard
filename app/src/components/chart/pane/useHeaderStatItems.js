// The member's header stats (Chart Settings -> Header): which fields show, the data each needs, and the items
// ChartMetaRow draws. Moved out of ChartPane unchanged so a Multi chart cell shows the SAME stats as the main chart
// (owner 2026-12-05, 2a). `enabled` = the row can render (ChartPane's infoGate); off, nothing is fetched.
import { useCallback, useMemo, useState } from 'react'
import useHeaderSnapshot from './useHeaderSnapshot'
import useHeaderExtrasWarm from './useHeaderExtrasWarm'
import { useChartPerformance as useWatchlistPerformance, useChartMeta as useWatchlistMeta } from '../restedReaders'
import { useChartVolumeCurve as useVolumeCurve, useChartThemes as useWatchlistThemes } from '../restedReaders'
import { useChartColumnFacts } from '../restedReaders'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import { PERF_HEADER_KEYS, QUOTE_HEADER_KEYS, META_HEADER_KEYS, THEME_HEADER_KEYS, CURVE_HEADER_KEYS } from '../headerFields'
import { headerStatKeys, statLabelsOf, statNeedsQuote, statFactFields, headerStatItems, HEADER_STAT_BY_KEY } from '../headerStatCatalog'
import { customStatsOf, customStatKey, isCustomStatKey } from '../headerCustomStats'
import { withDevStatFill } from './devStatFill'

const NO_HEADER = {}
// ⚡ (2026-12-13, the flip's renders) ONE empty colour map: `hdr.colors || {}` was a new object on every render of a pane whose
// member set no colours (the default), so `metaItems` below was rebuilt on every ChartPane render and the stats row
// (ChartMetaRow, memo'd on it) drew again with nothing changed
const NO_COLORS = Object.freeze({})

/**
 * @returns {{ metaItems: object[], shownCustomStats: object[]|null, onHeaderCustomStats: Function,
 *   nextEarningsHintDate: string|null, customValues: object|null, statLabels: object }}
 */
export default function useHeaderStatItems({ sym, cs, enabled, isEcon = false, isFundLike = false, isDelisted = false, companyName = null, warmDelisted = enabled }) {
  const hdr = cs?.header || NO_HEADER
  const hdrColors = hdr.colors || NO_COLORS
  const { data: fund } = useHeaderSnapshot(sym, !!enabled && !isEcon)
  // Info Row — the fields the user picked (migrates a legacy show* blob). Each extra data
  // source (live quote / perf / rvol+ipo meta / theme) is fetched for THIS one symbol ONLY
  // when a field that needs it is actually shown.
  // An economic series has no market cap, earnings, quote or theme — no info row.
  // (owner 11-16) the stat library: `header.fields` may hold any catalog stat (headerStatCatalog.js), in the
  // member's order, each with an optional short rename in `header.statLabels`. Absent = today's exact row.
  const infoFieldKeys = useMemo(() => (isEcon ? [] : headerStatKeys(hdr)), [hdr, isEcon])
  const statLabels = useMemo(() => statLabelsOf(hdr), [hdr])
  const infoGate = enabled
  // A delisted ticker has no live feed, so never open the live-quote poll for one
  // (it would return nothing and render a broken 0.00%). Its Info-Row quote fields
  // simply don't show — every other (static) field still resolves.
  const wantsQuote = infoGate && !isDelisted && infoFieldKeys.some((k) => QUOTE_HEADER_KEYS.has(k) || statNeedsQuote(k))
  const wantsMeta = infoGate && infoFieldKeys.some((k) => META_HEADER_KEYS.has(k))
  const wantsTheme = infoGate && infoFieldKeys.some((k) => THEME_HEADER_KEYS.has(k))
  const wantsPerf = infoGate && infoFieldKeys.some((k) => PERF_HEADER_KEYS.has(k))
  const wantsCurve = infoGate && infoFieldKeys.some((k) => CURVE_HEADER_KEYS.has(k))
  const { prices: hdrPrices } = useRealtimePrices(wantsQuote ? [sym] : [])
  const { metaData: hdrMeta } = useWatchlistMeta(wantsMeta ? [sym] : [])
  const { themeData: hdrTheme } = useWatchlistThemes(wantsTheme ? [sym] : [])
  const { perfData } = useWatchlistPerformance(wantsPerf ? [sym] : [])
  // One request per chart symbol (its own curve rides the market one), never per tick.
  const volCurve = useVolumeCurve(wantsCurve, wantsCurve ? [sym] : [])
  // The library stats from the nightly snapshot: asked for only while one is shown, only the fields it needs.
  const factFields = useMemo(() => (infoGate && !isEcon ? statFactFields(infoFieldKeys) : []), [infoGate, isEcon, infoFieldKeys])
  const hdrFacts = useChartColumnFacts(factFields.length ? [sym] : [], factFields)
  const factsRow = factFields.length ? (hdrFacts?.[sym] || null) : null   // a stable row (the hook's `{}` is new each render)
  // The rows a member is about to reach have these same reads asked for ahead, each only
  // while this header makes it (the delisted check: for every real ticker, on a pane whose
  // info row can show, as with the snapshot: a compact or mini pane asks for no row).
  useHeaderExtrasWarm({ perf: wantsPerf, theme: wantsTheme, meta: wantsMeta, curve: wantsCurve, delisted: warmDelisted })
  // Custom stats (owner 11-16, headerCustomStats.js): the chosen ones are handed to StockChart, which computes each
  // over the chart's own bars (engine/customStatCompute.js) and reports the values back only when one changes.
  const shownCustomStats = useMemo(() => {
    if (!infoGate) return null
    const on = new Set(infoFieldKeys)
    const list = customStatsOf(hdr).filter((c) => on.has(customStatKey(c.id)))
    return list.length ? list : null
  }, [hdr, infoFieldKeys, infoGate])
  const [customValues, setCustomValues] = useState(null)
  const onHeaderCustomStats = useCallback((v) => setCustomValues(v && Object.keys(v).length ? v : null), [])
  // (2026-12-13) the items read THIS symbol's entry of each map, so they are keyed on that entry: a tick for another symbol
  // (a new map with this symbol's entry the same object) builds nothing
  const quoteRow = hdrPrices?.[sym]
  const metaRow = hdrMeta?.[sym]
  const perfRow = perfData?.[sym]
  const themeRow = hdrTheme?.[sym]
  const metaItems = useMemo(() => {
    const ctx = { fund, quote: quoteRow, meta: metaRow, perf: perfRow, theme: themeRow, name: companyName, isFundLike, facts: factsRow, custom: customValues, header: hdr, volCurve, sym }
    // one pure builder (headerStatCatalog.js): value, colour override / sign tint, and the member's rename
    const items = headerStatItems(infoFieldKeys, statLabels, hdrColors, ctx)
    // ⛔ DEV ONLY (owner 11-17): placeholder values for empty stats on localhost, so a stat's look can be judged.
    // `import.meta.env.DEV` is false in a build, so Vite drops this branch AND devStatFill.js; `?realstats` turns it off.
    if (import.meta.env.DEV && import.meta.env.MODE !== 'test') {
      return withDevStatFill(items, sym, {
        colors: hdrColors,
        isSigned: (it) => (isCustomStatKey(it.key) ? !!customValues?.[it.key]?.signed : !!HEADER_STAT_BY_KEY[it.key]?.signed),
      })
    }
    return items
  }, [infoFieldKeys, statLabels, hdrColors, fund, quoteRow, metaRow, themeRow, perfRow, factsRow, sym, companyName, isFundLike, volCurve, customValues, hdr])
  // The SAME next-earnings date the header's "Next Earnings" field shows, handed to the chart's "E" marker so the two
  // always agree (owner test 11-16: the header read 12/9 while /api/chart/markers had no upcoming row → no E).
  const nextEarningsHint = (fund?.next_earnings || hdrMeta?.[sym]?.next_earnings || null)
  const nextEarningsHintDate = typeof nextEarningsHint === 'string' ? nextEarningsHint.slice(0, 10) : null

  return { metaItems, shownCustomStats, onHeaderCustomStats, nextEarningsHintDate, customValues, statLabels }
}
