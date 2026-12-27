// How one of the Screener's own widgets looks when it has colours or a text size to wear: its own
// (Widget settings), or the board's (boardColors.js). The settings are the ones New Highs / Lows has
// (charts/widgets/nhnlSettings.js), so the Charts themes, header colours and settings window read them.
// They are put on the widget as the Screener's own colour names (--scr-*), so nothing inside it changes.
import { readableInk } from '../../../components/chart/chartThemes'
import { dividerFor } from '../../../utils/dividerColor'
import { holdsCanvas, mergeNhnlSettings } from '../../charts/widgets/nhnlSettings'
import { ROW_STYLES } from '../focus/board/boardModel'

// How a list draws its rows: the scan board's styles, a table, and the stocks' charts.
export const LIST_STYLES = [...ROW_STYLES, ['table', 'Table'], ['charts', 'Charts']]
export const TEXT_SIZES = [[10, 'Small'], [11, 'Standard'], [12, 'Large'], [13, 'Larger'], [14, 'Largest']]
// What a list's rows show until the member says otherwise: the logos in every row style, the mini chart in the one-line row.
// Kept only when it is not this, so a list nobody has set follows what is shown here.
const SHOWN = { logos: () => true, spark: opts => (opts?.rows || 'line') === 'line' }
export const shownByDefault = (key, opts) => !!SHOWN[key]?.(opts)
export const showsIn = (key, opts) => (typeof opts?.[key] === 'boolean' ? opts[key] : shownByDefault(key, opts))
const STANDARD = 11
// The app's gold on its light theme and on its dark ones (styles/tokens.css). A widget's follows its own background, which
// need not be the page's.
const PALE_GOLD = '#7a5c16', GOLD = '#dcbb5e'

export const textScale = settings => {
  const size = Number(settings?.fontSize)
  return size >= 10 && size <= 14 ? size / STANDARD : 1
}

/** Style for the widget's root, or undefined when it has nothing of its own to wear. Only what was set is
 *  put on: a widget with just a bigger text size keeps the page's colours. */
export function lookStyle(saved) {
  if (!saved || typeof saved !== 'object') return undefined
  const s = mergeNhnlSettings(saved)
  const style = {}
  const canvas = holdsCanvas(saved)
  const gradient = s.bgMode === 'gradient'
  const solid = gradient ? s.bgGradient.top : s.bg
  const ink = s.textColor || (canvas ? readableInk(solid) : '')
  if (ink) {
    const soft = pct => `color-mix(in srgb, ${ink} ${pct}%, transparent)`
    Object.assign(style, {
      '--scr-text': ink, '--scr-bright': ink, '--scr-rest': soft(84), '--scr-dim': soft(74), '--scr-faint': soft(66),
      '--scr-soft': soft(6), '--scr-soft-hi': soft(11), '--scr-ring': soft(45), '--text': ink, '--text-bright': ink, '--text-muted': soft(70),
    })
  }
  if (canvas) {
    const gold = readableInk(solid) === readableInk('#ffffff') ? PALE_GOLD : GOLD
    const over = pct => `color-mix(in srgb, ${ink} ${pct}%, ${solid})`
    Object.assign(style, {
      background: gradient ? `linear-gradient(180deg, ${s.bgGradient.top}, ${s.bgGradient.bottom})` : s.bg,
      '--bg': solid, '--scr-pane': solid, '--scr-menu': solid, '--scr-card': over(4), '--scr-raised': over(7), '--scr-selected': over(13),
      '--ut-gold': gold, '--warn': gold,
      '--scr-line': dividerFor(solid) || over(12), '--scr-outline': dividerFor(solid, { strong: true }) || over(20),
    })
  }
  if (s.upColor) style['--success-ink'] = s.upColor
  if (s.downColor) style['--danger-ink'] = s.downColor
  const scale = textScale(s)
  if (scale !== 1) style['--scr-size'] = scale.toFixed(3)
  return Object.keys(style).length ? style : undefined
}

/** The same without the background, for what the widget draws in the frame's title row. */
export function inkStyle(saved) {
  const { background: _canvas, ...ink } = lookStyle(saved) || {}
  return ink
}
