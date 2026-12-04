// The credit CoinGecko's paid API plans require beside any value they supply (owner bought the
// Basic plan 2026-12-03; register T-110). The server names each Bitcoin price's source
// (`/api/snapshot` -> `futures.BTC.source`), and this renders ONLY when that source is CoinGecko:
// an FMP or Yahoo fallback price carries no CoinGecko credit.
import styles from './CoinGeckoCredit.module.css'

export const COINGECKO_SOURCE = 'CoinGecko'
export const COINGECKO_CREDIT = 'Data provided by CoinGecko'
export const COINGECKO_URL = 'https://www.coingecko.com'

export const isCoinGeckoSource = (source) => source === COINGECKO_SOURCE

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
