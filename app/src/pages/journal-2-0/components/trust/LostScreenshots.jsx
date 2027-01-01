/**
 * Screenshots whose trade is gone: a sync cut it another way, or it was deleted. Each set asks for the trade it belongs to: the
 * three nearest are offered first, all of them when asked for.
 */
import { useId, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { showAppToast } from '../../../../lib/appToast'
import { moneySigned, dateWord } from '../../../../lib/journal-2-0'
import useJ2Trades from '../../hooks/useJ2Trades'
import Waiting from '../../board/Waiting'
import LoadFailed from '../LoadFailed'
import { nearestTrades } from './nearestTrades'
import p from '../pageParts.module.css'
import s from './SyncTrustCenter.module.css'

const NEAR = 3
/** "NVDA, 2 screenshots, added Nov 19". The symbol is known only where the lost trade had been measured. */
const inWords = ({ symbol, summary, date }) =>
  [symbol, /\d+ screenshots?/.exec(summary)?.[0] || 'Screenshots', date && `added ${dateWord(date)}`].filter(Boolean).join(', ')

export default function LostScreenshots({ orphans, onAttach }) {
  const closed = useJ2Trades()
  return (
    <section aria-label="Screenshots that lost their trade">
      <h4 className={s.label}>Screenshots that lost their trade</h4>
      <p className={p.quiet}>A sync changed the trade, or it was deleted. Pick the trade they belong to.</p>
      <ul className={s.rows}>
        {orphans.map((o) => <Lost key={o.tradeRef} orphan={o} closed={closed} onAttach={onAttach} />)}
      </ul>
    </section>
  )
}

/** `closed`: the member's closed trades as they are read (useJ2Trades). */
function Lost({ orphan, closed, onAttach }) {
  const { trades } = closed
  const id = useId()
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [wrong, setWrong] = useState('')
  const what = inWords(orphan)
  const near = open ? nearestTrades(orphan, trades) : []
  const shown = all ? near : near.slice(0, NEAR)

  const attach = async () => {
    setBusy(true)
    setWrong('')
    try {
      const res = await onAttach(orphan.tradeRef, target)
      const t = trades.find((x) => x.id === target)
      const words = res?.excursionConflict === true
        ? 'Attached. That trade already had its own best and worst price, so those stay.'
        : 'Attached'
      setDone(words)
      // The row goes with the next read of the list, so the page's message says it too.
      showAppToast(t ? `Attached to ${t.symbol}, ${dateWord(t.exitDate)}.` : 'Attached.', 'info')
    } catch (e) {
      console.error('Failed to reattach orphaned annotation:', e)
      setWrong("Couldn't attach these. Nothing was moved. Try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className={s.lost}>
      <div className={s.lostHead}>
        <span>{what}</span>
        {done
          ? <span className={s.done}><UIcon name="check" size={13} gold={false} /> {done}</span>
          : <button type="button" className={p.btn} aria-expanded={open} aria-label={`Pick the trade for ${what}`} onClick={() => setOpen(!open)}>Pick its trade</button>}
      </div>
      {open && !done && (
        closed.failed ? <LoadFailed compact what="your closed trades" error={closed.error} onRetry={closed.refresh} />
        : closed.isLoading ? <Waiting kind="list" />
        : near.length === 0 ? <p className={p.quiet}>There is no closed trade to attach them to yet.</p> : (
          <>
            <div className={s.near} role="radiogroup" aria-label={`Trades for ${what}`}>
              {shown.map((t) => (
                <label key={t.id} className={s.choice}>
                  <input type="radio" name={id} checked={target === t.id} onChange={() => setTarget(t.id)} />
                  <b>{t.symbol}</b>
                  <span>{dateWord(t.exitDate)}</span>
                  <span data-private>{moneySigned(t.pnlDollarNet ?? t.pnlDollar)}</span>
                </label>
              ))}
            </div>
            <div className={p.btns}>
              <button type="button" className={p.btn} disabled={!target || busy} onClick={attach}>{busy ? 'Attaching…' : 'Attach'}</button>
              {!all && near.length > NEAR && <button type="button" className={s.quietBtn} onClick={() => setAll(true)}>Show all {near.length} trades</button>}
            </div>
            {wrong && <p className={p.wrong} role="alert">{wrong}</p>}
          </>
        )
      )}
    </li>
  )
}
