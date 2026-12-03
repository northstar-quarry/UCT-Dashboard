import { useCallback, useEffect, useRef, useState } from 'react'
import ContextPopover from '../../../components/mobile/ContextPopover'
import Input from '../../../components/ui/Input'
import { BUILTIN, LAYOUT_NAME_MAX, layoutLabel, validateLayoutName } from './todayLayouts'
import s from '../ColumnsMenu.module.css'

const WIDTH = 300

const Lock = () => (
  <svg className={s.lock} width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="3.5" y="7" width="9" height="7" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
)

/** One inline name field (save / rename): Enter saves, Esc cancels. */
function NameField({ initial = '', label, cta, onSubmit, onCancel, taken }) {
  const [v, setV] = useState(initial)
  const [err, setErr] = useState(null)
  const ref = useRef(null)
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  const submit = () => {
    const e = validateLayoutName(v, taken)
    if (e) { setErr(e); return }
    onSubmit(v.trim())
  }
  return (
    <div className={s.fieldWrap}>
      <div className={s.field}>
        <Input ref={ref} className={s.inp} aria-label={label} value={v} maxLength={LAYOUT_NAME_MAX + 10}
          placeholder="Layout name" error={err || undefined}
          onChange={e => { setV(e.target.value); setErr(null) }}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); submit() }
            else if (e.key === 'Escape') { e.preventDefault(); onCancel() }
          }} />
        <button type="button" className={s.white} onClick={submit}>{cta}</button>
      </div>
      {err && <div className={s.err} role="alert">{err}</div>}
    </div>
  )
}

/**
 * Today's "Layout" menu (owner 2026-12-01: "save presets, just like we can on the Market Monitor page"), in the
 * Monitor's Columns-menu look (its own stylesheet and the Signature ContextPopover): the top-bar button names the
 * active layout; the menu lists UCT Core (built-in, locked) and the member's own, the current one with the gold ✓.
 * Own layouts: ⋯ → Rename · Duplicate · Delete (Delete confirms in the row). An edited UCT Core shows
 * "Not saved · + Save as new… · Revert". "+ Save current as layout…" turns into a name field.
 */
export default function LayoutMenu({ layouts, buttonClassName = '', openClassName = '', chevronClassName = '' }) {
  const { active, ids, isEdited, switchTo, saveAs, rename, duplicate, remove, revert } = layouts
  const [anchor, setAnchor] = useState(null)
  const open = anchor != null
  const btnRef = useRef(null)
  const wasOpen = useRef(false)
  const rootRef = useRef(null)
  // ONE inline editor at a time: { kind: 'save' | 'saveNew' | 'rename' | 'confirm' | 'menu', id?, pos? }
  const [edit, setEdit] = useState(null)
  const editRef = useRef(null)
  useEffect(() => { editRef.current = edit }, [edit])
  const own = ids.filter(n => n !== BUILTIN)
  const taken = except => own.filter(n => n !== except)

  const openMenu = () => {
    const r = btnRef.current.getBoundingClientRect()
    setEdit(null)
    setAnchor({ x: Math.round(r.right - WIDTH), y: Math.round(r.bottom + 6), max: Math.max(240, window.innerHeight - r.bottom - 18) })
  }
  const close = useCallback(() => { setAnchor(null); setEdit(null) }, [])
  const onPopoverClose = useCallback(() => { if (editRef.current) { setEdit(null); return } close() }, [close])
  const openSub = (id, btn) => {
    const rr = rootRef.current.getBoundingClientRect()
    const br = btn.getBoundingClientRect()
    setEdit({ kind: 'menu', id, pos: { top: br.bottom - rr.top + 2, right: rr.right - br.right } })
  }

  const row = id => {
    const isBuiltin = id === BUILTIN
    const label = layoutLabel(id)
    const cur = id === active
    if (edit?.kind === 'rename' && edit.id === id) {
      return (
        <NameField key={id} initial={id} label={`Rename ${label}`} cta="Save" taken={taken(id)}
          onCancel={() => setEdit(null)} onSubmit={name => { rename(id, name); setEdit(null) }} />
      )
    }
    if (edit?.kind === 'confirm' && edit.id === id) {
      return (
        <div key={id} className={`${s.row} ${s.confirm}`} role="group" aria-label={`Delete ${label}?`}>
          <span className={s.confirmText}>Delete “{label}”?</span>
          <span className={s.right}>
            <button type="button" className={s.quiet} autoFocus onClick={() => setEdit(null)}>Keep</button>
            <button type="button" className={`${s.pill} ${s.down}`} onClick={() => { remove(id); setEdit(null) }}>Delete</button>
          </span>
        </div>
      )
    }
    return (
      <div key={id} className={`${s.tplRow}${edit?.kind === 'menu' && edit.id === id ? ' ' + s.tplRowOn : ''}`}>
        <button type="button" className={`${s.row}${isBuiltin ? '' : ' ' + s.tplOwn}${cur ? ' ' + s.cur : ''}`}
                aria-current={cur ? 'true' : undefined} data-testid={`layout-${id}`} onClick={() => switchTo(id)}>
          <span className={s.chk} aria-hidden="true">{cur ? '✓' : ''}</span>
          <span className={s.name}>{label}</span>
          {isBuiltin && isEdited && (
            <span className={s.edited} title={`${label}, edited, not saved`}>· edited<span className={s.gdot} aria-hidden="true" /></span>
          )}
          {isBuiltin && <span className={s.right} title="Built-in layout"><Lock /><span className={s.srOnly}>, built-in</span></span>}
        </button>
        {!isBuiltin && (
          <button type="button" className={s.more} aria-label={`${label} actions`} aria-haspopup="menu"
                  aria-expanded={edit?.kind === 'menu' && edit.id === id}
                  onClick={e => (edit?.kind === 'menu' && edit.id === id ? setEdit(null) : openSub(id, e.currentTarget))}>⋯</button>
        )}
      </div>
    )
  }

  const btnLabel = layoutLabel(active)
  return (
    <>
      <button ref={btnRef} type="button" className={`${buttonClassName} ${s.btn} ${open ? openClassName : ''}`}
              aria-haspopup="dialog" aria-expanded={open} data-testid="today-layout"
              title={isEdited ? `${btnLabel}, edited, not saved` : 'Choose or save a layout of charts'}
              onPointerDown={() => { wasOpen.current = open }}
              onClick={() => {
                if (open || wasOpen.current) { wasOpen.current = false; close(); return }
                openMenu()
              }}>
        <span className={s.btnDim}>Layout</span>
        <span className={s.btnName}>{btnLabel}</span>
        {isEdited && <span className={s.btnDim}>· edited</span>}
        {isEdited && <span className={s.gdot} aria-hidden="true" />}
        <span className={chevronClassName} aria-hidden="true">
          <svg width="9" height="6" viewBox="0 0 10 6"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      </button>
      <ContextPopover themed open={open} anchor={anchor} onClose={onPopoverClose} returnFocusTo={btnRef} width={WIDTH}
                      signature title="Layout" sheetClassName={s.sheet}>
        <div ref={rootRef} className={s.root} style={anchor ? { '--cm-max': `${anchor.max}px` } : undefined}
             data-testid="today-layout-menu">
          <div className={s.gl}>Layouts</div>
          <div className={s.tpls}>
            {ids.map(id => (
              <div key={id} className={s.tplWrap}>
                {row(id)}
                {id === BUILTIN && isEdited && (
                  edit?.kind === 'saveNew' ? (
                    <NameField label="New layout name" cta="Save" taken={own}
                      onCancel={() => setEdit(null)} onSubmit={name => { saveAs(name); setEdit(null) }} />
                  ) : (
                    <div className={s.strip} data-testid="today-layout-edited">
                      <span className={s.stripText}>Not saved</span>
                      <button type="button" className={s.prim} onClick={() => setEdit({ kind: 'saveNew', id: BUILTIN })}>+ Save as new…</button>
                      <button type="button" className={s.quiet} onClick={revert}>Revert</button>
                    </div>
                  )
                )}
              </div>
            ))}
            {edit?.kind === 'save' ? (
              <NameField label="New layout name" cta="Save" taken={own}
                onCancel={() => setEdit(null)} onSubmit={name => { saveAs(name); setEdit(null) }} />
            ) : (
              <button type="button" className={`${s.row} ${s.add}`} onClick={() => setEdit({ kind: 'save' })}>
                <span className={s.chk} aria-hidden="true">+</span>Save current as layout…
              </button>
            )}
          </div>
          {edit?.kind === 'menu' && (
            <div className={s.sub} role="menu" aria-label={`${edit.id} actions`} style={{ top: edit.pos.top, right: edit.pos.right }}>
              <button type="button" role="menuitem" className={s.row} onClick={() => setEdit({ kind: 'rename', id: edit.id })}>Rename</button>
              <button type="button" role="menuitem" className={s.row} onClick={() => { duplicate(edit.id); setEdit(null) }}>Duplicate</button>
              <div className={s.hr} role="separator" />
              <button type="button" role="menuitem" className={`${s.row} ${s.down}`} onClick={() => setEdit({ kind: 'confirm', id: edit.id })}>Delete</button>
            </div>
          )}
        </div>
      </ContextPopover>
    </>
  )
}
