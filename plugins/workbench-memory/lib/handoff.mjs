// The Node side of the handoff note, for hooks/inject.mjs and
// bin/workbench-handoff: the shared core (handoff-core.mjs, which the mod
// imports too) plus the one function that needs `node:path`.
import { join } from 'node:path'

import { projectSlug } from './handoff-core.mjs'

export * from './handoff-core.mjs'

/** Where a project's notes live: `<data>/handoff/<slug>`. */
export function handoffDir(data, root) {
  return join(data, 'handoff', projectSlug(root))
}
