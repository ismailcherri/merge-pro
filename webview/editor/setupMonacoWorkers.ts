/// <reference types="vite/client" />

// Import the Monaco worker as an inline blob worker so it works inside the VS Code
// webview's special URL scheme (vscode-resource://). The CSP must include
// `worker-src blob:` for it to be created.
import EditorWorker from 'monaco-editor/editor/editor.worker?worker&inline'

// This must run before any monaco-editor import so Monaco picks up the
// environment when it lazily creates workers for the first model.
globalThis.MonacoEnvironment = {
    getWorker(): Worker {
        return new EditorWorker()
    },
}
