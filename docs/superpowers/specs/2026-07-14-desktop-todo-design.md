# Desktop Sticky Todo List — Design Spec

## Overview

A desktop sticky-note-style todo list built with Electron. Always-on-top transparent window, lives in the system tray, auto-starts with Windows. Data persisted to local JSON file.

## Tech Stack

- **Electron** — desktop shell
- **Vanilla HTML/CSS/JS** — renderer, no framework, keep it lightweight
- **electron-builder** — package into Windows exe
- **JSON file** — data storage at `%APPDATA%/desktop-todo/tasks.json`

## Architecture

```
Main Process (Electron)
  ├─ Single-instance lock (app.requestSingleInstanceLock)
  ├─ Serial write queue (prevents concurrent JSON corruption)
  ├─ Window management (transparent, always-on-top, frameless, DPI-aware)
  ├─ System tray (light/dark theme-aware icon + context menu)
  ├─ Auto-start (registry, quoted path, toggle in tray menu)
  ├─ IPC handlers (debounced add/complete/delete/edit tasks)
  └─ JSON file read/write (config + tasks)

Renderer Process (HTML/CSS/JS)
  ├─ Input field + task list (local DOM updates, not full re-render)
  ├─ CSS animations (slide-in, slide-out, collapse/expand)
  └─ IPC calls to main process (single-task delta push)
```

## Data Flow

1. Renderer sends IPC message to main process (e.g., `add-task`, `complete-task`, `delete-task`)
2. Main process enqueues the write operation into a serial queue
3. Queue processes each operation: read JSON → mutate → write back (no concurrent writes)
4. Main process sends back only the changed task + operation type to renderer
5. Renderer applies local DOM delta (insert/update/remove single node, no full re-render)

## Data Model

```json
{
  "config": {
    "completedCollapsed": false,
    "autoStart": true
  },
  "tasks": [
    {
      "id": "uuid",
      "text": "买水果",
      "completed": false,
      "createdAt": "2026-07-14T10:00:00.000Z",
      "completedAt": null
    }
  ]
}
```

- `config.completedCollapsed` — persists the collapsed/expanded state of the completed section across restarts
- `config.autoStart` — tracks whether auto-start is enabled

## Completed Task Cleanup

Correct logic:

```
now - completedAt > 7 days → delete
```

- `completedAt` is a past timestamp, so smaller = older
- `Date.now() - completedAt > 7 * 24 * 60 * 60 * 1000` → purge
- Runs once on app startup, inside the serial write queue

## Single-Instance Lock

- Use `app.requestSingleInstanceLock()` at startup
- If another instance is already running, focus the existing window and quit the new process
- Prevents multi-process corruption of `tasks.json`

## Serial Write Queue

- All JSON mutations go through a single `WriteQueue` class in main process
- Operations are enqueued and processed sequentially (Promise chain)
- No two writes can interleave — eliminates data corruption risk
- IPC handlers return only after the write completes

## IPC Debounce

- All IPC operations (add, complete, delete, edit) debounced at 200ms in the renderer before sending
- Rapid actions (double-click checkbox, fast Enter) collapse into a single IPC call
- `complete-task` uses the final toggle state, not every intermediate click

## UI Layout

```
┌──────────────────────────────┐
│🐱                             │
│  [+] _____________________    │
│                              │
│  ☐ 买水果                     │
│  ☐ 写周报                     │
│  ☐ 约会议室                   │
│                              │
│  ── 已完成 (3) ──             │
│  ☑ 交报告     ✕              │
│                              │
└──────────────────────────────┘
```

- **Cat emoji**: `position: absolute; top: 4px; left: 6px; opacity: 0.5; z-index: 0; pointer-events: none` — purely decorative, does not capture clicks, does not block input
- **Input field**: `padding-left: 28px` to prevent text from going under the emoji
- **Window**: 320px wide, min-height 180px, max-height 500px, 12px border-radius, frameless, transparent background
- **Task items**: semi-transparent background (`rgba(0,0,0,0.15)`), white text with text-shadow for readability on any wallpaper

## Drag Region & Click-Through

- Only empty areas (task list container background, padding regions) get `-webkit-app-region: drag`
- All interactive elements explicitly set `-webkit-app-region: no-drag`:
  - Input field
  - Checkboxes
  - Delete buttons (✕)
  - "已完成 (N)" toggle
  - Context menu trigger area
- Cat emoji: `pointer-events: none` so clicks pass through to underlying elements
- Window uses `setIgnoreMouseEvents(false)` by default; no mouse click-through to desktop

## Window Close Interception

- Listen to `window.on('close', (e) => { e.preventDefault(); window.hide(); })`
- Prevents Alt+F4, taskbar close, and system close commands from killing the process
- Only `app.quit()` from the tray "退出" menu actually terminates the app
- Close-to-tray is the ONLY close path

## System Tray

- **Icon**: two versions — light (for dark taskbar) and dark (for light taskbar)
- Detect Windows theme via `nativeTheme.shouldUseDarkColors` and switch icon
- Re-detect on `nativeTheme.on('updated')` when user switches Windows theme
- Click: toggle window visibility
- Right-click menu: "显示/隐藏", "开机自启" (checked/unchecked), "退出"

## Auto-Start

- Registry key: `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
- Value: `"C:\path\to\desktop-todo.exe"` — **always quoted** to handle paths with spaces/CJK characters
- Tray menu includes "开机自启" toggle (checked when enabled)
- When user toggles off → remove registry key; toggle on → re-add with quoted path
- On first launch: ask user once, then persist choice in `config.autoStart`
- If exe path changes (user moves install folder), old registry entry is stale → on startup, check if current exe path matches registry value, re-write if different
- On boot: start minimized to tray (no window shown)

## DPI Awareness

- Window bounds saved/restored with DPI-aware screen detection
- On restore, validate bounds against `screen.getDisplayMatching(bounds).workArea` (DPI-scaled)
- If window is off-screen → reset to center of primary display's work area
- `min-height: 180px` ensures window never collapses to a sliver

## Animations

| Trigger | Animation |
|---------|-----------|
| Task added | Slide down + fade in from top (200ms ease-out) |
| Task completed | Slide right + fade out (250ms ease-in), then height collapse |
| Completed section toggle | Height expand/collapse (200ms ease) |
| Task deleted | Fade out + height collapse (200ms) |

## Interactions

| Action | Behavior |
|--------|----------|
| Type in input + Enter | Add task to top of list (debounced, ignore empty) |
| Click ☐ checkbox | Complete task, slide-out animation, move to completed section |
| Click "已完成 (N)" | Toggle collapsed section; state persisted to config |
| Click ✕ on completed item | Permanently delete (debounced) |
| Double-click task text | Enter edit mode, inline edit, Enter to save |
| Right-click empty area | Context menu (Add task / Quit) |
| Drag empty area | Move window (only non-interactive regions) |
| Close button (X) / Alt+F4 | Minimize to tray (do NOT quit) |
| Click tray icon | Toggle show/hide window |
| Right-click tray icon | Menu: Show/Hide, Auto-start toggle, Quit |

## Edge Cases

- JSON file missing or corrupted → create fresh with defaults, log warning
- Window position off-screen → reset to screen center (DPI-aware bounds check)
- Empty task text → ignore, don't add
- Duplicate rapid clicks → IPC debounce + write queue serialization prevents issues
- Multiple exe launches → second instance focuses existing window and exits immediately
- Tasks with identical text → allowed (identified by UUID, not text)

## Out of Scope

- Multi-list / categories
- Cloud sync
- Drag-to-reorder tasks
- Rich text or markdown in tasks
- Global hotkey to summon window
- Window transparency / always-on-top config panel