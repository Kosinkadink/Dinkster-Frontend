export function formatMediaClock(seconds: number, duration: number): string {
  const tenths = duration > 0 && duration < 10
  const ticks = Math.max(0, Math.floor(seconds * (tenths ? 10 : 1)))
  const whole = tenths ? Math.floor(ticks / 10) : ticks
  const clock = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
  return tenths ? `${clock}.${ticks % 10}` : clock
}
