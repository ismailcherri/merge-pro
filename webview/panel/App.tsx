import { useEffect, useState } from 'react'
import type { WebviewSessionState } from '../../src/protocol'
import { BatchActionsBar } from './BatchActionsBar'
import { FileList } from './FileList'
import { isFileResolved } from './fileStatus'
import { SessionHeader } from './SessionHeader'
import vscode from './vscode'

export function App() {
    const [state, setState] = useState<WebviewSessionState>({ files: [] })

    useEffect(() => {
        const handler = (e: MessageEvent) => {
            // The host's messages arrive relayed by our own webview frame.
            if (e.origin !== globalThis.origin) return
            const msg = e.data as { type?: string; state?: WebviewSessionState }
            if (
                msg.type === 'stateUpdate' &&
                msg.state != null &&
                Array.isArray(msg.state.files)
            ) {
                setState(msg.state)
            }
        }
        window.addEventListener('message', handler)
        vscode.postMessage({ type: 'ready' })
        return () => window.removeEventListener('message', handler)
    }, [])

    const resolved = state.files.filter(isFileResolved).length
    const total = state.files.length

    const handleResolve = (uri: string) =>
        vscode.postMessage({ type: 'openEditor', uri })
    const handleBatchAccept = (uri: string, side: 'ours' | 'theirs') =>
        vscode.postMessage({ type: 'batchAccept', uri, side })
    const handleAutoResolve = (uri: string) =>
        vscode.postMessage({ type: 'autoResolve', uri })

    return (
        <div
            style={{
                fontFamily: 'var(--vscode-font-family)',
                fontSize: 'var(--vscode-font-size)',
                color: 'var(--vscode-foreground)',
            }}
        >
            <SessionHeader total={total} resolved={resolved} />
            <BatchActionsBar
                activeUri={state.activeEditorUri}
                onBatchAccept={handleBatchAccept}
                onAutoResolve={handleAutoResolve}
            />
            <FileList
                files={state.files}
                onResolve={handleResolve}
                activeUri={state.activeEditorUri}
            />
        </div>
    )
}
