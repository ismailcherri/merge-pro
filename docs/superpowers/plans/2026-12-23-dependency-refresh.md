# Dependency Refresh — Implementation Plan

**Date:** 2026-12-23

1. Capture the current dependency, peer, engine, and audit state.
2. Upgrade direct dependencies, including majors, and prune stale overrides.
3. Regenerate the npm lockfile and verify a clean `npm ci` install.
4. Raise the development Node.js minimum to match jsdom 31.
5. Run the full CI-equivalent suite plus integration tests.

## Held back

- `eslint` and `@eslint/js` 9: `eslint-plugin-react` does not support ESLint 10.
- `typescript` 6: `typescript-eslint` requires TypeScript below 6.1.
- `@types/vscode` 1.125: aligned with the declared VS Code minimum.
- `@vscode/test-electron` 3: version 4 requires Node.js 24.5, and CI uses 22.
