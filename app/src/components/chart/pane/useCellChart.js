// What a chart in a grid needs beside its settings, shared by the Multi Chart cell (GridChartCell) and the breadth
// drill's Grid card (ScanGrid), so the header they both wear (CellChartHeader) does the same things on both.
import { useCallback, useEffect, useState } from 'react'
import useHeaderStatItems from './useHeaderStatItems'
import useEtfSymbols from '../../../hooks/useEtfSymbols'
import useBreadthSymbols from '../../../hooks/useBreadthSymbols'
import useMarketIndicators from '../../../hooks/useMarketIndicators'
import useMarketOpen from '../../../hooks/useMarketOpen'
import { isEconomicId } from '../engine/econMark'
import { isRatioSymbol } from '../../../lib/ratioSymbol'
import { isPairShaped } from '../../../lib/cryptoPairs'
import { getExtSessionCached } from '../../../utils/extSession'
import { resolveShowExtended, resolveShowOvernight, sessionToggleWrite } from '../../../utils/viewSession'
import { sessionClampApplies } from '../../../data/barStore/extendedSession'

/** The member's header stats, as the main chart shows them (owner 2026-12-05, 2a): the hook ChartPane uses, for this
 *  cell's symbol. Fund-like as the main chart reads it (ETF, breadth series, economic series, ^index): Market Cap "—". */
export function useCellStats({ sym, headerCs, enabled, companyName = null }) {
  const { isEtf } = useEtfSymbols()
  const breadthSyms = useBreadthSymbols()
  const isEcon = isEconomicId(sym) || isRatioSymbol(sym)   // (neither has a market cap, earnings or a theme)
  const miRec = useMarketIndicators().get(sym)
  const isIndicatorSeries = !!miRec && miRec.source_type !== 'volatility' && miRec.kind !== 'product'
  const isFundLike = !!sym && (isEtf(sym) || !!breadthSyms.get(sym) || isIndicatorSeries || isEcon || String(sym).startsWith('^'))
  const stats = useHeaderStatItems({ sym, cs: headerCs, enabled, isEcon, isFundLike, companyName })
  return { ...stats, isEcon }
}

/** The session switch: per-cell and unsaved on D / W / M, the main chart's extended-hours setting on intraday. */
export function useCellSession({ sym, tf, effectiveCs, persist, isEcon = false }) {
  const mkt = useMarketOpen()
  const [sessionView, setSessionView] = useState('regular')
  useEffect(() => { if (mkt.isOpen) setSessionView('regular') }, [mkt.isOpen])
  const isDWMtf = ['D', 'W', 'M'].includes(tf)
  const ext = getExtSessionCached().session
  const setExtHours = useCallback((on) => { persist(sessionToggleWrite(effectiveCs, on)) }, [effectiveCs, persist])
  const setOvernight = useCallback(() => { persist(sessionToggleWrite(effectiveCs, true, true)) }, [effectiveCs, persist])
  const session = (!sym || isEcon || isPairShaped(sym)) ? null   // (a coin trades around the clock: nothing to switch)
    : (isDWMtf
    ? { mode: 'dwm', view: sessionView, onView: setSessionView, extEnabled: ext === 'pre' || ext === 'post',
        extLabel: ext === 'pre' ? 'Include pre-market' : 'Include post-market', abbrev: true }
    : { mode: 'intraday', extHoursOn: resolveShowExtended(effectiveCs), onExtHours: setExtHours, abbrev: true,
        ...(sessionClampApplies(sym) ? { overnightOn: resolveShowOvernight(effectiveCs), onOvernight: setOvernight } : {}) })
  return { isDWMtf, sessionView, setSessionView, session }
}
