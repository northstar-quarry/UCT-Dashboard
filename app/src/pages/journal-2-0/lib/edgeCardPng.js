// The picture of the Edge score (cardPicture.js draws it). Its figures are written as on its page (components/insights/EdgeScoreCard.jsx).
import { factorText } from '../components/analytics/partWords'
import { DASH, pictureBlob } from './cardPicture'

const known = (v) => typeof v === 'number' && Number.isFinite(v)
const share = (v) => (known(v) ? `${Math.round(v * 100)}%` : DASH)

/** `edgeScore`: { score, components: { winRate, profitFactor, rConsistency, tradeCount } }. ⛔ Without a score it says what is missing,
 *  never a number. */
export function renderEdgeCardPng(edgeScore) {
  const e = edgeScore || {}, c = e.components || {}
  return pictureBlob({
    aside: 'Trade Journal',
    title: 'Edge score',
    figure: { label: 'Score', text: known(e.score) ? e.score.toFixed(3) : DASH },
    beside: known(e.score) ? null : { text: 'Not enough data yet' },
    line: known(e.score) ? 'Win rate × profit factor × R consistency' : 'It takes 10 or more closed trades with a stop.',
    cells: [
      { label: 'Win rate', text: share(c.winRate) },
      { label: 'Profit factor', text: factorText(c.profitFactor) },
      { label: 'R consistency', text: share(c.rConsistency) },
      { label: 'Trades', text: known(c.tradeCount) ? c.tradeCount.toLocaleString('en-US') : DASH },
    ],
  })
}
