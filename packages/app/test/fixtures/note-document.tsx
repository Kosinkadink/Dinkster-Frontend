import { createSignal, type Accessor } from 'solid-js'
import { StickyNote } from 'lucide-solid'
import type { DocumentPageDescriptor, PageDocument } from '../../src/page-tabs.js'
import type { WorkflowTabItem } from '../../src/WorkflowTabs.js'
import { ProductTextArea } from '../../src/ProductControls.js'

/**
 * A document tab kind that exists only for browser tests of the document
 * tab seam: a titled note whose text is dirty until saved.
 */
interface Note {
  readonly title: string
  readonly text: string
  readonly saved: string
}

const isNote = (data: unknown): data is Note =>
  typeof (data as Note | null)?.title === 'string' &&
  typeof (data as Note).text === 'string' &&
  typeof (data as Note).saved === 'string'

interface NoteDocument extends PageDocument {
  readonly text: Accessor<string>
  readonly setText: (text: string) => void
}

export const testNotes: DocumentPageDescriptor<WorkflowTabItem, NoteDocument> = {
  id: 'test-note',
  icon: StickyNote,
  document: (data) => {
    const note = isNote(data) ? data : { title: String(data), text: '', saved: '' }
    const [text, setText] = createSignal(note.text)
    const [saved, setSaved] = createSignal(note.saved)
    return {
      title: () => note.title,
      snapshot: () => ({ title: note.title, text: text(), saved: saved() }),
      dirty: () => text() !== saved(),
      save: () => {
        setSaved(text())
      },
      setText,
      text,
    }
  },
  component: ({ document }) => (
    <ProductTextArea
      aria-label={document.title()}
      value={document.text()}
      onInput={(event) => document.setText(event.currentTarget.value)}
    />
  ),
}
