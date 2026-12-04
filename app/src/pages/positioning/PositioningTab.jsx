// app/src/pages/positioning/PositioningTab.jsx — the Breadth page's Positioning tab
// (replaces "COT data"). Sub-views on `?pos=overview|cot|sentiment|volatility`:
//   Overview    summary strip, who is crowded (gauges + sparklines), the COT heatmap of every
//               market, the sentiment composite vs the S&P 500 and what followed each zone
//   COT         the COT page (CotData), with Legacy | Detailed trader groups
//   Sentiment   AAII, NAAIM, CNN Fear & Greed, CBOE equity put/call, SPY beneath
//   Volatility  VIX term structure, the VIX curve, VVIX, SKEW, VXN
// UCT Signature: one toolbar row (sub-tabs left, the view's own controls right).
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { TabBody, Toolbar, UnderlineTabs } from '../breadth/signature/sigKit'
import styles from './Positioning.module.css'
import { SUB_TABS, subTabOf } from './positioningFormat'
import { SENTIMENT_PANELS, VOLATILITY_PANELS } from './positioningPanels'
import { ToolbarSlotContext } from './toolbarSlotContext'
import PositioningOverview from './PositioningOverview'
import SeriesView from './SeriesView'
import CotData from '../CotData'
import { prefetchCot } from '../cot/cotCache'

export default function PositioningTab() {
  const [params, setParams] = useSearchParams()
  const sub = subTabOf(params.get('pos'))
  const [slot, setSlot] = useState(null)
  const slotCtx = useMemo(() => ({ node: slot }), [slot])

  function go(next, extra = {}) {
    setParams(prev => {
      const p = new URLSearchParams(prev)
      if (next === 'overview') p.delete('pos')
      else p.set('pos', next)
      for (const [k, v] of Object.entries(extra)) {
        if (v == null) p.delete(k)
        else p.set(k, v)
      }
      return p
    }, { replace: true })
  }

  // Warm the COT view's default market while the member reads another view, so
  // opening COT paints at once (cot/cotCache.js explains the old ~15 s wait).
  useEffect(() => {
    if (sub === 'cot') return undefined
    const t = setTimeout(() => {
      const s = params.get('cot')
      prefetchCot(s && /^[A-Za-z0-9]{1,6}$/.test(s) ? s.toUpperCase() : 'ES')
    }, 1200)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sub])

  return (
    <TabBody>
      <Toolbar
        left={(
          <UnderlineTabs
            tabs
            ariaLabel="Positioning views"
            value={sub}
            options={SUB_TABS.map(t => ({ value: t.key, label: t.label }))}
            onChange={go}
          />
        )}
        right={<div ref={setSlot} className={styles.toolbarSlot} />}
      />
      <ToolbarSlotContext.Provider value={slotCtx}>
        <div role="tabpanel" className={styles.view} aria-label={SUB_TABS.find(t => t.key === sub)?.label}>
          {sub === 'overview' && <PositioningOverview onOpenCot={sym => go('cot', { cot: sym })} onOpenView={v => go(v)} />}
          {sub === 'cot' && <CotData key={params.get('cot') || 'default'} />}
          {sub === 'sentiment' && <SeriesView panels={SENTIMENT_PANELS} label="Sentiment" />}
          {sub === 'volatility' && <SeriesView panels={VOLATILITY_PANELS} label="Volatility" />}
        </div>
      </ToolbarSlotContext.Provider>
    </TabBody>
  )
}
