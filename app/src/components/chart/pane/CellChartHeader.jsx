// ⭐⭐ THE CHART HEADER OF A CHART IN A GRID (owner 2026-12-22): one component for every sheet of charts, the Multi Chart
// board (GridChartCell) and the breadth drill's Grid (ScanGrid). It was GridChartCell's own; the breadth cards wore only
// the title of it and had none of its controls, so the two looked and worked differently. It is the /charts header itself
// (ChartIdentityRow with the timeframe bar as its middle slot, in the `.widgetIntegrated` scope): logo + title + day change
// · timeframes · chart type · date navigator · the member's stats · session · clock · the host's buttons, at the member's
// chart Text size, painted with the canvas the chart draws. It FITS as the main chart's does (useRowLadder, ChartPane's
// shed order): the clock goes, the name becomes the ticker, the stats abbreviate, timeframes fold one at a time, then the
// stats, the chart type, the date navigator, the day change and the session switch go. The full ChartPane is never
// mounted in a cell (its fundamentals fetch per cell is the 16x7 herd of 8/5); only its header parts.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ChartIdentityRow from './ChartIdentityRow'
import ChartMetaRow from './ChartMetaRow'
import ChartTfBar from './ChartTfBar'
import ChartTypeMenu from './ChartTypeMenu'
import ChartDateNav from '../../../pages/charts/widgets/ChartDateNav'
import useRowLadder from './useRowLadder'
import { trimTimeframes } from './headerFit'
import { headerColors } from './headerDefaultColors'
import { chartTypeCanvasEntry, chartHeaderStyleVars } from './headerChrome'
import { headerScaleFor, uctHeaderZoom } from '../../../pages/charts/uctHeaderSlot'
import { menuVarsForCanvas } from '../../../utils/dividerColor'
import { tfLabel, tfSortKey } from '../timeframes'
import { pairDayGain, pairNote as pairNoteOf, pairNoteText, pairQuoteView, pairSourceTitle, useCryptoPair, useCryptoQuote } from '../../../lib/cryptoPairs'
import { TF_ORDER } from '../keyboardShortcuts'
import wsStyles from '../../../pages/charts/ChartsWorkspace.module.css'

// (one empty list, so an unset favourite row keeps the tf memos stable)
const NO_TFS = Object.freeze([])
const NO_ITEMS = Object.freeze([])

// Where a header of a host's sheet last fitted, by `fitKey|width`: a sheet that mounts cards while it scrolls starts each
// one at its neighbour's level (checked, then corrected: useRowLadder `startLevelFor`) instead of climbing from the full row.
const lastFits = new Map()

/**
 * @param headerCs    the member's main chart settings over the DEFAULTS (header fields, timeframes, title, colours)
 * @param effectiveCs what the canvas draws with (the main blob over the seed): text size, canvas, chart type
 * @param persist     (nextFullSettings) => void: where a header edit lands (the main chart)
 * @param session     the RTH / EXT switch (useCellSession), or null
 * @param note        a host's own line of text (the breadth list's sector · industry); the first thing to go
 * @param tail        a host's own node after the stats (the Groups badge); `tailSig` says when its width changes
 * @param keepChange the day change outlasts the session switch (a list ranked by the day's move)
 * @param identity    extra ChartIdentityRow props (symbol search, day gain)
 */
export default function CellChartHeader({
  sym, tf, headerCs, effectiveCs, canvasTheme = null, companyName = null, metaItems = NO_ITEMS, isEcon = false,
  onTf, onTfIntent = null, onTfsNear = null, onTfChosen = null, persist, session = null, dateNavRef,
  note = null, tail = null, tailSig = '', identity = null, rightSlot = null,
  className = '', fitKey = null, rootProps = null, keepChange = false,
}) {
  const hdr = headerCs.header || {}
  const favTfs = Array.isArray(hdr.timeframes) ? hdr.timeframes : NO_TFS
  const customTfs = Array.isArray(hdr.customTimeframes) ? hdr.customTimeframes : NO_TFS
  // ⭐ THE MAIN CHART'S TIMEFRAME ROW (owner 2026-12-19): the member's favourited timeframes, the same ⌄ menu
  // (favourite / custom intervals, written to the MAIN chart) and the chart-type button.
  const cellTfs = useMemo(() => {
    const codes = favTfs.length ? [...favTfs] : [...TF_ORDER]
    if (tf && !codes.includes(tf)) codes.push(tf)
    codes.sort((a, b) => tfSortKey(a) - tfSortKey(b))
    return codes.map(c => [c, tfLabel(c)])
  }, [favTfs, tf])
  const headerCsRef = useRef(headerCs)
  headerCsRef.current = headerCs
  const patchMainHeader = useCallback((patch) => {
    const cur = headerCsRef.current
    persist({ ...cur, header: { ...(cur.header || {}), ...patch }, preset: 'custom' })
  }, [persist])
  const tfMenu = useMemo(() => ({
    favorites: favTfs,
    customCodes: customTfs,
    onToggleFav: (code) => patchMainHeader({ timeframes: favTfs.includes(code) ? favTfs.filter(c => c !== code) : [...favTfs, code] }),
    onAddCustom: (code) => { if (!customTfs.includes(code)) patchMainHeader({ customTimeframes: [...customTfs, code] }); onTf(code) },
    onRemoveCustom: (code) => patchMainHeader({ customTimeframes: customTfs.filter(c => c !== code), timeframes: favTfs.filter(c => c !== code) }),
  }), [favTfs, customTfs, patchMainHeader, onTf])

  const ink = useMemo(() => headerColors(headerCs, canvasTheme), [headerCs, canvasTheme])
  const colors = hdr.colors || {}
  const titleMode = hdr.titleMode
  // A COIN, as ChartPane's header reads one: its own name and its own quote (cents would write PEPEUSD's move "0.00"), no
  // market clock. Nothing is asked for any other symbol.
  const pair = useCryptoPair(sym)
  const { quote: pairQuote } = useCryptoQuote(sym, !!pair)
  const pairGain = pair ? pairDayGain(pairQuote) : null
  const pairView = pair ? pairQuoteView(pairQuote) : null
  const pairNote = pairGain || pairView?.old ? pairNoteText(pairView, true) : null
  const name = pair?.name || companyName
  const titleLabel = !sym ? ''
    : titleMode === 'ticker' ? sym
    : titleMode === 'both' ? (name && name !== sym ? `${sym} (${name})` : sym)
    : (name || sym)
  const headScale = headerScaleFor(effectiveCs?.textSize ?? 11, 11)
  // painted with the canvas the chart DRAWS (effectiveCs: the main blob over the seed), so the header never wears a
  // default background the blob does not carry (12-20: #17181a over a #0f0f0f chart)
  const chrome = useMemo(
    () => chartTypeCanvasEntry(effectiveCs, canvasTheme === 'sunrise' ? 'sunrise' : 'default'),
    [effectiveCs, canvasTheme])
  const headStyle = useMemo(() => ({
    ...(chartHeaderStyleVars(chrome) || {}),
    '--uhd-s': String(headScale),
  }), [chrome, headScale])
  // The date navigator's calendar popover, painted for this canvas (ChartPane's menuVars)
  const menuVars = useMemo(() => menuVarsForCanvas(chrome?.canvas), [chrome])

  const headRef = useRef(null)
  const identityRef = useRef(null)
  const tfBarRef = useRef(null)
  const [headW, setHeadW] = useState(0)   // 0 = not laid out yet (jsdom: never), so a mount read of 0 renders nothing more
  useLayoutEffect(() => {
    const el = headRef.current
    if (!el) return undefined
    const read = () => setHeadW(Math.round(el.clientWidth))
    read()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // the width in HEADER units (a bigger Text size is a narrower row), as ChartPane keys its fit
  const fitWidth = headW ? Math.round(headW / uctHeaderZoom(headScale)) : null
  const [rowLevel, setRowLevel] = useState(0)
  const L_TF = 4                                            // ChartPane's first timeframe fold
  const L_META = L_TF + Math.max(0, cellTfs.length - 1)     // after the last fold
  const rowFull = rowLevel < 1                              // the clock and the host's own note
  const rowTicker = rowLevel >= 2
  const rowAbbrev = rowLevel >= 3
  const rowCap = rowLevel >= L_TF ? Math.max(1, cellTfs.length - (rowLevel - L_TF + 1)) : 99
  const rowHideMeta = rowLevel >= L_META
  const rowHideChartType = rowLevel >= L_META + 1
  // ChartPane's order after the stats: chart type, the date navigator, the day change, the session pill
  const rowHideDateNav = rowLevel >= L_META + 2
  const rowHideChange = rowLevel >= L_META + (keepChange ? 4 : 3)
  const rowHideSession = rowLevel >= L_META + (keepChange ? 3 : 4)
  const shownTfs = trimTimeframes(cellTfs, tf, rowCap)
  const infoSig = metaItems.map((i) => `${i.label.length}:${String(i.value ?? '').length}${i.style ? `:${i.style.size || ''}${i.style.box ? 'b' : ''}` : ''}`).join(',')
  const fitName = (w) => `${fitKey}|${w}|${titleMode}|${cellTfs.length}`
  useRowLadder({
    on: !!fitWidth,
    width: fitWidth,
    content: `${sym}|${titleMode}|${titleLabel}|${infoSig}|${tailSig}|${note || ''}|${pairNote || ''}|${cellTfs.length}`,
    level: rowLevel,
    setLevel: setRowLevel,
    max: L_META + 4,
    deferMeasure: true,
    deferKey: `${sym}|${titleMode}`,
    measureKey: `${sym}|${titleMode}|${tf}`,
    // ⚡ (2026-12-23, R2a) every read a commit made in a task owes is taken in the next frame (the slow-device traces: this
    // read forced 28 ms of layout over 18 grid switches inside their commits); the row is the frame-phase net's target
    // (useRowLadder): a commit made inside a frame is read on its ResizeObserver delivery, before that frame's paint
    fitEl: () => identityRef.current,
    startLevelFor: fitKey ? (w) => lastFits.get(fitName(w)) ?? null : null,
    onSettled: fitKey ? (l) => { if (lastFits.size > 200) lastFits.clear(); lastFits.set(fitName(fitWidth), l) } : null,
    isClipped: () => {
      const row = identityRef.current
      const clipped = (el) => !!el && el.scrollWidth > el.clientWidth + 1
      return clipped(row) || (!!row && [...row.children].some(clipped)) || clipped(tfBarRef.current)
    },
  })

  return (
    <div ref={headRef} className={`${wsStyles.widgetIntegrated} ${wsStyles.cellHead} ${className}`} style={headStyle} {...rootProps}>
      <ChartIdentityRow
        rootRef={identityRef}
        sym={sym || ''}
        displayLabel={rowTicker ? (sym || '') : titleLabel}
        labelColor={colors.title || null}
        defaultLabelColor={ink.title}
        logoSym={sym || null}
        showChange={!!sym && !rowHideChange && hdr.showChange !== false && !(pair && !pairGain)}
        dayGain={pairGain ? { ...pairGain, title: pairSourceTitle(pairView) } : null}
        // (their plan requires the credit wherever their price shows; and an old price says when the coin last traded)
        sourceNote={rowHideChange ? null : pairNoteOf(pairView, pairNote)}
        dayGainColors={{ up: ink.dayChangeUp, down: ink.dayChangeDown }}
        session={rowHideSession ? null : session}
        showClock={rowFull && !pair}
        middleSlot={(
          <ChartTfBar rootRef={tfBarRef} tf={tf} visibleTfs={shownTfs} onTf={onTf} onTfIntent={onTfIntent} onTfsNear={onTfsNear} onChosen={onTfChosen} menu={tfMenu} styles={wsStyles}>
            {sym && !rowHideChartType && (
              <ChartTypeMenu value={effectiveCs.chartType || 'candles'}
                onPick={(t) => persist({ ...headerCsRef.current, chartType: t, preset: 'custom' })} />
            )}
            {/* the main chart's Time Navigator seat (ChartWidget tfBarAfterTf): this cell's own chart moves */}
            {sym && !isEcon && !rowHideDateNav && <ChartDateNav paneRef={dateNavRef} themeVars={menuVars} />}
            {sym && !rowHideMeta && <ChartMetaRow items={metaItems} abbrev={rowAbbrev} tight={!rowHideDateNav && !isEcon} styles={wsStyles} />}
            {note && rowFull && <span style={{ flex: '0 0 auto', whiteSpace: 'nowrap', opacity: 0.85 }}>{note}</span>}
            {tail}
          </ChartTfBar>
        )}
        rightSlot={rightSlot}
        integratedHeaderLook
        styles={wsStyles}
        {...identity}
      />
    </div>
  )
}
