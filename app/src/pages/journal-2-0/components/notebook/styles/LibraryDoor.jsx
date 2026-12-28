// P3a Task 10 (R-P3-7): a door into the community style library, opened at Templates (the Styles manager renders it).
// ⛔ The library loads through the SAME lazy chunk the New note window's door uses (`import('../TemplateGallery')`,
//    named in library/LibrarySheet.jsx), and only the lazy styles chunks import this, never an eager Notebook file: it
//    adds no first-open bytes (R-P3-5). It is not a styles/ module, so NoteEditorPage.styleChunks.test.js's count of
//    two is untouched.
// ⛔ The callers render this only while styleLibraryEnabled() is true; this file restates no gate.
import { useState } from 'react'
import LibrarySheet from '../library/LibrarySheet'

/** `library`: LibrarySheet's own props (`onUseNow`, `landNote`), handed on. */
export default function LibraryDoor({ label, className, disabled = false, library = {} }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}
        aria-haspopup="dialog" data-community-library-door="">
        {label}
      </button>
      {open && <LibrarySheet initialType="style" onClose={() => setOpen(false)} {...library} />}
    </>
  )
}
