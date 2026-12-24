import { assert, test } from 'orca/testing'
import { AutoRefreshController, type AutoRefreshClock } from './auto-refresh'

class ControlledClock implements AutoRefreshClock {
  now = 0
  private nextId = 1
  private timers = new Map<number, { callback: () => void; intervalMs: number; nextAt: number }>()

  setInterval(callback: () => void, intervalMs: number): unknown {
    const id = this.nextId++
    this.timers.set(id, { callback, intervalMs, nextAt: this.now + intervalMs })
    return id
  }

  clearInterval(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  async advance(ms: number) {
    const target = this.now + ms
    while (true) {
      const nextAt = Math.min(...[...this.timers.values()].map((timer) => timer.nextAt), Infinity)
      if (nextAt > target) break
      this.now = nextAt
      for (const timer of [...this.timers.values()].filter((entry) => entry.nextAt === nextAt)) {
        timer.nextAt += timer.intervalMs
        timer.callback()
      }
      await Promise.resolve()
    }
    this.now = target
    await Promise.resolve()
  }

  get activeTimers() {
    return this.timers.size
  }
}

test('refreshes on visibility and every 60 seconds, stopping when disabled or disposed', async () => {
  const clock = new ControlledClock()
  const calls: number[] = []
  const controller = new AutoRefreshController(clock, 60_000, async () => {
    calls.push(clock.now)
    return true
  })

  controller.sync(true)
  await clock.advance(0)
  assert.deepEqual(calls, [0])
  await clock.advance(59_999)
  assert.deepEqual(calls, [0])
  await clock.advance(1)
  assert.deepEqual(calls, [0, 60_000])
  await clock.advance(60_000)
  assert.deepEqual(calls, [0, 60_000, 120_000])

  controller.sync(false)
  assert.equal(clock.activeTimers, 0)
  await clock.advance(120_000)
  assert.equal(calls.length, 3)

  controller.sync(true)
  controller.dispose()
  assert.equal(clock.activeTimers, 0)
  await clock.advance(60_000)
  assert.equal(calls.length, 3)
})

test('does not overlap requests and pauses repeated automatic retries after failure', async () => {
  const clock = new ControlledClock()
  let resolveFirst: ((succeeded: boolean) => void) | undefined
  let calls = 0
  const controller = new AutoRefreshController(clock, 60_000, () => {
    calls += 1
    if (calls === 1) return new Promise<boolean>((resolve) => (resolveFirst = resolve))
    return Promise.resolve(false)
  })

  controller.sync(true)
  await clock.advance(0)
  assert.equal(calls, 1)
  await clock.advance(60_000)
  assert.equal(calls, 1)

  resolveFirst?.(true)
  await Promise.resolve()
  await clock.advance(60_000)
  assert.equal(calls, 2)
  await Promise.resolve()
  assert.equal(clock.activeTimers, 0)
  await clock.advance(180_000)
  assert.equal(calls, 2)

  controller.sync(false)
  controller.sync(true)
  assert.equal(clock.activeTimers, 1)
  controller.dispose()
})

test('replaces an enabled interval without creating a second timer', async () => {
  const clock = new ControlledClock()
  const calls: number[] = []
  const controller = new AutoRefreshController(clock, 60_000, async () => {
    calls.push(clock.now)
    return true
  })

  controller.sync(true)
  await clock.advance(0)
  controller.setIntervalMs(120_000)
  assert.equal(clock.activeTimers, 1)
  await clock.advance(119_999)
  assert.deepEqual(calls, [0])
  await clock.advance(1)
  assert.deepEqual(calls, [0, 120_000])
  assert.equal(clock.activeTimers, 1)
  controller.dispose()
})
