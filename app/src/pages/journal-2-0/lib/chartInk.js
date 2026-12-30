// The Journal's canvas charts in the member's own colours.
//
// A canvas cannot read `var(--name)`, so the names a stylesheet would use (styles/signature.css, styles/tokens.css) are
// resolved here, and again whenever the theme or the up/down colours change (lib/theme). A card the member gave its own
// colours hands them down through CardColours, so a chart on it is drawn for that card and not for the page behind it.
import { createContext, useContext, useMemo } from 'react'
import { useThemeInk } from '../../../lib/theme'
import { CHART_FONT_FAMILY } from '../../../utils/chartFont'

/** The custom properties of the card a chart sits on (board/widgetColours.js), or null: the card follows the theme. */
export const CardColours = createContext(null)

// name in CSS, and the default dark value a test (no style engine) gets
const SPEC = Object.freeze({
  up: ['--set-up', '#3fbf9a'],
  down: ['--set-down', '#ed766b'],
  gold: ['--ut-gold', '#dcbb5e'],
  good: ['--set-good', '#3fbf9a'],
  bad: ['--set-bad', '#ed766b'],
  warn: ['--set-warn', '#e0a84e'],
  bright: ['--set-bright', '#f8f7f3'],
  text: ['--set-dim', '#a9a59b'],
  rule: ['--set-soft-hi', 'rgba(248, 247, 243, 0.11)'],
  edge: ['--set-outline', '#3a3a3a'],
  raised: ['--set-raised', '#111111'],
  card: ['--set-card', '#0a0a0a'],
})
const PAINT = /^(#[0-9a-f]{3,8}|rgba?\([^()]*\))$/i

/** Every colour a Journal chart draws in, ready for a canvas. */
export function useChartInk() {
  const theme = useThemeInk(SPEC)
  const own = useContext(CardColours)
  return useMemo(() => {
    if (!own) return theme
    const mine = Object.entries(SPEC).map(([key, [name]]) => [key, own[name]]).filter(([, v]) => PAINT.test(v || ''))
    return { ...theme, ...Object.fromEntries(mine) }
  }, [theme, own])
}

/** An ECharts look in those colours: the frame every Journal chart starts from, and its axes. */
export function chartKit(ink) {
  const axisLine = { lineStyle: { color: ink.edge } }
  const splitLine = { lineStyle: { color: ink.rule, type: 'dashed' } }
  const axisLabel = { color: ink.text }
  return {
    ink,
    base: {
      backgroundColor: 'transparent',
      textStyle: { fontFamily: CHART_FONT_FAMILY, color: ink.text },
      grid: { left: 50, right: 18, top: 20, bottom: 30, containLabel: true },
      tooltip: { backgroundColor: ink.raised, borderColor: ink.edge, textStyle: { color: ink.bright }, confine: true },
    },
    category: { type: 'category', axisLine, axisLabel },
    value: { type: 'value', axisLine, splitLine, axisLabel },
  }
}

/** The kit for the card this chart is on, the same object until a colour changes. */
export function useChartKit() {
  const ink = useChartInk()
  return useMemo(() => chartKit(ink), [ink])
}
