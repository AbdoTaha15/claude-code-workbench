// The memory mod's state contract: what it keeps of the session for the
// rolling handoff note (hooks/note.ts renders it).

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

// A task the session made with TaskCreate or TodoWrite, as the note lists it.
export type NoteTask = {
  // The tool's id; `todo-<agentId|main>-<n>` for a TodoWrite item.
  id: string
  subject: string
  status: TaskStatus
  // `metadata.phase` from the task call; "Tasks" when it gave none.
  phase: string
  // The subagent whose loop wrote it; absent for the main loop.
  agentId?: string
}

export type MemoryWork = {
  // The person's last prompt, cut to a few hundred characters.
  prompt: string
  tasks: NoteTask[]
  // Files the session edited, as the tools named them, oldest first.
  files: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'workbench-memory': {
      work: Shaped<MemoryWork>
    }
  }
}
