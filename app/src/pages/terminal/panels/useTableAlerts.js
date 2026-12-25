// The member's standing screen alerts, for TABLE. A closed door (404: switched off) answers `available: false`, and a failed
// read is an error: neither is ever "you have no alert".
import useSWR from 'swr'

const URL = '/api/screener/spec-alerts'
async function read(url) {
  const r = await fetch(url, { credentials: 'include' })
  if (r.status === 404) return { available: false, alerts: [] }
  if (!r.ok) throw Object.assign(new Error(`screen alerts ${r.status}`), { status: r.status })
  const j = await r.json()
  return { available: true, alerts: Array.isArray(j?.alerts) ? j.alerts : [] }
}
async function send(url, body) {
  const r = await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  if (!r.ok) {
    let said = ''
    if (r.status === 400) { try { said = String((await r.json())?.detail || '') } catch { /* no sentence */ } }
    throw Object.assign(new Error(said), { said })
  }
}

export default function useTableAlerts(on) {
  const { data, error, mutate } = useSWR(on ? URL : null, read)
  /** Turn on for this table; an alert on an earlier version of it is turned off after, so a refusal loses nothing. */
  const turnOn = async ({ id, name, spec, was }) => {
    await send(URL, { name, spec, mode: 'both', saved_screen_id: id })
    if (was && !was.suspended) await send(`${URL}/${was.id}/suspend`)
    await mutate()
  }
  const resume = async (alertId) => { await send(`${URL}/${alertId}/resume`); await mutate() }
  const turnOff = async (alertId) => { await send(`${URL}/${alertId}/suspend`); await mutate() }
  return { available: !!data?.available, alerts: data?.alerts || [], loaded: !!data, error, retry: () => mutate(), turnOn, resume, turnOff }
}
