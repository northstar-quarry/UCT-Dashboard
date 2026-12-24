// The stock a member pressed, over the board: its chart, why it is there, Flag and Add to watchlist (focus/ChartPane.jsx,
// the phone page's own). Pressed on the list it is the list's selected row, and the arrows step the list. A stock pressed
// in another widget may not be on the list: its row is asked for, and until there is one only its chart is shown.
import { useEffect, useState } from 'react'
import { useFlagged } from '../../../../hooks/useFlagged'
import useRealtimePrices from '../../../../hooks/useRealtimePrices'
import ChartPane from '../../focus/ChartPane'
import PhoneChartSheet from '../../focus/PhoneChartSheet'
import { fetchRow } from '../../focus/stockRow'
import { LIST_COLUMNS } from '../../focus/useFocusScreen'
import useWatchlistTarget from '../../focus/useWatchlistTarget'
import { useBus } from '../screenBus'
import css from './Phone.module.css'

const COLUMNS = ['company', 'price', 'chg_pct_1d', ...LIST_COLUMNS]
const NO_REASONS = Object.freeze({ items: Object.freeze([]), more: 0 })
const NONE = Object.freeze({}), NO_STOCK = Object.freeze([])

/** `pressed`: { ticker, row (the list's, when it was pressed there), n }, a new object for each press; null: none yet. */
export default function StockSheet({ bus, pressed, open, onClose, listInFront }) {
  const v = useBus(bus, b => b.get(b.main()))
  const listed = v?.row || null
  // Which stock is on show. On the list it is the list's selected one, so it goes along when the list moves.
  const start = p => ({ of: p, ticker: p?.ticker, row: p?.row || null, on: !!p && (!!p.row || p.ticker === listed?.ticker), seen: listed?.ticker })
  const [at, setAt] = useState(() => start(pressed))
  if (at.of !== pressed) setAt(start(pressed))
  else if (listed && listed.ticker !== at.seen) setAt({ ...at, ...(at.on || listed.ticker === at.ticker ? { ticker: listed.ticker, on: true } : null), seen: listed.ticker })
  const mine = at.on && listed?.ticker === at.ticker // the list has caught up with the press

  const lone = open && !at.on ? at.ticker : null
  const [asked, setAsked] = useState(NONE) // { ticker, row }: the last one looked up
  useEffect(() => {
    if (!lone) return undefined
    let here = true
    fetchRow(lone, COLUMNS).then(got => { if (here) setAsked({ ticker: lone, row: got.row || null }) }, () => { if (here) setAsked({ ticker: lone, row: null }) })
    return () => { here = false }
  }, [lone])
  const { prices } = useRealtimePrices(lone ? [lone] : NO_STOCK)
  const { toggle, isFlagged } = useFlagged()
  const watch = useWatchlistTarget()
  const [said, setSaid] = useState(null) // { ticker, text }

  const found = mine ? listed : at.row || (asked.ticker === at.ticker && asked.row) || null
  const row = found || (at.ticker ? { ticker: at.ticker } : null)
  const step = by => { v.acts.step(by) }
  const close = () => { v?.acts.step(0); onClose() }
  const own = mine
    ? { livePx: v.livePx, liveChg: v.liveChg, why: v.why || NO_REASONS, theme: v.theme, isFlagged: v.isFlagged, busy: v.busy, onOpenFilters: v.acts.openFilters, onFlag: v.acts.flag, onWatch: v.acts.watch }
    : { livePx: prices?.[at.ticker]?.price, liveChg: prices?.[at.ticker]?.change_pct, why: NO_REASONS, isFlagged: !!at.ticker && isFlagged(at.ticker), onFlag: r => toggle(r.ticker),
      onWatch: async r => { const out = await watch.add(r.ticker); setSaid({ ticker: r.ticker, text: out.message }) } }
  return (
    <PhoneChartSheet open={open} onClose={close} row={row} back={listInFront ? 'Back to list' : 'Back'}
      onPrev={() => step(-1)} onNext={() => step(1)} canPrev={mine && v.index > 0} canNext={mine && !v.last}>
      {said && said.ticker === at.ticker && !mine && <p className={css.sheetSaid} role="status">{said.text}</p>}
      <ChartPane phone row={row} structures={v?.structures} chrome={found ? 'full' : 'bare'} {...own} />
    </PhoneChartSheet>
  )
}
