/**
 * How the account's return stands against its milestones: a row under the goals. Worked out from the balance and the start
 * balance; nothing is stored.
 */
import GoalRow from './GoalRow'
import s from './GoalRow.module.css'

const TIERS = [1, 5, 10, 25, 50, 100]
const list = (tiers) => tiers.map((t) => `${t}%`).join(', ').replace(/, ([^,]*)$/, ' and $1')

export default function Milestones({ totalReturn = null }) {
  if (!Number.isFinite(totalReturn)) return <GoalRow name="Return" amount="—" />
  const pct = totalReturn * 100   // 0.0824 is 8.24%
  const reached = TIERS.filter((t) => pct >= t)
  const next = TIERS.find((t) => pct < t)
  const from = reached.at(-1) ?? 0
  return (
    <GoalRow
      name="Return"
      note={!next ? 'Every milestone reached' : reached.length ? `Milestones reached: ${list(reached)}` : `Milestones at ${list(TIERS)}`}
      done={next ? (pct - from) / (next - from) : 1}
      amount={<><b className={pct > 0 ? s.pos : pct < 0 ? s.neg : ''}>{pct > 0 ? '+' : ''}{pct.toFixed(1)}%</b>{next ? `, next ${next}%` : ''}</>}
    />
  )
}
