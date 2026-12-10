// app/src/components/TileCard.jsx
import { createContext, forwardRef, useContext } from 'react'
import UIcon from './ui/UIcon'
import styles from './TileCard.module.css'

// The skin a TileCard wears. Default 'tile' is the dashboard bento tile (caps title, gold icon, the green/gold edge).
// Settings wraps its page in <TileCardSkin.Provider value="signature"> so every card on it, including the ones other
// components render (broker connections, Compass panels, study, ...), wears UCT Signature: a sentence-case title,
// a grey line icon and no decorative edge (docs/uct-signature-style.md). One provider, no prop threaded through
// twenty components.
export const TileCardSkin = createContext('tile')

const TileCard = forwardRef(function TileCard({ title, icon, badge, actions, children, className = '' }, ref) {
  const skin = useContext(TileCardSkin)
  const sig = skin === 'signature'
  return (
    <div ref={ref} className={`${styles.tile}${sig ? ` ${styles.sig}` : ''} ${className}`} data-tile-skin={sig ? 'signature' : undefined} role="region" aria-label={title || undefined}>
      {title && (
        <div className={styles.header}>
          <span className={styles.title}>
            {icon && <UIcon name={icon} size={sig ? 15 : 14} gold={!sig} className={styles.titleIcon} />}
            {title}
          </span>
          <div className={styles.headerRight}>
            {badge && <span className={styles.badge}>{badge}</span>}
            {actions}
          </div>
        </div>
      )}
      <div className={styles.body} data-tile-body="">{children}</div>
    </div>
  )
})

export default TileCard
