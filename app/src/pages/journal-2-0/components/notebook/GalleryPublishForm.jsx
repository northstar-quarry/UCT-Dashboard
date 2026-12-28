// Wave 12 (lane 12A) — "Share to the Template library" for one of the member's plain templates (MemberTemplates.jsx
// opens it in a small window; dark behind notebook_template_gallery_enabled). The form itself is library/ShareForm.jsx.
//
// The SERVER reads the template and decides what leaves (template_gallery.py, through the
// one public reducer in `gallery` mode); this form only names it and says, in words,
// what will and will not be shared before the member presses Submit. A submission waits
// for a UCT reviewer before anyone else can see it.
import { publishToGallery } from '../../lib/templateGallery'
import ShareForm from './library/ShareForm'
import { serverSentence } from './styles/styleErrors'

const FAILED_SENTENCE = "Couldn't submit that template. Nothing was shared."
const WHAT = "Shared under your display name: the template's text and the names of its properties. Left out: links to your other notes, images and attachments, Ask answers, email addresses and every property value. UCT reviews it before other members can see it, and you can unpublish it at any time."

export default function GalleryPublishForm({ template, onDone }) {
  const send = async ({ title, description, category }) => {
    const item = await publishToGallery({ templateId: template.id, title, description, category })
    onDone(`Submitted “${item.title}” for review. You'll see it under Shared by you, in the Template library's filter.`)
  }
  return (
    <ShareForm label={`Share ${template.name} to the Template library`} name={template.name} note={WHAT}
      tradingStyles={false} send={send} explain={(err) => serverSentence(err, FAILED_SENTENCE)} />
  )
}
