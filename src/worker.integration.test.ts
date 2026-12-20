import { assert, test } from 'orca/testing'
import { ENVIRONMENT_ARGS, DISCOVERY_ARGS, discoverSources, refreshSelected, runFixedReadOnly } from './worker'

test('an empty selection does not contact Orca', async () => {
  const result = await refreshSelected({ sourceKeys: [] }, new AbortController().signal, async () => {
    throw new Error('Should not invoke the CLI without a selected source')
  })
  assert.deepEqual(result.jobs, [])
  assert.deepEqual(result.sources, [])
})

test('reads one discovered local source using the installed Orca CLI', async () => {
  const signal = new AbortController().signal
  const sources = discoverSources(
    await runFixedReadOnly(DISCOVERY_ARGS, signal),
    await runFixedReadOnly(ENVIRONMENT_ARGS, signal)
  )
  const local = sources.find((source) => source.selector === 'local')
  if (!local) return
  const snapshot = await refreshSelected({ sourceKeys: [local.key] }, signal)
  assert.equal(snapshot.sources?.length, 1)
  assert.equal(snapshot.sources?.[0].status, 'ok')
  assert.ok(snapshot.jobs.every((job) => job.source?.key === local.key))
})
