// One week of "What's new" (Release 6 spec B6): its heading, then New, Improved, Fixed in that order, a group with no
// lines left out. Pure: it draws what it is given and reads nothing. The member's list (WhatsNewView.jsx) and the
// owner's preview (components/admin/WhatsNewEditor.jsx) both draw a week with THIS, so the preview is what members see.
import { createElement } from 'react'
import { CREDIT_TAG, cleanGroups } from './whatsNewCopy'
import styles from './WhatsNewWeek.module.css'

const heading = (level) => `h${Math.min(6, Math.max(2, Math.round(Number(level) || 3)))}`

/**
 * @param {string} label    the week's heading, "Week of December 21" (whatsNewCopy.js weekHeading)
 * @param {Array}  groups   [{ key: 'new' | 'improved' | 'fixed', items: [{ line, credit }] }], in any order
 * @param {number} level    the heading level of the week's heading (3 in the Help menu); a group's is one below
 */
export default function WhatsNewWeek({ label = '', groups, level = 3 }) {
  const shown = cleanGroups(groups)
  if (!shown.length) return null
  const weekTag = heading(level)
  const groupTag = heading(Number(level) + 1)
  return (
    <section className={styles.week} data-whats-new-week="">
      {label ? createElement(weekTag, { className: styles.weekTitle }, label) : null}
      {shown.map((g) => (
        <div key={g.key} className={styles.group} data-whats-new-group={g.key}>
          {createElement(groupTag, { className: styles.groupTitle }, g.label)}
          <ul className={styles.lines}>
            {g.items.map((it, i) => (
              <li key={`${i}:${it.line}`} className={styles.line}>
                <span>{it.line}</span>
                {it.credit ? <>{' '}<span className={styles.credit} data-whats-new-credit="">{CREDIT_TAG}</span></> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
