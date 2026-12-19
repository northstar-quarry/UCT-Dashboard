// app/src/data/historyLake/desktopMirror.js — deep history from the DESKTOP APP's own copy of the lake, before the edge
// (DT1, 2026-12-19: C:/uct-runs/builders/dt1/DESIGN.md; the shell half is uct-desktop src/main/lake-mirror.ts).
//
// The desktop app downloads the lake's period packs to the member's disk (the edge's `/api/hist/v1/packs/`). This is the
// `fetch` the history source (source.js) is given there: a PIECE url is asked of the shell first, by its place in the
// CURRENT index (`c`, `o`, `n`); the shell answers only when the bytes it holds at (o, n) are exactly that piece with
// that CRC (the edge's own check), as `{ header, body }`: the piece's header JSON and its inflated columns, the shape the
// edge's `br` answer gives the page. That becomes a Response with the same `X-Ubh-Header`, so source.js loadPiece decodes
// it and checks it EXACTLY as an edge answer (header names the symbol / series / period / crc of the index; the column
// CRC end to end). Anything else (no answer, a shell without the capability, an index URL, any error) goes to the
// network unchanged. So the copy can make a read faster, never different: a stale local pack cannot answer a crc it
// does not hold.
//
// ⛔ OFF BY DEFAULT: only where `localStorage['uct.lakeMirror']` is '1' (LAKE_MIRROR_DEFAULT false) AND the shell lists
// 'lake-mirror'. Off, source.js uses the plain fetch it always did: not one call more.

import { getDesktopLakePiece, hasDesktopFeature } from '../../lib/desktopBridge'

/** source.js HEADER_NAME (not imported: source.js imports this module; desktopMirror.test.js holds them equal). */
export const PIECE_HEADER = 'X-Ubh-Header'
export const LAKE_MIRROR_KEY = 'uct.lakeMirror'
export const LAKE_MIRROR_DEFAULT = false

/** `/.../v1/<series>/<s-SYMBOL>/<period>.ubh?c=&o=&n=` -> { series, enc, period, c, o, n }, or null (not a piece url). */
const PIECE_RE = /\/v1\/(1|5|15|30|60|60e)\/(s-(?:[A-Z0-9]|_[0-9A-F]{2}){1,64})\/(\d{4}(?:-(?:0[1-9]|1[0-2])|Q[1-4])?)\.ubh\?c=(\d{1,15})&o=(\d{1,15})&n=(\d{1,15})$/
export function pieceAskOf(url) {
  const m = PIECE_RE.exec(String(url || ''))
  if (!m) return null
  const [, series, enc, period] = m
  if (series === '1' ? !/-/.test(period) : series === '5' ? !/Q/.test(period) : period.length !== 4) return null
  return { series, enc, period, c: Number(m[4]), o: Number(m[5]), n: Number(m[6]) }
}

/** Is the mirror asked on this page? The member's key ('1' on, '0' off, else the default) and the shell's capability. */
export function lakeMirrorOn({ read = null, has = hasDesktopFeature, dflt = LAKE_MIRROR_DEFAULT } = {}) {
  let v = null
  try { v = read ? read(LAKE_MIRROR_KEY) : (globalThis.localStorage?.getItem(LAKE_MIRROR_KEY) ?? null) } catch { v = null }
  const on = v === '1' ? true : v === '0' ? false : dflt === true
  if (!on) return false
  try { return has('lake-mirror') === true } catch { return false }
}

const abortOf = (signal) => signal.reason ?? new DOMException('The load was aborted', 'AbortError')

/**
 * The mirror-first fetch. `ask`: the shell (lib/desktopBridge getDesktopLakePiece); `doFetch`: the network. `stats`
 * counts where pieces came from (diagnostics: `local`, `network`, `refused`).
 */
export function createMirrorFetch({ ask = getDesktopLakePiece, doFetch = (...a) => fetch(...a), stats = { local: 0, network: 0, refused: 0 } } = {}) {
  const mirrorFetch = async (url, init) => {
    const q = pieceAskOf(url)
    if (!q) return doFetch(url, init)
    const signal = init?.signal
    if (signal?.aborted) throw abortOf(signal)
    let got = null
    try { got = await ask(q) } catch { got = null }
    if (signal?.aborted) throw abortOf(signal)
    if (got && typeof got.header === 'string' && got.body instanceof ArrayBuffer) {
      stats.local++
      return new Response(got.body, { status: 200, headers: { [PIECE_HEADER]: got.header, 'x-bars-edge': 'desktop-mirror' } })
    }
    stats.refused += got ? 1 : 0
    stats.network++
    return doFetch(url, init)
  }
  mirrorFetch.stats = stats
  return mirrorFetch
}
