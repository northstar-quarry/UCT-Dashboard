// The credit CoinGecko's paid API plans require beside any value they supply (owner bought the
// Basic plan 2026-12-03; register T-110). The server names each Bitcoin price's source
// (`/api/snapshot` -> `futures.BTC.source`), and this renders ONLY when that source is CoinGecko:
// an FMP or Yahoo fallback price carries no CoinGecko credit.
import styles from './CoinGeckoCredit.module.css'

export const COINGECKO_SOURCE = 'CoinGecko'
export const COINGECKO_CREDIT = 'Data provided by CoinGecko'
export const COINGECKO_URL = 'https://www.coingecko.com'

export const isCoinGeckoSource = (source) => source === COINGECKO_SOURCE

// ⭐ (2026-12-05) CoinGecko's change is its ROLLING 24-HOUR change, not the change on the day (crypto has
// no session close). Every surface that shows a CoinGecko change says so: the figure carries "24h" and
// the hover says what it is. Any other source's change is shown exactly as before.
export const COINGECKO_CHANGE_SPAN = '24h'
export const COINGECKO_CHANGE_TITLE = 'Change over the last 24 hours, as CoinGecko reports it (crypto trades around the clock)'
export const chgWithSpan = (chg, source) => (
  isCoinGeckoSource(source) && chg != null && chg !== '' && chg !== '—' ? `${chg} ${COINGECKO_CHANGE_SPAN}` : chg
)
export const chgTitle = (source) => (isCoinGeckoSource(source) ? COINGECKO_CHANGE_TITLE : undefined)

// The credit may sit inside a clickable tile (FuturesStrip's Cell is a TickerPopup trigger):
// following the link must not also open the tile.
const stop = (e) => e.stopPropagation()

export default function CoinGeckoCredit({ source, className = '' }) {
  if (!isCoinGeckoSource(source)) return null
  return (
    <a
      className={`${styles.credit}${className ? ` ${className}` : ''}`}
      href={COINGECKO_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={stop}
      onKeyDown={stop}
      data-testid="coingecko-credit"
    >
      {COINGECKO_CREDIT}
    </a>
  )
}
