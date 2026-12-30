import UIcon from '../../../components/ui/UIcon'
import styles from './BrokerImportingBanner.module.css'

/** One line while the first import of a new connection runs: the page fills itself. */
export default function BrokerImportingBanner({ broker }) {
  return (
    <div className={styles.banner} role="status" aria-live="polite">
      <span className={styles.spin}><UIcon name="refresh" size={14} gold={false} /></span>
      <span className={styles.name}>Importing your full {broker || 'broker'} history</span>
      <span className={styles.sub}>Your trades appear here by themselves in the next few minutes.</span>
    </div>
  )
}
