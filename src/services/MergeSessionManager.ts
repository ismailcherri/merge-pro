import * as vscode from 'vscode'
import { parse } from '../parsers/ConflictParser'
import {
    isChunkResolved,
    type ConflictChunk,
    type SideDecision,
} from '../protocol'
import type {
    ConflictFile,
    ConflictProblem,
    ConflictTexts,
    FileConflictState,
    IndexEntry,
    SessionState,
} from '../types'
import { magicMerge } from '../utils/magicMerge'
import { UnsupportedFileError } from '../utils/textFile'
import type { GitService } from './GitService'

/** Snapshot of just the mutable decision metadata for every chunk in a file. */
type DecisionSnapshot = Array<
    Pick<ConflictChunk, 'oursDecision' | 'theirsDecision' | 'manualLines'>
>

const MAX_HISTORY = 50
const MAX_PARALLEL_LOADS = 6
const REGULAR_FILE_PREFIX = '100'
const NO_TEXTS: ConflictTexts = {
    ours: '',
    base: '',
    theirs: '',
    hasBom: false,
    usesCrlf: false,
}

export class MergeSessionManager implements vscode.Disposable {
    private readonly _onDidSessionUpdate =
        new vscode.EventEmitter<SessionState>()
    readonly onDidSessionUpdate = this._onDidSessionUpdate.event

    private readonly fileStates = new Map<string, FileConflictState>()
    private readonly undoStacks = new Map<string, DecisionSnapshot[]>()
    private readonly redoStacks = new Map<string, DecisionSnapshot[]>()
    private readonly disposables: vscode.Disposable[] = []
    private refreshing: Promise<void> | undefined
    private refreshQueued = false

    constructor(private readonly git: GitService) {
        this.disposables.push(
            this._onDidSessionUpdate,
            git.onDidMergeStateChange(() => {
                this.refreshAll().catch((err) => {
                    console.error('MergePro: refresh failed', err)
                })
            })
        )
    }

    /** Overlapping calls share one run, plus one more to pick up late changes. */
    refreshAll(): Promise<void> {
        if (this.refreshing) {
            this.refreshQueued = true
            return this.refreshing
        }
        this.refreshing = this.runRefresh().finally(() => {
            this.refreshing = undefined
        })
        return this.refreshing
    }

    private async runRefresh(): Promise<void> {
        do {
            this.refreshQueued = false
            await this.refreshOnce()
        } while (this.refreshQueued)
    }

    private async refreshOnce(): Promise<void> {
        const conflicts = await this.git.listConflicts()
        const nextKeys = new Set(conflicts.map((c) => c.uri.toString()))
        for (const key of this.fileStates.keys()) {
            if (!nextKeys.has(key)) this.forget(key)
        }

        const queue = conflicts.filter((c) => {
            const known = this.fileStates.get(c.uri.toString())
            return !known || !sameSource(known.source, c)
        })
        const worker = async (): Promise<void> => {
            for (let c = queue.shift(); c; c = queue.shift()) {
                await this.loadFile(c)
            }
        }
        await Promise.all(Array.from({ length: MAX_PARALLEL_LOADS }, worker))
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    private async loadFile(source: ConflictFile): Promise<void> {
        const key = source.uri.toString()
        let texts = NO_TEXTS
        let problem = findProblem(source)
        if (!problem) {
            try {
                texts = await this.git.readTexts(source)
            } catch (err) {
                problem = {
                    kind: 'unsupported',
                    message:
                        err instanceof UnsupportedFileError
                            ? err.message
                            : `it could not be read from Git (${String(err)})`,
                }
            }
        }
        const chunks = problem
            ? []
            : parse(texts.ours, texts.base, texts.theirs)
        this.forget(key)
        this.fileStates.set(key, {
            uri: source.uri,
            fileName: source.fileName,
            source,
            texts,
            problem,
            totalChunks: chunks.length,
            resolvedChunks: 0,
            chunks,
        })
    }

    private forget(key: string): void {
        this.fileStates.delete(key)
        this.undoStacks.delete(key)
        this.redoStacks.delete(key)
    }

    getFile(uri: vscode.Uri): FileConflictState | undefined {
        return this.fileStates.get(uri.toString())
    }

    setChunkDecision(
        uri: vscode.Uri,
        chunkIndex: number,
        side: 'ours' | 'theirs',
        decision: SideDecision
    ): void {
        const state = this.fileStates.get(uri.toString())
        const chunk = state?.chunks[chunkIndex]
        if (!state || !chunk) return
        this.pushUndoSnapshot(uri, state)
        const updated: ConflictChunk = { ...chunk }
        if (side === 'ours') updated.oursDecision = decision
        else updated.theirsDecision = decision
        // Setting an explicit per-side decision overrides any prior manual edit.
        delete updated.manualLines
        state.chunks = state.chunks.with(chunkIndex, updated)
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    takeSide(
        uri: vscode.Uri,
        chunkIndex: number,
        side: 'ours' | 'theirs'
    ): void {
        const state = this.fileStates.get(uri.toString())
        const chunk = state?.chunks[chunkIndex]
        if (!state || !chunk) return
        this.pushUndoSnapshot(uri, state)
        state.chunks = state.chunks.with(chunkIndex, acceptOnly(chunk, side))
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    setChunkManual(
        uri: vscode.Uri,
        chunkIndex: number,
        manualLines: string[]
    ): void {
        const state = this.fileStates.get(uri.toString())
        const chunk = state?.chunks[chunkIndex]
        if (!state || !chunk) return
        this.pushUndoSnapshot(uri, state)
        state.chunks = state.chunks.with(chunkIndex, {
            ...chunk,
            manualLines,
        })
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    batchAccept(uri: vscode.Uri, side: 'ours' | 'theirs'): void {
        const state = this.fileStates.get(uri.toString())
        if (!state) return
        this.pushUndoSnapshot(uri, state)
        state.chunks = state.chunks.map((chunk) => {
            if (chunk.type !== 'conflict' || isChunkResolved(chunk))
                return chunk
            return acceptOnly(chunk, side)
        })
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    /**
     * Magic-merge a single chunk if its two sides can be combined safely.
     * No-op if the chunk is already resolved or magicMerge returns null.
     */
    magicResolveChunk(uri: vscode.Uri, chunkIndex: number): void {
        const state = this.fileStates.get(uri.toString())
        const chunk = state?.chunks[chunkIndex]
        if (!state || !chunk || isChunkResolved(chunk)) return
        // The wand is conflict-only. Non-conflicting chunks belong to
        // Auto-Resolve and should not also count as "magic".
        if (chunk.type !== 'conflict') return
        const merged = magicMerge(
            chunk.baseLines,
            chunk.oursLines,
            chunk.theirsLines
        )
        if (merged === null) return
        this.pushUndoSnapshot(uri, state)
        state.chunks = state.chunks.with(chunkIndex, {
            ...chunk,
            manualLines: merged,
        })
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    /**
     * Attempt to auto-resolve every still-unresolved conflict chunk by
     * running a line-level three-way merge inside the chunk. Chunks where
     * the two sides' edits are line-disjoint (or identical) get `manualLines`
     * set with the woven result. Chunks that genuinely conflict are left
     * untouched. All successful resolutions land as a single undo entry.
     */
    magicResolve(uri: vscode.Uri): void {
        const state = this.fileStates.get(uri.toString())
        if (!state) return
        // Snapshot before touching anything so a single undo reverts the
        // whole wand pass — even if no chunk ends up changing, the entry is
        // a cheap noop and we drop it below in that case.
        const before = this.snapshotDecisions(state.chunks)
        let changed = false
        state.chunks = state.chunks.map((chunk) => {
            if (isChunkResolved(chunk)) return chunk
            // Conflict-only: Auto-Resolve owns non-conflicting chunks.
            if (chunk.type !== 'conflict') return chunk
            const merged = magicMerge(
                chunk.baseLines,
                chunk.oursLines,
                chunk.theirsLines
            )
            if (merged === null) return chunk
            changed = true
            return { ...chunk, manualLines: merged }
        })
        if (!changed) return
        // Push the pre-mutation snapshot now that we know something changed.
        const key = uri.toString()
        const stack = this.undoStacks.get(key) ?? []
        stack.push(before)
        if (stack.length > MAX_HISTORY) stack.shift()
        this.undoStacks.set(key, stack)
        this.redoStacks.delete(key)
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    autoResolveNonConflicting(uri: vscode.Uri): void {
        const state = this.fileStates.get(uri.toString())
        if (!state) return
        this.pushUndoSnapshot(uri, state)
        state.chunks = state.chunks.map((chunk) => {
            if (chunk.type !== 'non-conflicting' || isChunkResolved(chunk)) {
                return chunk
            }
            return acceptOnly(chunk, chunk.winner ?? 'ours')
        })
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    /**
     * Snapshot the per-chunk decision metadata before a mutation so it can be
     * undone. Any pending redo history is dropped — the standard editor-style
     * behavior where a new action invalidates the redo branch.
     */
    private pushUndoSnapshot(uri: vscode.Uri, state: FileConflictState): void {
        const key = uri.toString()
        const snapshot = this.snapshotDecisions(state.chunks)
        const stack = this.undoStacks.get(key) ?? []
        stack.push(snapshot)
        if (stack.length > MAX_HISTORY) stack.shift()
        this.undoStacks.set(key, stack)
        this.redoStacks.delete(key)
    }

    private snapshotDecisions(chunks: ConflictChunk[]): DecisionSnapshot {
        return chunks.map((c) => ({
            oursDecision: c.oursDecision,
            theirsDecision: c.theirsDecision,
            manualLines: c.manualLines,
        }))
    }

    private applySnapshot(
        state: FileConflictState,
        snapshot: DecisionSnapshot
    ): void {
        // Snapshot length always matches state.chunks.length because history
        // is dropped whenever chunks are re-parsed from disk.
        state.chunks = state.chunks.map((chunk, i) => {
            const s = snapshot[i]
            const next: ConflictChunk = {
                ...chunk,
                oursDecision: s?.oursDecision,
                theirsDecision: s?.theirsDecision,
                manualLines: s?.manualLines,
            }
            if (next.oursDecision === undefined) delete next.oursDecision
            if (next.theirsDecision === undefined) delete next.theirsDecision
            if (next.manualLines === undefined) delete next.manualLines
            return next
        })
        state.resolvedChunks = state.chunks.filter(isChunkResolved).length
    }

    undo(uri: vscode.Uri): void {
        const key = uri.toString()
        const state = this.fileStates.get(key)
        const undoStack = this.undoStacks.get(key)
        if (!state || !undoStack || undoStack.length === 0) return
        const prev = undoStack.pop()!
        const redoStack = this.redoStacks.get(key) ?? []
        redoStack.push(this.snapshotDecisions(state.chunks))
        if (redoStack.length > MAX_HISTORY) redoStack.shift()
        this.redoStacks.set(key, redoStack)
        this.applySnapshot(state, prev)
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    redo(uri: vscode.Uri): void {
        const key = uri.toString()
        const state = this.fileStates.get(key)
        const redoStack = this.redoStacks.get(key)
        if (!state || !redoStack || redoStack.length === 0) return
        const next = redoStack.pop()!
        const undoStack = this.undoStacks.get(key) ?? []
        undoStack.push(this.snapshotDecisions(state.chunks))
        if (undoStack.length > MAX_HISTORY) undoStack.shift()
        this.undoStacks.set(key, undoStack)
        this.applySnapshot(state, next)
        this._onDidSessionUpdate.fire(this.getSessionState())
    }

    canUndo(uri: vscode.Uri): boolean {
        return (this.undoStacks.get(uri.toString())?.length ?? 0) > 0
    }

    canRedo(uri: vscode.Uri): boolean {
        return (this.redoStacks.get(uri.toString())?.length ?? 0) > 0
    }

    /** The conflicted file listed after `uri`, wrapping around. */
    nextFile(uri: vscode.Uri): FileConflictState | undefined {
        const { files } = this.getSessionState()
        const current = vscode.workspace.asRelativePath(uri)
        const others = files.filter((f) => f.uri.toString() !== uri.toString())
        return (
            others.find((f) => f.fileName.localeCompare(current) > 0) ??
            others[0]
        )
    }

    getChunks(uri: vscode.Uri): ConflictChunk[] {
        return this.fileStates.get(uri.toString())?.chunks ?? []
    }

    getSessionState(): SessionState {
        return {
            files: Array.from(this.fileStates.values()).sort((a, b) =>
                a.fileName.localeCompare(b.fileName)
            ),
        }
    }

    dispose(): void {
        this.disposables.forEach((d) => {
            d.dispose()
        })
    }
}

function sameEntry(a: IndexEntry | undefined, b: IndexEntry | undefined) {
    return a?.oid === b?.oid && a?.mode === b?.mode
}

function sameSource(a: ConflictFile, b: ConflictFile): boolean {
    return (
        sameEntry(a.base, b.base) &&
        sameEntry(a.ours, b.ours) &&
        sameEntry(a.theirs, b.theirs)
    )
}

function findProblem(source: ConflictFile): ConflictProblem | undefined {
    const present = [source.base, source.ours, source.theirs].filter(
        (e) => e !== undefined
    )
    if (present.some((e) => !e.mode.startsWith(REGULAR_FILE_PREFIX))) {
        return {
            kind: 'unsupported',
            message: 'it is a symbolic link or submodule',
        }
    }
    if (source.ours && source.theirs) return undefined
    if (!source.ours && !source.theirs) {
        return { kind: 'deleted', message: 'Both sides removed or renamed it.' }
    }
    if (!source.base) {
        const side = source.ours ? 'Ours' : 'Theirs'
        return {
            kind: 'deleted',
            message: `Only ${side} has this file, because of a rename.`,
        }
    }
    return {
        kind: 'deleted',
        message: source.ours
            ? 'Ours changed it and Theirs deleted it.'
            : 'Ours deleted it and Theirs changed it.',
    }
}

function acceptOnly(
    chunk: ConflictChunk,
    side: 'ours' | 'theirs'
): ConflictChunk {
    return {
        ...chunk,
        oursDecision: side === 'ours' ? 'accept' : 'discard',
        theirsDecision: side === 'theirs' ? 'accept' : 'discard',
        manualLines: undefined,
    }
}
