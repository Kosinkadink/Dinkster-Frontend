/** Copy text from a user action, including on HTTP LAN origins. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // A denied async write can still allow a user-initiated copy command.
    }
  }
  let supplied = false
  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
    event.stopImmediatePropagation()
    supplied = true
  }
  document.addEventListener('copy', onCopy, true)
  try {
    if (!document.execCommand('copy') || !supplied) throw new Error('The browser could not write to the clipboard.')
  } finally {
    document.removeEventListener('copy', onCopy, true)
  }
}
