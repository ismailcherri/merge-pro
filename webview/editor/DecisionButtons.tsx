import * as monaco from 'monaco-editor'
import { useEffect, useMemo, useRef } from 'react'
import {
    isChunkResolved,
    singleChangedSide,
    type ConflictChunk,
    type SideDecision,
} from '../../src/protocol'
import type { ChunkLineMap } from './buildDisplayDocuments'
import type { Pane } from './lineMapping'

interface Props {
    chunks: ConflictChunk[]
    chunkMaps: ChunkLineMap[]
    /** Editor whose scroll position drives Y placement (the code pane this column is attached to). */
    editor: monaco.editor.IStandaloneCodeEditor | null
    /** Which side this column controls. */
    side: 'ours' | 'theirs'
    /** Which Monaco line range to use for vertical placement. */
    pane: Pane
    width: number
    height: number
    onDecision?: (
        chunkIndex: number,
        side: 'ours' | 'theirs',
        decision: SideDecision
    ) => void
    onTakeSide?: (chunkIndex: number, side: 'ours' | 'theirs') => void
}

const BTN_W = 18
const BTN_H = 16
const BTN_GAP = 2
const BTN_TOP_PAD = 2

// Mirror GutterConnector's fill palette so the chunk band visually continues
// from the connector strip through this column.
const FILL_CONFLICT = 'rgba(188,63,60,0.22)'
const FILL_NONCONFLICT = 'rgba(98,178,98,0.18)'
const FILL_RESOLVED = 'rgba(78,201,176,0.18)'
const FILL_PARTIAL = 'rgba(188,63,60,0.12)'
const MIN_TIP_HEIGHT = 2

export interface ChunkVisual {
    chunkIndex: number
    isConflict: boolean
    isResolved: boolean
    isPartial: boolean
}

export function fillForVisual(v: ChunkVisual): string {
    if (v.isResolved) return FILL_RESOLVED
    if (v.isPartial) return FILL_PARTIAL
    if (v.isConflict) return FILL_CONFLICT
    return FILL_NONCONFLICT
}

export function showBand(band: SVGRectElement, top: number, bot: number): void {
    band.style.display = ''
    band.setAttribute('y', String(top))
    band.setAttribute('height', String(Math.max(0, bot - top)))
}

export function hideBand(band: SVGRectElement): void {
    band.style.display = 'none'
}

export function showButtons(
    grp: SVGGElement,
    top: number,
    bot: number,
    width: number,
    buttonCount = 2
): void {
    grp.style.display = ''
    const groupW = BTN_W * buttonCount + BTN_GAP * (buttonCount - 1)
    const btnX = (width - groupW) / 2
    // Pin to the top of the chunk so multi-line chunks anchor the controls
    // where the change starts. Clamp so the buttons don't fall off the bottom
    // for very short ranges (e.g. zero-line insertions).
    const btnY = Math.min(top + BTN_TOP_PAD, Math.max(top, bot - BTN_H))
    grp.setAttribute('transform', `translate(${btnX}, ${btnY})`)
}

export function hideButtons(grp: SVGGElement): void {
    grp.style.display = 'none'
}

/** Taking a whole side only makes sense when both sides changed. */
function buttonCount(chunk: ConflictChunk): number {
    return chunk.type === 'conflict' ? 3 : 2
}

interface GlyphButtonProps {
    slot: number
    glyph: string
    title: string
    dimmed?: boolean
    onClick: () => void
}

function GlyphButton({
    slot,
    glyph,
    title,
    dimmed,
    onClick,
}: Readonly<GlyphButtonProps>) {
    return (
        <g
            transform={`translate(${slot * (BTN_W + BTN_GAP)}, 0)`}
            style={{ cursor: 'pointer', opacity: dimmed ? 0.35 : 1 }}
            onClick={onClick}
        >
            <title>{title}</title>
            <rect width={BTN_W} height={BTN_H} rx={3} fill="transparent" />
            <text
                x={BTN_W / 2}
                y={BTN_H * 0.72}
                textAnchor="middle"
                fontSize={11}
                fontFamily="'SF Mono', Consolas, monospace"
                fontWeight="bold"
                fill="var(--vscode-foreground)"
                style={{ userSelect: 'none', pointerEvents: 'none' }}
            >
                {glyph}
            </text>
        </g>
    )
}

export function DecisionButtons({
    chunks,
    chunkMaps,
    editor,
    side,
    pane,
    width,
    height,
    onDecision,
    onTakeSide,
}: Readonly<Props>) {
    const groupRefs = useRef<(SVGGElement | null)[]>([])
    const bandRefs = useRef<(SVGRectElement | null)[]>([])
    const rafRef = useRef<number | null>(null)

    const visuals: ChunkVisual[] = useMemo(
        () =>
            chunks.map((c, i) => {
                const resolved = isChunkResolved(c)
                const anyDecision =
                    c.oursDecision !== undefined ||
                    c.theirsDecision !== undefined
                return {
                    chunkIndex: i,
                    isConflict: c.type === 'conflict' && !resolved,
                    isResolved: resolved,
                    isPartial: !resolved && anyDecision,
                }
            }),
        [chunks]
    )

    useEffect(() => {
        if (!editor) return

        const update = () => {
            rafRef.current = null
            const scroll = editor.getScrollTop()

            for (let i = 0; i < chunks.length; i++) {
                const map = chunkMaps[i]
                const grp = groupRefs.current[i]
                const band = bandRefs.current[i]
                if (!map) continue

                const range = map[pane]
                let top = editor.getTopForLineNumber(range.start) - scroll
                let bot = editor.getTopForLineNumber(range.end + 1) - scroll
                // Empty range (insertion on the other side): splay so the
                // band remains a visible thin strip, matching the connector.
                if (bot - top < MIN_TIP_HEIGHT) {
                    const half = MIN_TIP_HEIGHT / 2
                    top -= half
                    bot += half
                }

                const onScreen = bot >= 0 && top <= height
                if (band) {
                    if (onScreen) showBand(band, top, bot)
                    else hideBand(band)
                }
                if (grp) {
                    if (onScreen) {
                        showButtons(
                            grp,
                            top,
                            bot,
                            width,
                            buttonCount(chunks[i])
                        )
                    } else hideButtons(grp)
                }
            }
        }

        const schedule = () => {
            if (rafRef.current != null) return
            rafRef.current = requestAnimationFrame(update)
        }

        schedule()
        const ds = editor.onDidScrollChange(schedule)
        const dc = editor.onDidContentSizeChange(schedule)
        const dl = editor.onDidLayoutChange(schedule)

        return () => {
            if (rafRef.current != null) {
                cancelAnimationFrame(rafRef.current)
                rafRef.current = null
            }
            ds.dispose()
            dc.dispose()
            dl.dispose()
        }
    }, [chunks, chunkMaps, editor, pane, height, width])

    const acceptArrow = side === 'ours' ? '»' : '«'

    return (
        <svg
            width={width}
            height={height}
            style={{ display: 'block', width: '100%', height: '100%' }}
        >
            {visuals.map((v) => {
                const fill = fillForVisual(v)
                const chunk = chunks[v.chunkIndex]
                const sideDecision =
                    side === 'ours' ? chunk.oursDecision : chunk.theirsDecision
                const single = singleChangedSide(chunk)
                const sideHasChange = single === null || single === side
                const showButtons = !v.isResolved && sideHasChange
                // Discard on the outer edge, whole-side on the inner edge.
                // Ours column:  [x][»][✓]   Theirs column: [✓][«][x]
                const count = buttonCount(chunk)
                const slot = (fromOutside: number) =>
                    side === 'ours' ? fromOutside : count - 1 - fromOutside

                return (
                    <g key={`btn-${v.chunkIndex}`}>
                        <rect
                            ref={(el) => {
                                bandRefs.current[v.chunkIndex] = el
                            }}
                            x={0}
                            y={0}
                            width={width}
                            height={0}
                            fill={fill}
                            style={{ display: 'none' }}
                        />
                        {showButtons && (
                            <g
                                ref={(el) => {
                                    groupRefs.current[v.chunkIndex] = el
                                }}
                                style={{ display: 'none' }}
                            >
                                <GlyphButton
                                    slot={slot(0)}
                                    glyph="x"
                                    title="Discard this side's change"
                                    dimmed={sideDecision === 'accept'}
                                    onClick={() =>
                                        onDecision?.(
                                            v.chunkIndex,
                                            side,
                                            'discard'
                                        )
                                    }
                                />
                                <GlyphButton
                                    slot={slot(1)}
                                    glyph={acceptArrow}
                                    title="Accept this side's change"
                                    dimmed={sideDecision === 'discard'}
                                    onClick={() =>
                                        onDecision?.(
                                            v.chunkIndex,
                                            side,
                                            'accept'
                                        )
                                    }
                                />
                                {count === 3 && (
                                    <GlyphButton
                                        slot={slot(2)}
                                        glyph="✓"
                                        title="Use only this side and discard the other"
                                        onClick={() =>
                                            onTakeSide?.(v.chunkIndex, side)
                                        }
                                    />
                                )}
                            </g>
                        )}
                    </g>
                )
            })}
        </svg>
    )
}
