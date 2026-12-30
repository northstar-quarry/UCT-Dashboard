// The format bar's "Aa" menu: what is reached for less often than the bar's own buttons -- Font, Size, Text color and
// highlight, Quote, Code, Attach a file and Divider -- the same at every width. Each item runs the editor command itself.
//
// The menu is placed against the window (`position: fixed`, under its button), because the bar slides sideways on a
// phone and would cut off a menu laid out inside it.
//
// ONE menu engine: `useMenuButton` (NewNoteMenu.jsx), the one the notes list's View, New and More
// menus run, so Escape, an outside press, Tab out and focus going back to "Aa" behave the same.
// Font and Size are lists, not single commands, so they open a second view INSIDE the same menu
// (with a "Back" row first) rather than a select inside a role="menu", which a menu cannot hold.
//
// ⛔ It reads NO editor state itself. `format` is the toolbar's own signature object
// (`readToolbarFormatState`, held by NoteEditorPage's reducer), so this door can never go stale
// behind the reducer's bailout (NoteEditorPage.toolbarSignatureAudit.test.js).
import { useLayoutEffect, useState } from 'react'
import { FONT_OPTIONS } from '../../../../utils/fontFamilies'
import { MenuRows, useMenuButton } from './NewNoteMenu'
import menuStyles from './NewNoteMenu.module.css'
import { TEXT_COLOR_MENU_LABEL } from './TextColorMenu'
import underButton from '../../lib/underButton'
import styles from './NoteFormatMenu.module.css'

export const MORE_FORMATTING = 'More formatting'
const QUOTE_IN_LIST = 'A quote cannot stand inside a list. Leave the list first.'

/**
 * @param editor       the TipTap editor the commands run on
 * @param format       the toolbar signature (`readToolbarFormatState`), or null before the first read
 * @param fontSizes    the sizes the row's Size select offers, in px numbers
 * @param onColor      opens the colour picker anchored here (NoteEditorPage owns the picker's state)
 * @param onAttach     the row's "Attach a file" door (its hidden file input)
 * @param triggerRef   optional ref that ALSO receives the "Aa" button (the colour picker's toggle)
 * @param buttonClassName / activeClassName   the row's own button classes, so "Aa" looks like its neighbours
 * @param children     rendered inside the anchor, after the menu (the colour picker, when it opened from here)
 */
export default function NoteFormatMenu({
  editor, format, fontSizes, onColor, onAttach, triggerRef = null,
  buttonClassName = '', activeClassName = '', children = null,
}) {
  const menu = useMenuButton('format')
  const f = format || {}
  // "Aa" reads as active while the caret is in a quote or a code block: two of its items are on.
  const active = Boolean(f.blockquote || f.codeBlock)

  const chain = () => editor.chain().focus()
  const on = menuStyles.itemChecked
  const quoteOk = f.canBlockquote !== false
  // Simplify pass 2: Font and Size are second views of the ONE menu engine (MenuRows `children`), which lifted the
  // view this file used to keep itself. A font row is drawn in its own face.
  const items = [
    {
      key: 'font', label: 'Font', row: 'font',
      children: FONT_OPTIONS.map((o) => ({
        key: `font:${o.label}`, label: o.label, checked: (f.fontFamily || '') === o.value, row: 'font_pick',
        run: () => (o.value ? chain().setFontFamily(o.value).run() : chain().unsetFontFamily().run()),
        render: o.value ? (p, c) => <button {...p} style={{ fontFamily: o.value }}>{c}</button> : undefined,
      })),
    },
    {
      key: 'size', label: 'Size', row: 'size',
      children: [
        { key: 'size:default', label: 'Default', checked: !f.fontSize, run: () => chain().unsetFontSize().run(), row: 'size_pick' },
        ...fontSizes.map((s) => ({
          key: `size:${s}`, label: String(s), checked: f.fontSize === `${s}px`, run: () => chain().setFontSize(`${s}px`).run(), row: 'size_pick',
        })),
      ],
    },
    { key: 'color', label: TEXT_COLOR_MENU_LABEL, run: onColor, row: 'color' },
    {
      key: 'quote', label: 'Quote', run: () => chain().toggleBlockquote().run(), className: f.blockquote ? on : '', row: 'quote',
      // Inside a list it stays a stop that says why (its title), and pressing it does nothing.
      render: quoteOk ? undefined : (p, c) => <button {...p} onClick={undefined} aria-disabled title={QUOTE_IN_LIST}>{c}</button>,
    },
    { key: 'code', label: 'Code', run: () => chain().toggleCodeBlock().run(), className: f.codeBlock ? on : '', row: 'code' },
    { key: 'attach', label: 'Attach a file', run: onAttach, row: 'attach' },
    { key: 'divider', label: 'Divider', run: () => chain().setHorizontalRule().run(), row: 'divider' },
  ]

  const { ref: menuTriggerRef, ...trigger } = menu.triggerProps
  const { ref: boxRef } = menu.menuProps
  const [at, setAt] = useState(null)
  useLayoutEffect(() => {
    // `translate`: the engine moves a menu that runs under the folders panel, and it measured this one before it stood here.
    setAt(menu.open ? { ...underButton(menuTriggerRef.current, boxRef.current), translate: 'none' } : null)
  }, [menu.open, menu.sub, menuTriggerRef, boxRef])
  return (
    <span className={styles.anchor}>
      <button
        {...trigger}
        ref={(el) => { menuTriggerRef.current = el; if (triggerRef) triggerRef.current = el }}
        type="button"
        className={`${buttonClassName} ${active ? activeClassName : ''}`}
        aria-label={MORE_FORMATTING}
        title="More formatting: font, size, color, quote, code, attach a file, divider"
        data-active={active ? 'true' : undefined}
        data-more-formatting=""
      >
        <span aria-hidden="true" className={styles.glyph}>Aa</span>
      </button>
      {menu.open && (
        <div {...menu.menuProps} aria-label={MORE_FORMATTING}
          className={`${menu.menuProps.className} ${styles.placed}`} style={at || undefined}>
          <MenuRows menu={menu} items={items} label={MORE_FORMATTING} />
        </div>
      )}
      {children}
    </span>
  )
}
