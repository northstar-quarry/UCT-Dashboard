/**
 * The Trades page: the open book and the trade log, one card with the two behind words, exactly as they stand on a board. It is
 * where /journal/trades goes for a member whose boards hold neither (board/useBoardAddress.js).
 *
 * Which of the two is open is in the address (`?seg=closed`; `all` from before is the log too), so a link and Back both find it.
 */
import { useCallback, useState } from 'react'
import { useOutletContext, useSearchParams } from 'react-router-dom'
import MenuButton from '../board/MenuButton'
import { CardMenuContext } from '../lib/cardMenu'
import { BoardPartContext } from '../lib/tabHotkey'
import OpenPositionsTab from '../tabs/OpenPositionsTab'
import TradeJournalTab from '../tabs/TradeJournalTab'
import p from '../components/pageParts.module.css'
import s from './TradesSurface.module.css'

const TABS = [['open', 'Open book'], ['closed', 'Trade log']]

export default function TradesSurface() {
  const { settings } = useOutletContext() || {}
  const [search, setSearch] = useSearchParams()
  const [menu, setMenu] = useState(null)      // what the open one puts in the card's "…"
  // `openTrade` names a closed option trade, which the log opens (tabs/TradeJournalTab.jsx).
  const at = ['closed', 'all'].includes(search.get('seg')) || search.has('openTrade') ? 'closed' : 'open'
  const open = useCallback((which) => setSearch((was) => {
    const next = new URLSearchParams(was)
    next.delete('openTrade')      // a link that named a trade which is not there any more must not hold the log open
    if (which === 'open') next.delete('seg')
    else next.set('seg', which)
    return next
  }, { replace: true }), [setSearch])
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const strip = e.currentTarget
    open(at === 'open' ? 'closed' : 'open')
    requestAnimationFrame(() => strip.querySelector('[aria-selected="true"]')?.focus())
  }
  const name = TABS.find(([id]) => id === at)[1]

  return (
    <section className={`${p.card} ${s.card}`} aria-label={name}>
      <div className={s.head}>
        <div className={s.tabs} role="tablist" aria-label="Trades" onKeyDown={onKeyDown}>
          {TABS.map(([id, word]) => (
            <button key={id} type="button" role="tab" className={s.tab} data-name={word} aria-selected={id === at} tabIndex={id === at ? 0 : -1} onClick={() => open(id)}>{word}</button>
          ))}
        </div>
        {menu?.length > 0 && <MenuButton label={`Options for ${name}`} menuLabel={name} title="Options" className={p.act} items={menu} />}
      </div>
      <div className={s.body} data-jboard-part="" data-part={at === 'open' ? 'open-book' : 'trade-log'}>
        <BoardPartContext.Provider value>
          <CardMenuContext.Provider value={setMenu}>
            {at === 'open' ? <OpenPositionsTab settings={settings} onTradeWritten={() => open('closed')} /> : <TradeJournalTab settings={settings} />}
          </CardMenuContext.Provider>
        </BoardPartContext.Provider>
      </div>
    </section>
  )
}
