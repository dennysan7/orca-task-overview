import type { JobStatus } from './model'

export const statusIconFile: Record<JobStatus, string> = {
  'Needs you': 'needs-you',
  'In progress': 'in-progress',
  Waiting: 'waiting',
  Planned: 'planned',
  Done: 'done',
  Canceled: 'canceled'
}
