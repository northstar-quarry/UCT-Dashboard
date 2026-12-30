/**
 * Portfolio attention — what is new with the names the member holds, a row each (Portfolio/Position Intelligence Convergence
 * V1, Part B3; click-through by Attention Signal Propagation V1).
 *
 * Read-only, deterministic: GET /api/j2/positions/attention reuses watchlist_intelligence.get_intelligence_for_symbols() over the
 * held symbols, and this shows its facts as they come. No synthesis, no LLM call.
 *
 * A name nothing happened to has no row, and without a row there is no list. A name that could not be checked in full says so.
 * Each row opens the position's own page, which reads the same facts and also names their source.
 */

import { useContext } from 'react'
import { Link } from 'react-router-dom'
import useJ2PositionsAttention from '../hooks/useJ2PositionsAttention'
import { factDay, factSource } from '../../../lib/attentionWords'
import { BoardPartContext } from '../lib/tabHotkey'
import LoadFailed from './LoadFailed'
import p from './pageParts.module.css'
import styles from './PortfolioAttentionBanner.module.css'

const OLD = { stale: 'out of date', degraded: 'may be out of date' }

export default function PortfolioAttentionBanner() {
  const onBoard = useContext(BoardPartContext)
  const { attention, isLoading, error, retry } = useJ2PositionsAttention()

  // A read that failed is not "nothing new" (S8 / Attention Freshness Propagation V1).
  if (error) {
    return <div data-testid="portfolio-attention-banner"><LoadFailed compact what="what is new with your positions" error={error} onRetry={retry} /></div>
  }
  const rows = Object.entries(attention || {}).filter(([, entry]) => entry?.facts?.length || (entry?.status && entry.status !== 'ok'))
  if (isLoading || rows.length === 0) return null

  return (
    <section className={onBoard ? undefined : p.card} aria-label="New with your positions" data-testid="portfolio-attention-banner">
      <h4 className={styles.name}>New with your positions</h4>
      <div className={styles.rows}>
        {rows.map(([sym, entry]) => {
          const { composite_rating: rating, rs_rank: rs } = entry.context || {}
          return (
            <Link key={sym} to={`/journal-2-0/position/${encodeURIComponent(sym)}`} className={styles.row} data-testid={`attention-card-${sym}`}>
              <b>{sym}</b>
              <span className={styles.facts}>
                {(entry.facts || []).map((f, i) => (
                  <span key={`${f.kind}-${i}`} title={f.source || f.freshness ? `Source: ${factSource(f)}` : undefined}>
                    {f.label}
                    {/* the fact's own day, never the clock's */}
                    {f.as_of && <small> {factDay(f.as_of) || f.as_of}</small>}
                    {OLD[f.freshness] && <em> {OLD[f.freshness]}</em>}
                  </span>
                ))}
                {entry.status && entry.status !== 'ok' && <small>Not everything could be checked</small>}
              </span>
              {(rating != null || rs != null) && (
                <span className={styles.context}>{[rating != null && `Rating ${rating}`, rs != null && `RS ${rs}`].filter(Boolean).join(' · ')}</span>
              )}
            </Link>
          )
        })}
      </div>
    </section>
  )
}
