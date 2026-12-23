// app/src/pages/today/NewsWidget.jsx — Today's "Market news" card (Lane AL, top-tier audit round 3, #10).
//
// The top market headlines, newest first, each opening its story the app's way (lib/openExternal: the system browser
// sheet inside the phone apps, a new tab elsewhere). The same read as the news tile, the terminal's news panel and
// My Stocks (`/api/news`, cached server-side and warmed on boot), one-shot like Today's other reads (no poll of its
// own: it revalidates on focus and on Today's pull to refresh), so it adds no server work and no polling site.
//
// Times are the market's: a story from the last hour says "12m ago" (lib/presentation/relativeTime), one from earlier
// today "9:32 AM ET", an older one "Dec 22, 4:05 PM ET" (lib/presentation/marketTime). The feed writes an ET wall
// clock with no zone ("2026-12-22 14:31:00"); `etWallToIso` reads it with that day's New York offset.
import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import useSWR from 'swr'
import jsonFetcher from '../../utils/jsonFetcher'
import ErrorState from '../../components/ErrorState'
import { openExternal } from '../../lib/openExternal'
import { relativeTime } from '../../lib/presentation/relativeTime'
import { etDayKey, etTime, etDateTime } from '../../lib/presentation/marketTime'
import { etWallToIso } from '../terminal/panels/marketRead'
import { NEWS_URL } from './todayLayout'
import styles from './Today.module.css'

export { NEWS_URL }
export const NEWS_ROWS = 5

/** The stories Today shows: real headlines with a link, newest first, at most `n`. Pure. */
export function topStories(items, n = NEWS_ROWS) {
  if (!Array.isArray(items)) return []
  const rows = items
    .filter((it) => it && !it.error && typeof it.headline === 'string' && it.headline.trim() && /^https?:\/\//.test(it.url || ''))
    .map((it) => ({ ...it, at: etWallToIso(it.time) || null }))
  const seen = new Set()
  const out = []
  for (const it of rows.sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0))) {
    const k = it.url
    if (seen.has(k)) continue
    seen.add(k)
    out.push(it)
    if (out.length >= n) break
  }
  return out
}

/** When a story ran, in the market's time: "12m ago" within the hour, "9:32 AM ET" today, else "Dec 22, 4:05 PM ET". */
export function storyWhen(iso, now = new Date()) {
  const ms = Date.parse(iso || '')
  if (!Number.isFinite(ms)) return ''
  if (now.getTime() - ms < 60 * 60 * 1000) return relativeTime(ms, now.getTime())
  return etDayKey(ms) === etDayKey(now) ? etTime(ms) : etDateTime(ms, { now })
}

export default function NewsWidget() {
  const { data, error, mutate } = useSWR(NEWS_URL, jsonFetcher, { revalidateOnFocus: true })
  const stories = useMemo(() => topStories(data), [data])
  if (error && !data) {
    return <ErrorState compact testId="today-news-error" message="The news could not be read right now." onRetry={() => mutate()} />
  }
  // The card holds about what it will draw (five two-line rows), so the answer moves nothing below it.
  if (!data) return <div className={`${styles.skeleton} ${styles.skeletonNews}`} aria-busy="true" />
  if (!stories.length) return <p className={styles.muted}>No market news right now.</p>
  const now = new Date()
  return (
    <ul className={styles.list} data-today-news="">
      {stories.map((it) => {
        const when = storyWhen(it.at, now)
        const tickers = (Array.isArray(it.tickers) ? it.tickers : []).map((t) => String(t || '').toUpperCase()).filter(Boolean).slice(0, 2)
        return (
          <li key={it.url} className={styles.newsRow}>
            <a className={styles.newsLink} href={it.url} target="_blank" rel="noopener noreferrer"
              onClick={(e) => { e.preventDefault(); openExternal(it.url) }}>
              <span className={styles.newsHead}>{it.headline.trim()}</span>
              <span className={styles.rowSub}>{[it.source, when].filter(Boolean).join(' · ')}</span>
            </a>
            {tickers.length > 0 && (
              <span className={styles.newsSyms}>
                {tickers.map((s) => <Link key={s} to={`/charts?sym=${encodeURIComponent(s)}`} className={styles.chip}>{s}</Link>)}
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}
