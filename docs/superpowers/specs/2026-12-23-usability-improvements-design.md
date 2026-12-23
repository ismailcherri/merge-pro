# Usability and Bundle Improvements — Design

**Date:** 2026-12-23
**Status:** Approved for implementation

## Goal

Build the seven improvements that came out of the 2026-12-23 review, in three pull requests that can be reviewed and released separately.

## Phase 1 — Themes and instant results

- The code panes follow the active VS Code theme: light, dark and both high-contrast kinds. A Monaco theme named `merge-pro` is derived from the `--vscode-editor-*` CSS variables and rebuilt whenever VS Code changes the theme. Token colors come from the matching built-in Monaco theme, because webviews cannot read the user's token colors.
- Hardcoded white and gray UI colors become VS Code theme variables.
- Accepting one side of a conflict shows its lines in the Result pane right away. The conflict still counts as open until the other side is decided too, and accepting the other side afterwards appends it, as before.

## Phase 2 — Fewer clicks, clearer sides

- A third button on each side of a conflict takes that side and discards the other, as one undo step.
- `Ctrl+S` / `Cmd+S` saves, through a contributed keybinding so that the native menu shortcut on macOS works too.
- A command, a toolbar button and an action in the "Resolved" notification open the next conflicted file.
- Pane headers and conflict markers show the branch or commit behind Ours and Theirs. Names are read from Git's own state files; when Git has none, the plain "Ours" and "Theirs" remain.

## Phase 3 — Languages, bundle and release

- Languages are detected from Monaco's own registry by file name and extension, instead of a fixed list.
- The editor bundle contains the Monaco core and lazily loaded syntax highlighters. The language services (IntelliSense, validation) and their workers are dropped, because a merge pane does not need them.
- `ovsx` is pinned as a dev dependency, so the release workflow no longer downloads the latest version while holding a publishing token. CI jobs get read-only repository permissions.

## Non-goals

- Reading the user's exact syntax token colors.
- Changing the meaning of the existing accept and discard buttons.

## Verification

Unit tests for each behavior, plus scripted runs in a real VS Code in light and dark themes.
