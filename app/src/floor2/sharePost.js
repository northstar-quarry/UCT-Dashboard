// Share a Floor post (QA pass 1, 2026-12-20). The feed card's and the post page's Share buttons did nothing: the
// card's only stopped the click, the page's had no handler. Now: the phone app's share sheet (lib/nativeBridge.js
// `share`), else the browser's (navigator.share), else the link is copied. The link is the post's own address door,
// `/community?thread=<id>` (Floor2.jsx THREAD_PARAM), on this site only.
import { share as nativeShare } from '../lib/nativeBridge'

export function postUrl(id, origin = window.location.origin) {
  return `${origin}/community?thread=${encodeURIComponent(String(id))}`
}

/** 'shared' | 'copied' | 'cancelled' | 'failed'. Never throws. */
export async function sharePost(post) {
  const url = postUrl(post.id)
  const data = { title: post.title || 'A post on The Floor', text: post.title || '', url }
  try {
    if (await nativeShare(data)) return 'shared'
  } catch { /* fall through to the web paths */ }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share(data)
      return 'shared'
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled'
    }
  }
  try {
    await navigator.clipboard.writeText(url)
    return 'copied'
  } catch {
    return 'failed'
  }
}
