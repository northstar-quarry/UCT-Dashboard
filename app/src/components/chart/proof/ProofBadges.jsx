// app/src/components/chart/proof/ProofBadges.jsx
//
// ⭐⭐ G10 (pillar 5) — the ONE renderer of an indicator's three proofs (verdict, point in time, repaint). Every
// surface mounts this; none computes a proof. The proofs are `engine/proofBadges.proofOf`; the TradingView half is
// `engine/tvVerdictClient`, subscribed here so the verdict moves from "checking" to the served answer.
//
// Two shapes: `compact` (three chips, each with its full sentence as the title: library rows, cards) and the full
// list (the legend's About page, the Builder, a shared indicator's page). Text always; colour never alone.
import { useEffect, useMemo, useState } from 'react'
import UIcon from '../../ui/UIcon'
import { proofOf, pineIdentityOf, VERDICT, PIT, PIT_SENTENCE, NOT_CHECKED } from '../engine/proofBadges'
import { tvVerdictFor, onTvVerdictChange } from '../engine/tvVerdictClient'
import { withoutGuardIds } from '../engine/ast/guardIdText'
import { symTickersOf } from '../engine/otherSymbols'
import { isMemberSeriesTicker, ensureMemberSeriesCatalog, onMemberSeriesChange } from '../engine/memberSeries'
import styles from './ProofBadges.module.css'

/** The proofs for `def`, with the served TradingView answer kept current. */
export function useProof(def, { blocked = null, servedHistory = null } = {}) {
  const identity = useMemo(() => {
    try { return pineIdentityOf(def) } catch { return null }
  }, [def])
  const [tick, setTick] = useState(0)
  useEffect(() => (identity ? onTvVerdictChange(() => setTick((n) => n + 1)) : undefined), [identity])
  // ⭐ H1 (2026-11-29) — an indicator reading the member's own data names where each series' history begins: the
  // member's catalog is asked once, and the proof re-reads it when it lands
  const readsMine = useMemo(() => {
    try { return symTickersOf(def).some((t) => isMemberSeriesTicker(t)) } catch { return false }
  }, [def])
  useEffect(() => {
    if (!readsMine) return undefined
    const off = onMemberSeriesChange(() => setTick((n) => n + 1))
    ensureMemberSeriesCatalog()
    return off
  }, [readsMine])
  const tv = identity ? tvVerdictFor(identity) : null
  const historyKey = Array.isArray(servedHistory) ? servedHistory.join('\u0001') : ''
  return useMemo(
    () => proofOf(def, { tv, blocked, servedHistory: Array.isArray(servedHistory) ? servedHistory : [] }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [def, tv, tick, blocked, historyKey],
  )
}

const VERDICT_ICON = { [VERDICT.MATCHES_TV]: 'check', [VERDICT.COMPUTED]: 'graph', [VERDICT.NOT_YET]: 'clock' }
const PIT_TEXT = { [PIT.YES]: 'Point-in-time', [PIT.NO]: 'Not point-in-time', [PIT.NOT_CHECKED]: 'Point-in-time: not checked' }
const PIT_ICON = { [PIT.YES]: 'shield', [PIT.NO]: 'warning', [PIT.NOT_CHECKED]: 'info' }
const clean = (s) => withoutGuardIds(String(s || ''))

function verdictTitle(v) {
  if (v.kind === VERDICT.COMPUTED) {
    return [v.detail, ...(v.history || []), v.tv].filter(Boolean).map(clean).join(' ')
  }
  return clean(v.detail)
}

function repaintTitle(r) {
  if (r.plots && r.plots.length) return r.plots.map((p) => `${p.label}: ${clean(p.sentence)}`).join(' ')
  if (r.mode === NOT_CHECKED) return `Not checked: ${clean(r.why)}`
  return clean(r.why)
}

export default function ProofBadges({ def, compact = false, blocked = null, servedHistory = null, className = '' }) {
  const proof = useProof(def, { blocked, servedHistory })
  const { verdict: v, pointInTime: pit, repaint: r } = proof
  const repaintWarn = r.mode === 'preview-repaints' || r.mode === 'repaints'
  const repaintText = r.plots && r.plots.length && !compact ? `${r.text}: ${r.plots.map((p) => p.label).join(', ')}` : r.text
  const pitTitle = pit.state === PIT.YES ? `${PIT_SENTENCE} ${clean(pit.why)}` : clean(pit.why)
  const common = {
    'data-proof': '',
    'data-verdict': v.kind,
    'data-point-in-time': pit.state,
    'data-repaint-label': r.mode,
  }
  if (compact) {
    return (
      <span className={`${styles.row} ${className}`} {...common}>
        <span className={styles.chip} data-proof-part="verdict" title={verdictTitle(v)}>
          <UIcon name={VERDICT_ICON[v.kind]} size={11} gold={false} />{v.label}
        </span>
        <span className={styles.chip} data-proof-part="point-in-time" data-tone={pit.state === PIT.NO ? 'warn' : undefined} title={pitTitle}>
          <UIcon name={PIT_ICON[pit.state]} size={11} gold={false} />{PIT_TEXT[pit.state]}
        </span>
        <span className={styles.chip} data-proof-part="repaint" data-tone={repaintWarn ? 'warn' : undefined} title={repaintTitle(r)}>
          <UIcon name="refresh" size={11} gold={false} />{r.text}
        </span>
      </span>
    )
  }
  return (
    <ul className={`${styles.list} ${className}`} {...common} aria-label="Proof">
      <li className={styles.item} data-proof-part="verdict">
        <UIcon name={VERDICT_ICON[v.kind]} size={12} gold={false} />
        <span>
          <strong>{v.label}</strong>
          <span className={styles.sub}>{clean(v.detail)}</span>
          {v.kind === VERDICT.COMPUTED && (v.history || []).map((h) => <span key={h} className={styles.sub}>{clean(h)}</span>)}
          {v.kind === VERDICT.COMPUTED && v.tv ? <span className={styles.sub} data-proof-tv="">{clean(v.tv)}</span> : null}
        </span>
      </li>
      <li className={styles.item} data-proof-part="point-in-time" data-tone={pit.state === PIT.NO ? 'warn' : undefined}>
        <UIcon name={PIT_ICON[pit.state]} size={12} gold={false} />
        <span>
          <strong>{PIT_TEXT[pit.state]}</strong>
          <span className={styles.sub}>{pit.state === PIT.YES ? PIT_SENTENCE : clean(pit.why)}</span>
        </span>
      </li>
      <li className={styles.item} data-proof-part="repaint" data-tone={repaintWarn ? 'warn' : undefined}>
        <UIcon name="refresh" size={12} gold={false} />
        <span>
          <strong>{repaintText}</strong>
          <span className={styles.sub}>{repaintTitle(r)}</span>
        </span>
      </li>
    </ul>
  )
}
