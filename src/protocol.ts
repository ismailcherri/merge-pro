// Pure TypeScript — no vscode imports. Safe to import from webview bundles.
import { linesEqual } from './utils/lines'

export type SideDecision = 'accept' | 'discard'

export interface ConflictChunk {
    type: 'non-conflicting' | 'conflict'
    /** Lines from the ours version in this region */
    oursLines: string[]
    /** Lines from the base (common ancestor) version in this region */
    baseLines: string[]
    /** Lines from the theirs version in this region */
    theirsLines: string[]
    /** 0-indexed start line in base (inclusive) */
    baseStartLine: number
    /** 0-indexed end line in base (exclusive) */
    baseEndLine: number
    /** Per-side decisions. A chunk is "resolved" once both sides have a
     *  decision (or `manualLines` is set). */
    oursDecision?: SideDecision
    theirsDecision?: SideDecision
    /** When set, overrides per-side decisions and uses these lines verbatim. */
    manualLines?: string[]
    /** For non-conflicting chunks: which side's content should be used as the resolution. */
    winner?: 'ours' | 'theirs'
}

/**
 * Returns the single side that actually changed relative to base, or null if
 * both sides changed (or neither did). Used to drive one-sided UX where the
 * unchanged side has nothing for the user to accept or discard.
 */
export function singleChangedSide(
    chunk: ConflictChunk
): 'ours' | 'theirs' | null {
    const oursChanged = !linesEqual(chunk.oursLines, chunk.baseLines)
    const theirsChanged = !linesEqual(chunk.theirsLines, chunk.baseLines)
    if (oursChanged && !theirsChanged) return 'ours'
    if (theirsChanged && !oursChanged) return 'theirs'
    return null
}

/** Both sides made the same change, so accepting either one settles it. */
function sidesAgree(chunk: ConflictChunk): boolean {
    return linesEqual(chunk.oursLines, chunk.theirsLines)
}

export function isChunkResolved(chunk: ConflictChunk): boolean {
    if (chunk.manualLines !== undefined) return true
    const single = singleChangedSide(chunk)
    if (single === 'ours') return chunk.oursDecision !== undefined
    if (single === 'theirs') return chunk.theirsDecision !== undefined
    if (sidesAgree(chunk)) {
        return (
            chunk.oursDecision !== undefined ||
            chunk.theirsDecision !== undefined
        )
    }
    return (
        chunk.oursDecision !== undefined && chunk.theirsDecision !== undefined
    )
}

/**
 * The lines a chunk contributes to the result: base until a side is accepted,
 * then every side accepted so far.
 */
export function resolvedChunkLines(chunk: ConflictChunk): string[] {
    if (chunk.manualLines !== undefined) return chunk.manualLines
    const single = singleChangedSide(chunk)
    if (single === 'ours') {
        if (chunk.oursDecision === 'accept') return chunk.oursLines
        return chunk.baseLines
    }
    if (single === 'theirs') {
        if (chunk.theirsDecision === 'accept') return chunk.theirsLines
        return chunk.baseLines
    }
    const o = chunk.oursDecision
    const t = chunk.theirsDecision
    if (sidesAgree(chunk)) {
        return o === 'accept' || t === 'accept'
            ? chunk.oursLines
            : chunk.baseLines
    }
    if (o !== 'accept' && t !== 'accept') return chunk.baseLines
    return [
        ...(o === 'accept' ? chunk.oursLines : []),
        ...(t === 'accept' ? chunk.theirsLines : []),
    ]
}

export function isUnresolvedConflict(chunk: ConflictChunk): boolean {
    return chunk.type === 'conflict' && !isChunkResolved(chunk)
}

// Webview-safe state (vscode.Uri serialized as strings)
export interface WebviewFileState {
    uri: string
    fileName: string
    totalChunks: number
    resolvedChunks: number
    /** Set when the file needs handling outside the three-pane editor. */
    problem?: string
}

export interface WebviewSessionState {
    files: WebviewFileState[]
    /** URI of the file currently open in the merge editor, if any */
    activeEditorUri?: string
}

// ── Message protocol ─────────────────────────────────────────────────────────

export type HostToPanel = { type: 'stateUpdate'; state: WebviewSessionState }

export type PanelToHost =
    | { type: 'ready' }
    | { type: 'openEditor'; uri: string }
    | { type: 'batchAccept'; uri: string; side: 'ours' | 'theirs' }
    | { type: 'autoResolve'; uri: string }

export type HostToEditor =
    | {
          type: 'init'
          oursText: string
          baseText: string
          theirsText: string
          chunks: ConflictChunk[]
          fileName: string
          uri: string
          /** Branch or commit behind each side, when known. */
          oursName?: string
          theirsName?: string
          canUndo: boolean
          canRedo: boolean
      }
    | {
          type: 'chunkUpdate'
          chunks: ConflictChunk[]
          canUndo: boolean
          canRedo: boolean
      }
    | { type: 'navigate'; direction: 1 | -1 }
    | { type: 'save' }

export type EditorToHost =
    | { type: 'ready' }
    | {
          type: 'chunkDecision'
          chunkIndex: number
          side: 'ours' | 'theirs'
          decision: SideDecision
      }
    /** Accept one side and discard the other in a single step. */
    | { type: 'takeSide'; chunkIndex: number; side: 'ours' | 'theirs' }
    | { type: 'nextFile' }
    /** The user typed in the Result pane, inside or outside a chunk. */
    | { type: 'resultEdited' }
    | { type: 'chunkResolvedManual'; chunkIndex: number; lines: string[] }
    | { type: 'autoResolve' }
    | { type: 'magicResolve' }
    | { type: 'magicResolveChunk'; chunkIndex: number }
    | { type: 'undo' }
    | { type: 'redo' }
    | { type: 'saveFile'; uri: string; content: string }
