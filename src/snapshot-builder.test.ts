import { assert, test } from 'orca/testing'
import { buildSnapshot, parseActiveBotSessions } from './snapshot-builder'
import { activeAgentArgs, itemArgs, workArgs } from './worker'
import { AVERY_SOURCE } from './test-fixtures'

test('reads only the requested bot and environment using fixed command arguments', () => {
  assert.deepEqual(itemArgs(AVERY_SOURCE), [
    'bot', 'item', 'list', '--environment', AVERY_SOURCE.selector, '--bot',
    AVERY_SOURCE.botName, '--limit', '100', '--json'
  ])
  assert.deepEqual(workArgs(AVERY_SOURCE), [
    'bot', 'work', 'list', '--environment', AVERY_SOURCE.selector, '--bot', AVERY_SOURCE.botName, '--json'
  ])
  assert.deepEqual(activeAgentArgs(AVERY_SOURCE), [
    'agent', 'list', '--environment', AVERY_SOURCE.selector, '--state', 'working', '--json'
  ])
})

test('maps only working direct bot chats and excludes idle or unrelated agents without duplication', () => {
  const result = parseActiveBotSessions(
    { ok: true, result: { chats: [
      { id: 'bot-active', title: 'Handle owner request', closed: false },
      { id: 'bot-idle', title: 'Earlier request', closed: false },
      { id: 'bot-closed', title: 'Closed request', closed: true }
    ] } },
    { ok: true, result: { agents: [
      { orcaSessionId: 'bot-active', kind: 'chat', state: 'working', agent: 'codex', workspace: 'Avery home', updatedAt: 300 },
      { orcaSessionId: 'bot-active', kind: 'chat', state: 'working', agent: 'codex', workspace: 'Avery home', updatedAt: 300 },
      { orcaSessionId: 'bot-idle', kind: 'chat', state: 'done', agent: 'codex', workspace: 'Avery home', updatedAt: 200 },
      { orcaSessionId: 'other-active', kind: 'chat', state: 'working', agent: 'codex', workspace: 'Another bot', updatedAt: 400 },
      { orcaSessionId: 'terminal-active', kind: 'terminal', state: 'working', agent: 'codex', workspace: 'Repo', updatedAt: 500 }
    ] } },
    AVERY_SOURCE
  )
  assert.equal(result.length, 1)
  assert.equal(result[0].kind, 'bot')
  assert.equal(result[0].id, 'bot-active')
  assert.equal(result[0].title, 'Handle owner request')
  assert.equal(result[0].workspace, 'Avery home')
})

test('maps Item status and joins dispatch to work by exact dispatchId', () => {
  const itemPayload = {
    ok: true,
    result: {
      items: [
        {
          number: 15,
          title: 'Original Avery title',
          status: 'waiting',
          assignee: { name: 'Avery — Engineering Lead (orca)' },
          wait: { text: 'Original Avery note.' },
          question: null,
          updatedAt: 100,
          links: [
            {
              kind: 'dispatch',
              ref: 'ctx-old',
              latest: 'ctx-live',
              title: 'Original dispatch title',
              state: 'working'
            }
          ]
        }
      ]
    }
  }
  const workPayload = {
    ok: true,
    result: {
      items: [
        {
          dispatchId: 'ctx-live',
          title: 'Original dispatch title',
          state: 'working',
          agent: 'codex',
          workspace: 'exact-workspace',
          server: null,
          startedAt: 90
        }
      ]
    }
  }

  const result = buildSnapshot(itemPayload, workPayload, 200)
  assert.equal(result.jobs[0].status, 'Waiting')
  assert.equal(result.jobs[0].title, 'Original Avery title')
  assert.equal(result.jobs[0].activeEvidence, 'Original Avery note.')
  assert.equal(result.jobs[0].segments[0].linkedWork, true)
  assert.equal(result.jobs[0].work?.workspace, 'exact-workspace')
  assert.equal(result.relation.joinedDispatches, 1)
})

test('maps native Orca Item statuses without worker-liveness aliases', () => {
  const sourceStatuses = ['needs-you', 'in-progress', 'waiting', 'planned', 'done', 'canceled']
  const itemPayload = {
    ok: true,
    result: {
      items: sourceStatuses.map((status, index) => ({
        number: index + 1,
        title: `${status} title`,
        status,
        assignee: { name: 'Fixture bot' },
        wait: null,
        question: null,
        updatedAt: index + 1,
        links: []
      }))
    }
  }
  const result = buildSnapshot(itemPayload, { ok: true, result: { items: [] } }, 100)

  assert.deepEqual(
    [...result.jobs].sort((left, right) => left.number - right.number).map((job) => job.status),
    ['Needs you', 'In progress', 'Waiting', 'Planned', 'Done', 'Canceled']
  )
})

test('lists only active work records and ignores idle workspaces and finished work', () => {
  const workPayload = {
    ok: true,
    result: {
      items: [
        { id: 'active-work', dispatchId: 'ctx-active', title: 'Implement Worker tab', state: 'working', agent: 'codex',
          workspace: 'worker-tab', server: null, startedAt: 300 },
        { id: 'finished-work', dispatchId: 'ctx-finished', title: 'Finished task', state: 'completed', agent: 'codex',
          workspace: 'finished', server: null, startedAt: 200 }
      ],
      workspaces: [
        { id: 'active-workspace-id', name: 'worker-tab', agent: 'agent working' },
        { id: 'idle-workspace', name: 'Idle workspace', agent: 'agent idle' },
        { id: 'unrelated-working-workspace', name: 'No active work record', agent: 'agent working' }
      ]
    }
  }

  const result = buildSnapshot({ ok: true, result: { items: [] } }, workPayload, 400, AVERY_SOURCE)

  assert.equal(result.workers.length, 1)
  assert.equal(result.workers[0].id, 'active-work')
  assert.equal(result.workers[0].source.key, AVERY_SOURCE.key)
  assert.equal(result.workers[0].workspace, 'worker-tab')
  assert.equal(result.workers[0].workspaceId, 'active-workspace-id')
})
