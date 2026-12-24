// How IMOV writes a contribution, shared by its theme and fund views.
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import styles from './imovPanel.module.css'

/** Percentage points, signed: the unit a contribution is in. */
export function formatPts(v) {
  if (!Number.isFinite(v)) return formatNumber(null)
  const r = Math.abs(v) < 0.005 ? 0 : v
  return `${r > 0 ? '+' : ''}${formatNumber(r, { decimals: 2 })} pts`
}

export const tone = (v) => (v > 0 ? styles.up : v < 0 ? styles.down : undefined)
