/**
 * Insights, Edge score: win rate × profit factor × R consistency (`edgeScore` of GET /api/j2/analytics), the parts it is
 * made of, and how it moved.
 *
 *   - Under 10 trades, or without results in R, the server gives no score: this says what is missing, never a number.
 *   - "…" holds the ways to share it: a link to this section with the filters that are set, and the score as an image.
 *     Privacy mode holds the image back and says so; a member whose switch for images is off has the link alone.
 *   - A link that could not be copied is shown, so that it can be copied by hand.
 */
import { useMemo, useState } from 'react'
import PrivacyShareNote from '../../../../components/a11y/PrivacyShareNote'
import usePrivacyOn from '../../../../components/a11y/usePrivacyOn'
import { copyBlobToClipboard, downloadBlob } from '../../../../components/chart/chartScreenshot'
import { scopeToSearchParams } from '../../../../lib/journal-2-0/scope'
import MenuButton from '../../board/MenuButton'
import { useFeatureFlag } from '../../featureFlags'
import useScope from '../../hooks/useScope'
import { renderEdgeCardPng } from '../../lib/edgeCardPng'
import Toast from '../Toast'
import Chart from '../analytics/Chart'
import { lineAxis, tipLines, useKit } from '../analytics/charts'
import { factorText, rateOf, tooFew } from '../analytics/partWords'
import { Figure, Figures, Nothing, Part } from '../analytics/parts'
import { inDays } from '../../lib/filterAddress'
import p from '../analytics/parts.module.css'
import s from './EdgeScoreCard.module.css'

const NEEDED = 10
const WINDOW = 30   // the server's: each point of the line is the score of the 30 trades up to it
const share = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`)

/** The address of this section with the dates and filters that are set (`sc_*`), a page's or a board's. */
function shareUrl(scope) {
  const params = new URLSearchParams({ j2tab: 'analytics', ins: 'edge' })
  for (const [k, v] of scopeToSearchParams(inDays(scope) || scope).entries()) params.set(k, v)
  return `${window.location.origin}/journal?${params.toString()}`
}

/** `tradeCount`: the trades counted. The score comes without its parts, and so without their number, while none was won or lost. */
export default function EdgeScoreCard({ edge, tradeCount: counted = 0 }) {
  const { scope } = useScope()
  const imagesOn = useFeatureFlag('tradePng')
  const privacy = usePrivacyOn()
  const [said, setSaid] = useState(null)
  const [link, setLink] = useState(null)
  const score = edge?.score ?? null
  const parts = edge?.components
  const { profitFactor, rConsistency, tradeCount = counted } = parts || {}
  const few = tooFew(tradeCount)
  const images = imagesOn && score != null

  const copyLink = async () => {
    const url = shareUrl(scope)
    try {
      await navigator.clipboard.writeText(url)
      setLink(null)
      setSaid({ message: 'Link copied.' })
    } catch {
      setLink(url)
    }
  }
  const image = (hand, done) => async () => {
    try {
      if ((await hand(await renderEdgeCardPng(edge))) === false) throw new Error('not copied')
      setSaid({ message: done })
    } catch {
      setSaid({ message: "Couldn't make the image. Try again.", tone: 'error' })
    }
  }

  const items = [
    { label: 'Copy a link to this view', icon: 'link', run: copyLink },
    images && { label: 'Save as an image', icon: 'download', off: privacy, run: image((blob) => downloadBlob(blob, 'edge-score.png'), 'Image saved.') },
    images && { label: 'Copy as an image', icon: 'copy', off: privacy, run: image(copyBlobToClipboard, 'Image copied.') },
  ].filter(Boolean)

  return (
    <>
      <Part
        title="Edge score"
        help={<><p>Win rate × profit factor × R consistency, from 0 to 5. R consistency says how alike your results in R are: 100% is the same result every time.</p><p>The higher and the steadier, the better. Compare it with your own score of earlier.</p></>}
        right={<MenuButton label="Share the edge score" className={p.icon} testId="edge-menu" items={items} foot={images && privacy ? <PrivacyShareNote /> : null} />}
      >
        {score == null && (
          <Nothing>
            {few
              ? `The score needs ${NEEDED} closed trades. You have ${tradeCount}.`
              : !parts ? `All of your ${tradeCount} trades broke even. The score needs some that were won or lost.`
              : 'The score needs your results in R. A share trade has one when it had a stop, an option trade when you closed it in the Journal and its loss is limited.'}
          </Nothing>
        )}
        {(score != null || (parts && tradeCount > 0)) && (
          <Figures>
            {score != null && <Figure label="Score" value={score.toFixed(3)} lead />}
            <Figure label="Win rate" value={rateOf(parts || {})} few={few} />
            <Figure label="Profit factor" value={factorText(profitFactor)} few={few} />
            <Figure label="R consistency" value={share(rConsistency)} few={few} />
            <Figure label="Trades" value={tradeCount.toLocaleString('en-US')} />
          </Figures>
        )}
        {link && (
          <label className={s.link}>
            <span>Your browser did not let us copy the link. Copy it here:</span>
            <input readOnly value={link} onFocus={(e) => e.target.select()} autoFocus />
          </label>
        )}
      </Part>
      {edge?.trend?.length > 1 && <Trend trend={edge.trend} />}
      <Toast message={said?.message} tone={said?.tone} onDismiss={() => setSaid(null)} />
    </>
  )
}

function Trend({ trend }) {
  const kit = useKit()
  const { ink } = kit
  const option = useMemo(() => ({
    ...kit.base,
    tooltip: { ...kit.base.tooltip, formatter: (q) => { const d = trend[q[0].dataIndex]; return tipLines(d.score == null ? 'No score' : d.score.toFixed(3), `Trades ${Math.max(1, d.tradeIndex - WINDOW + 1)} to ${d.tradeIndex}`) } },
    xAxis: lineAxis(kit, trend.map((d) => d.tradeIndex), (n) => `Trade ${n}`),
    yAxis: { ...kit.count, min: 0, minInterval: 0, axisLabel: { ...kit.count.axisLabel, formatter: (v) => v.toFixed(1) } },
    series: [{ type: 'line', symbol: 'none', connectNulls: true, data: trend.map((d) => d.score), itemStyle: { color: ink.bright }, lineStyle: { color: ink.bright, width: 2 } }],
  }), [trend, kit, ink])
  return (
    <Part title="How it moved" hint={`Each point is the score of ${WINDOW} trades`}>
      <Chart option={option} height={210} label={`Edge score over your trades, each point from ${WINDOW} trades`} />
    </Part>
  )
}
