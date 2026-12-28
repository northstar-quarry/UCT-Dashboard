// The head of a page that stands beside the list of notes: the way back, the page's name with one quiet fact, and what
// can be done here at the right. `back`: { to, label, onClick? }, or null where the page sits inside another one.
import { Link } from 'react-router-dom'
import UIcon from '../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import s from './page.module.css'
import p from './library/parts.module.css'

export default function PageHead({ back = null, title, sub = '', level = 'h2', titleId, children = null }) {
  const Title = level
  return (
    <header className={s.head}>
      {back && (
        <Link className={`${p.btn} ${p.icon}`} to={back.to} aria-label={back.label} title={back.label}>
          <UIcon name="chevronLeft" {...TOOLBAR_ICON} />
        </Link>
      )}
      <div className={s.name}>
        <Title id={titleId} className={s.title}>{title}</Title>
        {sub && <span className={s.sub}>{sub}</span>}
      </div>
      {children && <div className={s.end}>{children}</div>}
    </header>
  )
}
