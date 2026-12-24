import styles from './scan/ScanDeck.module.css'

// The scan day's two options, under the date they are about (owner 2026-11-19). Signature chips:
// a chip that is on is soft-filled with a gold icon (no underline, owner 2026-11-20).
export default function DayTools({ markDay, replay, onToggle, canReplay = true }) {
  return (
    <div className={styles.dayTools} role="group" aria-label="This day on the charts">
      <button type="button" className={styles.dayChip} aria-pressed={!!markDay}
        onClick={() => onToggle('markDay', !markDay)}
        title="Mark day: paint this day's candle white (black on a light chart) on every chart here, so it stands out">
        <span aria-hidden="true">◐</span>Mark day
      </button>
      <button type="button" className={styles.dayChip} aria-pressed={!!replay} data-mode="replay"
        disabled={!canReplay}
        onClick={() => onToggle('replay', !replay)}
        title={canReplay
          ? "Replay from this day: every chart here ends on this day, as if it were today. Stays on for the next drill until you turn it off"
          : 'Replay needs a past session'}>
        {/* drawn, not U+23EE: iPhone and iPad paint that character as a blue emoji */}
        <span aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor" style={{ display: 'block' }}>
            <path d="M1 3h2v10H1zM9 3v10L3.5 8zM15 3v10L9.5 8z" />
          </svg>
        </span>Replay
      </button>
    </div>
  )
}
