import { createRoot } from 'react-dom/client'
import { App, ErrorBoundary } from './App'
import { followEditorTheme } from './editorTheme'
import './setupMonacoKeybindings'
import './setupMonacoWorkers' // must be first — sets window.MonacoEnvironment before monaco loads

followEditorTheme()

const root = createRoot(document.getElementById('root')!)
root.render(
    <ErrorBoundary>
        <App />
    </ErrorBoundary>
)
