/**
 * The frame of a Today panel. On a board the widget is the card already and its title row says the name, so there is only
 * what is in it; anywhere else it is a card of its own, like every other on that page.
 */
import { useContext } from 'react'
import { BoardPartContext } from '../../../lib/tabHotkey'
import p from '../../../components/pageParts.module.css'

export default function PanelFrame({ title, children }) {
  if (useContext(BoardPartContext)) return children
  return (
    <section className={p.card} aria-label={title}>
      <h2 className={p.title}>{title}</h2>
      {children}
    </section>
  )
}
