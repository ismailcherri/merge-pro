import type { CSSProperties } from 'react'

interface Props {
    fileName: string
    currentConflict: number
    totalConflicts: number
    canUndo: boolean
    canRedo: boolean
    canMagicResolve: boolean
    canAutoResolve: boolean
    onPrev: () => void
    onNext: () => void
    onJumpToCurrent: () => void
    onAutoResolve: () => void
    onMagicResolve: () => void
    onUndo: () => void
    onRedo: () => void
    onSave: () => void
    onNextFile: () => void
}

const btn: CSSProperties = {
    fontSize: 11,
    padding: '3px 10px',
    cursor: 'pointer',
    borderRadius: 3,
    background: 'var(--vscode-button-secondaryBackground)',
    color: 'var(--vscode-button-secondaryForeground)',
    border: '1px solid var(--vscode-button-border, transparent)',
}

export function Toolbar({
    fileName,
    currentConflict,
    totalConflicts,
    canUndo,
    canRedo,
    canMagicResolve,
    canAutoResolve,
    onPrev,
    onNext,
    onJumpToCurrent,
    onAutoResolve,
    onMagicResolve,
    onUndo,
    onRedo,
    onSave,
    onNextFile,
}: Readonly<Props>) {
    const disabledBtn = (disabled: boolean): CSSProperties => ({
        ...btn,
        opacity: disabled ? 0.4 : 1,
        cursor: disabled ? 'default' : 'pointer',
    })
    return (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 10px',
                background: 'var(--vscode-editorGroupHeader-tabsBackground)',
                borderBottom: '1px solid var(--vscode-panel-border)',
                flexShrink: 0,
            }}
        >
            <div
                style={{
                    flex: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 11,
                    opacity: 0.7,
                }}
            >
                {fileName}
            </div>
            <button style={btn} onClick={onPrev}>
                ▲ Prev
            </button>
            {totalConflicts === 0 ? (
                <span
                    style={{
                        fontSize: 11,
                        minWidth: 70,
                        textAlign: 'center',
                    }}
                >
                    No conflicts
                </span>
            ) : (
                <button
                    onClick={onJumpToCurrent}
                    title="Jump to current conflict"
                    style={{
                        ...btn,
                        background: 'transparent',
                        border: '1px solid transparent',
                        color: 'var(--vscode-problemsWarningIcon-foreground)',
                        minWidth: 70,
                        textAlign: 'center',
                    }}
                >
                    Conflict {currentConflict} / {totalConflicts}
                </button>
            )}
            <button style={btn} onClick={onNext}>
                Next ▼
            </button>
            <div
                style={{
                    width: 1,
                    height: 14,
                    background: 'var(--vscode-panel-border)',
                }}
            />
            <button
                style={disabledBtn(!canUndo)}
                onClick={onUndo}
                disabled={!canUndo}
                title="Undo (⌘Z / Ctrl+Z)"
            >
                ↶ Undo
            </button>
            <button
                style={disabledBtn(!canRedo)}
                onClick={onRedo}
                disabled={!canRedo}
                title="Redo (⇧⌘Z / Ctrl+Y)"
            >
                ↷ Redo
            </button>
            <button
                style={disabledBtn(!canMagicResolve)}
                onClick={onMagicResolve}
                disabled={!canMagicResolve}
                title={
                    canMagicResolve
                        ? 'Combine conflicts where each side changed different lines'
                        : 'No open conflict can be combined automatically. Choose a side for each one.'
                }
            >
                ✨ Magic
            </button>
            <button
                style={disabledBtn(!canAutoResolve)}
                onClick={onAutoResolve}
                disabled={!canAutoResolve}
                title={
                    canAutoResolve
                        ? 'Accept every change that only one side made'
                        : 'No one-sided changes left to accept'
                }
            >
                ✦ Auto-Resolve
            </button>
            <button
                style={{
                    ...btn,
                    background: 'var(--vscode-button-background)',
                    color: 'var(--vscode-button-foreground)',
                }}
                onClick={onSave}
                title="Save and stage (⌘S / Ctrl+S)"
            >
                ✓ Save
            </button>
            <button
                style={btn}
                onClick={onNextFile}
                title="Open the next conflicted file"
            >
                Next File ▸
            </button>
        </div>
    )
}
