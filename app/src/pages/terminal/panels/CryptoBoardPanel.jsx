// COINS (2026-12-05): the crypto market board. The biggest coins by market value, each with its price, the move
// since 00:00 UTC, market value and 24h volume; a coin opens its chart.
//
//   GET /api/crypto/markets   (the crypto switch and the chart-data gate) read every 10 s while the panel shows
//                             (useMarketRead's SWR poll, which pauses while the desk or tab is hidden)
// Through the terminal's one reader (marketRead.js). The pure half is cryptoBoardModel.js. The table sorts by any
// header (the shared PanelTable header and Columns menu: kept with the board); Biggest / Gainers / Losers are quick
// sorts; the search box matches a symbol's start or words in a name. A coin opens its board through the kit.
// The rank, market value, volume and logos are CoinGecko's, so its credit shows under the table.
import { useEffect, useId, useMemo, useRef } from 'react'
import { PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { PanelColumns, PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import CoinGeckoCredit, { COINGECKO_SOURCE } from '../../../components/attribution/CoinGeckoCredit'
import Input from '../../../components/ui/Input'
import { canRetry, failureKind, failureText, useMarketRead } from './marketRead'
import {
  CRYPTO_CATCH_UP_MAX, CRYPTO_CATCH_UP_MS, CRYPTO_CODE, CRYPTO_COLUMNS, CRYPTO_MAX_QUERY, CRYPTO_ORDERS, CRYPTO_POLL_MS,
  CRYPTO_SOURCE, CRYPTO_URL, CRYPTO_WHAT,
  TODAY_TITLE, cryptoBoard, cryptoCountLine, cryptoFilter, cryptoPricesOld, moneyWords, orderOf, pctWords, priceWords,
} from './cryptoBoardModel'
import styles from './marketPanels.module.css'
import form from './panelForm.module.css'
import own from './seriesLine.module.css'

const tone = (v) => (v == null || v === 0 ? '' : v > 0 ? styles.up : styles.down)

export default function CryptoBoardPanel() {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || CRYPTO_CODE
  const read = useMarketRead(CRYPTO_URL, { refreshInterval: CRYPTO_POLL_MS })
  const board = useMemo(() => (read.body ? cryptoBoard(read.body) : null), [read.body])
  const table = usePanelTable({ columns: CRYPTO_COLUMNS, defaultSort: null, filters: { q: '' } })
  const q = String(table.view.filters.q || '')
  const matched = useMemo(() => (board ? cryptoFilter(board.rows, q) : []), [board, q])
  const sorted = useMemo(() => table.apply(matched), [matched, table.apply]) // eslint-disable-line react-hooks/exhaustive-deps
  usePanelFreshness(board ? panelAsOf(CRYPTO_SOURCE, board.quotesAsOf ?? board.listAsOf) : null)
  // The catch-up read (cryptoBoardModel `CRYPTO_CATCH_UP_MS`): an answer with old prices is followed by one more read.
  const retryRef = useRef(read.retry)
  retryRef.current = read.retry
  const catchUps = useRef(0)
  const pricesOld = cryptoPricesOld(board, Date.parse(read.receivedAt))
  useEffect(() => {
    if (!pricesOld) { catchUps.current = 0; return undefined }
    if (catchUps.current >= CRYPTO_CATCH_UP_MAX) return undefined
    const t = setTimeout(() => { catchUps.current += 1; retryRef.current() }, CRYPTO_CATCH_UP_MS)
    return () => clearTimeout(t)
  }, [pricesOld, read.receivedAt])
  const id = useId()
  const wrap = (state, body) => <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-crypto" data-state={state}>{body}</div>

  if (read.loading) return wrap('loading', <PanelSkeleton label="Loading the crypto market board" testId="terminal-crypto-loading" />)
  if (!board) {
    const err = read.body ? null : read.error
    const retry = !err || canRetry(err)
    return wrap('error', (
      <PanelState kind={err ? failureKind(err) : 'error'} testId="terminal-crypto-error"
        title={err ? failureText(err, CRYPTO_WHAT) : 'The crypto board came back in a shape this panel cannot read.'}
        action={retry ? <button type="button" className={styles.chip} onClick={read.retry}>Retry</button> : null}>
        {retry ? `That is not the same as an empty board. Retry, or run ${code} again.` : null}
      </PanelState>
    ))
  }
  if (!board.rows.length) {
    return wrap('none', (
      <PanelState kind="empty" role="status" testId="terminal-crypto-none" title="The list of coins is still loading on the server.">
        It is read once a day; try again in a minute.
      </PanelState>
    ))
  }
  const order = orderOf(table.sort)
  return wrap('ok', (
    <>
      <div className={styles.toolbar}>
        <form className={form.form} role="search" onSubmit={(e) => e.preventDefault()} aria-label="Search the coins">
          <label className={form.field} htmlFor={`${id}-q`}>Search</label>
          <Input id={`${id}-q`} type="search" className={`${form.input} ${form.grow}`} value={q} maxLength={CRYPTO_MAX_QUERY}
            autoComplete="off" spellCheck={false} placeholder="a coin or symbol"
            onChange={(e) => table.setView({ filters: { q: e.target.value.slice(0, CRYPTO_MAX_QUERY) } })} data-testid="terminal-crypto-search" data-reload-safe="" />
        </form>
        <div role="group" aria-label="Order">
          {CRYPTO_ORDERS.map((o) => (
            <button key={o.key} type="button" className={`${styles.chip} ${order === o.key ? styles.pick : ''}`}
              aria-pressed={order === o.key} onClick={() => table.setView({ sort: o.sort })} data-testid={`terminal-crypto-order-${o.key}`}>
              {o.label}
            </button>
          ))}
        </div>
        <PanelColumns table={table} testId="terminal-crypto-columns" />
      </div>
      <p className={styles.lede} role="status" data-testid="terminal-crypto-count">{cryptoCountLine({ shown: matched.length, total: board.rows.length, q })}</p>
      {board.fromList ? (
        <p className={styles.note} data-testid="terminal-crypto-list-price">
          {`${board.fromList === board.rows.length ? 'Prices' : `${board.fromList} prices`} are CoinGecko's daily figure until the live quote arrives; Today shows once it does.`}
        </p>
      ) : null}
      {matched.length ? (
        <div className={styles.tableBox} data-fold="510">
          {/* (2026-12-22, production: a 525px panel cut the 24h volume 15px short) closer cells in a snug panel: 468px, was 516;
              under 510 the market value and volume fold, as they do on a phone. */}
          <table className={`${styles.table} ${styles.snugCells}`} data-testid="terminal-crypto-table" aria-label={`Crypto market board, ${matched.length} coins`}>
            <PanelTableHead table={table} testId="terminal-crypto-head" />
            <tbody>
              {sorted.map((r) => (
                <tr key={r.pair} data-testid="terminal-crypto-row" data-pair={r.pair}>
                  {table.shows('rank') ? <td>{r.rank ?? '—'}</td> : null}
                  {table.shows('coin') ? (
                    <td className={styles.wrapCell}>
                      {r.image ? <img src={r.image} alt="" width={16} height={16} loading="lazy" decoding="async" referrerPolicy="no-referrer" className={own.coinLogo} /> : null}
                      <PanelSymbol sym={r.pair} className={styles.sym}>{r.symbol}</PanelSymbol>
                      <span className={own.sub}>{r.name || r.pair}</span>
                    </td>
                  ) : null}
                  {table.shows('price') ? <td data-testid="terminal-crypto-price" title={r.lastTraded || undefined}>{priceWords(r.price)}</td> : null}
                  {table.shows('today') ? <td className={tone(r.today)} title={TODAY_TITLE} data-testid="terminal-crypto-today">{pctWords(r.today)}</td> : null}
                  {table.shows('mcap') ? <td className={styles.phoneHide}>{moneyWords(r.marketCap)}</td> : null}
                  {table.shows('volume') ? <td className={styles.phoneHide}>{moneyWords(r.volume)}</td> : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <PanelState kind="empty" role="status" testId="terminal-crypto-no-match" title={`No coin matches "${q.trim()}".`}>
          The search matches the start of a symbol, or words in a coin&apos;s name.
        </PanelState>
      )}
      <p className={styles.muted} data-testid="terminal-crypto-method">
        {`Source: ${CRYPTO_SOURCE}. Today is the move since 00:00 UTC. Click a coin to load its chart.`}
      </p>
      <p className={styles.muted}><CoinGeckoCredit source={COINGECKO_SOURCE} /></p>
    </>
  ))
}
