/** PerformanceObserver receives the marks without retaining a scan's history or any asset identifiers. */
export function previewTrace(event: 'invalidate' | 'restore', reason: string): void {
  const name = `dinkster:${event}:${reason}`
  performance.mark?.(name)
  performance.clearMarks?.(name)
}
