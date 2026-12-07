/**
 * The split card (owner 2026-12-06, option A): a custom metric split by sector, industry or theme, one bar each with its value
 * now and its change since the line started. Sorted by a Signature dropdown; a sector's row opens its stocks
 * (biggest volume first, each opens its chart). Served by /api/breadth-monitor/custom/{id}/breakdown and …/stocks.
 */
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import useMobileSWR from '../../../hooks/useMobileSWR'
import jsonFetcher from '../../../utils/jsonFetcher'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import { CUSTOM_URL } from './useCustomMetrics'
import useBreadthTip from './useBreadthTip'
import { PopList } from './MetricMenu'
import { fmtValue, fmtDelta, sectorRows, withTip } from './sectorRows'
import styles from './SectorBars.module.css'

const SORTS = [
  { value: 'high', label: 'Highest' },
  { value: 'low', label: 'Lowest' },
  { value: 'gain', label: 'Biggest gain' },
  { value: 'drop', label: 'Biggest drop' },
  { value: 'name', label: 'A to Z' },
]
const SHOW_TICKERS = 24

function Stocks({ id, sector }) {
  const url = `${CUSTOM_URL}/${id}/stocks?name=${encodeURIComponent(sector)}`
  const { data } = useMobileSWR(url, jsonFetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  if (!data) return <p className={styles.note}>Loading the stocks…</p>
  const tickers = data.tickers ?? []
  if (!tickers.length) return <p className={styles.note}>No stocks in {sector} meet it right now.</p>
  const more = (data.total ?? tickers.length) - Math.min(SHOW_TICKERS, tickers.length)
  return (
    <ul className={styles.tickers} aria-label={`Stocks: ${sector}`}>
      {tickers.slice(0, SHOW_TICKERS).map(t => (
        <li key={t}><Link className={styles.tk} to={chartsLinkPath({ symbol: t })}>{t}</Link></li>
      ))}
      {more > 0 && <li className={styles.note}>and {more.toLocaleString()} more</li>}
    </ul>
  )
}

export default function SectorBars({ def, live }) {
  const id = def.id.slice('custom:'.length)
  const { data } = useMobileSWR(`${CUSTOM_URL}/${id}/breakdown`, jsonFetcher, {
    refreshInterval: live ? 60_000 : 0, revalidateOnFocus: !!live, keepPreviousData: true, shouldRetryOnError: false,
  })
  const [sort, setSort] = useState('high')
  const [open, setOpen] = useState(null)
  const better = def.series?.[0]?.better === 'lower' ? 'lower' : 'higher'
  // (owner 2026-12-06: "everything should be 2-second ticks") the bars take each sector's value from the 2-second tip
  // (the same request the page's lines use, shared); the stored minute gives the start, the stock counts and a value
  // between ticks
  const tip = useBreadthTip(live, data?.session ?? null)
  const ticked = tip && data?.session && tip.session_date === data.session ? tip.split?.[def.id] : null
  const rows = useMemo(() => sectorRows(withTip(data?.rows, ticked), { kind: def.kind, better, sort }),
    [data, ticked, def.kind, better, sort])

  const noun = def.by === 'industry' ? 'industry' : def.by === 'theme' ? 'theme' : 'sector'
  if (!data) return <div className={styles.box}><p className={styles.note}>Loading…</p></div>
  if (!rows.length) return <div className={styles.box}><p className={styles.note}>No minute recorded yet this session.</p></div>
  return (
    <div className={styles.box} data-testid="sector-bars">
      <div className={styles.top}>
        <span className={styles.note}>{def.lateStart ? 'Change since the line started' : 'Change since the open'} · click a {noun} for its stocks</span>
        <PopList sections={[{ options: SORTS }]} value={sort} onChange={setSort} width={170} ariaLabel={`Sort by ${noun}`}
                 buttonClass={styles.sort} buttonLabel={`Sort: ${SORTS.find(s => s.value === sort)?.label}`}
                 button={<>Sort: {SORTS.find(s => s.value === sort)?.label}<svg width="9" height="9" viewBox="0 0 24 24" fill="none"
                   stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg></>} />
      </div>
      <ul className={styles.rows}>
        {rows.map(r => (
          <li key={r.name}>
            <button type="button" className={styles.row} aria-expanded={open === r.name}
                    onClick={() => setOpen(o => (o === r.name ? null : r.name))}
                    title={`${r.name}: ${fmtValue(r.value, def.kind)} of ${Number(r.of).toLocaleString()} stocks`}>
              <span className={styles.name}>{r.name}</span>
              <span className={styles.track}><span className={styles.bar} data-tone={r.tone} style={{ width: `${r.width}%` }} /></span>
              <span className={styles.now}>{fmtValue(r.value, def.kind)}</span>
              <span className={styles.delta} data-tone={r.deltaTone}>{fmtDelta(r.delta, def.kind)}</span>
            </button>
            {open === r.name && <div className={styles.stocks}><Stocks id={id} sector={r.name} /></div>}
          </li>
        ))}
      </ul>
    </div>
  )
}
