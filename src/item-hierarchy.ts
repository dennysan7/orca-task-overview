import type { JobSnapshot, JobStatus } from './model'

const sectionPriority: Record<JobStatus, number> = {
  'Needs you': 2,
  'In progress': 1,
  Waiting: 1,
  Planned: 0,
  Done: 0,
  Canceled: 0
}

const homeSections = [
  { title: 'Needs you', priority: 2 },
  { title: 'In progress / Waiting', priority: 1 },
  { title: 'Planned', priority: 0 }
] as const

export type ItemBranch = {
  job: JobSnapshot
  children: ItemBranch[]
  newestUpdate: number
  priority: number
}

export function groupItems(jobs: readonly JobSnapshot[]): ItemBranch[] {
  const branches = [...jobs]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .map((job): ItemBranch => ({ job, children: [], newestUpdate: job.updatedAt, priority: sectionPriority[job.status] }))
  const visibleByUid = new Map(branches.flatMap((branch) => branch.job.uid ? [[branch.job.uid, branch] as const] : []))
  const roots: ItemBranch[] = []

  for (const branch of branches) {
    const ancestors = new Set<string>()
    let parentUid = branch.job.parentItemUid
    let visibleParent: ItemBranch | undefined
    while (parentUid && !ancestors.has(parentUid) && parentUid !== branch.job.uid) {
      ancestors.add(parentUid)
      visibleParent ??= visibleByUid.get(parentUid)
      parentUid = visibleByUid.get(parentUid)?.job.parentItemUid
    }
    if (visibleParent && !parentUid) visibleParent.children.push(branch)
    else roots.push(branch)
  }

  function updateBranch(branch: ItemBranch) {
    for (const child of branch.children) {
      updateBranch(child)
      branch.newestUpdate = Math.max(branch.newestUpdate, child.newestUpdate)
      branch.priority = Math.max(branch.priority, child.priority)
    }
  }

  roots.forEach(updateBranch)
  return roots.sort((left, right) => right.newestUpdate - left.newestUpdate)
}

export function itemSections(jobs: readonly JobSnapshot[]) {
  const branches = groupItems(jobs)
  return homeSections
    .map(({ title, priority }) => ({ title, branches: branches.filter((branch) => branch.priority === priority) }))
    .filter((section) => section.branches.length > 0)
}
