import { createRoot } from 'react-dom/client'
import { App, ErrorBoundary } from './App'
import { followEditorTheme } from './editorTheme'
import { registerLanguages } from './languages'
import './setupMonacoKeybindings'
import './setupMonacoWorkers' // must be first — sets window.MonacoEnvironment before monaco loads

registerLanguages()
followEditorTheme()

const root = createRoot(document.getElementById('root')!)
root.render(
    <ErrorBoundary>
        <App />
    </ErrorBoundary>
)
