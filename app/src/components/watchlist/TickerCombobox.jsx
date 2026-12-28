// TickerCombobox — inline, always-visible predictive ticker input.
//
// Distinct from chart/SymbolSearch (a badge that OPENS a search to navigate to
// one symbol): this is a bare input that stays mounted, is built for adding
// SEVERAL tickers in a row, and knows which symbols the target already holds.
//
// Implements the ARIA 1.2 combobox-with-listbox pattern: the input owns
// aria-activedescendant, the popup is a listbox, the rows are options.
import { forwardRef, useId, useImperativeHandle, useRef, useState, useCallback, useEffect, useMemo } from 'react'
import { unfinishedRatio } from '../chart/ratioSearch'
import { parseRatio, RATIO_MAX_LENGTH } from '../../lib/ratioSymbol'
import useTickerSuggest from '../../hooks/useTickerSuggest'
import UIcon from '../ui/UIcon'
import CompanyLogo from '../CompanyLogo'
import { LOGO_HOLD_MS, logoRowsOnScreen } from '../chart/logoHold'
import { POPULAR_RESULTS } from '../chart/symbolSearchModel'
import styles from './TickerCombobox.module.css'

const POPULAR_NAMES = new Map(POPULAR_RESULTS.map((r) => [r.ticker, r.name]))

const TickerCombobox = forwardRef(function TickerCombobox({
  onPick,
  onEscape,
  onDismiss,             // fired when focus leaves the input entirely (click-away)
  placeholder = 'Add symbol…',
  autoFocus = false,
  existingSyms = null,   // Set<string> — symbols already in the target list
  targetLabel = '',      // used in the "already in X" hint
  compact = false,
  // menu: the /charts board's floating add menu (UCT Signature). The search well and the
  // suggestion list stack inside ONE panel the host draws (the list sits in the flow, not
  // in a second floating box), and a row already in the list says so: a ✓ and "Added".
  menu = false,
}, ref) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [rawActiveIdx, setActiveIdx] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const blurTimer = useRef(null)
  const listboxId = useId()

  const { results: rawResults, loading, stale } = useTickerSuggest(query, { enabled: open, ratios: true, likeSymbolSearch: menu })
  // menu: a row the search answered without a name takes one this page already knows (the popular list's)
  const results = useMemo(() => (menu
    ? rawResults.map((r) => (r && !r.name && !r._typed && POPULAR_NAMES.has(r.ticker) ? { ...r, name: POPULAR_NAMES.get(r.ticker) } : r))
    : rawResults), [menu, rawResults])

  // menu: the rows' logos the way the chart's symbol search asks for them (../chart/logoHold): only once the text has
  // held LOGO_HOLD_MS, and only the rows on screen; a scroll releases the rows it brings in. A text typed through asks none.
  const [logoAt, setLogoAt] = useState({ q: null, rows: 0 })
  const logoListSig = menu && open ? results.map((r) => r && r.ticker).join(',') : ''
  useEffect(() => {
    if (!menu || !open) return undefined
    const t = setTimeout(() => { setLogoAt({ q: query, rows: logoRowsOnScreen(listRef.current) }) }, LOGO_HOLD_MS)
    return () => clearTimeout(t)
  }, [menu, open, query, logoListSig])
  // (SymbolSearch's resultKeys) the ticker, a second row of one ticker numbered
  const rowKeys = useMemo(() => {
    if (!menu) return null
    const seen = new Map()
    return results.map((r) => {
      const base = `${r._typed ? 'go:' : ''}${r.ticker}`
      const n = seen.get(base) || 0
      seen.set(base, n + 1)
      return n ? `${base}#${n}` : base
    })
  }, [menu, results])
  const logoHeld = (i) => !(logoAt.q === query && i < logoAt.rows)

  useImperativeHandle(ref, () => ({
    focus: () => { inputRef.current?.focus(); setOpen(true) },
  }), [])

  // Clamp during render rather than resetting from an effect on [results] — a
  // synchronous setState in an effect body cascades a second render pass. The
  // index is reset to 0 in onChange (an event handler), where it belongs.
  const activeIdx = Math.min(rawActiveIdx, Math.max(0, results.length - 1))

  useEffect(() => () => clearTimeout(blurTimer.current), [])

  // Keep the highlighted row visible during keyboard navigation.
  useEffect(() => {
    const el = listRef.current?.children?.[activeIdx]
    if (el?.scrollIntoView) el.scrollIntoView({ block: 'nearest' })
  }, [activeIdx])

  const has = useCallback(
    (t) => !!existingSyms && existingSyms.has(String(t).toUpperCase()),
    [existingSyms],
  )

  const pick = useCallback((ticker) => {
    const text = String(ticker || '').trim().toUpperCase()
    if (!text || unfinishedRatio(text)) return        // `QQQ/`: still being typed
    const clean = parseRatio(text)?.symbol ?? text
    onPick(clean)
    // Clear but STAY focused + open so several tickers can be banked in a row.
    setQuery('')
    setActiveIdx(0)
    inputRef.current?.focus()
  }, [onPick])

  // ⛔ Only a mouse that MOVES picks a row. Rows that open or re-list under a resting pointer fire enter (and, in Chrome,
  // move) events too: the box opened from the "+" with the pointer still there, and Enter then added the row below it.
  const pointerRef = useRef(null)
  const hoverRow = (i, e) => {
    const was = pointerRef.current
    pointerRef.current = [e.clientX, e.clientY]
    if (was && (was[0] !== e.clientX || was[1] !== e.clientY)) setActiveIdx(i)
  }

  const handleKeyDown = useCallback((e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) { setOpen(true); return }
      setActiveIdx(i => Math.min(i + 1, Math.max(0, results.length - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx(i => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (stale && /\s/.test(query.trim()) && !parseRatio(query)) return       // a company name: wait for its answer
      const hit = stale && activeIdx === 0 ? null : results[activeIdx]   // (typed ahead of the search: the text is meant)
      if (hit?.ticker) pick(hit.ticker)
      else if (query.trim()) pick(query)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (query) { setQuery('') }
      else { setOpen(false); onEscape?.() }
    }
  }, [open, results, stale, activeIdx, query, pick, onEscape])

  const field = (
    <>
      <span className={styles.icon} aria-hidden="true"><UIcon name="search" size={menu ? 14 : 12} gold={menu ? false : undefined} /></span>
      <input
        ref={inputRef}
        className={styles.input}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={open && results[activeIdx] ? `${listboxId}-opt-${activeIdx}` : undefined}
        aria-label={placeholder}
        placeholder={placeholder}
        value={query}
        // a ticker field: no iOS capital-first / "correction" of NVDA into a word, no Android word suggestions (audit #9)
        autoCapitalize="characters"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        maxLength={RATIO_MAX_LENGTH}
        autoFocus={autoFocus}
        onFocus={() => setOpen(true)}
        onChange={e => { setQuery(e.target.value.toUpperCase()); setOpen(true) }}
        onKeyDown={handleKeyDown}
        // Delay the close so a mousedown on a row still lands. Picking a suggestion
        // re-focuses the input (mousedown preventDefault keeps focus), so a genuine
        // click-away is "input no longer focused after the delay" → dismiss the whole
        // add row, not just the popup.
        onBlur={() => {
          blurTimer.current = setTimeout(() => {
            setOpen(false)
            if (document.activeElement !== inputRef.current) onDismiss?.()
          }, 120)
        }}
      />
    </>
  )

  const list = open && (
    <ul
      ref={listRef}
      id={listboxId}
      role="listbox"
      aria-label="Ticker suggestions"
      className={styles.list}
      onScroll={menu ? () => {
        if (logoAt.q !== query) return
        const n = logoRowsOnScreen(listRef.current)
        if (n > logoAt.rows) setLogoAt({ q: query, rows: n })
      } : undefined}
    >
      {results.map((r, i) => {
        const already = has(r.ticker)
        return (
          <li
            // menu: keyed by the ROW (as SymbolSearch's resultKeys), so a keystroke that moves a row keeps its logo
            key={menu ? rowKeys[i] : `${r.ticker}-${i}`}
            id={`${listboxId}-opt-${i}`}
            role="option"
            aria-selected={i === activeIdx}
            className={[
              styles.opt,
              i === activeIdx ? styles.optActive : '',
              already ? styles.optAlready : '',
            ].filter(Boolean).join(' ')}
            title={menu && already ? `Already in ${targetLabel || 'this list'}` : undefined}
            onMouseMove={(e) => hoverRow(i, e)}
            onMouseDown={e => e.preventDefault()}  // keep focus in the input
            onClick={() => pick(r.ticker)}
          >
            {menu ? (
              r._typed ? (
                <>
                  <span className={styles.optLogo} aria-hidden="true"><UIcon name="plus" size={12} gold={false} /></span>
                  <span className={styles.optTyped}>Add <strong>{r.ticker}</strong></span>
                </>
              ) : (
                <>
                  <span className={styles.optLogo} aria-hidden="true">
                    <CompanyLogo sym={r.leg || r.ticker} name={r.name || r.ticker} size={18} round deferSrc holdSrc={logoHeld(i)} />
                  </span>
                  <span className={styles.optSym}>{r.ticker}</span>
                  {r.name && <span className={styles.optName}>{r.name}</span>}
                </>
              )
            ) : <span className={styles.optSym}>{r.ticker}</span>}
            {!menu && r._typed
              ? <span className={styles.optName}>Add anyway</span>
              : !menu && r.name && <span className={styles.optName}>{r.name}</span>}
            {already && (menu ? (
              // Already in the list: a gold ✓ (the "chosen" mark, UCT Signature §2b) and a
              // plain word, so the row never reads as a mystery grey state.
              <span className={styles.optAlreadyTag}>
                <UIcon name="check" size={12} gold={false} />
                Added
              </span>
            ) : (
              <span className={styles.optAlreadyTag}>
                <UIcon name="check" size={10} />
                {targetLabel ? ` in ${targetLabel}` : ' added'}
              </span>
            ))}
          </li>
        )
      })}
      {results.length === 0 && (
        <li className={styles.optEmpty} role="presentation">
          {loading ? 'Searching…' : 'No matches'}
        </li>
      )}
    </ul>
  )

  if (menu) {
    return (
      <div className={styles.menuRoot}>
        <div className={styles.wrap}>{field}</div>
        {open && !query.trim() && results.length > 0 && (
          <div className={styles.groupLabel} aria-hidden="true">Popular</div>
        )}
        {list}
      </div>
    )
  }

  return (
    <div className={`${styles.wrap} ${compact ? styles.compact : ''}`}>
      {field}
      {list}
    </div>
  )
})

export default TickerCombobox
