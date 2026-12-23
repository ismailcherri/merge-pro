import type { ConflictChunk } from '../../src/protocol'
import { appendLines } from '../../src/utils/lines'
import type { LineRange } from './buildDisplayDocuments'

export interface TextChange {
    range: {
        startLineNumber: number
        startColumn: number
        endLineNumber: number
        endColumn: number
    }
    text: string
}

export interface ShiftResult {
    ranges: LineRange[]
    /** Indexes of the ranges whose own content changed. */
    touched: number[]
}

/**
 * Follow a user edit: returns where each chunk's lines sit after `change`.
 * Ranges are 1-indexed and inclusive; `end === start - 1` is an empty range
 * sitting just before line `start`.
 */
export function shiftRanges(
    ranges: LineRange[],
    { range, text }: TextChange
): ShiftResult {
    const added = text.split(/\r\n|\r|\n/).length - 1
    const delta = added - (range.endLineNumber - range.startLineNumber)
    // An edit from column 1 to column 1 that inserts only complete lines
    // leaves its last line untouched.
    const wholeLines =
        range.startColumn === 1 &&
        range.endColumn === 1 &&
        (text === '' || /[\r\n]$/.test(text))
    const first = range.startLineNumber
    const last = wholeLines ? range.endLineNumber - 1 : range.endLineNumber

    const touched: number[] = []
    const next = ranges.map((r, i) => {
        if (last < r.start) {
            return { start: r.start + delta, end: r.end + delta }
        }
        if (r.end < r.start) {
            if (first >= r.start) return r
            const start = last + 1 + delta
            return { start, end: start - 1 }
        }
        if (first > r.end) return r
        touched.push(i)
        return {
            start: Math.min(r.start, first),
            end: Math.max(r.end, last) + delta,
        }
    })
    return { ranges: next, touched }
}

/** Replaces the given chunks (ascending) with Git conflict markers. */
export function withConflictMarkers(
    text: string,
    chunks: ConflictChunk[],
    ranges: LineRange[],
    unresolved: number[],
    names: { ours: string; theirs: string }
): string {
    const lines = text.split('\n')
    const out: string[] = []
    let cursor = 0
    for (const i of unresolved) {
        const { start, end } = ranges[i]
        appendLines(out, lines.slice(cursor, start - 1))
        out.push(`<<<<<<< ${names.ours}`)
        appendLines(out, chunks[i].oursLines)
        out.push('=======')
        appendLines(out, chunks[i].theirsLines)
        out.push(`>>>>>>> ${names.theirs}`)
        cursor = end
    }
    appendLines(out, lines.slice(cursor))
    return out.join('\n')
}
