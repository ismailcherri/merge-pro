import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
    isChunkResolved,
    isUnresolvedConflict,
    type ConflictChunk,
    type HostToEditor,
    type SideDecision,
} from '../../src/protocol'
import { magicMergeableChunks } from '../../src/utils/magicMerge'
import {
    buildDisplayDocuments,
    ChunkLineMap,
    LineRange,
} from './buildDisplayDocuments'
import {
    computePaneInlineDecorations,
    type ChunkBaseRange,
} from './computePaneInlineDecorations'
import { DecisionButtons } from './DecisionButtons'
import { EditorPane, EditorPaneHandle } from './EditorPane'
import { GutterConnector } from './GutterConnector'
import { detectLanguage } from './languages'
import { mapLine, Pane } from './lineMapping'
import { LineNumberStrip } from './LineNumberStrip'
import { MagicWandColumn } from './MagicWandColumn'
import * as monaco from './monaco'
import { Toolbar } from './Toolbar'
import { useResultDocument } from './useResultDocument'

interface Props {
    oursText: string
    baseText: string
    theirsText: string
    chunks: ConflictChunk[]
    fileName: string
    canUndo: boolean
    canRedo: boolean
    onChunkDecision: (
        chunkIndex: number,
        side: 'ours' | 'theirs',
        decision: SideDecision
    ) => void
    oursName?: string
    theirsName?: string
    onTakeSide: (chunkIndex: number, side: 'ours' | 'theirs') => void
    onNextFile: () => void
    onManualEdit: (chunkIndex: number, lines: string[]) => void
    onResultEdited: () => void
    onAutoResolve: () => void
    onMagicResolve: () => void
    onMagicResolveChunk: (chunkIndex: number) => void
    onUndo: () => void
    onRedo: () => void
    onSave: (content: string) => void
}

// Layout columns (left → right):
//   ours code | OLN | BTN_L | CONN_L | RLN_L | WAND | result code | RLN_R | CONN_R | BTN_R | TLN | theirs code
const LINENO_WIDTH = 36
const BTN_COL_WIDTH = 62
const CONN_WIDTH = 32
const WAND_WIDTH = 22
const FIXED_WIDTH =
    LINENO_WIDTH * 4 + BTN_COL_WIDTH * 2 + CONN_WIDTH * 2 + WAND_WIDTH
const PANE_WIDTH = `calc((100% - ${FIXED_WIDTH}px) / 3)`

if (typeof document !== 'undefined') {
    const styleId = 'mergepro-decoration-styles'
    if (!document.getElementById(styleId)) {
        const style = document.createElement('style')
        style.id = styleId
        style.textContent = `
    :root { --mp-ours: #e07070; --mp-result: #4ec9b0; --mp-theirs: #7090e0; }
    :root:has(body[data-vscode-theme-kind$="light"]) { --mp-ours: #a32a26; --mp-result: #146c5c; --mp-theirs: #2a4fae; }
    .merge-ours-conflict         { background: var(--vscode-mergePro-conflict-oursBackground, rgba(188,63,60,0.28)); border-left: 2px solid rgba(220,80,70,0.6); }
    .merge-ours-nonconflicting   { background: var(--vscode-mergePro-nonConflicting-oursBackground, rgba(98,178,98,0.15)); }
    .merge-ours-resolved         { background: var(--vscode-mergePro-resolved-background, rgba(78,201,176,0.12)); }
    .merge-theirs-conflict       { background: var(--vscode-mergePro-conflict-theirsBackground, rgba(60,100,188,0.28)); border-right: 2px solid rgba(70,120,220,0.6); }
    .merge-theirs-nonconflicting { background: var(--vscode-mergePro-nonConflicting-theirsBackground, rgba(197,134,192,0.15)); }
    .merge-theirs-resolved       { background: var(--vscode-mergePro-resolved-background, rgba(78,201,176,0.12)); }
    .merge-result-unresolved     { background: var(--vscode-mergePro-result-unresolvedBackground, rgba(160,100,40,0.18)); }
    .merge-result-resolved       { background: var(--vscode-mergePro-resolved-background, rgba(78,201,176,0.12)); }
    /* Thin marker showing where the *other* side inserted lines that don't
       exist here. Color matches the gutter connector for that chunk type. */
    .merge-empty-conflict-top    { border-top: 2px solid rgba(220,80,70,0.7); }
    .merge-empty-conflict-bottom { border-bottom: 2px solid rgba(220,80,70,0.7); }
    .merge-empty-nonconflict-top    { border-top: 2px solid rgba(98,178,98,0.65); }
    .merge-empty-nonconflict-bottom { border-bottom: 2px solid rgba(98,178,98,0.65); }
    .merge-empty-partial-top     { border-top: 2px solid rgba(220,80,70,0.45); }
    .merge-empty-partial-bottom  { border-bottom: 2px solid rgba(220,80,70,0.45); }
    .mp-inline-added   { background: var(--vscode-diffEditor-insertedTextBackground, rgba(98,178,98,0.30)); }
    .mp-inline-removed { background: var(--vscode-diffEditor-removedTextBackground,  rgba(220,80,70,0.30)); }
        `
        document.head.appendChild(style)
    }
}

export function emptyRangeVariant(chunk: ConflictChunk): string {
    if (chunk.type !== 'conflict') return 'nonconflict'
    const anyDecision =
        chunk.oursDecision !== undefined || chunk.theirsDecision !== undefined
    return anyDecision ? 'partial' : 'conflict'
}

export function emptyRangeDecoration(
    chunk: ConflictChunk,
    range: LineRange
): monaco.editor.IModelDeltaDecoration {
    const variant = emptyRangeVariant(chunk)
    if (range.start > 1) {
        return {
            range: new monaco.Range(range.start - 1, 1, range.start - 1, 1),
            options: {
                isWholeLine: true,
                className: `merge-empty-${variant}-bottom`,
            },
        }
    }
    return {
        range: new monaco.Range(1, 1, 1, 1),
        options: {
            isWholeLine: true,
            className: `merge-empty-${variant}-top`,
        },
    }
}

export function classForOurs(
    chunk: ConflictChunk,
    isResolved: boolean
): string {
    if (isResolved) return 'merge-ours-resolved'
    return chunk.type === 'conflict'
        ? 'merge-ours-conflict'
        : 'merge-ours-nonconflicting'
}

export function classForTheirs(
    chunk: ConflictChunk,
    isResolved: boolean
): string {
    if (isResolved) return 'merge-theirs-resolved'
    return chunk.type === 'conflict'
        ? 'merge-theirs-conflict'
        : 'merge-theirs-nonconflicting'
}

export function classNameFor(
    pane: Pane,
    chunk: ConflictChunk,
    isResolved: boolean
): string {
    if (pane === 'ours') return classForOurs(chunk, isResolved)
    if (pane === 'theirs') return classForTheirs(chunk, isResolved)
    return isResolved ? 'merge-result-resolved' : 'merge-result-unresolved'
}

function buildPaneDecorations(
    chunks: ConflictChunk[],
    chunkMaps: ChunkLineMap[],
    pane: Pane
): monaco.editor.IModelDeltaDecoration[] {
    const out: monaco.editor.IModelDeltaDecoration[] = []
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i]
        const map = chunkMaps[i]
        if (!map) continue
        const range: LineRange = map[pane]
        const isResolved = isChunkResolved(chunk)

        if (range.end < range.start) {
            // Empty range in this pane: the other side has lines inserted
            // that don't exist here. Draw a thin horizontal marker between
            // the two surrounding lines, colored to match the gutter
            // connector for this chunk type.
            if (isResolved) continue
            out.push(emptyRangeDecoration(chunk, range))
            continue
        }

        out.push({
            range: new monaco.Range(range.start, 1, range.end, 1),
            options: {
                isWholeLine: true,
                className: classNameFor(pane, chunk, isResolved),
            },
        })
    }
    return out
}

export function ThreePaneEditor({
    oursText,
    baseText,
    theirsText,
    chunks,
    fileName,
    canUndo,
    canRedo,
    oursName,
    theirsName,
    onChunkDecision,
    onTakeSide,
    onNextFile,
    onManualEdit,
    onResultEdited,
    onAutoResolve,
    onMagicResolve,
    onMagicResolveChunk,
    onUndo,
    onRedo,
    onSave,
}: Readonly<Props>) {
    const language = useMemo(() => detectLanguage(fileName), [fileName])
    const leftRef = useRef<EditorPaneHandle>(null)
    const centerRef = useRef<EditorPaneHandle>(null)
    const rightRef = useRef<EditorPaneHandle>(null)
    const containerRef = useRef<HTMLDivElement>(null)

    /** Index into `chunks` of the conflict last navigated to, or -1. */
    const [currentChunk, setCurrentChunk] = useState(-1)
    const [editorsMounted, setEditorsMounted] = useState(0)
    const [paneHeight, setPaneHeight] = useState(300)
    const syncingRef = useRef(false)

    const conflicts = useMemo(
        () => chunks.flatMap((c, i) => (isUnresolvedConflict(c) ? [i] : [])),
        [chunks]
    )
    const totalConflicts = conflicts.length
    const mergeable = useMemo(() => magicMergeableChunks(chunks), [chunks])
    const canAutoResolve = useMemo(
        () =>
            chunks.some(
                (c) => c.type === 'non-conflicting' && !isChunkResolved(c)
            ),
        [chunks]
    )
    const nextFromCurrent = conflicts.findIndex((i) => i >= currentChunk)
    const conflictPosition =
        nextFromCurrent === -1 ? totalConflicts - 1 : nextFromCurrent

    const documents = useMemo(
        () => buildDisplayDocuments(oursText, baseText, theirsText, chunks),
        [oursText, baseText, theirsText, chunks]
    )
    const { ours, theirs } = documents

    const editorsReady =
        editorsMounted >= 3 &&
        leftRef.current?.getEditor() != null &&
        centerRef.current?.getEditor() != null &&
        rightRef.current?.getEditor() != null

    const leftEditor = editorsReady ? leftRef.current!.getEditor()! : null
    const centerEditor = editorsReady ? centerRef.current!.getEditor()! : null
    const rightEditor = editorsReady ? rightRef.current!.getEditor()! : null

    const {
        initialText,
        liveText,
        chunkMaps,
        flush,
        contentToSave,
        typedTextCan,
    } = useResultDocument({
        editor: centerEditor,
        chunks,
        documents,
        oursName,
        theirsName,
        onManualEdit,
        onEdited: onResultEdited,
        onUndo,
    })

    const chunkBaseRanges = useMemo<ChunkBaseRange[]>(
        () =>
            chunks.map((c) => ({
                start: c.baseStartLine + 1,
                end: c.baseEndLine,
            })),
        [chunks]
    )

    const inlineDecorations = useMemo(
        () =>
            computePaneInlineDecorations({
                ours,
                result: liveText,
                theirs,
                baseText,
                chunkMaps,
                chunkBaseRanges,
            }),
        [ours, liveText, theirs, baseText, chunkMaps, chunkBaseRanges]
    )

    const oursDecorations = useMemo(
        () => [
            ...buildPaneDecorations(chunks, chunkMaps, 'ours'),
            ...(inlineDecorations.ours as monaco.editor.IModelDeltaDecoration[]),
        ],
        [chunks, chunkMaps, inlineDecorations]
    )
    const resultDecorations = useMemo(
        () => [
            ...buildPaneDecorations(chunks, chunkMaps, 'result'),
            ...(inlineDecorations.result as monaco.editor.IModelDeltaDecoration[]),
        ],
        [chunks, chunkMaps, inlineDecorations]
    )
    const theirsDecorations = useMemo(
        () => [
            ...buildPaneDecorations(chunks, chunkMaps, 'theirs'),
            ...(inlineDecorations.theirs as monaco.editor.IModelDeltaDecoration[]),
        ],
        [chunks, chunkMaps, inlineDecorations]
    )

    // Imperative line-anchored scroll sync. The source pane's scroll
    // position is converted to a (line, fractional offset) anchor; that
    // anchor is mapped to each other pane's line space via `chunkMaps` and
    // the target pane's scrollTop is set accordingly. A flag prevents the
    // resulting scroll events on target panes from re-entering this sync
    // and creating a feedback loop.
    const editorOf = useCallback(
        (pane: Pane): monaco.editor.IStandaloneCodeEditor | null => {
            if (pane === 'ours') return leftEditor
            if (pane === 'result') return centerEditor
            return rightEditor
        },
        [leftEditor, centerEditor, rightEditor]
    )

    useEffect(() => {
        if (!editorsReady) return
        const panes: Pane[] = ['ours', 'result', 'theirs']

        const onScroll = (sourcePane: Pane) => {
            if (syncingRef.current) return
            const srcEditor = editorOf(sourcePane)
            if (!srcEditor) return
            syncingRef.current = true
            try {
                const lineHeight = srcEditor.getOption(
                    monaco.editor.EditorOption.lineHeight
                )
                const srcScroll = srcEditor.getScrollTop()
                const srcScrollLeft = srcEditor.getScrollLeft()
                const srcLineFloat = srcScroll / Math.max(lineHeight, 1)
                const srcLineInt = Math.max(1, Math.floor(srcLineFloat) + 1)
                const fraction = srcLineFloat - Math.floor(srcLineFloat)

                for (const target of panes) {
                    if (target === sourcePane) continue
                    const tgtEditor = editorOf(target)
                    if (!tgtEditor) continue
                    const tgtLine = mapLine(
                        sourcePane,
                        target,
                        srcLineInt,
                        chunkMaps
                    )
                    const tgtLineHeight = tgtEditor.getOption(
                        monaco.editor.EditorOption.lineHeight
                    )
                    const tgtScroll = Math.max(
                        0,
                        (tgtLine - 1 + fraction) * tgtLineHeight
                    )
                    tgtEditor.setScrollTop(
                        tgtScroll,
                        monaco.editor.ScrollType.Immediate
                    )
                    // Horizontal scroll has no line-mapping concept — mirror
                    // 1:1. Monaco clamps to each pane's own max scroll width,
                    // so shorter panes simply stop at their own end.
                    tgtEditor.setScrollLeft(
                        srcScrollLeft,
                        monaco.editor.ScrollType.Immediate
                    )
                }
            } finally {
                syncingRef.current = false
            }
        }

        const disposables = panes.map((p) =>
            editorOf(p)!.onDidScrollChange(() => onScroll(p))
        )
        return () => disposables.forEach((d) => d.dispose())
    }, [editorsReady, chunkMaps, editorOf])

    // Track pane container height for the gutter SVG sizing.
    useEffect(() => {
        if (!containerRef.current) return
        const el = containerRef.current
        const update = () => setPaneHeight(el.clientHeight || 300)
        update()
        const ro = new ResizeObserver(update)
        ro.observe(el)
        return () => ro.disconnect()
    }, [])

    const handleEditorMounted = useCallback(() => {
        setEditorsMounted((n) => n + 1)
    }, [])

    const jumpToChunk = (chunkIndex: number) => {
        const map = chunkMaps[chunkIndex]
        if (!map) return

        const oursLine = Math.max(1, map.ours.start)
        const resultLine = Math.max(1, map.result.start)
        const theirsLine = Math.max(1, map.theirs.start)
        const resultEndLine = Math.max(resultLine, map.result.end)

        leftRef.current?.getEditor()?.revealLineInCenter(oursLine)
        rightRef.current?.getEditor()?.revealLineInCenter(theirsLine)

        const centerEditor = centerRef.current?.getEditor()
        if (centerEditor) {
            centerEditor.setSelection({
                startLineNumber: resultLine,
                startColumn: 1,
                endLineNumber: resultEndLine,
                endColumn: 1,
            })
            centerEditor.revealLineInCenter(resultLine)
            centerEditor.focus()
        }
    }

    const navigateConflict = (direction: 1 | -1) => {
        const target =
            direction === 1
                ? conflicts.find((i) => i > currentChunk)
                : conflicts.findLast((i) => i < currentChunk)
        const chunkIndex = target ?? conflicts[conflictPosition]
        if (chunkIndex === undefined) return
        setCurrentChunk(chunkIndex)
        jumpToChunk(chunkIndex)
    }

    const jumpToCurrentConflict = () => {
        const chunkIndex = conflicts[conflictPosition]
        if (chunkIndex !== undefined) jumpToChunk(chunkIndex)
    }

    // Typed text must reach the host before any action that builds on it.
    const afterFlush =
        <A extends unknown[]>(action: (...args: A) => void) =>
        (...args: A) => {
            flush()
            action(...args)
        }
    const handleDecision = afterFlush(onChunkDecision)
    const handleTakeSide = afterFlush(onTakeSide)
    const handleUndo = afterFlush(onUndo)
    const handleRedo = afterFlush(onRedo)

    const handleSave = () => {
        const content = contentToSave()
        if (content !== null) onSave(content)
    }

    const commandsRef = useRef({ navigateConflict, handleSave })
    useEffect(() => {
        commandsRef.current = { navigateConflict, handleSave }
    })
    useEffect(() => {
        const onMessage = (e: MessageEvent) => {
            // The host's messages arrive relayed by our own webview frame.
            if (e.origin !== globalThis.origin) return
            const msg = e.data as HostToEditor
            const commands = commandsRef.current
            if (msg.type === 'navigate') {
                commands.navigateConflict(msg.direction)
            } else if (msg.type === 'save') commands.handleSave()
        }
        globalThis.addEventListener('message', onMessage)
        return () => globalThis.removeEventListener('message', onMessage)
    }, [])

    // Capture phase, so that this runs before Monaco's own undo: Monaco only
    // knows about text, while decisions are undone by the host.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!(e.metaKey || e.ctrlKey) || e.altKey) return
            const key = e.key.toLowerCase()
            const isUndo = key === 'z' && !e.shiftKey
            const isRedo = (key === 'z' && e.shiftKey) || key === 'y'
            if (!isUndo && !isRedo) return
            if (typedTextCan(isUndo ? 'undo' : 'redo')) return
            e.preventDefault()
            e.stopPropagation()
            flush()
            if (isUndo) onUndo()
            else onRedo()
        }
        globalThis.addEventListener('keydown', onKey, true)
        return () => globalThis.removeEventListener('keydown', onKey, true)
    }, [onUndo, onRedo, flush, typedTextCan])

    return (
        <div
            style={{
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                overflow: 'hidden',
            }}
        >
            <Toolbar
                fileName={fileName}
                currentConflict={conflictPosition + 1}
                totalConflicts={totalConflicts}
                canUndo={canUndo}
                canRedo={canRedo}
                canMagicResolve={mergeable.size > 0}
                canAutoResolve={canAutoResolve}
                onPrev={() => navigateConflict(-1)}
                onNext={() => navigateConflict(1)}
                onJumpToCurrent={jumpToCurrentConflict}
                onAutoResolve={afterFlush(onAutoResolve)}
                onMagicResolve={afterFlush(onMagicResolve)}
                onUndo={handleUndo}
                onRedo={handleRedo}
                onSave={handleSave}
                onNextFile={onNextFile}
            />

            <div
                style={{
                    display: 'flex',
                    fontSize: 11,
                    fontWeight: 600,
                    borderBottom: '1px solid var(--vscode-panel-border)',
                    flexShrink: 0,
                }}
            >
                <div
                    style={{
                        width: `calc(${PANE_WIDTH} + ${LINENO_WIDTH + BTN_COL_WIDTH}px)`,
                        ...paneTitleStyle,
                        color: 'var(--mp-ours)',
                        background: 'rgba(188,63,60,0.08)',
                    }}
                >
                    {oursName ? `Ours · ${oursName}` : 'Ours'}
                </div>
                <div style={{ width: CONN_WIDTH }} />
                <div
                    style={{
                        width: `calc(${PANE_WIDTH} + ${LINENO_WIDTH * 2 + WAND_WIDTH}px)`,
                        ...paneTitleStyle,
                        color: 'var(--mp-result)',
                        background: 'rgba(78,201,176,0.04)',
                        textAlign: 'center',
                    }}
                >
                    Result
                </div>
                <div style={{ width: CONN_WIDTH }} />
                <div
                    style={{
                        width: `calc(${PANE_WIDTH} + ${LINENO_WIDTH + BTN_COL_WIDTH}px)`,
                        ...paneTitleStyle,
                        color: 'var(--mp-theirs)',
                        background: 'rgba(60,100,188,0.08)',
                        textAlign: 'right',
                    }}
                >
                    {theirsName ? `Theirs · ${theirsName}` : 'Theirs'}
                </div>
            </div>

            <div
                ref={containerRef}
                style={{
                    display: 'flex',
                    flex: 1,
                    minHeight: 0,
                    overflow: 'hidden',
                    background: 'var(--vscode-editor-background)',
                }}
            >
                {/* 1. Ours code */}
                <div style={paneStyle(PANE_WIDTH)}>
                    <EditorPane
                        ref={leftRef}
                        value={ours}
                        language={language}
                        readOnly
                        decorations={oursDecorations}
                        onMount={handleEditorMounted}
                    />
                </div>

                {/* 2. Ours line numbers (right-aligned, abutting the buttons) */}
                <div style={fixedColStyle(LINENO_WIDTH)}>
                    <LineNumberStrip
                        editor={leftEditor}
                        width={LINENO_WIDTH}
                        height={paneHeight}
                        align="right"
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        pane="ours"
                    />
                </div>

                {/* 3. Ours decision buttons (×, ») */}
                <div style={fixedColStyle(BTN_COL_WIDTH, true)}>
                    <DecisionButtons
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        editor={leftEditor}
                        side="ours"
                        pane="ours"
                        width={BTN_COL_WIDTH}
                        height={paneHeight}
                        onDecision={handleDecision}
                        onTakeSide={handleTakeSide}
                    />
                </div>

                {/* 4. Left connector (ours ↔ result) */}
                <div style={fixedColStyle(CONN_WIDTH)}>
                    <GutterConnector
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        leftEditor={leftEditor}
                        rightEditor={centerEditor}
                        leftPane="ours"
                        rightPane="result"
                        width={CONN_WIDTH}
                        height={paneHeight}
                    />
                </div>

                {/* 5. Result line numbers (left side) */}
                <div style={fixedColStyle(LINENO_WIDTH)}>
                    <LineNumberStrip
                        editor={centerEditor}
                        width={LINENO_WIDTH}
                        height={paneHeight}
                        align="right"
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        pane="result"
                    />
                </div>

                {/* 5b. Magic-wand column: per-chunk auto-merge action */}
                <div style={fixedColStyle(WAND_WIDTH)}>
                    <MagicWandColumn
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        mergeable={mergeable}
                        editor={centerEditor}
                        width={WAND_WIDTH}
                        height={paneHeight}
                        onMagicChunk={afterFlush(onMagicResolveChunk)}
                    />
                </div>

                {/* 6. Result code */}
                <div style={paneStyle(PANE_WIDTH)}>
                    <EditorPane
                        ref={centerRef}
                        value={initialText}
                        language={language}
                        readOnly={false}
                        showScrollbar
                        decorations={resultDecorations}
                        onMount={handleEditorMounted}
                    />
                </div>

                {/* 7. Result line numbers (right side) */}
                <div style={fixedColStyle(LINENO_WIDTH)}>
                    <LineNumberStrip
                        editor={centerEditor}
                        width={LINENO_WIDTH}
                        height={paneHeight}
                        align="left"
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        pane="result"
                    />
                </div>

                {/* 8. Right connector (result ↔ theirs) */}
                <div style={fixedColStyle(CONN_WIDTH)}>
                    <GutterConnector
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        leftEditor={centerEditor}
                        rightEditor={rightEditor}
                        leftPane="result"
                        rightPane="theirs"
                        width={CONN_WIDTH}
                        height={paneHeight}
                    />
                </div>

                {/* 9. Theirs decision buttons («, ×) */}
                <div style={fixedColStyle(BTN_COL_WIDTH, true)}>
                    <DecisionButtons
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        editor={rightEditor}
                        side="theirs"
                        pane="theirs"
                        width={BTN_COL_WIDTH}
                        height={paneHeight}
                        onDecision={handleDecision}
                        onTakeSide={handleTakeSide}
                    />
                </div>

                {/* 10. Theirs line numbers (left-aligned, abutting the buttons) */}
                <div style={fixedColStyle(LINENO_WIDTH)}>
                    <LineNumberStrip
                        editor={rightEditor}
                        width={LINENO_WIDTH}
                        height={paneHeight}
                        align="left"
                        chunks={chunks}
                        chunkMaps={chunkMaps}
                        pane="theirs"
                    />
                </div>

                {/* 11. Theirs code */}
                <div style={paneStyle(PANE_WIDTH)}>
                    <EditorPane
                        ref={rightRef}
                        value={theirs}
                        language={language}
                        readOnly
                        decorations={theirsDecorations}
                        onMount={handleEditorMounted}
                    />
                </div>
            </div>
        </div>
    )
}

const paneTitleStyle = {
    padding: '3px 8px',
    boxSizing: 'border-box',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flexShrink: 0,
} as const

function paneStyle(width: string) {
    return {
        width,
        height: '100%',
        overflow: 'hidden',
        flexShrink: 0,
        position: 'relative' as const,
    }
}

function fixedColStyle(width: number, withBorders = false) {
    return {
        width,
        flexShrink: 0,
        flexGrow: 0,
        position: 'relative' as const,
        overflow: 'hidden',
        ...(withBorders
            ? {
                  borderLeft: '1px solid var(--vscode-panel-border)',
                  borderRight: '1px solid var(--vscode-panel-border)',
              }
            : {}),
    }
}
