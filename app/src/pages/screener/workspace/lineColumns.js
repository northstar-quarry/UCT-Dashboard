// The columns of a list in its own row style (LineHead.jsx): fixed ones, whose widths are the member's.
const NUMBER = ['low to high', 'high to low']
export const LINE_COLS = {
  ticker: { label: 'Symbol', cell: 'cTicker', words: ['A to Z', 'Z to A'], min: 48 },
  rs_rank: { label: 'RS', cell: 'cRs', words: NUMBER, min: 28 },
  chg_pct_1d: { label: '% Chg', cell: 'cChg', words: NUMBER, min: 48 },
  price: { label: 'Price', cell: 'cPrice', words: NUMBER, min: 48 },
}
export const LINE_NUMBERS = Object.keys(LINE_COLS).filter(k => k !== 'ticker')
const MAX = 240
export const lineWidth = (key, px) => Math.max(LINE_COLS[key].min, Math.min(MAX, px))

/** The widths as the rows read them: { '--w-price': '80px' }, or nothing. */
export function lineStyle(widths) {
  const own = Object.keys(LINE_COLS).filter(k => Number(widths?.[k]) > 0)
  return own.length ? Object.fromEntries(own.map(k => [`--w-${k}`, `${Math.round(lineWidth(k, Number(widths[k])))}px`])) : undefined
}
