import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckGrid, CheckRow, Note, SetRow, SoftCheck } from '../../pages/settings/SettingsKit'
import { getPushPermission, getPushToken, haptic, onPushToken, registerPush, requestPushPermission } from '../../lib/nativeBridge'
import { nativeDeviceWords } from '../../lib/nativeDeviceWords'

// ── iOS app PR-9 — "Notifications on this iPhone" ("on this phone" in the Android app) ──────────
// The phone app's half of Settings → push. WKWebView has no Web Push, so inside the app this row
// replaces PushNotificationsRow's browser toggle (PushNotificationsRow picks it by CAPABILITY,
// `native-push`). Server: /api/app/push/* (api/routers/app_push.py), dark until APP_PUSH_ENABLED:
// /available answers {available:false} and this row renders nothing (a free member: nothing either).
//
// ⛔ iOS permission is asked ONLY inside the click handler below, never on mount.
// Words for the device come from lib/nativeDeviceWords.js (iPhone / phone); behaviour never branches on platform.

const TOKEN_WAIT_MS = 10000

async function getJson(url) {
  try {
    const r = await fetch(url, { credentials: 'same-origin' })
    return r.ok ? await r.json() : null
  } catch {
    return null
  }
}

async function send(url, method, body) {
  try {
    const r = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return r.ok ? await r.json().catch(() => ({})) : null
  } catch {
    return null
  }
}

/** The shell's registration once Apple has answered (value non-empty), or null after the wait. */
async function waitForToken(ms = TOKEN_WAIT_MS) {
  const first = await getPushToken()
  if (first?.value) return first
  return new Promise((resolve) => {
    let off = () => {}
    const t = setTimeout(() => { off(); resolve(null) }, ms)
    off = onPushToken(async () => {
      const got = await getPushToken()
      if (got?.value) { clearTimeout(t); off(); resolve(got) }
    })
  })
}

/**
 * May this app turn notifications on from here? Push is live on the server (`/available`, then `/config`) and the
 * system has not been asked yet (`prompt`). The first-run cards ask this before they offer the button (lane R2,
 * components/mobile/AppOnboarding.jsx), so the system prompt only ever follows the card that explains it.
 */
export async function appPushOffer() {
  const avail = await getJson('/api/app/push/available')
  if (!avail || !avail.available) return { offer: false }
  const cfg = await getJson('/api/app/push/config')
  if (!cfg || !cfg.configured) return { offer: false }
  const permission = await getPushPermission()
  return { offer: permission?.receive === 'prompt', permission: permission?.receive ?? null }
}

/**
 * The ONE "turn notifications on" flow (this row's toggle and the first-run card): the system prompt, then
 * registration, then the device saved on the server. Resolves { state: 'on' | 'denied' | 'dismissed' | 'failed',
 * text, tok } -- `text` is what to tell the member when it did not turn on.
 */
export async function enableAppPush(words = nativeDeviceWords()) {
  const asked = await requestPushPermission()
  const state = asked?.receive ?? null
  if (state !== 'granted') {
    return state === 'denied'
      ? { state: 'denied', text: words.notificationsOff }
      : { state: 'dismissed', text: 'Notifications stay off until you allow them.' }
  }
  await registerPush()
  const tok = await waitForToken()
  if (!tok) return { state: 'failed', text: `This ${words.device} did not get a notification address from ${words.pushSource}. Try again in a minute.` }
  const ok = await send('/api/app/push/register', 'POST', tok)
  if (!ok) return { state: 'failed', text: `Could not save this ${words.device}. Try again.` }
  haptic('success')
  return { state: 'on', text: '', tok }
}

export default function AppPushRow() {
  const [config, setConfig] = useState(undefined)   // undefined = loading, null = unavailable
  const [prefs, setPrefs] = useState(null)
  const [perm, setPerm] = useState(null)             // 'granted' | 'denied' | 'prompt' | ...
  const [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState({ tone: 'neutral', text: '' })
  const tokenRef = useRef(null)

  useEffect(() => {
    let live = true
    ;(async () => {
      // QA pass 3 follow-up: ask /available first (always 200). /config's dark answer is a 404, the
      // shells' native "do not ask" signal, so asking it here logged a failed request on every visit.
      const avail = await getJson('/api/app/push/available')
      if (!live) return
      if (!avail || !avail.available) { setConfig(null); return }
      const cfg = await getJson('/api/app/push/config')
      if (!live) return
      setConfig(cfg && cfg.configured ? cfg : null)
      if (!cfg || !cfg.configured) return
      const [p, permission, tok] = await Promise.all([getJson('/api/app/push/prefs'), getPushPermission(), getPushToken()])
      if (!live) return
      setPrefs(p)
      setPerm(permission?.receive ?? null)
      tokenRef.current = tok?.value ? tok : null
      setOn(permission?.receive === 'granted' && !!tok?.value && (cfg.devices || []).length > 0)
    })()
    return () => { live = false }
  }, [])

  const savePrefs = useCallback(async (patch) => {
    const before = prefs
    setPrefs((p) => ({ ...p, ...patch, categories: { ...(p?.categories || {}), ...(patch.categories || {}) },
      quiet_hours: { ...(p?.quiet_hours || {}), ...(patch.quiet_hours || {}) } }))
    const saved = await send('/api/app/push/prefs', 'PUT', patch)
    if (saved) setPrefs((p) => ({ ...p, ...saved }))
    else { setPrefs(before); setMsg({ tone: 'bad', text: 'Could not save that. Try again.' }) }
  }, [prefs])

  if (!config) return null

  const words = nativeDeviceWords()

  const turnOn = async () => {
    const res = await enableAppPush(words)
    setPerm(res.state === 'on' ? 'granted' : res.state === 'denied' ? 'denied' : res.state === 'dismissed' ? 'prompt' : 'granted')
    // a refusal is shown once, in the row's hint (perm === 'denied'); a dismissed prompt or a failure says so here
    if (res.state === 'dismissed') { setMsg({ tone: 'neutral', text: res.text }); return }
    if (res.state === 'failed') { setMsg({ tone: 'bad', text: res.text }); return }
    if (res.state !== 'on') return
    tokenRef.current = res.tok
    setOn(true)
  }

  const turnOff = async () => {
    const tok = tokenRef.current || await getPushToken()
    if (tok?.value) await send('/api/app/push/unregister', 'POST', { token: tok.value })
    setOn(false)
  }

  const onToggle = async () => {
    if (busy) return
    setBusy(true)
    setMsg({ tone: 'neutral', text: '' })
    try { await (on ? turnOff() : turnOn()) } finally { setBusy(false) }
  }

  const sendTest = async () => {
    const ok = await send('/api/app/push/test', 'POST')
    setMsg(ok ? { tone: 'good', text: 'Test sent. It should arrive in a few seconds.' }
      : { tone: 'bad', text: 'Could not send a test. Try again.' })
  }

  const available = prefs?.available || []
  const cats = prefs?.categories || {}
  const quiet = prefs?.quiet_hours || {}

  return (
    <div data-testid="app-push-row">
      <CheckRow
        checked={on}
        onChange={onToggle}
        busy={busy}
        label={`Notifications on this ${words.device}`}
        hint={perm === 'denied' && !on
          ? words.notificationsOff
          : `Alerts arrive on this ${words.device} even when UCT is closed. Choose which kinds below.`}
      />
      {on && prefs && (
        <>
          <SetRow label="What to send" testId="app-push-categories">
            <CheckGrid cols={2}>
              {available.map((c) => (
                <SoftCheck key={c.id} checked={!!cats[c.id]} label={c.label}
                  onChange={() => savePrefs({ categories: { [c.id]: !cats[c.id] } })} />
              ))}
            </CheckGrid>
          </SetRow>
          {words.focus && (
            <CheckRow
              checked={prefs.time_sensitive !== false}
              onChange={() => savePrefs({ time_sensitive: prefs.time_sensitive === false })}
              label="Price and scan alerts break through Focus"
              hint="Marks them Time Sensitive, so they arrive during a Focus mode that allows it."
              testId="app-push-time-sensitive"
            />
          )}
          <CheckRow
            checked={!!quiet.enabled}
            onChange={() => savePrefs({ quiet_hours: { enabled: !quiet.enabled } })}
            label="Quiet hours"
            hint="Holds everything except account security alerts during these hours."
            testId="app-push-quiet"
          >
            {quiet.enabled && (
              <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <input type="time" aria-label="Quiet hours start" value={quiet.start || '22:00'}
                  onChange={(e) => savePrefs({ quiet_hours: { start: e.target.value } })} />
                <span>to</span>
                <input type="time" aria-label="Quiet hours end" value={quiet.end || '07:00'}
                  onChange={(e) => savePrefs({ quiet_hours: { end: e.target.value } })} />
              </span>
            )}
          </CheckRow>
          <SetRow label="Test" hint="Sends one notification to every device you have turned on.">
            <button type="button" onClick={sendTest} data-testid="app-push-test">Send a test</button>
          </SetRow>
        </>
      )}
      <Note tone={msg.tone}>{msg.text}</Note>
    </div>
  )
}
