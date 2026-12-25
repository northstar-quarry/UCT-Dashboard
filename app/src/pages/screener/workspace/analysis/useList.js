// What a widget that draws a list knows: which list it is about, what a press on its picture does, the answer to what it
// asks, and how much room it has (Frame.jsx draws the rest).
import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { isAppVisible } from '../../../../lib/deskVisibility'
import { useWorkspace } from '../../../charts/WorkspaceContext'
import { GROUPS as SCREEN_GROUPS, groupOf } from '../../focus/screenGroups'
import useSavedScreens from '../../hooks/useSavedScreens'
import useScreenerMeta from '../../hooks/useScreenerMeta'
import useScreenerScan, { LIVE_REFRESH_MS } from '../../hooks/useScreenerScan'
import { useBus, useScreenerBoard } from '../screenBus'
import { EVERY_STOCK, listAsked, shownBy } from './asks'
import { readFields } from './fields'

const itemOf = s => ({ id: s.id, name: s.name, kind: s.kind, spec: s.spec })
const ALL = { id: 'every-stock', name: 'Every stock', kind: 'all', spec: EVERY_STOCK }

/** Every screen a widget can be about, for its picker, and the one behind a kept choice as it is now: a screen changed
 *  since it was chosen is the changed one. */
export function useScreens() {
  const { saved, starters } = useSavedScreens()
  return useMemo(() => {
    const keyOf = s => `${s.kind}:${s.id}`
    const mine = saved.map(s => ({ ...s, kind: 'saved' })), ours = starters.filter(s => !s.hidden).map(s => ({ ...s, kind: 'starter' }))
    const all = new Map([ALL, ...mine, ...ours].map(s => [keyOf(s), s]))
    const items = list => list.map(s => ({ key: keyOf(s), label: s.name }))
    return {
      // For the Create box: what can be named, and the one a name means. The member's own comes first.
      names: [...new Set([...all.values()].map(s => s.name))], find: name => { const s = [...mine, ...ours, ALL].find(x => x.name === name); return s ? itemOf(s) : null },
      keyOf, now: kept => (kept ? all.get(keyOf(kept)) || kept : null),
      pick: key => itemOf(all.get(key)),
      groups: [
        { key: 'all', label: '', items: items([ALL]) }, { key: 'mine', label: 'Your screens', items: items(mine) },
        ...SCREEN_GROUPS.map(g => ({ key: g.key, label: g.label, items: items(ours.filter(s => groupOf(s) === g.key)) })),
      ].filter(g => g.items.length),
    }
  }, [saved, starters])
}

export function useAbout({ type, id, color, opts }) {
  const { bus, places, addResults, phone } = useScreenerBoard()
  const { groupSyms, setGroupSym } = useWorkspace()
  const listId = useBus(bus, b => b.lead(color))
  const list = useBus(bus, b => b.get(listId)), unopened = useBus(bus, b => b.unopened(color)) != null
  const parts = useBus(bus, b => b.parts(listId))
  const { meta, error, retry } = useScreenerMeta()
  const fields = useMemo(() => readFields(meta), [meta])
  const screens = useScreens()
  const own = screens.now(opts?.of)
  // Any other screen in the list takes the parts with it, so a part of this widget's there means the list is on its screen.
  const mine = parts.find(p => p.by === id) || null
  const same = !own || (!!mine && !list.edited && !list.day)
  const lit = same ? mine : null
  // A list of its own is always the whole of it; the list on this colour is what the other widgets left on show.
  const spec = useMemo(() => (own ? listAsked(own.spec, [], id) : listAsked(list?.spec, parts, id)), [own, list?.spec, parts, id])
  const press = useCallback(part => {
    if (!part) return
    const by = { ...part, by: id }
    const item = own && { id: own.id, name: own.name, kind: own.kind }
    if (!list) { addResults(color, own ? { spec: own.spec, screen: { ...item, spec: own.spec } } : null, by); return }
    if (!same) list.acts.place({ spec: own.spec, item: { ...item, exact: true } })
    bus.show(listId, id, lit && JSON.stringify(lit.mark) === JSON.stringify(part.mark) ? null : part)
  }, [id, own, list, listId, same, lit, bus, color, addResults])
  const whole = useCallback(() => bus.show(listId, id), [bus, listId, id])
  // The day the list is on, when it is this screen's list, and a way to put it on another (null: today).
  const onIt = !!list && (!own || (list.current?.id === own.id && list.current.kind === own.kind && !list.edited))
  const goDay = useCallback(day => {
    const item = own && { id: own.id, name: own.name, kind: own.kind }
    if (!list) { addResults(color, own ? { spec: own.spec, screen: { ...item, spec: own.spec }, ...(day ? { asOf: day } : {}) } : null); return }
    if (onIt) list.acts.day(day)
    else list.acts.place({ spec: own.spec, item: { ...item, exact: true }, day })
  }, [own, list, onIt, color, addResults])
  const linked = groupSyms?.[color] || null
  return {
    id, color, fields, screens, spec, own, list, lit, press, whole, stock: linked || places.get(listId) || null, setStock: t => { setGroupSym(color, t); phone?.stock(t) },
    name: own ? own.name : list?.screenName || null, day: own ? null : list?.day || null, onDay: onIt ? list.day || null : null, goDay, narrowed: !own && parts.length > 0, noFields: !!error && !meta, retryFields: retry,
    unopened, addList: () => addResults(color), set: useMemo(() => shownBy(type, opts), [type, opts]),
  }
}

/** `ask` answered: { answer, asked (the question it answers), late: it is of an earlier question, error, retry }. */
export function useAnswer(ask) {
  const { askAbout } = useScreenerBoard()
  const { result, answeredSpec, isLoading, error } = useScreenerScan(ask, { ask: askAbout, together: true, leading: true, refreshMs: LIVE_REFRESH_MS })
  return { answer: result, asked: answeredSpec, late: !!result && JSON.stringify(answeredSpec) !== JSON.stringify(ask), waiting: isLoading, error }
}

// While days are still being counted the page asks again this often; after that, now and then for a day that has ended since.
const COUNTING_MS = 900, NEXT_DAY_MS = 10 * 60_000
/** The past days of a screen (askDays), asked again until every one is counted. `forget`: a count that failed is an answer
 *  too, and the board would show it again instead of asking. */
export function useDays(ask) {
  const { askAbout } = useScreenerBoard()
  const [every, setEvery] = useState(0)
  const { result, answeredSpec, isLoading, error } = useScreenerScan(ask, { ask: askAbout, together: true, leading: true, refreshMs: every, isLive: isAppVisible })
  const next = !result || result.failed ? 0 : result.left > 0 ? COUNTING_MS : NEXT_DAY_MS
  if (next !== every) setEvery(next)
  return { answer: result, asked: answeredSpec, late: !!result && JSON.stringify(answeredSpec) !== JSON.stringify(ask), waiting: isLoading, error, forget: () => askAbout.kept.delete(JSON.stringify(ask)) }
}

/** How big the picture may be, and how large the widget's text is set: { width, height, text }, null until it is known. */
export function useSize() {
  const [node, setNode] = useState(null)
  const [size, setSize] = useState(() => (typeof ResizeObserver === 'undefined' ? { width: 420, height: 240, text: 1 } : null))
  useLayoutEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return undefined
    const read = () => {
      const width = Math.round(node.clientWidth), height = Math.round(node.clientHeight), text = Number(getComputedStyle(node).getPropertyValue('--scr-size')) || 1
      if (width > 0 && height > 0) setSize(was => (was?.width === width && was.height === height && was.text === text ? was : { width, height, text })) // a hidden tab keeps its size
    }
    read()
    const watch = new (node.ownerDocument.defaultView.ResizeObserver || ResizeObserver)(read)
    watch.observe(node)
    return () => watch.disconnect()
  }, [node])
  return [setNode, size]
}
