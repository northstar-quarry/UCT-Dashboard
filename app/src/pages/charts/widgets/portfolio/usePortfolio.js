// Everything the Portfolio widget shows, over ALL of the member's accounts. The Journal's own hooks follow the one account picked in
// the Journal (shared by every open page), so this widget reads the same addresses itself and never touches that pick.
import { useCallback, useMemo, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import useMobileSWR from '../../../../hooks/useMobileSWR'
import { listCreditSource } from '../../../../components/attribution/CoinGeckoCredit'
import useRealtimePrices from '../../../../hooks/useRealtimePrices'
import useWatchlistThemes from '../../../../hooks/useWatchlistThemes'
import useWatchlistFacts from '../../../../hooks/useWatchlistFacts'
import { useMarkPreferenceContext } from '../../../../hooks/useBrokerMarkPreference'
import useShownSession from '../../../../hooks/useShownSession'
import useJ2Accounts from '../../../journal-2-0/hooks/useJ2Accounts'
import { useMarksOfToday } from '../../../journal-2-0/hooks/useJ2OptionMarks'
import useJournalDataVersion from '../../../journal-2-0/hooks/useJournalDataVersion'
import { isBrokerAccount } from '../../../journal-2-0/lib/accountHeadline'
import { symbolsOfToday } from '../../../../lib/journal-2-0'
import { invalidateJournal } from '../../../journal-2-0/lib/invalidateJournal'
import { sendJson } from '../../../journal-2-0/lib/sendJson'
import { todayET } from '../../../journal-2-0/lib/tradingDay'
import { broughtWords, brokersState, syncCounts } from '../../../journal-2-0/components/trust/brokerWords'
import { buildBook, daysBetween, pickedAccounts, realAccounts } from './portfolioModel'

const read = (url) => fetch(url, { credentials: 'include' }).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
const LIVE = { refreshInterval: 30_000, marketHoursOnly: true, revalidateOnFocus: true, shouldRetryOnError: true, errorRetryInterval: 10_000 }
const CALM = { revalidateOnFocus: false, shouldRetryOnError: true, errorRetryInterval: 15_000 }
const NONE = []

const perfUrl = (id) => `/api/j2/broker/performance?accountId=${encodeURIComponent(id)}&period=ALL`
const readPerf = async ([, ...ids]) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await read(perfUrl(id))])))
const readMeta = async ([url, ...tickers]) => (await sendJson(url, 'POST', { tickers }))?.results || {}

export default function usePortfolio(pickedIds) {
  const { mutate } = useSWRConfig()
  useJournalDataVersion()
  const { accounts: every, isLoading: accountsLoading, failed } = useJ2Accounts()
  const positionsRead = useMobileSWR('/api/j2/positions', read, LIVE)
  const optionsRead = useMobileSWR('/api/j2/options', read, LIVE)
  const tradesRead = useSWR('/api/j2/trades', read, CALM)
  const positions = positionsRead.data?.positions || NONE
  const options = optionsRead.data?.strategies || NONE
  const trades = tradesRead.data?.trades || NONE
  const anyOption = options.some((s) => s.status === 'open') || (every || NONE).some((a) => a.optionsClosedInSession > 0)
  const marks = useMarksOfToday(useMobileSWR(anyOption ? '/api/j2/broker/option-marks' : null, read, LIVE).data?.marks)

  const accounts = useMemo(() => realAccounts(every, positions, options, trades), [every, positions, options, trades])
  const picked = useMemo(() => pickedAccounts(accounts, pickedIds), [accounts, pickedIds])
  const brokers = useMemo(() => picked.filter(isBrokerAccount).map((a) => a.id), [picked])
  const perfRead = useMobileSWR(brokers.length ? ['/api/j2/broker/performance', ...brokers] : null, readPerf, { ...CALM, keepPreviousData: true, refreshInterval: 15 * 60_000 })
  const statusRead = useMobileSWR(accounts.some(isBrokerAccount) ? '/api/j2/broker/status' : null, read, { ...LIVE, refreshInterval: 60_000 })

  // `today`: the calendar day, for how long something is held and when it reports. `session`: the day the prices are about.
  const today = todayET(), session = useShownSession()
  const symbols = useMemo(() => [...new Set([...symbolsOfToday(positions, every, marks), ...trades.filter((t) => t.exitDate && String(t.exitDate).slice(0, 10) >= session).map((t) => t.symbol)])].filter(Boolean).sort(), [positions, every, marks, trades, session])
  const { prices } = useRealtimePrices(symbols)
  const { sessionClosed, lastClosedSessionET } = useMarkPreferenceContext()

  const held = useMemo(() => [...new Set([...positions.map((p) => p.symbol), ...options.filter((s) => s.status === 'open').map((s) => s.underlying)])].filter(Boolean).sort(), [positions, options])
  const { themeData } = useWatchlistThemes(held)
  const facts = useWatchlistFacts(held, RS)
  const meta = useSWR(held.length ? ['/api/watchlists/bulk-meta', ...held] : null, readMeta, { ...CALM, keepPreviousData: true, dedupingInterval: 5 * 60_000 }).data

  const book = useMemo(() => {
    const b = buildBook({ accounts: picked, positions, trades, options, prices, marks, perf: perfRead.data, today: session, sessionClosed, lastClosedSessionET })
    for (const r of b.rows) {
      const day = /^\d{4}-\d{2}-\d{2}/.exec(meta?.[r.sym]?.next_earnings || '')?.[0]
      r.earn = day && day >= today ? daysBetween(today, day) : null
      r.theme = themeData?.[r.sym] || ''
      r.rs = facts?.[r.sym]?.rs_rank ?? null
      r.held = r.opened ? daysBetween(r.opened, today) : null
    }
    return b
  }, [picked, positions, trades, options, prices, marks, perfRead.data, today, session, sessionClosed, lastClosedSessionET, meta, themeData, facts])

  const refresh = useCallback(() => invalidateJournal(mutate), [mutate])
  const [busy, setBusy] = useState(false)
  /** Ask the brokers for what is new; answers with the words to show. */
  const sync = useCallback(async () => {
    setBusy(true)
    try {
      if (!accounts.some(isBrokerAccount)) { await refresh(); return { words: 'Up to date' } }
      const words = broughtWords(syncCounts(await sendJson('/api/j2/broker/sync?full=1&force=1')))
      await refresh()
      return { words }
    } catch {
      return { words: 'The sync did not work. Try again in a few minutes.', bad: true }
    } finally { setBusy(false) }
  }, [accounts, refresh])

  const links = (statusRead.data?.accounts || NONE)
  return {
    credit: listCreditSource(symbols, prices),   // a coin's price is CoinGecko's, and the widget says so
    accounts, every, picked, book, prices, today, session, refresh, sync, busy,
    status: links.length ? brokersState(links) : null,   // the Journal's own sentence: "Trades checked 4 minutes ago", "Up to date, 2 hours ago"
    loading: accountsLoading || (!positionsRead.data && !positionsRead.error) || (!tradesRead.data && !tradesRead.error) || (brokers.length > 0 && !perfRead.data && !perfRead.error),
    failed: failed || (!!positionsRead.error && !positionsRead.data) || (!!tradesRead.error && !tradesRead.data) || (!!perfRead.error && !perfRead.data),
  }
}
const RS = ['rs_rank']
