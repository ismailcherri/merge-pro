import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import * as vscode from 'vscode'
import {
    isUnresolvedConflict,
    type EditorToHost,
    type HostToEditor,
} from '../protocol'
import type { GitService } from '../services/GitService'
import type { MergeSessionManager } from '../services/MergeSessionManager'
import type {
    ConflictProblem,
    ConflictTexts,
    FileConflictState,
} from '../types'
import {
    assertSafeToWrite,
    encodeText,
    workingTreeUsesCrlf,
} from '../utils/textFile'

interface OpenEditor {
    panel: vscode.WebviewPanel
    /** Last state seen; kept for saving after the file leaves the session. */
    file: FileConflictState
    ready: boolean
    dirty: boolean
    typedInResult: boolean
    /** Texts and chunk array last posted, to skip redundant updates. */
    sentTexts?: ConflictTexts
    sentChunks?: FileConflictState['chunks']
}

export class MergeEditorProvider implements vscode.Disposable {
    private readonly editors = new Map<string, OpenEditor>()
    private activeUri: string | undefined
    private readonly _onDidChangeActiveEditor = new vscode.EventEmitter<
        string | undefined
    >()
    readonly onDidChangeActiveEditor = this._onDidChangeActiveEditor.event
    private readonly disposables: vscode.Disposable[] = [
        this._onDidChangeActiveEditor,
    ]

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly git: GitService,
        private readonly session: MergeSessionManager
    ) {
        this.disposables.push(
            session.onDidSessionUpdate(() => this.syncOpenEditors())
        )
    }

    async openEditor(uri: vscode.Uri): Promise<void> {
        const existing = this.editors.get(uri.toString())
        if (existing) {
            existing.panel.reveal()
            return
        }

        let file = this.session.getFile(uri)
        if (!file) {
            await this.session.refreshAll()
            file = this.session.getFile(uri)
        }
        if (!file) {
            vscode.window.showInformationMessage(
                `MergePro: ${vscode.workspace.asRelativePath(uri)} has no merge conflicts.`
            )
            return
        }
        if (file.problem) {
            await this.handleProblem(file, file.problem)
            return
        }
        this.createPanel(uri, file)
    }

    navigate(direction: 1 | -1): void {
        this.postToActive({ type: 'navigate', direction })
    }

    /** The Result text lives in the webview, so ask it to send the content. */
    save(): void {
        this.postToActive({ type: 'save' })
    }

    async openNextFile(): Promise<void> {
        const current = this.activeUri && this.editors.get(this.activeUri)
        if (current) await this.openFileAfter(current.file.uri)
    }

    private async openFileAfter(uri: vscode.Uri): Promise<void> {
        const next = this.session.nextFile(uri)
        if (next) await this.openEditor(next.uri)
        else {
            vscode.window.showInformationMessage(
                'MergePro: No other conflicted files.'
            )
        }
    }

    private postToActive(msg: HostToEditor): void {
        const editor = this.activeUri && this.editors.get(this.activeUri)
        if (editor) this.post(editor, msg)
    }

    private async handleProblem(
        file: FileConflictState,
        problem: ConflictProblem
    ): Promise<void> {
        if (problem.kind === 'deleted') {
            await this.resolveDeletion(file, problem.message)
            return
        }
        const choice = await vscode.window.showWarningMessage(
            `MergePro can't merge ${file.fileName} because ${problem.message}. Resolve it with Git or another tool.`,
            'Open File'
        )
        if (choice === 'Open File') {
            await vscode.commands.executeCommand('vscode.open', file.uri)
        }
    }

    private async resolveDeletion(
        file: FileConflictState,
        message: string
    ): Promise<void> {
        const hasContent = file.source.ours ?? file.source.theirs
        const actions = hasContent
            ? ['Keep File', 'Delete File']
            : ['Delete File']
        const choice = await vscode.window.showWarningMessage(
            `Keep or delete ${file.fileName}?`,
            {
                modal: true,
                detail: `${message} Your choice is staged right away.`,
            },
            ...actions
        )
        try {
            if (choice === 'Keep File') await this.git.stageFile(file.uri)
            else if (choice === 'Delete File') {
                await this.git.removeFile(file.uri)
            } else return
            await this.session.refreshAll()
        } catch (err) {
            vscode.window.showErrorMessage(
                `MergePro: Failed to resolve ${file.fileName} — ${String(err)}`
            )
        }
    }

    private createPanel(uri: vscode.Uri, file: FileConflictState): void {
        const key = uri.toString()
        const panel = vscode.window.createWebviewPanel(
            'mergePro.editor',
            `MergePro: ${file.fileName}`,
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(this.extensionUri, 'out', 'webview'),
                ],
                retainContextWhenHidden: true,
            }
        )
        const editor: OpenEditor = {
            panel,
            file,
            ready: false,
            dirty: false,
            typedInResult: false,
        }
        this.editors.set(key, editor)
        this.setActive(key)

        const panelDisposables: vscode.Disposable[] = []

        panel.onDidChangeViewState(
            () => {
                if (panel.active) {
                    this.setActive(key)
                } else if (this.activeUri === key) {
                    this.setActive(undefined)
                }
            },
            null,
            panelDisposables
        )

        panel.onDidDispose(
            () => {
                this.editors.delete(key)
                if (this.activeUri === key) {
                    this.setActive(undefined)
                }
                if (editor.dirty) void this.warnUnsaved(uri, editor)
                panelDisposables.forEach((d) => {
                    d.dispose()
                })
            },
            null,
            panelDisposables
        )

        // Wait for webview to signal ready, then send init data
        panel.webview.onDidReceiveMessage(
            (msg: EditorToHost) => this.handleEditorMessage(msg, editor, uri),
            null,
            panelDisposables
        )

        panel.webview.html = this.getHtml(panel.webview)
    }

    private async handleEditorMessage(
        msg: EditorToHost,
        editor: OpenEditor,
        uri: vscode.Uri
    ): Promise<void> {
        if (msg.type === 'ready') {
            editor.ready = true
            this.sendInit(editor, uri)
            return
        }
        if (msg.type === 'saveFile') {
            await this.handleSaveFile(msg.content, editor, uri)
            return
        }
        if (msg.type === 'nextFile') {
            await this.openFileAfter(uri)
            return
        }
        editor.dirty = true
        if (msg.type === 'resultEdited') {
            editor.typedInResult = true
            return
        }
        // The session's update event posts the new chunks back.
        this.applySessionMutation(msg, uri)
    }

    private applySessionMutation(msg: EditorToHost, uri: vscode.Uri): void {
        switch (msg.type) {
            case 'chunkDecision':
                this.session.setChunkDecision(
                    uri,
                    msg.chunkIndex,
                    msg.side,
                    msg.decision
                )
                break
            case 'takeSide':
                this.session.takeSide(uri, msg.chunkIndex, msg.side)
                break
            case 'chunkResolvedManual':
                this.session.setChunkManual(uri, msg.chunkIndex, msg.lines)
                break
            case 'autoResolve':
                this.session.autoResolveNonConflicting(uri)
                break
            case 'magicResolve':
                this.session.magicResolve(uri)
                break
            case 'magicResolveChunk':
                this.session.magicResolveChunk(uri, msg.chunkIndex)
                break
            case 'undo':
                this.session.undo(uri)
                break
            case 'redo':
                this.session.redo(uri)
                break
        }
    }

    private async handleSaveFile(
        content: string,
        editor: OpenEditor,
        uri: vscode.Uri
    ): Promise<void> {
        try {
            const file = this.session.getFile(uri)
            if (!file && !(await this.confirmSaveNoLongerConflicted(uri))) {
                return
            }
            const unresolved =
                file?.chunks.filter(isUnresolvedConflict).length ?? 0
            if (
                unresolved > 0 &&
                !(await this.confirmSaveUnresolved(uri, unresolved))
            ) {
                return
            }
            await this.writeResult(uri, content, file ?? editor.file)
            editor.dirty = false
            editor.typedInResult = false
            if (file && unresolved === 0 && (await this.stageResolved(uri))) {
                editor.panel.dispose()
            }
        } catch (err) {
            vscode.window.showErrorMessage(
                `MergePro: Failed to save — ${String(err)}`
            )
        }
    }

    private async writeResult(
        uri: vscode.Uri,
        content: string,
        file: FileConflictState
    ): Promise<void> {
        await assertSafeToWrite(uri.fsPath, file.source.repoRoot)
        const usesCrlf =
            (await workingTreeUsesCrlf(uri.fsPath)) ?? file.texts.usesCrlf
        await vscode.workspace.fs.writeFile(
            uri,
            encodeText(content, { hasBom: file.texts.hasBom, usesCrlf })
        )
    }

    private async confirmSaveNoLongerConflicted(
        uri: vscode.Uri
    ): Promise<boolean> {
        const fileName = vscode.workspace.asRelativePath(uri)
        const choice = await vscode.window.showWarningMessage(
            `${fileName} is no longer in conflict.`,
            {
                modal: true,
                detail: 'It was resolved, or the merge ended, outside this editor. Saving replaces the current file with this result and does not stage it.',
            },
            'Overwrite'
        )
        return choice === 'Overwrite'
    }

    private async confirmSaveUnresolved(
        uri: vscode.Uri,
        n: number
    ): Promise<boolean> {
        const fileName = vscode.workspace.asRelativePath(uri)
        const choice = await vscode.window.showWarningMessage(
            `${fileName} still has ${n} unresolved conflict${n === 1 ? '' : 's'}.`,
            {
                modal: true,
                detail: 'Saving now will write the conflict markers to disk and the file will NOT be staged. Resolve all conflicts before saving.',
            },
            'Save Anyway'
        )
        return choice === 'Save Anyway'
    }

    private async stageResolved(uri: vscode.Uri): Promise<boolean> {
        // Stage the file so VS Code's Source Control panel moves it out of
        // "Merge Changes" — equivalent to `git add <path>`. Only called once
        // every conflict is resolved; staging a half-resolved file would be
        // wrong.
        const fileName = vscode.workspace.asRelativePath(uri)
        try {
            await this.git.stageFile(uri)
        } catch (stageErr) {
            vscode.window.showWarningMessage(
                `MergePro: Saved ${fileName}, but failed to stage — ${String(stageErr)}`
            )
            return false
        }
        void this.announceResolved(uri, fileName)
        return true
    }

    private async announceResolved(
        uri: vscode.Uri,
        fileName: string
    ): Promise<void> {
        const actions = this.session.nextFile(uri) ? ['Next File'] : []
        const choice = await vscode.window.showInformationMessage(
            `MergePro: Resolved ${fileName}`,
            ...actions
        )
        if (choice === 'Next File') await this.openFileAfter(uri)
    }

    private setActive(uri: string | undefined): void {
        if (this.activeUri === uri) return
        this.activeUri = uri
        void vscode.commands.executeCommand(
            'setContext',
            'mergePro.editorActive',
            uri !== undefined
        )
        this._onDidChangeActiveEditor.fire(uri)
    }

    private async warnUnsaved(
        uri: vscode.Uri,
        editor: OpenEditor
    ): Promise<void> {
        if (!this.session.getFile(uri)) return
        const fileName = vscode.workspace.asRelativePath(uri)
        const kept = editor.typedInResult
            ? 'Your conflict decisions are kept in this session, but text you typed outside the conflicts is lost.'
            : 'Your decisions are kept in this session.'
        const choice = await vscode.window.showWarningMessage(
            `MergePro: You closed the merge editor for ${fileName} with unsaved changes. ${kept}`,
            'Reopen'
        )
        if (choice === 'Reopen') await this.openEditor(uri)
    }

    private syncOpenEditors(): void {
        for (const editor of this.editors.values()) {
            const { uri } = editor.file
            const file = this.session.getFile(uri)
            // Once resolved elsewhere, keep showing the last known state;
            // saving then asks for confirmation.
            if (!file || !editor.ready) continue
            if (file.texts !== editor.sentTexts) {
                this.sendInit(editor, uri)
            } else if (file.chunks !== editor.sentChunks) {
                editor.sentChunks = file.chunks
                this.post(editor, {
                    type: 'chunkUpdate',
                    chunks: file.chunks,
                    canUndo: this.session.canUndo(uri),
                    canRedo: this.session.canRedo(uri),
                })
            }
        }
    }

    private sendInit(editor: OpenEditor, uri: vscode.Uri): void {
        const file = this.session.getFile(uri) ?? editor.file
        editor.file = file
        editor.sentTexts = file.texts
        editor.sentChunks = file.chunks
        this.post(editor, {
            type: 'init',
            oursText: file.texts.ours,
            baseText: file.texts.base,
            theirsText: file.texts.theirs,
            chunks: file.chunks,
            fileName: file.fileName,
            uri: uri.toString(),
            oursName: file.source.sideNames.ours,
            theirsName: file.source.sideNames.theirs,
            canUndo: this.session.canUndo(uri),
            canRedo: this.session.canRedo(uri),
        })
    }

    private post(editor: OpenEditor, msg: HostToEditor): void {
        void editor.panel.webview.postMessage(msg)
    }

    private getHtml(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(
                this.extensionUri,
                'out',
                'webview',
                'editor.js'
            )
        )
        // Vite emits Monaco's CSS into out/webview/assets/*.css. The bundled
        // editor.js does not auto-load it (we ship a hand-written HTML host
        // rather than Vite's generated index.html), so we discover all CSS
        // assets at request time and link them.
        const assetsDir = vscode.Uri.joinPath(
            this.extensionUri,
            'out',
            'webview',
            'assets'
        )
        let cssLinks = ''
        try {
            const entries = readdirSync(assetsDir.fsPath)
            for (const name of entries) {
                if (!name.endsWith('.css')) continue
                const href = webview.asWebviewUri(
                    vscode.Uri.joinPath(assetsDir, name)
                )
                cssLinks += `\n  <link rel="stylesheet" href="${href.toString()}">`
            }
        } catch {
            // Build hasn't run or the dir is missing — webview will still load
            // but Monaco styling will be absent.
        }
        const nonce = getNonce()
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; worker-src blob:; img-src data:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">${cssLinks}
  <style>body, html { margin:0; padding:0; height:100%; overflow:hidden; } #root { height:100%; }</style>
</head>
<body>
  <div id="root"></div>
  <script type="module" nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`
    }

    dispose(): void {
        this.editors.forEach((e) => {
            e.panel.dispose()
        })
        this.disposables.forEach((d) => {
            d.dispose()
        })
    }
}

function getNonce(): string {
    return randomBytes(16).toString('base64url')
}
