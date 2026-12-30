// The member's profile photo, read ONE way for every Settings surface. The overview card used `user.avatar_url`, which
// the auth payload does not carry, so it always fell back to initials while the Account page showed the photo: two
// surfaces, two answers. Both read this hook now.
//
// The photo lives at /api/auth/avatar/{id}; with no upload that route answers a transparent placeholder (not webp),
// so the content type is what says "there is a photo". A change in one place (upload / remove) is broadcast on
// `window` so the other surface on screen follows without a refetch race.
import { useCallback, useEffect, useState } from 'react'

const EVENT = 'uct:avatar-changed'
const cache = new Map() // userId -> url | null (once known)

/**
 * Up to two initials: the first LETTER (or digit) of each of the first two words that have one.
 *
 * ⛔ 2026-12-29 (phone UX audit #16): it took each word's first CHARACTER, so "Smoke (automated)" was "S(". A word's
 * punctuation is skipped ("SA"), and a word with no letter at all gives nothing. Letters of every script count
 * (\p{L}), read as whole characters: a letter keeps the marks written on it (Devanagari, a decomposed accent), and one
 * outside the basic plane is not cut in half.
 */
export function initialsOf(name) {
  const firsts = String(name || '').trim().split(/[\s@._-]+/)
    .map((w) => w.match(/[\p{L}\p{N}]\p{M}*/u)?.[0])
    .filter(Boolean).slice(0, 2)
  return firsts.map((c) => c.toUpperCase()).join('') || '?'
}

export function announceAvatar(userId, url) {
  cache.set(userId, url)
  try { window.dispatchEvent(new CustomEvent(EVENT, { detail: { userId, url } })) } catch { /* no window */ }
}

export function useAvatarUrl(userId) {
  const [url, setUrl] = useState(() => (userId && cache.has(userId) ? cache.get(userId) : null))

  useEffect(() => {
    if (!userId) return undefined
    let live = true
    if (!cache.has(userId)) {
      fetch(`/api/auth/avatar/${userId}`)
        .then((r) => {
          const has = r.ok && (r.headers.get('content-type') || '').includes('webp')
          const next = has ? `/api/auth/avatar/${userId}?t=${Date.now()}` : null
          cache.set(userId, next)
          if (live) setUrl(next)
        })
        .catch(() => {})
    }
    const on = (e) => { if (e.detail?.userId === userId) setUrl(e.detail.url) }
    window.addEventListener(EVENT, on)
    return () => { live = false; window.removeEventListener(EVENT, on) }
  }, [userId])

  const set = useCallback((next) => announceAvatar(userId, next), [userId])
  return [url, set]
}
