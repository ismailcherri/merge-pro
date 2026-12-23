// The full 'monaco-editor' entry also bundles the TypeScript, CSS, HTML and JSON
// language services (about 9 MB of workers), which a merge view never uses.
import 'monaco-editor/features/register.all'
import 'monaco-editor/languages/definitions/register.all'

export * from 'monaco-editor/editor/editor.api'
