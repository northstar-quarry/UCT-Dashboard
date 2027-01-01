// app/src/components/chart/widgetChoices.js
//
// ─── ⭐⭐ ONE WIDGET, ONE SET OF CHOICES (2026-12-29) ────────────────────────────────────────────────────────────────
//
// A list-linked chart widget draws two whole panes in turn (useDoubleBuffer.js). Every `useState` under a pane is
// therefore held TWICE. Seen on production: hide the drawing toolbar, type NVDA, AMD, TSLA, AAPL: the toolbar was back on
// NVDA, gone on AMD, back on TSLA, gone on AAPL. The same went for hide-all-indicators, the magnet, the picked colour and
// width, the risk % of the plan card, the hidden drawing tools. THE RULE: the two layers behave as ONE chart does.
//
//   • WHAT A MEMBER SET on the chart and one chart keeps from ticker to ticker is the WIDGET's: `useWidgetChoice(name,
//     init)` in place of `useState(init)`. The value is handed to the other layer when it is SET: in an input-quiet task,
//     as a transition, never in a press and never at a swap.
//     A PANEL THAT IS OPEN IS ONE OF THEM (the plan card, the Chart IQ switches, the screenshot box): members leave those
//     open all day, and a press must stay as fast with them as without.
//   • WHAT ONE CHART DROPS when the ticker or the timeframe moves (a tool in hand, a selected drawing, a one-shot pick, a
//     popup, a pattern's panel) never crosses: `useLayerHand`. The layer a swap hides drops it, as its own ticker change
//     would have. ⛔ A PRICE BELONGS TO ITS TICKER: shared, one stock's entry and stop stand on another stock's chart. Drop
//     it, or keep it with its ticker and read it as empty for any other (the position calculator, StockChart `positionFor`).
//   • ONLY WHAT THE MEMBER IS TYPING IN OR READING OVER THE CHART THIS MOMENT stays with the layer it is on: the docked
//     Create Indicator, the date box, the keyboard help, a note not yet sent. `useLayerOpen`: no swap while it is open,
//     refused under its own name, 'open-panel'.
//   • A LAYER THAT HAS NOT DRAWN A CHOICE YET, or still has something in hand, IS NOT SWAPPED TO: `behind(i)` names it,
//     useDoubleBuffer refuses with 'view-choice' (counted for every member like every refusal), and the press takes the
//     normal switch of the chart that has it.
//
// Outside a double-buffered widget there is no provider: `useWidgetChoice` is `useState`, and nothing else happens.
//
// ⛔ A NEW `useState` UNDER THE PANE MUST BE FILED in `src/testing/chartStateLedger.js`; `src/__tests__/chartStateLedger
// .test.js` fails until it is.
import { createContext, startTransition, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { whenInputQuiet } from './boardVisibility'

/** One layer's side of its widget's choices (`createWidgetChoices().layers[i]`), or null: a chart with one pane. */
export const LayerChoicesContext = createContext(null)

export function createWidgetChoices(count = 2) {
  const want = new Map()   // name -> the widget's value: what the member set last, on whichever layer was shown
  let front = 0
  let task = null          // the one waiting hand-over: every value set before it runs goes in one transition
  const due = new Set()    // the slots it hands a value to

  const run = () => {
    task = null
    const slots = [...due]
    due.clear()
    startTransition(() => { for (const s of slots) if (s.live && !Object.is(s.value, want.get(s.name))) s.take(want.get(s.name)) })
  }
  const handOver = (slot) => {
    due.add(slot)
    if (!task) task = whenInputQuiet(run)
  }

  const layers = Array.from({ length: count }, (_, i) => ({
    slots: new Set(),   // every choice mounted in this layer: { name, take, value: what its last commit drew, live }
    hands: new Set(),   // { drop }: each thing this layer holds that belongs to the ticker it shows
    open: 0,            // panels open inside this layer's own box (a swap would clip them away)
    /** A choice's first value: the widget's while another copy of it is mounted, else its own start (as with one chart:
     *  a card that comes back reads its stored value again). */
    first(name, init) {
      if (layers.some((l) => [...l.slots].some((s) => s.name === name))) return want.get(name)
      const v = typeof init === 'function' ? init() : init
      want.set(name, v)
      return v
    },
    join(slot) {
      slot.live = true
      layers[i].slots.add(slot)
      this.drew(slot)       // (a value set between this copy's first render and its commit)
      return () => { slot.live = false; layers[i].slots.delete(slot); due.delete(slot) }
    },
    /** A copy committed: if that is not the widget's value (a render that was on its way), it is handed the value again. */
    drew(slot) { if (slot.live && !Object.is(slot.value, want.get(slot.name))) handOver(slot) },
    /** The member set it here: the widget's value from now on, handed to every other copy. ⛔ Only the layer SHOWN speaks
     *  for the widget: what a hidden one sets itself (a stored default that reaches it late, after the member chose again)
     *  is put back, never sent to the chart the member looks at. */
    say(name, value, from) {
      if (want.has(name) && Object.is(want.get(name), value)) return
      if (i !== front) { handOver(from); return }
      want.set(name, value)
      for (const l of layers) for (const s of l.slots) if (s !== from && s.name === name) handOver(s)
    },
  }))

  return {
    layers,
    /** Why layer `i` may not be shown now: the choice it has not drawn, 'in-hand', 'open-panel' (on the layer shown), or
     *  null. Read in the press: no work. */
    behind(i) {
      const l = layers[i]
      if (!l) return null
      for (const s of l.slots) if (!Object.is(s.value, want.get(s.name))) return s.name
      return l.hands.size ? 'in-hand' : i !== front && layers[front].open > 0 ? 'open-panel' : null
    },
    /** Does layer `i` hold something of the ticker and timeframe it shows (a tool, a first point set, a selected drawing)? */
    holds(i) { return !!layers[i]?.hands.size },
    /** Layer `i` is the one shown (told at every swap): the one it hid drops what belongs to the ticker it showed. */
    shown(i) {
      if (i === front) return
      const was = front
      front = i
      if (!layers[was]?.hands.size) return
      whenInputQuiet(() => { if (front !== was) startTransition(() => { for (const h of [...layers[was].hands]) h.drop() }) })
    },
  }
}

/**
 * `useState` for something the member set on the chart: `[value, set]`, shared by the two layers of one widget. `set` takes
 * a value or `(now) => next`, and is stable. Values are compared by identity: set a new object, never change one in place.
 */
export function useWidgetChoice(name, init) {
  const layer = useContext(LayerChoicesContext)
  const [value, setValue] = useState(() => (layer ? layer.first(name, init) : typeof init === 'function' ? init() : init))
  const now = useRef(value)
  const [slot] = useState(() => ({ name, value, live: false, take: (v) => { now.current = v; setValue(v) } }))
  const set = useCallback((next) => {
    const v = typeof next === 'function' ? next(now.current) : next
    now.current = v
    setValue(v)
    if (layer) layer.say(name, v, slot)
  }, [layer, name, slot])
  // (passive, like the effects that put a choice on the canvas: one flush runs them all, so a press finds both or neither)
  useEffect(() => { slot.value = value; layer?.drew(slot) }, [layer, slot, value])
  useEffect(() => (layer ? layer.join(slot) : undefined), [layer, slot])
  return [value, set]
}

/** A choice with a STORED default (chart settings): a move of the stored value sets it again, on both layers (each sees the
 *  same move). ⛔ Not at mount: the hidden layer mounts later, and its default would undo what the member picked since. */
export function useStoredMoved(stored, set) {
  const was = useRef(stored)
  useEffect(() => {
    if (Object.is(was.current, stored)) return
    was.current = stored
    set(stored)
  }, [stored, set])
}

/** `on`: the member is typing or reading in something inside this layer's own box: the chart stays on this layer. ⛔ Every
 *  press takes the slow path meanwhile: never for a panel that can stay open while a member works (`useWidgetChoice`). */
export function useLayerOpen(on) {
  const layer = useContext(LayerChoicesContext)
  useEffect(() => {
    if (!layer || !on) return undefined
    layer.open += 1
    return () => { layer.open -= 1 }
  }, [layer, on])
}

/** `on`: this chart holds something that belongs to the ticker and timeframe it shows; `drop` puts it down. */
export function useLayerHand(on, drop) {
  const layer = useContext(LayerChoicesContext)
  const dropRef = useRef(drop)
  useEffect(() => { dropRef.current = drop })
  useEffect(() => {
    if (!layer || !on) return undefined
    const hand = { drop: () => dropRef.current() }
    layer.hands.add(hand)
    return () => { layer.hands.delete(hand) }
  }, [layer, on])
}
