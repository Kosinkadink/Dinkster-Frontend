interface Read<T> {
  readonly lifetime: AbortSignal
  readonly controller: AbortController
  readonly result: Promise<T>
  readers: number
}

/** One operation on one connection. Never retain a settled body or join a retired request. */
export class PendingReads<T> {
  private readonly pending = new Map<string, Read<T>>()

  async join(key: string, lifetime: AbortSignal, consumer: AbortSignal | undefined,
    load: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const signal = AbortSignal.any(consumer ? [consumer, lifetime] : [lifetime])
    signal.throwIfAborted()
    let read = this.pending.get(key)
    if (read?.lifetime !== lifetime) {
      const controller = new AbortController()
      const result = load(controller.signal).finally(() => {
        if (this.pending.get(key)?.controller === controller) this.pending.delete(key)
      })
      read = { lifetime, controller, result, readers: 0 }
      this.pending.set(key, read)
    }
    read.readers++
    const value = await new Promise<T>((resolve, reject) => {
      const cancel = () => {
        reject(signal.reason)
        if (--read.readers === 0 && this.pending.get(key) === read) {
          this.pending.delete(key)
          read.controller.abort(signal.reason)
        }
      }
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      read.result.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
    })
    signal.throwIfAborted()
    return value
  }
}
