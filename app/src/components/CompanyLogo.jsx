// app/src/components/CompanyLogo.jsx
import { useEffect, useRef, useState } from 'react'
import styles from './CompanyLogo.module.css'
import { parseRatio } from '../lib/ratioSymbol'
import { imageIsWhiteMark } from '../lib/whiteMark'
import { COIN_LOGO_VERSION, LOGO_ASSET_VERSION, looksLikeCoin } from '../lib/logoVersion'
import brandMarkAsset from './intro/assets/compass-mark.webp'

// The version for a symbol's logo address. Written here, not in lib/logoVersion: utils/prefetchLogos imports it, and that is
// what keeps this component in the page's first file instead of a chunk of its own (phone budget, "always mounted").
// eslint-disable-next-line react-refresh/only-export-components
export const logoVersion = (sym) => (looksLikeCoin(sym) ? COIN_LOGO_VERSION : LOGO_ASSET_VERSION)

// Retry backoff (ms): AT MOST TWO retries per mount (2026-12-25). A miss is the transparent 1x1 pixel, and since this
// date the server lets the edge and the browser keep it for 5 minutes (`public, max-age=300`, api/routers/ticker_logos.py),
// so every browser shares ONE origin request per retry URL per symbol per 5 min. It was 7 retries over ~61 s, each
// cache-busted with `?_r=N` and `no-store`: 8 origin requests per logo-less symbol per mounted logo per browser, all on
// the web leader. 16 browsers opening /charts sent 379 of them to the leader in one minute and froze its event loop
// (2026-12-25 16:48Z: 64/64 thread tokens, 185 waiting). The first retry still picks up a fast background resolve; a
// logo that resolves later shows on the next mount once the pixel's 5 minutes are up. The monogram shows meanwhile.
// eslint-disable-next-line react-refresh/only-export-components
export const RETRY_BACKOFF = [1500, 6000]   // 2 retries, ~7.5 s

// Deterministic pleasant background from the symbol (stable across renders).
function bgFor(sym) {
  let h = 0
  for (let i = 0; i < sym.length; i++) h = (h * 31 + sym.charCodeAt(i)) % 360
  return `hsl(${h} 32% 26%)`
}

// `loading` defaults to 'eager' so an on-screen logo (a watchlist / theme / calendar
// that renders the instant it opens) fetches immediately instead of the browser
// DEFERRING it — native lazy-loading was the 1-2s "pop-in" on visible logos. A
// genuinely long, mostly-off-screen virtualized list can pass loading="lazy" to keep
// the below-the-fold defer. Logos are tiny + edge-cached, so eager is cheap.
// ⚡ `deferSrc` (2026-11-26, the board switch): a logo OFF SCREEN (a virtualized list's overscan rows, ScanRows) asks for
// its image one animation frame after it mounts, out of the commit that mounts the board: setting `src` on ~40 row images
// at once was 6.9 ms of a board switch's click task. Nothing on screen changes: the monogram is what every new row shows
// until its image loads, and an off-screen row shows nothing. A row that comes on screen asks at once (the prop drops).
// ⚡ `holdSrc` (2026-12-11, typed-switch requests on live production: ~71 logo requests per typed ticker, the search
// dropdown's rows re-listed at every keystroke): while true the logo asks for NO image (the monogram shows); released, it
// asks as `deferSrc` says. Once a logo has asked for its image the ask is never taken back (held again, it keeps it).
/** A ratio (`QQQ/SPY`) wears its first two symbols' logos, overlapped, in one logo's box. */
export default function CompanyLogo(props) {
  const ratio = props.brandMark ? null : parseRatio(props.sym)
  if (!ratio) return <OneLogo {...props} />
  const size = props.size ?? 38
  const [a, b] = ratio.legs
  if (!b) return <OneLogo {...props} sym={a} name={null} />
  const small = Math.round(size * 0.68)
  return (
    <span style={{ position: 'relative', display: 'inline-block', flex: '0 0 auto', width: size, height: size }} data-company-logo="">
      <span style={{ position: 'absolute', right: 0, bottom: 0, lineHeight: 0 }}><OneLogo {...props} round size={small} sym={b} name={null} /></span>
      <span style={{ position: 'absolute', left: 0, top: 0, lineHeight: 0 }}><OneLogo {...props} round size={small} sym={a} name={null} /></span>
    </span>
  )
}

function OneLogo({ sym, size = 38, round = false, tile = false, name = null, alt = null, brandMark = false, loading = 'eager', deferSrc = false, holdSrc = false }) {
  const s = (sym || '').toUpperCase()
  const [retry, setRetry] = useState(0)
  const [loaded, setLoaded] = useState(false)   // a REAL logo (naturalWidth > 2) has loaded
  const [whiteMark, setWhiteMark] = useState(false)
  const [prevSym, setPrevSym] = useState(s)
  const timerRef = useRef(null)
  const [srcOn, setSrcOn] = useState(!deferSrc && !holdSrc)
  useEffect(() => {
    if (holdSrc) return undefined
    // ⛔ once a logo has asked for its image the ask is never taken back (review of #2847): a row that came on screen
    // (deferSrc false) and then slid back into the overscan keeps its src, never a dropped image and a re-request
    if (!deferSrc) { if (!srcOn) setSrcOn(true); return undefined }
    if (srcOn) return undefined
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16)
    const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout
    const id = raf(() => setSrcOn(true))
    return () => caf(id)
  }, [deferSrc, srcOn, holdSrc])
  const wantSrc = srcOn || (!deferSrc && !holdSrc)

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  // New symbol → start the retry budget over + hide any prior logo. React's
  // sanctioned "reset state during render" pattern (avoids a stale monogram/logo
  // after a ticker swap without a keyed remount).
  if (s !== prevSym) {
    setPrevSym(s)
    setRetry(0)
    setLoaded(false)
    setWhiteMark(false)
  }

  const px = `${size}px`
  const rc = round ? ` ${styles.round}` : ''
  const tc = tile ? ` ${styles.tile}` : ''   // uniform rounded-square tile (contain + hairline)

  // UCT-branded pseudo-tickers (breadth symbols, theme indexes): render the compass
  // brand mark instead of a company logo / monogram — they have no company logo. (After
  // the hooks above so hook order is unconditional — rules-of-hooks.)
  if (brandMark) {
    return (
      <span className={`${styles.wrap}${rc}${tc}`} style={{ width: px, height: px, background: 'var(--bg-elevated)' }} aria-label={`${s || 'UCT'} logo`} data-company-logo="">
        {/* scale(1.35) fills the circle: the compass PNG carries transparent margin, so
            even at padding 0 it renders small — the transform enlarges the visible mark. */}
        <img className={styles.imgFill} style={{ opacity: 1, objectFit: 'contain', transform: 'scale(1.35)' }}
             src={brandMarkAsset} alt="UCT" loading={loading} decoding="async" />
      </span>
    )
  }

  const scheduleRetry = (curRetry) => {
    if (curRetry >= RETRY_BACKOFF.length) return   // give up retrying; the monogram (always shown) remains
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setRetry(r => r + 1), RETRY_BACKOFF[curRetry])
  }
  // A cold logo returns a 1x1 transparent PNG (loads "successfully"), so onLoad must
  // check naturalWidth: a real logo reveals itself; a placeholder schedules a retry
  // (the first view kicked off a background resolve server-side). onError (a request
  // failure — deploy blip / cold start / dropped) retries the same way.
  const handleLoad = (e) => {
    if (e.currentTarget.naturalWidth > 2) {
      // (a coin's white mark sits on a dark circle, not a white one)
      if (looksLikeCoin(s) && imageIsWhiteMark(e.currentTarget)) setWhiteMark(true)
      setLoaded(true)
      if (timerRef.current) clearTimeout(timerRef.current)
    } else {
      scheduleRetry(retry)
    }
  }
  const handleError = () => scheduleRetry(retry)

  // Cache-key hygiene — this is what makes a logo INSTANT on first view. The FIRST
  // request is always the bare `?v=` URL: identical across every surface (watchlist /
  // calendar / theme / Model Book) AND every browser, so it shares ONE Cloudflare edge
  // + browser-cache entry per symbol and resolves as a fast HIT. `name`/`alt` are only
  // resolution HINTS the backend needs for a COLD non-US ticker (no logo under the bare
  // symbol); sending them on EVERY request forked the cache key per-company-name, which
  // forced a cold origin MISS on first view and — a whole watchlist's worth firing at
  // once — the 1-2s batch pop-in. So attach them ONLY on a retry, i.e. after the bare
  // request came back as the transparent placeholder (the rare cold/foreign path).
  const q = [`v=${logoVersion(s)}`]   // (the prefetch builds the same address)
  if (retry) {
    q.push(`_r=${retry}`)   // cache-bust the placeholder so the retry re-hits the server
    if (name) q.push(`name=${encodeURIComponent(name)}`)
    if (alt) q.push(`alt=${encodeURIComponent(alt)}`)
  }
  const src = `/api/ticker-logo/${s}?${q.join('&')}`

  return (
    <span className={`${styles.wrap}${rc}${tc}`} style={{ width: px, height: px }} aria-label={`${s || '?'} logo`} data-company-logo="">
      {/* Monogram base — ALWAYS present; the real logo fades over it when it loads, and once covered it is not painted
          (.baseCovered: at opacity 0 alone it cost the page two compositor layers a list row). */}
      <span className={loaded ? `${styles.base} ${styles.baseCovered}` : styles.base} style={{ background: bgFor(s), fontSize: size * 0.4, opacity: loaded ? 0 : 1 }}>
        {s.slice(0, 1) || '?'}
      </span>
      {s && (
        <img className={whiteMark ? `${styles.imgFill} ${styles.whiteMark}` : styles.imgFill} style={{ opacity: loaded ? 1 : 0 }} src={wantSrc ? src : undefined}
             alt={`${s} logo`} loading={loading} decoding="async" onError={handleError} onLoad={handleLoad} />
      )}
    </span>
  )
}
