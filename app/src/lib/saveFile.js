// ONE way to save a file the site made (iOS app program PR-11). A browser and the desktop app take
// the anchor download they always did; the iOS app has no download manager (WKWebView ignores
// `download=`), so there the blob goes to the shell, which opens the share sheet ("Save to Files").
// ⛔ Every download in app/src goes through here: `saveFile.rail.test.js` fails on a new
// `download=` / `.download =` anywhere else (its allowlist may only shrink).
import { hasNativeCapability, saveFileNative } from './nativeBridge'
import { showAppToast, FAILED_TOAST } from './appToast'

/** The shell carries the file in memory as base64 and refuses past 20 MB (uct-ios bridge, 
 *  saveFile): the site refuses first, in words. */
export const NATIVE_MAX_BYTES = 20 * 1024 * 1024
export const COULD_NOT_SAVE = 'Could not save the file. Try again.'
export const TOO_BIG = 'This file is too large to save in the app. Open UCT in Safari to download it.'

const CHUNK = 0x8000

/** Blob -> base64 without one giant string argument (String.fromCharCode(...bytes) overflows the stack). */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

/** A `data:` URL (canvas.toDataURL, ECharts getDataURL, captured chart PNGs) as a Blob, decoded here so no fetch is involved. */
export function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(String(dataUrl || ''))
  if (!m) throw new Error('Not a data URL')
  const mime = m[1] || 'application/octet-stream'
  if (!m[2]) return new Blob([decodeURIComponent(m[3])], { type: mime })
  const bin = atob(m[3])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

/** The anchor download every browser (and the desktop app) understands. */
export function anchorDownload(blobOrUrl, filename) {
  const isBlob = typeof blobOrUrl !== 'string'
  const url = isBlob ? URL.createObjectURL(blobOrUrl) : blobOrUrl
  const a = document.createElement('a')
  a.href = url
  a.download = filename || ''
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Give the click a tick to reach the download manager before the object URL goes.
  if (isBlob) setTimeout(() => URL.revokeObjectURL(url), 0)
}

/**
 * Save `blob` as `filename`. Resolves 'native' (the app's share sheet took it) or 'download'.
 * Rejects with TOO_BIG in the app past NATIVE_MAX_BYTES (nothing is saved; show the message).
 */
export async function saveFile(blob, filename) {
  if (hasNativeCapability('saveFile')) {
    if (blob.size > NATIVE_MAX_BYTES) throw new Error(TOO_BIG)
    const base64 = await blobToBase64(blob)
    const ok = await saveFileNative({ name: filename, mime: blob.type || 'application/octet-stream', base64 })
    if (ok) return 'native'
    // the shell declared the capability and then failed: the anchor is still better than nothing
  }
  anchorDownload(blob, filename)
  return 'download'
}

/** A URL the site serves (same origin): fetched to a blob in the app, a plain anchor elsewhere. */
export async function saveUrl(url, filename) {
  if (hasNativeCapability('saveFile')) {
    const r = await fetch(url, { credentials: 'include' })
    if (!r.ok) throw new Error(`Could not download the file (${r.status}).`)
    return saveFile(await r.blob(), filename)
  }
  anchorDownload(url, filename)
  return 'download'
}

/** saveFile for callers with nowhere to show an error: the sentence goes to the page's toast (lib/appToast.js), never
 *  a native alert() (the app shells forbid it) and never the caught exception's own text. */
export function saveFileOrSay(blob, filename) {
  return saveFile(blob, filename).catch((e) => {
    // too large is the app's own limit, said in the sentence; anything else is a failure worth a report
    if (e?.message === TOO_BIG) showAppToast(TOO_BIG)
    else showAppToast(COULD_NOT_SAVE, 'error', FAILED_TOAST)
    return 'refused'
  })
}
