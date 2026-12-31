// What is behind a figure on a Journal board: one line for each trade, day, position, strategy or note, in columns, so a
// list of them reads down as well as across (drillLine.js says what stands in each). The whole line opens what it is.
// (A widget placed in a note lists the same rows its own way: DrillPanel's `DrillBody`.)
import UIcon from '../../../../../../components/ui/UIcon'
import { moneySigned } from '../../../../../../lib/journal-2-0/format'
import { hideIfPrivate } from '../../../../../../lib/privacyMode'
import usePrivacyOn from '../../../../../../components/a11y/usePrivacyOn'
import InAppLink from '../../../../../../components/InAppLink'
import { chartHref, onlySymbol } from './drillLine'
import { toneOf } from '../SnapshotFrame'
import styles from './builtViews.module.css'

const Go = ({ onGone, ...link }) => <InAppLink {...link} onClick={onGone} />

export const ToChart = ({ sym, onGone }) => (
  <Go className={styles.drillIcon} href={chartHref(sym)} aria-label={`Open ${sym} on Charts`} title="Open on Charts" onGone={onGone}><UIcon name="equity" size={16} gold={false} /></Go>
)

export default function DrillLines({ lines, more = 0, notes = [], onGone }) {
  usePrivacyOn()      // the money in it is written as text (hideIfPrivate), so it is written again when the mode changes
  const one = onlySymbol(lines)      // then the panel's heading has the way to its chart
  return (
    <div className={styles.drillBody}>
      {notes.map((t) => <p key={t} className={styles.caption} data-testid="built-drill-note">{t}</p>)}
      {lines.length === 0 ? <p className={styles.caption}>Nothing to list here.</p> : (
        <ul className={styles.drillList} data-testid="built-drill-rows">
          {lines.map((l, i) => {
            const name = <><b>{l.name}</b>{l.tag && <span className={styles.drillPart}>{l.tag}</span>}</>
            const said = typeof l.net === 'number'
            return (
              <li key={`d${i}`} className={styles.drillTrade} data-why={l.why ? '' : undefined} data-open={l.href ? '' : undefined} data-wide={l.wide ? '' : undefined}
                data-two={l.tag && (l.part || l.why) ? '' : undefined}>
                {l.href ? <Go className={styles.drillName} href={l.href} onGone={onGone}>{name}</Go> : <span className={styles.drillName}>{name}</span>}
                <span className={styles.drillPart}>{l.part}</span>
                <span className={styles.drillWhy}>{l.why}</span>
                <span className={`${styles.drillNet} ${said && hideIfPrivate('x') === 'x' ? toneOf(l.net) : ''}`}>{said ? hideIfPrivate(moneySigned(l.net)) : l.none || ''}</span>
                <span className={styles.drillR}>{l.last}</span>
                {l.sym && !one ? <ToChart sym={l.sym} onGone={onGone} /> : <span />}
              </li>
            )
          })}
        </ul>
      )}
      {more > 0 && <p className={styles.caption}>{`and ${more} more`}</p>}
    </div>
  )
}
