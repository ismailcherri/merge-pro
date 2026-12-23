// Extension host types — imports vscode, not safe for webview bundles.
// Protocol and webview-safe types live in src/protocol.ts.
import type { Uri } from 'vscode'
import type { ConflictChunk } from './protocol'
import type { SideNames } from './services/mergeState'

export type { ConflictChunk } from './protocol'

export interface IndexEntry {
    mode: string
    oid: string
}

/** One unmerged path, with "ours"/"theirs" already corrected for rebases. */
export interface ConflictFile {
    uri: Uri
    fileName: string
    repoRoot: string
    sideNames: SideNames
    base?: IndexEntry
    ours?: IndexEntry
    theirs?: IndexEntry
}

export interface ConflictTexts {
    ours: string
    base: string
    theirs: string
    hasBom: boolean
    usesCrlf: boolean
}

/** Why a conflicted file can't be opened in the three-pane editor. */
export interface ConflictProblem {
    kind: 'deleted' | 'unsupported'
    message: string
}

export interface FileConflictState {
    uri: Uri
    fileName: string
    source: ConflictFile
    texts: ConflictTexts
    problem?: ConflictProblem
    totalChunks: number
    resolvedChunks: number
    chunks: ConflictChunk[]
}

export interface SessionState {
    files: FileConflictState[]
}
