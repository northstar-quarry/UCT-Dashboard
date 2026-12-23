// The stock on each colour, kept with the boards, so a reload shows it again (as on Charts). A colour a
// Results list leads is left out: the list puts its own stock there when it opens, and going down a list
// must not save anything. A widget linked to nothing has a key of its own (`N:<widget>`).
import { useEffect } from 'react'
import { RESULTS } from './widgetTypes'

export const SYMBOLS = 'symbols'

export default function useKeptSymbols({ store, setGroupSym, bus, boards, board, saved, waiting, keep }) {
  useEffect(() => {
    if (waiting) return undefined
    const led = new Set(board.widgets.flatMap(w => [w, ...(w.wtabs || [])]).filter(w => w.type === RESULTS).map(w => w.color))
    for (const [key, sym] of Object.entries(saved || {})) if (typeof sym === 'string' && !led.has(key) && !store.get()[key]) setGroupSym(key, sym)
    return undefined
  }, [waiting]) // eslint-disable-line react-hooks/exhaustive-deps -- once, when the member's boards are read
  useEffect(() => {
    if (waiting) return undefined
    const here = key => key.split(':').some(part => boards.some(b => b.widgets.some(w => w.id === part)))
    return store.subscribe(() => {
      const kept = Object.fromEntries(Object.entries(store.get()).filter(([key, sym]) => sym && (key.startsWith('N:') ? here(key) : !bus.lead(key))))
      keep(Object.keys(kept).length ? kept : undefined)
    })
  }, [store, bus, boards, waiting, keep])
}
