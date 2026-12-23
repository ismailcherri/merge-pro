import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConflictChunk, HostToEditor } from '../../../src/protocol'
import { ThreePaneEditor } from '../../../webview/editor/ThreePaneEditor'

function conflictAt(line: number): ConflictChunk {
    return {
        type: 'conflict',
        oursLines: [`ours${line}`],
        baseLines: [`base${line}`],
        theirsLines: [`theirs${line}`],
        baseStartLine: line,
        baseEndLine: line + 1,
    }
}

function send(data: HostToEditor, origin = window.origin) {
    act(() => {
        window.dispatchEvent(new MessageEvent('message', { data, origin }))
    })
}

function renderEditor() {
    const handlers = {
        onChunkDecision: vi.fn(),
        onTakeSide: vi.fn(),
        onNextFile: vi.fn(),
        onManualEdit: vi.fn(),
        onResultEdited: vi.fn(),
        onAutoResolve: vi.fn(),
        onMagicResolve: vi.fn(),
        onMagicResolveChunk: vi.fn(),
        onUndo: vi.fn(),
        onRedo: vi.fn(),
        onSave: vi.fn(),
    }
    render(
        <ThreePaneEditor
            oursText={'top\nours1\nmid\nours3\n'}
            baseText={'top\nbase1\nmid\nbase3\n'}
            theirsText={'top\ntheirs1\nmid\ntheirs3\n'}
            chunks={[conflictAt(1), conflictAt(3)]}
            fileName="notes.txt"
            language="plaintext"
            canUndo={false}
            canRedo={false}
            {...handlers}
        />
    )
    return handlers
}

const position = () => screen.getByTitle('Jump to current conflict').textContent

beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
    }))
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        }
    )
})
afterEach(() => {
    vi.unstubAllGlobals()
})

describe('ThreePaneEditor host messages', () => {
    it('moves between conflicts', () => {
        renderEditor()
        // Nothing is current until the first jump.
        send({ type: 'navigate', direction: 1 })
        expect(position()).toContain('1 / 2')
        send({ type: 'navigate', direction: 1 })
        expect(position()).toContain('2 / 2')
        send({ type: 'navigate', direction: -1 })
        expect(position()).toContain('1 / 2')
    })

    it('saves on request, with markers for open conflicts', () => {
        const { onSave } = renderEditor()
        send({ type: 'save' })
        expect(onSave).toHaveBeenCalledTimes(1)
        expect(onSave.mock.calls[0][0]).toContain(
            '<<<<<<< Ours\nours1\n=======\ntheirs1\n>>>>>>> Theirs\n'
        )
    })

    it('forwards taking a whole side', () => {
        const { onTakeSide } = renderEditor()
        const [title] = screen.getAllByText(/^Use only this side/)
        fireEvent.click(title.parentElement!)
        expect(onTakeSide).toHaveBeenCalledWith(0, 'ours')
    })

    it('ignores messages from other origins', () => {
        renderEditor()
        send({ type: 'navigate', direction: 1 })
        send({ type: 'navigate', direction: 1 }, 'https://example.com')
        expect(position()).toContain('1 / 2')
    })
})
