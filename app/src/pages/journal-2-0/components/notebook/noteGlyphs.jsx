// The drawings of the note's format bar that the app's icon set (UIcon) has none for. One stroke and one size, as UIcon's.
import { ICON_STROKE } from '../../lib/notebookIcons'

const PATHS = {
  bold: <path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" />,
  italic: <path d="M10 5h7M7 19h7M14.5 5l-5 14" />,
  bullets: <path d="M9.5 6H20M9.5 12H20M9.5 18H20M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  numbers: <path d="M10 6h10M10 12h10M10 18h10M4 4.5 5.5 4v4.5M3.8 15.4c.3-.8 2.4-.9 2.4.5 0 1-2.4 2-2.4 3.1h2.6" />,
  checks: <path d="M12 6.5h8M12 17.5h8M3.5 6.5 5 8l3-3.2M3.5 17.5 5 19l3-3.2" />,
  image: <path d="M5.5 4.5h13a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18V6a1.5 1.5 0 0 1 1.5-1.5zM4.5 17l4.5-4.5 3 3 3.5-3.5 4 4M9 9h.01" />,
  undo: <path d="M8.5 5 4.5 9l4 4M5 9h9a5 5 0 0 1 0 10h-3" />,
  less: <path d="M5 12h14" />,
  redo: <path d="m15.5 5 4 4-4 4M19 9h-9a5 5 0 0 0 0 10h3" />,
}

export default function NoteGlyph({ name, size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={ICON_STROKE}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
  )
}
