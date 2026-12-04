/**
 * ⭐ Breadth · UCT Signature kit (owner 2026-11-30): the shared React pieces every Breadth tab uses so
 * Today, Charts, Positioning and Analogues look like one product. Styles: ./sig.module.css.
 *
 *   <TabBody>            the scrolling column under the main tab bar
 *   <Toolbar left right> one 40px row under the tab bar
 *   <UnderlineTabs>      sub-tabs / range / metric switch — the current one gets the gold underline
 *   <Card title meta right flush> a lighter card, no border, sentence-case title
 *   <CheckRow on label>  the soft square on/off row
 *   <DisplayMenu label>  a soft button opening a small popover (holds CheckRows)
 */
import { useEffect, useRef, useState } from 'react'
import { guardEscape } from '../escapeGuard'
import { registerShortcuts } from '../../command/shortcutRegistry'
import s from './sig.module.css'

export const sig = s

export function TabBody({ children, className = '', innerClassName = '', ...rest }) {
  return (
    <div className={`${s.tabBody} ${className}`} {...rest}>
      <div className={`${s.tabInner} ${innerClassName}`}>{children}</div>
    </div>
  )
}

export function Toolbar({ left, right, className = '', ...rest }) {
  return (
    <div className={`${s.toolbar} ${className}`} {...rest}>
      <div className={s.toolbarLeft}>{left}</div>
      {right ? <div className={s.toolbarRight}>{right}</div> : null}
    </div>
  )
}

/**
 * options: [{ value, label, title?, disabled? }]. role=tablist when `tabs` (switches a view), otherwise a
 * radio-like group (range / metric) announced with aria-pressed.
 */
export function UnderlineTabs({ value, options, onChange, ariaLabel, small = false, tabs = false, className = '' }) {
  return (
    <div className={`${s.seg} ${small ? s.segSm : ''} ${className}`} role={tabs ? 'tablist' : 'group'} aria-label={ariaLabel}>
      {options.map((o) => {
        const on = String(o.value) === String(value)
        return (
          <button
            key={String(o.value)}
            type="button"
            className={`${s.segBtn} ${on ? s.segOn : ''}`}
            onClick={() => { if (!on) onChange?.(o.value) }}
            disabled={o.disabled}
            title={o.title}
            {...(tabs ? { role: 'tab', 'aria-selected': on } : { 'aria-pressed': on })}
            data-value={o.value}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

export function Card({ title, meta, right, flush = false, className = '', headClassName = '', children, as: Tag = 'section', ...rest }) {
  const head = title || meta || right
  return (
    <Tag className={`${s.card} ${flush ? s.cardFlush : ''} ${className}`} {...rest}>
      {head ? (
        <div className={`${s.cardHead} ${headClassName}`}>
          {title ? <h3 className={s.cardTitle}>{title}</h3> : null}
          {meta ? <span className={s.cardMeta}>{meta}</span> : null}
          {right ? <div className={s.cardHeadRight}>{right}</div> : null}
        </div>
      ) : null}
      {children}
    </Tag>
  )
}

export function CheckRow({ on, label, onToggle, hint }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={!!on} className={s.checkRow} onClick={() => onToggle?.(!on)}>
      <span className={`${s.check} ${on ? s.checkOn : ''}`} aria-hidden="true" />
      <span>
        {label}
        {hint ? <span className={s.faint} style={{ display: 'block', fontSize: 11.5, fontWeight: 400 }}>{hint}</span> : null}
      </span>
    </button>
  )
}

export function Chevron() {
  return (
    <svg className={s.chev} viewBox="0 0 10 10" aria-hidden="true">
      <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A soft button that opens a small Signature popover (right-aligned). Closes on outside click / Escape. */
export function DisplayMenu({ label = 'Display', children, ariaLabel }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [open])
  // Escape, through the shortcut registry (TERM-063)
  useEffect(() => {
    if (!open) return undefined
    try { return registerShortcuts({ 'breadth.popoverEscape': guardEscape(() => setOpen(false)) }) } catch { return undefined }
  }, [open])
  return (
    <div className={s.popWrap} ref={ref}>
      <button type="button" className={s.btn} aria-haspopup="menu" aria-expanded={open} aria-label={ariaLabel} onClick={() => setOpen((v) => !v)}>
        {label} <Chevron />
      </button>
      {open ? <div className={s.pop} role="menu">{children}</div> : null}
    </div>
  )
}
