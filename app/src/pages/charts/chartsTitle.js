import { brandedTitle } from '../../surfaces/brand.js'
import { isRatioSymbol } from '../../lib/ratioSymbol.js'

const SYMBOL = /^[A-Z0-9][A-Z0-9.:^/=-]{0,14}$/

/** The Charts page title naming `sym` (a plain ticker), or the plain Charts title without one. */
export function chartsTitle(sym) {
  const s = typeof sym === 'string' ? sym.trim().toUpperCase() : ''
  return brandedTitle(SYMBOL.test(s) || isRatioSymbol(s) ? `Charts · ${s}` : 'Charts')
}

/** True for a title this module wrote with a symbol in it. */
export function isChartsSymbolTitle(title) {
  return typeof title === 'string' && title.startsWith('Charts · ')
}
