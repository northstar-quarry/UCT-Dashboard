// The controls of what is read aloud: play, seek, voice, speed, stop. A file of its own because every page carries the audio
// element and its rules (AudioPlayerBar.jsx) and few of them ever read anything aloud: this comes with the first clip, while
// that is being prepared.
import UIcon from '../ui/UIcon'
import ChoiceMenu from '../chart/ChoiceMenu'
import styles from './AudioPlayerBar.module.css'

const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0].map((s) => ({ value: s, label: `${s}×` }))
// OpenAI TTS voices (api/services/voice_settings_service.ALLOWED_VOICES).
const VOICES = [
  ['alloy', 'Alloy'], ['ash', 'Ash'], ['ballad', 'Ballad'], ['coral', 'Coral'],
  ['echo', 'Echo'], ['sage', 'Sage'], ['shimmer', 'Shimmer'], ['verse', 'Verse'],
].map(([value, label]) => ({ value, label }))
const SKIP = 15

function fmtTime(s) {
  if (!Number.isFinite(s) || s < 0) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

export default function AudioControls({ voice, currentTime, duration, voiceName, skip, onSeek, onVoiceChange, onSpeedChange }) {
  const isPlaying = voice.status === 'playing'
  const isLoading = voice.status === 'loading'
  const seekable = Number.isFinite(duration) && duration > 0
  const seekMax = seekable ? duration : 0
  return (
    <div className={styles.bar} role="region" aria-label="Audio playback" data-menus="theme">
      <button
        type="button"
        className={`${styles.iconBtn} ${styles.skipBtn}`}
        onClick={() => skip(-SKIP)}
        disabled={isLoading}
        aria-label="Back 15 seconds"
        title="Back 15 seconds"
      >
        <UIcon name="skipBack" size={16} gold={false} />
      </button>

      <button
        type="button"
        className={styles.iconBtn}
        onClick={() => (isPlaying ? voice.pause() : voice.resume())}
        disabled={isLoading}
        aria-label={isPlaying ? 'Pause' : 'Play'}
      >
        {isLoading ? '…' : <UIcon name={isPlaying ? 'pause' : 'play'} size={16} gold={false} />}
      </button>

      <button
        type="button"
        className={`${styles.iconBtn} ${styles.skipBtn}`}
        onClick={() => skip(SKIP)}
        disabled={isLoading}
        aria-label="Forward 15 seconds"
        title="Forward 15 seconds"
      >
        <UIcon name="skipForward" size={16} gold={false} />
      </button>

      <div className={styles.label}>
        {voice.trackLabel || 'Audio'}
        {isLoading && <span className={styles.loadingTag}> · preparing…</span>}
      </div>

      <span className={styles.time}>{fmtTime(currentTime)}</span>
      <input
        className={styles.seek}
        type="range"
        min={0}
        max={seekMax}
        step="0.1"
        value={Math.min(currentTime, seekMax)}
        onChange={onSeek}
        disabled={!seekable}
        aria-label="Seek"
      />
      <span className={styles.time}>{seekable ? fmtTime(duration) : '--:--'}</span>

      <ChoiceMenu
        btnClassName={styles.voiceSel}
        options={VOICES}
        value={voiceName}
        onChange={onVoiceChange}
        // Re-reading needs a track to re-read; mid-prepare there isn't
        // one yet, so a change here would either no-op or replay the
        // PREVIOUS track and cancel the pending one.
        disabled={isLoading}
        ariaLabel="Reader voice"
        title="Reader voice"
      />

      <ChoiceMenu options={SPEEDS} value={voice.speed} onChange={onSpeedChange} ariaLabel="Playback speed" title="Playback speed" />

      <button
        type="button"
        className={`${styles.iconBtn} ${styles.stopBtn}`}
        onClick={voice.stop}
        aria-label="Stop"
        title="Stop"
      >
        <UIcon name="x" size={16} gold={false} />
      </button>
    </div>
  )
}
