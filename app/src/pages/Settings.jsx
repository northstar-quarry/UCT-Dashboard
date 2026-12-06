import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { isMacPlatform } from './journal-2-0/lib/platform'
import {
  feedbackMenuMounted, openFeedback, registerHelpHost, registerShortcutsHost,
} from '../components/feedbackDoor'
import { useAuth } from '../context/AuthContext'
import usePreferences from '../hooks/usePreferences'
import { beginPrefsOp, prefsUser } from '../lib/prefsSession'
import TileCard from '../components/TileCard'
import JoystickSettingsCard from './settings/JoystickSettingsCard'
// TERM-078: member-visible AI meters (read-only; GET /api/ai-search/meters).
import AiMetersCard from './settings/AiMetersCard'
import DeviceSyncCard from './settings/DeviceSyncCard'
import FasterChartsCard from './settings/FasterChartsCard'
import PlanAccess from './settings/PlanAccess'
import ColorPicker from '../components/chart/ColorPicker'
import { CHART_DEFAULTS, PRESETS, mergeChartSettings } from '../components/chart/chartDefaults'
import { keepIndicatorState } from '../components/chart/indicatorPreservation'
import { averageSlotView, writeAverageSlot } from '../components/chart/maAdoption'
import { MA_TYPES } from '../components/chart/movingAverages'
import useTagColors from '../hooks/useTagColors'
import VoiceMemoryPanel from '../components/voice/VoiceMemoryPanel'
import VoiceTelemetryPanel from '../components/voice/VoiceTelemetryPanel'
import VoiceSessionsPanel from '../components/voice/VoiceSessionsPanel'
import VoiceDocumentsPanel from '../components/voice/VoiceDocumentsPanel'
import VoiceInsightsPanel from '../components/voice/VoiceInsightsPanel'
import VoiceHallucinationsPanel from '../components/voice/VoiceHallucinationsPanel'
import VoiceLearningPanel from '../components/voice/VoiceLearningPanel'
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
import StudySettingsCard from '../components/settings/StudySettingsCard'
import IndicatorMemoryCard from '../components/settings/IndicatorMemoryCard'
import AlertRoutingPanel from '../components/settings/AlertRoutingPanel'
import StandingAlertsPanel from '../components/settings/StandingAlertsPanel'
import ListAlertsPanel from '../components/settings/ListAlertsPanel'
import AppThemePicker from '../components/AppThemePicker'
import { useVoice } from '../context/VoiceContext'
import { formatETDate } from '../utils/timeAgo'
import UIcon from '../components/ui/UIcon'
import SettingsHome from './settings/SettingsHome'
import SoundPicker from './settings/SoundPicker'
import ChartPreview from './settings/ChartPreview'
import ShortcutsCard from './settings/ShortcutsCard'
import { useSaveToast, SaveToast } from './settings/SaveToast'
import { readPoints, addPoint } from './settings/restorePoints'
import { changedSettings } from './settings/changedFromDefault'
import { readOverrides } from '../lib/shortcutOverrides'
import { homeStatus, needsYou } from './settings/homeStatus'
import { resolveSection } from './settings/sectionRoute'
import styles from './Settings.module.css'
import Input from '../components/ui/Input'
import Select from '../components/ui/Select'
import Checkbox from '../components/ui/Checkbox'
import Textarea from '../components/ui/Textarea'
import Radio from '../components/ui/Radio'

// Memoized {__html} object — the TOTP screen re-renders on every keystroke of
// the 6-digit code, and React 19 diffs dangerouslySetInnerHTML by OBJECT
// identity, so an inline literal re-parses the QR SVG per keypress.
function TotpQr({ svg }) {
  const html = useMemo(() => ({ __html: svg }), [svg])
  return <div className={styles.totpQrBox} dangerouslySetInnerHTML={html} />
}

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
function formatDate(dateStr) {
  if (!dateStr) return '—'
  return formatETDate(dateStr) || '—'
}

function daysUntil(dateStr) {
  if (!dateStr) return null
  const d = new Date(dateStr)
  if (isNaN(d.getTime())) return null
  const diff = Math.ceil((d.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
  return diff
}

function memberDuration(dateStr) {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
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
function AvatarUpload({ user }) {
  const fileRef = useRef(null)
  const [avatarUrl, setAvatarUrl] = useState(null)
  const [uploading, setUploading] = useState(false)

  const userId = user?.id
  const initial = (user?.display_name || user?.email || '?')[0].toUpperCase()

  useEffect(() => {
    if (!userId) return
    // Check if avatar exists (non-transparent response)
    fetch(`/api/auth/avatar/${userId}`)
      .then(r => {
        if (r.ok && r.headers.get('content-type')?.includes('webp')) {
          setAvatarUrl(`/api/auth/avatar/${userId}?t=${Date.now()}`)
        }
      })
      .catch(() => {})
  }, [userId])

  async function handleUpload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch('/api/auth/avatar', { method: 'POST', body: fd })
      if (res.ok) {
        setAvatarUrl(`/api/auth/avatar/${userId}?t=${Date.now()}`)
      }
    } catch { /* ignore */ }
    finally { setUploading(false) }
    if (fileRef.current) fileRef.current.value = ''
  }

  async function handleRemove() {
    await fetch('/api/auth/avatar', { method: 'DELETE' }).catch(() => {})
    setAvatarUrl(null)
  }

  return (
    <div className={styles.avatarSection}>
      <div className={styles.avatarCircle}>
        {avatarUrl ? (
          <img src={avatarUrl} alt="Avatar" className={styles.avatarImg} />
        ) : (
          <span className={styles.avatarInitials}>{initial}</span>
        )}
      </div>
      <div className={styles.avatarActions}>
        <Input
          ref={fileRef}
          type="file"
          aria-label="Upload a profile photo"
          accept="image/jpeg,image/png,image/webp"
          style={{ display: 'none' }}
          onChange={handleUpload}
        />
        <button
          className={styles.avatarChangeBtn}
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
        >
          {uploading ? 'Uploading...' : 'Change Photo'}
        </button>
        {avatarUrl && (
          <button className={styles.avatarRemoveBtn} onClick={handleRemove}>
            Remove
          </button>
        )}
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
              <Radio
                name="compass-voice"
                aria-label={v.label}
                checked={selected}
                onChange={() => enabled && onChange(v.id)}
                disabled={!enabled}
                onClick={(e) => e.stopPropagation()}
              />
              <span className={styles.voiceName}>{v.label}</span>
              <button
                type="button"
                className={styles.voicePlay}
                onClick={(e) => { e.stopPropagation(); preview(v.id) }}
                disabled={!enabled}
                title={isPlaying ? 'Stop preview' : 'Hear this voice'}
                aria-label={isPlaying ? `Stop ${v.label}` : `Hear ${v.label}`}
              >
                {isPlaying ? '■' : '▶'}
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
function VoicePanel() {
  const [settings, setSettings] = useState(null)
  const [usage, setUsage] = useState(null)
  const [savingMsg, setSavingMsg] = useState('')
  const speedSaveTimerRef = useRef(null)
  const { wakeEnabled, setWakeEnabled } = useVoice()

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
      fetch('/api/voice/settings', { credentials: 'include' }).then(r => r.ok ? r.json() : null),
      fetch('/api/voice/usage', { credentials: 'include' }).then(r => r.ok ? r.json() : null),
    ]).then(([s, u]) => {
      if (cancelled) return
      setSettings(s)
      setUsage(u)
    })
    return () => { cancelled = true }
  }, [])

  if (!settings) {
    return <TileCard icon="compass" title="Compass"><div style={{ opacity: 0.7 }}>Compass voice features require a paid plan.</div></TileCard>
  }

  const update = async (patch) => {
    setSavingMsg('Saving…')
    const r = await fetch('/api/voice/settings', {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (r.ok) {
      const next = await r.json()
      setSettings(next)
      setSavingMsg('Saved ✓')
      setTimeout(() => setSavingMsg(''), 1500)
    } else {
      setSavingMsg('Save failed')
    }
  }

  // Voice list moved to CompassVoicePicker (P3-A unification).
  const usedSec = usage?.mode_a_seconds ?? 0
  const capSec = usage?.cap_seconds ?? null
  const pct = capSec ? Math.min(100, Math.round((usedSec / capSec) * 100)) : 0

  return (
    <TileCard icon="compass" title="Compass">
      <div className={styles.voiceRow}>
        <label className={styles.voiceLabel}>
          <input
            type="checkbox"
            checked={!!settings.enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
          />
          {' '}Compass voice + read-aloud enabled
        </label>
      </div>

      <div className={styles.voiceRow}>
        <label className={styles.voiceLabel}>
          <input
            type="checkbox"
            checked={!!wakeEnabled}
            onChange={(e) => {
              setWakeEnabled(e.target.checked)
              try { localStorage.setItem('voice.wakeEnabled', e.target.checked ? '1' : '0') } catch {}
            }}
          />
          {' '}Wake word: say "Jarvis" — hands-free Compass activation
        </label>
      </div>

      <div className={styles.voiceRow}>
        <label className={styles.voiceLabel}>
          <input
            type="checkbox"
            checked={!!settings.proactive_speak}
            onChange={(e) => update({ proactive_speak: e.target.checked })}
          />
          {' '}Compass can speak proactive alerts (regime flips, tilt, intervention rules)
        </label>
      </div>

      <div className={styles.voiceRow}>
        <span className={styles.voiceLabel}>Voice</span>
        <CompassVoicePicker
          value={settings.voice}
          onChange={(v) => update({ voice: v })}
          enabled={!!settings.enabled}
        />
      </div>

      <div className={styles.voiceRow}>
        <span className={styles.voiceLabel}>Speed</span>
        <Input
          type="range"
          aria-label="Speech speed"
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
        <span className={styles.voiceVal}>{settings.speed.toFixed(2)}×</span>
      </div>

      <div className={styles.voiceRow}>
        <span className={styles.voiceLabel}>This month</span>
        {usage?.uncapped ? (
          <span className={styles.voiceVal}>{Math.round(usedSec / 60)} min · uncapped</span>
        ) : (
          <>
            <div className={styles.voiceMeter}>
              <div className={styles.voiceMeterFill} style={{ width: `${pct}%` }} />
            </div>
            <span className={styles.voiceVal}>
              {Math.round(usedSec / 60)} / {Math.round((capSec || 0) / 60)} min
            </span>
          </>
        )}
      </div>

      <div style={{
        marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)',
      }}>
        <div style={{
          fontSize: 12, fontWeight: 600, color: 'var(--ut-gold, #c9a84c)',
          marginBottom: 8,
        }}>
          Ways to talk to Compass
        </div>
        <ul style={{
          margin: 0, padding: 0, listStyle: 'none',
          display: 'flex', flexDirection: 'column', gap: 7,
          fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5,
        }}>
          <li><strong style={{ color: 'var(--text-bright)' }}><UIcon name="mic" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Dictate</strong> — push-to-talk into any journal text field (notes, thesis, recaps). High-accuracy Whisper transcription with auto-cleanup.</li>
          <li><strong style={{ color: 'var(--text-bright)' }}><UIcon name="compass" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Assist / <UIcon name="mic" size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Talk</strong> — opens a full voice conversation with Compass that already knows the trade, note, or review you're looking at.</li>
          <li><strong style={{ color: 'var(--text-bright)' }}>Floating orb</strong> — bottom-right on every page; tap to speak to Compass from anywhere.</li>
          <li><strong style={{ color: 'var(--text-bright)' }}>Push-to-talk hotkey</strong> — hold the spacebar shortcut for a quick voice question without leaving the keyboard.</li>
          <li><strong style={{ color: 'var(--text-bright)' }}>Wake word</strong> — say "Jarvis" (toggle above) for fully hands-free activation.</li>
          <li><strong style={{ color: 'var(--text-bright)' }}>Read-aloud</strong> — Compass speaks the Morning Wire, UCT 20 picks, post-mortems, and EOD recaps on request.</li>
        </ul>
      </div>

      {savingMsg && <div className={styles.voiceSaveMsg}>{savingMsg}</div>}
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

function ChartSettingsSection({ prefs, setPref }) {
  const cs = useMemo(() => mergeChartSettings(prefs.chart_settings), [prefs.chart_settings])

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
    next.preset = 'custom'
    setPref('chart_settings', JSON.stringify(next))
  }, [cs, setPref])

  // ⭐ A default average is a `movingAverage` INSTANCE now (`maAdoption.js`), so
  // this editor reads and writes it through the adopted instance — the same
  // average the chart draws and the Indicators tab edits.
  const updateOverlay = useCallback((idx, field, value) => {
    const written = writeAverageSlot(cs, idx, field, value)
    if (written === cs) return
    const next = { ...written, preset: 'custom' }
    setPref('chart_settings', JSON.stringify(next))
  }, [cs, setPref])

  const applyPreset = useCallback((key) => {
    const preset = PRESETS[key]
    // ⭐ A1.3 (D5, Q5): the look changes; the member's indicators are kept.
    if (preset) setPref('chart_settings', JSON.stringify(keepIndicatorState(preset.settings, mergeChartSettings(prefs.chart_settings))))
  }, [setPref, prefs.chart_settings])

  const resetToDefaults = useCallback(() => {
    if (confirm('Reset chart appearance to defaults? Your indicators are kept.')) {
      setPref('chart_settings', JSON.stringify(keepIndicatorState(CHART_DEFAULTS, mergeChartSettings(prefs.chart_settings))))
    }
  }, [setPref, prefs.chart_settings])

  return (
    <TileCard icon="chart" title="Chart Settings">
      <div className={styles.section}>

        {/* ── Preset Picker ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Preset Theme</span>
          <div className={styles.themeGrid}>
            {Object.entries(PRESETS).map(([key, p]) => (
              <button
                key={key}
                className={`${styles.themeCard} ${cs.preset === key ? styles.themeCardActive : ''}`}
                onClick={() => applyPreset(key)}
              >
                <span className={styles.themeSwatch}>
                  <span className={styles.themeSwatchColor} style={{ background: p.swatch }} />
                </span>
                <span className={styles.themeCardLabel}>{p.label}</span>
                <span className={styles.themeCardDesc}>{p.desc}</span>
              </button>
            ))}
          </div>
        </div>

        {/* ── Chart Type ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Chart Type</span>
          <div className={styles.chartPills}>
            {CHART_TYPES.map(ct => (
              <button
                key={ct.value}
                className={`${styles.chartPill} ${cs.chartType === ct.value ? styles.chartPillActive : ''}`}
                onClick={() => update('chartType', ct.value)}
              >
                {ct.label}
              </button>
            ))}
          </div>
        </div>

        {/* ── Candle Colors ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Candle Colors</span>
          <div className={styles.chartRow}>
            <ColorPicker label="Up" value={cs.candles.upColor} onChange={v => {
              const next = { ...cs, candles: { ...cs.candles, upColor: v, upBorder: v, upWick: v }, preset: 'custom' }
              setPref('chart_settings', JSON.stringify(next))
            }} />
            <ColorPicker label="Down" value={cs.candles.downColor} onChange={v => {
              const next = { ...cs, candles: { ...cs.candles, downColor: v, downBorder: v, downWick: v }, preset: 'custom' }
              setPref('chart_settings', JSON.stringify(next))
            }} />
          </div>
        </div>

        {/* ── Background & Grid ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Background & Grid</span>
          <div className={styles.chartRow}>
            <ColorPicker label="Background" value={cs.background} onChange={v => update('background', v)} />
            <ColorPicker label="Text" value={cs.textColor} onChange={v => update('textColor', v)} />
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8 }}>
            <ColorPicker label="Grid" value={cs.grid.color} onChange={v => update('grid.color', v)} />
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.grid.visible} onChange={e => update('grid.visible', e.target.checked)} />
              <span>Show grid</span>
            </label>
          </div>
        </div>

        {/* ── Indicators ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Indicators</span>
          {averageSlotView(cs).map((ov, i) => ov && (
            <div key={i} className={styles.overlayRow}>
              <label className={styles.chartToggle}>
                <Checkbox aria-label={`Show moving average ${i + 1}`} checked={ov.enabled} onChange={e => updateOverlay(i, 'enabled', e.target.checked)} />
              </label>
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
        </div>

        {/* ── Volume ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Volume</span>
          <div className={styles.chartRow}>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.volume.visible} onChange={e => update('volume.visible', e.target.checked)} />
              <span>Show volume</span>
            </label>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.volume.hvcEnabled} onChange={e => update('volume.hvcEnabled', e.target.checked)} />
              <span>HVC highlight</span>
            </label>
            <label className={styles.chartToggle} title="Show volume in its own pane below price instead of overlaid on the chart">
              <input type="checkbox" checked={!!cs.volume.separatePane} onChange={e => update('volume.separatePane', e.target.checked)} />
              <span>Separate pane</span>
            </label>
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8 }}>
            <ColorPicker label="Up vol" value={cs.volume.upColor} onChange={v => update('volume.upColor', v)} />
            <ColorPicker label="Down vol" value={cs.volume.downColor} onChange={v => update('volume.downColor', v)} />
          </div>
        </div>

        {/* ── Crosshair ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Crosshair</span>
          <div className={styles.chartRow}>
            <ColorPicker label="Color" value={cs.crosshair.color} onChange={v => update('crosshair.color', v)} />
            <div className={styles.chartRow} style={{ gap: 6 }}>
              <span className={styles.chartMiniLabel}>Style</span>
              <Select
                aria-label="Crosshair style"
                className={styles.overlaySelect}
                value={cs.crosshair.style}
                onChange={e => update('crosshair.style', parseInt(e.target.value))}
              >
                {CROSSHAIR_STYLES.map(s => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </Select>
            </div>
          </div>
        </div>

        {/* ── Watermark ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Watermark</span>
          <div className={styles.chartRow}>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.watermark.visible} onChange={e => update('watermark.visible', e.target.checked)} />
              <span>Show symbol watermark</span>
            </label>
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8, gap: 14, flexWrap: 'wrap' }}>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.watermark.lines.ticker} onChange={e => update('watermark.lines.ticker', e.target.checked)} />
              <span>Ticker</span>
            </label>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.watermark.lines.company} onChange={e => update('watermark.lines.company', e.target.checked)} />
              <span>Company</span>
            </label>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.watermark.lines.sector} onChange={e => update('watermark.lines.sector', e.target.checked)} />
              <span>Sector</span>
            </label>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.watermark.lines.industry} onChange={e => update('watermark.lines.industry', e.target.checked)} />
              <span>Industry</span>
            </label>
            <label className={styles.chartToggle}>
              <input type="checkbox" checked={cs.watermark.lines.theme} onChange={e => update('watermark.lines.theme', e.target.checked)} />
              <span>UCT Theme</span>
            </label>
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8 }}>
            <ColorPicker label="Color" value={cs.watermark.color} onChange={v => update('watermark.color', v)} />
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8, alignItems: 'center' }}>
            <span className={styles.chartMiniLabel}>Opacity</span>
            <Input
              type="range"
              aria-label="Watermark opacity"
              className={styles.opacitySlider}
              min={0}
              max={0.3}
              step={0.01}
              value={cs.watermark.opacity}
              onChange={e => update('watermark.opacity', parseFloat(e.target.value))}
            />
            <span className={styles.chartMiniLabel}>{Math.round(cs.watermark.opacity * 100)}%</span>
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8, alignItems: 'center' }}>
            <span className={styles.chartMiniLabel}>Size</span>
            <Input
              type="range"
              aria-label="Watermark size"
              className={styles.opacitySlider}
              min={0.5}
              max={2}
              step={0.1}
              value={cs.watermark.sizeScale}
              onChange={e => update('watermark.sizeScale', parseFloat(e.target.value))}
            />
            <span className={styles.chartMiniLabel}>{cs.watermark.sizeScale.toFixed(1)}×</span>
          </div>
          <div className={styles.chartRow} style={{ marginTop: 8 }}>
            <button
              type="button"
              className={styles.btn}
              onClick={() => { update('watermark.x', 0.5); update('watermark.y', 0.5) }}
            >
              Reset position to center
            </button>
          </div>
        </div>

        {/* ── Drawing Defaults ── */}
        <div className={styles.chartSubsection}>
          <span className={styles.chartSubLabel}>Drawing Defaults</span>
          <div className={styles.chartRow}>
            <ColorPicker label="Color" value={cs.drawingDefaults.color} onChange={v => update('drawingDefaults.color', v)} />
            <div className={styles.chartRow} style={{ gap: 6 }}>
              <span className={styles.chartMiniLabel}>Width</span>
              <div className={styles.chartPills}>
                {DRAWING_WIDTHS.map(w => (
                  <button
                    key={w}
                    className={`${styles.chartPill} ${cs.drawingDefaults.width === w ? styles.chartPillActive : ''}`}
                    onClick={() => update('drawingDefaults.width', w)}
                    style={{ minWidth: 32 }}
                  >
                    {w}px
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* ── Reset ── */}
        <div className={styles.chartSubsection} style={{ borderTop: '1px solid #2e3127', paddingTop: 12 }}>
          <button className="btn btn-danger" onClick={resetToDefaults} style={{ fontSize: 11 }}>
            Reset All Chart Settings
          </button>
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

  return (
    <TileCard icon="link" title="Referral Program">
      <div className={styles.section}>
        <p className={styles.hint} style={{ marginBottom: 12 }}>
          Share your link and earn rewards when friends subscribe.
        </p>
        <div className={styles.referralLinkBox}>
          <span className={styles.referralLink}>
            uctintelligence.com/signup?ref={referral.code}
          </span>
          <button className={styles.copyBtn} onClick={handleCopy}>
            {copied ? <><UIcon name="check" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Copied</> : 'Copy'}
          </button>
        </div>
        <div className={styles.row} style={{ marginTop: 12 }}>
          <span className={styles.rowLabel}>Successful Referrals</span>
          <span className={styles.rowValue}>
            {referral.successful_referrals || 0}
          </span>
        </div>
        <p className={styles.hint} style={{ marginTop: 12, marginBottom: 8 }}>
          Have a referral code? Enter it here.
        </p>
        <div className={styles.referralLinkBox}>
          <Input
            type="text"
            aria-label="Referral code"
            value={applyCode}
            onChange={e => setApplyCode(e.target.value.toUpperCase())}
            placeholder="ENTER CODE"
            disabled={applyBusy}
            className={styles.referralLink}
            style={{ background: 'transparent', border: 'none', outline: 'none', width: '100%' }}
          />
          <button className={styles.copyBtn} onClick={handleApply} disabled={applyBusy || !applyCode.trim()}>
            {applyBusy ? 'Applying…' : 'Apply'}
          </button>
        </div>
        {applyMsg && (
          <p
            className={styles.hint}
            style={{ marginTop: 6, color: applyMsg.kind === 'success' ? 'var(--profit, #3cb868)' : 'var(--loss, #ef4444)' }}
          >
            {applyMsg.text}
          </p>
        )}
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
      if (r.ok) { setMsg('Session revoked'); load() }
      else setMsg('Could not revoke session')
    } catch { setMsg('Network error') }
    finally { setBusy(false); setTimeout(() => setMsg(''), 2000) }
  }

  const revokeOthers = async () => {
    if (busy) return
    if (!window.confirm('Sign out of every other device? Your current session stays active.')) return
    setBusy(true); setMsg('')
    try {
      const r = await fetch('/api/auth/sessions/revoke-others', { method: 'POST' })
      if (r.ok) {
        const d = await r.json()
        setMsg(`Signed out ${d.revoked || 0} other session${d.revoked === 1 ? '' : 's'}`)
        load()
      } else setMsg('Could not sign out others')
    } catch { setMsg('Network error') }
    finally { setBusy(false); setTimeout(() => setMsg(''), 2500) }
  }

  if (sessions === null) {
    return <div className={styles.section}><span className={styles.hint}>Loading sessions...</span></div>
  }

  return (
    <div className={styles.section}>
      <p className={styles.hint} style={{ marginTop: 0, marginBottom: 12 }}>
        Every device currently signed in to your account. Revoke anything you don't recognize.
      </p>
      <div className={styles.sessionList}>
        {sessions.map(s => {
          const label = deviceLabelFromUA(s.user_agent)
          return (
            <div key={s.short_id} className={`${styles.sessionRow} ${s.is_current ? styles.sessionRowCurrent : ''}`}>
              <span className={styles.sessionIcon}><UIcon name={s.is_current ? 'check' : 'clock'} size={13} /></span>
              <div className={styles.sessionInfo}>
                <div className={styles.sessionLabel}>
                  {label}
                  {s.is_current && <span className={styles.sessionCurrentPill}>This device</span>}
                </div>
                <div className={styles.sessionMeta}>
                  {s.ip_address && <>IP {s.ip_address} · </>}
                  Last seen {s.last_seen_at ? formatETDate(s.last_seen_at) : 'unknown'}
                </div>
              </div>
              {!s.is_current && (
                <button
                  className={styles.btnMuted}
                  onClick={() => revokeOne(s.short_id)}
                  disabled={busy}
                  aria-label={`Revoke ${label}`}
                >
                  Revoke
                </button>
              )}
            </div>
          )
        })}
      </div>
      {sessions.filter(s => !s.is_current).length > 0 && (
        <button className={styles.btn} onClick={revokeOthers} disabled={busy} style={{ marginTop: 12 }}>
          Sign out of all other devices
        </button>
      )}
      {msg && <div className={styles.success} style={{ marginTop: 8 }}>{msg}</div>}
    </div>
  )
}


// ── Two-Factor Authentication (TOTP) ─────────────────────────────────────
//
// Enrollment wizard: QR (or manual key) → confirm a live code → save the 10
// single-use backup codes. Turning it off requires the password AND a valid
// code so a stolen session can't quietly strip the account's second factor.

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
    } catch { setError('Network error'); return null }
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
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'uct-backup-codes.txt'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  if (!st) return <div className={styles.section}><p className={styles.hint} style={{ marginTop: 0 }}>Loading…</p></div>

  // Fresh backup codes on screen — the one time they're visible in plaintext.
  if (stage === 'codes' && backupCodes) {
    return (
      <div className={styles.section}>
        <p className={styles.hint} style={{ marginTop: 0 }}>
          Two-factor is on. These backup codes are your way in if you lose the
          authenticator — <strong>each works once, and this is the only time
          they'll be shown.</strong>
        </p>
        <div className={styles.totpCodesGrid}>
          {backupCodes.map(c => <span key={c} className={styles.totpCodeChip}>{c}</span>)}
        </div>
        <div className={styles.pwActions}>
          <button className={styles.btn} onClick={copyCodes}>{copied ? 'Copied ✓' : 'Copy all'}</button>
          <button className={styles.btnMuted} onClick={downloadCodes}>Download .txt</button>
          <button className={styles.btn} onClick={finishCodes}>I saved them</button>
        </div>
      </div>
    )
  }

  if (stage === 'qr' && setup) {
    return (
      <div className={styles.section}>
        <p className={styles.hint} style={{ marginTop: 0 }}>
          Scan this with your authenticator app (Google Authenticator, 1Password,
          Authy…), then enter the 6-digit code it shows to finish.
        </p>
        <TotpQr svg={setup.qr_svg} />
        <p className={styles.hint}>
          Can't scan? Enter this key manually:{' '}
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
            <button type="submit" className={styles.btn} disabled={busy}>
              {busy ? 'Checking…' : 'Turn on 2FA'}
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
          <span className={styles.totpOnBadge}>● ON</span>
          <span className={styles.hint} style={{ margin: 0 }}>
            Logins ask for an authenticator code · {st.backup_codes_remaining} backup
            code{st.backup_codes_remaining === 1 ? '' : 's'} left
          </span>
        </div>
        {!showDisable && !showRegen && (
          <div className={styles.pwActions} style={{ marginTop: 12 }}>
            <button className={styles.btnMuted} onClick={() => { setShowRegen(true); setCode(''); setError('') }}>
              New backup codes
            </button>
            <button className="btn btn-danger" onClick={() => { setShowDisable(true); setError('') }}>
              Turn off 2FA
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
              <button type="submit" className={styles.btn} disabled={busy}>{busy ? 'Working…' : 'Regenerate'}</button>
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
              <button type="submit" className="btn btn-danger" disabled={busy}>{busy ? 'Working…' : 'Turn off'}</button>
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
      <p className={styles.hint} style={{ marginTop: 0, marginBottom: 12 }}>
        Add a second lock on your account: after your password, logins also ask
        for a 6-digit code from your phone's authenticator app. Even a stolen
        password can't get in alone.
      </p>
      {!st.available && (
        <p className={styles.error}>Two-factor setup is temporarily unavailable.</p>
      )}
      {error && <div className={styles.error} style={{ marginBottom: 10 }}>{error}</div>}
      <button className={styles.btn} onClick={begin} disabled={busy || !st.available}>
        {busy ? 'Preparing…' : 'Enable two-factor authentication'}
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
    } catch { setError('Network error') }
    finally { setSubmitting(false) }
  }

  if (pending?.id) {
    return (
      <div className={styles.section}>
        <p className={styles.hint} style={{ marginTop: 0 }}>
          A deletion request is on file. We'll process it shortly and email
          you when it's done. To cancel, reply to the linked support ticket.
        </p>
      </div>
    )
  }

  return (
    <div className={styles.section}>
      <p className={styles.hint} style={{ marginTop: 0, marginBottom: 12 }}>
        Deleting your account removes your journal, watchlists, tickets, and
        broker connections. Subscriptions are cancelled. This can't be undone.
      </p>
      {!expanded ? (
        <button className="btn btn-danger" onClick={() => setExpanded(true)}>
          Delete my account
        </button>
      ) : (
        <form onSubmit={submit} className={styles.pwForm}>
          <label className={styles.formCheckLabel} htmlFor="danger-reason">Reason (optional)</label>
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
              className="btn btn-danger"
              disabled={submitting || confirmation.trim().toLowerCase() !== 'delete my account' || !password}
            >
              {submitting ? 'Submitting...' : 'Submit deletion request'}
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
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `uct-preferences-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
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
    <TileCard icon="download" title="Preferences Backup">
      <div className={styles.section}>
        <p className={styles.hint} style={{ marginTop: 0, marginBottom: 12 }}>
          Take your theme, chart settings, alert tones, digest schedule, and
          tag labels with you. Import restores them on any account.
        </p>
        <div className={styles.prefRow}>
          <div className={styles.prefLabelGroup}>
            <span className={styles.prefLabel}>Export preferences</span>
            <span className={styles.prefDesc}>Downloads a JSON backup of every preference stored on your account.</span>
          </div>
          <button className={styles.btn} onClick={doExport} disabled={exportBusy}>
            {exportBusy ? 'Exporting...' : 'Download JSON'}
          </button>
        </div>
        <div className={styles.prefRow}>
          <div className={styles.prefLabelGroup}>
            <span className={styles.prefLabel}>Import preferences</span>
            <span className={styles.prefDesc}>Restore a previously downloaded backup. This overwrites the matching preferences.</span>
          </div>
          <button className={styles.btn} onClick={() => inputRef.current?.click()} disabled={importBusy}>
            Choose JSON…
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
              <span className={styles.prefDesc}>Saved automatically on this device: once a day and before every restore.</span>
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
        {msg && <div className={styles.success}>{msg}</div>}
        {err && <div className={styles.error}>{err}</div>}
      </div>
      {confirmData && (
        <div
          className={styles.paletteBackdrop}
          onClick={() => setConfirmData(null)}
          role="dialog"
          aria-label="Confirm preferences import"
        >
          <div className={styles.paletteBox} onClick={e => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <div className={styles.paletteInputWrap} style={{ padding: '18px 18px 10px', borderBottom: 'none' }}>
              <UIcon name="warning" size={16} />
              <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>Overwrite {confirmData.count} preference{confirmData.count === 1 ? '' : 's'}?</span>
            </div>
            <div style={{ padding: '0 18px 6px', fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              This will replace your current values for every preference in
              the backup. Preferences NOT in the backup are left untouched.
              {confirmData.exported_at && (
                <div style={{ marginTop: 8, fontSize: 11 }}>
                  Backup was exported on {new Date(confirmData.exported_at).toLocaleString()}.
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, padding: 14, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
              <button className={styles.btnMuted} onClick={() => setConfirmData(null)} disabled={importBusy}>
                Cancel
              </button>
              <button className={styles.btn} onClick={doImport} disabled={importBusy} style={{ marginLeft: 'auto' }}>
                {importBusy ? 'Importing...' : `Import ${confirmData.count}`}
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
        <div className={styles.paletteInputWrap} style={{ padding: '16px 18px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <UIcon name="gear" size={14} />
          <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>Keyboard shortcuts</span>
          <kbd className={styles.paletteHint}>Esc</kbd>
        </div>
        <div style={{ padding: '4px 10px' }}>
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
          <span>Press <kbd className={styles.paletteHint}>?</kbd> anywhere on Settings to open this list.</span>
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
  { id: 'appearance',    group: 'tools',     label: 'Appearance',         icon: 'color',    desc: 'Theme' },
  { id: 'charts',        group: 'tools',     label: 'Charts',             icon: 'chart',    desc: 'Look, defaults, speed' },
  { id: 'alerts',        group: 'tools',     label: 'Alerts & watches',   icon: 'flag',     desc: 'Indicator alerts, filings, digest, tags' },
  { id: 'compass',       group: 'tools',     label: 'Compass',            icon: 'compass',  desc: 'Voice, memory, documents' },
  { id: 'study',         group: 'tools',     label: 'Notebook & study',   icon: 'book',     desc: 'Study goal, what it remembers' },
  { id: 'connections',   group: 'connected', label: 'Connections',        icon: 'link',     desc: 'Brokers, note apps, capture' },
]
const SECTION_IDS = SECTIONS.map(s => s.id)
const RAIL_GROUPS = [{ id: 'you', label: 'You' }, { id: 'tools', label: 'Tools' }, { id: 'connected', label: 'Connected' }]

// Static index behind the settings search box. `keywords` are matched as a
// substring so word prefixes ("pass" → password) hit too.
const SEARCH_INDEX = [
  { card: 'profile',        section: 'account',     title: 'Profile',                    keywords: 'avatar photo email display name full name member since verified' },
  { card: 'security',       section: 'account',     title: 'Password',                   keywords: 'password change security' },
  { card: 'twoFactor',      section: 'account',     title: 'Two-Factor Authentication',  keywords: '2fa totp two factor authenticator google authy code backup codes qr security lock' },
  { card: 'activeSessions', section: 'account',     title: 'Signed-in devices',          keywords: 'sessions devices browsers logins revoke sign out everywhere lost stolen' },
  { card: 'session',        section: 'account',     title: 'Log Out',                    keywords: 'log out logout sign out session' },
  { card: 'dangerZone',     section: 'account',     title: 'Delete Account',             keywords: 'delete account danger zone close remove wipe permanent goodbye' },
  { card: 'subscription',   section: 'billing',     title: 'Subscription & Billing',     keywords: 'plan pro upgrade cancel invoice payment card stripe renewal price free' },
  { card: 'aiMeters',       section: 'billing',     title: 'AI Allowances',              keywords: 'ai usage limit allowance meter quota remaining ask search compass voice dictation chat explain daily monthly' },
  { card: 'referral',       section: 'billing',     title: 'Referral Program',           keywords: 'referral invite share friends rewards link' },
  { card: 'notifications',  section: 'notifications', title: 'Alert sound & this browser', keywords: 'alert sound tone chime bell browser desktop notification push phone mobile device allow' },
  { card: 'notifyRouting',  section: 'notifications', title: 'Where alerts go',            keywords: 'email push webhook routing suspend pause resume delivery channel' },
  { card: 'notifyLists',    section: 'notifications', title: 'Screener & list alerts',     keywords: 'standing screener spec alerts list 52 week highs confluence accumulation repeat hit' },
  { card: 'privacy',        section: 'privacy',     title: 'Download my data',           keywords: 'export download my data json terms privacy policy' },
  { card: 'deviceSync',     section: 'privacy',     title: 'What Syncs Across Your Devices', keywords: 'sync devices device browser phone laptop account local storage saved where cross-device this browser only drawings columns layout autosave auto-save prebuilt limit limits maximum max grid comparison templates' },
  { card: 'prefsBackup',    section: 'privacy',     title: 'Preferences Backup',        keywords: 'backup restore prefs preferences export import json theme chart tag' },
  { card: 'disclaimers',    section: 'privacy',     title: 'Disclaimers & Attributions', keywords: 'legal advice disclaimer market data tradingview attribution' },
  { card: 'appearance',     section: 'appearance',  title: 'App Theme',                  keywords: 'theme dark oled black light classic custom uct app themes appearance colour color nord navy' },
  { card: 'shortcuts',      section: 'charts',      title: 'Keyboard shortcuts',         keywords: 'keyboard shortcuts hotkeys keys chords timeframe drawing tool custom rebind remap' },
  { card: 'chartPreview',   section: 'charts',      title: 'Chart preview',              keywords: 'preview look how my chart looks colours' },
  { card: 'chartDefaults',  section: 'charts',      title: 'Default chart timeframe',    keywords: 'default timeframe interval daily weekly minute opens charts' },
  { card: 'chartSettings',  section: 'charts',      title: 'Chart Settings',             keywords: 'candles hollow bars line area colors indicators sma ema volume hvc crosshair watermark drawing preset background grid reset' },
  { card: 'fasterCharts',   section: 'charts',      title: 'Faster charts on this device', keywords: 'faster charts speed instant load device on-device store storage disk space 80 mb download data cache automatic off turn off remove delete browser computer' },
  { card: 'joystick',       section: 'charts',      title: 'Joystick',                  keywords: 'joystick hub pad thumb touch gesture fan wheel hide hidden restore turn off disable enable mobile phone' },
  { card: 'indicatorAlerts', section: 'alerts',     title: 'Indicator Alerts',          keywords: 'indicator alert rsi macd chart alerts armed not firing needs attention manager list all symbols' },
  { card: 'filingWatches',  section: 'alerts',      title: 'Filing Watches',             keywords: 'filing watch sec 8-k 10-q edgar filings expiry suspend' },
  { card: 'digest',         section: 'alerts',      title: 'Watchlist Digest',           keywords: 'email digest daily weekly summary watchlist' },
  { card: 'tags',           section: 'alerts',      title: 'Color Tags',                 keywords: 'tag color label ticker right click rename' },
  { card: 'compassPanel',   section: 'compass',     title: 'Compass voice',              keywords: 'voice speed wake word jarvis read aloud proactive dictate talk orb ai coach' },
  { card: 'voiceMemory',    section: 'compass',     title: 'What Compass remembers',     keywords: 'memory facts compass remembers forget' },
  { card: 'voiceDocs',      section: 'compass',     title: 'Compass documents',          keywords: 'upload pdf files knowledge documents' },
  { card: 'voiceInsights',  section: 'compass',     title: 'Compass insights inbox',     keywords: 'proactive insights inbox compass noticed' },
  { card: 'voiceSessions',  section: 'compass',     title: 'Voice Session History',      keywords: 'transcripts past conversations session history', admin: true },
  { card: 'voiceTelemetry', section: 'compass',     title: 'Voice Telemetry',            keywords: 'usage minutes latency telemetry stats', admin: true },
  { card: 'voiceHallucinations', section: 'compass', title: 'Hallucination Audit',       keywords: 'flags mismatch numbers wrong audit re-audit', admin: true },
  { card: 'voiceLearning',  section: 'compass',     title: 'Active Learning',            keywords: 'gaps obsessions memory consolidate learning knowledge', admin: true },
  { card: 'study',          section: 'study',       title: 'Study',                      keywords: 'study daily goal xp reminder streak leaderboard hide me sound haptics journal autopsy drills courses' },
  { card: 'indicatorMemory', section: 'study',      title: 'What Create Indicator remembers', keywords: 'create indicator remembers memory remembered forget moving average kind length cross ask ai choices preferences learn' },
  { card: 'broker',         section: 'connections', title: 'Brokerage Connections',      keywords: 'broker brokerage connect snaptrade robinhood schwab import trades positions sync auto-import' },
  { card: 'noteConnectors', section: 'connections', title: 'Connected Apps',              keywords: 'notes connectors roam craft notion obsidian evernote sync import notebook connect' },
  { card: 'browserCapture', section: 'connections', title: 'Browser Capture',            keywords: 'browser extension capture clip save tweet page chrome' },
  { card: 'personalApi',    section: 'connections', title: 'Personal API & shortcuts',   keywords: 'api token shortcut iphone automation personal' },
  { card: 'sharing',        section: 'connections', title: 'Sharing & publishing',       keywords: 'share link publish public page revoke' },
  { card: 'journalStyles',  section: 'connections', title: 'Notebook templates',         keywords: 'templates journal styles notebook starter' },
  { card: 'inboundEmail',   section: 'connections', title: 'Email to Notebook',          keywords: 'email inbound forward address notebook' },
]

// ── Main Settings Page ──
export default function Settings() {
  const { user, plan, subscription, trial, logout, startCheckout, openPortal, refetch } = useAuth()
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
  const [editingName, setEditingName] = useState(false)
  const [newName, setNewName] = useState('')
  const [editingFullName, setEditingFullName] = useState(false)
  const [newFullName, setNewFullName] = useState('')
  const [nameMsg, setNameMsg] = useState('')

  // ── Section navigation (?section= deep-linkable, back/forward friendly) ──
  const [searchParams, setSearchParams] = useSearchParams()
  const section = resolveSection(searchParams.get('section'), SECTION_IDS)
  const activeSection = SECTIONS.find(s => s.id === section)
  const isAdmin = user?.role === 'admin'
  // Compass's internal tools (telemetry, audits, traces) are for admins only (owner ruling 2026-12-06).
  const searchIndex = useMemo(() => SEARCH_INDEX.filter(e => isAdmin || !e.admin), [isAdmin])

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
  const pushPermission = typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : null
  const homeInput = { user, plan, subscription, prefs, twoFactor, push: pushPermission }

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
  }, [cardParam, section])

  function goCard(sectionId, cardId) {
    setSearchParams(cardId ? { section: sectionId, card: cardId } : { section: sectionId })
  }

  function goResult(r) {
    setQuery('')
    setPaletteOpen(false)
    if (r.section !== section) setSearchParams({ section: r.section })
    setFlashCard(r.card)
    // Wait for the target section to render before scrolling to the card
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(`set-card-${r.card}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }))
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

  const card = (id, node) => (
    <div
      key={id}
      id={`set-card-${id}`}
      className={`${styles.cardAnchor} ${flashCard === id ? styles.cardFlash : ''}`}
    >
      {node}
    </div>
  )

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
      setPwError('Passwords do not match')
      return
    }
    if (pwForm.newPw.length < 8) {
      setPwError('Password must be at least 8 characters')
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
        setPwError(err.detail || 'Failed to change password')
        return
      }
      setPwMsg('Password changed successfully')
      setPwForm({ current: '', newPw: '', confirm: '' })
      setChangingPw(false)
    } catch {
      setPwError('Network error')
    }
  }

  async function handleUpdateField(field, value, setEditing) {
    if (!value.trim()) return
    setNameMsg('')
    try {
      const res = await fetch('/api/auth/update-profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [field]: value.trim() }),
      })
      if (res.ok) {
        setNameMsg('Updated')
        setEditing(false)
        refetch()
      }
    } catch { /* ignore */ }
  }

  // ── Card blocks (grouped into the section map below) ──
  const profileCard = (
        <TileCard icon="user" title="Profile">
          <div className={styles.section}>
            <AvatarUpload user={user} />
            <div className={styles.row}>
              <span className={styles.rowLabel}>Email</span>
              <span className={styles.rowValue}>{user?.email || '—'}</span>
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>Full Name</span>
              {!editingFullName ? (
                <span className={styles.rowValue}>
                  {user?.full_name || '—'}
                  <button
                    className={styles.inlineBtn}
                    onClick={() => { setNewFullName(user?.full_name || ''); setEditingFullName(true) }}
                  >
                    Edit
                  </button>
                </span>
              ) : (
                <span className={styles.rowValue}>
                  <Input
                    type="text"
                    aria-label="Full name"
                    value={newFullName}
                    onChange={e => setNewFullName(e.target.value)}
                    className={styles.inlineInput}
                    autoFocus
                    placeholder="First Last"
                    onKeyDown={e => { if (e.key === 'Enter') handleUpdateField('full_name', newFullName, setEditingFullName); if (e.key === 'Escape') setEditingFullName(false) }}
                  />
                  <button className={styles.inlineBtn} onClick={() => handleUpdateField('full_name', newFullName, setEditingFullName)}>Save</button>
                  <button className={styles.inlineBtnMuted} onClick={() => setEditingFullName(false)}>Cancel</button>
                </span>
              )}
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>Display Name</span>
              {!editingName ? (
                <span className={styles.rowValue}>
                  {user?.display_name || '—'}
                  <button
                    className={styles.inlineBtn}
                    onClick={() => { setNewName(user?.display_name || ''); setEditingName(true) }}
                  >
                    Edit
                  </button>
                </span>
              ) : (
                <span className={styles.rowValue}>
                  <Input
                    type="text"
                    aria-label="Display name"
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    className={styles.inlineInput}
                    autoFocus
                    placeholder="Your public name"
                    onKeyDown={e => { if (e.key === 'Enter') handleUpdateField('display_name', newName, setEditingName); if (e.key === 'Escape') setEditingName(false) }}
                  />
                  <button className={styles.inlineBtn} onClick={() => handleUpdateField('display_name', newName, setEditingName)}>Save</button>
                  <button className={styles.inlineBtnMuted} onClick={() => setEditingName(false)}>Cancel</button>
                </span>
              )}
            </div>
            {nameMsg && <div className={styles.success}>{nameMsg}</div>}
            <div className={styles.row}>
              <span className={styles.rowLabel}>Email Verified</span>
              <span className={styles.rowValue}>
                {user?.email_verified ? (
                  <span className={styles.verifiedBadge}><UIcon name="check" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Verified</span>
                ) : (
                  <span className={styles.unverifiedBadge}><UIcon name="x" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Not verified</span>
                )}
              </span>
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>Member Since</span>
              <span className={styles.rowValue}>
                {formatDate(user?.created_at)}
              </span>
            </div>
            <div className={styles.row}>
              <span className={styles.rowLabel}>Membership Duration</span>
              <span className={styles.rowValue}>
                {memberDuration(user?.created_at)}
              </span>
            </div>
          </div>
        </TileCard>
  )

  const subscriptionCard = (
        <TileCard icon="dollar" title="Subscription & Billing">
          <div className={styles.section}>
            {plan === 'pro' || isComped ? (
              <>
                <div className={styles.planHeader}>
                  <span className={styles.activeDot} />
                  <span className={styles.planTitle}>
                    {isComped ? 'Pro (Complimentary)' : 'Pro — $200/mo'}
                  </span>
                </div>

                <div className={styles.subDetails}>
                  <div className={styles.row}>
                    <span className={styles.rowLabel}>Status</span>
                    <span className={styles.rowValue}>
                      <span className={`${styles.statusPill} ${
                        isCanceling ? styles.statusCanceling :
                        isComped ? styles.statusComped :
                        styles.statusActive
                      }`}>
                        {isCanceling ? 'Canceling' : isComped ? 'Comped' : 'Active'}
                      </span>
                    </span>
                  </div>

                  {!isComped && subscription?.current_period_end && (
                    <>
                      <div className={styles.row}>
                        <span className={styles.rowLabel}>
                          {isCanceling ? 'Access Ends' : 'Next Renewal'}
                        </span>
                        <span className={styles.rowValue}>
                          {formatDate(subscription.current_period_end)}
                          {renewalDays != null && renewalDays >= 0 && (
                            <span className={styles.daysTag}>
                              {renewalDays === 0 ? 'Today' : `in ${renewalDays}d`}
                            </span>
                          )}
                        </span>
                      </div>
                      <div className={styles.row}>
                        <span className={styles.rowLabel}>Billing Cycle</span>
                        <span className={styles.rowValue}>Monthly</span>
                      </div>
                    </>
                  )}
                </div>

                {!isComped && (
                  <>
                    <button className={styles.btn} onClick={handleManageBilling} disabled={billingLoading}>
                      {billingLoading ? 'Loading...' : 'Manage Billing'}
                    </button>
                    <p className={styles.hint}>Update payment method, view invoices, or cancel</p>
                  </>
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

  const securityCard = (
        <TileCard icon="lock" title="Security">
          <div className={styles.section}>
            {!changingPw ? (
              <button className={styles.btn} onClick={() => setChangingPw(true)}>
                Change Password
              </button>
            ) : (
              <form onSubmit={handleChangePassword} className={styles.pwForm}>
                <Input
                  type="password"
                  aria-label="Current password"
                  placeholder="Current password"
                  value={pwForm.current}
                  onChange={e => setPwForm(f => ({ ...f, current: e.target.value }))}
                  className={styles.input}
                  required
                />
                <Input
                  type="password"
                  aria-label="New password"
                  placeholder="New password (min 8 chars)"
                  value={pwForm.newPw}
                  onChange={e => setPwForm(f => ({ ...f, newPw: e.target.value }))}
                  className={styles.input}
                  required
                  minLength={8}
                />
                <Input
                  type="password"
                  aria-label="Confirm new password"
                  placeholder="Confirm new password"
                  value={pwForm.confirm}
                  onChange={e => setPwForm(f => ({ ...f, confirm: e.target.value }))}
                  className={styles.input}
                  required
                />
                {pwError && <div className={styles.error}>{pwError}</div>}
                {pwMsg && <div className={styles.success}>{pwMsg}</div>}
                <div className={styles.pwActions}>
                  <button type="submit" className={styles.btn}>Save</button>
                  <button type="button" className={styles.btnMuted} onClick={() => { setChangingPw(false); setPwError('') }}>Cancel</button>
                </div>
              </form>
            )}
          </div>
        </TileCard>
  )

  // The old "Preferences" card split up (owner's pick B): the theme is Appearance, the opening timeframe is Charts.
  const appearanceCard = (
        <TileCard icon="color" title="App Theme">
          <div className={styles.section}>
            <div className={styles.prefRow} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
              <div className={styles.prefLabelGroup}>
                <span className={styles.prefLabel}>Theme</span>
                <span className={styles.prefDesc}>OLED Black, Classic Dark and Light, or one of the UCT App Themes</span>
              </div>
              <AppThemePicker value={prefs.theme} onChange={v => setPref('theme', v)} />
            </div>
          </div>
        </TileCard>
  )

  const chartDefaultsCard = (
        <TileCard icon="clock" title="Defaults">
          <div className={styles.section}>
            <div className={styles.prefRow}>
              <div className={styles.prefLabelGroup}>
                <span className={styles.prefLabel}>Default Chart Timeframe</span>
                <span className={styles.prefDesc}>Opens charts in this view by default</span>
              </div>
              <Select
                aria-label="Default chart timeframe"
                className={styles.prefSelect}
                value={prefs.default_chart_tf}
                onChange={e => setPref('default_chart_tf', e.target.value)}
              >
                {TF_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </div>
          </div>
        </TileCard>
  )

  // Notifications (owner's pick B, 2026-12-06): the tones are a click-to-hear picker; this browser's permission is
  // stated in place (no alert() dialogs); routing, standing and list alerts are their own cards below.
  const notificationsCard = (
        <TileCard icon="bell" title="Sound & this browser">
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

  const notifyRoutingCard = (
        <TileCard icon="link" title="Where alerts go">
          <AlertRoutingPanel />
        </TileCard>
  )

  const notifyListsCard = (
        <TileCard icon="flag" title="Screener & list alerts">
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
    <TileCard icon="document" title="Filing Watches">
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
        <TileCard icon="bell" title="Indicator Alerts">
          <IndicatorAlertManager />
        </TileCard>
  )

  const digestCard = (
        <TileCard icon="document" title="Watchlist Digest">
          <div className={styles.section}>
            <div className={styles.prefRow}>
              <div className={styles.prefLabelGroup}>
                <span className={styles.prefLabel}>Email Digest</span>
                <span className={styles.prefDesc}>Receive a performance summary of your watchlists</span>
              </div>
              <Select
                aria-label="Watchlist email digest"
                className={styles.select}
                value={prefs.watchlist_digest ? JSON.parse(prefs.watchlist_digest || '{}').frequency || 'off' : 'off'}
                onChange={e => {
                  const freq = e.target.value
                  fetch('/api/watchlists/digest-settings', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ frequency: freq }),
                  })
                  setPref('watchlist_digest', JSON.stringify({ frequency: freq }))
                }}
              >
                <option value="off">Off</option>
                <option value="daily">Daily (5 PM ET)</option>
                <option value="weekly">Weekly (Fri 5 PM ET)</option>
              </Select>
            </div>
          </div>
        </TileCard>
  )

  const tagsCard = (
        <TileCard icon="tag" title="Color Tags">
          <div className={styles.section}>
            <span className={styles.prefDesc} style={{ marginBottom: 12, display: 'block' }}>
              Customize tag names. Right-click any ticker to assign a color.
            </span>
            {tagColors.map(tc => (
              <div key={tc.key} className={styles.prefRow}>
                <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: tc.hex, marginRight: 10, flexShrink: 0 }} />
                <Input
                  aria-label={`Label for the ${tc.key} tag`}
                  className={styles.tagLabelInput}
                  defaultValue={tc.label}
                  placeholder={tc.label}
                  maxLength={32}
                  onBlur={e => {
                    const val = e.target.value.trim()
                    if (val) setTagLabel(tc.key, val)
                    else e.target.value = tc.label
                  }}
                  onKeyDown={e => { if (e.key === 'Enter') e.target.blur() }}
                />
              </div>
            ))}
          </div>
        </TileCard>
  )

  const privacyCard = (
        <TileCard icon="shield" title="Data & Privacy">
          <div className={styles.section}>
            <div className={styles.prefRow}>
              <div className={styles.prefLabelGroup}>
                <span className={styles.prefLabel}>Export all my data</span>
                <span className={styles.prefDesc}>Download your watchlists, journal, trades, and settings as JSON — your data leaves with you, always. (Screenshot attachments download individually from each trade.)</span>
              </div>
              <button className={styles.btn} onClick={async () => {
                try {
                  const res = await fetch('/api/auth/export-data')
                  if (!res.ok) return
                  const blob = await res.blob()
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement('a')
                  a.href = url
                  a.download = `uct-data-${new Date().toISOString().slice(0, 10)}.json`
                  a.click()
                  URL.revokeObjectURL(url)
                } catch { /* ignore */ }
              }}>
                Download
              </button>
            </div>
            <div className={styles.linksRow} style={{ marginTop: 8 }}>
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
        <TileCard icon="document" title="Disclaimers & Attributions">
          <div className={styles.section}>
            <p className={styles.legalIntro}>
              UCT Intelligence (a product of Uncharted Territory) is a market
              research and education platform. The summary below is a starting
              point — a full, versioned disclaimer page is on the way.
            </p>

            <div className={styles.legalBlock}>
              <p className={styles.legalHeading}>Not Investment Advice</p>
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
              <p className={styles.legalHeading}>Market Data</p>
              <p className={styles.legalText}>
                Quotes, fundamentals, and historical bars are sourced from
                third-party providers and may be delayed, incomplete, or
                inaccurate. Data is not guaranteed and must not be relied upon
                for trade execution or as the sole basis for any decision.
              </p>
            </div>

            <div className={styles.legalBlock}>
              <p className={styles.legalHeading}>Charting & Attributions</p>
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

            <div className={styles.linksRow} style={{ marginTop: 14 }}>
              <a href="/terms" className={styles.footerLink}>Terms of Service</a>
              <span className={styles.linkDivider}>·</span>
              <a href="/privacy" className={styles.footerLink}>Privacy Policy</a>
            </div>
          </div>
        </TileCard>
  )

  const sessionCard = (
        <TileCard icon="unlock" title="Session">
          <div className={styles.section}>
            <button className="btn btn-danger" onClick={handleLogout}>
              Log Out
            </button>
          </div>
        </TileCard>
  )

  const twoFactorCard = (
    <TileCard icon="shield" title="Two-Factor Authentication">
      <TwoFactorPanel />
    </TileCard>
  )

  const activeSessionsCard = (
    <TileCard icon="clock" title="Active Sessions">
      <ActiveSessionsPanel />
    </TileCard>
  )

  const dangerZoneCard = (
    <TileCard icon="warning" title="Danger Zone">
      <DangerZonePanel />
    </TileCard>
  )

  // ── Section map — which cards render under each rail entry ──
  const sectionCards = {
    account: [
      card('profile', profileCard),
      card('security', securityCard),
      card('twoFactor', twoFactorCard),
      card('activeSessions', activeSessionsCard),
      card('session', sessionCard),
      card('dangerZone', dangerZoneCard),
    ],
    billing: [
      card('subscription', subscriptionCard),
      card('aiMeters', <AiMetersCard />),
      card('referral', <ReferralSection />),
    ],
    notifications: [
      card('notifications', notificationsCard),
      card('notifyRouting', notifyRoutingCard),
      card('notifyLists', notifyListsCard),
    ],
    privacy: [
      card('privacy', privacyCard),
      // TERM-076: rendered from the persistence census manifest, never typed.
      card('deviceSync', <DeviceSyncCard />),
      card('prefsBackup', <PreferencesBackupCard />),
      card('disclaimers', disclaimersCard),
    ],
    appearance: [
      card('appearance', appearanceCard),
    ],
    charts: [
      card('chartPreview', <TileCard icon="chart" title="Your charts"><div className={styles.chartPreview}><ChartPreview settings={mergeChartSettings(prefs.chart_settings)} /></div><p className={styles.prefDesc}>Drawn from your settings below: change a colour, the type, grid or volume and it redraws here. The ⚙ on any chart edits the same settings.</p></TileCard>),
      card('chartDefaults', chartDefaultsCard),
      card('chartSettings', <ChartSettingsSection prefs={prefs} setPref={setPref} />),
      // The on-device bar store's own switch, per browser (never a server preference): Automatic / Off.
      card('fasterCharts', <FasterChartsCard />),
      // Phase 2.5: the ONE Phase 4 control pulled forward, so a persistent
      // "Hide joystick" has a real re-enable path beside it.
      card('joystick', <JoystickSettingsCard />),
      card('shortcuts', <TileCard icon="document" title="Keyboard shortcuts"><ShortcutsCard overrides={prefs.shortcut_overrides} onSet={(command, chord) => setPrefMerged('shortcut_overrides', (cur) => { const o = { ...readOverrides(cur) }; if (chord) o[command] = chord; else delete o[command]; return o })} /></TileCard>),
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
  const adminCompassCards = [
    card('voiceSessions', <TileCard icon="clock" title="Voice Session History (admin)"><VoiceSessionsPanel /></TileCard>),
    card('voiceTelemetry', <TileCard icon="chart" title="Voice Telemetry (admin)"><VoiceTelemetryPanel /></TileCard>),
    card('voiceHallucinations', <TileCard icon="warning" title="Hallucination Audit (admin)"><VoiceHallucinationsPanel /></TileCard>),
    card('voiceLearning', <TileCard icon="sparkle" title="Active Learning (admin)"><VoiceLearningPanel /></TileCard>),
  ]

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.heading}>Settings</h1>
        <div className={styles.headerRight}>
          <button
            className={styles.kbdBtn}
            onClick={() => setPaletteOpen(true)}
            title="Jump to any setting"
            aria-label="Open command palette"
          >
            <UIcon name="search" size={12} />
            <span>Jump to…</span>
            {/* S14 (audit 2026-11-05): this said ⌘K on every machine; Windows and Linux press Ctrl+K. */}
            <kbd className={styles.kbdKey}>{paletteChordLabel()}</kbd>
          </button>
          {/* Tier 2 review minor 15: ONE "?" here too. This was a second "?" (shortcuts only) beside the corner one;
              it is now THE Help button (the one Help menu, whose "Keyboard shortcuts" row opens this page's list),
              and the corner "?" steps aside while it is on screen. `?` still opens the list directly. */}
          <button
            ref={helpBtnRef}
            className={styles.kbdIconBtn}
            onClick={openHelp}
            title="Help (? for keyboard shortcuts)"
            aria-label="Help"
            aria-haspopup="menu"
          >
            <kbd className={styles.kbdKey}>?</kbd>
          </button>
          <button className={styles.supportLink} onClick={() => navigate('/support', { state: { from: '/settings' } })}>
            <UIcon name="chat" size={13} />
            Need help? Open Support
          </button>
        </div>
      </div>

      <div className={styles.layout}>
        <nav className={styles.rail} aria-label="Settings sections">
          <div className={styles.railSearchWrap}>
            <input
              ref={railSearchRef}
              className={styles.railSearch}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search settings…  ( / )"
              aria-label="Search settings"
            />
            {results !== null && (
              <div className={styles.searchResults}>
                {results.length === 0 ? (
                  <div className={styles.searchEmpty}>No settings match "{query.trim()}"</div>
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
              <UIcon name="dashboard" size={14} />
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
                    <UIcon name={s.icon} size={14} />
                    <span>{s.label}</span>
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
              status={homeStatus(homeInput)}
              needs={needsYou(homeInput)}
              user={user}
              planLine={homeStatus(homeInput).billing.join(' · ')}
              onGo={(id, cardId) => (cardId ? goCard(id, cardId) : goSection(id))}
              changed={changedSettings(prefs)}
              onReset={(key, value) => RESET[key]?.(value)}
            />
          ) : (
            <>
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>{activeSection.label}</h2>
                <span className={styles.sectionDesc}>{activeSection.desc}</span>
              </div>
              {sectionCards[section]}
              {section === 'compass' && isAdmin && (
                <>
                  <div className={styles.adminCap}>Admin only</div>
                  {adminCompassCards}
                </>
              )}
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
  )
}

// This browser's notification permission, said in place (it replaced two alert() dialogs). A blocked browser can only
// be unblocked by the member in the browser's own site settings, so that state explains instead of offering a button.
function BrowserAlertsRow() {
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
    <div className={styles.prefRow}>
      <div className={styles.prefLabelGroup}>
        <span className={styles.prefLabel}>Notifications on this browser</span>
        <span className={styles.prefDesc} role="status">{text}</span>
      </div>
      {perm === 'default' && <button type="button" className={styles.btn} onClick={ask}>Allow</button>}
    </div>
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

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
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
          <UIcon name="search" size={14} />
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
        <div className={styles.paletteResults}>
          {results.length === 0 ? (
            <div className={styles.paletteEmpty}>No settings match "{q.trim()}"</div>
          ) : results.map((r, i) => {
            const sec = SECTIONS.find(s => s.id === r.section)
            return (
              <button
                key={r.card}
                className={`${styles.paletteResult} ${i === idx ? styles.paletteResultActive : ''}`}
                onMouseEnter={() => setIdx(i)}
                onClick={() => onPick(r)}
              >
                {sec && <UIcon name={sec.icon} size={13} />}
                <span className={styles.paletteResultTitle}>{r.title}</span>
                <span className={styles.paletteResultSection}>{sec?.label}</span>
              </button>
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
