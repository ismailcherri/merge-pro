import { describe, expect, it } from 'vitest'
import type { ConflictChunk } from '../../../src/protocol'
import type { LineRange } from '../../../webview/editor/buildDisplayDocuments'
import {
    shiftRanges,
    withConflictMarkers,
} from '../../../webview/editor/resultRanges'

const change = (
    [startLineNumber, startColumn, endLineNumber, endColumn]: number[],
    text: string
) => ({
    range: { startLineNumber, startColumn, endLineNumber, endColumn },
    text,
})

describe('shiftRanges', () => {
    const chunk: LineRange[] = [{ start: 3, end: 5 }]

    it.each([
        ['typing inside', [4, 2, 4, 2], 'x', { start: 3, end: 5 }, true],
        ['Enter inside', [4, 2, 4, 2], '\n', { start: 3, end: 6 }, true],
        ['Enter above', [1, 2, 1, 2], '\n', { start: 4, end: 6 }, false],
        ['typing below', [6, 1, 6, 1], 'x\n', { start: 3, end: 5 }, false],
        ['paste lines above', [3, 1, 3, 1], 'x\n', { start: 4, end: 6 }, false],
        ['delete all lines', [3, 1, 6, 1], '', { start: 3, end: 2 }, true],
        ['delete across top', [2, 1, 4, 1], '', { start: 2, end: 3 }, true],
        ['join with above', [2, 3, 3, 1], '', { start: 2, end: 4 }, true],
    ] as const)('%s', (_name, range, text, expected, isTouched) => {
        const out = shiftRanges(chunk, change([...range], text))
        expect(out.ranges).toEqual([expected])
        expect(out.touched).toEqual(isTouched ? [0] : [])
    })

    it('moves an empty range without claiming neighbouring edits', () => {
        const empty: LineRange[] = [{ start: 3, end: 2 }]
        expect(shiftRanges(empty, change([2, 1, 2, 1], 'a\n'))).toEqual({
            ranges: [{ start: 4, end: 3 }],
            touched: [],
        })
        expect(shiftRanges(empty, change([3, 1, 3, 1], 'a')).ranges).toEqual(
            empty
        )
    })
})

describe('withConflictMarkers', () => {
    const chunk = (ours: string, theirs: string): ConflictChunk => ({
        type: 'conflict',
        oursLines: [ours],
        baseLines: ['b'],
        theirsLines: [theirs],
        baseStartLine: 0,
        baseEndLine: 1,
    })
    const block = (o: string, t: string) =>
        `<<<<<<< main\n${o}\n=======\n${t}\n>>>>>>> feature/x`

    it('writes both sides of every listed chunk and keeps the rest', () => {
        const chunks = [chunk('o1', 't1'), chunk('o2', 't2'), chunk('o3', 't3')]
        const ranges = [
            { start: 1, end: 1 },
            { start: 2, end: 1 },
            { start: 3, end: 3 },
        ]
        expect(
            withConflictMarkers('b\nmid\nb\ntail\n', chunks, ranges, [0, 1], {
                ours: 'main',
                theirs: 'feature/x',
            })
        ).toBe(`${block('o1', 't1')}\n${block('o2', 't2')}\nmid\nb\ntail\n`)
    })
})
