import type { WebviewFileState } from '../../src/protocol'

/**
 * A file without chunks is resolved too: its sides differ only in ways the
 * editor doesn't show, such as line endings, and it just needs saving.
 */
export function isFileResolved(file: WebviewFileState): boolean {
    return !file.problem && file.resolvedChunks >= file.totalChunks
}
