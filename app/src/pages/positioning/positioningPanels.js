// app/src/pages/positioning/positioningPanels.js — the Sentiment and Volatility cards.
// Series keys are /api/positioning/series keys (api/services/positioning_service.py SERIES).
import { SERIES } from '../breadth/signature/sigFormat'

// Line colors from the Breadth Signature palette: no gold / amber (gold means "you are here").
const [BLUE, TEAL, VIOLET, ROSE, SKY] = SERIES

const pct = v => `${Math.round(v)}%`

export const SENTIMENT_PANELS = [
  { title: 'AAII bull−bear spread', hint: 'Weekly survey: bulls minus bears, in points.', refLine: 0,
    lines: [{ key: 'aaii_spread', label: 'Spread', color: BLUE, carryDays: 8 }] },
  { title: 'AAII bulls and bears', hint: 'Share of respondents, weekly.',
    lines: [{ key: 'aaii_bulls', label: 'Bulls', color: TEAL, carryDays: 8 },
            { key: 'aaii_bears', label: 'Bears', color: ROSE, carryDays: 8 }], fmt: pct },
  { title: 'NAAIM exposure', hint: "Active managers' average equity exposure, weekly.",
    lines: [{ key: 'naaim', label: 'NAAIM', color: TEAL, carryDays: 8 }] },
  { title: 'CNN Fear & Greed', hint: '0 is extreme fear, 100 extreme greed.', refLine: 50,
    lines: [{ key: 'cnn_fear_greed', label: 'Fear & Greed', color: VIOLET }] },
  { title: 'CBOE equity put/call', hint: 'Higher means more puts bought: fear.',
    lines: [{ key: 'cboe_putcall', label: 'Equity put/call', color: ROSE }] },
]

export const VOLATILITY_PANELS = [
  { title: 'VIX term structure', hint: 'VIX / VIX3M. Above 1 is backwardation: near-term fear priced over the next three months.',
    refLine: 1, lines: [{ key: 'vix_term', label: 'VIX / VIX3M', color: BLUE }] },
  { title: 'VIX curve', hint: 'Nine-day, 30-day, three-month and six-month implied volatility.',
    lines: [{ key: 'vix9d', label: 'VIX9D', color: ROSE },
            { key: 'vix', label: 'VIX', color: BLUE },
            { key: 'vix3m', label: 'VIX3M', color: TEAL },
            { key: 'vix6m', label: 'VIX6M', color: VIOLET }] },
  { title: 'VVIX', hint: 'The volatility of VIX itself.', lines: [{ key: 'vvix', label: 'VVIX', color: VIOLET }] },
  { title: 'SKEW', hint: 'Demand for far out-of-the-money S&P 500 puts (tail-risk hedging).',
    lines: [{ key: 'skew', label: 'SKEW', color: TEAL }] },
  { title: 'VXN', hint: 'Nasdaq-100 implied volatility.', lines: [{ key: 'vxn', label: 'VXN', color: SKY }] },
]
