/** Copy text from a user action, including on HTTP LAN origins. */
export function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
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
    return Promise.resolve()
  } catch (error) {
    return Promise.reject(error)
  }
}
