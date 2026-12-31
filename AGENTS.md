# AGENTS.md

This file gives Codex agents project-specific guidance for working in this repository.

## 主仓与分支纪律

- 日常开发、修复和提交只在用户指定的原仓 `tavo-maker` 根目录、当前默认主分支上进行。开工先核对 `git rev-parse --show-toplevel`、`git worktree list`、当前分支与上游，以及 `git ls-remote --symref origin HEAD`。不要按名称猜测主分支；信息不一致时先查清，不覆盖用户改动。
- 未经用户对本次任务明确授权，不得新建分支、添加 worktree，或另行克隆、复制仓库作为替代开发目录。不得擅自改名、切换远端默认分支或删除已有分支。
- 测试配置、构建产物和验收证据可临时隔离存放，须与原仓明确区分。不得在验收目录开发、提交、保留唯一源码改动，或把测试包当作项目主入口。所有修复回原仓完成，再重新验证。
- 明确授权的例外仅限本次约定范围。事先说明用途、目录或分支及回收方式，完成后报告改动归属、主线核对结果和留存内容；不将一次授权沿用到后续任务。

## Project Overview

Tavo Maker v1.0.3 is a novelist-first Electron desktop app. Character cards (CCv1/CCv2/CCv3), standalone worldbooks and regex tools support writing without silently changing the manuscript. See `docs/ELECTRON_DESKTOP.md` for desktop use and `docs/LOCAL_QWEN.md` for the verified CPU runtime required to package Windows builds.

## Common Commands

- `npm run dev` - start the Electron development app through `dev.js`, which clears `ELECTRON_RUN_AS_NODE` before launching Electron.
- `npm run build` - create the Windows NSIS installer with `electron-builder`; output goes to `dist/`.
- `npm run build:dir` - create an unpacked Windows build for faster package-result checks.

The repository uses Node's built-in `node:test` runner; there is no lint script.

## Architecture

The app is plain Electron plus native HTML/CSS/JavaScript. There is no bundler, no TypeScript, and no renderer build step.

Main files:

- `src/main/main.js` - Electron main process. Creates the `BrowserWindow`, loads `index.html`, enables `contextIsolation`, and disables `nodeIntegration`.
- `src/main/grok/` and `src/preload/preload.js` - optional Grok CLI OAuth/ACP bridge and its narrowly scoped renderer API.
- `index.html` - single-page UI shell. Contains the character-card editor, standalone worldbook and regex panels, AI settings/generation modals, and novelist panel.
- `src/renderer/app.js` - core character-card logic: state, field binding, import/export, CCv3 card construction, AI/LLM calls, standalone worldbook and regex behavior.
- `src/renderer/ui.js` - delegated UI event routing. `data-action` attributes map button clicks to `window.*` functions.
- `src/renderer/styles.css` and `workspace.css` - renderer styling. `workspace.js` manages panes, focus and selection; the manuscript belongs to `novelist.js`.
- `src/renderer/novelist.js` - novelist module as an IIFE with independent state, outline-driven generation, freeform continuation, chapter summaries, story overview context, and the continuity service layer (local quality gate, anchored repair loop, post-writing outbox, multi-chapter batch, output governor).
- `src/renderer/novelist-context-planner.js` - pure context-window preset, token-budget, clipping, hard-trim planner, and elastic budget allocation.
- `src/renderer/novelist-note-engine.js` - pure note normalization, style-profile, tokenization, prefilter, and retrieval validation helpers.
- `src/renderer/novelist-project-state.js` - pure v1.0-to-v1.2 project migration and export normalization.
- `src/renderer/novelist-digest.js` - pure stable serialization, hashing, fingerprint drift check, and shared token-estimation helper.
- `src/renderer/novelist-story-memory.js` - pure structured story memory: observation parsing, patch compilation/merge, checkpoint eligibility, rendering block.
- `src/renderer/novelist-canon.js` - pure canon ledger: eight fact kinds, evidence read-back validation, entity normalization, five-dimension gate, targeted rescan.
- `src/renderer/novelist-style-analytics.js` - pure local style statistics, deterministic stratified sampling, V2-lite profile validation.
- `src/renderer/novelist-elastic-budget.js` - pure elastic allocation (ten steps) plus hierarchical four-block allocation.
- `src/renderer/novelist-quality-gates.js` - pure local final-body gate and the explicit gate manifest.
- `src/renderer/novelist-repair-patch.js` - pure anchored repair packet parse/validate/coverage/apply.
- `src/renderer/novelist-batch.js` - pure source anchor capture, batch planning, seven-item state gate, next-action decision.
- `src/renderer/novelist-governor.js` - pure per-stage wire-limit learning curve (never creates requests).
- `dev.js` - local development launcher.

## Design Patterns

- Only the Electron preload mounts `desktopWorkspace` and loads `desktopModules` in order. Native saves and optional, session-only Qwen inference use the narrow `tavoDesktop` and `tavoQwen` APIs.
- The renderer uses `localStorage` persistence and `fetch` calls to OpenAI-compatible LLM APIs. The optional Grok CLI path uses the existing preload/main bridge; do not broaden that bridge.
- Public renderer actions are exposed on `window`. `ui.js` routes `data-action` events to those functions; novelist actions use the `nv_` prefix.
- `app.js` keeps a central `state` object. `state.data` is the CCv3 data model, and `state.ui` stores UI helper state.
- Inputs bind through `data-field`; keep `ALLOWED_FIELDS` as the whitelist gate for fields that can update state.
- Autosave writes the character-card draft to `localStorage` key `tavo-draft` with debounce behavior.
- Novelist projects persist under `tavo-novelist-project`.
- LLM settings persist under `tavo-llm-config`.
- Novelist generation paths use `nvBuildContextEnvelope()` as the single async context entry. It resolves model-aware presets, adds summary/recent/resources/note context plus the structured continuity blocks (story memory, canon facts, style profile), and applies the hard context limit before provider calls.
- Novelist notes support `none`, `style`, and `retrieval` modes. Style mode injects only cached/analyzed profiles; retrieval mode validates model selections and falls back to local prefilter results.
- Continuity framework (internalized from the tavo-mini writing framework, see `docs/superpowers/specs/2026-12-11-novel-continuity-framework-design.md`): the model may only emit observations / facts / repair packets, while every deterministic decision (character count, evidence read-back, repair coverage, batch state gate, budget allocation) stays in the client.
- Memory layering: canon facts -> structured story memory (character state, relationships, mainline) -> sliding window plus chapter summaries.
- The final body passes a local quality gate (collapse, truncation, protocol leakage, repetition degeneration are hard blocks; length range and QA findings are advisory only). Severe issues go through the anchored repair loop, and an uncovered issue must never reach the final body.
- Accepted outline pipeline and batch chapters run the post-writing outbox after persistence. Manually finalized chapters only queue work; importing a project never starts inference. A missing canon dimension triggers a targeted rescan of at most two rounds.
- Batch writing is fail-closed on the source anchor, and every chapter must pass the seven-item state gate; when the gate fails, the next chapter must issue zero LLM calls.
- The governor adjusts only numeric wire limits per `stage x model x contract`, and it must not change the limit until it has enough samples.

## Security Notes

The codebase has security-sensitive renderer patterns that should be preserved:

- Escape user-controlled content with `esc()` before inserting into dynamic HTML. Do not concatenate unescaped user input into `innerHTML`.
- Prefer existing `data-action` event delegation. Do not add inline `onclick` handlers.
- Preserve PNG parsing boundary checks in `parsePngChunks` and related import/export code.
- Keep `ALLOWED_FIELDS` updates explicit when adding bindable fields.
- API keys are stored in plaintext `localStorage` because there is no preload bridge to Electron `safeStorage`; keep UI copy honest about that limitation.

## Version Synchronization

When changing the app version, update all hardcoded locations:

1. `package.json` `version`
2. `index.html` `<title>`
3. `src/main/main.js` `BrowserWindow` `title`

## Current Design Work

`docs/superpowers/specs/2026-05-27-chapter-summary-design.md` documents the novelist chapter-summary and story-tracking design. Related implementation is in `src/renderer/novelist.js`, `index.html`, `src/renderer/styles.css`, and `src/renderer/ui.js`.

`docs/superpowers/specs/2026-12-11-novel-continuity-framework-design.md` documents the continuity framework internalized from tavo-mini: the nine new pure modules, the context injection order, the local quality gate, the repair loop, the post-writing outbox, the batch state gate, and the output governor.

## Working Notes

- The repository may contain user edits and generated release artifacts. Do not revert unrelated changes.
- Keep changes scoped to the static Electron structure unless a task explicitly asks for a larger architecture change.
- When modifying UI behavior, update the `data-action` wiring and corresponding `window.*` exposure together.
- When modifying novelist context behavior, verify both outline-driven generation and freeform continuation paths.
- When changing project persistence, preserve `spec: 'tavo-novelist-v1'`, migrate to `version: '1.2'`, and keep legacy `resourceBudgets` readable without silently treating them as new Token budgets.
