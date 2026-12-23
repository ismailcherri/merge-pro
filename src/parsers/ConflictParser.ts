import { diffLines } from 'diff'
import type { ConflictChunk } from '../protocol'
import { appendLines, linesEqual, splitLines } from '../utils/lines'

interface Hunk {
    baseStart: number // 0-indexed, inclusive
    baseEnd: number // 0-indexed, exclusive
    newLines: string[]
    side: 'ours' | 'theirs'
}

/**
 * Diff time grows with the square of the number of changed lines. Past this
 * point (a rewritten or generated file) it would block the extension host for
 * many seconds.
 */
const MAX_EDIT_LENGTH = 3000

/** One hunk spanning everything between the common first and last lines. */
function coarseHunk(
    baseText: string,
    changedText: string,
    side: 'ours' | 'theirs'
): Hunk {
    const base = splitLines(baseText)
    const changed = splitLines(changedText)
    const shortest = Math.min(base.length, changed.length)
    let head = 0
    while (head < shortest && base[head] === changed[head]) head++
    let tail = 0
    while (
        tail < shortest - head &&
        base.at(-1 - tail) === changed.at(-1 - tail)
    ) {
        tail++
    }
    return {
        baseStart: head,
        baseEnd: base.length - tail,
        newLines: changed.slice(head, changed.length - tail),
        side,
    }
}

/** diffLines treats "x" and "x\n" as different lines, so always terminate. */
function normalizeForDiff(text: string): string {
    const lf = text.replaceAll('\r\n', '\n')
    return lf === '' || lf.endsWith('\n') ? lf : `${lf}\n`
}

function extractHunks(
    baseText: string,
    changedText: string,
    side: 'ours' | 'theirs'
): Hunk[] {
    const changes = diffLines(
        normalizeForDiff(baseText),
        normalizeForDiff(changedText),
        { maxEditLength: MAX_EDIT_LENGTH }
    )
    if (!changes) return [coarseHunk(baseText, changedText, side)]
    const hunks: Hunk[] = []
    let basePos = 0

    for (let i = 0; i < changes.length; i++) {
        const c = changes[i]
        const count = c.count ?? splitLines(c.value).length

        if (!c.added && !c.removed) {
            basePos += count
            continue
        }

        if (c.removed) {
            const baseStart = basePos
            basePos += count
            let newLines: string[] = []
            // Consume adjacent "added" as replacement
            if (i + 1 < changes.length && changes[i + 1].added) {
                i++
                newLines = splitLines(changes[i].value)
            }
            hunks.push({ baseStart, baseEnd: basePos, newLines, side })
        } else if (c.added) {
            // Pure insertion — zero-length base range
            hunks.push({
                baseStart: basePos,
                baseEnd: basePos,
                newLines: splitLines(c.value),
                side,
            })
        }
    }

    return hunks
}

/**
 * Reconstructs one side's content for a chunk's full base range by walking
 * the side's hunks in order: contribute each hunk's newLines, and fill the
 * gaps between hunks (within the chunk's range) with the corresponding base
 * lines, which are unchanged in this side by definition.
 */
function reconstructSide(
    hunks: Hunk[],
    baseStart: number,
    baseEnd: number,
    baseLines: string[]
): string[] {
    if (hunks.length === 0) return baseLines.slice(baseStart, baseEnd)
    const out: string[] = []
    let cursor = baseStart
    for (const h of hunks) {
        if (cursor < h.baseStart) {
            appendLines(out, baseLines.slice(cursor, h.baseStart))
        }
        appendLines(out, h.newLines)
        cursor = h.baseEnd
    }
    if (cursor < baseEnd) {
        appendLines(out, baseLines.slice(cursor, baseEnd))
    }
    return out
}

interface ClusterCursors {
    oi: number
    ti: number
}

interface Cluster {
    baseStart: number
    baseEnd: number
    clusterOurs: Hunk[]
    clusterTheirs: Hunk[]
}

function buildNextCluster(
    oursHunks: Hunk[],
    theirsHunks: Hunk[],
    cursors: ClusterCursors
): Cluster {
    const o = oursHunks[cursors.oi]
    const t = theirsHunks[cursors.ti]
    const clusterOurs: Hunk[] = []
    const clusterTheirs: Hunk[] = []
    let baseStart: number
    let baseEnd: number

    if (!t || (o && o.baseStart <= t.baseStart)) {
        clusterOurs.push(o)
        baseStart = o.baseStart
        baseEnd = o.baseEnd
        cursors.oi++
    } else {
        clusterTheirs.push(t)
        baseStart = t.baseStart
        baseEnd = t.baseEnd
        cursors.ti++
    }

    for (;;) {
        let extended = false
        while (
            cursors.oi < oursHunks.length &&
            overlapsRange(oursHunks[cursors.oi], baseStart, baseEnd)
        ) {
            const h = oursHunks[cursors.oi++]
            clusterOurs.push(h)
            baseEnd = Math.max(baseEnd, h.baseEnd)
            extended = true
        }
        while (
            cursors.ti < theirsHunks.length &&
            overlapsRange(theirsHunks[cursors.ti], baseStart, baseEnd)
        ) {
            const h = theirsHunks[cursors.ti++]
            clusterTheirs.push(h)
            baseEnd = Math.max(baseEnd, h.baseEnd)
            extended = true
        }
        if (!extended) break
    }

    return { baseStart, baseEnd, clusterOurs, clusterTheirs }
}

function classifyCluster(
    oursLines: string[],
    theirsLines: string[],
    chunkBaseLines: string[],
    baseStart: number,
    baseEnd: number
): ConflictChunk {
    const oursChanged = !linesEqual(oursLines, chunkBaseLines)
    const theirsChanged = !linesEqual(theirsLines, chunkBaseLines)
    const common = {
        oursLines,
        baseLines: chunkBaseLines,
        theirsLines,
        baseStartLine: baseStart,
        baseEndLine: baseEnd,
    }
    if (oursChanged && theirsChanged && !linesEqual(oursLines, theirsLines)) {
        return { type: 'conflict', ...common }
    }
    const winner: 'ours' | 'theirs' =
        theirsChanged && !oursChanged ? 'theirs' : 'ours'
    return { type: 'non-conflicting', ...common, winner }
}

export function parse(
    oursText: string,
    baseText: string,
    theirsText: string
): ConflictChunk[] {
    if (!oursText && !baseText && !theirsText) return []

    const baseLines = splitLines(baseText)
    const oursHunks = extractHunks(baseText, oursText, 'ours')
    const theirsHunks = extractHunks(baseText, theirsText, 'theirs')

    // Clusters overlapping hunks from both sides into a single conflict
    // region. Both lists are sorted by baseStart from extractHunks. We build
    // each cluster by repeatedly absorbing hunks whose base range touches
    // the cluster's accumulated range, from either side, until no more do.
    const chunks: ConflictChunk[] = []
    const cursors: ClusterCursors = { oi: 0, ti: 0 }
    while (cursors.oi < oursHunks.length || cursors.ti < theirsHunks.length) {
        const cluster = buildNextCluster(oursHunks, theirsHunks, cursors)
        const oursLines = reconstructSide(
            cluster.clusterOurs,
            cluster.baseStart,
            cluster.baseEnd,
            baseLines
        )
        const theirsLines = reconstructSide(
            cluster.clusterTheirs,
            cluster.baseStart,
            cluster.baseEnd,
            baseLines
        )
        const chunkBaseLines = baseLines.slice(
            cluster.baseStart,
            cluster.baseEnd
        )
        chunks.push(
            classifyCluster(
                oursLines,
                theirsLines,
                chunkBaseLines,
                cluster.baseStart,
                cluster.baseEnd
            )
        )
    }

    return coalesceChunks(chunks, baseLines)
}

function overlapsRange(h: Hunk, baseStart: number, baseEnd: number): boolean {
    // Treat insertions at exactly baseEnd as touching/overlapping so they get
    // pulled into the cluster (otherwise we'd leave them as a separate chunk
    // immediately adjacent, and coalesceChunks would merge them anyway).
    if (h.baseStart === h.baseEnd) {
        return h.baseStart >= baseStart && h.baseStart <= baseEnd
    }
    return h.baseStart < baseEnd && baseStart < h.baseEnd
}

/**
 * Merge consecutive chunks whose base ranges touch or overlap so that a single
 * logical conflict region (as git would surround with one set of conflict
 * markers) is represented by one chunk. Without this, minimal line-diff
 * fragments a conflict into several small chunks and the gutter highlighting
 * misses lines that should be part of the conflict.
 */
function coalesceChunks(
    chunks: ConflictChunk[],
    baseLines: string[]
): ConflictChunk[] {
    if (chunks.length <= 1) return chunks
    const out: ConflictChunk[] = []
    let cur = chunks[0]
    for (let i = 1; i < chunks.length; i++) {
        const next = chunks[i]
        if (next.baseStartLine <= cur.baseEndLine) {
            cur = mergeChunks(cur, next, baseLines)
        } else {
            out.push(cur)
            cur = next
        }
    }
    out.push(cur)
    return out
}

function mergeChunks(
    a: ConflictChunk,
    b: ConflictChunk,
    baseLines: string[]
): ConflictChunk {
    const baseStart = Math.min(a.baseStartLine, b.baseStartLine)
    const baseEnd = Math.max(a.baseEndLine, b.baseEndLine)
    // Bridge: any unchanged base lines between a and b. Negative when ranges
    // overlap — in that case we contribute no bridge content.
    const bridge =
        b.baseStartLine > a.baseEndLine
            ? baseLines.slice(a.baseEndLine, b.baseStartLine)
            : []
    const oursLines = [...a.oursLines, ...bridge, ...b.oursLines]
    const theirsLines = [...a.theirsLines, ...bridge, ...b.theirsLines]
    const mergedBase = baseLines.slice(baseStart, baseEnd)
    // Reclassify: two one-sided changes that touch each other are a conflict
    // when they come from different sides. Picking one side would silently
    // drop the other's change.
    return classifyCluster(
        oursLines,
        theirsLines,
        mergedBase,
        baseStart,
        baseEnd
    )
}
