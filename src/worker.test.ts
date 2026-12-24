import { pairingSourceKey } from './source-selection'
import { assert, test } from 'orca/testing'
import type { BotSource } from './model'
import {
  DISCOVERY_ARGS,
  ENVIRONMENT_ARGS,
  FixedSendError,
  activeAgentArgs,
  agentSendArgs,
  agentShowArgs,
  chatArgs,
  closedItemArgs,
  discoverSources,
  fitsAgentSendTransport,
  itemArgs,
  openActiveWorkerWorkspace,
  refreshActiveSessions,
  refreshSelected,
  sendHomeMessage,
  windowsCommandLineLength,
  workArgs
} from './worker'
import { AVERY_SOURCE } from './test-fixtures'

const LOCAL_RUNTIME_ID = '11111111-1111-4111-8111-111111111111'
const BLAIR: BotSource = {
  key: `${LOCAL_RUNTIME_ID}::90000000-0000-4000-8000-000000000001`,
  botId: '90000000-0000-4000-8000-000000000001',
  botName: 'Blair \u2014 Chief Of Staff',
  label: 'Blair',
  runtimeId: LOCAL_RUNTIME_ID,
  selector: 'local',
  environment: 'Local'
}
const CASEY: BotSource = {
  key: '90000000-0000-4000-8000-000000000002::90000000-0000-4000-8000-000000000003',
  botId: '90000000-0000-4000-8000-000000000003',
  botName: 'Casey \u2014 Bug investigation (orca)',
  label: 'Casey',
  runtimeId: '90000000-0000-4000-8000-000000000002',
  selector: '90000000-0000-4000-8000-000000000004',
  environment: 'branch-b.example.invalid'
}

const discovery = {
  ok: true,
  result: {
    bots: [
      { id: BLAIR.botId, name: BLAIR.botName, paused: false, self: true },
      { id: AVERY_SOURCE.botId, name: AVERY_SOURCE.botName, paused: false, server: { name: AVERY_SOURCE.environment } },
      { id: CASEY.botId, name: CASEY.botName, paused: false, server: { name: CASEY.environment } }
    ]
  },
  _meta: { runtimeId: LOCAL_RUNTIME_ID }
}

const environments = {
  ok: true,
  result: {
    environments: [
      { id: AVERY_SOURCE.selector, name: AVERY_SOURCE.environment, runtimeId: AVERY_SOURCE.runtimeId },
      { id: CASEY.selector, name: CASEY.environment, runtimeId: CASEY.runtimeId }
    ]
  }
}

function items(source: BotSource, number: number) {
  return {
    ok: true,
    result: {
      items: [{
        number,
        title: `${source.label} original Item title`,
        status: 'planned',
        assignee: { name: source.botName },
        wait: null,
        question: null,
        updatedAt: 100 + number,
        links: []
      }]
    }
  }
}

const work = { ok: true, result: { items: [] } }

const BLAIR_HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const AVERY_HOME = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const REQUEST_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

function chats(sessionId: string) {
  return {
    ok: true,
    result: {
      chats: [
        { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', home: false, closed: false, lastAsked: 'discarded' },
        { id: sessionId, home: true, homeOf: 'owner', closed: false, lastAsked: 'discarded', lastSaid: 'discarded' }
      ]
    }
  }
}

function shown(sessionId: string) {
  return { ok: true, result: { orcaSessionId: sessionId, kind: 'chat', places: [] } }
}

function accepted(sessionId: string) {
  return {
    ok: true,
    result: {
      status: 'accepted',
      receipt: { orcaSessionId: sessionId, requestId: REQUEST_ID, delivery: 'admitted_queued' }
    }
  }
}

test('discovers local Blair and bots on multiple paired runtimes with immutable identities', () => {
  const sources = discoverSources(discovery, environments)

  assert.deepEqual(sources.map((source) => source.label), ['Avery', 'Blair', 'Casey'])
  assert.deepEqual(sources.find((source) => source.label === 'Blair'), BLAIR)
  assert.equal(sources.find((source) => source.label === 'Avery')?.selector, AVERY_SOURCE.selector)
  assert.equal(sources.find((source) => source.label === 'Casey')?.runtimeId, CASEY.runtimeId)
})

test('keeps same-name bot choices distinct by immutable runtime identity', () => {
  const duplicateDiscovery = {
    ...discovery,
    result: {
      bots: [
        { id: BLAIR.botId, name: 'Echo — Local', paused: false },
        { id: CASEY.botId, name: 'Echo — Remote', paused: false, server: { name: CASEY.environment } }
      ]
    }
  }
  const sources = discoverSources(duplicateDiscovery, environments)

  assert.equal(sources.length, 2)
  assert.equal(new Set(sources.map((source) => source.key)).size, 2)
  assert.ok(sources.every((source) => source.label.includes(source.environment)))
})

test('re-resolves and sends once to an exact local owner Home Chat', async () => {
  const reads: string[][] = []
  const sends: string[][] = []
  const readRunner = async (args: readonly string[]) => {
    reads.push([...args])
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[0] === 'bot' && args[1] === 'chats') return chats(BLAIR_HOME)
    return shown(BLAIR_HOME)
  }
  const sendRunner = async (args: readonly string[]) => {
    sends.push([...args])
    return accepted(BLAIR_HOME)
  }

  const result = await sendHomeMessage(
    { sourceKey: BLAIR.key, message: '--now', operationId: 'operation-local-0001' },
    [BLAIR.key],
    new AbortController().signal,
    readRunner,
    sendRunner
  )

  assert.deepEqual(reads, [DISCOVERY_ARGS, ENVIRONMENT_ARGS, chatArgs(BLAIR), agentShowArgs(BLAIR, BLAIR_HOME)])
  assert.deepEqual(sends, [agentSendArgs(BLAIR, BLAIR_HOME, '--now')])
  assert.equal(result.status, 'sent')
  assert.equal(result.target?.source.key, BLAIR.key)
  assert.equal(result.requestId, REQUEST_ID)
  const textIndex = sends[0].indexOf('--text')
  assert.equal(sends[0][textIndex + 1], '--now')
  assert.equal(sends[0].filter((argument, index) => argument === '--now' && index !== textIndex + 1).length, 0)
})

test('uses the exact paired runtime selector for Home discovery, verification and send', async () => {
  const reads: string[][] = []
  const sends: string[][] = []
  const readRunner = async (args: readonly string[]) => {
    reads.push([...args])
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[0] === 'bot' && args[1] === 'chats') return chats(AVERY_HOME)
    return shown(AVERY_HOME)
  }
  const sendRunner = async (args: readonly string[]) => {
    sends.push([...args])
    return accepted(AVERY_HOME)
  }

  const result = await sendHomeMessage(
    { sourceKey: AVERY_SOURCE.key, message: 'Paired literal', operationId: 'operation-paired-0001' },
    [AVERY_SOURCE.key],
    new AbortController().signal,
    readRunner,
    sendRunner
  )

  assert.equal(result.status, 'sent')
  assert.deepEqual(reads.slice(2), [chatArgs(AVERY_SOURCE), agentShowArgs(AVERY_SOURCE, AVERY_HOME)])
  assert.deepEqual(sends, [agentSendArgs(AVERY_SOURCE, AVERY_HOME, 'Paired literal')])
  assert.ok(sends[0].includes(AVERY_SOURCE.selector))
})

test('preserves long multiline text that fits the verified Windows command line transport', async () => {
  const message = 'Long multiline literal with $() and `\n'.repeat(400)
  const args = agentSendArgs(BLAIR, BLAIR_HOME, message)
  let sentArgs: readonly string[] | null = null
  const readRunner = async (input: readonly string[]) => {
    if (input[0] === 'bot' && input[1] === 'list') return discovery
    if (input[0] === 'environment') return environments
    if (input[0] === 'bot' && input[1] === 'chats') return chats(BLAIR_HOME)
    return shown(BLAIR_HOME)
  }

  const result = await sendHomeMessage(
    { sourceKey: BLAIR.key, message, operationId: 'operation-long-multiline-0001' },
    [BLAIR.key],
    new AbortController().signal,
    readRunner,
    async (input) => { sentArgs = input; return accepted(BLAIR_HOME) }
  )

  assert.equal(fitsAgentSendTransport(args), true)
  assert.ok(windowsCommandLineLength('orca.exe', args) > message.length)
  assert.equal(result.status, 'sent')
  assert.equal(sentArgs?.[sentArgs.indexOf('--text') + 1], message)
})

test('rejects a message that exceeds the verified Windows command line before send', async () => {
  const message = '"'.repeat(20_000)
  let sends = 0
  const readRunner = async (input: readonly string[]) => {
    if (input[0] === 'bot' && input[1] === 'list') return discovery
    if (input[0] === 'environment') return environments
    if (input[0] === 'bot' && input[1] === 'chats') return chats(BLAIR_HOME)
    return shown(BLAIR_HOME)
  }

  const result = await sendHomeMessage(
    { sourceKey: BLAIR.key, message, operationId: 'operation-transport-limit-0001' },
    [BLAIR.key],
    new AbortController().signal,
    readRunner,
    async () => { sends += 1; return accepted(BLAIR_HOME) }
  )

  assert.equal(fitsAgentSendTransport(agentSendArgs(BLAIR, BLAIR_HOME, message)), false)
  assert.equal(result.status, 'error')
  assert.ok(result.message.includes('too large for the verified Windows Home Chat transport'))
  assert.equal(sends, 0)
})

test('rejects a spoofed source before Home discovery or send', async () => {
  const reads: string[][] = []
  let sends = 0
  const readRunner = async (args: readonly string[]) => {
    reads.push([...args])
    return args[0] === 'bot' ? discovery : environments
  }
  const result = await sendHomeMessage(
    { sourceKey: `spoofed-runtime::${BLAIR.botId}`, message: 'Must not send', operationId: 'operation-spoof-0001' },
    [BLAIR.key],
    new AbortController().signal,
    readRunner,
    async () => { sends += 1; return accepted(BLAIR_HOME) }
  )

  assert.equal(result.status, 'error')
  assert.deepEqual(reads, [DISCOVERY_ARGS, ENVIRONMENT_ARGS])
  assert.equal(sends, 0)
})

test('reports known failure and ambiguous outcome without automatic duplicate retry', async () => {
  const readRunner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[0] === 'bot' && args[1] === 'chats') return chats(BLAIR_HOME)
    return shown(BLAIR_HOME)
  }
  const failed = await sendHomeMessage(
    { sourceKey: BLAIR.key, message: 'Known failure', operationId: 'operation-failure-0001' },
    [BLAIR.key],
    new AbortController().signal,
    readRunner,
    async () => { throw new FixedSendError('Nothing was sent.', 'not_found') }
  )
  let ambiguousCalls = 0
  const ambiguousInput = { sourceKey: BLAIR.key, message: 'Ambiguous once', operationId: 'operation-unknown-0001' }
  const ambiguousRunner = async () => {
    ambiguousCalls += 1
    throw new FixedSendError('Receipt lost.', 'runtime_timeout', REQUEST_ID)
  }
  const unknown = await sendHomeMessage(ambiguousInput, [BLAIR.key], new AbortController().signal, readRunner, ambiguousRunner)
  const replayedLocally = await sendHomeMessage(ambiguousInput, [BLAIR.key], new AbortController().signal, readRunner, ambiguousRunner)

  assert.equal(failed.status, 'error')
  assert.equal(unknown.status, 'unknown')
  assert.equal(unknown.requestId, REQUEST_ID)
  assert.deepEqual(replayedLocally, unknown)
  assert.equal(ambiguousCalls, 1)
})

test('rejects an authoritative bot that is no longer in persisted Selected sources', async () => {
  const reads: string[][] = []
  let sends = 0
  const readRunner = async (args: readonly string[]) => {
    reads.push([...args])
    return args[0] === 'bot' ? discovery : environments
  }

  const result = await sendHomeMessage(
    { sourceKey: BLAIR.key, message: 'Must not send', operationId: 'operation-unselected-0001' },
    [AVERY_SOURCE.key],
    new AbortController().signal,
    readRunner,
    async () => { sends += 1; return accepted(BLAIR_HOME) }
  )

  assert.equal(result.status, 'error')
  assert.ok(result.message.includes('no longer included in Settings > Selected sources'))
  assert.deepEqual(reads, [DISCOVERY_ARGS, ENVIRONMENT_ARGS])
  assert.equal(sends, 0)
})

test('queries only the explicitly selected authoritative bot/runtime pairing', async () => {
  const calls: string[][] = []
  const runner = async (args: readonly string[]) => {
    calls.push([...args])
    if (args === DISCOVERY_ARGS || (args[0] === 'bot' && args[1] === 'list')) return discovery
    if (args === ENVIRONMENT_ARGS || args[0] === 'environment') return environments
    if (args[1] === 'item') return items(CASEY, 77)
    return work
  }

  const result = await refreshSelected({ sourceKeys: [CASEY.key] }, new AbortController().signal, runner, 1_000)

  assert.deepEqual(calls, [
    DISCOVERY_ARGS, ENVIRONMENT_ARGS, itemArgs(CASEY), workArgs(CASEY), closedItemArgs(CASEY)
  ])
  assert.equal(result.jobs[0].source?.key, CASEY.key)
  assert.equal(result.jobs[0].title, 'Casey original Item title')
  assert.equal(calls.slice(2).some((args) => args.includes(AVERY_SOURCE.botName) || args.includes(BLAIR.botName)), false)
})

test('includes only recently closed descendants of open Items across selected bots', async () => {
  const rootUid = '90000000-0000-4000-8000-000000000006'
  const childUid = '90000000-0000-4000-8000-000000000007'
  const grandchildUid = '90000000-0000-4000-8000-000000000008'
  const root = { ...items(CASEY, 77).result.items[0], uid: rootUid }
  const child = { ...items(BLAIR, 78).result.items[0], uid: childUid, status: 'done',
    description: 'Parent item UID: ' + rootUid }
  const grandchild = { ...items(CASEY, 79).result.items[0], uid: grandchildUid, status: 'done',
    description: 'Parent item UID: ' + childUid }
  const unrelated = { ...items(CASEY, 80).result.items[0], status: 'done' }
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[1] !== 'item') return work
    const blair = args.includes(BLAIR.botName)
    const rows = args.includes('--status') ? (blair ? [child] : [grandchild, unrelated]) : (blair ? [] : [root])
    return { ok: true, result: { items: rows } }
  }
  const result = await refreshSelected({ sourceKeys: [CASEY.key, BLAIR.key] }, new AbortController().signal, runner)
  assert.deepEqual(result.jobs.map(({ number }) => number), [79, 78, 77])
  assert.equal(result.jobs[0].parentItemUid, childUid)
  assert.equal(result.jobs[1].parentItemUid, rootUid)
})

test('refreshes all 21 discovered sources with at most four concurrent reads', async () => {
  const fleetDiscovery = {
    ok: true,
    result: {
      bots: Array.from({ length: 21 }, (_, index) => ({
        id: `fixture-bot-${index + 1}`,
        name: `Fixture Bot ${index + 1}`,
        paused: false
      }))
    },
    _meta: { runtimeId: LOCAL_RUNTIME_ID }
  }
  const sources = discoverSources(fleetDiscovery, { ok: true, result: { environments: [] } })
  let active = 0
  let peak = 0
  const calls: string[][] = []
  const runner = async (args: readonly string[]) => {
    calls.push([...args])
    const callNumber = calls.length
    active += 1
    peak = Math.max(peak, active)
    try {
      await Promise.resolve()
      if (args[0] === 'bot' && args[1] === 'list') return fleetDiscovery
      if (args[0] === 'environment') return { ok: true, result: { environments: [] } }
      if (args[1] === 'item') return items(sources[0], callNumber)
      return work
    } finally {
      active -= 1
    }
  }

  const result = await refreshSelected(
    { sourceKeys: sources.map((source) => source.key) },
    new AbortController().signal,
    runner,
    2_000
  )

  assert.equal(result.sources?.length, 21)
  assert.equal(result.jobs.length, 21)
  assert.equal(calls.length, 65)
  assert.equal(peak, 4)
})

test('accepts legacy saved selections but resolves them to the current immutable identity', async () => {
  const calls: string[][] = []
  const runner = async (args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[1] === 'item') return items(CASEY, 78)
    return work
  }

  const result = await refreshSelected(
    { sourceKeys: [`${CASEY.environment}::${CASEY.botId}`] },
    new AbortController().signal,
    runner,
    1_100
  )

  assert.equal(result.jobs[0].source?.key, CASEY.key)
  assert.deepEqual(calls.slice(2), [
    itemArgs(CASEY), workArgs(CASEY), closedItemArgs(CASEY)
  ])
})

test('rejects a stale runtime identity without making Item or work reads', async () => {
  const calls: string[][] = []
  const runner = async (args: readonly string[]) => {
    calls.push([...args])
    if (args[0] === 'bot') return discovery
    return environments
  }

  await assert.rejects(() => refreshSelected(
    { sourceKeys: [`stale-runtime::${CASEY.botId}`] },
    new AbortController().signal,
    runner,
    1_200
  ))
  assert.deepEqual(calls, [DISCOVERY_ARGS, ENVIRONMENT_ARGS])
})

test('keeps successful selected sources visible when another selected source fails', async () => {
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    const botName = args[args.indexOf('--bot') + 1]
    if (botName === AVERY_SOURCE.botName) throw new Error('fixture failure')
    if (args[1] === 'item') return items(CASEY, 88)
    return work
  }

  const result = await refreshSelected(
    { sourceKeys: [AVERY_SOURCE.key, CASEY.key] },
    new AbortController().signal,
    runner,
    2_000
  )

  assert.equal(result.jobs.length, 1)
  assert.equal(result.jobs[0].source?.key, CASEY.key)
  assert.equal(result.sources?.filter((source) => source.status === 'error').length, 1)
  assert.ok(result.warnings.some((warning) => warning.includes('Avery')))
})

test('combines active workers from multiple selected bots and keeps their source mapping', async () => {
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[1] === 'item') return { ok: true, result: { items: [] } }
    const botName = args[args.indexOf('--bot') + 1]
    const source = botName === BLAIR.botName ? BLAIR : CASEY
    return {
      ok: true,
      result: {
        items: [{
          id: `work-${source.label}`,
          dispatchId: `ctx-${source.label}`,
          title: `${source.label} active task`,
          state: 'working',
          agent: 'codex',
          workspace: `${source.label} workspace`,
          server: null,
          startedAt: source === BLAIR ? 400 : 300
        }]
      }
    }
  }

  const result = await refreshSelected(
    { sourceKeys: [CASEY.key, BLAIR.key] },
    new AbortController().signal,
    runner,
    2_000
  )

  assert.deepEqual(result.workers.map((worker) => worker.source.key), [BLAIR.key, CASEY.key])
  assert.deepEqual(result.workers.map((worker) => worker.title), ['Blair active task', 'Casey active task'])
  assert.ok(result.workers.every((worker) => worker.workspace?.endsWith(' workspace')))
})

test('refreshes active sessions independently and preserves workers when direct bot sessions fail', async () => {
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    if (args[1] === 'chats' || args[0] === 'agent') throw new Error('chat source unavailable')
    return {
      ok: true,
      result: {
        items: [
          { id: 'active-worker', dispatchId: 'ctx-active', title: 'Active worker', state: 'working', agent: 'codex',
            workspace: 'Casey workspace', server: null, startedAt: 500 },
          { id: 'idle-worker', dispatchId: 'ctx-idle', title: 'Idle worker', state: 'completed', agent: 'codex',
            workspace: 'Casey workspace', server: null, startedAt: 400 }
        ]
      }
    }
  }

  const result = await refreshActiveSessions(
    { sourceKeys: [CASEY.key] },
    new AbortController().signal,
    runner,
    2_000
  )

  assert.deepEqual(result.workers.map((worker) => worker.title), ['Active worker'])
  assert.equal(result.workers[0]?.kind, 'worker')
  assert.equal(result.sources[0]?.status, 'partial')
  assert.ok(result.sources[0]?.message.includes('Direct bot sessions could not be read'))
})

test('opens the exact active workspace for a selected paired bot through the native host API', async () => {
  const workspaceId = 'repo-id::D:/workspaces/casey-active'
  const nativeWorkspaceId = `runtime:${CASEY.selector}|${workspaceId}`
  const hostCalls: { method: string; params: unknown }[] = []
  const host = {
    has: (method: string) => method === 'workspace.list' || method === 'workspace.open',
    call: async (method: string, params: unknown) => {
      hostCalls.push({ method, params })
      if (method === 'workspace.list') {
        return {
          workspaces: [{ id: nativeWorkspaceId, kind: 'worktree', name: 'Casey active', path: 'D:/workspaces/casey-active',
            branch: 'codex/worker', hostId: `runtime:${CASEY.selector}` }],
          truncated: false
        }
      }
      return { opened: true }
    }
  }
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    return {
      ok: true,
      result: {
        items: [{ id: 'casey-worker', dispatchId: 'ctx-casey', title: 'Casey task', state: 'working', agent: 'codex',
          workspace: 'Casey active', server: null, startedAt: 500 }],
        workspaces: [{ id: workspaceId, name: 'Casey active', agent: 'agent working' }]
      }
    }
  }

  const result = await openActiveWorkerWorkspace(
    { sourceKey: CASEY.key, workerId: 'casey-worker', workspaceId },
    [pairingSourceKey(CASEY)],
    new AbortController().signal,
    host as any,
    runner
  )

  assert.equal(result.status, 'opened')
  assert.deepEqual(hostCalls.map(({ method }) => method), ['workspace.list', 'workspace.open'])
  assert.deepEqual(hostCalls[1].params, { workspaceId: nativeWorkspaceId })
})

test('opens an active workspace by its unique official path when paired host and work APIs use different IDs', async () => {
  const workWorkspaceId = 'repo-id::/remote/workspaces/casey-active'
  const hostWorkspaceId = 'host-workspace-id-that-differs'
  const hostCalls: { method: string; params: unknown }[] = []
  const host = {
    has: (method: string) => method === 'workspace.list' || method === 'workspace.open',
    call: async (method: string, params: unknown) => {
      hostCalls.push({ method, params })
      if (method === 'workspace.list') {
        return {
          workspaces: [{ id: hostWorkspaceId, kind: 'worktree', name: 'Renamed in sidebar', path: '/remote/workspaces/casey-active',
            branch: 'codex/worker', hostId: `runtime:${CASEY.selector}` }],
          truncated: false
        }
      }
      return { opened: true }
    }
  }
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    return {
      ok: true,
      result: {
        items: [{ id: 'casey-worker', dispatchId: 'ctx-casey', title: 'Casey task', state: 'working', agent: 'codex',
          workspace: 'Casey active', server: null, startedAt: 500 }],
        workspaces: [{ id: workWorkspaceId, name: 'Casey active', agent: 'agent working' }]
      }
    }
  }

  const result = await openActiveWorkerWorkspace(
    { sourceKey: CASEY.key, workerId: 'casey-worker', workspaceId: workWorkspaceId },
    [pairingSourceKey(CASEY)],
    new AbortController().signal,
    host as any,
    runner
  )

  assert.equal(result.status, 'opened')
  assert.deepEqual(hostCalls[1].params, { workspaceId: hostWorkspaceId })
})

test('does not open an ambiguous active workspace name', async () => {
  const workWorkspaceId = 'repo-id::/remote/workspaces/casey-active'
  const hostCalls: { method: string; params: unknown }[] = []
  const host = {
    has: (method: string) => method === 'workspace.list' || method === 'workspace.open',
    call: async (method: string, params: unknown) => {
      hostCalls.push({ method, params })
      return {
        workspaces: [
          { id: 'first-host-workspace', kind: 'worktree', name: 'Casey active', path: '/one', branch: null, hostId: null },
          { id: 'second-host-workspace', kind: 'worktree', name: 'Casey active', path: '/two', branch: null, hostId: null }
        ],
        truncated: false
      }
    }
  }
  const runner = async (args: readonly string[]) => {
    if (args[0] === 'bot' && args[1] === 'list') return discovery
    if (args[0] === 'environment') return environments
    return {
      ok: true,
      result: {
        items: [{ id: 'casey-worker', dispatchId: 'ctx-casey', title: 'Casey task', state: 'working', agent: 'codex',
          workspace: 'Casey active', server: null, startedAt: 500 }],
        workspaces: [{ id: workWorkspaceId, name: 'Casey active', agent: 'agent working' }]
      }
    }
  }

  const result = await openActiveWorkerWorkspace(
    { sourceKey: CASEY.key, workerId: 'casey-worker', workspaceId: workWorkspaceId },
    [pairingSourceKey(CASEY)],
    new AbortController().signal,
    host as any,
    runner
  )

  assert.equal(result.status, 'unavailable')
  assert.equal(result.message, 'More than one reachable workspace matches this worker; none was opened.')
  assert.deepEqual(hostCalls.map(({ method }) => method), ['workspace.list'])
})

test('refreshes and sends on the new runtime only for the same paired bot', async () => {
  const runtimeId = '77777777-7777-4777-8777-777777777777'
  const after = { ...CASEY, runtimeId, key: `${runtimeId}::${CASEY.botId}` }
  const restarted = {
    ...environments,
    result: {
      environments: environments.result.environments.map((environment) =>
        environment.id === after.selector ? { ...environment, runtimeId } : environment
      )
    }
  }
  const sends: (readonly string[])[] = []
  const readRunner = async (args: readonly string[]) => {
    if (args[0] === 'environment') return restarted
    if (args[1] === 'list') return discovery
    if (args[1] === 'item') return items(after, 42)
    if (args[1] === 'work') return work
    if (args[1] === 'chats') return chats(BLAIR_HOME)
    return shown(BLAIR_HOME)
  }
  const sendRunner = async (args: readonly string[]) => {
    sends.push(args)
    return accepted(BLAIR_HOME)
  }
  const { signal } = new AbortController()
  const selection = [pairingSourceKey(CASEY)]
  const refreshed = await refreshSelected({ sourceKeys: selection }, signal, readRunner)
  assert.equal(refreshed.jobs[0]?.source?.key, after.key)

  const stale = await sendHomeMessage(
    { sourceKey: CASEY.key, message: 'Old runtime', operationId: 'operation-restart-old' },
    selection, signal, readRunner, sendRunner
  )
  assert.equal(stale.status, 'error')
  assert.deepEqual(sends, [])

  const current = await sendHomeMessage(
    { sourceKey: after.key, message: 'Current runtime', operationId: 'operation-restart-new' },
    selection, signal, readRunner, sendRunner
  )
  assert.equal(current.status, 'sent')
  assert.equal(current.target?.source.key, after.key)
  assert.deepEqual(sends, [agentSendArgs(after, BLAIR_HOME, 'Current runtime')])
})
