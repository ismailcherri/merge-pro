import { diffArrays } from 'diff'
import { isUnresolvedConflict, type ConflictChunk } from '../protocol'
import { appendLines, linesEqual } from './lines'

/** Past this many edits the sides have little in common; give up quickly. */
const MAX_EDIT_LENGTH = 2000

/**
 * "Magic" three-way merge for a single conflict region. Returns the merged
 * line array on success, or `null` if the two sides made changes that cannot
 * be combined safely.
 *
 * Strategy: compute the LCS-based edit hunks for base→ours and base→theirs.
 * If the hunks touch disjoint base ranges (or are byte-identical), they can
 * be woven together. Otherwise the change is a real conflict — return null.
 *
 * Pure-insertion conflicts at the same base position are treated as real
 * conflicts (the order is ambiguous), matching IntelliJ's conservative wand.
 */

interface Hunk {
    /** Inclusive start in `base`. */
    baseStart: number
    /** Exclusive end in `base`. `baseEnd === baseStart` means pure insertion. */
    baseEnd: number
    /** Replacement lines. Empty means pure deletion. */
    newLines: string[]
}

/**
 * Hunks describing how `b` differs from `a`, or `null` if they differ too much
 * to compare in reasonable time. Each hunk means "replace
 * a[baseStart..baseEnd) with newLines".
 */
function diffHunks(a: string[], b: string[]): Hunk[] | null {
    const changes = diffArrays(a, b, { maxEditLength: MAX_EDIT_LENGTH })
    if (!changes) return null
    const hunks: Hunk[] = []
    let pos = 0
    let current: Hunk | null = null
    for (const change of changes) {
        if (!change.added && !change.removed) {
            pos += change.value.length
            current = null
            continue
        }
        if (!current) {
            current = { baseStart: pos, baseEnd: pos, newLines: [] }
            hunks.push(current)
        }
        if (change.removed) {
            pos += change.value.length
            current.baseEnd = pos
        } else {
            appendLines(current.newLines, change.value)
        }
    }
    return hunks
}

/**
 * Detects whether two hunks should be considered conflicting after the
 * identical-hunk dedup pass. Hunks touching overlapping base ranges always
 * conflict; two pure insertions at the same base position also conflict
 * because their relative ordering is ambiguous.
 */
function hunksConflict(a: Hunk, b: Hunk): boolean {
    // Range overlap (excludes the touching-edge case `a.baseEnd === b.baseStart`).
    if (a.baseEnd > b.baseStart && b.baseEnd > a.baseStart) return true
    // Pure insertions at the same anchor: ambiguous ordering.
    if (
        a.baseStart === b.baseStart &&
        a.baseStart === a.baseEnd &&
        b.baseStart === b.baseEnd
    ) {
        return true
    }
    return false
}

function mergeHunks(all: Hunk[]): Hunk[] | null {
    const merged: Hunk[] = []
    for (const h of all) {
        const last = merged[merged.length - 1]
        if (last) {
            // Identical hunk from both sides → take once.
            if (
                last.baseStart === h.baseStart &&
                last.baseEnd === h.baseEnd &&
                linesEqual(last.newLines, h.newLines)
            ) {
                continue
            }
            if (hunksConflict(last, h)) return null
        }
        merged.push(h)
    }
    return merged
}

function applyHunksToBase(base: string[], merged: Hunk[]): string[] {
    const result: string[] = []
    let cursor = 0
    for (const h of merged) {
        for (let k = cursor; k < h.baseStart; k++) result.push(base[k])
        appendLines(result, h.newLines)
        cursor = h.baseEnd
    }
    for (let k = cursor; k < base.length; k++) result.push(base[k])
    return result
}

export function magicMerge(
    base: string[],
    ours: string[],
    theirs: string[]
): string[] | null {
    if (linesEqual(ours, theirs)) return ours.slice()
    if (linesEqual(ours, base)) return theirs.slice()
    if (linesEqual(theirs, base)) return ours.slice()

    const oursHunks = diffHunks(base, ours)
    const theirsHunks = diffHunks(base, theirs)
    if (!oursHunks || !theirsHunks) return null

    // Stable sort by base position; among hunks at the same start, prefer the
    // one that ends earlier so overlap-detection compares neighbors directly.
    const all = [...oursHunks, ...theirsHunks].sort((x, y) => {
        if (x.baseStart !== y.baseStart) return x.baseStart - y.baseStart
        return x.baseEnd - y.baseEnd
    })

    const merged = mergeHunks(all)
    if (merged === null) return null
    return applyHunksToBase(base, merged)
}

/** The combined lines for an open conflict, or `null` if a person must choose. */
export function magicMergeChunk(chunk: ConflictChunk): string[] | null {
    if (!isUnresolvedConflict(chunk)) return null
    return magicMerge(chunk.baseLines, chunk.oursLines, chunk.theirsLines)
}

/** Indexes of the chunks that Magic can resolve. */
export function magicMergeableChunks(chunks: ConflictChunk[]): Set<number> {
    return new Set(
        chunks.flatMap((c, i) => (magicMergeChunk(c) === null ? [] : [i]))
    )
}
