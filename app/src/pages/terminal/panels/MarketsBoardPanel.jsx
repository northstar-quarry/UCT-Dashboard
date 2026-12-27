// MKTS: the markets board. Index funds, volatility, Treasury yields and Bitcoin on one screen,
// each group with its own source and its own as-of. `MKTS` takes no argument.
//
// CUSTOMIZE (2026-12-24): a member hides any of the four groups and adds up to 12 rows of their own (a stock, a fund
// or a crypto pair). Both are the panel's VIEW, saved with the board; the board nobody changed stores nothing and
// asks for nothing extra. Their rows read the shared quote store every watchlist reads (hooks/useLivePrices).
//
// Reads (all existing; nothing is written):
//   GET /api/snapshot                   index funds, VIX and Bitcoin (signed in). Read again every
//                                       30 seconds through SWR, which skips ticks while the app is hidden.
//   GET /api/research/treasury-yields   the Treasury's daily curve (paid): the SAME stamped read RATES uses
//   GET /api/crypto/pairs, /quote/BTCUSD   Bitcoin with FMP's own time, when that route is switched on
// The pure half is marketsBoardModel.js, re-exported below.
//
// ⛔ WHAT THIS PANEL NEVER DOES
//   * It never draws a missing price as 0. A leg the server could not price is named in words.
//   * It never blends the sources' times: the snapshot says when this screen read it (it carries
//     no time of its own), the yields carry the curve's date, Bitcoin carries FMP's time.
//   * It never says "live", and it never shows a change in points the data does not carry.
//   * It never links `BTC` as Bitcoin (that is a fund's ticker): only the BTCUSD pair is a link.
//   * It has no futures, gold, oil or dollar rows: the data it reads holds none.
import { useId, useMemo, useState } from 'react'
import {
  PanelCommand, PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness,
} from '../../../components/terminal'
import usePanelView from '../../../components/terminal/usePanelView'
import Input from '../../../components/ui/Input'
import useLivePrices from '../../../hooks/useLivePrices'
import { pairQuoteView, pairSourceLine, useCryptoPair, useCryptoQuote } from '../../../lib/cryptoPairs'
import { canRetry, failureKind, failureText, useMarketRead } from './marketRead'
import { RATES_URL, SOURCE as RATES_SOURCE, ratesRead, unavailableWords } from './ratesModel'
import {
  MKTS_CODE, MKTS_GROUPS, MKTS_IDEAS, MKTS_MINE_MAX, MKTS_PAIR, MKTS_POLL_MS, MKTS_RATES_HELD_POLL_MS, MKTS_RATES_WARMING_POLL_MS, MKTS_SNAPSHOT_SOURCE, MKTS_SNAPSHOT_URL, MKTS_WHAT, addMine, addedWords, bitcoinRow, mineOf, mineRows, missingLine, ratesAsOf, ratesRows,
  snapshotAsOf, snapshotBtcSourceName, snapshotRead,
} from './marketsBoardModel'
import styles from './marketPanels.module.css'
import form from './panelForm.module.css'
import CoinGeckoCredit, { chgTitle, chgWithSpan, isCoinGeckoSource } from '../../../components/attribution/CoinGeckoCredit'

const RATES_WHAT = 'Treasury yields'
const MKTS_SAID = { funds: 'index funds', vol: 'volatility', rates: 'Treasury yields', crypto: 'Bitcoin' }

const signClass = (dir) => (dir === 'up' ? styles.up : dir === 'down' ? styles.down : undefined)

/** A group's header row: its name and its own as-of words. */
function GroupHead({ name, asOf, testId }) {
  return (
    <tr>
      <th scope="rowgroup" colSpan={3} className={styles.phoneWrap} data-testid={testId}>
        {name}{asOf ? <span className={styles.muted}>{` (${asOf})`}</span> : null}
      </th>
    </tr>
  )
}

/** One priced row, or the row saying in words that it has no price. */
function PriceRow({ name, price, chg, dir, testId, chgSource }) {
  return (
    <tr data-testid={testId} data-priced={price != null ? 'yes' : 'no'}>
      <th scope="row" className={styles.phoneWrap}>{name}</th>
      {price != null ? (
        <>
          <td data-testid={`${testId}-last`}>{price}</td>
          <td data-testid={`${testId}-chg`}>
            {chg != null ? <span className={signClass(dir)} title={chgTitle(chgSource)}>{chgWithSpan(chg, chgSource)}</span> : <span className={styles.muted}>n/a</span>}
          </td>
        </>
      ) : (
        <td colSpan={2} className={styles.phoneWrap}><span className={styles.muted}>No price right now</span></td>
      )}
    </tr>
  )
}

/** A group that has words instead of rows (a read that failed, is locked or is still being built). */
function WordsRow({ children, testId }) {
  return (
    <tr>
      <td colSpan={3} className={styles.phoneWrap} data-testid={testId}><span className={styles.muted}>{children}</span></td>
    </tr>
  )
}

const retryButton = (onClick, testId) => (
  <button type="button" className={styles.linkBtn} onClick={onClick} data-testid={testId}>Retry</button>
)

/** The four groups to show or hide, and the member's own rows. */
function Customize({ hidden, mine, onHidden, onMine }) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const [said, setSaid] = useState('')
  const add = (typed) => {
    const got = addMine(mine, typed)
    setSaid(addedWords(got))
    if (got.mine.length !== mine.length) onMine(got.mine)
  }
  const submit = (e) => {
    e.preventDefault()
    if (!draft.trim()) { setSaid('Type at least one ticker, like GLD or BTCUSD.'); return }
    add(draft)
    setDraft('')
  }
  const ideas = MKTS_IDEAS.filter((x) => !mine.includes(x.sym))
  return (
    <div className={styles.wrap} data-testid="terminal-mkts-customize">
      <div className={styles.group} role="group" aria-label="Groups shown">
        {MKTS_GROUPS.map((g) => {
          const on = !hidden.includes(g.key)
          return (
            <button key={g.key} type="button" className={styles.chip} aria-pressed={on} data-testid={`terminal-mkts-show-${g.key}`}
              onClick={() => onHidden(on ? [...hidden, g.key] : hidden.filter((k) => k !== g.key))}>{g.label}</button>
          )
        })}
      </div>
      <form className={form.form} onSubmit={submit} aria-label="Add your own rows">
        <label className={form.field} htmlFor={`${id}-add`}>Add</label>
        <Input id={`${id}-add`} className={`${form.input} ${form.grow}`} value={draft} maxLength={120} autoComplete="off" spellCheck={false}
          placeholder="GLD, NVDA, ETHUSD" onChange={(e) => setDraft(e.target.value)} data-testid="terminal-mkts-add" />
        <button type="submit" className={styles.chip} data-testid="terminal-mkts-add-go">Add rows</button>
      </form>
      {ideas.length && mine.length < MKTS_MINE_MAX ? (
        <div className={styles.group} role="group" aria-label="Rows to add">
          {ideas.map((x) => (
            <button key={x.sym} type="button" className={styles.chip} onClick={() => add(x.sym)} data-testid={`terminal-mkts-idea-${x.sym}`}>
              {`+ ${x.sym} (${x.what})`}
            </button>
          ))}
        </div>
      ) : null}
      {mine.length ? (
        <div className={styles.group} role="group" aria-label="Your rows">
          {mine.map((s) => (
            <button key={s} type="button" className={styles.chip} data-testid={`terminal-mkts-remove-${s}`}
              onClick={() => { setSaid(''); onMine(mine.filter((x) => x !== s)) }}>{`Remove ${s}`}</button>
          ))}
        </div>
      ) : null}
      {said ? <p className={styles.note} role="status" data-testid="terminal-mkts-add-said">{said}</p> : null}
    </div>
  )
}

export default function MarketsBoardPanel() {
  const inPanel = useInTerminalPanel()
  const code = inPanel?.code || MKTS_CODE
  const [pv, setPv] = usePanelView({ filters: { mine: '' } })
  const [editing, setEditing] = useState(false)
  const hidden = useMemo(() => MKTS_GROUPS.map((g) => g.key).filter((k) => pv.hidden.includes(k)), [pv.hidden])
  const shows = (key) => !hidden.includes(key)
  const mine = useMemo(() => mineOf(pv.filters.mine), [pv.filters.mine])
  const { prices } = useLivePrices(mine)
  const own = useMemo(() => mineRows(mine, prices), [mine, prices])
  const [ratesPace, setRatesPace] = useState(MKTS_RATES_HELD_POLL_MS)
  const snap = useMarketRead(MKTS_SNAPSHOT_URL, { refreshInterval: MKTS_POLL_MS })
  const rates = useMarketRead(RATES_URL, { refreshInterval: ratesPace })
  const pair = useCryptoPair(MKTS_PAIR)
  const quote = useCryptoQuote(MKTS_PAIR, !!pair)

  const snapView = useMemo(() => snapshotRead(snap.body), [snap.body])
  const ratesView = useMemo(() => ratesRead(rates.body), [rates.body])
  // The pace follows the server's own word (adjusted during render from the last answer).
  const wantPace = rates.body && ratesView.state === 'computing' ? MKTS_RATES_WARMING_POLL_MS : MKTS_RATES_HELD_POLL_MS
  if (wantPace !== ratesPace) setRatesPace(wantPace)

  const snapOk = !!snap.body && snapView.state === 'ok'
  const yields = rates.body ? ratesRows(ratesView) : []
  const pairView = pair && quote.quote ? pairQuoteView(quote.quote) : pair && quote.error ? { kind: 'none', source: 'FMP' } : null
  const btc = bitcoinRow(pairView, quote.quote?.change_pct, snapOk ? snapView.btc : null)

  // ONE reporter: the snapshot when it answered, else the curve; nothing is reported for a board with no rows.
  usePanelFreshness(
    snapOk ? panelAsOf(MKTS_SNAPSHOT_SOURCE, snap.receivedAt)
      : yields.length ? panelAsOf(RATES_SOURCE, ratesView.asOf) : null,
  )

  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-mkts" data-state={state}>{body}</div>
  )

  if (snap.loading) return <PanelSkeleton label="Loading the markets board" testId="terminal-mkts-loading" />
  const snapErr = snap.body ? null : snap.error
  // Signed out: nothing on this board can be read, so the whole panel says so.
  if (snapErr?.status === 401) {
    return <PanelState kind="locked" testId="terminal-mkts-error" title={failureText(snapErr, MKTS_WHAT)} />
  }
  if (!snapOk && !yields.length && btc.from !== 'quote' && !mine.length) {
    if (rates.loading) return <PanelSkeleton label="Loading the markets board" testId="terminal-mkts-loading" />
    if (snap.body && snapView.state === 'none') {
      return wrap('none', (
        <PanelState kind="empty" role="status" testId="terminal-mkts-none" title="The market snapshot came back with no prices."
          action={<button type="button" className={styles.chip} onClick={snap.retry}>Retry</button>}>
          Not one index fund, VIX or Bitcoin price was in this read. That is a missing read, not a flat market.
        </PanelState>
      ))
    }
    const locked = snapErr ? !canRetry(snapErr) : false
    return (
      <PanelState kind={snapErr ? failureKind(snapErr) : 'error'} testId="terminal-mkts-error"
        title={snapErr ? failureText(snapErr, MKTS_WHAT) : `${MKTS_WHAT} could not be read just now.`}
        action={locked ? null : <button type="button" className={styles.chip} onClick={() => { snap.retry(); rates.retry() }}>Retry</button>}>
        {locked ? null : `That is not the same as no prices. Retry, or run ${code} again.`}
      </PanelState>
    )
  }

  const snapWords = snapshotAsOf(snap.receivedAt)
  const groupOf = (name) => (name === 'VIX' ? 'vol' : name === 'Bitcoin' ? 'crypto' : 'funds')
  const missing = snapOk ? missingLine(snapView.missing.filter((name) => shows(groupOf(name)))) : ''
  const snapShown = shows('funds') || shows('vol') || shows('crypto')
  const nothing = hidden.length === MKTS_GROUPS.length && !mine.length

  let ratesBody
  if (yields.length) {
    ratesBody = yields.map((r) => (
      <tr key={r.key} data-testid="terminal-mkts-rate" data-key={r.key}>
        <th scope="row" className={styles.phoneWrap}>
          <PanelCommand cmd="RATES" label={`${r.label}, open Treasury yields`}>{r.label}</PanelCommand>
        </th>
        <td data-testid="terminal-mkts-rate-yield">{r.yieldText}</td>
        <td data-testid="terminal-mkts-rate-chg">
          {/* no green or red: a rising yield is not good or bad (the same rule RATES follows) */}
          {r.dir == null ? <span className={styles.muted}>n/a</span> : <span>{r.changeText}</span>}
        </td>
      </tr>
    ))
  } else if (rates.loading) {
    ratesBody = <WordsRow testId="terminal-mkts-rates-loading">Loading Treasury yields.</WordsRow>
  } else if (!rates.body) {
    ratesBody = (
      <WordsRow testId="terminal-mkts-rates-error">
        {failureText(rates.error, RATES_WHAT)}{' '}
        {canRetry(rates.error) ? retryButton(rates.retry, 'terminal-mkts-rates-retry') : null}
      </WordsRow>
    )
  } else if (ratesView.state === 'computing') {
    ratesBody = (
      <WordsRow testId="terminal-mkts-rates-computing">
        The server is reading Treasury yields from the Treasury&apos;s website. This fills in on its own; that is not the same as no figures.
      </WordsRow>
    )
  } else if (ratesView.state === 'unavailable') {
    ratesBody = <WordsRow testId="terminal-mkts-rates-unavailable">{unavailableWords(ratesView.reason, ratesView.httpStatus)}</WordsRow>
  } else {
    ratesBody = (
      <WordsRow testId="terminal-mkts-rates-error">
        {RATES_WHAT} could not be read just now. {retryButton(rates.retry, 'terminal-mkts-rates-retry')}
      </WordsRow>
    )
  }

  const btcAsOf = btc.from === 'quote'
    ? `${pairSourceLine(pairView)}${pairView.stale && !pairView.failed ? ', the last price the server holds' : ''}`
    : btc.from === 'snapshot' ? `Source: ${snapshotBtcSourceName(btc.source)}, ${snapWords}` : null
  const showCrypto = shows('crypto') && (btc.from !== 'none' || snapOk || btc.asked)

  return wrap(snapOk ? 'ok' : 'partial', (
    <>
      <div className={styles.toolbar}>
        <button type="button" className={styles.chip} aria-expanded={editing} onClick={() => setEditing((v) => !v)} data-testid="terminal-mkts-edit">
          {editing ? 'Done' : 'Customize'}
        </button>
        {hidden.length ? <span className={styles.muted} data-testid="terminal-mkts-hidden">{`${hidden.length} of ${MKTS_GROUPS.length} groups hidden`}</span> : null}
      </div>
      {editing ? (
        <Customize hidden={hidden} mine={mine} onHidden={(keys) => setPv({ hidden: keys })} onMine={(syms) => setPv({ filters: { mine: syms.join(',') } })} />
      ) : null}
      {snapShown && snap.error && snap.body ? (
        <p className={styles.note} role="status" data-testid="terminal-mkts-stale-read">
          {failureText(snap.error, 'The market snapshot')} Showing the last read: {snapWords}.
        </p>
      ) : null}
      {snapShown && !snapOk ? (
        <p className={styles.note} role="status" data-testid="terminal-mkts-snapshot-failed">
          {snapErr ? failureText(snapErr, 'Index fund, VIX and Bitcoin prices')
            : snap.body && snapView.state === 'none' ? 'The market snapshot came back with no index fund, VIX or Bitcoin price.'
              : 'Index fund, VIX and Bitcoin prices could not be read just now.'}{' '}
          That is not the same as no prices.{' '}
          {snapErr && !canRetry(snapErr) ? null : retryButton(snap.retry, 'terminal-mkts-snapshot-retry')}
        </p>
      ) : null}
      {missing ? <p className={styles.note} role="status" data-testid="terminal-mkts-missing">{missing}</p> : null}
      {nothing ? (
        <p className={styles.muted} role="status" data-testid="terminal-mkts-empty">Every group is hidden. Press Customize to show one or to add rows of your own.</p>
      ) : (
      <div className={styles.tableBox}>
        <table className={styles.table} data-testid="terminal-mkts-table" aria-label={`Markets board: ${[...(mine.length ? ['your rows'] : []), ...MKTS_GROUPS.filter((g) => shows(g.key)).map((g) => MKTS_SAID[g.key])].join(', ')}`}>
          <thead>
            <tr>
              <th scope="col">Market</th>
              <th scope="col">Last</th>
              <th scope="col" title="Percent change on the day for prices (over the last 24 hours for a CoinGecko Bitcoin price); change from the previous published day, in basis points, for yields">Change</th>
            </tr>
          </thead>
          {mine.length ? (
            <tbody data-testid="terminal-mkts-group-mine">
              <GroupHead name="Your rows" asOf="the site's shared quotes" testId="terminal-mkts-head-mine" />
              {own.map((r) => (
                <PriceRow key={r.sym} testId={`terminal-mkts-mine-${r.sym}`} price={r.price} chg={r.chg} dir={r.dir} chgSource={r.source}
                  name={<PanelSymbol sym={r.sym} />} />
              ))}
              {own.some((r) => isCoinGeckoSource(r.source)) ? (
                <WordsRow testId="terminal-mkts-mine-credit"><CoinGeckoCredit source={own.find((r) => isCoinGeckoSource(r.source)).source} /></WordsRow>
              ) : null}
            </tbody>
          ) : null}
          {snapOk && shows('funds') ? (
            <tbody data-testid="terminal-mkts-group-funds">
              <GroupHead name="Index funds" asOf={snapWords} testId="terminal-mkts-head-funds" />
              {snapView.funds.map((r) => (
                <PriceRow key={r.sym} testId={`terminal-mkts-row-${r.sym}`} price={r.price} chg={r.chg} dir={r.dir}
                  name={<><PanelSymbol sym={r.sym} /> <span className={styles.muted}>{r.name}</span></>} />
              ))}
            </tbody>
          ) : null}
          {snapOk && shows('vol') ? (
            <tbody data-testid="terminal-mkts-group-vol">
              <GroupHead name="Volatility" asOf={snapWords} testId="terminal-mkts-head-vol" />
              <PriceRow testId="terminal-mkts-row-VIX" name={snapView.vix.name} price={snapView.vix.price} chg={snapView.vix.chg} dir={snapView.vix.dir} />
            </tbody>
          ) : null}
          {shows('rates') ? <tbody data-testid="terminal-mkts-group-rates">
            <GroupHead name="Rates" asOf={yields.length ? `${ratesAsOf(ratesView)}, a daily figure` : null} testId="terminal-mkts-head-rates" />
            {ratesBody}
          </tbody> : null}
          {showCrypto ? (
            <tbody data-testid="terminal-mkts-group-crypto" data-from={btc.from}>
              <GroupHead name="Crypto" asOf={btcAsOf} testId="terminal-mkts-head-crypto" />
              {btc.from === 'none' ? (
                <WordsRow testId="terminal-mkts-btc-none">No Bitcoin price right now. That is a missing price, not a zero.</WordsRow>
              ) : (
                <PriceRow testId="terminal-mkts-row-BTC" price={btc.price} chg={btc.chg} dir={btc.dir}
                  chgSource={btc.from === 'snapshot' ? btc.source : null}
                  name={btc.linked ? <><PanelSymbol sym={MKTS_PAIR} /> <span className={styles.muted}>Bitcoin in US dollars</span></> : 'Bitcoin'} />
              )}
              {btc.from === 'snapshot' && isCoinGeckoSource(btc.source) ? (
                <WordsRow testId="terminal-mkts-btc-credit"><CoinGeckoCredit source={btc.source} /></WordsRow>
              ) : null}
              {btc.asked && btc.from !== 'none' ? (
                <WordsRow testId="terminal-mkts-btc-fallback">The FMP quote gave no price just now, so this is the snapshot&apos;s Bitcoin price.</WordsRow>
              ) : null}
            </tbody>
          ) : null}
        </table>
      </div>
      )}
      <p className={styles.muted} data-testid="terminal-mkts-method">
        Each fund&apos;s price is the fund&apos;s own, not the index level it tracks. Change is the percent change on
        the day as the source reports it (a Bitcoin change marked 24h is CoinGecko&apos;s change over the last 24 hours); the snapshot carries no change in points and no time of its own, so its
        as-of is when this screen read it, and the server may hold a read for up to two minutes. Yields are the US
        Treasury&apos;s daily par yield curve; their change is from the previous published day, in basis points. This
        board has no index futures, gold, oil or dollar rows: those prices are not in the data it reads. A fund
        that follows one (GLD, USO, UUP) can be added under Customize. Rows you add show the regular session&apos;s price
        and percent change (after the close, that session&apos;s last price); a coin trades around the clock. Green and red
        mark the sign of a price change only; a yield change carries no color.
      </p>
      <p className={styles.muted} data-testid="terminal-mkts-links">
        The whole curve: <PanelCommand cmd="RATES" label="Treasury yields">Treasury yields (RATES)</PanelCommand>. Futures
        positioning: <PanelCommand cmd="COT" label="Futures positioning">Commitments of Traders (COT)</PanelCommand>
      </p>
    </>
  ))
}
