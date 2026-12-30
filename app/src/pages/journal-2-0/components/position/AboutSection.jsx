/** What the company does, folded: its sector and industry stand beside the name. */
import { Fold } from '../pageParts'
import p from '../pageParts.module.css'

export default function AboutSection({ about, sector, industry }) {
  if (!about) return null
  return (
    <Fold title="About" note={[sector, industry].filter(Boolean).join(' · ')}>
      <p className={p.text}>{about}</p>
    </Fold>
  )
}
