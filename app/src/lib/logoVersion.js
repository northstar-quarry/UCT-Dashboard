// The version on every logo address (`/api/ticker-logo/{SYM}?v=`). A logo is cached by the browser and the CDN for a year,
// so a picture that was wrong or soft is only replaced by a new address. One place for it: a prefetch and the later <img>
// share one cache entry only while their addresses are the same.
export const LOGO_ASSET_VERSION = 2          // stocks, funds, indexes
// (2026-12-24) Coins moved to their own CoinGecko picture (api/services/ticker_logos.py): SUIUSD had worn another coin's.
export const COIN_LOGO_VERSION = 3

/** Is this symbol written like a coin's pair (BTCUSD)? */
export const looksLikeCoin = (sym) => /^[A-Z0-9]{2,20}USD$/.test(String(sym || '').toUpperCase())

export const logoVersion = (sym) => (looksLikeCoin(sym) ? COIN_LOGO_VERSION : LOGO_ASSET_VERSION)
