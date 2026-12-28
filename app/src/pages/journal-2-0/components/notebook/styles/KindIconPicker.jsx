// The picture of a note type: a grid of pictures, each with a plain name. A type that already has a picture from
// outside this list keeps it (kindIcon draws any picture the app has).
import UIcon from '../../../../../components/ui/UIcon'
import styles from './StylesManager.module.css'

export const KIND_ICONS = Object.freeze([
  ['document', 'Page'], ['edit', 'Pencil'], ['journal', 'Notebook'], ['book', 'Book'], ['library', 'Books'], ['quote', 'Quote'],
  ['chat', 'Speech bubble'], ['tag', 'Tag'], ['flag', 'Flag'], ['bookmark', 'Bookmark'], ['star', 'Star'], ['pin', 'Pin'],
  ['patterns', 'Target'], ['compass', 'Compass'], ['search', 'Magnifier'], ['eye', 'Eye'], ['sparkle', 'Sparkle'], ['screener', 'Funnel'],
  ['chart', 'Candles'], ['ind-trend', 'Rising line'], ['ind-oscillator', 'Waves'], ['ind-volume', 'Bars'], ['ind-fundamental', 'Steps'],
  ['markets', 'Line chart'], ['earnings', 'Earnings date'], ['dollar', 'Dollar'], ['scale', 'Scales'], ['flow', 'Layers'],
  ['calendar', 'Calendar'], ['clock', 'Clock'], ['sun', 'Sun'], ['moon', 'Moon'], ['wire', 'Newspaper'], ['bell', 'Bell'],
  ['check', 'Check'], ['warning', 'Warning'], ['shield', 'Shield'], ['help', 'Question mark'], ['bolt', 'Lightning'], ['flame', 'Flame'],
  ['rocket', 'Rocket'], ['magnet', 'Magnet'], ['education', 'Graduation cap'], ['community', 'People'], ['user', 'Person'],
  ['globe', 'Globe'], ['factory', 'Factory'], ['pill', 'Pill'], ['camera', 'Camera'], ['mic', 'Microphone'], ['palette', 'Palette'],
  ['wrench', 'Wrench'], ['ruler', 'Ruler'], ['graph', 'Connections'],
])

export default function KindIconPicker({ value, onChange }) {
  return (
    <div className={styles.icons} role="radiogroup" aria-label="Picture">
      {KIND_ICONS.map(([icon, name]) => (
        <button key={icon} type="button" role="radio" aria-checked={value === icon} aria-label={name} title={name}
          className={styles.iconChoice} onClick={() => onChange(icon)}>
          <UIcon name={icon} size={16} gold={false} />
        </button>
      ))}
    </div>
  )
}
