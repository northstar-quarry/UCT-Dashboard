import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { isMacPlatform } from './journal-2-0/lib/platform'
import {
  feedbackMenuMounted, openFeedback, registerHelpHost, registerShortcutsHost,
} from '../components/feedbackDoor'
import { useAuth } from '../context/AuthContext'
import usePreferences from '../hooks/usePreferences'
import { beginPrefsOp, prefsUser } from '../lib/prefsSession'
import TileCard, { TileCardSkin } from '../components/TileCard'
import ChoiceMenu from '../components/chart/ChoiceMenu'
import { SetRow, CheckRow, SoftCheck, CheckGrid, SetGroup, Note } from './settings/SettingsKit'
import AppVersion from './settings/AppVersion'
import { useAvatarUrl, initialsOf } from './settings/useAvatar'
import JoystickSettingsCard from './settings/JoystickSettingsCard'
// TERM-078: member-visible AI meters (read-only; GET /api/ai-search/meters).
import AiMetersCard from './settings/AiMetersCard'
import AiConsentCard from './settings/AiConsentCard'
import PlacesCard from './settings/PlacesCard'
import DeviceSyncCard from './settings/DeviceSyncCard'
import FasterChartsCard from './settings/FasterChartsCard'
import AppLockCard from './settings/AppLockCard'
import PlanAccess, { planAccessState } from './settings/PlanAccess'
import ColorPicker from '../components/chart/ColorPicker'
// The plain default values only: the merge and the indicator keeper need the chart engine, so the Charts section
// loads them when it opens (`settings/chartSettingsKit.js`, Lane E2 2026-12-23: /settings was over its phone budget).
import { CHART_DEFAULTS, PRESETS } from '../components/chart/chartDefaultValues'
import { useChartSettingsKit, loadChartSettingsKit } from './settings/chartSettingsKit'
import ErrorState from '../components/ErrorState'
import { averageSlotView, writeAverageSlot } from '../components/chart/maAdoption'
import { MA_TYPES } from '../components/chart/movingAverages'
import useTagColors from '../hooks/useTagColors'
import VoiceMemoryPanel from '../components/voice/VoiceMemoryPanel'
import VoiceDocumentsPanel from '../components/voice/VoiceDocumentsPanel'
import VoiceInsightsPanel from '../components/voice/VoiceInsightsPanel'
import { useOrbHidden, setOrbHidden } from '../components/voice/orbVisibility'
import BrokerConnectionsCard from './journal-2-0/components/BrokerConnectionsCard'
import BrowserCaptureCard from './journal-2-0/components/BrowserCaptureCard'
import PersonalApiCard from './journal-2-0/components/PersonalApiCard'
import JournalStylesCard from './journal-2-0/components/JournalStylesCard'
import InboundEmailCard from './journal-2-0/components/InboundEmailCard'
// Wave 8 seam S8-5: the sharing card (lane 8B builds it) -- renders null while both
// sharing gates are dark (ruling D-B9). Rail: Settings.sharingCard.test.js.
import SharingCard from './journal-2-0/components/SharingCard'
import ConnectedAppsCard from './journal-2-0/components/connectors/ConnectedAppsCard'
import IndicatorAlertManager from '../components/chart/IndicatorAlertManager'
import FilingWatchesPanel from '../components/settings/FilingWatchesPanel'
import PushNotificationsRow from '../components/settings/PushNotificationsRow'
import NotificationKindsCard from '../components/settings/NotificationKindsCard'
import BlockedMembersRow from '../components/settings/BlockedMembersRow'
import StudySettingsCard from '../components/settings/StudySettingsCard'
import IndicatorMemoryCard from '../components/settings/IndicatorMemoryCard'
import AlertRoutingPanel from '../components/settings/AlertRoutingPanel'
import StandingAlertsPanel from '../components/settings/StandingAlertsPanel'
import ListAlertsPanel from '../components/settings/ListAlertsPanel'
import AppThemePicker from '../components/AppThemePicker'
import { useVoice } from '../context/VoiceContext'
import { formatETDate } from '../utils/timeAgo'
import UIcon from '../components/ui/UIcon'
import { fetchDeletionStatus, scheduledCopy } from '../lib/accountDeletion'
import SettingsHome from './settings/SettingsHome'
import SoundPicker from './settings/SoundPicker'
import ChartPreview from './settings/ChartPreview'
import { useSaveToast, SaveToast } from './settings/SaveToast'
import { readPoints, addPoint } from './settings/restorePoints'
import { changedSettings } from './settings/changedFromDefault'
import { readOverrides } from '../lib/readShortcutOverrides'
import { homeStatus, needsYou } from './settings/homeStatus'
import { resolveSection } from './settings/sectionRoute'
import styles from './Settings.module.css'
import { parseServerTime } from '../lib/serverTime'
import { useBillingMode } from '../lib/billingMode'
import { hasNativeCapability, isMobileApp } from '../lib/nativeBridge'
import { useIsPhone } from '../hooks/useBreakpoint'
import Input from '../components/ui/Input'
import Select from '../components/ui/Select'
import Checkbox from '../components/ui/Checkbox'
import Textarea from '../components/ui/Textarea'
import Radio from '../components/ui/Radio'
import { saveFile, saveFileOrSay } from '../lib/saveFile'

// Memoized {__html} object — the TOTP screen re-renders on every keystroke of
// the 6-digit code, and React 19 diffs dangerouslySetInnerHTML by OBJECT
// identity, so an inline literal re-parses the QR SVG per keypress.
function TotpQr({ svg }) {
  const html = useMemo(() => ({ __html: svg }), [svg])
  return <div className={styles.totpQrBox} dangerouslySetInnerHTML={html} />
}

const DIGEST_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily, 5 PM' },
  { value: 'weekly', label: 'Fridays, 5 PM' },
]

const TF_OPTIONS = [
  { value: '5', label: '5 min' },
  { value: '30', label: '30 min' },
  { value: '60', label: '1 hr' },
  { value: 'D', label: 'Daily' },
  { value: 'W', label: 'Weekly' },
]

// App theme is chosen via <AppThemePicker> (components/AppThemePicker.jsx): the two
// always-present base themes (OLED Black, default / Light) plus the "UCT App Themes"
// catalog, whose values look like 'uct:slate'. The retired Midnight / Dim / System
// options resolve to OLED at apply-time (see Layout.jsx). OLED is the new-user
// default (hooks/usePreferences DEFAULTS.theme = 'oled').

// ── Helpers ──
// The server sends SQLite UTC stamps with no zone ("2026-12-09 23:09:28"). `new Date()` reads those as the BROWSER's
// local time, so an evening sign-up showed tomorrow's date in ET. A bare date ("2026-12-09") has the opposite trap
// (read as UTC midnight, shown as the day before in ET), so it is formatted as the calendar date it is.
// The stamp reader is lib/serverTime.js (Support reads ticket times through it too); re-exported for this page's tests.
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/
export { parseServerTime }
export function formatDate(dateStr) {
  if (!dateStr) return '—'
  if (typeof dateStr === 'string' && BARE_DATE.test(dateStr.trim())) {
    const d = new Date(dateStr.trim() + 'T12:00:00Z')
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
  }
  const d = parseServerTime(dateStr)
  return Number.isNaN(d.getTime()) ? '—' : (formatETDate(d.getTime()) || '—')
}

function daysUntil(dateStr) {
  if (!dateStr) return null
  const d = parseServerTime(dateStr)
  if (isNaN(d.getTime())) return null
  const diff = Math.ceil((d.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
  return diff
}

function memberDuration(dateStr) {
  if (!dateStr) return '—'
  const d = parseServerTime(dateStr)
  if (isNaN(d.getTime())) return '—'
  const now = Date.now()
  const diffMs = now - d.getTime()
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  if (days < 1) return 'Today'
  if (days < 30) return `${days} day${days !== 1 ? 's' : ''}`
  const months = Math.floor(days / 30)
  if (months < 12) return `${months} month${months !== 1 ? 's' : ''}`
  const years = Math.floor(months / 12)
  const rem = months % 12
  return rem > 0 ? `${years}y ${rem}mo` : `${years} year${years !== 1 ? 's' : ''}`
}

// ── Avatar Upload ──
// The photo is the button: click it (or its "Change photo" text) to pick a file; a camera mark shows on hover. The
// URL comes from useAvatarUrl, the one reader the overview card shares, so a change shows on both at once.
function AvatarUpload({ user, children }) {
  const fileRef = useRef(null)
  const [avatarUrl, setAvatarUrl] = useAvatarUrl(user?.id)
  const [uploading, setUploading] = useState(false)
  const [err, setErr] = useState('')

  const userId = user?.id
  const initials = initialsOf(user?.display_name || user?.full_name || user?.email)

  async function handleUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setErr('')
    // The server's own limit (api/routers/avatar.py MAX_SIZE, 2 MB), said before the upload instead of after it.
    if (file.size > 2 * 1024 * 1024) { setErr('That photo is over 2 MB. Pick a smaller one.'); if (fileRef.current) fileRef.current.value = ''; return }
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/auth/avatar', { method: 'POST', body: fd })
      if (res.ok) setAvatarUrl(`/api/auth/avatar/${userId}?t=${Date.now()}`)
      // (TERM-033) the upload has already failed and is said either way: an unreadable error body only loses its detail
      else setErr((await res.json().catch(() => ({})))?.detail || 'The photo did not upload. Try a JPG, PNG or WebP.')
    } catch { setErr('The photo did not upload. Check your connection and try again.') }
    finally { setUploading(false) }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function handleRemove() {
    await fetch('/api/auth/avatar', { method: 'DELETE' }).catch(() => {})
    setAvatarUrl(null)
  }

  return (
    <div className={styles.avatarSection}>
      <button
        type="button"
        className={`${styles.avatarCircle} ${uploading ? styles.avatarBusy : ''}`}
        onClick={() => fileRef.current?.click()}
        disabled={uploading}
        aria-label={avatarUrl ? 'Change profile photo' : 'Add a profile photo'}
        title={avatarUrl ? 'Change photo' : 'Add a photo'}
      >
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className={styles.avatarImg} />
        ) : (
          <span className={styles.avatarInitials} aria-hidden="true">{initials}</span>
        )}
        <span className={styles.avatarOverlay} aria-hidden="true">
          {uploading ? <span className={styles.btnSpinner} /> : <UIcon name="camera" size={18} gold={false} />}
        </span>
      </button>
      <Input
        ref={fileRef}
        type="file"
        aria-label="Upload a profile photo"
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        onChange={handleUpload}
      />
      {children}
      <div className={styles.avatarActions}>
        <button type="button" className={styles.avatarChangeBtn} onClick={() => fileRef.current?.click()} disabled={uploading}>
          {uploading ? 'Uploading…' : avatarUrl ? 'Change photo' : 'Add photo'}
        </button>
        {avatarUrl && !uploading && (
          <button type="button" className={styles.avatarRemoveBtn} onClick={handleRemove}>Remove photo</button>
        )}
        {err && <span className={styles.error} role="status">{err}</span>}
      </div>
    </div>
  )
}

// ── Compass Voice Picker (P3-A unification) ──
// Renders all 8 OpenAI Realtime voices with a Preview button that hits
// /api/voice/tts with a 10-second sample phrase so the user can hear each
// voice before committing.
const COMPASS_VOICES = [
  { id: 'alloy',   label: 'Alloy',   blurb: 'Sharp, neutral, professional.' },
  { id: 'ash',     label: 'Ash',     blurb: 'Calm, firm — head-trader presence.' },
  { id: 'ballad',  label: 'Ballad',  blurb: 'Warm, slightly storyteller.' },
  { id: 'coral',   label: 'Coral',   blurb: 'Conversational, approachable.' },
  { id: 'echo',    label: 'Echo',    blurb: 'Steady, measured cadence.' },
  { id: 'sage',    label: 'Sage',    blurb: 'Soft, thoughtful, deliberate.' },
  { id: 'shimmer', label: 'Shimmer', blurb: 'Bright, supportive, coach-like.' },
  { id: 'verse',   label: 'Verse',   blurb: 'Energetic, news-desk feel.' },
]

const COMPASS_VOICE_SAMPLE =
  "Hey — I'm Compass. Breadth score is sixty-five, regime is yellow, " +
  "and you're three trades into the week. Ask me anything."

function CompassVoicePicker({ value, onChange, enabled }) {
  const [previewing, setPreviewing] = useState(null)
  const audioRef = useRef(null)

  const stopPreview = () => {
    try {
      if (audioRef.current) {
        audioRef.current.pause()
        // removeAttribute, not src = '' — the empty string resolves against the
        // document URL and makes the browser load the page as media, firing a
        // bogus 'error'. Same trap as the shared voice element.
        audioRef.current.removeAttribute('src')
        audioRef.current.load()
      }
    } catch { /* ignore */ }
    setPreviewing(null)
  }

  // This preview uses a detached `new Audio()`, which the global voice Stop
  // cannot reach — so it must clean itself up when the user leaves Settings.
  useEffect(() => () => {
    try {
      if (audioRef.current) { audioRef.current.pause(); audioRef.current.removeAttribute('src') }
    } catch { /* ignore */ }
  }, [])

  const preview = async (voiceId) => {
    if (previewing === voiceId) {
      stopPreview()
      return
    }
    stopPreview()
    setPreviewing(voiceId)
    try {
      const r = await fetch('/api/voice/tts', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: COMPASS_VOICE_SAMPLE,
          voice: voiceId,
          speed: 1.0,
        }),
      })
      if (!r.ok) {
        setPreviewing(null)
        return
      }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      audioRef.current = audio
      audio.onended = () => setPreviewing(null)
      audio.onerror = () => setPreviewing(null)
      await audio.play()
    } catch {
      setPreviewing(null)
    }
  }

  // Stop on unmount
  useEffect(() => () => stopPreview(), [])

  // Owner's pick B (2026-12-06): voices are cards in a grid; ▶ plays a sample with a moving waveform.
  return (
    <div className={styles.voiceGrid}>
      {COMPASS_VOICES.map((v, vi) => {
        const selected = value === v.id
        const isPlaying = previewing === v.id
        return (
          <div
            key={v.id}
            className={`${styles.voiceCard} ${selected ? styles.voiceCardOn : ''} ${isPlaying ? styles.voiceCardPlaying : ''}`}
            data-disabled={String(!enabled)}
            onClick={() => enabled && onChange(v.id)}
          >
            <div className={styles.voiceCardTop}>
              {/* QA pass 3 follow-up: a 44 px hit box around the 22 px radio, drawn at 22 px (styles.hitBox) */}
              <label className={styles.hitBox} onClick={(e) => e.stopPropagation()}>
                <Radio
                  name="compass-voice"
                  aria-label={v.label}
                  checked={selected}
                  onChange={() => enabled && onChange(v.id)}
                  disabled={!enabled}
                  onClick={(e) => e.stopPropagation()}
                />
              </label>
              <span className={styles.voiceName}>{v.label}</span>
              <button
                type="button"
                className={styles.voicePlay}
                onClick={(e) => { e.stopPropagation(); preview(v.id) }}
                disabled={!enabled}
                title={isPlaying ? 'Stop preview' : 'Hear this voice'}
                aria-label={isPlaying ? `Stop ${v.label}` : `Hear ${v.label}`}
              >
                <UIcon name={isPlaying ? 'pause' : 'play'} size={11} gold={false} strokeWidth={2.2} />
              </button>
            </div>
            <div className={styles.voiceBlurb}>{v.blurb}</div>
            <div className={styles.voiceWave} aria-hidden="true">
              {Array.from({ length: 14 }, (_, k) => (
                <i key={k} style={{ '--h': `${6 + ((k * 7 + vi * 3) % 12)}px`, animationDelay: `${k * 0.05}s` }} />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── Voice Panel ──
// (TERM-033) A read that threw (network down, a body that is not JSON) is VOICE_FAILED, never null: null means the
// server answered "not on this plan", and a dropped connection must not tell a paying member to buy Pro.
const VOICE_FAILED = Object.freeze({ failed: true })
const voiceRead = (url) => fetch(url, { credentials: 'include' }).then(r => r.ok ? r.json() : null).catch(() => VOICE_FAILED)

// Compass's voice: three on/offs as soft-square rows, the voice cards, the speed, and this month's minutes.
function VoicePanel() {
  const [settings, setSettings] = useState(undefined) // undefined = loading, null = not on this plan
  const [usage, setUsage] = useState(null)
  const [savingMsg, setSavingMsg] = useState('')
  const speedSaveTimerRef = useRef(null)
  const { wakeEnabled, setWakeEnabled } = useVoice()
  const orbHidden = useOrbHidden()

  useEffect(() => {
    try {
      const persisted = localStorage.getItem('voice.wakeEnabled') === '1'
      if (persisted) setWakeEnabled(true)
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const debouncedSpeedSave = (newSpeed) => {
    if (speedSaveTimerRef.current) {
      clearTimeout(speedSaveTimerRef.current)
    }
    speedSaveTimerRef.current = setTimeout(() => {
      update({ speed: newSpeed })
    }, 400)
  }

  useEffect(() => {
    let cancelled = false
    Promise.all([
      voiceRead('/api/voice/settings'),
      voiceRead('/api/voice/usage'),
    ]).then(([s, u]) => {
      if (cancelled) return
      setSettings(s)
      setUsage(u)
    })
    return () => { cancelled = true }
  }, [])

  // Loading said "requires a paid plan" for a beat on every visit; a quiet line now, and the plan sentence only
  // when the server has actually answered no.
  if (settings === undefined) {
    return <TileCard icon="compass" title="Compass voice"><p className={styles.lede}>Loading your voice settings…</p></TileCard>
  }
  if (settings === VOICE_FAILED) {
    return <TileCard icon="compass" title="Compass voice"><p className={styles.lede}>Your voice settings did not load. Refresh the page to try again.</p></TileCard>
  }
  if (!settings) {
    return <TileCard icon="compass" title="Compass voice"><p className={styles.lede}>Compass voice comes with a Pro plan.</p></TileCard>
  }

  const update = async (patch) => {
    setSettings((cur) => ({ ...cur, ...patch }))
    setSavingMsg('')
    const r = await fetch('/api/voice/settings', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }).catch(() => VOICE_FAILED)          // (TERM-033) a failed save is said below, never taken for a saved one
    if (r?.ok) {
      const next = await r.json()
      setSettings(next)
      setSavingMsg('Saved')
      setTimeout(() => setSavingMsg(''), 1500)
    } else {
      setSavingMsg('That change did not save. Try again.')
    }
  }

  const usageFailed = usage === VOICE_FAILED
  const usedSec = usage?.mode_a_seconds ?? 0
  const capSec = usage?.cap_seconds ?? null
  const pct = capSec ? Math.min(100, Math.round((usedSec / capSec) * 100)) : 0

  return (
    <TileCard icon="compass" title="Compass voice">
      <CheckRow
        checked={!!settings.enabled}
        onChange={(on) => update({ enabled: on })}
        label="Compass voice and read-aloud"
        hint="Talk to Compass and have it read answers out loud."
      />
      {/* "Hide Compass" in the orb's ⋮ menu takes it off the screen; this is the only way back (owner 2026-12-13) */}
      <CheckRow
        checked={!orbHidden}
        onChange={(on) => setOrbHidden(!on)}
        label="Show the Compass button"
        hint="The Compass orb in the bottom-right corner. Kept on this device only."
      />
      <CheckRow
        checked={!!wakeEnabled}
        onChange={(on) => {
          setWakeEnabled(on)
          try { localStorage.setItem('voice.wakeEnabled', on ? '1' : '0') } catch {}
        }}
        label='Wake word: "Jarvis"'
        hint="Say it to start Compass hands-free. Kept on this device only."
      />
      <CheckRow
        checked={!!settings.proactive_speak}
        onChange={(on) => update({ proactive_speak: on })}
        label="Speak up on its own"
        hint="Compass says it out loud when the regime flips or a tilt rule trips."
      />

      <SetGroup label="Voice">
        <CompassVoicePicker
          value={settings.voice}
          onChange={(v) => update({ voice: v })}
          enabled={!!settings.enabled}
        />
      </SetGroup>

      <SetRow label="Speaking speed" hint="How fast Compass talks. 1.00× is normal.">
        <Input
          type="range"
          aria-label="Speech speed"
          className={styles.opacitySlider}
          min="0.5"
          max="2.0"
          step="0.05"
          value={settings.speed}
          onChange={(e) => {
            const newSpeed = parseFloat(e.target.value)
            // Update UI immediately (no PUT) so slider feels responsive
            setSettings((s) => ({ ...s, speed: newSpeed }))
            // Debounce the actual server save
            debouncedSpeedSave(newSpeed)
          }}
        />
        <span className={styles.sliderVal}>{Number(settings.speed).toFixed(2)}×</span>
      </SetRow>

      <SetRow label="Talk time this month" hint={usage?.uncapped ? 'No monthly limit on this account.' : 'Live conversations with Compass. Resets on the 1st.'}>
        {usageFailed ? (
          <span className={styles.voiceVal}>Did not load</span>
        ) : usage?.uncapped ? (
          <span className={styles.voiceVal}>{Math.round(usedSec / 60)} min</span>
        ) : (
          <>
            <div className={styles.voiceMeter} style={{ width: 180 }} role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Talk time used">
              <div className={`${styles.voiceMeterFill} ${pct >= 100 ? styles.voiceMeterFull : pct >= 80 ? styles.voiceMeterHigh : ''}`} style={{ width: `${pct}%` }} />
            </div>
            <span className={styles.voiceVal}>{Math.round(usedSec / 60)} / {Math.round((capSec || 0) / 60)} min</span>
          </>
        )}
      </SetRow>

      <SetGroup label="Ways to talk to Compass">
        <ul className={styles.waysList} style={{ paddingTop: 10 }}>
          <li><UIcon name="mic" size={14} gold={false} /><span><strong>Dictate</strong>Push to talk into any journal field: notes, thesis, recaps. Cleaned up as it types.</span></li>
          <li><UIcon name="compass" size={14} gold={false} /><span><strong>Assist and Talk</strong>A full conversation that already knows the trade, note or review on screen.</span></li>
          <li><UIcon name="sparkle" size={14} gold={false} /><span><strong>The orb</strong>Bottom right on every page. Tap it to ask from anywhere.</span></li>
          <li><UIcon name="bolt" size={14} gold={false} /><span><strong>Push-to-talk key</strong>Hold the shortcut for a quick question without leaving the keyboard.</span></li>
          <li><UIcon name="wave" size={14} gold={false} /><span><strong>Wake word</strong>Say "Jarvis" with the wake word on (above).</span></li>
          <li><UIcon name="volume" size={14} gold={false} /><span><strong>Read aloud</strong>The Morning Wire, UCT 20 picks, post-mortems and recaps, on request.</span></li>
        </ul>
      </SetGroup>

      <Note tone={savingMsg === 'Saved' ? 'good' : 'bad'}>{savingMsg}</Note>
    </TileCard>
  )
}

// ── Referral Section ──
// ─── Chart Settings Section ──────────────────────────────────────────────────

const CHART_TYPES = [
  { value: 'candles', label: 'Candles' },
  { value: 'hollow',  label: 'Hollow' },
  { value: 'bars',    label: 'Bars' },
  { value: 'line',    label: 'Line' },
  { value: 'area',    label: 'Area' },
]

const CROSSHAIR_STYLES = [
  { value: 0, label: 'Solid' },
  { value: 2, label: 'Dashed' },
  { value: 3, label: 'Dotted' },
]

const DRAWING_WIDTHS = [1, 2, 3]

function ChartSettingsSection({ prefs, setPref, kit }) {
  // Only ever rendered once the Charts section's kit is here (Settings gates the whole section on it).
  const { mergeChartSettings, keepIndicatorState } = kit
  const cs = useMemo(() => mergeChartSettings(prefs.chart_settings), [prefs.chart_settings, mergeChartSettings])
  const save = useCallback((next) => setPref('chart_settings', JSON.stringify({ ...next, preset: 'custom' })), [setPref])

  const update = useCallback((path, value) => {
    const next = { ...cs }
    const parts = path.split('.')
    if (parts.length === 3 && parts[0] === 'overlays') {
      // ⭐ Through the adopted instance when there is one (`maAdoption.js`).
      const [, idx, field] = parts
      Object.assign(next, writeAverageSlot(next, parseInt(idx, 10), field, value))
    } else if (parts.length === 3) {
      const [section, sub, key] = parts
      next[section] = { ...next[section], [sub]: { ...next[section][sub], [key]: value } }
    } else if (parts.length === 2) {
      const [section, key] = parts
      next[section] = { ...next[section], [key]: value }
    } else {
      next[path] = value
    }
    save(next)
  }, [cs, save])

  // ⭐ A default average is a `movingAverage` INSTANCE now (`maAdoption.js`), so
  // this editor reads and writes it through the adopted instance — the same
  // average the chart draws and the Indicators tab edits.
  const updateOverlay = useCallback((idx, field, value) => {
    const written = writeAverageSlot(cs, idx, field, value)
    if (written === cs) return
    save(written)
  }, [cs, save])

  const applyPreset = useCallback((key) => {
    const preset = PRESETS[key]
    // ⭐ A1.3 (D5, Q5): the look changes; the member's indicators are kept.
    if (preset) setPref('chart_settings', JSON.stringify(keepIndicatorState(preset.settings, mergeChartSettings(prefs.chart_settings))))
  }, [setPref, prefs.chart_settings, keepIndicatorState, mergeChartSettings])

  // No confirm dialog: the "Saved" toast's Undo puts the old look back (owner's pick B, 2026-12-06).
  const resetToDefaults = useCallback(() => {
    setPref('chart_settings', JSON.stringify(keepIndicatorState(CHART_DEFAULTS, mergeChartSettings(prefs.chart_settings))))
  }, [setPref, prefs.chart_settings, keepIndicatorState, mergeChartSettings])

  const presetOptions = useMemo(() => {
    const list = Object.entries(PRESETS).map(([key, p]) => ({ value: key, label: p.label }))
    if (!PRESETS[cs.preset]) list.unshift({ value: cs.preset || 'custom', label: 'Your own colors', disabled: true })
    return list
  }, [cs.preset])
  const wm = cs.watermark
  const wmLine = (key, label) => (
    <SoftCheck checked={!!wm.lines[key]} onChange={(on) => update(`watermark.lines.${key}`, on)} label={label} disabled={!wm.visible} />
  )

  return (
    <TileCard icon="chart" title="Chart look">
      <div className={styles.section}>
        <SetGroup label="Style">
          <SetRow label="Color preset" hint="A starting set of chart colors. The app's own theme is under Appearance.">
            <ChoiceMenu ariaLabel="Chart color preset" value={PRESETS[cs.preset] ? cs.preset : (cs.preset || 'custom')} options={presetOptions} onChange={applyPreset} />
          </SetRow>
          <SetRow label="Chart type">
            <ChoiceMenu ariaLabel="Chart type" value={cs.chartType} options={CHART_TYPES} onChange={(v) => update('chartType', v)} />
          </SetRow>
          <SetRow label="Candles" hint="Body, border and wick together.">
            <div className={styles.swatchRow}>
              <ColorPicker label="Up" value={cs.candles.upColor} onChange={v => save({ ...cs, candles: { ...cs.candles, upColor: v, upBorder: v, upWick: v } })} />
              <ColorPicker label="Down" value={cs.candles.downColor} onChange={v => save({ ...cs, candles: { ...cs.candles, downColor: v, downBorder: v, downWick: v } })} />
            </div>
          </SetRow>
          <SetRow label="Background and text">
            <div className={styles.swatchRow}>
              <ColorPicker label="Background" value={cs.background} onChange={v => update('background', v)} />
              <ColorPicker label="Text" value={cs.textColor} onChange={v => update('textColor', v)} />
            </div>
          </SetRow>
        </SetGroup>

        <SetGroup label="Grid">
          <CheckRow checked={!!cs.grid.visible} onChange={(on) => update('grid.visible', on)} label="Show grid lines">
            <ColorPicker label="Color" value={cs.grid.color} onChange={v => update('grid.color', v)} disabled={!cs.grid.visible} />
          </CheckRow>
        </SetGroup>

        <SetGroup label="Moving averages" aside={<span className={styles.chartMiniLabel}>Also editable from the chart's Indicators tab</span>}>
          {averageSlotView(cs).map((ov, i) => ov && (
            <div key={i} className={styles.overlayRow}>
              <label className={styles.hitBox}><Checkbox aria-label={`Show moving average ${i + 1}`} checked={ov.enabled} onChange={e => updateOverlay(i, 'enabled', e.target.checked)} /></label>
              <span className={styles.maBar} style={{ background: ov.color, opacity: ov.enabled ? 1 : .35 }} aria-hidden="true" />
              <Select
                aria-label={`Moving average ${i + 1} type`}
                className={styles.overlaySelect}
                value={ov.type}
                onChange={e => updateOverlay(i, 'type', e.target.value)}
              >
                {/* ⭐ An ADOPTED average is an engine instance and can be any kit type;
                    an unadopted slot is still drawn by the legacy SMA/EMA renderer. */}
                {(ov.instanceId ? MA_TYPES.map(([, label]) => label) : ['SMA', 'EMA']).map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </Select>
              <Input
                type="number"
                aria-label={`Moving average ${i + 1} period`}
                className={styles.overlayPeriod}
                value={ov.period}
                min={1}
                max={500}
                onChange={e => updateOverlay(i, 'period', e.target.value)}
              />
              <ColorPicker value={ov.color} onChange={v => updateOverlay(i, 'color', v)} />
            </div>
          ))}
        </SetGroup>

        <SetGroup label="Volume">
          <CheckRow checked={!!cs.volume.visible} onChange={(on) => update('volume.visible', on)} label="Show volume">
            <div className={styles.swatchRow}>
              <ColorPicker label="Up" value={cs.volume.upColor} onChange={v => update('volume.upColor', v)} disabled={!cs.volume.visible} />
              <ColorPicker label="Down" value={cs.volume.downColor} onChange={v => update('volume.downColor', v)} disabled={!cs.volume.visible} />
            </div>
          </CheckRow>
          <CheckRow checked={!!cs.volume.separatePane} onChange={(on) => update('volume.separatePane', on)} label="Own pane below price" hint="Instead of overlaid on the candles." disabled={!cs.volume.visible} />
          <CheckRow checked={!!cs.volume.hvcEnabled} onChange={(on) => update('volume.hvcEnabled', on)} label="Highlight high-volume candles" disabled={!cs.volume.visible} />
        </SetGroup>

        <SetGroup label="Crosshair">
          <SetRow label="Line">
            <ChoiceMenu ariaLabel="Crosshair style" value={cs.crosshair.style} options={CROSSHAIR_STYLES} onChange={(v) => update('crosshair.style', Number(v))} />
            <ColorPicker value={cs.crosshair.color} onChange={v => update('crosshair.color', v)} />
          </SetRow>
        </SetGroup>

        <SetGroup label="Watermark">
          <CheckRow checked={!!wm.visible} onChange={(on) => update('watermark.visible', on)} label="Show the symbol behind the chart">
            <ColorPicker value={wm.color} onChange={v => update('watermark.color', v)} disabled={!wm.visible} />
          </CheckRow>
          <SetRow label="Lines shown" align="top">
            <CheckGrid cols={3}>
              {wmLine('ticker', 'Ticker')}
              {wmLine('company', 'Company')}
              {wmLine('sector', 'Sector')}
              {wmLine('industry', 'Industry')}
              {wmLine('theme', 'UCT theme')}
            </CheckGrid>
          </SetRow>
          <SetRow label="Opacity">
            <Input
              type="range"
              aria-label="Watermark opacity"
              className={styles.opacitySlider}
              min={0}
              max={0.3}
              step={0.01}
              value={wm.opacity}
              disabled={!wm.visible}
              onChange={e => update('watermark.opacity', parseFloat(e.target.value))}
            />
            <span className={styles.sliderVal}>{Math.round(wm.opacity * 100)}%</span>
          </SetRow>
          <SetRow label="Size">
            <Input
              type="range"
              aria-label="Watermark size"
              className={styles.opacitySlider}
              min={0.5}
              max={2}
              step={0.1}
              value={wm.sizeScale}
              disabled={!wm.visible}
              onChange={e => update('watermark.sizeScale', parseFloat(e.target.value))}
            />
            <span className={styles.sliderVal}>{wm.sizeScale.toFixed(1)}×</span>
          </SetRow>
          <SetRow label="Position" hint="Drag it on any chart. This puts it back in the middle.">
            {/* One write: two update() calls each spread the same `cs`, so the second dropped the first's x. */}
            <button
              type="button"
              className={styles.btn}
              disabled={wm.x === 0.5 && wm.y === 0.5}
              onClick={() => save({ ...cs, watermark: { ...wm, x: 0.5, y: 0.5 } })}
            >
              Center it
            </button>
          </SetRow>
        </SetGroup>

        <SetGroup label="New drawings">
          <SetRow label="Line" hint="What a new trend line or shape starts with.">
            <ChoiceMenu
              ariaLabel="Drawing line width"
              value={cs.drawingDefaults.width}
              options={DRAWING_WIDTHS.map((w) => ({ value: w, label: `${w} px` }))}
              onChange={(v) => update('drawingDefaults.width', Number(v))}
            />
            <ColorPicker value={cs.drawingDefaults.color} onChange={v => update('drawingDefaults.color', v)} />
          </SetRow>
        </SetGroup>

        <div className={styles.resetLine}>
          <span className={styles.prefDesc}>Puts every color and style above back to the UCT look. Your indicators stay.</span>
          <button type="button" className={styles.btn} onClick={resetToDefaults}>Reset chart look</button>
        </div>
      </div>
    </TileCard>
  )
}

// PACKET-AC CP1 (fingerprint 1839b8c60): exported so it can be tested in
// isolation -- ReferralSection is still only ever mounted from Settings.jsx
// (card('referral', <ReferralSection />) below).
export function ReferralSection() {
  const [referral, setReferral] = useState(null)
  const [copied, setCopied] = useState(false)
  const [applyCode, setApplyCode] = useState('')
  const [applyBusy, setApplyBusy] = useState(false)
  const [applyMsg, setApplyMsg] = useState(null) // { kind: 'success'|'error', text }

  useEffect(() => {
    fetch('/api/auth/my-referral')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setReferral(d) })
      .catch(() => {})
  }, [])

  function handleCopy() {
    if (!referral?.code) return
    navigator.clipboard.writeText(`https://uctintelligence.com/signup?ref=${referral.code}`).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  async function handleApply() {
    const code = applyCode.trim()
    if (!code || applyBusy) return
    setApplyBusy(true)
    setApplyMsg(null)
    try {
      const res = await fetch('/api/auth/apply-referral', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      if (res.ok) {
        setApplyCode('')
        setApplyMsg({ kind: 'success', text: 'Code applied.' })
      } else {
        let detail = 'Invalid referral code'
        try {
          const d = await res.json()
          detail = d?.detail || detail
        } catch { /* keep default */ }
        setApplyMsg({ kind: 'error', text: detail })
      }
    } catch {
      setApplyMsg({ kind: 'error', text: 'Could not apply the code — try again.' })
    } finally {
      setApplyBusy(false)
    }
  }

  if (!referral) return null
  const n = referral.successful_referrals || 0

  return (
    <TileCard icon="link" title="Invite a trader">
      <div className={styles.section}>
        <p className={styles.lede}>Share your link. When a friend subscribes, you both get the reward.</p>
        <div className={styles.referralLinkBox}>
          <span className={styles.referralLink}>
            uctintelligence.com/signup?ref={referral.code}
          </span>
          <button type="button" className={styles.copyBtn} onClick={handleCopy} aria-live="polite">
            {copied ? <><UIcon name="check" size={13} gold={false} strokeWidth={2.2} />Copied</> : <><UIcon name="copy" size={13} gold={false} />Copy link</>}
          </button>
        </div>
        <SetRow label="Successful referrals" hint={n ? undefined : 'None yet.'}>
          <span className={styles.referralStatN}>{n}</span>
        </SetRow>
        <SetRow label="Have a referral code?" hint="Enter a friend's code to link your account to theirs.">
          <form className={styles.inlineEdit} onSubmit={(e) => { e.preventDefault(); handleApply() }}>
            <Input
              type="text"
              aria-label="Referral code"
              value={applyCode}
              onChange={e => setApplyCode(e.target.value.toUpperCase())}
              placeholder="Enter code"
              disabled={applyBusy}
              className={styles.inlineInput}
              style={{ width: 150, letterSpacing: '.04em' }}
            />
            <button type="submit" className={styles.btn} disabled={applyBusy || !applyCode.trim()}>
              {applyBusy ? 'Applying…' : 'Apply'}
            </button>
          </form>
        </SetRow>
        {applyMsg && <Note tone={applyMsg.kind === 'success' ? 'good' : 'bad'} role="status">{applyMsg.text}</Note>}
      </div>
    </TileCard>
  )
}

// ── Active sessions panel ────────────────────────────────────────────────
//
// Lists every valid login (device / browser) for the caller. Highlights the
// current session and offers per-row revoke + a "sign out everywhere else"
// button. This closes the biggest gap in most self-serve account panels:
// "did I actually get logged out on that other laptop?"

function deviceLabelFromUA(ua) {
  const s = (ua || '').toLowerCase()
  const os =
    /windows nt/.test(s) ? 'Windows' :
    /mac os x|macintosh/.test(s) ? 'macOS' :
    /iphone|ipad/.test(s) ? 'iOS' :
    /android/.test(s) ? 'Android' :
    /linux/.test(s) ? 'Linux' : 'Unknown OS'
  const browser =
    /edg\//.test(s) ? 'Edge' :
    /firefox/.test(s) ? 'Firefox' :
    /chrome/.test(s) && !/edg/.test(s) ? 'Chrome' :
    /safari/.test(s) && !/chrome/.test(s) ? 'Safari' : 'Browser'
  return `${browser} on ${os}`
}

function ActiveSessionsPanel() {
  const [sessions, setSessions] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const load = () => {
    fetch('/api/auth/sessions')
      .then(r => r.ok ? r.json() : null)
      .then(d => setSessions(d?.sessions || []))
      .catch(() => setSessions([]))
  }
  useEffect(() => { load() }, [])

  const revokeOne = async (short_id) => {
    if (busy) return
    setBusy(true); setMsg('')
    try {
      const r = await fetch(`/api/auth/sessions/${short_id}`, { method: 'DELETE' })
      if (r.ok) { setMsg('Signed out'); load() }
      else setMsg('Could not sign that device out. Try again.')
    } catch { setMsg('Could not reach the server. Try again.') }
    finally { setBusy(false); setTimeout(() => setMsg(''), 2000) }
  }

  // Two presses instead of a browser dialog: the first arms the button, the second signs the others out.
  const [armOthers, setArmOthers] = useState(false)
  useEffect(() => { if (!armOthers) return undefined; const t = setTimeout(() => setArmOthers(false), 4000); return () => clearTimeout(t) }, [armOthers])
  const revokeOthers = async () => {
    if (busy) return
    if (!armOthers) { setArmOthers(true); return }
    setArmOthers(false)
    setBusy(true); setMsg('')
    try {
      const r = await fetch('/api/auth/sessions/revoke-others', { method: 'POST' })
      if (r.ok) {
        const d = await r.json()
        setMsg(`Signed out ${d.revoked || 0} other session${d.revoked === 1 ? '' : 's'}`)
        load()
      } else setMsg('Could not sign the other devices out. Try again.')
    } catch { setMsg('Could not reach the server. Try again.') }
    finally { setBusy(false); setTimeout(() => setMsg(''), 2500) }
  }

  if (sessions === null) {
    return <div className={styles.section}><p className={styles.lede}>Loading your devices…</p></div>
  }

  return (
    <div className={styles.section}>
      <p className={styles.lede}>Every device signed in to your account right now. Sign out anything you don't recognize.</p>
      <div className={styles.sessionList}>
        {sessions.map(s => {
          // phone-app sessions carry the server's label (api/services/client_platform.py), e.g.
          // 'UCT Android app 1.0.0'; a browser session is described from its user agent here
          const label = s.app_label || deviceLabelFromUA(s.user_agent)
          return (
            <div key={s.short_id} className={`${styles.sessionRow} ${s.is_current ? styles.sessionRowCurrent : ''}`}>
              <span className={styles.sessionIcon}><UIcon name={s.app_label || /iOS|Android/.test(label) ? 'pill' : 'columns'} size={15} gold={false} /></span>
              <div className={styles.sessionInfo}>
                <div className={styles.sessionLabel}>
                  {label}
                  {s.is_current && <span className={styles.sessionCurrentPill}>This device</span>}
                </div>
                <div className={styles.sessionMeta}>
                  {s.is_current ? 'Active now' : <>Last seen {s.last_seen_at ? formatETDate(s.last_seen_at) : 'a while ago'}</>}
                  {s.ip_address && <> · {s.ip_address}</>}
                </div>
              </div>
              {!s.is_current && (
                <button
                  className={styles.btnMuted}
                  onClick={() => revokeOne(s.short_id)}
                  disabled={busy}
                  aria-label={`Sign out ${label}`}
                >
                  Sign out
                </button>
              )}
            </div>
          )
        })}
      </div>
      {sessions.filter(s => !s.is_current).length > 0 && (
        <div className={styles.resetLine}>
          <span className={styles.prefDesc}>{armOthers ? 'Press again to sign out everywhere but here.' : 'This device stays signed in.'}</span>
          <button type="button" className={armOthers ? styles.btnDanger : styles.btn} onClick={revokeOthers} disabled={busy}>
            {armOthers ? 'Yes, sign them out' : 'Sign out all other devices'}
          </button>
        </div>
      )}
      {msg && <Note tone={/Could not|error/i.test(msg) ? 'bad' : 'good'} role="status">{msg}</Note>}
    </div>
  )
}


// ── Two-Factor Authentication (TOTP) ─────────────────────────────────────
//
// Enrollment wizard: QR (or manual key) → confirm a live code → save the 10
// single-use backup codes. Turning it off requires the password AND a valid
// code so a stolen session can't quietly strip the account's second factor.

function TwoFactorSteps({ at }) {
  const steps = ['Scan', 'Confirm', 'Save codes']
  return (
    <div className={styles.steps} aria-label={`Step ${Math.min(at, 3)} of 3`}>
      {steps.map((label, i) => (
        <span key={label} style={{ display: 'contents' }}>
          {i > 0 && <span className={styles.stepSep} aria-hidden="true" />}
          <span className={`${styles.step} ${i + 1 <= at ? styles.stepOn : ''}`}>
            <span className={styles.stepN}>{i + 1 < at ? <UIcon name="check" size={10} gold={false} strokeWidth={2.4} /> : i + 1}</span>{label}
          </span>
        </span>
      ))}
    </div>
  )
}

function TwoFactorPanel() {
  const [st, setSt] = useState(null)            // /totp/status payload
  const [stage, setStage] = useState('idle')    // idle | qr | codes
  const [setup, setSetup] = useState(null)      // {qr_svg, secret, otpauth_url}
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [backupCodes, setBackupCodes] = useState(null)
  const [showDisable, setShowDisable] = useState(false)
  const [disableForm, setDisableForm] = useState({ password: '', code: '' })
  const [showRegen, setShowRegen] = useState(false)
  const [copied, setCopied] = useState(false)

  const refresh = () =>
    fetch('/api/auth/totp/status')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setSt(d) })
      .catch(() => {})
  useEffect(() => { refresh() }, [])

  const post = async (url, body) => {
    setBusy(true); setError('')
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) { setError(data.detail || 'Something went wrong'); return null }
      return data
    } catch { setError('Could not reach the server. Try again.'); return null }
    finally { setBusy(false) }
  }

  const begin = async () => {
    const data = await post('/api/auth/totp/setup')
    if (data) { setSetup(data); setCode(''); setStage('qr') }
  }
  const confirm = async (e) => {
    e.preventDefault()
    const data = await post('/api/auth/totp/verify-setup', { code })
    if (data) { setBackupCodes(data.backup_codes); setStage('codes'); setCode(''); refresh() }
  }
  const finishCodes = () => { setStage('idle'); setBackupCodes(null); setSetup(null); setCopied(false) }
  const doDisable = async (e) => {
    e.preventDefault()
    const data = await post('/api/auth/totp/disable', disableForm)
    if (data) { setShowDisable(false); setDisableForm({ password: '', code: '' }); refresh() }
  }
  const doRegen = async (e) => {
    e.preventDefault()
    const data = await post('/api/auth/totp/backup-codes/regenerate', { code })
    if (data) { setBackupCodes(data.backup_codes); setStage('codes'); setShowRegen(false); setCode(''); refresh() }
  }

  const copyCodes = async () => {
    try {
      await navigator.clipboard.writeText((backupCodes || []).join('\n'))
      setCopied(true); setTimeout(() => setCopied(false), 2000)
    } catch { /* ignore */ }
  }
  const downloadCodes = () => {
    const blob = new Blob([
      `UCT Intelligence — two-factor backup codes\nEach code works once. Keep them somewhere safe.\n\n${(backupCodes || []).join('\n')}\n`,
    ], { type: 'text/plain' })
    saveFileOrSay(blob, 'uct-backup-codes.txt')
  }

  if (!st) return <div className={styles.section}><p className={styles.lede}>Loading…</p></div>

  // Fresh backup codes on screen — the one time they're visible in plaintext.
  if (stage === 'codes' && backupCodes) {
    return (
      <div className={styles.section}>
        <TwoFactorSteps at={3} />
        <p className={styles.lede}>
          Two-factor is on. These backup codes get you in if you lose your phone. Each works once,
          and <strong style={{ color: 'var(--set-bright)' }}>this is the only time they're shown</strong>.
        </p>
        <div className={styles.totpCodesGrid}>
          {backupCodes.map(c => <span key={c} className={styles.totpCodeChip}>{c}</span>)}
        </div>
        <div className={styles.pwActions}>
          <button type="button" className={styles.btn} onClick={copyCodes}><UIcon name={copied ? 'check' : 'copy'} size={13} gold={false} />{copied ? 'Copied' : 'Copy all'}</button>
          <button type="button" className={styles.btn} onClick={downloadCodes}><UIcon name="download" size={13} gold={false} />Download</button>
          <button type="button" className={styles.btnPrimary} onClick={finishCodes}>I saved them</button>
        </div>
      </div>
    )
  }

  if (stage === 'qr' && setup) {
    return (
      <div className={styles.section}>
        <TwoFactorSteps at={1} />
        <p className={styles.lede}>
          Scan this with your authenticator app (Google Authenticator, 1Password, Authy), then type the
          6-digit code it shows.
        </p>
        <TotpQr svg={setup.qr_svg} />
        <p className={styles.prefDesc} style={{ margin: '0 0 12px' }}>
          Can't scan? Type this key into the app instead:{' '}
          <span className={styles.totpSecret}>{setup.secret}</span>
        </p>
        <form onSubmit={confirm} className={styles.pwForm}>
          <Input
            type="text"
            aria-label="6-digit authenticator code"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6-digit code"
            maxLength={10}
            value={code}
            onChange={e => setCode(e.target.value)}
            className={styles.input}
            required
            autoFocus
          />
          {error && <div className={styles.error}>{error}</div>}
          <div className={styles.pwActions}>
            <button type="submit" className={styles.btnPrimary} disabled={busy || code.trim().length < 6}>
              {busy ? 'Checking…' : 'Turn on two-factor'}
            </button>
            <button type="button" className={styles.btnMuted} onClick={() => { setStage('idle'); setSetup(null); setError('') }}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    )
  }

  if (st.enabled) {
    return (
      <div className={styles.section}>
        <div className={styles.totpStatusRow}>
          <span className={styles.totpOnBadge}><UIcon name="shield" size={12} gold={false} />On</span>
          <span className={styles.prefDesc}>
            Sign-ins ask for a code from your phone · {st.backup_codes_remaining} backup
            code{st.backup_codes_remaining === 1 ? '' : 's'} left
          </span>
        </div>
        {!showDisable && !showRegen && (
          <div className={styles.pwActions} style={{ marginTop: 12 }}>
            <button type="button" className={styles.btn} onClick={() => { setShowRegen(true); setCode(''); setError('') }}>
              New backup codes
            </button>
            <button type="button" className={styles.btnMuted} onClick={() => { setShowDisable(true); setError('') }}>
              Turn off two-factor
            </button>
          </div>
        )}
        {showRegen && (
          <form onSubmit={doRegen} className={styles.pwForm} style={{ marginTop: 12 }}>
            <p className={styles.hint} style={{ margin: 0 }}>
              This replaces every unused backup code. Enter a current
              authenticator code to confirm.
            </p>
            <Input
              type="text"
              aria-label="Current authenticator code"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="6-digit code"
              maxLength={12}
              value={code}
              onChange={e => setCode(e.target.value)}
              className={styles.input}
              required
              autoFocus
            />
            {error && <div className={styles.error}>{error}</div>}
            <div className={styles.pwActions}>
              <button type="submit" className={styles.btnPrimary} disabled={busy}>{busy ? 'Working…' : 'Make new codes'}</button>
              <button type="button" className={styles.btnMuted} onClick={() => { setShowRegen(false); setError('') }}>Cancel</button>
            </div>
          </form>
        )}
        {showDisable && (
          <form onSubmit={doDisable} className={styles.pwForm} style={{ marginTop: 12 }}>
            <p className={styles.hint} style={{ margin: 0 }}>
              Turning this off needs your password and a current code (or a
              backup code).
            </p>
            <Input
              type="password"
              aria-label="Password"
              placeholder="Password"
              value={disableForm.password}
              onChange={e => setDisableForm(f => ({ ...f, password: e.target.value }))}
              className={styles.input}
              required
              autoComplete="current-password"
            />
            <Input
              type="text"
              aria-label="Authenticator or backup code"
              placeholder="Authenticator or backup code"
              maxLength={12}
              value={disableForm.code}
              onChange={e => setDisableForm(f => ({ ...f, code: e.target.value }))}
              className={styles.input}
              required
              autoComplete="one-time-code"
            />
            {error && <div className={styles.error}>{error}</div>}
            <div className={styles.pwActions}>
              <button type="submit" className={styles.btnDanger} disabled={busy}>{busy ? 'Working…' : 'Turn off two-factor'}</button>
              <button type="button" className={styles.btnMuted} onClick={() => { setShowDisable(false); setError('') }}>Cancel</button>
            </div>
          </form>
        )}
        {!showDisable && !showRegen && error && <div className={styles.error} style={{ marginTop: 10 }}>{error}</div>}
      </div>
    )
  }

  return (
    <div className={styles.section}>
      <div className={styles.totpStatusRow} style={{ marginBottom: 8 }}>
        <span className={styles.badgeNeutral}>Off</span>
        <span className={styles.prefDesc}>Only your password protects this account.</span>
      </div>
      <p className={styles.lede} style={{ marginBottom: 12 }}>
        Add a second lock: after your password, sign-ins also ask for a 6-digit code from an authenticator
        app on your phone. A stolen password alone can't get in.
      </p>
      {!st.available && <Note tone="bad">Two-factor setup is unavailable right now. Try again later.</Note>}
      {error && <Note tone="bad">{error}</Note>}
      <button type="button" className={styles.btnPrimary} onClick={begin} disabled={busy || !st.available}>
        {busy ? 'Preparing…' : 'Set up two-factor'}
      </button>
    </div>
  )
}


// ── Danger Zone ──────────────────────────────────────────────────────────
//
// Two-step confirmation with a typed sentinel + password re-entry. On submit
// we create a paired support ticket + a deletion_requests row; the owner
// processes the actual deletion. Automating the wipe would give any stolen
// cookie the power to nuke an account — the two-step is cheap insurance.

function DangerZonePanel() {
  // iOS PR-7b: with ACCOUNT_SELF_DELETE_ENABLED on, deletion is self-serve on /account/delete
  // (one page for the web, the desktop app and the iOS app); off, the ticket form below stays.
  const [selfServe, setSelfServe] = useState(null)
  useEffect(() => { fetchDeletionStatus().then((s) => setSelfServe(s && s.enabled ? s : null)) }, [])
  if (selfServe) {
    const r = selfServe.request
    return (
      <div className={styles.section}>
        {r ? (
          <SetRow label="Deletion scheduled" hint={scheduledCopy(r.scheduled_for)}>
            <Link to="/account/delete" className={styles.btn}>Cancel deletion…</Link>
          </SetRow>
        ) : (
          <SetRow
            label="Delete your account"
            hint={`Erases your journal, notes, watchlists, alerts and broker connections and cancels your subscription${
              selfServe.grace_days > 0 ? `. Deleted within ${selfServe.grace_days} days; you can cancel until then` : ''}.`}
          >
            <Link to="/account/delete" className={styles.btnDanger}>Delete account…</Link>
          </SetRow>
        )}
      </div>
    )
  }
  return <DangerZoneTicketPanel />
}

function DangerZoneTicketPanel() {
  const [expanded, setExpanded] = useState(false)
  const [password, setPassword] = useState('')
  const [reason, setReason] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(null)

  useEffect(() => {
    fetch('/api/auth/deletion-request')
      .then(r => r.ok ? r.json() : null)
      .then(d => setPending(d))
      .catch(() => {})
  }, [])

  const submit = async (e) => {
    e.preventDefault()
    setSubmitting(true); setError('')
    try {
      const r = await fetch('/api/auth/request-deletion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password, reason: reason.trim(), confirmation: confirmation.trim() }),
      })
      if (!r.ok) {
        const err = await r.json().catch(() => ({}))
        setError(err.detail || 'Could not submit request')
      } else {
        const body = await r.json()
        setPending({ id: body.request_id, ticket_id: body.ticket_id })
        setExpanded(false); setPassword(''); setReason(''); setConfirmation('')
      }
    } catch { setError('Could not reach the server. Nothing was sent; try again.') }
    finally { setSubmitting(false) }
  }

  if (pending?.id) {
    return (
      <div className={styles.section}>
        <div className={styles.totpStatusRow}>
          <span className={styles.badgeWarn}>Deletion requested</span>
          <span className={styles.prefDesc}>
            We'll email you when it's done. To cancel, reply to{' '}
            {pending.ticket_id ? <Link to={`/support?t=${pending.ticket_id}`}>the support ticket we opened</Link> : 'the support ticket we opened'}.
          </span>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.section}>
      {!expanded ? (
        <SetRow label="Delete your account" hint="Removes your journal, watchlists, tickets and broker connections, and cancels any subscription. This can't be undone.">
          <button type="button" className={styles.btnDanger} onClick={() => setExpanded(true)}>
            Delete account…
          </button>
        </SetRow>
      ) : (
        <form onSubmit={submit} className={styles.pwForm}>
          <p className={styles.lede}>Removes your journal, watchlists, tickets and broker connections, and cancels any subscription. This can't be undone.</p>
          <label className={styles.formCheckLabel} htmlFor="danger-reason">Why are you leaving? (optional)</label>
          <Textarea
            id="danger-reason"
            className={styles.input}
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder="Anything we could have done differently?"
            rows={3}
            maxLength={2000}
          />
          <label className={styles.formCheckLabel} htmlFor="danger-password">Password</label>
          <Input
            id="danger-password"
            type="password"
            className={styles.input}
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />
          <label className={styles.formCheckLabel} htmlFor="danger-confirm">
            Type <code>delete my account</code> to confirm
          </label>
          <Input
            id="danger-confirm"
            type="text"
            className={styles.input}
            value={confirmation}
            onChange={e => setConfirmation(e.target.value)}
            required
            autoComplete="off"
          />
          {error && <div className={styles.error}>{error}</div>}
          <div className={styles.pwActions}>
            <button
              type="submit"
              className={styles.btnDanger}
              disabled={submitting || confirmation.trim().toLowerCase() !== 'delete my account' || !password}
            >
              {submitting ? 'Sending…' : 'Request deletion'}
            </button>
            <button type="button" className={styles.btnMuted} onClick={() => { setExpanded(false); setError('') }}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  )
}


// ── Save toast ───────────────────────────────────────────────────────────
//
// Small floating confirmation that fires when a preference write settles.
// A single hook wraps setPref so every preference control benefits without
// per-control state.

// ── Preferences backup (client-side JSON export/import) ────────────────
//
// Exports the caller's preference dict wrapped in a versioned envelope so
// they can back up their theme + chart settings + tag labels + digest prefs
// between accounts (or after re-signup). Import re-POSTs each pref one-by-
// one via the existing single-write endpoint — same server-side validation
// path a manual UI change would take.

const BACKUP_ENVELOPE_TYPE = 'uct-intelligence-preferences'
const BACKUP_ENVELOPE_VERSION = 1
export const RESTORE_STOPPED_SWITCH = 'Restore stopped: the signed-in account changed. Nothing more was written.'

export function PreferencesBackupCard() {
  // The member the preferences session belongs to (lib/prefsSession), the same identity every preference write checks.
  const uid = prefsUser() || null
  const [points, setPoints] = useState([])
  // A daily restore point, taken when this card opens (at most one a day, only if something changed).
  useEffect(() => {
    if (!uid) return
    let live = true
    setPoints(readPoints(window.localStorage, uid))
    fetch('/api/auth/preferences', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(p => {
      if (!live || !p) return
      if (addPoint(window.localStorage, uid, p)) setPoints(readPoints(window.localStorage, uid))
    }).catch(() => {})
    return () => { live = false }
  }, [uid])
  const [exportBusy, setExportBusy] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [confirmData, setConfirmData] = useState(null)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const inputRef = useRef(null)

  const flash = (setter, text, ms = 2500) => {
    setter(text)
    setTimeout(() => setter(''), ms)
  }

  const doExport = async () => {
    setExportBusy(true); setErr('')
    try {
      const r = await fetch('/api/auth/preferences')
      if (!r.ok) { flash(setErr, 'Could not read preferences'); return }
      const prefs = await r.json()
      const envelope = {
        type: BACKUP_ENVELOPE_TYPE,
        version: BACKUP_ENVELOPE_VERSION,
        exported_at: new Date().toISOString(),
        count: Object.keys(prefs || {}).length,
        preferences: prefs || {},
      }
      const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' })
      await saveFile(blob, `uct-preferences-${new Date().toISOString().slice(0, 10)}.json`)
      flash(setMsg, `Exported ${envelope.count} preference${envelope.count === 1 ? '' : 's'}`)
    } catch { flash(setErr, 'Export failed') }
    finally { setExportBusy(false) }
  }

  const onFilePick = async (e) => {
    setErr(''); setMsg('')
    const file = e.target.files?.[0]
    if (inputRef.current) inputRef.current.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      if (parsed?.type !== BACKUP_ENVELOPE_TYPE) {
        flash(setErr, "That doesn't look like a UCT preferences backup")
        return
      }
      const prefs = parsed.preferences || {}
      const count = Object.keys(prefs).length
      if (count === 0) { flash(setErr, 'The backup is empty'); return }
      setConfirmData({ prefs, count, exported_at: parsed.exported_at })
    } catch { flash(setErr, 'Could not read the JSON file') }
  }

  const doImport = async () => {
    if (!confirmData) return
    setImportBusy(true); setErr('')
    // ⛔ THE RESTORE BELONGS TO THE MEMBER WHO STARTED IT. It is a sequence of awaits (the head
    // read, then one POST per key), and the session is one cookie per browser: another tab signing
    // in as B mid-restore made every remaining POST land in B's ACCOUNT. The op (lib/prefsSession,
    // the same generation every preference write checks) is re-checked before each request, and a
    // change of member stops the restore with nothing further written.
    const op = beginPrefsOp()
    const stopForSwitch = () => {
      setConfirmData(null)
      flash(setErr, RESTORE_STOPPED_SWITCH, 6000)
    }
    try {
      // Sequential to keep it easy to reason about — each set_user_preference
      // is a fast write and the total volume is tiny (~20-30 keys). If a key
      // fails the rest still apply.
      let ok = 0, fail = 0
      // REVISION SAFETY: a confirmed restore REPLACES the workspace keys on purpose, so it names
      // the revision it just read (the `v=` of `X-Workspace-Doc`). The server still refuses a key
      // another window changes in the moment between that read and this write.
      let base = null
      try {
        const head = await fetch('/api/auth/preferences', { cache: 'no-store' })
        // A restore point of what is about to be overwritten, so the restore itself can be undone.
        try { const cur = await head.clone().json(); if (uid) addPoint(window.localStorage, uid, cur, { force: true, label: 'Before restore' }) } catch { /* no point taken */ }
        const m = /\bv=(\d+)/.exec(head.headers.get('X-Workspace-Doc') || '')
        base = m ? Number(m[1]) : (/reason=absent/.test(head.headers.get('X-Workspace-Doc') || '') ? 0 : null)
      } catch { base = null }
      for (const [key, value] of Object.entries(confirmData.prefs)) {
        if (op.stale()) { stopForSwitch(); return }
        try {
          const r = await fetch('/api/auth/preferences', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(base === null ? { key, value: String(value ?? '') } : { key, value: String(value ?? ''), base_version: base }),
          })
          if (r.ok) ok++
          else fail++
        } catch { fail++ }
      }
      if (op.stale()) { stopForSwitch(); return }   // the last answer arrived after a switch: no reload, no "Imported"
      setConfirmData(null)
      flash(setMsg, `Imported ${ok} preference${ok === 1 ? '' : 's'}${fail ? ` · ${fail} failed` : ''}`)
      // Nudge the app to re-read prefs by reloading. This is the same pattern
      // the profile-name save uses.
      setTimeout(() => window.location.reload(), 900)
    } catch { flash(setErr, 'Import failed') }
    finally { setImportBusy(false) }
  }

  return (
    <TileCard icon="download" title="Back up your settings">
      <div className={styles.section}>
        <p className={styles.lede}>
          Your theme, chart look, alert tones, digest and tag names in one file. Restore it on any account.
        </p>
        <div className={styles.prefRow}>
          <div className={styles.prefLabelGroup}>
            <span className={styles.prefLabel}>Download a backup</span>
            <span className={styles.prefDesc}>A small file with every setting saved on your account.</span>
          </div>
          <button type="button" className={styles.btn} onClick={doExport} disabled={exportBusy}>
            <UIcon name="download" size={13} gold={false} />{exportBusy ? 'Preparing…' : 'Download'}
          </button>
        </div>
        <div className={styles.prefRow}>
          <div className={styles.prefLabelGroup}>
            <span className={styles.prefLabel}>Restore from a file</span>
            <span className={styles.prefDesc}>Replaces the settings in the file. Anything not in it stays as it is.</span>
          </div>
          <button type="button" className={styles.btn} onClick={() => inputRef.current?.click()} disabled={importBusy}>
            <UIcon name="upload" size={13} gold={false} />Choose file…
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="application/json,.json"
            onChange={onFilePick}
            style={{ display: 'none' }}
            aria-label="Choose a preferences backup file"
          />
        </div>
        {points.length > 0 && (
          <div className={styles.prefRow} style={{ alignItems: 'flex-start' }}>
            <div className={styles.prefLabelGroup} style={{ flex: 1 }}>
              <span className={styles.prefLabel}>Restore points</span>
              <span className={styles.prefDesc}>Taken on this device once a day, and before every restore.</span>
              <div className={styles.restoreList}>
                {points.map(p => (
                  <div key={p.at} className={styles.restoreItem}>
                    <span>{new Date(p.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                    <span className={styles.prefDesc}>{p.label} · {Object.keys(p.prefs).length} settings</span>
                    <button type="button" className={styles.btnMuted} disabled={importBusy}
                      onClick={() => setConfirmData({ prefs: p.prefs, count: Object.keys(p.prefs).length, exported_at: new Date(p.at).toISOString() })}>
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {msg && <Note tone="good" role="status">{msg}</Note>}
        {err && <Note tone="bad" role="alert">{err}</Note>}
      </div>
      {confirmData && (
        <div
          className={styles.paletteBackdrop}
          onClick={() => setConfirmData(null)}
          role="dialog"
          aria-label="Confirm preferences import"
        >
          <div className={styles.paletteBox} onClick={e => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <div className={styles.paletteInputWrap} style={{ padding: '18px 18px 8px', borderBottom: 'none' }}>
              <span className={styles.dialogTitle}>Replace {confirmData.count} setting{confirmData.count === 1 ? '' : 's'}?</span>
            </div>
            <div className={styles.dialogBody}>
              Your current value for each setting in this backup is replaced. Settings that aren't in it stay as they are,
              and a restore point of how things are now is taken first.
              {confirmData.exported_at && (
                <div className={styles.dialogMeta}>
                  From {new Date(confirmData.exported_at).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}
                </div>
              )}
            </div>
            <div className={styles.dialogActions}>
              <button type="button" className={styles.btnMuted} onClick={() => setConfirmData(null)} disabled={importBusy}>
                Cancel
              </button>
              <button type="button" className={styles.btnPrimary} onClick={doImport} disabled={importBusy} autoFocus>
                {importBusy ? 'Restoring…' : `Replace ${confirmData.count}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </TileCard>
  )
}


// ── Keyboard shortcut cheat-sheet (`?`) ─────────────────────────────────
//
// Opens a compact modal listing every shortcut this page supports. Fires
// on `?` (i.e. Shift+/) when the user isn't in another input, matching
// GitHub / Slack / Notion convention.

/** The palette chord as this machine's keyboard reads it: ⌘K on a Mac, Ctrl K elsewhere. */
export function paletteChordLabel() {
  // Tier 2 review minor 16: the ONE "is this a Mac?" (journal-2-0/lib/platform.js), never a second regex.
  return isMacPlatform() ? '⌘K' : 'Ctrl K'
}

const SHORTCUT_ROWS = [
  { keys: ['⌘', 'K'], macAlt: ['Ctrl', 'K'], desc: 'Open the command palette' },
  { keys: ['/'], desc: 'Focus the section search' },
  { keys: ['↑', '↓'], desc: 'Move between palette results' },
  { keys: ['Enter'], desc: 'Jump to the selected result' },
  { keys: ['Esc'], desc: 'Close the palette or an overlay' },
  { keys: ['?'], desc: 'Open this shortcut list' },
]

function ShortcutHelpModal({ onClose }) {
  const isMac = isMacPlatform()
  return (
    <div className={styles.paletteBackdrop} onClick={onClose} role="dialog" aria-label="Keyboard shortcuts">
      <div className={styles.paletteBox} onClick={e => e.stopPropagation()} style={{ maxWidth: 460 }}>
        <div className={styles.paletteInputWrap} style={{ padding: '15px 18px' }}>
          <span className={styles.dialogTitle}>Keyboard shortcuts</span>
          <kbd className={styles.paletteHint}>Esc</kbd>
        </div>
        <div style={{ padding: '6px' }}>
          {SHORTCUT_ROWS.map((row, i) => {
            const keys = !isMac && row.macAlt ? row.macAlt : row.keys
            return (
              <div key={i} className={styles.shortcutRow}>
                <span className={styles.shortcutKeys}>
                  {keys.map((k, j) => (
                    <span key={j} className={styles.shortcutKeyGroup}>
                      <kbd>{k}</kbd>
                      {j < keys.length - 1 && <span className={styles.shortcutPlus}>+</span>}
                    </span>
                  ))}
                </span>
                <span className={styles.shortcutDesc}>{row.desc}</span>
              </div>
            )
          })}
        </div>
        <div className={styles.paletteFooter}>
          <span>Press <kbd className={styles.paletteHint}>?</kbd> anywhere in Settings to open this list.</span>
        </div>
      </div>
    </div>
  )
}


// ── Section registry — the Settings navigation rail ──
// Owner's pick B (2026-12-06): an overview home (/settings with no section) and ten pages in three groups.
// `desc` is the tile's footer and the page subtitle. Old names (preferences, legal) forward: settings/sectionRoute.js.
const SECTIONS = [
  { id: 'account',       group: 'you',       label: 'Account & security', icon: 'user',     desc: 'Profile, password, sign-in' },
  { id: 'billing',       group: 'you',       label: 'Plan & billing',     icon: 'dollar',   desc: 'Plan, AI allowance, referrals' },
  { id: 'notifications', group: 'you',       label: 'Notifications',      icon: 'bell',     desc: 'Sound, push, where alerts go' },
  { id: 'privacy',       group: 'you',       label: 'Privacy & data',     icon: 'shield',   desc: 'Export, backup, what syncs' },
  { id: 'appearance',    group: 'tools',     label: 'Appearance',         icon: 'palette',  desc: 'Theme and colors' },
  { id: 'charts',        group: 'tools',     label: 'Charts',             icon: 'chart',    desc: 'Look, defaults, speed' },
  { id: 'alerts',        group: 'tools',     label: 'Alerts & watches',   icon: 'flag',     desc: 'Indicator alerts, filings, digest, tags' },
  { id: 'compass',       group: 'tools',     label: 'Compass',            icon: 'compass',  desc: 'Voice, memory, documents' },
  { id: 'study',         group: 'tools',     label: 'Notebook & study',   icon: 'book',     desc: 'Study goal, what it remembers' },
  { id: 'connections',   group: 'connected', label: 'Connections',        icon: 'link',     desc: 'Brokers, note apps, capture' },
]
const SECTION_IDS = SECTIONS.map(s => s.id)
const RAIL_GROUPS = [{ id: 'you', label: 'You' }, { id: 'tools', label: 'Tools' }, { id: 'connected', label: 'Connected' }]

// Cards that are only of use with a keyboard. On the phone tier (the phone apps: a finger, no keys) the card, its search
// entry and its "Changed from default" row are hidden together, from this one list (QA L6: Settings > Charts offered a
// "Keyboard shortcuts" editor on a phone, and the search pointed at it).
const KEYBOARD_ONLY_CARDS = new Set(['shortcuts'])
/** Pure: is this card left out on this screen? Only a keyboard-only card, and only on a phone. */
export const cardHiddenOnPhone = (id, isPhone) => !!isPhone && KEYBOARD_ONLY_CARDS.has(id)

// Static index behind the settings search box. `keywords` are matched as a
// substring so word prefixes ("pass" → password) hit too.
const SEARCH_INDEX = [
  { card: 'profile',        section: 'account',     title: 'Profile',                    keywords: 'avatar photo email display name full name member since verified' },
  { card: 'security',       section: 'account',     title: 'Password',                   keywords: 'password change security' },
  { card: 'twoFactor',      section: 'account',     title: 'Two-factor sign-in',  keywords: '2fa totp two factor authenticator google authy code backup codes qr security lock' },
  { card: 'appLock',        section: 'account',     title: 'App lock (Face ID)',         keywords: 'face id faceid touch id passcode lock biometric app lock open require iphone ipad', capability: 'biometric' },
  { card: 'activeSessions', section: 'account',     title: 'Signed-in devices',          keywords: 'sessions devices browsers logins revoke sign out everywhere lost stolen' },
  { card: 'session',        section: 'account',     title: 'Sign out',                   keywords: 'log out logout sign out session version build app version about' },
  { card: 'dangerZone',     section: 'account',     title: 'Delete account',             keywords: 'delete account danger zone close remove wipe permanent goodbye' },
  { card: 'subscription',   section: 'billing',     title: 'Plan and billing',     keywords: 'plan pro upgrade cancel invoice payment card stripe renewal price free' },
  { card: 'aiMeters',       section: 'billing',     title: 'AI allowances',              keywords: 'ai usage limit allowance meter quota remaining ask search compass voice dictation chat explain daily monthly' },
  { card: 'referral',       section: 'billing',     title: 'Invite a trader',           keywords: 'referral invite share friends rewards link' },
  { card: 'notifications',  section: 'notifications', title: 'Alert sound and this browser', keywords: 'alert sound tone chime bell browser desktop notification push phone mobile device allow' },
  { card: 'notifyKinds',    section: 'notifications', title: 'Which notifications',        keywords: 'morning wire uct 20 community replies mentions price alerts scan catalysts calendar study kinds categories push switch off on', notInApp: true },
  { card: 'notifyRouting',  section: 'notifications', title: 'Where alerts go',            keywords: 'email push webhook routing suspend pause resume delivery channel' },
  { card: 'notifyLists',    section: 'notifications', title: 'Screener and list alerts',     keywords: 'standing screener spec alerts list 52 week highs confluence accumulation repeat hit' },
  { card: 'aiConsent',      section: 'privacy',     title: 'AI features',                keywords: 'ai artificial intelligence consent anthropic openai perplexity claude providers send content compass voice share data allow' },
  { card: 'places',         section: 'privacy',     title: 'Pick up where you left off', keywords: 'pick up where you left off continue last place places viewing other devices handoff recent history track record privacy delete send to my phone iphone ipad android' },
  { card: 'privacy',        section: 'privacy',     title: 'Download my data',           keywords: 'export download my data json terms privacy policy' },
  { card: 'deviceSync',     section: 'privacy',     title: 'What syncs across your devices', keywords: 'sync devices device browser phone laptop account local storage saved where cross-device this browser only drawings columns layout autosave auto-save prebuilt limit limits maximum max grid comparison templates' },
  { card: 'prefsBackup',    section: 'privacy',     title: 'Back up your settings',        keywords: 'backup restore prefs preferences export import json theme chart tag' },
  { card: 'disclaimers',    section: 'privacy',     title: 'Disclaimers and attributions', keywords: 'legal advice disclaimer market data tradingview attribution' },
  { card: 'appearance',     section: 'appearance',  title: 'App theme',                  keywords: 'theme dark oled black light classic custom uct app themes appearance colour color nord navy' },
  { card: 'shortcuts',      section: 'charts',      title: 'Keyboard shortcuts',         keywords: 'keyboard shortcuts hotkeys keys chords timeframe drawing tool custom rebind remap' },
  { card: 'chartPreview',   section: 'charts',      title: 'Chart preview',              keywords: 'preview look how my chart looks colours' },
  { card: 'chartDefaults',  section: 'charts',      title: 'Default chart timeframe',    keywords: 'default timeframe interval daily weekly minute opens charts' },
  { card: 'chartSettings',  section: 'charts',      title: 'Chart look',             keywords: 'candles hollow bars line area colors indicators sma ema volume hvc crosshair watermark drawing preset background grid reset' },
  { card: 'fasterCharts',   section: 'charts',      title: 'Faster charts on this device', keywords: 'faster charts speed instant load device on-device store storage disk space 80 mb download data cache automatic off turn off remove delete browser computer' },
  { card: 'joystick',       section: 'charts',      title: 'Joystick',                  keywords: 'joystick hub pad thumb touch gesture fan wheel hide hidden restore turn off disable enable mobile phone' },
  { card: 'indicatorAlerts', section: 'alerts',     title: 'Indicator alerts',          keywords: 'indicator alert rsi macd chart alerts armed not firing needs attention manager list all symbols' },
  { card: 'filingWatches',  section: 'alerts',      title: 'Filing watches',             keywords: 'filing watch sec 8-k 10-q edgar filings expiry suspend' },
  { card: 'digest',         section: 'alerts',      title: 'Watchlist digest',           keywords: 'email digest daily weekly summary watchlist' },
  { card: 'tags',           section: 'alerts',      title: 'Color tags',                 keywords: 'tag color label ticker right click rename' },
  { card: 'compassPanel',   section: 'compass',     title: 'Compass voice',              keywords: 'voice speed wake word jarvis read aloud proactive dictate talk orb ai coach show hide button' },
  { card: 'voiceMemory',    section: 'compass',     title: 'What Compass remembers',     keywords: 'memory facts compass remembers forget' },
  { card: 'voiceDocs',      section: 'compass',     title: 'Compass documents',          keywords: 'upload pdf files knowledge documents' },
  { card: 'voiceInsights',  section: 'compass',     title: 'Compass insights inbox',     keywords: 'proactive insights inbox compass noticed' },
  { card: 'study',          section: 'study',       title: 'Study',                      keywords: 'study daily goal xp reminder streak leaderboard hide me sound haptics journal autopsy drills courses' },
  { card: 'indicatorMemory', section: 'study',      title: 'What Create Indicator remembers', keywords: 'create indicator remembers memory remembered forget moving average kind length cross ask ai choices preferences learn' },
  { card: 'broker',         section: 'connections', title: 'Brokerage connections',      keywords: 'broker brokerage connect snaptrade robinhood schwab import trades positions sync auto-import' },
  { card: 'noteConnectors', section: 'connections', title: 'Connected apps',              keywords: 'notes connectors roam craft notion obsidian evernote sync import notebook connect' },
  { card: 'browserCapture', section: 'connections', title: 'Browser capture',            keywords: 'browser extension capture clip save tweet page chrome' },
  { card: 'personalApi',    section: 'connections', title: 'Personal API and shortcuts',   keywords: 'api token shortcut iphone automation personal' },
  { card: 'sharing',        section: 'connections', title: 'Sharing and publishing',       keywords: 'share link publish public page revoke' },
  { card: 'journalStyles',  section: 'connections', title: 'Notebook templates',         keywords: 'templates journal styles notebook starter' },
  { card: 'inboundEmail',   section: 'connections', title: 'Email to Notebook',          keywords: 'email inbound forward address notebook' },
]

// One profile value that turns into a field on Edit: Enter saves, Escape cancels, an empty value has "Add".
function InlineField({ label, value, placeholder, ariaLabel, onSave, hint }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const start = () => { setDraft(value || ''); setErr(''); setEditing(true) }
  const save = async () => {
    const v = draft.trim()
    if (!v || v === (value || '')) { setEditing(false); return }
    setBusy(true); setErr('')
    const ok = await onSave(v)
    setBusy(false)
    if (ok) setEditing(false)
    else setErr('That did not save. Try again.')
  }
  return (
    <SetRow label={label} hint={editing ? undefined : hint}>
      {!editing ? (
        <>
          <span className={value ? undefined : styles.rowValueDim} style={{ fontSize: 13.5, color: value ? 'var(--set-bright)' : undefined }}>{value || 'Not set'}</span>
          <button type="button" className={styles.inlineBtn} onClick={start} aria-label={`${value ? 'Edit' : 'Add'} ${label.toLowerCase()}`}>{value ? 'Edit' : 'Add'}</button>
        </>
      ) : (
        <form className={styles.inlineEdit} onSubmit={(e) => { e.preventDefault(); save() }}>
          <Input
            type="text"
            aria-label={ariaLabel}
            value={draft}
            onChange={e => setDraft(e.target.value)}
            className={styles.inlineInput}
            autoFocus
            placeholder={placeholder}
            maxLength={80}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(false) } }}
          />
          <button type="submit" className={styles.btnPrimary} disabled={busy || !draft.trim()}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className={styles.inlineBtnMuted} onClick={() => setEditing(false)}>Cancel</button>
          {err && <span className={styles.error} style={{ width: '100%', textAlign: 'right' }}>{err}</span>}
        </form>
      )}
    </SetRow>
  )
}

// ── Main Settings Page ──
export default function Settings() {
  const { user, plan, subscription, trial, logout, startCheckout, openPortal, refetch } = useAuth()
  // ⛔ inside the phone app (lib/billingMode.js) nothing here may show a price, a billing portal or a referral reward
  const sellsHere = useBillingMode() === 'web'
  const { prefs, setPref: setPrefRaw, setPrefMerged } = usePreferences()
  const toast = useSaveToast()
  // Every preference write saves at once and flashes "Saved"; when there was an earlier value the toast offers
  // Undo for a few seconds (owner's pick B, 2026-12-06: autosave + undo, no confirm dialogs). A key that had no
  // value gets no Undo: writing '' is not the same as never set for every reader.
  // "Changed from default" Reset, one named write per key so the persistence census can read every key
  // (lib/persistence; a setPref(key) with a variable key is unresolvable). Values come from changedFromDefault.js.
  const RESET = {
    theme: (v) => setPref('theme', v),
    default_chart_tf: (v) => setPref('default_chart_tf', v),
    alert_sound: (v) => setPref('alert_sound', v),
    alert_sound_type: (v) => setPref('alert_sound_type', v),
    shortcut_overrides: () => setPrefMerged('shortcut_overrides', () => ({})),
  }
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const setPref = useCallback((key, value) => {
    const prev = prefsRef.current?.[key]
    setPrefRaw(key, value)
    toast.trigger('Saved', prev !== undefined && prev !== value ? () => { setPrefRaw(key, prev); toast.trigger('Put back') } : null)
  }, [setPrefRaw, toast])
  const { tagColors, setTagLabel } = useTagColors()
  const navigate = useNavigate()
  const [changingPw, setChangingPw] = useState(false)
  const [pwForm, setPwForm] = useState({ current: '', newPw: '', confirm: '' })
  const [pwMsg, setPwMsg] = useState('')
  const [pwError, setPwError] = useState('')
  const [billingLoading, setBillingLoading] = useState(false)
  const [exportState, setExportState] = useState({ busy: false, err: '' })

  // ── Section navigation (?section= deep-linkable, back/forward friendly) ──
  const [searchParams, setSearchParams] = useSearchParams()
  const section = resolveSection(searchParams.get('section'), SECTION_IDS)
  // Settings > Charts' engine-backed kit arrives when that section opens (see settings/chartSettingsKit.js).
  const chartKit = useChartSettingsKit(section === 'charts')
  const sectionReady = section !== 'charts' || !!chartKit.kit
  const activeSection = SECTIONS.find(s => s.id === section)
  const isAdmin = user?.role === 'admin'
  // Compass's internal tools (telemetry, audits, traces) are for admins only (owner ruling 2026-12-06).
  // `capability`: that card exists only inside an app shell that declares it (AppLockCard), so a browser never finds it.
  // On a phone a keyboard-only card is not offered (KEYBOARD_ONLY_CARDS): the search below, `card()` and the home's
  // "Changed from default" list all ask this one question.
  const isPhone = useIsPhone()
  const hiddenCard = (id) => cardHiddenOnPhone(id, isPhone)
  // `notInApp`: a card the phone app draws elsewhere (notifyKinds: its own push row carries those switches). Whether
  // this is the phone app never changes while the page is open, so it is no dependency of the memo.
  // parity:counterpart the phone app finds those switches in AppPushRow
  const searchIndex = useMemo(() => SEARCH_INDEX.filter(e => (isAdmin || !e.admin) && (!e.capability || hasNativeCapability(e.capability)) && !(e.notInApp && isMobileApp())
    && !cardHiddenOnPhone(e.card, isPhone)), [isAdmin, isPhone])

  // A SnapTrade portal return (?broker=connected) MUST land on the
  // Connections section: BrokerConnectionsCard owns that param's handling
  // (accounts import + first sync) and only mounts there. Catches legacy/
  // stale redirects that omit section= (Webull incident 2026-07-15).
  useEffect(() => {
    if (searchParams.get('broker') === 'connected' && section !== 'connections') {
      const next = new URLSearchParams(searchParams)
      next.set('section', 'connections')
      setSearchParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [query, setQuery] = useState('')
  const [flashCard, setFlashCard] = useState(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  // Tier 2 review minor 15: this page's Help button is THE Help button here (feedbackDoor.js), and its shortcut list
  // is what the menu's "Keyboard shortcuts" row opens.
  const helpBtnRef = useRef(null)
  useEffect(() => registerHelpHost(), [])
  useEffect(() => registerShortcutsHost(() => setHelpOpen(true)), [])
  const openHelp = useCallback(() => {
    if (feedbackMenuMounted()) openFeedback('menu', helpBtnRef.current, { toggle: true })
    else setHelpOpen(true)
  }, [])
  const railSearchRef = useRef(null)

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q.length < 2) return null
    return searchIndex.filter(e =>
      e.title.toLowerCase().includes(q) || e.keywords.includes(q)
    )
  }, [query, searchIndex])

  function goSection(id) {
    if (id === section) return
    setSearchParams(id === 'home' ? {} : { section: id })
  }

  // What the home's tiles and "Needs you" read: 2FA status (null until known, or when 2FA is not offered) and this
  // browser's notification permission.
  const [twoFactor, setTwoFactor] = useState(null)
  useEffect(() => {
    let live = true
    fetch('/api/auth/totp/status')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (live && d) setTwoFactor(d.available === false ? null : !!d.enabled) })
      .catch(() => {})
    return () => { live = false }
  }, [])
  const [pushPermission, setPushPermission] = useState(
    () => (typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : null))
  const homeInput = { user, plan, trial, subscription, prefs, twoFactor, push: pushPermission }

  // ?card=<id> opens one card: the page scrolls to it and it flashes, so any link (a chart's gear, a Support
  // article, the home's "Needs you" list) can point at the exact setting, not just its page.
  const cardParam = searchParams.get('card')
  useEffect(() => {
    if (!cardParam) return undefined
    setFlashCard(cardParam)
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`set-card-${cardParam}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }))
    const t = setTimeout(() => setFlashCard(null), 1800)
    return () => { cancelAnimationFrame(raf); clearTimeout(t) }
  }, [cardParam, section, sectionReady])

  function goCard(sectionId, cardId) {
    setSearchParams(cardId ? { section: sectionId, card: cardId } : { section: sectionId })
  }

  function goResult(r) {
    setQuery('')
    setPaletteOpen(false)
    if (r.section !== section) setSearchParams({ section: r.section })
    setFlashCard(r.card)
    // Wait for the target section to render before scrolling to the card (Charts' cards wait for its kit).
    const scroll = () => requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`set-card-${r.card}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }))
    if (r.section === 'charts') loadChartSettingsKit().then(scroll, () => {})
    else scroll()
    setTimeout(() => setFlashCard(null), 1800)
  }

  // ── Keyboard shortcuts ─────────────────────────────────────────────────
  //
  //   ⌘K / Ctrl+K   → open the command palette (works from anywhere on the
  //                    Settings page, not just the rail search)
  //   /              → focus the rail search (GitHub convention; ignored when
  //                    another input already has focus)
  //   ?              → open a cheat-sheet listing every shortcut on this page
  //                    (Slack / Notion / GitHub convention)
  //   Esc            → close whichever overlay is open
  useEffect(() => {
    const inTextControl = () => {
      const el = document.activeElement
      if (!el) return false
      const tag = el.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
    }
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setHelpOpen(false)
        setPaletteOpen(true)
        return
      }
      if (e.key === 'Escape') {
        if (paletteOpen) { e.preventDefault(); setPaletteOpen(false); return }
        if (helpOpen)    { e.preventDefault(); setHelpOpen(false);    return }
      }
      if (e.key === '/' && !inTextControl() && !paletteOpen && !helpOpen) {
        e.preventDefault()
        railSearchRef.current?.focus()
        return
      }
      // `?` is Shift+/ on US layouts. Same guard as `/`.
      if (e.key === '?' && !inTextControl() && !paletteOpen) {
        e.preventDefault()
        setHelpOpen(o => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [paletteOpen, helpOpen])

  const card = (id, node) => (hiddenCard(id) ? null : (
    <div
      key={id}
      id={`set-card-${id}`}
      className={`${styles.cardAnchor} ${flashCard === id ? styles.cardFlash : ''}`}
    >
      {node}
    </div>
  ))

  const renewalDays = daysUntil(subscription?.current_period_end)
  const isComped = subscription?.status === 'comped'
  const isCanceling = subscription?.status === 'canceled' || subscription?.status === 'past_due'

  async function handleLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  async function handleManageBilling() {
    setBillingLoading(true)
    try {
      await openPortal()
    } catch {
      try { await startCheckout() } catch { /* ignore */ }
    } finally {
      setBillingLoading(false)
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault()
    setPwMsg('')
    setPwError('')
    if (pwForm.newPw !== pwForm.confirm) {
      setPwError('The two new passwords are different.')
      return
    }
    if (pwForm.newPw.length < 8) {
      setPwError('Use at least 8 characters.')
      return
    }
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: pwForm.current, new_password: pwForm.newPw }),
      })
      if (!res.ok) {
        const err = await res.json()
        setPwError(err.detail || 'The password did not change. Check your current password.')
        return
      }
      setPwMsg('Password changed. Your other devices stay signed in.')
      setPwForm({ current: '', newPw: '', confirm: '' })
      setChangingPw(false)
    } catch {
      setPwError('Could not reach the server. Try again.')
    }
  }

  // Saves one profile field; answers true when the server took it (InlineField keeps the field open otherwise).
  async function updateProfileField(field, value) {
    try {
      const res = await fetch('/api/auth/update-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: value }),
      })
      if (!res.ok) return false
      refetch()
      toast.trigger('Saved')
      return true
    } catch { return false }
  }

  // ── Card blocks (grouped into the section map below) ──
  const since = user?.created_at ? formatDate(user.created_at) : null
  const profileCard = (
        <TileCard icon="user" title="Profile">
          <div className={styles.section}>
            <div className={styles.profileHead}>
              <AvatarUpload user={user}>
                <div className={styles.profileWho}>
                  <span className={styles.profileName}>{user?.display_name || user?.full_name || 'Your profile'}</span>
                  <span className={styles.profileEmail}>
                    {user?.email || '—'}
                    {user?.email_verified ? (
                      <span className={styles.verifiedBadge}><UIcon name="check" size={11} gold={false} strokeWidth={2.4} />Verified</span>
                    ) : (
                      <span className={styles.unverifiedBadge}>Not verified</span>
                    )}
                  </span>
                </div>
              </AvatarUpload>
            </div>
            <InlineField
              label="Display name"
              hint="Shown on your posts and in the community."
              value={user?.display_name}
              placeholder="Your public name"
              ariaLabel="Display name"
              onSave={(v) => updateProfileField('display_name', v)}
            />
            <InlineField
              label="Full name"
              hint="Only used on receipts and when we email you."
              value={user?.full_name}
              placeholder="First Last"
              ariaLabel="Full name"
              onSave={(v) => updateProfileField('full_name', v)}
            />
            <SetRow label="Member since">
              <span style={{ fontSize: 13.5, color: 'var(--set-bright)' }}>{since || '—'}</span>
              {since && <span className={styles.daysTag}>{memberDuration(user.created_at)}</span>}
            </SetRow>
            <BlockedMembersRow />
          </div>
        </TileCard>
  )

  const subscriptionCard = (
        <TileCard icon="dollar" title="Your plan">
          <div className={styles.section}>
            {plan === 'pro' || isComped ? (
              <>
                <div className={styles.planHeader}>
                  <span className={styles.activeDot} />
                  <span className={styles.planTitle}>{isComped ? 'Pro, complimentary' : 'Pro'}</span>
                  {!isComped && sellsHere && <span className={styles.planPrice}>$200 a month</span>}
                  <span className={`${styles.statusPill} ${
                    isCanceling ? styles.statusCanceling :
                    isComped ? styles.statusComped :
                    styles.statusActive
                  }`} style={{ marginLeft: 'auto' }}>
                    {isCanceling ? 'Canceling' : isComped ? 'Comped' : 'Active'}
                  </span>
                </div>

                {!isComped && (
                  <div className={styles.subDetails}>
                    {subscription?.current_period_end && <SetRow label={isCanceling ? 'Access ends' : 'Renews'} hint={isCanceling ? 'You keep everything until then.' : 'Billed monthly.'}>
                      <span style={{ fontSize: 13.5, color: 'var(--set-bright)' }}>{formatDate(subscription.current_period_end)}</span>
                      {renewalDays != null && renewalDays >= 0 && (
                        <span className={styles.daysTag}>{renewalDays === 0 ? 'today' : `in ${renewalDays} day${renewalDays === 1 ? '' : 's'}`}</span>
                      )}
                    </SetRow>}
                    {sellsHere ? (
                      <SetRow label="Payment and invoices" hint="Change your card, download invoices or cancel, on Stripe.">
                        <button type="button" className={styles.btn} onClick={handleManageBilling} disabled={billingLoading}>
                          {billingLoading ? 'Opening…' : 'Manage billing'}
                          {!billingLoading && <UIcon name="popOut" size={12} gold={false} />}
                        </button>
                      </SetRow>
                    ) : (
                      <SetRow label="Payment and invoices" hint="Plan changes aren't available in the app." />
                    )}
                  </div>
                )}
              </>
            ) : (
              // X-17: no "Free Plan" here. There is no free tier (D-010, FREE_PAGES = []); the
              // card says which kind of access this account actually has (settings/PlanAccess).
              <PlanAccess user={user} plan={plan} trial={trial} onSubscribe={() => startCheckout()} />
            )}
          </div>
        </TileCard>
  )

  const pwStrength = (() => {
    const v = pwForm.newPw
    if (!v) return 0
    let n = v.length >= 8 ? 1 : 0
    if (v.length >= 12) n++
    if (/[A-Z]/.test(v) && /[a-z]/.test(v)) n++
    if (/\d/.test(v) && /[^A-Za-z0-9]/.test(v)) n++
    return n
  })()
  const securityCard = (
        <TileCard icon="lock" title="Password">
          <div className={styles.section}>
            {!changingPw ? (
              <SetRow label="Password" hint={pwMsg || 'Use at least 8 characters. A longer phrase is stronger than symbols.'}>
                <button type="button" className={styles.btn} onClick={() => { setChangingPw(true); setPwMsg('') }}>
                  Change password
                </button>
              </SetRow>
            ) : (
              <form onSubmit={handleChangePassword} className={styles.pwForm}>
                <div className={styles.formField}>
                  <label className={styles.formCheckLabel} htmlFor="pw-current">Current password</label>
                  <Input
                    id="pw-current"
                    type="password"
                    aria-label="Current password"
                    value={pwForm.current}
                    onChange={e => setPwForm(f => ({ ...f, current: e.target.value }))}
                    className={styles.input}
                    autoComplete="current-password"
                    autoFocus
                    required
                  />
                </div>
                <div className={styles.formField}>
                  <label className={styles.formCheckLabel} htmlFor="pw-new">New password</label>
                  <Input
                    id="pw-new"
                    type="password"
                    aria-label="New password"
                    placeholder="At least 8 characters"
                    value={pwForm.newPw}
                    onChange={e => setPwForm(f => ({ ...f, newPw: e.target.value }))}
                    className={styles.input}
                    autoComplete="new-password"
                    required
                    minLength={8}
                  />
                  <div className={styles.strength} aria-live="polite">
                    {[0, 1, 2, 3].map(i => (
                      <span key={i} className={`${styles.strengthBar} ${i < pwStrength ? (pwStrength >= 3 ? styles.strengthBarGood : styles.strengthBarOn) : ''}`} />
                    ))}
                    <span style={{ minWidth: 50, textAlign: 'right' }}>{pwForm.newPw ? ['Too short', 'Okay', 'Good', 'Strong', 'Strong'][pwStrength] : ''}</span>
                  </div>
                </div>
                <div className={styles.formField}>
                  <label className={styles.formCheckLabel} htmlFor="pw-confirm">Type it again</label>
                  <Input
                    id="pw-confirm"
                    type="password"
                    aria-label="Confirm new password"
                    value={pwForm.confirm}
                    onChange={e => setPwForm(f => ({ ...f, confirm: e.target.value }))}
                    className={styles.input}
                    autoComplete="new-password"
                    required
                  />
                </div>
                {pwError && <div className={styles.error} role="alert">{pwError}</div>}
                <div className={styles.pwActions}>
                  <button type="submit" className={styles.btnPrimary}>Save password</button>
                  <button type="button" className={styles.btnMuted} onClick={() => { setChangingPw(false); setPwError(''); setPwForm({ current: '', newPw: '', confirm: '' }) }}>Cancel</button>
                </div>
              </form>
            )}
          </div>
        </TileCard>
  )

  // The old "Preferences" card split up (owner's pick B): the theme is Appearance, the opening timeframe is Charts.
  const appearanceCard = (
        <TileCard icon="palette" title="App theme">
          <div className={styles.section}>
            <p className={styles.lede}>The colors of every page. Your chart colors are set separately, under Charts.</p>
            <AppThemePicker value={prefs.theme_choice ?? prefs.theme} onChange={v => setPref('theme', v)} />
          </div>
        </TileCard>
  )

  const chartDefaultsCard = (
        <TileCard icon="clock" title="Opening view">
          <div className={styles.section}>
            <SetRow label="Default timeframe" hint="A new chart opens on this.">
              <ChoiceMenu
                ariaLabel="Default chart timeframe"
                value={prefs.default_chart_tf}
                options={TF_OPTIONS}
                onChange={v => setPref('default_chart_tf', v)}
              />
            </SetRow>
          </div>
        </TileCard>
  )

  // Notifications (owner's pick B, 2026-12-06): the tones are a click-to-hear picker; this browser's permission is
  // stated in place (no alert() dialogs); routing, standing and list alerts are their own cards below.
  const notificationsCard = (
        <TileCard icon="bell" title={isMobileApp() ? 'Sound and this device' : 'Sound and this browser'}>
          <div className={styles.section}>
            <SoundPicker
              enabled={prefs.alert_sound !== 'off'}
              value={prefs.alert_sound_type || 'chime'}
              onPick={k => setPref('alert_sound_type', k)}
              onToggle={on => setPref('alert_sound', on ? 'on' : 'off')}
            />
            <BrowserAlertsRow />
            <PushNotificationsRow />
          </div>
        </TileCard>
  )

  // Which kinds of notification to send (Lane E2): the phone app's switches, on the website and the desktop app.
  // The card draws its own tile, and nothing inside the phone app (its push row has them) or for a member the
  // server answers 402.
  const notifyKindsCard = <NotificationKindsCard />

  const notifyRoutingCard = (
        <TileCard icon="link" title="Where alerts go">
          <AlertRoutingPanel />
        </TileCard>
  )

  const notifyListsCard = (
        <TileCard icon="flag" title="Screener and list alerts">
          <StandingAlertsPanel />
          {/* The Terminal list alerts (H52, CONFL, ACCUM). Renders nothing while the server setting is off. */}
          <ListAlertsPanel />
        </TileCard>
  )

  // ── S7 Filing Watches (Stage 5, owner authorization) ──────────────────
  // Minimal management surface for the member's own document-arrival watches
  // ("Notify me about new SEC filings for {sym}"). NOT a new Alerts
  // dashboard — one compact list, suspend/reactivate only (no hard delete,
  // no edit — matches the backend's suspend/reactivate-only model).
  const filingWatchesCard = (
    <TileCard icon="document" title="Filing watches">
      <FilingWatchesPanel />
    </TileCard>
  )

  /* 🔴 THE ALERT MANAGER (audit-not-wired finding 5). `list_for_user`'s own
     docstring calls the unscoped listing "the alert manager's view" and there
     was no alert manager: `IndicatorAlertPopover` filters to the chart's symbol,
     so a member with alerts on twelve names had to navigate a chart to each
     exact ticker to find them. Read-only, no new endpoint — the rows were
     already being fetched and thrown away. See `IndicatorAlertManager.jsx`. */
  const indicatorAlertsCard = (
        <TileCard icon="bell" title="Indicator alerts">
          <IndicatorAlertManager />
        </TileCard>
  )

  const digestFreq = (() => {
    try { return JSON.parse(prefs.watchlist_digest || '{}').frequency || 'off' } catch { return 'off' }
  })()
  const digestCard = (
        <TileCard icon="document" title="Watchlist digest">
          <div className={styles.section}>
            <SetRow label="Email digest" hint="How your watchlists did, by email. Times are Eastern.">
              <ChoiceMenu
                ariaLabel="Watchlist email digest"
                value={digestFreq}
                options={DIGEST_OPTIONS}
                onChange={freq => {
                  fetch('/api/watchlists/digest-settings', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ frequency: freq }),
                  }).catch(() => {})
                  setPref('watchlist_digest', JSON.stringify({ frequency: freq }))
                }}
              />
            </SetRow>
          </div>
        </TileCard>
  )

  const tagsCard = (
        <TileCard icon="tag" title="Color tags">
          <div className={styles.section}>
            <p className={styles.lede}>Name your tags. Right-click a ticker, or press and hold it on a phone or tablet, to give it one.</p>
            {tagColors.map(tc => (
              <div key={tc.key} className={styles.tagRow}>
                <span className={styles.tagDot} style={{ background: tc.hex }} aria-hidden="true" />
                <Input
                  aria-label={`Label for the ${tc.key} tag`}
                  className={styles.tagLabelInput}
                  defaultValue={tc.label}
                  placeholder={tc.label}
                  maxLength={32}
                  onBlur={e => {
                    const val = e.target.value.trim()
                    if (val && val !== tc.label) { setTagLabel(tc.key, val); toast.trigger('Saved') }
                    else if (!val) e.target.value = tc.label
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') e.target.blur()
                    if (e.key === 'Escape') { e.target.value = tc.label; e.target.blur() }
                  }}
                />
              </div>
            ))}
          </div>
        </TileCard>
  )

  const [exporting, setExporting] = [exportState.busy, (v) => setExportState({ busy: v, err: '' })]
  const privacyCard = (
        <TileCard icon="shield" title="Your data">
          <div className={styles.section}>
            <SetRow label="Download all my data" hint="Your watchlists, journal, trades and settings in one file. Trade screenshots download from each trade.">
              <button type="button" className={styles.btn} disabled={exporting} onClick={async () => {
                setExporting(true)
                try {
                  const res = await fetch('/api/auth/export-data')
                  if (!res.ok) throw new Error('export')
                  const blob = await res.blob()
                  await saveFile(blob, `uct-data-${new Date().toISOString().slice(0, 10)}.json`)
                  setExportState({ busy: false, err: '' })
                } catch { setExportState({ busy: false, err: 'The download did not start. Try again.' }) }
              }}>
                <UIcon name="download" size={13} gold={false} />{exporting ? 'Preparing…' : 'Download'}
              </button>
            </SetRow>
            {exportState.err && <Note tone="bad" role="alert">{exportState.err}</Note>}
            <div className={styles.linksRow}>
              <a href="/terms" className={styles.footerLink}>Terms of Service</a>
              <span className={styles.linkDivider}>·</span>
              <a href="/privacy" className={styles.footerLink}>Privacy Policy</a>
            </div>
          </div>
        </TileCard>
  )

  // Seed of the future full per-user disclaimer page. Add new
  // <div className={styles.legalBlock}> sections here as legal content grows.
  const disclaimersCard = (
        <TileCard icon="document" title="Disclaimers and attributions">
          <div className={styles.section}>
            <p className={styles.legalIntro}>
              UCT Intelligence (a product of Uncharted Territory) is a market research and education platform.
              This is a summary; a full, versioned disclaimer page is on the way.
            </p>

            <div className={styles.legalBlock}>
              <p className={styles.legalHeading}>Not investment advice</p>
              <p className={styles.legalText}>
                All data, scores, screens, AI commentary (including Compass),
                and tools are provided for informational and educational
                purposes only and do not constitute personalized financial,
                investment, tax, or legal advice. Trading and investing involve
                substantial risk of loss. Past performance is not indicative of
                future results. You are solely responsible for your own
                decisions and should consult a licensed professional before
                acting on anything you see here.
              </p>
            </div>

            <div className={styles.legalBlock}>
              <p className={styles.legalHeading}>Market data</p>
              <p className={styles.legalText}>
                Quotes, fundamentals, and historical bars are sourced from
                third-party providers and may be delayed, incomplete, or
                inaccurate. Data is not guaranteed and must not be relied upon
                for trade execution or as the sole basis for any decision.
              </p>
            </div>

            <div className={styles.legalBlock}>
              <p className={styles.legalHeading}>Charting and attributions</p>
              <p className={styles.legalText}>
                Interactive charts are powered by{' '}
                <a
                  href="https://www.tradingview.com/lightweight-charts/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Lightweight Charts™ by TradingView
                </a>
                . Charting technology and related trademarks are the property
                of TradingView, Inc.
              </p>
            </div>
          </div>
        </TileCard>
  )

  const sessionCard = (
        <TileCard icon="unlock" title="Sign out">
          <div className={styles.section}>
            <SetRow label="Sign out on this device" hint={user?.email ? `Signed in as ${user.email}.` : undefined}>
              <button type="button" className={styles.btn} onClick={handleLogout}>
                Sign out
              </button>
            </SetRow>
            <SetRow label="Version" hint="Support may ask for this.">
              <AppVersion />
            </SetRow>
          </div>
        </TileCard>
  )

  const twoFactorCard = (
    <TileCard icon="shield" title="Two-factor sign-in">
      <TwoFactorPanel />
    </TileCard>
  )

  const activeSessionsCard = (
    <TileCard icon="clock" title="Signed-in devices">
      <ActiveSessionsPanel />
    </TileCard>
  )

  const dangerZoneCard = (
    <TileCard icon="warning" title="Delete account" className={styles.dangerCard}>
      <DangerZonePanel />
    </TileCard>
  )

  // ── Section map — which cards render under each rail entry ──
  const sectionCards = {
    account: [
      card('profile', profileCard),
      card('security', securityCard),
      card('twoFactor', twoFactorCard),
      card('appLock', <AppLockCard />),
      card('activeSessions', activeSessionsCard),
      card('session', sessionCard),
      card('dangerZone', dangerZoneCard),
    ],
    billing: [
      card('subscription', subscriptionCard),
      card('aiMeters', <AiMetersCard />),
      card('referral', sellsHere ? <ReferralSection /> : null),
    ],
    notifications: [
      card('notifications', notificationsCard),
      card('notifyKinds', notifyKindsCard),
      card('notifyRouting', notifyRoutingCard),
      card('notifyLists', notifyListsCard),
    ],
    privacy: [
      card('privacy', privacyCard),
      card('aiConsent', <AiConsentCard />),
      // Lane Y4 (D5): the member's last places for their other devices, with the opt-out (deletes them).
      card('places', <PlacesCard />),
      // TERM-076: rendered from the persistence census manifest, never typed.
      card('deviceSync', <DeviceSyncCard />),
      card('prefsBackup', <PreferencesBackupCard />),
      card('disclaimers', disclaimersCard),
    ],
    appearance: [
      card('appearance', appearanceCard),
    ],
    charts: [
      card('chartPreview', chartKit.kit && <TileCard icon="chart" title="Your charts"><div className={styles.chartPreview}><ChartPreview settings={chartKit.kit.mergeChartSettings(prefs.chart_settings)} /></div><p className={styles.prefDesc}>Drawn from your settings below: change a colour, the type, grid or volume and it redraws here. The ⚙ on any chart edits the same settings.</p></TileCard>),
      card('chartDefaults', chartDefaultsCard),
      card('chartSettings', chartKit.kit && <ChartSettingsSection prefs={prefs} setPref={setPref} kit={chartKit.kit} />),
      // The on-device bar store's own switch, per browser (never a server preference): Automatic / Off.
      card('fasterCharts', <FasterChartsCard />),
      // Phase 2.5: the ONE Phase 4 control pulled forward, so a persistent
      // "Hide joystick" has a real re-enable path beside it.
      card('joystick', <JoystickSettingsCard />),
      card('shortcuts', chartKit.kit && <TileCard icon="document" title="Keyboard shortcuts"><chartKit.kit.ShortcutsCard overrides={prefs.shortcut_overrides} onSet={(command, chord) => setPrefMerged('shortcut_overrides', (cur) => { const o = { ...readOverrides(cur) }; if (chord) o[command] = chord; else delete o[command]; return o })} /></TileCard>),
    ],
    alerts: [
      card('indicatorAlerts', indicatorAlertsCard),
      card('filingWatches', filingWatchesCard),
      card('digest', digestCard),
      card('tags', tagsCard),
    ],
    compass: [
      card('compassPanel', <VoicePanel />),
      card('voiceMemory', <TileCard icon="mic" title="What Compass remembers"><VoiceMemoryPanel /></TileCard>),
      card('voiceDocs', <TileCard icon="document" title="Documents Compass can read"><VoiceDocumentsPanel /></TileCard>),
      card('voiceInsights', <TileCard icon="sparkle" title="Insights inbox"><VoiceInsightsPanel /></TileCard>),
    ],
    study: [
      // Study (spec 2026-10-17 D14): goal, reminder, sound, Hide me, journal opt-in.
      card('study', <StudySettingsCard />),
      // What Create Indicator remembers about this member (their answers to its questions):
      // visible, changeable, forgettable. Renders nothing for a member without Create Indicator.
      card('indicatorMemory', <IndicatorMemoryCard />),
    ],
    connections: [
      card('broker', <BrokerConnectionsCard />),
      card('noteConnectors', <ConnectedAppsCard />),
      card('browserCapture', <BrowserCaptureCard />),
      // Wave 7 lane G -- both render null while their gate is off
      // (NOTEBOOK_PERSONAL_API_ENABLED / NOTEBOOK_INBOUND_EMAIL_ENABLED, dark).
      card('personalApi', <PersonalApiCard />),
      // Wave 8 seam S8-5 -- renders null unless j2_share_links_enabled or
      // notebook_publish_enabled is on (both dark, ruling D-B9).
      card('sharing', <SharingCard />),
      // Notebook P1 -- renders null unless notebook_journal_styles_enabled (dark). After sharing, which
      // Settings.sharingCard.test.js pins right after personalApi.
      card('journalStyles', <JournalStylesCard />),
      card('inboundEmail', <InboundEmailCard />),
    ],
  }

  // Compass's internal tools (owner ruling 2026-12-06): out of the member view, kept for admins under Compass.
  const homeStat = homeStatus(homeInput)
  const needs = needsYou(homeInput)
  const needsBySection = new Set(needs.map(n => n.section))

  return (
    <TileCardSkin.Provider value="signature">
    <div className={`uct-sig ${styles.page}`}>
      <div className={styles.header}>
        <h1 className={styles.heading}>Settings</h1>
        <div className={styles.headerRight}>
          {/* ONE Help button (the member walk-through found a "?" and a "Support" side by side that went to the same
              help). It opens the one Help menu: answers, keyboard shortcuts, feedback, and "Contact support". The corner
              "?" steps aside while it is on screen, and `?` still opens the shortcut list directly. */}
          <button
            ref={helpBtnRef}
            type="button"
            className={styles.supportLink}
            onClick={openHelp}
            title="Help and support (? for keyboard shortcuts)"
            aria-haspopup="menu"
          >
            <UIcon name="chat" size={14} gold={false} />
            Help
          </button>
        </div>
      </div>

      <div className={styles.layout}>
        <nav className={styles.rail} aria-label="Settings sections">
          <div className={styles.railSearchWrap}>
            <span className={styles.railSearchIcon} aria-hidden="true"><UIcon name="search" size={14} gold={false} /></span>
            <input
              ref={railSearchRef}
              className={styles.railSearch}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape' && query) { e.preventDefault(); setQuery('') } }}
              placeholder="Search settings"
              aria-label="Search settings"
              title={`Search settings (/), or ${paletteChordLabel()} from anywhere on this page`}
            />
            {!query && (
              <button type="button" className={`${styles.railSearchKbd} ${styles.kbdKey}`} onClick={() => setPaletteOpen(true)}
                aria-label="Open command palette" title="Jump to any setting" tabIndex={-1}>
                {/* S14 (audit 2026-11-05): this said ⌘K on every machine; Windows and Linux press Ctrl+K. */}
                {paletteChordLabel()}
              </button>
            )}
            {results !== null && (
              <div className={styles.searchResults}>
                {results.length === 0 ? (
                  <div className={styles.searchEmpty}>Nothing matches “{query.trim()}”. Try a word like alerts, theme or password.</div>
                ) : results.map(r => (
                  <button key={r.card} className={styles.searchResult} onClick={() => goResult(r)}>
                    <span className={styles.searchResultTitle}>{r.title}</span>
                    <span className={styles.searchResultSection}>
                      {SECTIONS.find(s => s.id === r.section)?.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={styles.railItems}>
            <button
              className={`${styles.railItem} ${section === 'home' ? styles.railItemActive : ''}`}
              onClick={() => goSection('home')}
              aria-current={section === 'home' ? 'page' : undefined}
            >
              <UIcon name="dashboard" size={15} gold={false} />
              <span>Overview</span>
            </button>
            {RAIL_GROUPS.map(g => (
              <div key={g.id} className={styles.railGroup} role="group" aria-label={g.label}>
                <div className={styles.railCap} aria-hidden="true">{g.label}</div>
                {SECTIONS.filter(s => s.group === g.id).map(s => (
                  <button
                    key={s.id}
                    className={`${styles.railItem} ${s.id === section ? styles.railItemActive : ''}`}
                    onClick={() => goSection(s.id)}
                    aria-current={s.id === section ? 'page' : undefined}
                  >
                    <UIcon name={s.icon} size={15} gold={false} />
                    <span>{s.label}</span>
                    {needsBySection.has(s.id) && s.id !== section && (
                      <span className={styles.railDot} title="Something here needs you" aria-label="needs attention" />
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>

        <div className={styles.content}>
          {section === 'home' ? (
            <SettingsHome
              sections={SECTIONS}
              status={homeStat}
              needs={needs}
              user={user}
              planLine={homeStat.billing[0]}
              onGo={(id, cardId) => (cardId ? goCard(id, cardId) : goSection(id))}
              onPermission={setPushPermission}
              changed={changedSettings(prefs).filter((c) => !hiddenCard(c.card))}
              onReset={(key, value) => RESET[key]?.(value)}
            />
          ) : (
            <>
              <div className={styles.sectionHead}>
                <span className={styles.sectionHeadIcon} aria-hidden="true"><UIcon name={activeSection.icon} size={18} gold={false} /></span>
                <div className={styles.sectionHeadText}>
                  <h2 className={styles.sectionTitle}>{activeSection.label}</h2>
                  <span className={styles.sectionDesc}>{activeSection.desc}</span>
                </div>
              </div>
              {/* Charts paints whole once its kit is here; a failed load says so, with Retry (never an empty page). */}
              {sectionReady ? sectionCards[section] : chartKit.failed ? (
                <ErrorState message="The chart settings could not be loaded right now. Check your connection and try again." onRetry={chartKit.retry} />
              ) : null}
            </>
          )}
        </div>
      </div>

      {paletteOpen && (
        <CommandPalette index={searchIndex} onClose={() => setPaletteOpen(false)} onPick={goResult} />
      )}
      {helpOpen && <ShortcutHelpModal onClose={() => setHelpOpen(false)} />}
      <SaveToast toast={toast} />
    </div>
    </TileCardSkin.Provider>
  )
}

// This browser's notification permission, said in place (it replaced two alert() dialogs). A blocked browser can only
// be unblocked by the member in the browser's own site settings, so that state explains instead of offering a button.
export function BrowserAlertsRow() {
  // Inside the phone app there is no browser permission to state (app defect D9: it said "This browser cannot show
  // notifications"): the app's own push row below (AppPushRow) is the one that answers.
  if (isMobileApp()) return null
  return <BrowserAlertsPermission />
}

function BrowserAlertsPermission() {
  const supported = typeof window !== 'undefined' && 'Notification' in window
  const [perm, setPerm] = useState(supported ? window.Notification.permission : 'unsupported')
  const ask = async () => {
    try { setPerm(await window.Notification.requestPermission()) } catch { /* the browser refused to ask */ }
  }
  const text = perm === 'granted' ? 'Allowed. Alerts show even when UCT is in a background tab.'
    : perm === 'denied' ? 'Blocked by this browser. Allow notifications for this site in the browser settings (the padlock by the address).'
      : perm === 'unsupported' ? 'This browser cannot show notifications.'
        : 'Not allowed yet. Alerts only show while UCT is open and in front.'
  return (
    <SetRow label="Notifications on this browser" hint={<span role="status">{text}</span>}>
      {perm === 'default' && <button type="button" className={styles.btn} onClick={ask}>Allow</button>}
      {perm === 'granted' && <span className={styles.statusQuiet}><span className={styles.okDot} aria-hidden="true" />Allowed</span>}
    </SetRow>
  )
}

// ── Command palette (⌘K / Ctrl+K) ──────────────────────────────────────────
//
// A floating overlay that opens above the whole Settings page. Same search
// index as the rail — the difference is muscle memory: `⌘K` from anywhere
// beats hunting for a search box. Arrow keys navigate results; Enter fires;
// Esc closes.
function CommandPalette({ index, onClose, onPick }) {
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const inputRef = useRef(null)
  useEffect(() => { inputRef.current?.focus() }, [])

  const results = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (s.length === 0) return index
    return index.filter(e =>
      e.title.toLowerCase().includes(s) || e.keywords.includes(s)
    )
  }, [q, index])

  useEffect(() => { setIdx(0) }, [q])

  const listRef = useRef(null)
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [idx])
  const grouped = q.trim().length === 0

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIdx(i => Math.min(results.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIdx(i => Math.max(0, i - 1))
    } else if (e.key === 'Enter' && results[idx]) {
      e.preventDefault()
      onPick(results[idx])
    }
  }

  return (
    <div className={styles.paletteBackdrop} onClick={onClose}>
      <div className={styles.paletteBox} onClick={e => e.stopPropagation()} role="dialog" aria-label="Jump to setting">
        <div className={styles.paletteInputWrap}>
          <UIcon name="search" size={16} gold={false} />
          <input
            ref={inputRef}
            className={styles.paletteInput}
            type="text"
            value={q}
            onChange={e => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Jump to any setting…"
            aria-label="Jump to any setting"
          />
          <kbd className={styles.paletteHint}>Esc</kbd>
        </div>
        <div className={styles.paletteResults} ref={listRef} role="listbox" aria-label="Settings">
          {results.length === 0 ? (
            <div className={styles.paletteEmpty}>Nothing matches “{q.trim()}”.</div>
          ) : results.map((r, i) => {
            const sec = SECTIONS.find(s => s.id === r.section)
            const firstOfSection = grouped && (i === 0 || results[i - 1].section !== r.section)
            return (
              <div key={r.card} style={{ display: 'contents' }}>
                {firstOfSection && <div className={styles.paletteGroupCap} role="presentation">{sec?.label}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === idx}
                  data-active={i === idx}
                  className={`${styles.paletteResult} ${i === idx ? styles.paletteResultActive : ''}`}
                  onMouseMove={() => { if (i !== idx) setIdx(i) }}
                  onClick={() => onPick(r)}
                >
                  {sec && <UIcon name={sec.icon} size={14} gold={false} />}
                  <span className={styles.paletteResultTitle}>{r.title}</span>
                  {!grouped && <span className={styles.paletteResultSection}>{sec?.label}</span>}
                  <span className={styles.paletteResultEnter} aria-hidden="true">↵</span>
                </button>
              </div>
            )
          })}
        </div>
        <div className={styles.paletteFooter}>
          <span><kbd className={styles.paletteHint}>↑</kbd><kbd className={styles.paletteHint}>↓</kbd> navigate</span>
          <span><kbd className={styles.paletteHint}>↵</kbd> jump</span>
          <span><kbd className={styles.paletteHint}>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  )
}
