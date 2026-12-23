# MergePro

> IntelliJ-style three-pane merge conflict resolver for VS Code, Cursor, and other VS Code forks.

[![CI](https://github.com/ismailcherri/merge-pro/actions/workflows/ci.yml/badge.svg)](https://github.com/ismailcherri/merge-pro/actions/workflows/ci.yml)
[![VS Marketplace](https://img.shields.io/badge/VS%20Marketplace-MergePro-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=ismailcherri.merge-pro)
[![Open VSX](https://img.shields.io/badge/Open%20VSX-MergePro-C160EF?logo=eclipseide&logoColor=white)](https://open-vsx.org/extension/ismailcherri/merge-pro)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=ismailcherri_merge-pro&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=ismailcherri_merge-pro)

## Interface

Open the **Source Control** panel in the activity bar to see all conflicted files grouped by MergePro. Click **Resolve** on any file to launch the three-pane merge editor.

<p align="center">
  <img src="./assets/side_bar.png" alt="MergePro entry point in the Source Control side bar" width="320" />
</p>

<p align="center">
  <img src="./assets/diff_view.png" alt="MergePro three-pane merge editor" />
</p>

## Features

- **SCM Panel** — grouped view of all conflicted files with per-file progress bars and conflict counts.
- **Three-Pane Editor** — Current | Result | Incoming layout with synchronized horizontal and vertical scrolling.
- **SVG Connectors** — IntelliJ-style polygon shapes connecting corresponding chunks across panes.
- **Color Language** — green (non-conflicting), brown (true conflict), teal (resolved).
- **Batch Actions** — Accept All Ours, Accept All Theirs, Auto-Resolve Non-Conflicting.
- **Magic Resolve** — one-click resolution for conflicts where each side changed different lines. The button is greyed out when no open conflict qualifies.
- **Navigation** — `Alt+Up` and `Alt+Down` to jump between conflicts.
- **Undo/Redo** — full per-file decision history.

## Install

### VS Code Marketplace

```bash
code --install-extension ismailcherri.merge-pro
```

Or search "MergePro" in the Extensions view.

### Open VSX (Cursor, VSCodium, Windsurf, code-server)

```bash
cursor --install-extension ismailcherri.merge-pro
```

Or visit the [Open VSX listing](https://open-vsx.org/extension/ismailcherri/merge-pro).

### Sideload `.vsix`

Download the latest `.vsix` from [GitHub Releases](https://github.com/ismailcherri/merge-pro/releases) and run:

```bash
code --install-extension merge-pro-0.1.0.vsix
```

## Usage

1. Perform a `git merge` that creates conflicts.
2. Open the **Source Control** panel — MergePro lists all conflicted files with a progress indicator.
3. Click **Resolve** on a file to open the three-pane editor.
4. For each conflict, click `✓` to use only that side, `»` / `«` to add a side's lines (accept both to keep both), `x` to discard a side, or edit the result pane directly.
5. Use **Auto-Resolve Non-Conflicting** to bulk-resolve chunks that have no true conflict.
6. Click **Save** to write the resolved file. MergePro stages it with `git add` and closes the editor. If conflicts are still open, it asks first, writes them as conflict markers and does not stage the file.

Files that one side deleted open a **Keep File** / **Delete File** prompt instead. Binary files, files that are not UTF-8, symbolic links and submodules are listed but have to be resolved with Git or another tool.

## Keybindings

| Action            | Default                                        |
| ----------------- | ---------------------------------------------- |
| Previous conflict | `Alt+Up`                                       |
| Next conflict     | `Alt+Down`                                     |
| Save and stage    | `Ctrl+S` / `Cmd+S`                             |
| Next file         | Command Palette: `MergePro: Next Conflicted File` |
| Open merge editor | Command Palette: `MergePro: Open Merge Editor` |

## Configuration

### Customizing merge state colors

MergePro contributes six color tokens you can override per-theme via `workbench.colorCustomizations` in `settings.json`:

```jsonc
"workbench.colorCustomizations": {
    "mergePro.conflict.oursBackground": "#bc3f3c66",
    "mergePro.conflict.theirsBackground": "#3c64bc66",
    "mergePro.nonConflicting.oursBackground": "#62b26230",
    "mergePro.nonConflicting.theirsBackground": "#c586c030",
    "mergePro.result.unresolvedBackground": "#a0642e40",
    "mergePro.resolved.background": "#4ec9b026"
}
```

| Token | Applies to |
| --- | --- |
| `mergePro.conflict.oursBackground` | Conflict chunks in the **Ours** pane |
| `mergePro.conflict.theirsBackground` | Conflict chunks in the **Theirs** pane |
| `mergePro.nonConflicting.oursBackground` | Auto-mergeable chunks in the **Ours** pane |
| `mergePro.nonConflicting.theirsBackground` | Auto-mergeable chunks in the **Theirs** pane |
| `mergePro.result.unresolvedBackground` | Chunks awaiting a decision in the **Result** pane |
| `mergePro.resolved.background` | Resolved chunks (any pane) |

Use `#RRGGBBAA` to control transparency. Omit any token to keep its default.

Keybinding customization will follow in a later release.

## Requirements

- VS Code 1.85+ (or a fork on the equivalent VS Code API version).
- Git (the built-in Git extension is sufficient).

## Development

```bash
git clone https://github.com/ismailcherri/merge-pro.git
cd merge-pro
npm install
```

Press `F5` in VS Code to launch the Extension Development Host.

Useful commands:

| Command                    | Purpose                            |
| -------------------------- | ---------------------------------- |
| `npm run build`            | Compile host + bundle webview.     |
| `npm run watch:ext`        | Watch and rebuild the host.        |
| `npm run watch:webview`    | Watch and rebuild the webview.     |
| `npm test`                 | Run unit tests (host + webview).   |
| `npm run test:watch`       | Run tests in watch mode.           |
| `npm run test:integration` | Run `@vscode/test-electron` suite. |
| `npm run lint`             | ESLint over `src/` and `webview/`. |
| `npm run format`           | Format with Prettier.              |

## Contributing

Bug reports, feature requests, and pull requests are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for details and [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) for community expectations.

If you are an AI coding assistant (Claude Code, Cursor, GitHub Copilot, Codex, Aider, etc.), see [`AGENTS.md`](AGENTS.md) for project-specific guidance.

## License

[MIT](LICENSE) © Ismail Cherri
