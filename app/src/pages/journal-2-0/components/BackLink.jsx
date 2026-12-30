// The way back at the top of a page of its own: the place it was opened from, by name (lib/wayBack.js).
import { Link } from 'react-router-dom'
import { useWayBack } from '../lib/wayBack'
import p from './pageParts.module.css'

export default function BackLink({ fallback }) {
  const { to, label } = useWayBack(fallback)
  return (
    <Link to={to} className={p.back}>
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 8H3m4.5-4.5L3 8l4.5 4.5" /></svg>
      {label}
    </Link>
  )
}
