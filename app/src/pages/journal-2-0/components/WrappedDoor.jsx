/**
 * P2 Tier 3, Task 8 — the Report page's door to "Your <year> in trading" (ruling R-T3-V6): one link to the latest year there
 * is, and beside it, when there are more, a list of the earlier ones.
 *
 *   - the current ET year, from December 1 ET (`currentYearOpen`, whose date is the server's
 *     `wrapped.OPENS_ON`);
 *   - earlier years, fed by `GET /api/j2/wrapped/years` for the account the report is showing, because the Report page holds
 *     no trade list by default.
 *
 * Each one carries the account the report is showing (ruling R-T3-T8-R2), so the page reads the same scope the list came from.
 *
 * Only while `tier3Enabled()`: with the switch off it renders nothing and fetches nothing. It links
 * to the page and never imports it, so the report pays only for this door.
 */
import { Link, useNavigate } from 'react-router-dom'
import useSWR from 'swr'
import MenuButton from '../board/MenuButton'
import { tier3Enabled } from '../lib/tier3Flag'
import { WRAPPED_YEARS_API, currentYearOpen, wrappedHref } from '../lib/wrappedLink'
import p from './analytics/parts.module.css'
import styles from './WrappedDoor.module.css'

const getJson = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})

export default function WrappedDoor({ accountId }) {
  const on = tier3Enabled()
  const go = useNavigate()
  const key = on ? `${WRAPPED_YEARS_API}${accountId ? `?account_id=${encodeURIComponent(accountId)}` : ''}` : null
  const { data } = useSWR(key, getJson, { revalidateOnFocus: false, shouldRetryOnError: false })
  if (!on) return null

  const cur = currentYearOpen()
  const earlier = (Array.isArray(data?.years) ? data.years : []).filter((y) => y < cur.year)
  const [latest, ...others] = cur.open ? [cur.year, ...earlier] : earlier
  if (!latest) return null

  return (
    <nav className={styles.door} data-list={others.length > 0 || undefined} aria-label="Your trading year" data-testid="wrapped-door">
      <Link className={p.quiet} to={wrappedHref(latest, accountId)}>{`Your ${latest} in trading`}</Link>
      <MenuButton
        label="Earlier years" title="Earlier years" className={p.icon} icon="chevronDown" size={12} testId="wrapped-years"
        items={others.map((y) => ({ label: String(y), name: `Your ${y} in trading`, icon: 'calendar', run: () => go(wrappedHref(y, accountId)) }))}
      />
    </nav>
  )
}
