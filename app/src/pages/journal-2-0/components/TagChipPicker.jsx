/**
 * Pick any of a list of tags: the member's own mistakes, or emotions.
 *
 * Fully controlled — parent owns the `selected` array. Each tag toggles
 * membership via onChange(nextArray).
 *
 * Props:
 *   available: string[]   null while the member's lists are being read: nothing is drawn yet
 *   selected:  string[]   a tag that has since left the list is still shown, so it can be taken off
 *   onChange(next: string[]): void
 *   placeholder?: node    shown when there is nothing to pick
 *   label?: string        the group's name, for a screen reader
 *   words?(tag): string   how a tag is written on its button ("early_exit" as "Early exit"); what is saved is the tag
 */

import UIcon from '../../../components/ui/UIcon'
import tagWords from '../lib/tagWords'
import styles from './TagChipPicker.module.css'

export default function TagChipPicker({ available, selected, onChange, placeholder, label, words = tagWords }) {
  const tags = [...(available || []), ...selected.filter((t) => !(available || []).includes(t))]
  if (!tags.length) return available ? <span className={styles.none}>{placeholder || 'No tags yet. Add some in Account settings.'}</span> : null
  return (
    <div className={styles.tags} role="group" aria-label={label}>
      {tags.map((t) => {
        const active = selected.includes(t)
        return (
          <button
            key={t}
            type="button"
            className={styles.tag}
            aria-pressed={active}
            onClick={() => onChange(active ? selected.filter((x) => x !== t) : [...selected, t])}
          >
            {active && <UIcon name="check" size={11} gold={false} />}{words(t)}
          </button>
        )
      })}
    </div>
  )
}
