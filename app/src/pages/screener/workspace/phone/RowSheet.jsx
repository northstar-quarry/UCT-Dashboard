// A sheet of plain rows: the boards, the widgets to add, what can be done with one, the tools. `groups`: as boardItems.js.
import { useState } from 'react'
import Sheet from '../../../../components/mobile/Sheet'
import UIcon from '../../../../components/ui/UIcon'
import css from './Phone.module.css'

export default function RowSheet({ open, onClose, title, groups }) {
  const [asked, setAsked] = useState(null) // the row whose first press asks to be pressed again
  const close = () => { setAsked(null); onClose() }
  const press = row => { if (row.sure && asked !== row.key) { setAsked(row.key); return } close(); row.run() }
  return (
    <Sheet open={open} onClose={close} variant="auto" title={title} ariaLabel={title} bodyClassName={css.sheet}>
      {open && groups.filter(g => g.rows.length).map(g => (
        <section key={g.label || 'rows'} aria-label={g.label || title}>
          {g.label && <h3>{g.label}</h3>}
          <ul>
            {g.rows.map(row => (
              <li key={row.key}>
                <button type="button" disabled={row.off} aria-current={row.on ? 'true' : undefined} data-sure={asked === row.key ? '' : undefined} onClick={() => press(row)}>
                  {row.icon && <UIcon name={row.icon} size={17} gold={false} />}
                  <span><b>{asked === row.key ? row.sure : row.label}</b>{(row.note || row.hint) && <small>{row.note || row.hint}</small>}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Sheet>
  )
}
