export function graphicsCardName(name: string): string {
  return name.replace(/(?: *\((?:R|TM|C)\) *)+/g, (marks, offset: number) =>
    offset === 0 || offset + marks.length === name.length ? '' : marks.includes(' ') ? ' ' : '')
}
