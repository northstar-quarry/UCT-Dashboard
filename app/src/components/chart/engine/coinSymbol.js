// Is this symbol a coin, by its shape alone ("ETHUSD")? No imports. It lives with the engine because the engine's worker and the
// server's script runner read it (`tools/pine_runtime_closure.mjs` watches this folder); `lib/pairShape.js` hands it to the rest of
// the page. (The server's twin: `api/services/crypto_rows.pair_shaped`.)
export const PAIR_SHAPE = /^[A-Z0-9]{1,20}USD$/

/** Reads as a currency pair by its shape alone: at least two characters before USD. */
export const isPairShaped = (s) => typeof s === 'string' && s.length > 4 && PAIR_SHAPE.test(s)
