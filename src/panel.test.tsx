import { pairingSourceKey } from './source-selection'
import { assert, hostError, mockHost as createHost, mount as mountPanel, test } from 'orca/testing'
import type { MountOptions } from 'orca/testing'
import { buildSnapshot } from './snapshot-builder'
import * as panel from './panel'
import type { BotSource } from './model'
import type { AutoRefreshClock } from './auto-refresh'
import { AVERY_SOURCE, snapshot } from './test-fixtures'

function mockHost(options: Parameters<typeof createHost>[0] = {}) {
  return createHost({
    ...options,
    storage: { selectedSourceKeys: [AVERY_SOURCE.key], ...options.storage }
  })
}

// Tests for explicit actions keep automatic visibility refresh disabled unless they opt in.
function mount(module: typeof panel, options?: MountOptions) {
  return mountPanel(module, { visible: false, host: mockHost(), ...options })
}

class PanelClock implements AutoRefreshClock {
  now = 0
  private nextId = 1
  private timers = new Map<number, { callback: () => void; intervalMs: number; nextAt: number }>()

  setInterval(callback: () => void, intervalMs: number): unknown {
    const id = this.nextId++
    this.timers.set(id, { callback, intervalMs, nextAt: this.now + intervalMs })
    return id
  }

  clearInterval(handle: unknown) {
    this.timers.delete(handle as number)
  }

  currentTimeMs = () => this.now

  get activeTimers() {
    return this.timers.size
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
}

test('starts a fresh install without stored sources or sample Items', async () => {
  const view = await mountPanel(panel, { visible: false })

  assert.ok(view.find({ text: 'Add a bot in Settings to see its Items.' }))
  assert.equal(view.find({ type: 'Button', text: 'Refresh' })?.props.disabled, true)
  assert.equal(view.find({ text: /CURRENT DATA|STALE DATA/ }), null)
  assert.equal(view.find({ text: /Data is stale/ }), null)
  assert.equal(view.find({ text: snapshot.jobs[0].title }), null)
  assert.ok(view.find({ text: /Last refresh:/ }))
  assert.equal(view.find({ text: /Auto-refresh active every 60 seconds/ }), null)
  assert.equal(view.find({ text: /Refresh completed:/ }), null)
  assert.equal(view.find({ text: /T\d{2}:\d{2}:\d{2}.*Z/ }), null)
  assert.equal(view.find({ text: /^\d+ Items$/ }), null)
  assert.equal(view.find({ text: /dispatch links$/ }), null)
  assert.equal(view.find({ text: /work records$/ }), null)
  assert.equal(view.find({ text: /exact joins$/ }), null)
  assert.equal(view.find({ text: /Avery snapshot freshness/i }), null)
  assert.equal(view.find({ text: /Project orca/ }), null)
  assert.equal(view.find({ text: /Item to dispatch\/work relation/ }), null)
  assert.equal(view.find({ text: /Current evidence:/ }), null)
  assert.equal(view.find({ text: /Evidence source:/ }), null)
  assert.equal(view.find({ text: /Secondary detail:/ }), null)
  assert.equal(view.find({ text: /Owner:/ }), null)
  assert.deepEqual(view.errors, [])

  await view.unmount()
})

test('shows native decision prompts and options only in expanded Needs you details', async () => {
  const question = {
    text: 'Which rollout window should we use?',
    decisions: [{
      question: 'Which rollout window should we use?',
      replies: [
        { label: 'Morning', detail: 'The operators are online.', recommended: true },
        { label: 'Evening' }
      ]
    }, { question: 'Who should review the result?', replies: [] }]
  }
  const item = { number: 1, title: 'Review rollout', status: 'needs-you', assignee: { name: 'Fixture' }, updatedAt: 1, question,
    chat: { kind: 'chat', title: 'rollout-planning' } }
  const single = { ...item, number: 3, title: 'Single question', question: { ...question, decisions: question.decisions.slice(0, 1) } }
  const next = buildSnapshot({ ok: true, result: { items: [item, { ...item, number: 2, title: 'Closed rollout', status: 'done' }, single] } },
    { ok: true, result: { items: [] } })
  assert.equal(next.jobs.find((job) => job.number === 2)?.decisions, undefined)
  const view = await mount(panel, { host: mockHost({ requests: { 'overview.snapshot.refresh': () => next } }) })
  await view.press({ text: 'Refresh' })
  assert.equal(view.find({ text: 'A. Morning' }), null)
  assert.equal(view.find({ text: /Chat: rollout-planning/ }), null)
  await view.press({ type: 'ListItem', text: /Review rollout/ })
  assert.ok(view.find({ text: /Chat: rollout-planning/ }))
  for (const text of [/Question 1\/2:.*Which rollout window/, /Question 2\/2:.*Who should review/, 'A. Morning', 'B. Evening', 'Recommended', 'The operators are online.']) {
    assert.ok(view.find({ text }), String(text))
  }
  await view.press({ type: 'ListItem', text: /Single question/ })
  assert.ok(view.find({ text: /Question 1\/1:.*Which rollout window/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('decision options prepare owner-bound drafts for local and paired duplicate names without stale fallback', async () => {
  const local: BotSource = {
    key: '11111111-1111-4111-8111-111111111111::aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    botId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    botName: 'Shared Owner',
    label: 'Shared Owner',
    runtimeId: '11111111-1111-4111-8111-111111111111',
    selector: 'local',
    environment: 'Local'
  }
  const paired: BotSource = {
    ...local,
    key: '22222222-2222-4222-8222-222222222222::bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    botId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    runtimeId: '22222222-2222-4222-8222-222222222222',
    selector: 'paired-runtime',
    environment: 'Paired Runtime'
  }
  const stale: BotSource = {
    ...local,
    key: '33333333-3333-4333-8333-333333333333::cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    botId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    runtimeId: '33333333-3333-4333-8333-333333333333',
    selector: 'stale-runtime',
    environment: 'Stale Runtime'
  }
  const decision = [{ question: 'Choose one', replies: [{ label: 'First option' }, { label: 'Second option' }] }]
  const base = snapshot.jobs[0]
  const localJob = { ...base, source: local, number: 2101, title: 'Local owner decision', status: 'Needs you' as const, decisions: decision }
  const pairedJob = { ...base, source: paired, number: 2102, title: 'Paired owner decision', status: 'Needs you' as const, decisions: decision }
  const staleJob = { ...base, source: stale, number: 2103, title: 'Stale owner decision', status: 'Needs you' as const, decisions: decision }
  let sends = 0
  let sentInput: { sourceKey: string; message: string } | null = null
  const host = mockHost({
    storage: { selectedSourceKeys: [local.key, paired.key, stale.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [local, paired] }),
      'overview.snapshot.refresh': () => ({ ...snapshot, jobs: [localJob, pairedJob, staleJob] }),
      'overview.home-message.send': (input) => {
        sends += 1
        sentInput = input
        return { status: 'sent' as const, target: null, requestId: 'fixture-request', message: 'Accepted by fixture.' }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Refresh' })

  await view.press({ type: 'ListItem', text: /Local owner decision/ })
  await view.press({ text: 'A. First option' })
  assert.equal(view.valueOf({ label: 'Bot' }), local.key)
  assert.equal(view.valueOf({ label: 'Message' }), 'Item #2101 — Local owner decision\nAnswer: A. First option')
  await view.type({ label: 'Message' }, 'Existing local draft', { replace: true })
  await view.press({ text: 'B. Second option' })
  assert.equal(view.valueOf({ label: 'Message' }), 'Existing local draft\n\nItem #2101 — Local owner decision\nAnswer: B. Second option')
  await view.press({ type: 'ListItem', text: /Local owner decision/ })

  await view.press({ type: 'ListItem', text: /Paired owner decision/ })
  await view.press({ text: 'B. Second option' })
  assert.equal(view.valueOf({ label: 'Bot' }), paired.key)
  assert.equal(view.valueOf({ label: 'Message' }), 'Item #2102 — Paired owner decision\nAnswer: B. Second option')
  assert.equal(sends, 0)
  await view.select({ label: 'Bot' }, local.key)
  assert.equal(view.valueOf({ label: 'Message' }), 'Existing local draft\n\nItem #2101 — Local owner decision\nAnswer: B. Second option')
  await view.select({ label: 'Bot' }, paired.key)
  await view.press({ type: 'ListItem', text: /Paired owner decision/ })

  await view.press({ type: 'ListItem', text: /Stale owner decision/ })
  await view.press({ text: 'A. First option' })
  assert.equal(view.valueOf({ label: 'Bot' }), paired.key)
  assert.equal(view.valueOf({ label: 'Message' }), 'Item #2102 — Paired owner decision\nAnswer: B. Second option')
  assert.ok(view.find({ text: /owner is unavailable/ }))
  assert.equal(sends, 0)

  await view.press({ text: 'Send' })
  assert.equal(sends, 1)
  assert.equal(sentInput?.sourceKey, paired.key)
  assert.equal(sentInput?.message, 'Item #2102 — Paired owner decision\nAnswer: B. Second option')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('groups Items by a single Parent item UID on the child description', async () => {
  const base = { status: 'waiting', assignee: { name: 'Fixture' } }
  const older = { ...base, number: 1, uid: '00000000-0000-4000-8000-000000000001', title: 'Older Item', updatedAt: 1,
    description: 'Child item UID: 00000000-0000-4000-8000-000000000002' }
  const newer = { ...base, status: 'done', number: 2, uid: '00000000-0000-4000-8000-000000000002', title: 'Newer Item', updatedAt: 4,
    description: 'Parent item UID: 00000000-0000-4000-8000-000000000001' }
  const descendant = { ...base, number: 3, uid: '00000000-0000-4000-8000-000000000003', title: 'Descendant Item',
    description: 'Parent item UID: 00000000-0000-4000-8000-000000000002', updatedAt: 2 }
  const standalone = { ...base, number: 4, title: 'Standalone Item', updatedAt: 3 }
  const host = mockHost({ requests: { 'overview.snapshot.refresh': () => buildSnapshot(
    { ok: true, result: { items: [older, newer, descendant, standalone] } },
    { ok: true, result: { items: [] } }
  ) } })
  const view = await mount(panel, { host })
  await view.press({ text: 'Refresh' })
  const homeTree = () => {
    const tree = view.tree()
    assert.ok(tree && typeof tree === 'object')
    return JSON.stringify(tree.children?.[1])
  }
  let home = homeTree()
  assert.equal(home.split('"background":"card"').length - 1, 1)
  assert.equal(home.includes(newer.title), false)
  assert.ok(home.indexOf(older.title) < home.indexOf(standalone.title))
  assert.equal(view.findAll({ type: 'RelativeTime' }).filter(({ props }) => props.at === newer.updatedAt).length, 1)
  assert.equal(view.find({ text: /Item updated/ }), null)
  const olderRow = { type: 'ListItem', text: /Older Item/ }
  await view.press(olderRow)
  assert.ok(view.find({ text: /Item updated/ }))
  const childRow = { type: 'ListItem', text: /Newer Item/ }
  assert.ok(view.find(childRow))
  assert.equal(homeTree().includes('\u21b3'), false)
  assert.equal(view.find({ text: 'Descendant Item' }), null)
  assert.equal(homeTree().split('"background":"card"').length - 1, 1)
  await view.press(childRow)
  assert.ok(view.find({ text: 'Descendant Item' }))
  await view.press(childRow)
  assert.equal(view.find({ text: 'Descendant Item' }), null)
  await view.press(olderRow)
  assert.equal(view.find({ text: /Item updated/ }), null)

  newer.description += '\nParent item UID: 00000000-0000-4000-8000-000000000099'
  await view.press({ text: 'Refresh' })
  home = homeTree()
  assert.equal(home.split('"background":"card"').length - 1, 1)
  assert.ok(home.indexOf(newer.title) < home.indexOf(older.title))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('renders Home sections by group priority and keeps update order within a section', async () => {
  const base = snapshot.jobs[0]
  const parent = { ...base, uid: 'fixture-parent', number: 1001, status: 'Waiting' as const, title: 'Waiting parent', updatedAt: 100 }
  const child = { ...base, parentItemUid: parent.uid, number: 1002, status: 'Needs you' as const, title: 'Owner decision child', updatedAt: 200 }
  const waiting = { ...base, number: 1003, status: 'Waiting' as const, title: 'Waiting active row', updatedAt: 400 }
  const working = { ...base, number: 1004, status: 'In progress' as const, title: 'Working active row', updatedAt: 300 }
  const planned = { ...base, number: 1005, status: 'Planned' as const, title: 'Planned standalone row', updatedAt: 500 }
  const host = mockHost({ requests: {
    'overview.snapshot.refresh': () => ({ ...snapshot, jobs: [planned, working, child, waiting, parent] })
  } })
  const view = await mount(panel, { host })
  await view.press({ text: 'Refresh' })
  const sectionHeadings = view.findAll({ type: 'Text', text: /^(Needs you|In progress \/ Waiting|Planned)$/ })
  assert.deepEqual(sectionHeadings.map(({ text }) => text),
  ['Needs you', 'In progress / Waiting', 'Planned'])
  assert.ok(sectionHeadings.every(({ props }) => props.size === 'sm'))
  assert.deepEqual(view.findAll({ type: 'ListItem' }).map(({ text }) =>
    [parent, waiting, working, planned].find(({ title }) => text.includes(title))?.title),
  [parent.title, waiting.title, working.title, planned.title])
  assert.equal(view.find({ text: child.title }), null)
  await view.press({ type: 'ListItem', text: /Waiting parent/ })
  assert.ok(view.find({ text: child.title }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('renders one status-appropriate activity line per Summary card', async () => {
  const working = {
    ...snapshot.jobs[0],
    number: 1001,
    title: 'Original working title that remains fully readable when the sidebar becomes narrow',
    status: 'In progress' as const,
    sourceStatus: 'in-progress',
    activeEvidence: 'Duplicated active evidence that must not render',
    work: { dispatchId: 'ctx_working', title: 'Verified active work', state: 'working', agent: null, workspace: null, server: null }
  }
  const needsYou = {
    ...snapshot.jobs[0],
    number: 1002,
    title: 'Original needs-you title',
    status: 'Needs you' as const,
    sourceStatus: 'needs-you',
    activeEvidence: 'Documented decision needed',
    work: null
  }
  const completed = {
    ...snapshot.jobs[0],
    number: 1003,
    title: 'Original idle title',
    status: 'Planned' as const,
    sourceStatus: 'planned',
    work: { dispatchId: 'ctx_done', title: 'Verified completed work', state: 'completed', agent: null, workspace: null, server: null }
  }
  const waitingWorking = {
    ...snapshot.jobs[0],
    number: 1004,
    title: 'Waiting Item with linked worker activity',
    status: 'Waiting' as const,
    sourceStatus: 'waiting',
    activeEvidence: 'Documented waiting reason hidden while exact work is active',
    work: { dispatchId: 'ctx_wait_working', title: 'Verified linked worker task', state: 'working', agent: 'codex', workspace: null, server: null }
  }
  const waitingNoStart = {
    ...snapshot.jobs[0],
    number: 1005,
    title: 'Waiting Item with NOSTART work',
    status: 'Waiting' as const,
    sourceStatus: 'waiting',
    activeEvidence: 'Documented waiting reason remains visible',
    work: { dispatchId: 'ctx_wait_nostart', title: 'NOSTART must not appear active', state: 'nostart', agent: 'codex', workspace: null, server: null }
  }
  const host = mockHost({ requests: { 'overview.snapshot.refresh': () => ({ ...snapshot, jobs: [working, needsYou, completed, waitingWorking, waitingNoStart], warnings: [] }) } })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  for (const job of [working, needsYou, completed, waitingWorking, waitingNoStart]) {
    await view.press({ type: 'ListItem', text: new RegExp(job.title) })
  }
  assert.ok(view.find({ text: /Active work/ }))
  assert.ok(view.find({ text: /Verified active work/ }))
  assert.equal(view.find({ text: /Duplicated active evidence/ }), null)
  assert.ok(view.find({ text: /Needs you/ }))
  assert.ok(view.find({ text: /Documented decision needed/ }))
  assert.ok(view.find({ text: /Last completed/ }))
  assert.ok(view.find({ text: /Verified completed work/ }))
  assert.ok(view.find({ text: /Verified linked worker task/ }))
  assert.equal(view.find({ text: /Documented waiting reason hidden/ }), null)
  assert.ok(view.find({ text: /Documented waiting reason remains visible/ }))
  assert.equal(view.find({ text: /NOSTART must not appear active/ }), null)
  assert.equal(view.find({ text: /Evidence source:|Secondary detail:|Current evidence:/ }), null)
  const titles = view.findAll({ type: 'Text', text: working.title })
  assert.equal(titles.length, 1)
  const [title] = titles
  const updated = view.find({ text: /Item updated/ })
  const tree = JSON.stringify(view.tree())
  assert.equal(title?.props.size, 'sm')
  assert.equal(title?.props.weight, 'regular')
  const number = view.find({ type: 'Text', text: /#\s*1001/ })
  assert.equal(number?.props.size, title?.props.size)
  assert.equal(number?.props.muted, true)
  assert.equal(updated?.props.size, 'sm')
  assert.equal(updated?.props.muted, true)
  assert.ok(tree.includes('"grow":true'))
  assert.ok(tree.includes('"minWidth":0'))
  assert.ok(tree.includes('"shrink":false'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('renders accessible Item-status glyphs from actual Item statuses', async () => {
  const base = snapshot.jobs[0]
  const statuses = [
    { number: 1101, status: 'Needs you' as const, sourceStatus: 'needs-you' },
    { number: 1102, status: 'In progress' as const, sourceStatus: 'in-progress' },
    { number: 1103, status: 'Waiting' as const, sourceStatus: 'waiting' },
    { number: 1104, status: 'Planned' as const, sourceStatus: 'planned' },
    { number: 1105, status: 'Done' as const, sourceStatus: 'done' },
    { number: 1106, status: 'Canceled' as const, sourceStatus: 'canceled' }
  ].map((entry) => ({ ...base, ...entry, title: `${entry.status} fixture`, work: null }))
  const host = mockHost({ requests: { 'overview.snapshot.refresh': () => ({ ...snapshot, capturedAt: Date.now(), jobs: statuses }) } })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  for (const job of statuses) await view.press({ type: 'ListItem', text: new RegExp(job.title) })
  const icons = view.findAll({ type: 'Image' })
  for (const { status } of statuses) {
    const path = `assets/status/${status.toLowerCase().replaceAll(' ', '-')}.png`
    assert.deepEqual(icons.filter(({ props }) => props.src === path).map(({ props }) => props.alt), [status])
  }
  await view.unmount()
})

test('Refresh replaces data and omits current and stale presentation', async () => {
  const next = {
    ...snapshot,
    capturedAt: Date.now(),
    warnings: []
  }
  const host = mockHost({
    requests: {
      'overview.snapshot.refresh': () => next
    }
  })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  assert.ok(view.find({ text: /Last refresh:/ }))
  assert.equal(view.find({ text: 'CURRENT DATA' }), null)
  assert.equal(view.find({ text: 'STALE DATA' }), null)
  assert.equal(view.find({ text: new RegExp(new Date(next.capturedAt).toISOString()) }), null)
  assert.equal(view.find({ text: /Refresh completed at/ }), null)
  assert.deepEqual(view.refusals, [])
  assert.deepEqual(view.errors, [])

  await view.unmount()
})

test('keeps the Home refresh controls compact while a manual request is pending', async () => {
  const next = { ...snapshot, capturedAt: Date.now() }
  let finish!: (value: typeof next) => void
  const pending = new Promise<typeof next>((resolve) => { finish = resolve })
  let started!: () => void
  const requestStarted = new Promise<void>((resolve) => { started = resolve })
  const host = mockHost({ requests: { 'overview.snapshot.refresh': () => {
    started()
    return pending
  } } })
  const view = await mount(panel, { host })
  const pressing = view.press({ text: 'Refresh' })
  await requestStarted
  try {
    for (let attempt = 0; attempt < 20 && !view.find({ type: 'Spinner' }); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.ok(view.find({ text: 'Refresh' }))
    assert.ok(view.find({ text: /Last refresh:/ }))
    const spinner = view.find({ type: 'Spinner' })
    assert.equal(spinner?.props.label, 'Refreshing')
    assert.equal(spinner?.props.labelHidden, true)
    assert.equal(view.find({ text: /Refreshing selected bot Items/ }), null)
  } finally {
    finish(next)
    await pressing
    assert.equal(view.find({ type: 'Spinner' }), null)
    assert.equal(view.find({ type: 'Button', text: 'Refresh' })?.props.icon, 'refresh')
    await view.unmount()
  }
})

test('restores the last successful snapshot and timestamp after Home is reopened', async () => {
  const capturedAt = Date.now()
  const title = 'Item from the last successful refresh'
  const next = { ...snapshot, capturedAt, jobs: [{ ...snapshot.jobs[0], title }] }
  const view = await mount(panel, {
    host: mockHost({
      requests: {
        'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
        'overview.snapshot.refresh': () => next
      }
    })
  })
  assert.ok(view.find({ text: 'Last refresh: Not yet' }))
  await view.press({ text: 'Refresh' })
  const persisted = view.persisted
  await view.unmount()

  const reopened = await mount(panel, {
    persisted,
    host: mockHost({
      storage: { selectedSourceKeys: persisted.storage.selectedSourceKeys },
      requests: { 'overview.snapshot.refresh': () => { throw hostError('refresh_failed', 'Fixture refresh failed') } }
    })
  })
  assert.ok(reopened.find({ text: title }))
  assert.ok(reopened.find({ text: /Last refresh: \d+s ago/ }))
  await reopened.press({ text: 'Refresh' })
  assert.ok(reopened.find({ text: title }))
  assert.ok(reopened.find({ text: /Last refresh: \d+s ago/ }))
  await reopened.unmount()

  const differentSelection = await mount(panel, {
    persisted,
    host: mockHost({ storage: { selectedSourceKeys: ['different-runtime::different-bot'] } })
  })
  assert.ok(differentSelection.find({ text: 'Last refresh: Not yet' }))
  assert.equal(differentSelection.find({ text: title }), null)
  await differentSelection.unmount()
})

test('Home last refresh shows live seconds without adding requests and stops ticking when hidden by another tab', async () => {
  const clock = new PanelClock()
  panel.setRefreshClockForTests(clock)
  let snapshotRequests = 0
  const initial = await mount(panel, {
    host: mockHost({ requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
      'overview.snapshot.refresh': () => {
        snapshotRequests += 1
        return { ...snapshot, capturedAt: clock.now }
      }
    } })
  })
  await initial.press({ text: 'Refresh' })
  const persisted = initial.persisted
  await initial.unmount()

  const reopened = await mount(panel, {
    visible: true,
    persisted,
    host: mockHost({
      storage: { selectedSourceKeys: persisted.storage.selectedSourceKeys },
      requests: {
        'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
        'overview.snapshot.refresh': () => {
          snapshotRequests += 1
          throw hostError('refresh_failed', 'Fixture refresh failed')
        }
      }
    })
  })
  await clock.advance(0)
  await reopened.settled()
  assert.equal(snapshotRequests, 2)
  assert.ok(reopened.find({ text: 'Last refresh: 0s ago' }))
  assert.equal(clock.activeTimers, 1)

  await clock.advance(59_000)
  await reopened.settled()
  assert.ok(reopened.find({ text: 'Last refresh: 59s ago' }))
  assert.equal(snapshotRequests, 2)
  await clock.advance(1_000)
  await reopened.settled()
  assert.ok(reopened.find({ text: 'Last refresh: 1m 0s ago' }))
  assert.equal(snapshotRequests, 2)
  await clock.advance(2_000)
  await reopened.settled()
  assert.ok(reopened.find({ text: 'Last refresh: 1m 2s ago' }))
  assert.equal(snapshotRequests, 2)

  await reopened.press({ type: 'Button', text: 'Settings' })
  assert.equal(clock.activeTimers, 0)
  await reopened.unmount()
  panel.setRefreshClockForTests(null)
})

test('applies the selected font size to navigation, Home, Settings and Active Sessions after reopening', async () => {
  const activeSessionTitle = 'Review active typography'
  const activeSessions = {
    capturedAt: snapshot.capturedAt,
    workers: [{
      id: 'typography-worker', kind: 'worker' as const, source: AVERY_SOURCE, title: activeSessionTitle,
      agent: 'codex', workspace: 'typography-worker', workspaceId: 'typography-worker-id', server: null, startedAt: 1000
    }],
    sources: [{ source: AVERY_SOURCE, status: 'ok' as const, message: 'Loaded.', itemCount: 1 }]
  }
  const host = mockHost({
    storage: { selectedSourceKeys: [AVERY_SOURCE.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
      'overview.snapshot.refresh': () => snapshot,
      'overview.sessions.refresh': () => activeSessions
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Refresh' })
  await view.press({ type: 'Button', text: 'Settings' })
  await view.select({ label: 'Font size' }, '12')
  assert.equal(view.persisted.storage.jobProgressFontSize, '12')
  assert.equal(view.find({ type: 'Button', text: 'Home' })?.props.size, 'xs')
  assert.equal(view.find({ type: 'Text', text: AVERY_SOURCE.botName })?.props.size, 'xs')
  await view.press({ type: 'Button', text: 'Active Sessions' })
  await view.press({ text: 'Refresh' })
  assert.equal(view.find({ type: 'Text', text: activeSessionTitle })?.props.size, 'xs')
  const persisted = view.persisted
  await view.unmount()

  const reopened = await mount(panel, { host, persisted })
  assert.equal(reopened.find({ type: 'Text', text: snapshot.jobs[0].title })?.props.size, 'xs')
  await reopened.press({ type: 'Button', text: 'Settings' })
  await reopened.select({ label: 'Font size' }, '14')
  assert.equal(reopened.find({ type: 'Text', text: AVERY_SOURCE.botName })?.props.size, 'sm')
  await reopened.press({ type: 'Button', text: 'Active Sessions' })
  await reopened.press({ text: 'Refresh' })
  assert.equal(reopened.find({ type: 'Text', text: activeSessionTitle })?.props.size, 'sm')
  await reopened.press({ type: 'Button', text: 'Home' })
  assert.equal(reopened.find({ type: 'Text', text: snapshot.jobs[0].title })?.props.size, 'sm')
  await reopened.unmount()
})

test('renders Home, Warnings and Settings without Message or Demo tabs', async () => {
  const view = await mount(panel)

  assert.equal(view.find({ text: 'Demo' }), null)
  assert.equal(view.find({ text: 'Summary' }), null)
  assert.equal(view.find({ type: 'Button', text: 'Message' }), null)
  for (const viewName of ['Home', 'Warnings', 'Settings']) {
    assert.equal(view.find({ type: 'Button', text: viewName })?.props.size, 'xs')
  }
  assert.equal(view.find({ type: 'Text', text: 'Choose bot' })?.props.size, 'sm')
  assert.equal(view.find({ type: 'Text', text: 'Message' })?.props.size, 'sm')
  assert.equal(view.find({ text: 'Choose a bot · Home Chat' }), null)
  assert.equal(view.find({ label: /verified owner Home Chat/ }), null)
  assert.ok(view.find({ label: 'Bot' }))
  assert.ok(view.find({ label: 'Message' }))
  await view.press({ type: 'Button', text: 'Warnings' })
  assert.ok(view.find({ text: /Worker data warnings/ }))
  await view.press({ type: 'Button', text: 'Settings' })
  assert.ok(view.find({ text: /Explicit bot sources/ }))
  await view.press({ type: 'Button', text: 'Home' })
  assert.ok(view.find({ text: /Last refresh:/ }))
  assert.deepEqual(view.errors, [])

  await view.unmount()
})

test('Home composer sends only on explicit Send and keeps refresh and navigation side-effect free', async () => {
  const blair: BotSource = {
    key: '11111111-1111-4111-8111-111111111111::90000000-0000-4000-8000-000000000001',
    botId: '90000000-0000-4000-8000-000000000001',
    botName: 'Blair — Chief Of Staff',
    label: 'Blair',
    runtimeId: '11111111-1111-4111-8111-111111111111',
    selector: 'local',
    environment: 'Local'
  }
  let sends = 0
  let sentInput: { sourceKey: string; message: string; operationId: string } | null = null
  const host = mockHost({
    storage: { selectedSourceKeys: [blair.key, AVERY_SOURCE.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [blair, AVERY_SOURCE] }),
      'overview.home-message.send': (input) => {
        sends += 1
        sentInput = input
        return {
          status: 'sent' as const,
          target: { source: blair, sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', homeOf: 'owner' as const },
          requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          message: 'Accepted by the selected owner Home Chat.'
        }
      }
    }
  })
  const view = await mount(panel, { host })

  assert.equal(sends, 0)
  assert.equal(view.valueOf({ label: 'Bot' }), AVERY_SOURCE.key)
  await view.select({ label: 'Bot' }, blair.key)
  assert.equal(sends, 0)
  const multiline = 'Do not send this draft\nwith a second line\nand a long third line that must scroll inside the fixed viewport.'
  await view.type({ label: 'Message' }, multiline, { replace: true })
  assert.equal(sends, 0)
  assert.equal(view.valueOf({ label: 'Message' }), multiline)
  assert.equal(view.find({ label: 'Message' })?.props.rows, 2)
  assert.equal(view.find({ label: 'Message' })?.props.maxLength, undefined)
  assert.equal(view.find({ label: 'Message' })?.props.onSubmit, undefined)
  const compactTree = JSON.stringify(view.tree())
  assert.ok(compactTree.includes('"gap":"none"'))
  assert.ok(compactTree.includes('"height":64'))
  assert.ok(compactTree.includes('"scroll":"y"'))
  assert.ok(view.find({ label: 'Bot' })?.props.options.some((option: { label: string }) => option.label === 'Blair · Home Chat'))
  await view.press({ text: 'Refresh' })
  assert.equal(sends, 0)
  assert.equal(view.valueOf({ label: 'Message' }), multiline)
  assert.equal(view.valueOf({ label: 'Bot' }), blair.key)
  await view.press({ type: 'Button', text: 'Warnings' })
  await view.press({ type: 'Button', text: 'Home' })
  assert.equal(sends, 0)
  assert.equal(view.valueOf({ label: 'Message' }), multiline)
  assert.equal(view.valueOf({ label: 'Bot' }), blair.key)
  await view.press({ text: 'Clear' })
  assert.equal(sends, 0)
  assert.equal(view.valueOf({ label: 'Message' }), '')
  assert.equal(view.valueOf({ label: 'Bot' }), blair.key)

  await view.type({ label: 'Message' }, 'Literal $() ` body', { replace: true })
  await view.press({ text: 'Send' })
  assert.equal(sends, 1)
  assert.equal(sentInput?.sourceKey, blair.key)
  assert.equal(sentInput?.message, 'Literal $() ` body')
  assert.ok(sentInput?.operationId.startsWith('job-progress:'))
  assert.ok(view.find({ text: /Accepted by the selected owner Home Chat/ }))
  assert.equal(view.valueOf({ label: 'Message' }), '')
  assert.deepEqual(view.errors, [])
  await view.unmount()

  const reopened = await mount(panel, { host })
  assert.equal(reopened.valueOf({ label: 'Bot' }), blair.key)
  assert.equal(reopened.valueOf({ label: 'Message' }), '')
  assert.equal(sends, 1)
  await reopened.unmount()
})

test('Home picker follows Selected sources and clears a removed target without clearing its draft', async () => {
  const blair: BotSource = {
    key: '11111111-1111-4111-8111-111111111111::90000000-0000-4000-8000-000000000001',
    botId: '90000000-0000-4000-8000-000000000001',
    botName: 'Blair — Chief Of Staff',
    label: 'Blair',
    runtimeId: '11111111-1111-4111-8111-111111111111',
    selector: 'local',
    environment: 'Local'
  }
  let sends = 0
  const host = mockHost({
    storage: { selectedSourceKeys: [blair.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [blair, AVERY_SOURCE] }),
      'overview.home-message.send': () => {
        sends += 1
        throw new Error('must not send')
      }
    }
  })
  const view = await mount(panel, { host })

  const picker = view.find({ label: 'Bot' })
  assert.deepEqual(picker?.props.options.map((option: { value: string }) => option.value), [blair.key])
  await view.select({ label: 'Bot' }, blair.key)
  await view.type({ label: 'Message' }, 'Keep this unsent draft', { replace: true })
  await view.press({ type: 'Button', text: 'Settings' })
  await view.press({ text: 'Add' })
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [pairingSourceKey(blair), pairingSourceKey(AVERY_SOURCE)])
  await view.press({ type: 'Button', text: 'Home' })
  assert.deepEqual(
    view.find({ label: 'Bot' })?.props.options.map((option: { value: string }) => option.value),
    [AVERY_SOURCE.key, blair.key]
  )
  await view.press({ type: 'Button', text: 'Settings' })
  await view.press({ text: 'Remove' })
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [pairingSourceKey(AVERY_SOURCE)])
  await view.press({ type: 'Button', text: 'Home' })
  assert.equal(view.valueOf({ label: 'Bot' }), '')
  assert.equal(view.find({ label: 'Message' })?.props.value, 'Keep this unsent draft')
  assert.equal(view.find({ text: 'Send' })?.props.disabled, true)
  assert.deepEqual(
    view.find({ label: 'Bot' })?.props.options.map((option: { value: string }) => option.value),
    [AVERY_SOURCE.key]
  )
  assert.equal(sends, 0)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows an ambiguous send outcome and disables duplicate Send', async () => {
  const blair: BotSource = {
    key: '11111111-1111-4111-8111-111111111111::90000000-0000-4000-8000-000000000001',
    botId: '90000000-0000-4000-8000-000000000001',
    botName: 'Blair — Chief Of Staff',
    label: 'Blair',
    runtimeId: '11111111-1111-4111-8111-111111111111',
    selector: 'local',
    environment: 'Local'
  }
  let sends = 0
  const host = mockHost({
    storage: { selectedSourceKeys: [blair.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [blair] }),
      'overview.home-message.send': () => {
        sends += 1
        return {
          status: 'unknown' as const,
          target: { source: blair, sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', homeOf: 'owner' as const },
          requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          message: 'Outcome unknown. The message may have been accepted; Task Overview will not retry it automatically.'
        }
      }
    }
  })
  const view = await mount(panel, { host })

  await view.select({ label: 'Bot' }, blair.key)
  await view.type({ label: 'Message' }, 'Ambiguous send', { replace: true })
  await view.press({ text: 'Send' })
  assert.equal(sends, 1)
  assert.ok(view.find({ text: /may have been accepted/ }))
  assert.equal(view.find({ text: 'Send' })?.props.disabled, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('keeps surviving tabs usable while panel visibility changes', async () => {
  let calls = 0
  const view = await mount(panel, { visible: true, host: mockHost({ requests: {
    'overview.snapshot.refresh': () => {
      calls += 1
      return { ...snapshot, capturedAt: Date.now() }
    }
  } }) })

  assert.ok(view.find({ text: /Last refresh:/ }))
  assert.equal(calls, 1)
  await view.setVisible(false)
  assert.equal(view.find({ text: /Auto-refresh active|Auto-refresh stopped/ }), null)
  await view.setVisible(true)
  assert.equal(calls, 2)
  await view.press({ type: 'Button', text: 'Warnings' })
  assert.ok(view.find({ text: /Worker data warnings/ }))
  await view.press({ type: 'Button', text: 'Settings' })
  assert.ok(view.find({ text: /Explicit bot sources/ }))
  assert.equal(calls, 2)
  await view.press({ type: 'Button', text: 'Home' })
  assert.equal(calls, 3)
  assert.deepEqual(view.errors, [])

  await view.unmount()
})

test('moves latest shared worker warnings to Warnings without another fetch', async () => {
  const warning = 'A fixture bot could not be refreshed.'
  let requests = 0
  const host = mockHost({
    requests: {
      'overview.snapshot.refresh': () => {
        requests += 1
        return { ...snapshot, warnings: [warning] }
      }
    }
  })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  assert.equal(view.find({ text: warning }), null)
  await view.press({ type: 'Button', text: 'Warnings' })
  assert.ok(view.find({ text: warning }))
  assert.equal(requests, 1)
  await view.unmount()
})

test('polls active sessions only while Active Sessions is visible and refreshes each scope without changing Settings', async () => {
  const clock = new PanelClock()
  panel.setRefreshClockForTests(clock)
  const second: BotSource = {
    ...AVERY_SOURCE,
    key: '99999999-9999-4999-8999-999999999999::88888888-8888-4888-8888-888888888888',
    botId: '88888888-8888-4888-8888-888888888888',
    botName: 'Morgan - Engineering',
    label: 'Morgan',
    runtimeId: '99999999-9999-4999-8999-999999999999',
    selector: 'paired',
    environment: 'Paired'
  }
  let homeRequests = 0
  const sessionRequests: string[][] = []
  const host = mockHost({
    storage: { selectedSourceKeys: [AVERY_SOURCE.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE, second] }),
      'overview.snapshot.refresh': () => {
        homeRequests += 1
        return { ...snapshot, capturedAt: clock.now }
      },
      'overview.sessions.refresh': (input) => {
        sessionRequests.push([...input.sourceKeys])
        return { capturedAt: clock.now, workers: [], sources: [] }
      }
    }
  })
  const view = await mount(panel, { visible: true, host })
  await clock.advance(0)
  assert.equal(homeRequests, 1)
  assert.equal(sessionRequests.length, 0)
  await clock.advance(60_000)
  assert.equal(homeRequests, 2)
  assert.equal(sessionRequests.length, 0)

  await view.press({ type: 'Button', text: 'Active Sessions' })
  await clock.advance(0)
  assert.equal(view.find({ label: 'Cakupan' })?.props.value, 'settings')
  assert.deepEqual(sessionRequests, [[pairingSourceKey(AVERY_SOURCE)]])
  await clock.advance(120_000)
  assert.equal(sessionRequests.length, 2)

  await view.press({ type: 'Button', text: 'Warnings' })
  await clock.advance(120_000)
  assert.equal(sessionRequests.length, 2)
  await view.press({ type: 'Button', text: 'Active Sessions' })
  await clock.advance(0)
  assert.equal(sessionRequests.length, 3)

  await view.select({ label: 'Cakupan' }, 'all')
  await clock.advance(0)
  assert.deepEqual([...sessionRequests.at(-1) ?? []].sort(), [pairingSourceKey(AVERY_SOURCE), pairingSourceKey(second)].sort())
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [pairingSourceKey(AVERY_SOURCE)])

  await view.setVisible(false)
  await clock.advance(120_000)
  assert.equal(sessionRequests.length, 4)
  await view.setVisible(true)
  await clock.advance(0)
  assert.equal(sessionRequests.length, 5)
  await view.unmount()
  await clock.advance(120_000)
  assert.equal(sessionRequests.length, 5)
  panel.setRefreshClockForTests(null)
})

test('persists a validated Active Sessions refresh interval and defaults missing or invalid values to two minutes', async () => {
  const clock = new PanelClock()
  panel.setRefreshClockForTests(clock)
  const sessionRequests: number[] = []
  const host = mockHost({
    storage: { activeSessionRefreshIntervalMinutes: 'invalid' },
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
      'overview.sessions.refresh': () => {
        sessionRequests.push(clock.now)
        return { capturedAt: clock.now, workers: [], sources: [] }
      }
    }
  })
  const view = await mount(panel, { visible: true, host })
  await view.press({ type: 'Button', text: 'Settings' })
  const interval = view.find({ label: 'Active Sessions refresh' })
  assert.equal(interval?.props.value, '2')
  assert.deepEqual(interval?.props.options, [
    { value: 'off', label: 'Off' },
    { value: '1', label: '1 minute' },
    { value: '2', label: '2 minutes' },
    { value: '5', label: '5 minutes' },
    { value: '10', label: '10 minutes' }
  ])
  assert.equal(view.persisted.storage.activeSessionRefreshIntervalMinutes, '2')

  await view.select({ label: 'Active Sessions refresh' }, '5')
  assert.equal(view.persisted.storage.activeSessionRefreshIntervalMinutes, '5')
  assert.deepEqual(host.callsOf('storage.set').at(-1), {
    key: 'activeSessionRefreshIntervalMinutes', value: '5'
  })
  assert.equal(clock.activeTimers, 0)
  await view.press({ type: 'Button', text: 'Active Sessions' })
  await clock.advance(0)
  assert.deepEqual(sessionRequests, [clock.now])
  assert.equal(clock.activeTimers, 2)
  await clock.advance(299_999)
  assert.equal(sessionRequests.length, 1)
  await clock.advance(1)
  assert.equal(sessionRequests.length, 2)
  assert.equal(clock.activeTimers, 2)
  await view.unmount()
  panel.setRefreshClockForTests(null)
})

test('Off keeps only the visible label tick and enabling an interval adds one guarded polling timer', async () => {
  const clock = new PanelClock()
  panel.setRefreshClockForTests(clock)
  const sessionRequests: number[] = []
  const host = mockHost({
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }),
      'overview.sessions.refresh': () => {
        sessionRequests.push(clock.now)
        return { capturedAt: clock.now, workers: [], sources: [] }
      }
    }
  })
  const view = await mount(panel, { visible: true, host })
  await view.press({ type: 'Button', text: 'Settings' })
  await view.select({ label: 'Active Sessions refresh' }, 'off')
  assert.equal(view.persisted.storage.activeSessionRefreshIntervalMinutes, 'off')
  assert.deepEqual(host.callsOf('storage.set').at(-1), {
    key: 'activeSessionRefreshIntervalMinutes', value: 'off'
  })
  await view.press({ type: 'Button', text: 'Active Sessions' })
  await clock.advance(0)
  assert.deepEqual(sessionRequests, [])
  assert.equal(clock.activeTimers, 1)

  await view.setVisible(false)
  await view.setVisible(true)
  await clock.advance(0)
  assert.deepEqual(sessionRequests, [])
  assert.equal(clock.activeTimers, 1)
  await view.press({ text: 'Refresh' })
  assert.deepEqual(sessionRequests, [clock.now])
  assert.equal(clock.activeTimers, 1)
  assert.ok(view.find({ text: 'Last refresh: 0s ago' }))
  await clock.advance(59_000)
  await view.settled()
  assert.ok(view.find({ text: 'Last refresh: 59s ago' }))
  assert.deepEqual(sessionRequests, [0])
  await clock.advance(1_000)
  await view.settled()
  assert.ok(view.find({ text: 'Last refresh: 1m 0s ago' }))
  assert.deepEqual(sessionRequests, [0])
  await clock.advance(2_000)
  await view.settled()
  assert.ok(view.find({ text: 'Last refresh: 1m 2s ago' }))
  assert.deepEqual(sessionRequests, [0])

  await view.press({ type: 'Button', text: 'Settings' })
  await view.select({ label: 'Active Sessions refresh' }, '1')
  assert.deepEqual(host.callsOf('storage.set').at(-1), {
    key: 'activeSessionRefreshIntervalMinutes', value: '1'
  })
  assert.equal(clock.activeTimers, 0)
  await view.press({ type: 'Button', text: 'Active Sessions' })
  await clock.advance(0)
  assert.equal(sessionRequests.length, 2)
  assert.equal(clock.activeTimers, 2)
  await clock.advance(60_000)
  assert.equal(sessionRequests.length, 3)
  assert.equal(clock.activeTimers, 2)
  await view.unmount()
  panel.setRefreshClockForTests(null)
})

test('Warnings has a legible empty state from the latest fetched data', async () => {
  const next = { ...snapshot, capturedAt: snapshot.capturedAt + 4321, warnings: [] }
  const host = mockHost({ requests: { 'overview.snapshot.refresh': () => next } })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  await view.press({ type: 'Button', text: 'Warnings' })
  assert.ok(view.find({ text: /No worker data warnings/ }))
  assert.ok(view.find({ text: new RegExp(new Date(next.capturedAt).toISOString()) }))
  await view.unmount()
})

test('Active Sessions shows direct bot and worker sessions from multiple bots and excludes idle records', async () => {
  const second: BotSource = {
    ...AVERY_SOURCE,
    key: '99999999-9999-4999-8999-999999999999::88888888-8888-4888-8888-888888888888',
    botId: '88888888-8888-4888-8888-888888888888',
    botName: 'Morgan - Engineering',
    label: 'Morgan',
    runtimeId: '99999999-9999-4999-8999-999999999999',
    selector: 'local',
    environment: 'Local'
  }
  let openedInput: { sourceKey: string; workerId: string; workspaceId: string } | null = null
  const next = {
    ...snapshot,
    workers: [
      { id: 'bot-one', kind: 'bot' as const, source: AVERY_SOURCE, title: 'Coordinate active delivery', agent: 'codex',
        workspace: 'Avery home', workspaceId: null, server: null, startedAt: 1100 },
      { id: 'worker-one', kind: 'worker' as const, source: AVERY_SOURCE, title: 'Review active worker data', agent: 'codex',
        workspace: 'overview-worker', workspaceId: 'overview-worker-id', server: null, startedAt: 1000 },
      { id: 'worker-two', kind: 'worker' as const, source: second, title: 'Verify paired source mapping', agent: 'claude',
        workspace: null, workspaceId: null, server: 'remote.example.invalid', startedAt: 900 }
    ],
    sources: [
      { source: AVERY_SOURCE, status: 'ok' as const, message: 'Loaded.', itemCount: 1 },
      { source: second, status: 'ok' as const, message: 'Loaded.', itemCount: 0 }
    ]
  }
  const host = mockHost({
    storage: { selectedSourceKeys: [AVERY_SOURCE.key, second.key] },
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE, second] }),
      'overview.sessions.refresh': () => next,
      'overview.workspace.open': (input) => {
        openedInput = input
        return { status: 'opened' as const, message: 'Opened workspace overview-worker.' }
      }
    }
  })
  const view = await mount(panel, { host })

  await view.press({ type: 'Button', text: 'Active Sessions' })
  await view.press({ text: 'Refresh' })
  assert.ok(view.find({ text: `Bot: ${AVERY_SOURCE.botName}` }))
  assert.ok(view.find({ text: `Bot: ${second.botName}` }))
  assert.ok(view.find({ text: 'BOT' }))
  assert.ok(view.find({ text: 'WORKER' }))
  assert.ok(view.find({ text: 'Coordinate active delivery' }))
  assert.ok(view.find({ text: 'Workspace: Avery home' }))
  assert.ok(view.find({ text: 'Worker: codex' }))
  assert.ok(view.find({ text: 'Worker: claude' }))
  assert.ok(view.find({ text: 'Review active worker data' }))
  assert.ok(view.find({ text: 'Open workspace: overview-worker' }))
  assert.ok(view.find({ text: 'Server: remote.example.invalid' }))
  const botRow = view.find({ type: 'ListItem', text: /Coordinate active delivery/ })
  const workerWithoutWorkspace = view.find({ type: 'ListItem', text: /Verify paired source mapping/ })
  const navigableWorker = view.find({ type: 'ListItem', text: /Review active worker data/ })
  assert.equal(botRow?.props.disabled, false)
  assert.equal(botRow?.props.onPress, undefined)
  assert.equal(workerWithoutWorkspace?.props.disabled, false)
  assert.equal(workerWithoutWorkspace?.props.onPress, undefined)
  assert.notEqual(navigableWorker?.props.onPress, undefined)
  assert.equal(view.find({ text: /finished|idle/i }), null)
  await view.press({ type: 'ListItem', text: /Review active worker data/ })
  assert.deepEqual(openedInput, {
    sourceKey: AVERY_SOURCE.key,
    workerId: 'worker-one',
    workspaceId: 'overview-worker-id'
  })
  assert.ok(view.find({ text: /Opened workspace overview-worker/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('Active Sessions distinguishes no active sessions from a partial source failure', async () => {
  const partial = {
    ...snapshot,
    workers: [],
    sources: [
      { source: AVERY_SOURCE, status: 'ok' as const, message: 'Loaded.', itemCount: 1 },
      { source: null, status: 'error' as const, message: 'The selected runtime is unreachable.', itemCount: 0 }
    ]
  }
  const view = await mount(panel, { host: mockHost({ requests: { 'overview.sessions.refresh': () => partial } }) })

  await view.press({ type: 'Button', text: 'Active Sessions' })
  await view.press({ text: 'Refresh' })
  assert.ok(view.find({ text: /Selected source unavailable/ }))
  assert.ok(view.find({ text: /runtime is unreachable/ }))
  assert.ok(view.find({ text: /No active sessions/ }))
  assert.ok(view.find({ text: /no direct bot sessions or worker records with state working/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('Active Sessions distinguishes an authoritative empty active list', async () => {
  const empty = { capturedAt: Date.now(), workers: [], sources: snapshot.sources ?? [] }
  const view = await mount(panel, { host: mockHost({ requests: { 'overview.sessions.refresh': () => empty } }) })

  await view.press({ type: 'Button', text: 'Active Sessions' })
  await view.press({ text: 'Refresh' })
  assert.ok(view.find({ text: /No active sessions/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('Refresh failure keeps the previous snapshot and shows a clear error', async () => {
  const host = mockHost({
    requests: {
      'overview.snapshot.refresh': () => {
        throw hostError('unavailable')
      }
    }
  })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  assert.ok(view.find({ text: /Refresh failed/ }))
  assert.equal(view.find({ text: /REFRESH ERROR/ }), null)
  assert.equal(view.find({ text: snapshot.jobs[0].title }), null)
  assert.deepEqual(view.errors, [])

  await view.unmount()
})

test('keeps partial-source status and diagnostics after removing stale presentation', async () => {
  const warning = 'Selected source: The fixed read-only refresh failed; other successful sources remain visible.'
  const next = {
    ...snapshot,
    capturedAt: Date.now(),
    warnings: [warning],
    sources: [
      ...(snapshot.sources ?? []),
      { source: null, status: 'error' as const, message: 'The fixed read-only refresh failed.', itemCount: 0 }
    ]
  }
  const host = mockHost({ requests: { 'overview.snapshot.refresh': () => next } })
  const view = await mount(panel, { host })

  await view.press({ text: 'Refresh' })
  assert.ok(view.find({ text: 'PARTIAL DATA' }))
  assert.equal(view.find({ text: /Data is stale|STALE DATA/ }), null)
  await view.press({ type: 'Button', text: 'Warnings' })
  assert.ok(view.find({ text: warning }))
  await view.unmount()
})

test('only marks a saved source unavailable after discovery completes', async () => {
  let calls = 0
  let complete!: (result: { sources: BotSource[] }) => void
  let started!: () => void
  const pending = new Promise<{ sources: BotSource[] }>((resolve) => { complete = resolve })
  const requestStarted = new Promise<void>((resolve) => { started = resolve })
  const host = mockHost({
    requests: {
      'overview.sources.list': () => {
        calls += 1
        if (calls === 1) return { sources: [] }
        started()
        return pending
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'Button', text: 'Settings' })
  assert.ok(view.find({ text: 'Unavailable saved source' }))

  const rechecking = view.press({ text: 'Discover again' })
  await requestStarted
  try {
    for (let attempt = 0; attempt < 20 && !view.find({ text: 'Waiting for bot source discovery.' }); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(view.find({ text: 'Unavailable saved source' }), null)
    assert.ok(view.find({ text: 'Waiting for bot source discovery.' }))
    assert.equal(view.find({ text: 'No additional eligible paired bot sources are available.' }), null)
  } finally {
    complete({ sources: [AVERY_SOURCE] })
    await rechecking
  }

  assert.ok(view.find({ text: AVERY_SOURCE.botName }))
  assert.equal(view.find({ text: 'Unavailable saved source' }), null)
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [pairingSourceKey(AVERY_SOURCE)])
  await view.unmount()
})

test('Settings persists an explicit second source without querying its Items during discovery', async () => {
  const casey: BotSource = {
    key: '90000000-0000-4000-8000-000000000002::90000000-0000-4000-8000-000000000003',
    botId: '90000000-0000-4000-8000-000000000003',
    botName: 'Casey \u2014 Bug investigation (orca)',
    label: 'Casey',
    runtimeId: '90000000-0000-4000-8000-000000000002',
    selector: '90000000-0000-4000-8000-000000000004',
    environment: 'branch-b.example.invalid'
  }
  const blair: BotSource = {
    key: '11111111-1111-4111-8111-111111111111::90000000-0000-4000-8000-000000000001',
    botId: '90000000-0000-4000-8000-000000000001',
    botName: 'Blair \u2014 Chief Of Staff',
    label: 'Blair',
    runtimeId: '11111111-1111-4111-8111-111111111111',
    selector: 'local',
    environment: 'Local'
  }
  let refreshInput: { sourceKeys: readonly string[] } | null = null
  let refreshRequests = 0
  const host = mockHost({
    requests: {
      'overview.sources.list': () => ({ sources: [AVERY_SOURCE, casey, blair] }),
      'overview.snapshot.refresh': (input) => {
        refreshRequests += 1
        refreshInput = input
        return snapshot
      }
    }
  })
  const view = await mount(panel, { host })

  await view.press({ type: 'Button', text: 'Settings' })
  assert.ok(view.find({ text: /Casey \u2014 Bug investigation/ }))
  assert.ok(view.find({ text: /Blair \u2014 Chief Of Staff/ }))
  assert.ok(view.find({ text: /^Local$/ }))
  assert.equal(view.find({ text: /90000000-0000-4000-8000-000000000001/ }), null)
  assert.equal(refreshRequests, 0)
  await view.press({ text: 'Add' })
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [pairingSourceKey(AVERY_SOURCE), pairingSourceKey(casey)])
  assert.equal(refreshRequests, 0)

  await view.press({ type: 'Button', text: 'Home' })
  await view.press({ text: 'Refresh' })
  assert.deepEqual(refreshInput, { sourceKeys: [pairingSourceKey(AVERY_SOURCE), pairingSourceKey(casey)] })
  await view.unmount()
})

test('Settings adds a ninth source and persists the full discovered 21-bot fixture without reads', async () => {
  const fleet: BotSource[] = Array.from({ length: 21 }, (_, index) => {
    const suffix = String(index + 1).padStart(12, '0')
    const botId = `00000000-0000-4000-8000-${suffix}`
    return {
      key: `11111111-1111-4111-8111-111111111111::${botId}`,
      botId,
      botName: `Fixture Bot ${index + 1}`,
      label: `Bot ${index + 1}`,
      runtimeId: '11111111-1111-4111-8111-111111111111',
      selector: 'local',
      environment: 'Local'
    }
  })
  let refreshRequests = 0
  const host = mockHost({
    storage: { selectedSourceKeys: fleet.slice(0, 8).map((source) => source.key) },
    requests: {
      'overview.sources.list': () => ({ sources: fleet }),
      'overview.snapshot.refresh': () => {
        refreshRequests += 1
        return snapshot
      }
    }
  })
  const view = await mount(panel, { host })

  await view.press({ type: 'Button', text: 'Settings' })
  assert.equal(view.persisted.storage.selectedSourceKeys.length, 8)
  await view.press({ text: 'Add' })
  assert.equal(view.persisted.storage.selectedSourceKeys.length, 9)
  for (let index = 9; index < fleet.length; index += 1) await view.press({ text: 'Add' })
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, fleet.map(pairingSourceKey))
  assert.equal(refreshRequests, 0)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('migrates a saved environment-name key to the verified pairing identity', async () => {
  const legacyKey = `${AVERY_SOURCE.environment}::${AVERY_SOURCE.botId}`
  const host = mockHost({
    storage: { selectedSourceKeys: [legacyKey] },
    requests: { 'overview.sources.list': () => ({ sources: [AVERY_SOURCE] }) }
  })
  const view = await mount(panel, { host })

  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [pairingSourceKey(AVERY_SOURCE)])
  await view.unmount()
})

test('keeps the same selected pairing and composer target when its runtime restarts', async () => {
  const before = AVERY_SOURCE
  const runtimeId = '88888888-8888-4888-8888-888888888888'
  const after = { ...before, runtimeId, key: `${runtimeId}::${before.botId}` }
  const neighbor = { ...after, selector: 'another-pairing', environment: 'Another pairing' }
  const binding = pairingSourceKey(before)
  const requested: (readonly string[])[] = []
  const host = mockHost({
    storage: { selectedSourceKeys: [before.key], homeChatSourceKey: before.key },
    requests: {
      'overview.sources.list': () => ({ sources: [before] }),
      'overview.snapshot.refresh': (input) => {
        requested.push(input.sourceKeys)
        return {
          ...snapshot,
          sources: [{ source: after, status: 'ok', message: 'Source ready', itemCount: 1 }]
        }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.deepEqual(view.persisted.storage.selectedSourceKeys, [binding])
  await view.type({ label: 'Message' }, 'Unsent draft', { replace: true })
  await view.press({ text: 'Refresh' })
  assert.deepEqual(requested, [[binding]])
  assert.equal(view.valueOf({ label: 'Bot' }), after.key)
  assert.equal(view.valueOf({ label: 'Message' }), 'Unsent draft')
  await view.unmount()

  const other = await mount(panel, {
    host: mockHost({
      storage: { selectedSourceKeys: [binding] },
      requests: { 'overview.sources.list': () => ({ sources: [neighbor] }) }
    })
  })
  await other.press({ type: 'Button', text: 'Settings' })
  assert.ok(other.find({ text: 'Unavailable saved source' }))
  assert.deepEqual(other.persisted.storage.selectedSourceKeys, [binding])
  await other.unmount()
})
