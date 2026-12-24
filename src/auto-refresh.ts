export type AutoRefreshClock = {
  setInterval(callback: () => void, intervalMs: number): unknown
  clearInterval(handle: unknown): void
  currentTimeMs?: () => number
}

export type RefreshReason = 'automatic' | 'manual'

export class AutoRefreshController {
  private enabled = false
  private disposed = false
  private inFlight = false
  private pausedAfterFailure = false
  private timer: unknown

  constructor(
    private readonly clock: AutoRefreshClock,
    private intervalMs: number,
    private readonly refresh: (reason: RefreshReason) => Promise<boolean>
  ) {}

  sync(enabled: boolean) {
    if (this.disposed || enabled === this.enabled) return
    this.enabled = enabled

    if (!enabled) {
      this.pausedAfterFailure = false
      this.stopTimer()
      return
    }

    this.startTimer()
    // Visibility is synchronized during render. Start the request after render completes.
    queueMicrotask(() => { void this.run('automatic') })
  }

  async requestManual(): Promise<boolean> {
    const result = await this.run('manual')
    if (result && this.enabled && this.pausedAfterFailure) {
      this.pausedAfterFailure = false
      this.startTimer()
    }
    return result
  }

  setIntervalMs(intervalMs: number) {
    if (this.disposed || intervalMs === this.intervalMs) return
    this.intervalMs = intervalMs
    if (!this.enabled) return
    this.stopTimer()
    this.startTimer()
  }

  dispose() {
    this.disposed = true
    this.enabled = false
    this.stopTimer()
  }

  private startTimer() {
    if (this.timer !== undefined || this.pausedAfterFailure || this.disposed) return
    this.timer = this.clock.setInterval(() => {
      void this.run('automatic')
    }, this.intervalMs)
  }

  private stopTimer() {
    if (this.timer === undefined) return
    this.clock.clearInterval(this.timer)
    this.timer = undefined
  }

  private async run(reason: RefreshReason): Promise<boolean> {
    if (this.disposed || this.inFlight || (reason === 'automatic' && (!this.enabled || this.pausedAfterFailure))) {
      return false
    }

    this.inFlight = true
    try {
      const succeeded = await this.refresh(reason)
      if (!succeeded && this.enabled) {
        this.pausedAfterFailure = true
        this.stopTimer()
      }
      return succeeded
    } finally {
      this.inFlight = false
    }
  }
}

export const systemAutoRefreshClock: AutoRefreshClock = {
  setInterval(callback, intervalMs) {
    return globalThis.setInterval(callback, intervalMs)
  },
  clearInterval(handle) {
    globalThis.clearInterval(handle as ReturnType<typeof setInterval>)
  },
  currentTimeMs() {
    return Date.now()
  }
}
