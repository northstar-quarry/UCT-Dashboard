/**
 * ScopeBar — which trades a Journal page reads: dates, side, symbol, setup, tag (the URL-backed `useScope`), and the file
 * of exactly those trades. The account is not here: the Journal's own bar shows it and changes it.
 *
 *   - `dateApplies={false}` (Calendar): the calendar sets its own dates, so no range is offered.
 *   - `lead`: what the page says before its filters, on the same line (its name, how many trades it read).
 *   - "5 of 20 trades" shows while a filter is on and the page passes both counts.
 *   - On a touch screen the filters are one button that opens a sheet. It names the dates when they are not all time, and
 *     counts the other filters: "Last 90 days · 2".
 *   - A link that carries another account of the member's (`sc_acct`, read RAW from the address: `useScope` puts the live
 *     account over it) switches to that account once, when the page opens by it. From then on the address follows the account.
 *   - On a journal board there is one filter, the board's: this one is not drawn a second time under it.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom'
import useScope from '../../hooks/useScope'
import useTradingMode from '../../hooks/useTradingMode'
import { BoardFiltersContext } from '../../lib/boardScope'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import useJ2Settings from '../../hooks/useJ2Settings'
import useUsedTags from '../../hooks/useUsedTags'
import { SCOPE_KEYS, scopeFilterCount, scopeFromSearchParams, scopeToSearchParams } from '../../../../lib/journal-2-0/scope'
import Sheet from '../../../../components/mobile/Sheet'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import UIcon from '../../../../components/ui/UIcon'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import MenuButton from '../../board/MenuButton'
import { Choice, Tick } from '../../board/panelKit'
import { triggerExport } from '../../lib/exportTrades'
import { PAGE_RANGES, rangeDays } from '../../lib/rangeDays'
import tagWords from '../../lib/tagWords'
import TickMenu from './TickMenu'
import styles from './ScopeBar.module.css'

/** The ranges on offer by their names on the boards (lib/rangeDays.js PAGE_RANGES: the days are New York's, as the server counts them), and
 *  the one that is any two dates. (Until 2026-12-31 the days were the member's own: from Europe at night "Today" was a day New York did not have yet.) */
const CUSTOM = 'custom'
const NAMED = { today: 'Today', last_7d: 'Last 7 days', last_30d: 'Last 30 days', last_90d: 'Last 90 days', ytd: 'Year to date' }
const RANGES = [['all', 'All time'], ...PAGE_RANGES.map((k) => [k, NAMED[k]]), [CUSTOM, 'Custom dates']]
const PRESETS = RANGES.map(([k]) => k).filter((k) => k !== CUSTOM)
const daysOf = (key) => rangeDays(key) || [null, null]
const SIDES = [['all', 'All sides'], ['Long', 'Long'], ['Short', 'Short']]
const asOptions = (pairs) => pairs.map(([value, label]) => ({ value, label }))
const RANGE_OPTIONS = asOptions(RANGES)
const SIDE_OPTIONS = asOptions(SIDES)
const NO_SETUPS = 'You have no setups yet. Add them in Account settings.'
const NO_TAGS = 'You have no tags yet. Add them in Account settings.'

export default function ScopeBar(props) {
  return useContext(BoardFiltersContext) ? null : <PageScopeBar {...props} />
}

function DateFields({ from, to, onDate }) {
  return (
    <span className={styles.dates}>
      <input type="date" aria-label="From date" className={styles.input} value={from || ''} onChange={(e) => onDate('from', e.target.value || null)} />
      <span>to</span>
      <input type="date" aria-label="To date" className={styles.input} value={to || ''} onChange={(e) => onDate('to', e.target.value || null)} />
    </span>
  )
}

function SymbolField({ value, onChange, inputRef }) {
  return (
    <input ref={inputRef} type="text" className={`${styles.input} ${styles.symbol}`} aria-label="Symbol starts-with filter" placeholder="Symbol"
      autoCapitalize="characters" autoComplete="off" spellCheck={false} value={value || ''} onChange={(e) => onChange(e.target.value || null)} />
  )
}

function TickList({ name, options, chosen, onToggle, empty, words = (o) => o }) {
  return (
    <section>
      <h4 className={styles.group}>{name}</h4>
      {options.length
        ? <div className={styles.card} role="group" aria-label={name}>{options.map((o) => <Tick key={o} name={words(o)} checked={chosen.includes(o)} onChange={() => onToggle(o)} />)}</div>
        : <p className={styles.empty}>{empty}</p>}
    </section>
  )
}

function PageScopeBar({ surface, dateApplies = true, resultCount = null, totalCount = null, lead = null }) {
  const { scope, setFacet, toggleMember, clearScope, apiParams } = useScope()
  const { accountId, accounts, isLoading: accountsLoading, isAllAccounts } = useJ2SelectedAccount()
  const location = useLocation()
  const navType = useNavigationType()
  const { settings } = useJ2Settings()
  const { mode } = useTradingMode(settings)
  const isTouch = useIsTouch()
  const [searchParams, setSearchParams] = useSearchParams()
  const [sheetOpen, setSheetOpen] = useState(false)
  const [picked, setPicked] = useState(null)
  const symbolRef = useRef(null)

  // Which range the dates are: the one picked here while it still says them (on January 1 "Today" and "Year to date" are one day), else the
  // first that does, else custom.
  const rangeValue = useMemo(() => {
    const says = (key) => { const [from, to] = daysOf(key); return from === scope.from && to === scope.to }
    return picked === CUSTOM || (picked && says(picked)) ? picked : PRESETS.find(says) || CUSTOM
  }, [picked, scope.from, scope.to])
  const showDates = dateApplies && rangeValue === CUSTOM

  // The settings are one account's, with all of them the first one's: what was used on the others is asked for. (Until 2027-01-01 a member
  // who kept their setups on a second account was told that they had none.)
  const { data: usedSetups } = useUsedTags(isAllAccounts ? 'setup' : null)
  const { data: usedMistakes } = useUsedTags(isAllAccounts ? 'mistake' : null)
  const { data: usedFeelings } = useUsedTags(isAllAccounts ? 'emotion' : null)
  const setups = useMemo(() => [...new Set([...(settings?.setups ?? []), ...(usedSetups ?? []), ...scope.setups])], [settings, usedSetups, scope.setups])
  const tags = useMemo(
    () => [...new Set([...(settings?.mistakeTags ?? []), ...(settings?.emotionTags ?? []), ...(usedMistakes ?? []), ...(usedFeelings ?? []), ...scope.tags])],
    [settings, usedMistakes, usedFeelings, scope.tags],
  )
  const on = scopeFilterCount(scope)
  // What the one button on a touch screen says.
  const dated = Boolean(scope.from || scope.to)
  const others = dated ? on - 1 : on
  const dates = dateApplies && dated ? RANGES.find(([k]) => k === rangeValue)[1] : null
  const says = `${dates || 'Filters'}${others ? ` · ${others}` : ''}`

  const onSymbol = useCallback((v) => setFacet('symbol', v), [setFacet])
  const onDate = useCallback((which, v) => setFacet(which, v), [setFacet])
  const onSide = (v) => setFacet('sides', v === 'all' ? [] : [v])
  const onSetup = (v) => toggleMember('setups', v)
  const onTag = (v) => toggleMember('tags', v)
  const clear = () => { setPicked(null); clearScope() }

  // Both dates in ONE address write: two setFacet calls in a row would each read the address from before the other.
  const setRange = useCallback((from, to) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      for (const k of SCOPE_KEYS) next.delete(k)
      const scoped = { ...scopeFromSearchParams(prev), acct: scope.acct, from, to }
      for (const [k, v] of scopeToSearchParams(scoped).entries()) next.set(k, v)
      return next
    }, { replace: true })
  }, [setSearchParams, scope.acct])
  const onRange = (v) => {
    setPicked(v)
    if (v !== CUSTOM) setRange(...daysOf(v))
  }
  const sideValue = scope.sides.length === 1 ? scope.sides[0] : 'all'

  // "/" goes to the symbol field.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/') return
      const el = document.activeElement
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '') || el?.isContentEditable || !symbolRef.current) return
      e.preventDefault()
      symbolRef.current.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // The account in the address is there for a link: opened by one, the page goes to that account, if it is the member's. From then on the
  // Journal's own bar says which one it is and the address follows. (Until 2026-12-31 it kept the one a filter had been set with: another
  // account chosen, and a reload or Back to this page brought the first one back.)
  const opened = useRef(false)
  useEffect(() => {
    if (accountsLoading) return
    const byLink = !opened.current && (navType !== 'POP' || location.key === 'default')
    opened.current = true
    const shared = searchParams.get('sc_acct')
    if (!shared || shared === accountId) return
    if (byLink && accounts.some((a) => a.id === shared)) { setFacet('acct', shared); return }
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (accountId) next.set('sc_acct', accountId)
      else next.delete('sc_acct')
      return next
    }, { replace: true })
    // Only when the account changes: every filter writes the account that is chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, accountsLoading])

  const exportMenu = (
    <MenuButton label="Export these trades" title="Export" icon="download" size={14} className={styles.quiet} testId="export-menu"
      items={[
        { label: 'Export as CSV', icon: 'download', run: () => triggerExport('csv', apiParams, mode) },
        { label: 'Export as JSON', icon: 'download', run: () => triggerExport('json', apiParams, mode) },
      ]}>
      {isTouch ? null : 'Export'}
    </MenuButton>
  )

  return (
    <div role="region" aria-label="Filters" className={styles.bar} data-menus="theme" data-surface={surface} data-lead={lead ? '' : undefined}>
      {lead && <div className={styles.lead}>{lead}</div>}
      <div className={styles.filters}>
        {isTouch ? (
          <button type="button" className={styles.menuBtn} data-on={on ? '' : undefined} aria-label={dates ? `Filters: ${says}` : undefined} aria-haspopup="dialog" onClick={() => setSheetOpen(true)}>
            <UIcon name="sliders" size={14} gold={false} />
            {says}
          </button>
        ) : (
          <>
            {dateApplies && <ChoiceMenu ariaLabel="Date range" value={rangeValue} options={RANGE_OPTIONS} onChange={onRange} />}
            {showDates && <DateFields from={scope.from} to={scope.to} onDate={onDate} />}
            <ChoiceMenu ariaLabel="Side" value={sideValue} options={SIDE_OPTIONS} onChange={onSide} />
            <SymbolField value={scope.symbol} onChange={onSymbol} inputRef={symbolRef} />
            <TickMenu label="Setup" options={setups} chosen={scope.setups} onToggle={onSetup} empty={NO_SETUPS} />
            <TickMenu label="Tag" options={tags} chosen={scope.tags} onToggle={onTag} empty={NO_TAGS} words={tagWords} />
          </>
        )}
        {on > 0 && resultCount != null && totalCount != null && <span className={styles.count}>{resultCount} of {totalCount} trades</span>}
        {on > 0 && <button type="button" className={styles.quiet} onClick={clear}>Clear</button>}
      </div>
      {exportMenu}

      {isTouch && (
        <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} variant="bottom-sheet" title="Filters" labelledByTitle
          footer={on ? <button type="button" className={styles.clearAll} onClick={clear}>Clear filters</button> : null}>
          <div className={styles.sheet} data-menus="theme">
            <div className={styles.card}>
              {dateApplies && <Choice name="Dates" value={rangeValue} options={RANGES} onChange={onRange} />}
              {showDates && <div className={styles.fieldRow}><DateFields from={scope.from} to={scope.to} onDate={onDate} /></div>}
              <Choice name="Side" value={sideValue} options={SIDES} onChange={onSide} />
              <div className={styles.fieldRow}><span>Symbol</span><SymbolField value={scope.symbol} onChange={onSymbol} /></div>
            </div>
            <TickList name="Setup" options={setups} chosen={scope.setups} onToggle={onSetup} empty={NO_SETUPS} />
            <TickList name="Tag" options={tags} chosen={scope.tags} onToggle={onTag} empty={NO_TAGS} words={tagWords} />
          </div>
        </Sheet>
      )}
    </div>
  )
}
