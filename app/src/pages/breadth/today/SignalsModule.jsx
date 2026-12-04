/**
 * Signals — the rail module, VISUAL FIRST (owner 2026-12-02: the text version was "really overwhelming: a lot of
 * numbers, confusing"). Every signal is a tile in a two-column grid, no number on it:
 *
 *   fired today  the tile is lit (a soft fill and a bright dot)
 *   not yet      a small ring fills with how close it is (the Event Ledger's own line, signalsModel prox.pct)
 *   no reading   a quiet dashed tile
 *
 * A click (or Enter) on a tile opens its card: what the signal is, today's reading, what it still needs (a Follow-
 * Through Day lists its four conditions), when it last fired and what the S&P did after past firings. The words only
 * when asked. Everything is `signalsModel.js` — nothing here invents a threshold.
 */
import { useMemo } from 'react'
import { fmtShort } from '../signature/sigFormat'
import { signalsModel } from './signalsModel'
import InfoDot, { InfoFollow, InfoRow } from './InfoDot'
import styles from './RailModules.module.css'

const cap = t => (t ? t[0].toUpperCase() + t.slice(1) : t)

/** How close, as a ring (r 6.5 → circumference ≈ 40.8). */
function Ring({ pct }) {
  const C = 2 * Math.PI * 6.5
  const p = Math.max(0, Math.min(1, pct ?? 0))
  return (
    <svg className={styles.ring} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" className={styles.ringTrack} />
      {p > 0 && <circle cx="8" cy="8" r="6.5" className={styles.ringFill} strokeDasharray={`${(p * C).toFixed(2)} ${C.toFixed(2)}`} transform="rotate(-90 8 8)" />}
    </svg>
  )
}

function SignalCard({ e, sessions, state }) {
  const p = e.prox
  return (
    <>
      <p>{e.definition}</p>
      {state === 'fired' && <InfoRow k="Today">{e.provisional ? 'Fired, live: confirms at the close' : 'Fired'}</InfoRow>}
      {p?.reading && <InfoRow k={state === 'fired' ? 'Reading' : 'Today'}>{p.reading}</InfoRow>}
      {state !== 'fired' && p?.steps ? (
        <InfoRow k="Needs">
          <span className={styles.cardSteps}>
            {p.steps.map(s => (
              <span key={s.key} data-met={s.met || undefined}>{s.met ? '✓' : '○'} {s.label} {s.value}{s.met ? '' : ` (needs ${s.need})`}</span>
            ))}
          </span>
        </InfoRow>
      ) : state !== 'fired' && p?.line ? (
        <InfoRow k="Fires">{cap(p.line.replace(/^fires\s+/i, ''))}</InfoRow>
      ) : null}
      <InfoRow k="Last fired">{e.lastDate ? `${fmtShort(e.lastDate)} · ${e.sessionsAgo} session${e.sessionsAgo === 1 ? '' : 's'} ago` : `Not in the last ${sessions} sessions`}</InfoRow>
      <InfoFollow rows={e.forward} />
    </>
  )
}

function Tile({ e, state, sessions }) {
  const pct = Math.round((e.prox?.pct ?? 0) * 100)
  const label = state === 'fired' ? `${e.label}: fired today` : state === 'off' ? `${e.label}: no reading today` : `${e.label}: ${pct}% of the way to firing`
  return (
    <li className={styles.tileCell} data-testid={`signal-${e.key}`} data-state={state === 'fired' ? 'fired' : state === 'off' ? 'unavailable' : 'building'}>
      <InfoDot title={e.label} label={label} className={styles.tile}
               face={(
                 <>
                   {state === 'fired' ? <span className={styles.litDot} aria-hidden="true" />
                     : state === 'off' ? <span className={styles.offDot} aria-hidden="true" /> : <Ring pct={e.prox?.pct} />}
                   <span className={styles.tileName}>{e.label}</span>
                   {state === 'building' && <span className={styles.srOnly}>{pct}%</span>}
                 </>
               )}>
        <SignalCard e={e} sessions={sessions} state={state} />
      </InfoDot>
    </li>
  )
}

export default function SignalsModule({ data, head, open }) {
  const { signalRows, windowRows } = data
  const model = useMemo(() => signalsModel(signalRows ?? [], windowRows ?? signalRows ?? []), [signalRows, windowRows])
  const { fired, building, unavailable, sessions } = model
  // closeness decides how a tile reads; the grid keeps fired first, then the closest
  const tiles = [
    ...fired.map(e => ({ e, state: 'fired' })),
    ...building.map(e => ({ e, state: e.prox ? 'building' : 'off' })),
    ...unavailable.map(e => ({ e, state: 'off' })),
  ]
  return (
    <div data-testid="signals-today">
      {head(fired.length ? `${fired.length} fired` : 'None fired')}
      {open && (!sessions ? (
        <div className={styles.quiet}>No sessions loaded to scan.</div>
      ) : (
        <ul className={styles.tiles} aria-label="Signals">
          {tiles.map(t => <Tile key={t.e.key} e={t.e} state={t.state} sessions={sessions} />)}
        </ul>
      ))}
    </div>
  )
}
