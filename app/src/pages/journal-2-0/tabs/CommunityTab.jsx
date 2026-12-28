/**
 * Community: the traders who share their trades, a row each, and a page for each of them. The Community page, and the
 * Community card of a board (whose title row carries the name).
 *
 * Every figure is in percent or in R: the server leaves dollars and numbers of shares out.
 */
import { useContext, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom'
import useJ2CommunityTraders from '../hooks/useJ2CommunityTraders'
import TraderDetail from '../components/TraderDetail'
import { averageR, factorWords, winRateWords, FACTOR_HINT } from '../components/traderWords'
import { Help } from '../components/analytics/parts'
import { plural } from '../components/analytics/partWords'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import LoadFailed from '../components/LoadFailed'
import Waiting from '../board/Waiting'
import { BoardPartContext } from '../lib/tabHotkey'
import { dateWord } from '../../../lib/journal-2-0'
import s from '../components/Traders.module.css'

const SORTS = [
  { value: 'tradeCount', label: 'Most active', of: (t) => t.tradeCount },
  { value: 'winRate', label: 'Win rate', of: (t) => t.winRate ?? -1 },
  { value: 'avgR', label: 'Average R', of: (t) => t.avgRMultiple ?? -Infinity },
  // Wins and no profit factor: no loss yet, which nothing beats.
  { value: 'profitFactor', label: 'Profit factor (%)', of: (t) => t.profitFactor ?? (t.wins > 0 ? Infinity : -1) },
  { value: 'recent', label: 'Latest trade', of: (t) => t.lastTradeDate || '' },
]

function sorted(traders, key) {
  const { of } = SORTS.find((x) => x.value === key)
  return [...traders].sort((a, b) => { const x = of(a); const y = of(b); return x === y ? 0 : x < y ? 1 : -1 })
}

const HOW = (
  <>
    <p>Traders who chose to share their trades. Results are in percent and in R: amounts in dollars and numbers of shares are never shown.</p>
    <p>To be listed yourself, open Account settings in the “…” menu at the top and turn on “Share this account’s trades with the community”.</p>
  </>
)

/** The trader whose page is open. On the page it is in the address, so the browser's own Back leads to the list. */
function useChosen() {
  const onBoard = useContext(BoardPartContext)
  const [here, setHere] = useState(null)
  const [params, setParams] = useSearchParams()
  const { state } = useLocation()
  const navigate = useNavigate()
  if (onBoard) return [here, setHere, () => setHere(null)]
  const open = (id) => setParams((now) => { const next = new URLSearchParams(now); next.set('trader', id); return next }, { state: { fromList: true } })
  const back = () => (state?.fromList ? navigate(-1) : setParams((now) => { const next = new URLSearchParams(now); next.delete('trader'); return next }, { replace: true }))
  return [params.get('trader'), open, back]
}

export default function CommunityTab() {
  const onBoard = useContext(BoardPartContext)
  const { openSettings } = useOutletContext() || {}
  const { traders, isLoading, error, refresh } = useJ2CommunityTraders()
  const [chosen, open, back] = useChosen()
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('tradeCount')
  const last = useRef(null)   // the row to come back to

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return sorted(q ? traders.filter((t) => (t.trader || '').toLowerCase().includes(q)) : traders, sort)
  }, [traders, query, sort])
  const trader = chosen ? traders.find((t) => t.traderId === chosen) : null

  if (trader) return <TraderDetail key={trader.traderId} trader={trader} onBack={() => { last.current = trader.traderId; back() }} />

  const some = traders.length > 0
  const help = <Help about="Community">{HOW}</Help>
  return (
    <div className={s.wrap} data-board={onBoard || undefined} data-menus="theme">
      {(!onBoard || some) && (
        <div className={s.head}>
          {!onBoard && <><h2 className={s.title}>Community</h2>{help}</>}
          {some && (
            <div className={s.find}>
              <input type="text" className={s.search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a trader" aria-label="Search traders by name" />
              <ChoiceMenu value={sort} options={SORTS} onChange={setSort} ariaLabel="Sort by" btnClassName={s.sort} />
              {onBoard && help}
            </div>
          )}
        </div>
      )}
      {/* A refresh that failed (it runs every minute) leaves the traders already read on screen. */}
      <LoadFailed what="the community's traders" error={error} onRetry={refresh} stale={some} />
      {chosen && some && <p className={s.quiet} role="status">That trader does not share their trades any more.</p>}
      {(some || !error) && (
        <section className={s.card} aria-label="Traders">
          {!some && isLoading && <Waiting kind="list" />}
          {!some && !isLoading && (
            <div className={s.none}>
              <span>Nobody shares their trades yet. To be the first, turn on “Share this account’s trades with the community” in Account settings.</span>
              {openSettings && <button type="button" className={s.btn} onClick={openSettings}>Open Account settings</button>}
            </div>
          )}
          {some && shown.length === 0 && (
            <div className={s.none}><span>No trader has that name.</span><button type="button" className={s.btn} onClick={() => setQuery('')}>Show all traders</button></div>
          )}
          {shown.length > 0 && (
            <div className={s.rows}>
              <table className={`${s.table} ${s.open}`} aria-label="Traders who share their trades">
                <thead>
                  <tr>
                    <th scope="col">Trader</th>
                    <th scope="col" data-number="" data-spare="">Trades</th>
                    <th scope="col" data-number="">Win rate</th>
                    <th scope="col" data-number="" data-spare="">Average R</th>
                    <th scope="col" data-number="" data-spare="" title={FACTOR_HINT}>Profit factor (%)</th>
                    <th scope="col" data-number="" data-spare="">Latest trade</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t) => (
                    <tr key={t.traderId} onClick={() => open(t.traderId)}>
                      <th scope="row">
                        <button type="button" className={s.who} ref={(el) => { if (el && last.current === t.traderId) { last.current = null; el.focus() } }}>{t.trader}</button>
                        {t.isMe && <span className={s.you}>You</span>}
                        <span className={s.under}>{plural(t.tradeCount, 'trade')}, latest {dateWord(t.lastTradeDate)}</span>
                      </th>
                      <td data-number="" data-spare="">{t.tradeCount.toLocaleString('en-US')}</td>
                      <td data-number="">
                        {winRateWords(t)}
                        <span className={s.under}>{t.avgRMultiple == null ? '' : `${averageR(t)} on average`}</span>
                      </td>
                      <td data-number="" data-spare="" className={t.avgRMultiple > 0 ? s.pos : t.avgRMultiple < 0 ? s.neg : undefined}>{averageR(t)}</td>
                      <td data-number="" data-spare="">{factorWords(t)}</td>
                      <td data-number="" data-spare="">{dateWord(t.lastTradeDate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
