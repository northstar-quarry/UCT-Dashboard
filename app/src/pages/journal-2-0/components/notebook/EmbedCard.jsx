import { PlacedThemeContext } from '../../../../hooks/usePlacedTheme'
import usePreferences from '../../../../hooks/usePreferences'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'
import { etDateTime, etShort } from './captureStamp'
import styles from './EmbedCard.module.css'

const THEME = ['theme']

/** A Charts widget kept in a note, with the head every card in a note has: its name and one small date. The widget's own
 *  bar and foot say the same again, so they are left out; `keepBar` for one whose bar does something (Breadth's two views,
 *  the calendar's days), `keepFoot` for one whose foot says more; `still` for one whose rows do nothing in a saved copy. A figure named by the embed's own caption: the words its
 *  saved picture uses for alt. On Charts a widget keeps the theme it was placed in; in a note it follows the page's, at once. */
export default function EmbedCard({ ref, attrs, height, title, aside, at, stamp, keepBar = false, keepFoot = false, still = false, children, ...rest }) {
  const when = stamp || (etShort(at) && `as of ${etShort(at)}`)
  const { prefs } = usePreferences(true, { keys: THEME })
  return (
    <div ref={ref} className={`${styles.card} ${keepBar ? '' : styles.noBar} ${keepFoot ? '' : styles.noFoot} ${still ? styles.still : ''}`} style={{ height }}
      role="figure" aria-label={embedAutoCaption(attrs)} {...rest}>
      <div className={styles.head}>
        <span className={styles.title}>{title}</span>
        {aside && <span className={styles.sub}>{aside}</span>}
        {when && <span className={styles.sub} title={etDateTime(at) || undefined}>{when}</span>}
      </div>
      <PlacedThemeContext.Provider value={prefs?.theme || null}>{children}</PlacedThemeContext.Provider>
    </div>
  )
}
