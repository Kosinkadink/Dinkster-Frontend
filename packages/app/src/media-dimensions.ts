export function mediaDimensions(facts: { width?: number; height?: number } | undefined) {
  const { width, height } = facts ?? {}
  return width && height && width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height)
    ? { width, height } : undefined
}

export function formatMediaDimensions(width: number, height: number): string {
  return `${width}\u00d7${height}`
}
