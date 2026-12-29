// Widget settings → Board (owner 12-09: "a straight-up list of preset widgets… if you don't want any of those,
// customize and build your own").
//   · Colors — Match my chart / a UCT theme for every widget / each widget its own. The ONLY place every
//     widget's colors are set (a widget's own page can still differ; charts are Chart settings').
//   · Look — ONE list: the ready-made looks (each its own size AND style), then your saved looks. Your own mix
//     shows as "Custom" at the top, with Save.
//   · Customize — folded: every setting one by one, to build your own.
import { useState } from 'react'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import ChartThemesDoor from '../../../components/chart/ChartThemesDoor'
import UIcon from '../../../components/ui/UIcon'
import { useWorkspace } from '../WorkspaceContext'
import WidgetSettingsSection, { useWidgetLook, LookPreview } from './WidgetSettingsSection'
import {
  PRESETS, LOOK_SETTINGS, DEFAULT_DENSITY, MAX_SAVED_LOOKS, SAVED_LOOK_NAME_MAX,
  matchPreset, presetValues, matchSavedLook, savedLookValues, customBlurb } from './boardDensity'
import styles from './BoardPage.module.css'

const COLOR_HINTS = {
  chart: 'Every widget wears your chart’s colors, and follows it when you change the chart.',
  theme: 'Every widget wears this theme. A widget can still have its own colors, on its page.',
  own: 'Each widget keeps the colors set on its own page.',
}

/** One look in the list: a small picture, its name and a line, a check when it is the board's. */
function LookRow({ v, name, blurb, on, onPick, dataAttr, children }) {
  return (
    <div className={`${styles.lookRow}${on ? ' ' + styles.lookRowOn : ''}`}>
      <button type="button" role="radio" aria-checked={on} className={styles.lookPick} onClick={onPick} {...dataAttr}>
        <span className={styles.thumb}><LookPreview v={v} height={36} /></span>
        <span className={styles.lookText}>
          <span className={styles.lookName}>{name}</span>
          {blurb && <span className={styles.lookBlurb}>{blurb}</span>}
        </span>
        {on && <UIcon name="check" size={13} gold={false} className={styles.check} />}
      </button>
      {children}
    </div>
  )
}

/** "Save" on the Custom row: a name, then it joins the list. */
function SaveLook({ looks, onSave }) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const replacing = looks.find(l => l.name.toLowerCase() === name.trim().toLowerCase())
  const full = looks.length >= MAX_SAVED_LOOKS && !replacing
  if (!naming) return <button type="button" className={styles.rowBtn} data-testid="save-look" onClick={() => setNaming(true)}>Save as a look</button>
  return (
    <form className={styles.saveForm} onSubmit={(e) => { e.preventDefault(); if (name.trim() && !full) { onSave(name); setNaming(false); setName('') } }}>
      <input className={styles.saveInput} autoFocus maxLength={SAVED_LOOK_NAME_MAX} value={name} placeholder="Name this look"
        aria-label="Name this look" onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(false) } }} />
      <button type="submit" className={styles.rowBtn} disabled={!name.trim() || full}
        title={full ? `${MAX_SAVED_LOOKS} saved looks at most. Delete one first.` : undefined}>{replacing ? 'Replace' : 'Save'}</button>
    </form>
  )
}

// `menus`: 'theme' where the page it is on wears the member's theme (components/chart/menusOf.js).
// `skip`: settings (boardDensity.js LOOK_SETTINGS ids) that would change nothing on the page it is on.
// `ms`: the classes of the window it stands in (its card, row, name and section label). Chart settings' own on the Charts board,
// the Journal's in the Journal (journal-2-0/board/windows.jsx).
// `words`: what to say where the Charts board's words would be wrong (the Journal: its widgets wear the app's theme until they are
// given another, and its window and tab are called Customize and Look already): { colors, own, ownHint, themeHint, looks, looksHint,
// more, moreHint }, and for the settings one by one { groups, hints, foot } (WidgetSettingsSection.jsx).
export default function BoardPage({ ms, menus, skip, words = null }) {
  const look = useWidgetLook()
  const ws = useWorkspace()
  const [gallery, setGallery] = useState(false)
  const [custom, setCustom] = useState(false)
  if (!look) return null
  const { density, setDensity } = look

  // Colors
  const canMatch = typeof ws?.setMatchChart === 'function'
  const matchOn = !!ws?.matchChart?.on
  const applyAll = typeof ws?.applyThemeToAllWidgets === 'function' ? ws.applyThemeToAllWidgets : null
  const theme = look.boardTheme || null
  const setTheme = typeof look.setBoardTheme === 'function' ? look.setBoardTheme : () => {}
  const colors = matchOn ? 'chart' : theme ? 'theme' : 'own'
  const colorOptions = [
    ...(canMatch ? [{ value: 'chart', label: 'Match my chart' }] : []),
    ...(theme ? [{ value: 'theme', label: `UCT theme: ${theme.name}` }] : []),
    ...(applyAll ? [{ value: 'pick', label: theme ? 'Another UCT theme…' : 'A UCT theme…' }] : []),
    { value: 'own', label: words?.own || 'Each widget its own' },
  ]
  const pickColors = (v) => {
    if (v === 'pick') { setGallery(true); return }
    if (v === 'theme') return
    if (v === 'chart') { ws.setMatchChart(true); setTheme(null); return }
    if (matchOn) ws.setMatchChart(false)
    setTheme(null)
  }
  const applyTheme = (t) => {
    if (matchOn) ws.setMatchChart(false)
    applyAll(t)
    setTheme({ id: t.id, name: t.name })
  }

  // Look
  const saved = look.savedLooks || []
  const presetOn = matchPreset(density)
  const savedOn = presetOn ? null : matchSavedLook(density, saved)
  const own = !presetOn && !savedOn
  const customOpen = custom || own

  return (
    <div className={styles.page} data-testid="board-page">
      <div className={`${ms.card} ${styles.card}`}>
        <div className={`${ms.field} ${styles.row}`} data-testid="board-colors">
          <span className={styles.rowText}>
            <span className={ms.fieldLabel}>{words?.colors || 'Colors'}</span>
            <span className={styles.rowHint}>{(colors === 'own' && words?.ownHint) || (colors === 'theme' && words?.themeHint) || COLOR_HINTS[colors]}</span>
          </span>
          <ChoiceMenu guide="widgetSettings.boardTheme" ariaLabel="Colors for every widget" value={colors} options={colorOptions} onChange={pickColors} />
        </div>
      </div>

      <section>
        <div className={ms.looksLabel || styles.label}>{words?.looks || 'Look'} <span>{words?.looksHint || 'size and style of every widget'}</span></div>
        <div className={`${ms.card} ${styles.list}`} role="radiogroup" aria-label="Look" data-testid="board-looks">
          {own && (
            <LookRow v={density} name="Custom" blurb={customBlurb(density)} on
              onPick={() => setCustom(true)} dataAttr={{ 'data-look': 'custom' }}>
              {typeof look.saveLook === 'function' && <SaveLook looks={saved} onSave={look.saveLook} />}
            </LookRow>
          )}
          {PRESETS.map(p => (
            <LookRow key={p.id} v={presetValues(p.id)} name={p.label} blurb={p.blurb} on={presetOn === p.id}
              onPick={() => setDensity(presetValues(p.id))} dataAttr={{ 'data-look': p.id }} />
          ))}
          {saved.length > 0 && <div className={styles.listLabel}>Your looks</div>}
          {saved.map(l => (
            <LookRow key={l.id} v={savedLookValues(l)} name={l.name} on={savedOn === l.id}
              onPick={() => setDensity(savedLookValues(l))} dataAttr={{ 'data-look': 'saved:' + l.id }}>
              <button type="button" className={styles.del} aria-label={`Delete the look ${l.name}`} title="Delete this look"
                onClick={() => look.deleteLook(l.id)}>✕</button>
            </LookRow>
          ))}
        </div>
      </section>

      <div className={styles.more}>
        <button type="button" className={styles.moreBtn} aria-expanded={customOpen} onClick={() => setCustom(c => !(c || own))}
          data-testid="board-more" disabled={own}>
          <span>{words?.more || 'Customize'}</span>
          <span className={styles.moreSub}>{own ? 'your own mix, setting by setting' : words?.moreHint || 'build your own, setting by setting'}</span>
          {!own && <UIcon name="chevronDown" size={13} gold={false} className={customOpen ? styles.chevOpen : styles.chev} />}
        </button>
        {customOpen && <WidgetSettingsSection ms={ms} part="more" skip={skip} words={words} />}
      </div>

      {applyAll && (
        <ChartThemesDoor menus={menus} open={gallery} variant="board" onClose={() => setGallery(false)} onApply={applyTheme} />
      )}
    </div>
  )
}
