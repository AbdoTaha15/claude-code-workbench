// Types for handoff-core.mjs, for hooks/note.ts and the typecheck.
export declare const NOTE_MAX: number
export declare const KEEP_SUMMARIES: number
export declare const MAX_AGE_MS: number
export declare const SUMMARY_NAME: RegExp
export declare function projectSlug(root: string): string
export declare function scrub(text: string): string
export declare function capNote(text: string, max?: number): string
export declare function summaryName(now: number): string
export declare function summariesToPrune(names: readonly string[], keep?: number): string[]
