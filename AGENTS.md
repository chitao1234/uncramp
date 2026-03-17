# AGENTS.md

This file applies to the entire repository rooted at `/home/chi/ddev/uncramp`.

## Project Overview

- `uncramp` is an Electron + React + TypeScript desktop app for enforced work/break scheduling.
- The renderer is currently centered in `src/renderer.tsx` and styled from `src/index.css`.
- Main-process logic lives under `src/main`.
- Shared IPC/runtime types live under `src/shared`.

## Working Rules

- Prefer small, direct changes. This app is intentionally compact and does not need framework-heavy abstractions.
- Preserve existing IPC contracts exposed through `window.uncramp`. UI work should not change shared types or preload APIs unless the task explicitly requires it.
- Keep dependencies minimal. Do not add new packages for styling or component libraries unless there is a clear, explicit requirement.
- Use `apply_patch` for manual file edits.

## UI Guidance

- Preserve the current design direction: dense, utilitarian, 90s enterprise UNIX / CDE-inspired desktop utility.
- Do not add faux in-app window chrome or title bars. The system window decorations should remain the only window header.
- Keep the background plain and non-decorative. Avoid gradients, textures, hero effects, or ornamental visual treatments unless explicitly requested.
- Favor compact grouped panels, sunken input fields, beveled controls, status strips, and high information density.
- Avoid “modern dashboard” patterns such as oversized hero sections, floating glass cards, excessive border radius, and soft ambient shadows.

## Validation

Run these after meaningful code changes:

- `npm run typecheck`
- `npm test`
- `npm run lint`

## Notes For UI Changes

- Check all user-facing screens, not just the main dashboard:
  - onboarding
  - dashboard
  - break overlay
  - quit prompt
- Keep layouts usable at narrow widths. The app should remain readable on smaller desktop windows.
