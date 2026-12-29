export function formatMediaClock(seconds: number, duration: number): string {
  const tenths = duration > 0 && duration < 10
  const ticks = Math.max(0, Math.floor(seconds * (tenths ? 10 : 1)))
  const whole = tenths ? Math.floor(ticks / 10) : ticks
  const clock = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
  return tenths ? `${clock}.${ticks % 10}` : clock
}

/** Confirmed presentation time, independently of a nominal frame rate. */
export function formatMediaTimestamp(seconds: number): string {
  const millis = Math.max(0, Math.round(seconds * 1000))
  return `${formatMediaClock(Math.floor(millis / 1000), 0)}.${String(millis % 1000).padStart(3, '0')}`
}

export function formatTrimTime(seconds: number): string {
  return formatMediaTimestamp(seconds).replace(/\.000$/, '').replace(/(\.\d\d)0$/, '$1')
}
