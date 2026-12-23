import * as monaco from 'monaco-editor'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isUnresolvedConflict, type ConflictChunk } from '../../src/protocol'
import {
    displayChunkLines,
    type DisplayDocuments,
    type LineRange,
} from './buildDisplayDocuments'
import { shiftRanges, withConflictMarkers } from './resultRanges'

const FLUSH_DELAY_MS = 250

interface Options {
    editor: monaco.editor.IStandaloneCodeEditor | null
    chunks: ConflictChunk[]
    documents: DisplayDocuments
    oursName?: string
    theirsName?: string
    onManualEdit: (chunkIndex: number, lines: string[]) => void
    onEdited: () => void
    onUndo: () => void
}

interface LiveResult {
    text: string
    ranges: LineRange[]
}

/** Mutable bookkeeping that must be readable from Monaco event handlers. */
interface Tracker {
    ranges: LineRange[]
    /** Per chunk: key of the lines the host and this pane last agreed on. */
    synced: string[]
    /** Per chunk: keys sent to the host whose echo hasn't come back yet. */
    inFlight: string[][]
    touched: Set<number>
    /** Restore point taken after each host change, for native undo. */
    checkpoint: {
        versionId: number
        ranges: LineRange[]
        synced: string[]
        manualEditsSent: number
    }
    latestVersionId: number
    decisions: string
    applyingHostChange: boolean
}

function keyOf(lines: string[]): string {
    return `${lines.length}:${lines.join('\n')}`
}

function decisionsOf(chunks: ConflictChunk[]): string {
    return chunks.map((c) => `${c.oursDecision}/${c.theirsDecision}`).join()
}

function linesIn(
    model: monaco.editor.ITextModel,
    { start, end }: LineRange
): string[] {
    const out: string[] = []
    for (let n = start; n <= end; n++) out.push(model.getLineContent(n))
    return out
}

function replaceLines(
    model: monaco.editor.ITextModel,
    { start, end }: LineRange,
    lines: string[],
    finalNewline: boolean
): monaco.editor.IIdentifiedSingleEditOperation {
    const last = model.getLineCount()
    if (model.getValueLength() === 0) {
        const text =
            lines.join('\n') + (lines.length && finalNewline ? '\n' : '')
        return { range: new monaco.Range(1, 1, 1, 1), text }
    }
    if (end < last) {
        return {
            range: new monaco.Range(start, 1, end + 1, 1),
            text: lines.map((l) => `${l}\n`).join(''),
        }
    }
    const lastColumn = model.getLineMaxColumn(last)
    if (start === 1) {
        return {
            range: new monaco.Range(1, 1, last, lastColumn),
            text: lines.join('\n'),
        }
    }
    return {
        range: new monaco.Range(
            start - 1,
            model.getLineMaxColumn(start - 1),
            last,
            lastColumn
        ),
        text: lines.map((l) => `\n${l}`).join(''),
    }
}

/**
 * Owns the text of the editable Result pane. Host decisions are applied as
 * small edits to the affected chunk only, so anything the user typed elsewhere
 * survives, and typing inside a chunk is reported as a manual resolution.
 */
export function useResultDocument({
    editor,
    chunks,
    documents,
    oursName = 'Ours',
    theirsName = 'Theirs',
    onManualEdit,
    onEdited,
    onUndo,
}: Options) {
    const [initialText] = useState(documents.result)
    const [live, setLive] = useState<LiveResult>(() => ({
        text: documents.result,
        ranges: documents.chunkMaps.map((m) => m.result),
    }))
    const trackerRef = useRef<Tracker | null>(null)
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const callbacksRef = useRef({ onManualEdit, onEdited, onUndo })
    useEffect(() => {
        callbacksRef.current = { onManualEdit, onEdited, onUndo }
    }, [onManualEdit, onEdited, onUndo])

    const flush = useCallback(() => {
        if (timerRef.current !== null) clearTimeout(timerRef.current)
        timerRef.current = null
        const model = editor?.getModel()
        const t = trackerRef.current
        if (!model || !t) return
        for (const i of t.touched) {
            const lines = linesIn(model, t.ranges[i])
            const key = keyOf(lines)
            if (key === t.synced[i]) continue
            t.synced[i] = key
            t.inFlight[i].push(key)
            t.checkpoint.manualEditsSent++
            callbacksRef.current.onManualEdit(i, lines)
        }
        t.touched.clear()
        setLive({ text: model.getValue(), ranges: t.ranges })
    }, [editor])

    useEffect(() => {
        const model = editor?.getModel()
        if (!editor || !model) return
        if (model.getValue() !== documents.result) {
            model.setValue(documents.result)
        }
        const ranges = documents.chunkMaps.map((m) => m.result)
        const synced = chunks.map((c) => keyOf(displayChunkLines(c)))
        const versionId = model.getAlternativeVersionId()
        trackerRef.current = {
            ranges,
            synced,
            inFlight: chunks.map(() => []),
            touched: new Set(),
            checkpoint: {
                versionId,
                ranges,
                synced: [...synced],
                manualEditsSent: 0,
            },
            latestVersionId: versionId,
            decisions: decisionsOf(chunks),
            applyingHostChange: false,
        }

        // Natively undone back to the last host state: take back the manual
        // resolutions reported since then.
        const settleUndo = () => {
            const t = trackerRef.current
            if (!t) return
            const { checkpoint } = t
            if (model.getAlternativeVersionId() !== checkpoint.versionId) return
            t.ranges = checkpoint.ranges
            t.synced = [...checkpoint.synced]
            t.touched.clear()
            for (let n = checkpoint.manualEditsSent; n > 0; n--) {
                callbacksRef.current.onUndo()
            }
            checkpoint.manualEditsSent = 0
        }

        const sub = editor.onDidChangeModelContent((e) => {
            const t = trackerRef.current
            if (!t || t.applyingHostChange) return
            for (const change of e.changes) {
                const shifted = shiftRanges(t.ranges, change)
                t.ranges = shifted.ranges
                shifted.touched.forEach((i) => t.touched.add(i))
            }
            // Monaco restores the old version id only after this event.
            if (e.isUndoing) queueMicrotask(settleUndo)
            else if (!e.isRedoing) {
                t.latestVersionId = model.getAlternativeVersionId()
            }
            callbacksRef.current.onEdited()
            if (timerRef.current !== null) clearTimeout(timerRef.current)
            timerRef.current = setTimeout(flush, FLUSH_DELAY_MS)
        })
        return () => {
            sub.dispose()
            if (timerRef.current !== null) clearTimeout(timerRef.current)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editor, flush]) // Tracks edits from mount on; later chunks arrive below.

    useEffect(() => {
        const model = editor?.getModel()
        const t = trackerRef.current
        if (!editor || !model || !t) return

        const stale: Array<{ i: number; lines: string[]; key: string }> = []
        chunks.forEach((chunk, i) => {
            const lines = displayChunkLines(chunk)
            const key = keyOf(lines)
            const echo = t.inFlight[i].indexOf(key)
            if (echo >= 0) t.inFlight[i].splice(0, echo + 1)
            // While an edit is in flight this update may predate it; the
            // host always answers with one that includes it.
            else if (t.inFlight[i].length === 0 && key !== t.synced[i]) {
                stale.push({ i, lines, key })
            }
        })
        const decisions = decisionsOf(chunks)
        // A decision that leaves the text alone is still an undo step.
        if (stale.length === 0 && decisions === t.decisions) return
        t.decisions = decisions

        t.applyingHostChange = true
        editor.pushUndoStop()
        for (const { i, lines, key } of stale.reverse()) {
            const range = t.ranges[i]
            editor.executeEdits('merge-pro', [
                replaceLines(model, range, lines, documents.finalNewline),
            ])
            const delta = lines.length - (range.end - range.start + 1)
            t.ranges = t.ranges.map((r, j) => {
                if (j < i) return r
                if (j === i) return { start: r.start, end: r.end + delta }
                return { start: r.start + delta, end: r.end + delta }
            })
            t.synced[i] = key
            t.touched.delete(i)
        }
        editor.pushUndoStop()
        t.applyingHostChange = false
        t.latestVersionId = model.getAlternativeVersionId()
        t.checkpoint = {
            versionId: t.latestVersionId,
            ranges: t.ranges,
            synced: [...t.synced],
            manualEditsSent: 0,
        }
        setLive({ text: model.getValue(), ranges: t.ranges })
    }, [editor, chunks, documents])

    /** Text to save; conflicts still open are written as conflict markers. */
    const contentToSave = useCallback((): string | null => {
        flush()
        const model = editor?.getModel()
        const t = trackerRef.current
        if (!model || !t) return null
        const unresolved = chunks.flatMap((c, i) =>
            isUnresolvedConflict(c) && t.inFlight[i].length === 0 ? [i] : []
        )
        const text = model.getValue(monaco.editor.EndOfLinePreference.LF)
        return unresolved.length === 0
            ? text
            : withConflictMarkers(text, chunks, t.ranges, unresolved, {
                  ours: oursName,
                  theirs: theirsName,
              })
    }, [editor, chunks, flush, oursName, theirsName])

    /** Whether Ctrl+Z / Ctrl+Y should act on typed text, not on decisions. */
    const typedTextCan = useCallback(
        (action: 'undo' | 'redo'): boolean => {
            const model = editor?.getModel()
            const t = trackerRef.current
            if (!model || !t || !editor?.hasTextFocus()) return false
            const current = model.getAlternativeVersionId()
            return action === 'undo'
                ? current !== t.checkpoint.versionId
                : current !== t.latestVersionId
        },
        [editor]
    )

    const chunkMaps = useMemo(
        () =>
            documents.chunkMaps.map((m, i) => ({
                ...m,
                result: live.ranges[i] ?? m.result,
            })),
        [documents.chunkMaps, live.ranges]
    )

    return {
        initialText,
        liveText: live.text,
        chunkMaps,
        flush,
        contentToSave,
        typedTextCan,
    }
}
