import { assert, test } from 'orca/testing'
import { buildSnapshot } from './snapshot-builder'
import { itemArgs, workArgs } from './worker'
import { AVERY_SOURCE } from './test-fixtures'

test('reads only the requested bot and environment using fixed command arguments', () => {
  assert.deepEqual(itemArgs(AVERY_SOURCE), [
    'bot', 'item', 'list', '--environment', AVERY_SOURCE.selector, '--bot',
    AVERY_SOURCE.botName, '--limit', '100', '--json'
  ])
  assert.deepEqual(workArgs(AVERY_SOURCE), [
    'bot', 'work', 'list', '--environment', AVERY_SOURCE.selector, '--bot', AVERY_SOURCE.botName, '--json'
  ])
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
