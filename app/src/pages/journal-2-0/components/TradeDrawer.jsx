/**
 * A closed option strategy, in a window over the trade log or the day it was closed on. (A share trade has a page of its own.)
 * What it made, its legs, what the member wrote, Compass's review, and what can be done with it.
 *
 *   trade      null, or a row of optionClosedToRow (lib/optionCalcs.js)
 *   accountId  whose review it is, for a trade that names no account of its own
 *   onClose()
 */
import { useState } from 'react'
import { useSWRConfig } from 'swr'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import Sheet from '../../../components/mobile/Sheet'
import CompassAssistButton from '../../../components/voice/CompassAssistButton'
import UIcon from '../../../components/ui/UIcon'
import { useIsPaid } from '../../../context/AuthContext'
import useMobileSWR from '../../../hooks/useMobileSWR'
import { money, moneySigned, percent, rMultiple as fmtR, dateWord } from '../../../lib/journal-2-0'
import useCanDelete from '../hooks/useCanDelete'
import useJ2Settings from '../hooks/useJ2Settings'
import { dayInOnePiece } from '../lib/optionCalcs'
import { NO_OPTION_R } from '../lib/tradeLog'
import { saveSetup } from '../lib/tradeSetup'
import MenuButton from '../board/MenuButton'
import CaptureMenu from './CaptureMenu'
import DeleteTrade from './DeleteTrade'
import LinkedNotesPanel from './notebook/LinkedNotesPanel'
import { Field, Figure, NoFigure, Signed } from './pageParts'
import ResearchMenu from './ResearchMenu'
import Toast from './Toast'
import { outcomeModel, tradeChartWindow } from './trade/tradePageModel'
import TradeReview from './TradeReview'
import f from './formParts.module.css'
import p from './pageParts.module.css'
import s from './TradeDrawer.module.css'

const EFFICIENCY_IS = 'How much of the best price the option reached after you bought it was still there when you sold.'
const TRUE_R_IS = 'The result against the furthest the option went against you, so it needs no stop.'
const ENDED = { expired: 'expired', assigned: 'assigned', rolled: 'rolled' }

const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})

/** "Paid $1,000.00 on Dec 3, sold for $1,600.00 on Dec 14": what happened, in the order it did. */
function Story({ trade }) {
  const { netEntry, netExit, status } = trade.strategy || {}
  if (!Number.isFinite(netEntry)) return null
  const debit = netEntry >= 0
  const back = Number.isFinite(netExit) ? (debit ? netExit : -netExit) : null
  const ended = ENDED[status] || (back == null ? 'closed' : <>{debit ? 'sold' : 'bought back'} for <span data-private>{money(back)}</span></>)
  return (
    <p className={f.facts} data-testid="option-story">
      {debit ? 'Paid ' : 'Received '}<span data-private>{money(Math.abs(netEntry))}</span>{trade.entryDate && ` on ${dateWord(trade.entryDate)}`}, {ended} on {dateWord(trade.exitDate)}
      {trade.fees > 0 && <>. Fees <span data-private>{money(trade.fees)}</span></>}.
    </p>
  )
}

/** The setup, from the member's own list. */
function Setup({ trade, setup, onSetup }) {
  const { mutate } = useSWRConfig()
  const { settings } = useJ2Settings()
  const [failed, setFailed] = useState(false)
  const setups = settings?.setups || []
  const names = !setup || setups.includes(setup) ? setups : [setup, ...setups]      // one taken off the list since
  const pick = async (next) => {
    onSetup(next)
    setFailed(false)
    const { saved, setup: has } = await saveSetup(mutate, { ...trade, setup: setup || null }, next || null)
    if (saved) return
    onSetup(has || '')
    setFailed(true)
  }
  return (
    <Field label="Setup">
      <ChoiceMenu ariaLabel="Setup" value={setup} options={[{ value: '', label: 'No setup' }, ...names.map((n) => ({ value: n, label: n }))]} onChange={pick} />
      {failed && <p className={p.wrong} role="alert">That was not saved. Nothing is lost: try again.</p>}
    </Field>
  )
}

function OptionTrade({ trade, accountId, onClose }) {
  const isPaid = useIsPaid()
  const canDelete = useCanDelete(trade)
  const [setup, setSetup] = useState(trade.setup || '')      // here, because the window keeps the trade as it was when it was opened
  const [capture, setCapture] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [said, setSaid] = useState(null)
  // How the option itself moved, when its own daily prices are known; the stock's say nothing about what it could be sold for. Of one that
  // the broker only listed nobody knows the days before: a figure of the whole holding time would leave them out without a word.
  const { data: moves } = useMobileSWR(trade.id ? `/api/j2/strategies/${trade.id}/excursion` : null, fetcher, { revalidateOnFocus: false, refreshInterval: 0 })
  const own = trade.entryDate && moves?.dataQuality === 'option_daily' ? moves : null
  const { legs = [], notes } = trade.strategy || {}
  const stock = trade.underlying || trade.symbol       // its label ("NVDA Jan 15 $140C") is no ticker
  const out = outcomeModel(trade, own)
  const about = `Closed option trade · ${trade.symbol}, ${trade.side} · entered ${trade.entryDate ? `${dateWord(trade.entryDate)} ` : ''}at ${/* privacy: spoken to the member's own Compass, never drawn */ money(trade.entryPrice)}`
    + ` · exited ${dateWord(trade.exitDate)} at ${/* privacy: spoken to the member's own Compass, never drawn */ money(trade.exitPrice)}`
    + ` · ${/* privacy: spoken to the member's own Compass, never drawn */ moneySigned(out.netPnl)} (${percent(out.pnlPct, { signed: true, dp: 1 })})${setup ? ` · setup: ${setup}` : ''}`

  return (
    <>
      <Sheet
        open onClose={onClose} maxWidth={560} labelledByTitle
        title={<div className={f.head}><h2>{dayInOnePiece(trade.symbol)}</h2><span className={f.headNote}>{[trade.side, trade.result].filter(Boolean).join(' · ')}</span></div>}
        footer={(
          <div className={s.acts} data-more={canDelete ? '' : undefined}>
            <ResearchMenu symbol={stock} from="option" fromId={trade.id} className={p.act}>Research</ResearchMenu>
            <button type="button" className={p.act} onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setCapture({ anchor: { x: r.left, y: r.bottom + 4 }, capture: { symbol: stock, tf: 'D', ...tradeChartWindow(trade) } })
            }}>
              <UIcon name="journal" size={14} gold={false} />Save to Notebook
            </button>
            <CompassAssistButton className={p.act} pageHint={about} ariaLabel="Talk about this trade" label={<><UIcon name="mic" size={14} gold={false} />Talk about it</>} />
            {canDelete && (
              <MenuButton label="More for this trade" menuLabel="This trade" title="More" testId="trade-menu" className={p.act}
                items={[{ label: 'Delete trade', icon: 'trash', danger: true, run: () => setDeleting(true) }]} />
            )}
          </div>
        )}
      >
        <div className={s.trade}>
          <div className={`${p.figures} ${p.lead} ${s.lead}`} data-more={own ? '' : undefined}>
            <Figure name="Net P&L">
              <Signed n={out.netPnl} big data-private>{moneySigned(out.netPnl)}</Signed>{' '}
              <Signed n={out.pnlPct}>{percent(out.pnlPct, { dp: 2, signed: true })}</Signed>
            </Figure>
            <Figure name="R-multiple">
              {out.r == null ? <NoFigure why={NO_OPTION_R} /> : <Signed n={out.r}>{fmtR(out.r)}</Signed>}
            </Figure>
            <Figure name="Held">{out.holdLabel}</Figure>
            {own && (
              <>
                <Figure name="Exit efficiency" title={EFFICIENCY_IS}>
                  {out.exitEfficiency == null ? <NoFigure why="It never traded above your entry." /> : percent(out.exitEfficiency, { dp: 0 })}
                </Figure>
                <Figure name="True R" title={TRUE_R_IS}>
                  {out.trueR == null ? <NoFigure why="It never traded below your entry." /> : <Signed n={out.trueR}>{`${out.trueR >= 0 ? '+' : ''}${out.trueR.toFixed(2)}R`}</Signed>}
                </Figure>
              </>
            )}
          </div>
          <Story trade={trade} />
          {legs.length > 0 && (
            <table className={p.table}>
              <thead><tr><th>{legs.length > 1 ? 'Legs' : 'Contract'}</th><th className={s.price}>Entry</th><th className={s.price}>Exit</th></tr></thead>
              <tbody>
                {legs.map((l) => (
                  <tr key={l.id ?? l.legIndex}>
                    <td>{l.side === 'buy' ? 'Long' : 'Short'} {l.strike} {l.contractType}{l.qty > 1 && <> ×<span data-private="short">{l.qty}</span></>} <span className={s.until}>{dateWord(l.expiration)}</span></td>
                    <td className={s.price}>{/* privacy: price */ money(l.entryPrice)}</td>
                    <td className={s.price}>{/* privacy: price */ money(l.exitPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className={p.fields}>
            <Setup trade={trade} setup={setup} onSetup={setSetup} />
            {notes && <Field label="Notes"><p className={s.words}>{notes}</p></Field>}
          </div>
          {trade.id != null && <LinkedNotesPanel tradeRef={String(trade.id)} tradeRefType={trade.isOption ? 'option_strategy' : 'equity_trade'} />}
          {isPaid && (
            <TradeReview trade={trade} accountId={accountId} heading="h3" className={s.review} askingClass={s.asking} />
          )}
        </div>
      </Sheet>
      {deleting && <DeleteTrade trade={trade} onGone={onClose} onClose={() => setDeleting(false)} />}
      {/* over the window: the small line beside a button of the page lay behind it */}
      <Toast message={said} onDismiss={() => setSaid(null)} />
      <CaptureMenu
        open={!!capture}
        onClose={() => setCapture(null)}
        anchor={capture?.anchor}
        widgetId="chart"
        capture={capture?.capture || { symbol: stock }}
        label={trade.symbol}
        // Notebook relation uses the typed DB row id (Wave 3 contract,
        // note_trade_links.py) -- do NOT substitute trade.tradeRef here,
        // that is the separate stable broker/annotation-reference scheme
        // (trade_refs.py, id:/ext: prefixed) used by screenshots/adherence/
        // broker-orphan-reattachment. The two share the word "trade ref"
        // and nothing else -- see the decision log's disambiguation entry.
        tradeRef={trade.id != null ? String(trade.id) : undefined}
        tradeRefType={trade.id != null ? (trade.isOption ? 'option_strategy' : 'equity_trade') : undefined}
        onSent={setSaid}
      />
    </>
  )
}

// One window to a trade: another trade starts without the last one's review.
export default function TradeDrawer({ trade, accountId, onClose }) {
  return trade ? <OptionTrade key={trade.id} trade={trade} accountId={accountId} onClose={onClose} /> : null
}
