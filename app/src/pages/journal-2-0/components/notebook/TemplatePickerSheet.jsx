// The New note window: everything a note can start from, behind the ▾ beside "+ New" (a press on "+ New" itself makes a
// blank note). One frame and TemplatePicker in it; the host (tabs/NotebookTab.jsx) mounts it once, outside the pane's
// branches, so a door beside an open note is never a dead button.
// ⛔ LAZY. The frame, the list and the catalog arrive with the first open, never with the Notebook's own.
import Window from './library/Window'
import TemplatePicker from './TemplatePicker'

export default function TemplatePickerSheet({ open, onClose, ...picker }) {
  return (
    <Window open={open} onClose={onClose} title="New note" maxWidth={560} steady>
      <TemplatePicker {...picker} />
    </Window>
  )
}
