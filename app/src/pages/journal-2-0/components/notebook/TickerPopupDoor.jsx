// The ticker chips of a Desk video note's "Tickers covered" rail, with the ticker popup loaded on demand.
//
// ⭐ (2026-12-22, first-open bytes) TickerPopup brings the bars stack with it (utils/prefetchBars, barsWarm, barsIDB,
// marketSession, the today-pack client): about 100 KB that every Notebook first open paid for, for a rail only a note
// about a Desk session draws. It is its own chunk now, the ONE dynamic import below:
//   * warmed twice: once the editor is idle (NoteEditorPage), and at once when the rail mounts, which is while the
//     rail's own data is still on its way, so the chips normally draw the real trigger from their first frame;
//   * until it lands, a placeholder with the real trigger's markup, classes, name and tag dot, so nothing moves;
//   * a press on the placeholder is REMEMBERED and carried out when the popup lands; a held focus is handed over;
//   * a failed load is asked for again under a new name (lib/lazyChunk.js) and NEVER reloads the page. If a pressed
//     chip still cannot load it online (a deploy removed the file), the app's own "new version" toast asks.
// ⛔ TickerPopup.module.css is imported HERE, statically, on purpose: `.trigger` and the rail's `.tickerSym` have equal
// specificity, so the later stylesheet wins. Loaded with the chunk it would come last and recolour the chips.
// Rails: TickerPopupDoor.test.jsx, __tests__/notebookFirstOpenExcludesBars.test.js.
import { Suspense, useEffect, useRef } from 'react'
import { DoorBoundary, lazyDoor } from '../../../../components/lazyDoor'
import triggerStyles from '../../../../components/TickerPopup.module.css'
import { TAG_BY_KEY } from '../../../../constants/tagColors'
import useTickerTags from '../../../../hooks/useTickerTags'
import { announceUpdateRequired } from '../../../../lib/reloadGuard'
import { isStaleChunkError } from '../../../../utils/staleChunk'
import { importWithOneRetry } from '../../lib/lazyChunk'

/** A property, so a rail can fail the fetch (jsdom cannot fetch a chunk). */
export const tickerPopupLoader = { load: () => import('../../../../components/TickerPopup') }
const door = lazyDoor(() => importWithOneRetry(() => tickerPopupLoader.load()))

/** Starts (or joins) the load. Never rejects: a warm that fails is asked again by the press. */
export function warmTickerPopup() { return door.preload().catch(() => null) }

/** The load a PRESS waits for: said, never a dead chip, when a deploy removed the file. */
function loadForPress() {
  door.preload().catch((err) => {
    if (globalThis.navigator?.onLine !== false && isStaleChunkError(err)) announceUpdateRequired()
  })
}

function Placeholder({ sym, className, children, focusRef, onPress }) {
  const { getTag } = useTickerTags()
  const tag = getTag(sym)
  return (
    <button
      className={`${triggerStyles.trigger}${className ? ` ${className}` : ''}`}
      aria-label={`View chart for ${sym}`}
      data-ticker-placeholder=""
      onFocus={() => { focusRef.current = true }}
      onBlur={() => { focusRef.current = false }}
      onClick={onPress}
    >
      {tag && <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: TAG_BY_KEY[tag]?.hex, marginRight: 3, verticalAlign: 'middle' }} />}
      {children ?? sym}
    </button>
  )
}

// The real trigger, once the popup has landed: takes over the placeholder's focus and carries out its press.
function LoadedPopup({ pressedRef, focusRef, ...props }) {
  const Popup = door.Component
  const boxRef = useRef(null)
  useEffect(() => {
    const pressed = pressedRef.current
    const hadFocus = focusRef.current
    pressedRef.current = false
    focusRef.current = false
    if (!pressed && !hadFocus) return
    // Only while nothing else took the focus since: the placeholder is gone, so a free focus is on <body>.
    const active = document.activeElement
    if (active && active !== document.body) return
    const trigger = boxRef.current?.querySelector('button')
    if (hadFocus) trigger?.focus()
    if (pressed) trigger?.click()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, as the real trigger mounts
  return <span ref={boxRef} style={{ display: 'contents' }}><Popup as="button" {...props} /></span>
}

export default function TickerPopupDoor(props) {
  const pressedRef = useRef(false)
  const focusRef = useRef(false)
  const placeholder = (retry) => (
    <Placeholder
      {...props}
      focusRef={focusRef}
      onPress={() => { pressedRef.current = true; loadForPress(); retry?.() }}
    />
  )
  return (
    <DoorBoundary door={door} fallback={placeholder}>
      <Suspense fallback={placeholder(null)}>
        <LoadedPopup pressedRef={pressedRef} focusRef={focusRef} {...props} />
      </Suspense>
    </DoorBoundary>
  )
}
