import { randomBytes } from 'node:crypto'
import * as vscode from 'vscode'
import type { HostToPanel, PanelToHost, WebviewSessionState } from '../protocol'
import type { MergeSessionManager } from '../services/MergeSessionManager'

export class MergePanelProvider
    implements vscode.WebviewViewProvider, vscode.Disposable
{
    static readonly viewId = 'mergePro.panel'

    private view?: vscode.WebviewView
    private activeEditorUri: string | undefined
    private readonly disposables: vscode.Disposable[] = []

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly session: MergeSessionManager
    ) {
        this.disposables.push(
            session.onDidSessionUpdate(() => this.postState())
        )
    }

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.extensionUri, 'out', 'webview'),
            ],
        }
        view.webview.html = this.getHtml(view.webview)

        this.disposables.push(
            view.webview.onDidReceiveMessage((msg: PanelToHost) => {
                // Sent on every load, including after the view was hidden.
                if (msg.type === 'ready') this.postState()
                else {
                    vscode.commands.executeCommand(
                        'mergePro._panelMessage',
                        msg
                    )
                }
            }),
            view.onDidDispose(() => {
                if (this.view === view) this.view = undefined
            })
        )
    }

    private buildWebviewState(): WebviewSessionState {
        const state = this.session.getSessionState()
        return {
            files: state.files.map((f) => ({
                uri: f.uri.toString(),
                fileName: f.fileName,
                totalChunks: f.totalChunks,
                resolvedChunks: f.resolvedChunks,
                problem: f.problem?.message,
            })),
            activeEditorUri: this.activeEditorUri,
        }
    }

    private postState(): void {
        if (!this.view) return
        const msg: HostToPanel = {
            type: 'stateUpdate',
            state: this.buildWebviewState(),
        }
        this.view.webview.postMessage(msg)
    }

    setActiveEditorUri(uri: string | undefined): void {
        this.activeEditorUri = uri
        this.postState()
    }

    private getHtml(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'out', 'webview', 'panel.js')
        )
        const nonce = getNonce()
        return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; img-src ${webview.cspSource} data:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body>
  <div id="root"></div>
  <script type="module" nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`
    }

    dispose(): void {
        this.disposables.forEach((d) => {
            d.dispose()
        })
    }
}

function getNonce(): string {
    return randomBytes(16).toString('base64url')
}
