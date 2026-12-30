/**
 * Today panel: market regime (P4a Task 4).
 *
 * Reads `GET /api/j2/regime` (useJ2CurrentRegime). The payload is
 * `{ regime: 'green'|'amber'|'orange'|'red'|null, score, source, asOf }` (regime_from_exposure in
 * api/services/journal_two/regime.py), so the regime id is `regime.regime`; there is no `label` field.
 * The word shown is `regimeWord(id)` (lib/blocks/regimeWords.js), the one map the Notebook's blocks and its
 * board column read, so Today says "Yellow" where the notes say "Yellow".
 *
 * ⛔ Never a guessed regime. There is no word while the read is in flight and when it failed (the panel says so and
 * asks again on a press); when the payload names no regime (the wire has not landed) or an id the map has no word
 * for, the panel says it is not available.
 *
 * The payload carries no reason sentence today. A `reason` string, if the server ever sends one, is shown as
 * one line under the word; nothing is invented in its place. `asOf` is the date of the wire the regime was
 * read from, shown so a regime from a stale wire does not read as today's.
 */
import { useSWRConfig } from 'swr'
import { dateWord } from '../../../../../lib/journal-2-0'
import Waiting from '../../../board/Waiting'
import LoadFailed from '../../../components/LoadFailed'
import useJ2CurrentRegime from '../../../hooks/useJ2CurrentRegime'
import { regimeWord } from '../../../lib/blocks/regimeWords'
import PanelFrame from './PanelFrame'
import styles from './panels.module.css'

const UNAVAILABLE = 'Market regime is not available right now.'
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/

export default function RegimePanel() {
  const { mutate } = useSWRConfig()
  const { regime, isLoading, error } = useJ2CurrentRegime()
  const word = regimeWord(regime?.regime)
  const reason = typeof regime?.reason === 'string' ? regime.reason.trim() : ''
  const asOf = typeof regime?.asOf === 'string' && DATE_PREFIX.test(regime.asOf) ? regime.asOf.slice(0, 10) : ''

  return (
    <PanelFrame title="Market regime">
      {isLoading ? <Waiting kind="line" /> : error ? (
        <LoadFailed compact what="the market regime" error={error} onRetry={() => mutate('/api/j2/regime')} />
      ) : word ? (
        <div>
          <p className={styles.regimeWord} data-regime={regime.regime}>
            <span className={styles.regimeDot} aria-hidden="true" />
            {word}
          </p>
          {reason && <p className={styles.muted}>{reason}</p>}
          {asOf && <p className={styles.muted}>As of {dateWord(asOf)}</p>}
        </div>
      ) : (
        <p className={styles.muted}>{UNAVAILABLE}</p>
      )}
    </PanelFrame>
  )
}
