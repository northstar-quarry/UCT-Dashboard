// "My positions" as a watchlist: every symbol the member holds, in the Watchlist's own table (live prices, its columns, flags, the
// chart link). It follows the Journal's open positions by itself: nothing is saved as a list.
import { useCallback, useMemo, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import UctCtrlPortal from '../UctCtrlPortal'
import { useUctControlsSlot } from '../uctHeaderSlot'
import PortfolioMenu, { HideItems } from './portfolio/PortfolioMenu'
import pf from './portfolio/PortfolioWidget.module.css'
import useMobileSWR from '../../../hooks/useMobileSWR'
import useJournalDataVersion from '../../journal-2-0/hooks/useJournalDataVersion'
import Watchlists from '../../Watchlists'
import { POSITIONS_PICK } from './positionsPick'
import usePrivacyOn from '../../../components/a11y/usePrivacyOn'
import usePortfolio from './portfolio/usePortfolio'
import { setPortfolioHide, usePortfolioHide } from './portfolio/portfolioHide'
import { POSITION_CATALOG, positionColumns } from './portfolio/positionColumns'
import { writer } from './portfolio/portfolioText'

const read = (url) => fetch(url, { credentials: 'include' }).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.json() })
const LIVE = { refreshInterval: 60_000, marketHoursOnly: true, revalidateOnFocus: true }
const COLS = { order: ['flag', 'sym', 'price', 'chg', 'pf_pct', 'pf_pnl'], sort: { key: 'chg', dir: 'desc' } }
const CRITERIA = ['Everything you hold now, over all your accounts', 'Follows your Portfolio by itself']

/** Show or hide what the positions made. Only this list has it, beside its gear. */
function HideButton({ hide }) {
  const [at, setAt] = useState(null)
  const shut = useCallback(() => setAt(null), [])
  const on = hide.hideUsd || hide.hidePct
  return (
    <>
      <UctCtrlPortal>
        <button type="button" className={`${pf.ctrl} ${on ? pf.on : ''} charts-no-drag`} aria-haspopup="menu" aria-expanded={!!at} aria-label="Show or hide P&L" title="Show or hide P&L" onClick={(e) => { const el = e.currentTarget; setAt((v) => (v ? null : el)) }}><UIcon name={on ? 'eyeOff' : 'eye'} size={14} gold={false} /></button>
      </UctCtrlPortal>
      {at && <PortfolioMenu anchor={at} label="Show or hide P&L" onClose={shut}><HideItems hide={hide} set={setPortfolioHide} /></PortfolioMenu>}
    </>
  )
}

export default function PositionsList(props) {
  useJournalDataVersion()
  const shares = useMobileSWR('/api/j2/positions', read, LIVE)
  const options = useMobileSWR('/api/j2/options', read, LIVE)
  const symbols = useMemo(() => [...new Set([
    ...(shares.data?.positions || []).map((p) => p.symbol),
    ...(options.data?.strategies || []).filter((o) => o.status === 'open').map((o) => o.underlying),
  ])].filter(Boolean).sort(), [shares.data, options.data])
  const { rows } = usePortfolio(null).book
  const hide = usePortfolioHide(), isPrivate = usePrivacyOn()   // the app's privacy mode hides the dollars too
  const slot = useUctControlsSlot()   // null off the board (a phone or tablet): the eye then stands by the list's name
  // the same object until a shown figure is another one: a price that changes nothing here redraws nothing
  const shown = useMemo(() => JSON.stringify(positionColumns(rows, writer({ ...hide, hideUsd: hide.hideUsd || isPrivate }), hide.shareUsd, isPrivate)), [rows, hide, isPrivate])
  const scanColumns = useMemo(() => JSON.parse(shown), [shown])
  const empty = shares.data ? 'No open positions. Add one in the Portfolio widget or link your broker.' : shares.error ? 'Your positions could not load. Trying again…' : 'Loading…'
  return (
    <>
    {slot && <HideButton hide={hide} />}
    <Watchlists {...props} onSettingsPersist={props.onSettingsPersist} pickTitleAfter={slot ? props.pickTitleAfter : <>{props.pickTitleAfter}<HideButton hide={hide} /></>} pickList="__scan__" pickName={POSITIONS_PICK.name} scanSymbols={symbols} colStorageKey="positions" defaultColCfg={COLS} ephemeralCols={false} scanColumns={scanColumns} scanCatalog={POSITION_CATALOG}
      scanEmptyText={empty} scanCriteria={CRITERIA} scanCountText={symbols.length ? `${symbols.length} ${symbols.length === 1 ? 'stock' : 'stocks'}` : null} />
    </>
  )
}
