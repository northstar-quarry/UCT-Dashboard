// Quiet hours (Settings > Notifications, owner's pick B, 2026-12-06). A daily US/Eastern window, off by default,
// in which push and email are held back. Alerts still run, land in the bell and still go to webhooks.
// Server: PUT /api/alerts/routing/quiet {start,end} (minutes after midnight ET; both null = off). Renders nothing
// while the routing surface is dark, like RoutingRow beside it.
import { useEffect, useState } from 'react'
import { CheckRow, Note } from '../../pages/settings/SettingsKit'
import kit from '../../pages/settings/SettingsKit.module.css'

export const DEFAULT_QUIET = { start: 20 * 60, end: 7 * 60 }
export const toHHMM = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export const toMinutes = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + (m || 0) }

async function call(fetcher, method, url, body) {
  const init = { method, credentials: 'include' }
  if (body !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(body) }
  const r = await fetcher(url, init)
  let json = null
  try { json = await r.json() } catch { /* empty */ }
  if (!r.ok) throw new Error(json?.detail ? String(json.detail) : `Request failed (${r.status})`)
  return json
}

export default function QuietHoursRow({ fetcher = fetch }) {
  const [rule, setRule] = useState(null)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    let live = true
    call(fetcher, 'GET', '/api/alerts/routing').then((r) => { if (live) setRule(r) }).catch(() => {})
    return () => { live = false }
  }, [fetcher])
  if (!rule) return null

  const on = rule.quiet_start != null && rule.quiet_end != null
  const save = async (start, end) => {
    setMsg('')
    try { setRule(await call(fetcher, 'PUT', '/api/alerts/routing/quiet', { start, end })) } catch (e) { setMsg(e.message) }
  }
  return (
    <div data-testid="quiet-hours-row">
      <CheckRow
        checked={on}
        onChange={(next) => (next ? save(DEFAULT_QUIET.start, DEFAULT_QUIET.end) : save(null, null))}
        label="Quiet hours"
        hint={on
          ? `${rule.quiet_now ? 'Quiet now. ' : ''}No push or email between these times. Alerts still run, show in your bell and go to webhooks.`
          : 'Hold back push and email overnight. Alerts still run and show in your bell.'}
      >
        {on && (
          <span className={kit.inline}>
            <input type="time" aria-label="Quiet from" value={toHHMM(rule.quiet_start)}
              onChange={(e) => e.target.value && save(toMinutes(e.target.value), rule.quiet_end)} />
            <span className={kit.inlineWord}>to</span>
            <input type="time" aria-label="Quiet until" value={toHHMM(rule.quiet_end)}
              onChange={(e) => e.target.value && save(rule.quiet_start, toMinutes(e.target.value))} />
            <span className={kit.inlineWord}>ET</span>
          </span>
        )}
      </CheckRow>
      <Note tone="bad">{msg}</Note>
    </div>
  )
}
