import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import CompanyLogo from '../../../components/CompanyLogo'
import UIcon from '../../../components/ui/UIcon'
import haptics from '../../../components/mobile/haptics'
import { POPULAR_RESULTS, CHIPS, INDICES_PRESET, matchQ, rowIdentity, shownTicker, isBreadthRow, breadthChipRows, canonicalTicker, coinRows, CRYPTO_PRESET } from '../../../components/chart/symbolSearchModel'
import useMarketIndicators from '../../../hooks/useMarketIndicators'
import { buildingRatio, ratioRows, unfinishedRatio, COMMON_LEGS, RATIO_OPERATORS, RATIO_PRESETS } from '../../../components/chart/ratioSearch'
import { isRatioSymbol } from '../../../lib/ratioSymbol'
import uctMark from '../../../components/intro/assets/compass-mark.webp'
import { listRecents } from './mobileRecents'
import { SearchRecentsSync } from '../../../lib/searchRecentsSync'
import useUserTickerSet from '../../../hooks/useUserTickerSet'
import { localMatches, mergeResults, rememberNames, knownName } from './searchLocal'
import useRowQuotes from './useRowQuotes'
import { pairPriceDigits } from '../../../lib/cryptoPairs'
import { quoteNumber, quotePercent, quotePrice, quoteTone } from '../../../lib/presentation/quoteFormat'
import styles from './MobileCharts.module.css'
import qs from './MobileSymbolSheet.module.css'

const ROW_TONE = { up: qs.up, down: qs.down, flat: '', none: '' }

// The Popular list's names, so a local match from it (or from the member's own lists) carries one before the server answers.
rememberNames(POPULAR_RESULTS)

// Same shape the desktop dropdown accepts as a typeable ticker (SymbolSearch's
// "Go to X" fallback): letters, digits, dot, hyphen — never spaces.
const TICKERISH = /^[A-Z][A-Z0-9.-]{0,9}$/
// The Recent rows the sheet shows (the list itself keeps more: mobileRecents CAP).
const SHEET_RECENTS = 12

/* Full-screen symbol search — the phone door onto /api/ticker-search. Opens
 * with the keyboard up (16px input so iOS never zooms), shows Recents +
 * Popular while empty, live results while typing, and always offers a
 * "Go to X" row so any symbol works even before the ranked list knows it.
 *
 * All search state lives in SearchBody, which the Sheet unmounts on close —
 * every open starts from a fresh query with no reset effects.
 */
export default function MobileSymbolSheet({ open, onClose, onPick, className = '', economic = false }) {
  return (
    <Sheet open={open} onClose={onClose} variant="fullscreen" ariaLabel="Symbol search" className={`${styles.searchPanel} ${className}`}>
      <SearchBody onClose={onClose} onPick={onPick} economic={economic} />
    </Sheet>
  )
}

function SearchBody({ onClose, onPick, economic = false }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  /* ⭐ THE CATEGORY FILTER THE API ALREADY SUPPORTED. `/api/ticker-search` has
     taken a `type` param since it was written and the desktop dropdown has had
     chips for it; the phone — the surface where a long ambiguous list costs the
     most — had no control at all. */
  const [chip, setChip] = useState('all')
  const [breadthPayload, setBreadthPayload] = useState(null)
  // ⭐ The desktop dropdown's Breadth list, from the same shared builder (UCT + the
  // breadth-derived market indicators + the published universes).
  const marketIndicators = useMarketIndicators()
  const miRows = marketIndicators.ready ? marketIndicators.rows : null
  const breadthAll = useMemo(
    () => breadthChipRows(breadthPayload?.symbols, breadthPayload?.display_symbols, miRows),
    [breadthPayload, miRows])
  // ⭐ ECONOMIC — the desktop dropdown's rule, same lazy module: opt-in per host,
  // present only once `/api/econ/catalog` answered 200 for this member.
  const [econ, setEcon] = useState(null)
  const chips = useMemo(() => (econ ? econ.withEconomicChip(CHIPS) : CHIPS), [econ])
  const inputRef = useRef(null)
  const abortRef = useRef(null)

  // Focus once the sheet has painted (mount = open; the Sheet unmounts us on close).
  useEffect(() => {
    const t = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(t)
  }, [])

  useEffect(() => {
    if (!economic || econ) return undefined
    let alive = true
    import('../../../components/chart/economic/econSearch')
      .then((m) => m.probeEconomic().then((ok) => { if (alive && ok) setEcon(m) }))
      .catch(() => { /* offline: no economic chip */ })
    return () => { alive = false }
  }, [economic, econ])

  // The UCT breadth catalog, fetched once — the Breadth chip filters this list
  // rather than the ticker index, exactly as the desktop dropdown does.
  useEffect(() => {
    if (breadthPayload) return undefined
    let alive = true
    fetch('/api/breadth-symbols')
      .then((r) => (r.ok ? r.json() : { symbols: [] }))
      .then((d) => {
        if (!alive) return
        setBreadthPayload({ symbols: d.symbols || [], display_symbols: d.display_symbols || {} })
      })
      .catch(() => { /* leave empty — the chip then shows nothing, never a crash */ })
    return () => { alive = false }
  }, [breadthPayload])

  // Debounced predictive fetch — the same endpoint + cadence the desktop
  // SymbolSearch uses (150ms, aborting the in-flight request on re-key).
  // The empty-query case never reaches here: handleChange clears results
  // synchronously in the event handler.
  useEffect(() => {
    // a ratio being typed (QQQ/SP): its LAST symbol is searched, whole formulas are listed (chart/ratioSearch)
    const b = buildingRatio(query)
    const q = b ? b.leg : query.trim()
    if (b && !q) { setResults(ratioRows(COMMON_LEGS, b)); return undefined }
    if (!q) return undefined
    const put = (rows) => setResults(b ? ratioRows(rows, b) : rows)
    if (chip === 'ratio' && !b) { setResults(RATIO_PRESETS.filter((r) => matchQ(r, q))); return undefined }
    // Indices and Breadth are closed, client-side lists on both surfaces — no
    // round trip can improve an answer we already hold in full.
    if (chip === 'index') { put(INDICES_PRESET.filter((r) => matchQ(r, q))); return undefined }
    if (chip === 'breadth') { put(breadthAll.filter((r) => matchQ(r, q))); return undefined }
    if (chip === 'crypto') put(coinRows(null, q))   // the known coins now, the server's list under them when it lands
    const typeParam = chip === 'ratio' ? '' : (chips.find((c) => c.key === chip)?.type || '')
    const t = setTimeout(async () => {
      try {
        abortRef.current?.abort()
        const ctl = new AbortController()
        abortRef.current = ctl
        const url = `/api/ticker-search?q=${encodeURIComponent(q)}&limit=20${typeParam ? `&type=${typeParam}` : (econ && !b ? '&type=all_economic' : '')}`
        const r = await fetch(url, { signal: ctl.signal, credentials: 'include' })
        if (!r.ok) return
        const data = await r.json()
        let arr = Array.isArray(data?.results) ? data.results : []
        // Belt and braces, mirroring the desktop: an older backend that ignores
        // `type` must not make the chip look broken.
        if (typeParam && arr.some((x) => x.type)) arr = arr.filter((x) => x.type === typeParam)
        rememberNames(arr)
        put(chip === 'crypto' ? coinRows(arr, q) : arr)
      } catch { /* aborted / offline — keep whatever is showing */ }
    }, 150)
    return () => clearTimeout(t)
  }, [query, chip, breadthAll, econ, chips])

  const handleChange = (e) => {
    const v = e.target.value.toUpperCase()
    setQuery(v)
    if (!v.trim()) setResults([])
  }

  const commit = (ticker) => {
    haptics.tap()
    if (unfinishedRatio(ticker)) { setQuery(String(ticker).toUpperCase()); inputRef.current?.focus(); return }
    onPick(canonicalTicker(ticker, breadthAll))
  }

  const q = query.trim().toUpperCase()
  const goTo = (chip !== 'crypto' && TICKERISH.test(q)) || isRatioSymbol(q)   // ("BTC" under Crypto is BTCUSD: coinRows)
  // an operator key: added to the text (1/x wraps it), the keyboard staying up
  const putOp = (op) => {
    haptics.tap()
    const t = query.trim()
    setQuery(op.wrap ? (buildingRatio(t) ? `1/(${t})` : `1/${t}`) : query + op.put)
    inputRef.current?.focus()
  }
  /* ⭐ Top-tier audit #9: INSTANT LOCAL MATCHES. The member's recents, their lists' symbols (watchlists + Flagged) and
     Popular are matched in the same frame as the keystroke; the server's ranked answer joins under them when it lands
     (searchLocal.mergeResults: rows on screen keep their places). Only on the All chip and outside a ratio being
     built: the other chips are their own closed lists or a filtered server search. */
  const held = useUserTickerSet()
  const localOn = chip === 'all' && !buildingRatio(query)
  const local = useMemo(
    () => (q && localOn ? localMatches(q, { recents: listRecents(), held, popular: POPULAR_RESULTS }) : []),
    [q, localOn, held])
  const shownRows = q && localOn ? mergeResults(q, local, results) : results
  const exactShown = shownRows.some((r) => r.ticker === q || shownTicker(r) === q)
  // Lane RC: the list follows the member across devices (lib/searchRecentsSync.js); a synced list re-renders the sheet.
  const [, setSyncTick] = useState(0)
  const onRecentsSynced = useCallback(() => setSyncTick((n) => n + 1), [])
  const recents = q ? [] : listRecents().slice(0, SHEET_RECENTS)
  const browseRows = q ? [] : (chip === 'all' ? POPULAR_RESULTS : chip === 'crypto' ? CRYPTO_PRESET : [])
  /* ⭐ Top-tier audit #9: PRICE AND DAY CHANGE ON EVERY RESULT ROW, for the rows on screen (useRowQuotes: the shared
     REST quote store, never the stream). A row whose quote is not known yet shows its reserved slot empty: no
     placeholder, no row that grows when the number lands. */
  const quoteOf = useRowQuotes(q
    ? shownRows.filter((r) => !r.economic && !isBreadthRow(r)).map((r) => r.leg || r.ticker)
    : [...recents, ...browseRows.filter((r) => !isBreadthRow(r)).map((r) => r.ticker)])
  const quoteCell = (r) => {
    if (r.economic || isBreadthRow(r)) return null
    const qt = quoteOf(r.leg || r.ticker)
    // lib/presentation/quoteFormat: "5.12" (was "5.1200"), "0.0045", "+1.23%"; a quote with no change figure leaves the
    // slot blank (it read a green "+0.00%": `Number(null)` is 0), and an unchanged one is grey.
    const px = quoteNumber(qt?.price)
    const has = px != null && px > 0
    const chg = has ? qt?.change_pct : null
    return (
      <span className={qs.quote} data-row-quote="">
        <span className={qs.price}>{has ? quotePrice(px, { decimals: pairPriceDigits(r.leg || r.ticker, px) }) : ''}</span>
        <span className={`${qs.chg} ${ROW_TONE[quoteTone(chg)]}`}>{quotePercent(chg, { absent: '' })}</span>
      </span>
    )
  }

  /* ⛔ THE ROW NOW SAYS WHAT THE SYMBOL IS. It used to render a logo, a ticker
     and a name and drop everything else the endpoint returned — so a DELISTED
     ticker was visually identical to a live one, and tapping it produced a dead
     chart with nothing having warned you. `rowIdentity` is the same function the
     desktop dropdown uses, so the two surfaces cannot drift again. */
  const row = (r, keyPrefix = '') => {
    if (r.economic && econ) {
      // The clean name leads, the display symbol follows — never a company logo.
      return (
        <button key={`${keyPrefix}${r.ticker}`} type="button" className={styles.resultRow}
          onClick={() => commit(r.ticker)}>
          <econ.EconGlyph size={30} />
          <span className={styles.resultName} style={{ color: 'var(--text)' }}>{r.name}</span>
          <span className={styles.resultTags}>
            <span className={styles.resultExch}>{r.symbol}</span>
            <span className={styles.symBadge}>Economic</span>
          </span>
        </button>
      )
    }
    const { exchange, badge } = rowIdentity(r)
    return (
      <button key={`${keyPrefix}${r.ticker}`} type="button"
        className={`${styles.resultRow} ${badge?.kind === 'delisted' ? styles.resultRowDelisted : ''}`}
        onClick={() => commit(r.ticker)}>
        {isBreadthRow(r)
          ? <img src={uctMark} alt="" width={30} height={30} className={styles.resultMark} />
          : <CompanyLogo sym={r.leg || r.ticker} size={30} round />}
        <span className={styles.resultTicker}>{shownTicker(r)}</span>
        <span className={styles.resultName}>{r.name || ''}</span>
        <span className={styles.resultTags}>
          {exchange && <span className={styles.resultExch}>{exchange}</span>}
          {badge && (
            <span className={`${styles.symBadge} ${styles[`symBadge_${badge.kind}`] || ''}`}>{badge.text}</span>
          )}
        </span>
        {quoteCell(r)}
      </button>
    )
  }

  return (
    <>
      <SearchRecentsSync recents={recents} onRecents={onRecentsSynced} />
      <div className={styles.searchHead}>
        <div className={styles.searchInputWrap}>
          <UIcon name="search" size={16} gold={false} />
          <input
            ref={inputRef}
            className={styles.searchInput}
            value={query}
            onChange={handleChange}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && q) {
                // Follow the visual order: the "Go to X" row leads when the exact
                // ticker isn't in the ranked results; otherwise the top result
                // (the backend ranks exact matches first).
                const target = (!exactShown && goTo) ? q : shownRows[0]?.ticker
                if (target) commit(target)
              }
              if (e.key === 'Escape') onClose()
            }}
            placeholder="Search symbol"
            aria-label="Search symbol"
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            inputMode="text"
          />
        </div>
        <button type="button" className={styles.cancelBtn} onClick={onClose}>Cancel</button>
      </div>

      <div className={styles.symChipRow} role="group" aria-label="Build a ratio">
        {RATIO_OPERATORS.map((op) => (
          <button key={op.label} type="button" className={styles.symChip} aria-label={op.title} title={op.title}
            onMouseDown={(e) => e.preventDefault()} onClick={() => putOp(op)}>{op.label}</button>
        ))}
      </div>

      <div className={styles.symChipRow} role="tablist" aria-label="Filter symbols by category">
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            role="tab"
            aria-selected={chip === c.key}
            className={`${styles.symChip} ${chip === c.key ? styles.symChipActive : ''}`}
            onClick={() => { haptics.tap(); setChip(c.key) }}
          >{c.label}</button>
        ))}
      </div>

      <div className={styles.sheetList}>
        {q ? (
          <>
            {!exactShown && goTo && (
              <button type="button" className={styles.resultRow} onClick={() => commit(q)}>
                <span className={styles.rowIcon}><UIcon name="chevronRight" size={16} gold={false} /></span>
                <span className={styles.resultTicker}>{q}</span>
                <span className={styles.resultName}>Go to {q}</span>
              </button>
            )}
            {shownRows.map((r) => row(r))}
            {shownRows.length === 0 && !goTo && (
              <div className={styles.emptyHint}>No matches.</div>
            )}
          </>
        ) : (
          <>
            {recents.length > 0 && (
              <>
                <div className={styles.sectionLabel}>Recent</div>
                {recents.map((sy) => row({ ticker: sy, name: knownName(sy) }, 'r-'))}
              </>
            )}
            <div className={styles.sectionLabel}>{chip === 'economic' && econ ? 'Economic series' : 'Popular'}</div>
            {(chip === 'index' ? INDICES_PRESET
              : chip === 'breadth' ? breadthAll
              : (chip === 'economic' && econ) ? econ.browseEconomicRows()
              : chip === 'ratio' ? RATIO_PRESETS
              : chip === 'crypto' ? CRYPTO_PRESET
              : chip === 'all' ? POPULAR_RESULTS
              : POPULAR_RESULTS.filter((r) => r.type === chips.find((c) => c.key === chip)?.type)
            ).map((r) => row(r, 'p-'))}
          </>
        )}
      </div>
    </>
  )
}
