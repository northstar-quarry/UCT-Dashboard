// app/src/pages/positioning/CotHeatmap.jsx — every COT market × the three legacy trader groups,
// each cell its 3-year COT index (0 = most net short in 3 years, 100 = most net long), tinted
// short ↔ long. Three orders: by sector, extremes only (the old table), biggest moves since
// the last report. A row opens that market in the COT view.
import { useMemo, useState } from 'react'
import useSWR from 'swr'
import { Card, UnderlineTabs, sig } from '../breadth/signature/sigKit'
import { fmtShort } from '../breadth/signature/sigFormat'
import styles from './Positioning.module.css'
import {
  cotTier, groupBySector, extremeMarkets, movedMarkets, biggestMove,
} from './positioningComposite'

const fetcher = url => fetch(url, { credentials: 'include' }).then(r => (r.ok ? r.json() : null))

const GROUP_COLS = [
  { key: 'commercials', label: 'Comm.', full: 'Commercials' },
  { key: 'large_specs', label: 'Large', full: 'Large specs' },
  { key: 'small_specs', label: 'Small', full: 'Small specs' },
]

const MODES = [
  { value: 'sector', label: 'By sector' },
  { value: 'extremes', label: 'Extremes' },
  { value: 'moves', label: 'Biggest moves' },
]

const signed = n => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(Math.round(n))}`

function Cell({ m, col }) {
  const g = (m.groups || []).find(x => x.key === col.key)
  if (!g || g.index == null) return <span className={`${styles.hmCell} ${styles.hmNone}`} aria-hidden="true">—</span>
  const n = Math.round(g.index)
  const change = g.prev == null ? null : g.index - g.prev
  const tip = `${m.name} · ${col.full}: COT index ${n}${change == null ? '' : ` (${signed(change)} since the last report)`}`
  return (
    <span className={`${styles.hmCell} ${styles[`hm_${cotTier(g.index)}`] || ''}`} title={tip}>
      {n}
    </span>
  )
}

function MarketRow({ m, onOpenCot, showMove }) {
  const mv = showMove ? biggestMove(m) : null
  const open = onOpenCot ? () => onOpenCot(m.symbol) : undefined
  return (
    <div
      className={`${styles.hmRow} ${onOpenCot ? styles.hmRowLink : ''}`}
      data-testid={`cot-market-${m.symbol}`}
      role={onOpenCot ? 'link' : undefined}
      tabIndex={onOpenCot ? 0 : undefined}
      aria-label={onOpenCot ? `Open ${m.name} in COT` : undefined}
      onClick={open}
      onKeyDown={onOpenCot ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } } : undefined}
    >
      <span className={styles.hmName} title={`${m.name} (${m.symbol})`}>
        {m.name}<span className={styles.hmSym}>{m.symbol}</span>
      </span>
      {mv && (
        <span className={`${styles.hmMove} ${mv.change > 0 ? sig.up : sig.down}`} title={`${mv.label}: ${signed(mv.change)} since the last report`}>
          {GROUP_COLS.find(c => c.key === mv.key)?.label} {signed(mv.change)}
        </span>
      )}
      {GROUP_COLS.map(c => <Cell key={c.key} m={m} col={c} />)}
    </div>
  )
}

function Block({ title, markets, onOpenCot, showMove }) {
  return (
    <div className={styles.hmBlock} role="group" aria-label={title}>
      <div className={styles.hmHead}>
        <span className={styles.hmSector}>{title}</span>
        {showMove && <span className={styles.hmMoveHead}>Moved</span>}
        {GROUP_COLS.map(c => <span key={c.key} className={styles.hmColHead} title={c.full}>{c.label}</span>)}
      </div>
      {markets.map(m => <MarketRow key={m.symbol} m={m} onOpenCot={onOpenCot} showMove={showMove} />)}
    </div>
  )
}

export default function CotHeatmap({ markets, extremesOnly = false, hi = 90, lo = 10, onOpenCot }) {
  const [mode, setMode] = useState(extremesOnly ? 'extremes' : 'sector')
  const { data: symbols } = useSWR('/api/cot/symbols', fetcher, { revalidateOnFocus: false })
  const groups = useMemo(() => {
    if (!symbols?.groups) return null
    return Object.fromEntries(Object.entries(symbols.groups).map(([g, list]) => [g, list.map(e => e.symbol)]))
  }, [symbols])

  const blocks = useMemo(() => {
    if (mode === 'extremes') {
      const ms = extremeMarkets(markets, hi, lo)
      return ms.length ? [{ sector: `At a 3-year extreme (${ms.length})`, markets: ms }] : []
    }
    if (mode === 'moves') {
      const ms = movedMarkets(markets)
      return ms.length ? [{ sector: 'Biggest index moves since the last report', markets: ms }] : []
    }
    return groupBySector(markets, groups)
  }, [mode, markets, groups, hi, lo])

  const newest = (markets || []).map(m => m.date).filter(Boolean).sort().pop()
  const nExtreme = extremeMarkets(markets, hi, lo).length
  const options = extremesOnly ? MODES.filter(o => o.value === 'extremes') : MODES

  return (
    <Card
      title="COT positioning across markets"
      meta={`3-year COT index by trader group${newest ? ` · report ${fmtShort(newest)}` : ''}`}
      right={options.length > 1 ? (
        <UnderlineTabs small ariaLabel="Order markets" value={mode} options={options} onChange={setMode} />
      ) : null}
      aria-label="COT positioning across markets"
      className={styles.hmCard}
    >
      {blocks.length ? (
        <div className={`${styles.hmFlow} ${mode === 'sector' ? '' : styles.hmFlowList}`}>
          {blocks.map(b => (
            <Block key={b.sector} title={b.sector} markets={b.markets} onOpenCot={onOpenCot} showMove={mode === 'moves'} />
          ))}
        </div>
      ) : (
        <div className={styles.empty}>
          {mode === 'moves' ? 'No index moved since the last report.' : 'No market is at a 3-year extreme this week.'}
        </div>
      )}
      <div className={styles.hmFoot}>
        <span className={styles.hmScale} aria-hidden="true">
          {['d3', 'd2', 'd1', 'mid', 'u1', 'u2', 'u3'].map(t => <span key={t} className={styles[`hm_${t}`]} />)}
        </span>
        <span className={sig.hint}>Most net short in 3 years ← → most net long</span>
        <span className={`${sig.hint} ${styles.hmCount}`}>
          {extremesOnly
            ? 'Showing markets at an extreme only'
            : `${nExtreme} of ${(markets || []).length} markets at or beyond ${lo} / ${hi}`}
        </span>
      </div>
    </Card>
  )
}
