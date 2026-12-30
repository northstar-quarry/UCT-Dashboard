import { useLayoutEffect, useRef, useState } from 'react'
import { watchSize } from '../../lib/watchers'
import styles from './VisualEmbed.module.css'

/** What every picture card uses (VisualEmbed.jsx, VisualStudies.jsx). */
export const dayText = (iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) => {
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', opts)
}
export const toneClass = (t) => (t === 'gain' ? styles.gain : t === 'loss' ? styles.loss : '')

export function useSize() {
  const ref = useRef(null)
  const [size, setSize] = useState({ w: 320, h: 120 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const read = () => setSize((s) => {
      const w = Math.round(el.clientWidth) || s.w, h = Math.round(el.clientHeight) || s.h
      return s.w === w && s.h === h ? s : { w, h }
    })
    read()
    return watchSize(el, read)
  }, [])
  return [ref, size]
}
