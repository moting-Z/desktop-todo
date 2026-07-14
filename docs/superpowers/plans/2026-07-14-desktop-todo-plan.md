# Desktop Sticky Todo List — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an Electron desktop sticky-note todo list — always-on-top transparent window, system tray, auto-start, local JSON persistence.

**Architecture:** Single Electron app with main process handling window/tray/JSON I/O, and a vanilla renderer process for UI. Main process owns a serial WriteQueue for safe JSON mutations. Renderer sends IPC commands and applies local DOM deltas (no full re-render).

**Tech Stack:** Electron, vanilla HTML/CSS/JS, electron-builder for packaging.

## Global Constraints

- Platform: Windows 11
- Data file: `%APPDATA%/desktop-todo/tasks.json`
- Single-instance only (app.requestSingleInstanceLock)
- Window: 320px wide, min-height 180px, max-height 500px, transparent, frameless, always-on-top
- System tray icons must adapt to Windows light/dark theme
- Auto-start via registry with quoted exe path
- Completed tasks older than 7 days auto-purged on startup
- Close window → minimize to tray, never quit
- IPC debounce: 200ms for all mutation operations
- JSON writes: serialized through WriteQueue, never concurrent

---

### Task 1: Project Scaffolding

**Files:**
- Create: `package.json`
- Create: `.gitignore`

**Interfaces:**
- Produces: `package.json` with all dependencies declared

- [ ] **Step 1: Initialize project**

```bash
cd "C:\Users\ZME3NJ2\Desktop\desktop-todo"
git init
```

- [ ] **Step 2: Create package.json**

```json
{
  "name": "desktop-todo",
  "version": "1.0.0",
  "description": "Desktop sticky todo list",
  "main": "main.js",
  "scripts": {
    "start": "electron .",
    "build": "electron-builder"
  },
  "devDependencies": {
    "electron": "^33.0.0",
    "electron-builder": "^25.0.0"
  }
}
```

- [ ] **Step 3: Create .gitignore**

```
node_modules/
dist/
*.exe
```

- [ ] **Step 4: Install dependencies**

```bash
npm install
```

- [ ] **Step 5: Commit**

```bash
git add package.json .gitignore
git commit -m "chore: scaffold Electron project"
```

---

### Task 2: Main Process — Window Creation, Single-Instance Lock, Close Interception

**Files:**
- Create: `main.js`

**Interfaces:**
- Produces: `createWindow()` function, single-instance lock, close-to-tray behavior
- Produces: `app` lifecycle handlers (`ready`, `window-all-closed`, `activate`, `second-instance`)

- [ ] **Step 1: Create main.js**

```js
const { app, BrowserWindow, screen } = require('electron');
const path = require('path');

// Single-instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  return;
}

let mainWindow = null;

function createWindow() {
  // Restore saved bounds or default to center of primary display
  const savedBounds = loadBounds();
  const bounds = validateBounds(savedBounds);

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: 320,
    minWidth: 320,
    maxWidth: 320,
    height: bounds.height || 400,
    minHeight: 180,
    maxHeight: 500,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    resizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Close → minimize to tray (do NOT quit)
  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  // Save bounds on move/resize
  mainWindow.on('resize', () => saveBounds(mainWindow));
}

// DPI-aware bounds validation
function validateBounds(bounds) {
  if (!bounds) return defaultBounds();
  const display = screen.getDisplayMatching(bounds);
  const area = display.workArea;
  const w = 320;
  const h = Math.min(Math.max(bounds.height || 400, 180), 500);
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - w));
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - h));
  return { x, y, width: w, height: h };
}

function defaultBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: area.x + area.width - 340,
    y: area.y + 40,
    width: 320,
    height: 400
  };
}

// Bounds persistence (stored in same JSON file later; placeholder for now)
const fs = require('fs');
const dataPath = path.join(app.getPath('appData'), 'desktop-todo', 'tasks.json');

function loadBounds() {
  try {
    const raw = fs.readFileSync(dataPath, 'utf-8');
    const data = JSON.parse(raw);
    return data.config?.windowBounds || null;
  } catch { return null; }
}

function saveBounds(win) {
  // Will be implemented as part of WriteQueue in Task 6
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on('ready', createWindow);

app.on('window-all-closed', () => {
  // Don't quit on Windows — app lives in tray
});

app.on('activate', () => {
  if (mainWindow) mainWindow.show();
});

// Mark app as quitting (used by close handler to allow actual quit)
app.isQuitting = false;
```

- [ ] **Step 2: Verify the app launches**

```bash
npx electron .
```
Expected: transparent frameless window appears, can be closed (minimized to tray — need tray to restore, coming in Task 7).

- [ ] **Step 3: Commit**

```bash
git add main.js
git commit -m "feat: add main process with window, single-instance lock, close interception"
```

---

### Task 3: Preload Script (IPC Bridge)

**Files:**
- Create: `preload.js`

**Interfaces:**
- Consumes: `main.js` IPC handlers (to be implemented in Task 6)
- Produces: `window.electronAPI` object exposed to renderer

- [ ] **Step 1: Create preload.js**

```js
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Task operations
  getTasks: () => ipcRenderer.invoke('get-tasks'),
  addTask: (text) => ipcRenderer.invoke('add-task', text),
  completeTask: (id) => ipcRenderer.invoke('complete-task', id),
  deleteTask: (id) => ipcRenderer.invoke('delete-task', id),
  editTask: (id, text) => ipcRenderer.invoke('edit-task', id, text),

  // Config operations
  setConfig: (key, value) => ipcRenderer.invoke('set-config', key, value),

  // Window controls
  hideWindow: () => ipcRenderer.send('hide-window'),

  // Listen for task delta updates from main
  onTaskDelta: (callback) => {
    ipcRenderer.on('task-delta', (_event, delta) => callback(delta));
  },
  removeTaskDeltaListener: () => {
    ipcRenderer.removeAllListeners('task-delta');
  }
});
```

- [ ] **Step 2: Commit**

```bash
git add preload.js
git commit -m "feat: add preload script with IPC bridge"
```

---

### Task 4: Renderer — HTML & CSS

**Files:**
- Create: `renderer/index.html`
- Create: `renderer/style.css`

**Interfaces:**
- Consumes: `window.electronAPI` from preload.js
- Produces: DOM structure consumed by `renderer.js` (Task 5)

- [ ] **Step 1: Create index.html**

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Desktop Todo</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <div id="app">
    <!-- Cat emoji decoration -->
    <span id="cat-emoji">🐱</span>

    <!-- Input area -->
    <div id="input-area">
      <input type="text" id="task-input" placeholder="添加任务..." autofocus>
    </div>

    <!-- Active tasks -->
    <div id="active-list"></div>

    <!-- Completed section -->
    <div id="completed-section">
      <div id="completed-toggle">
        <span id="completed-label">已完成 (0)</span>
        <span id="completed-arrow">▶</span>
      </div>
      <div id="completed-list" class="collapsed"></div>
    </div>
  </div>

  <script src="renderer.js"></script>
</body>
</html>
```

- [ ] **Step 2: Create style.css**

```css
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body {
  width: 100%;
  height: 100%;
  background: transparent;
  overflow: hidden;
  font-family: 'Microsoft YaHei', 'PingFang SC', sans-serif;
  user-select: none;
}

#app {
  width: 100%;
  height: 100%;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  position: relative;
  /* Drag region: entire app background is draggable */
  -webkit-app-region: drag;
}

/* Cat emoji — decorative, no interaction */
#cat-emoji {
  position: absolute;
  top: 10px;
  left: 10px;
  font-size: 16px;
  opacity: 0.45;
  z-index: 0;
  pointer-events: none;
  -webkit-app-region: no-drag;
}

/* Input area */
#input-area {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-left: 24px;
  -webkit-app-region: no-drag;
}

#task-input {
  flex: 1;
  background: rgba(255, 255, 255, 0.12);
  border: none;
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 14px;
  color: #fff;
  outline: none;
  -webkit-app-region: no-drag;
}

#task-input::placeholder {
  color: rgba(255, 255, 255, 0.4);
}

/* Active task list */
#active-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  min-height: 40px;
  -webkit-app-region: no-drag;
}

/* Scrollbar styling */
#active-list::-webkit-scrollbar {
  width: 4px;
}
#active-list::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.2);
  border-radius: 2px;
}

/* Task item */
.task-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: rgba(0, 0, 0, 0.15);
  border-radius: 8px;
  -webkit-app-region: no-drag;
  animation: slideIn 0.2s ease-out;
}

.task-item.completing {
  animation: slideOut 0.25s ease-in forwards;
}

.task-checkbox {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(255, 255, 255, 0.5);
  border-radius: 50%;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.task-checkbox:hover {
  border-color: rgba(255, 255, 255, 0.8);
}

.task-text {
  flex: 1;
  color: #fff;
  font-size: 14px;
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
  cursor: default;
  -webkit-app-region: no-drag;
}

.task-text.editing {
  cursor: text;
}

.task-edit-input {
  flex: 1;
  background: rgba(255, 255, 255, 0.2);
  border: none;
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 14px;
  color: #fff;
  outline: none;
  -webkit-app-region: no-drag;
}

/* Completed section */
#completed-section {
  -webkit-app-region: no-drag;
}

#completed-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
  cursor: pointer;
  -webkit-app-region: no-drag;
}

#completed-label {
  color: rgba(255, 255, 255, 0.45);
  font-size: 12px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
}

#completed-arrow {
  color: rgba(255, 255, 255, 0.35);
  font-size: 10px;
  transition: transform 0.2s ease;
}

#completed-arrow.expanded {
  transform: rotate(90deg);
}

#completed-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow: hidden;
  transition: max-height 0.2s ease;
}

#completed-list.collapsed {
  max-height: 0;
}

#completed-list:not(.collapsed) {
  max-height: 300px;
  overflow-y: auto;
}

/* Completed task item */
.completed-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  opacity: 0.55;
  -webkit-app-region: no-drag;
}

.completed-item .task-text {
  text-decoration: line-through;
  font-size: 13px;
}

.delete-btn {
  background: none;
  border: none;
  color: rgba(255, 255, 255, 0.35);
  cursor: pointer;
  font-size: 14px;
  padding: 2px;
  -webkit-app-region: no-drag;
}

.delete-btn:hover {
  color: rgba(255, 255, 255, 0.7);
}

/* Context menu */
#context-menu {
  position: absolute;
  background: rgba(30, 30, 30, 0.95);
  border-radius: 8px;
  padding: 4px 0;
  min-width: 120px;
  display: none;
  z-index: 100;
  -webkit-app-region: no-drag;
}

#context-menu.visible {
  display: block;
}

.context-menu-item {
  padding: 6px 16px;
  color: #fff;
  font-size: 13px;
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.context-menu-item:hover {
  background: rgba(255, 255, 255, 0.1);
}

/* Animations */
@keyframes slideIn {
  from { opacity: 0; transform: translateY(-10px); max-height: 0; }
  to { opacity: 1; transform: translateY(0); max-height: 40px; }
}

@keyframes slideOut {
  from { opacity: 1; transform: translateX(0); }
  to { opacity: 0; transform: translateX(30px); }
}

@keyframes fadeOut {
  from { opacity: 1; max-height: 40px; }
  to { opacity: 0; max-height: 0; }
}

.task-item.deleting {
  animation: fadeOut 0.2s ease forwards;
}
```

- [ ] **Step 3: Commit**

```bash
git add renderer/index.html renderer/style.css
git commit -m "feat: add renderer HTML and CSS with layout, animations, drag regions"
```

---

### Task 5: Renderer — JavaScript Logic

**Files:**
- Create: `renderer/renderer.js`

**Interfaces:**
- Consumes: `window.electronAPI` from preload.js
- Consumes: DOM structure from `index.html`

- [ ] **Step 1: Create renderer.js**

```js
// === State ===
let tasks = [];
let config = { completedCollapsed: false, autoStart: true };
let debounceTimers = {};

// === DOM refs ===
const input = document.getElementById('task-input');
const activeList = document.getElementById('active-list');
const completedList = document.getElementById('completed-list');
const completedToggle = document.getElementById('completed-toggle');
const completedLabel = document.getElementById('completed-label');
const completedArrow = document.getElementById('completed-arrow');
const contextMenu = document.getElementById('context-menu');

// === IPC debounce wrapper ===
function debounce(key, fn, delay = 200) {
  if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
  debounceTimers[key] = setTimeout(fn, delay);
}

// === Delta-based DOM updates ===
function applyDelta(delta) {
  const { type, task } = delta;
  switch (type) {
    case 'added':
      addTaskToDOM(task);
      break;
    case 'completed':
      removeTaskFromDOM(task.id);
      addCompletedToDOM(task);
      break;
    case 'deleted':
      removeCompletedFromDOM(task.id);
      break;
    case 'edited':
      updateTaskInDOM(task);
      break;
    case 'config-changed':
      config = { ...config, ...task };
      renderCompletedSection();
      break;
    case 'full-refresh':
      tasks = task.tasks;
      config = task.config;
      renderAll();
      break;
  }
  updateCompletedCount();
}

// === Render functions ===
function renderAll() {
  activeList.innerHTML = '';
  completedList.innerHTML = '';
  tasks.forEach(t => {
    if (t.completed) {
      addCompletedToDOM(t);
    } else {
      addTaskToDOM(t);
    }
  });
  renderCompletedSection();
  updateCompletedCount();
}

function addTaskToDOM(task) {
  const el = document.createElement('div');
  el.className = 'task-item';
  el.dataset.id = task.id;
  el.innerHTML = `
    <div class="task-checkbox" data-action="complete"></div>
    <span class="task-text">${escapeHtml(task.text)}</span>
  `;
  el.querySelector('.task-checkbox').addEventListener('click', () => completeTask(task.id));
  el.querySelector('.task-text').addEventListener('dblclick', () => startEdit(task.id, el));
  activeList.prepend(el);
}

function removeTaskFromDOM(id) {
  const el = activeList.querySelector(`[data-id="${id}"]`);
  if (el) {
    el.classList.add('completing');
    el.addEventListener('animationend', () => el.remove());
  }
}

function addCompletedToDOM(task) {
  const el = document.createElement('div');
  el.className = 'completed-item';
  el.dataset.id = task.id;
  el.innerHTML = `
    <span class="task-text">${escapeHtml(task.text)}</span>
    <button class="delete-btn" data-action="delete">✕</button>
  `;
  el.querySelector('.delete-btn').addEventListener('click', () => deleteTask(task.id));
  completedList.prepend(el);
}

function removeCompletedFromDOM(id) {
  const el = completedList.querySelector(`[data-id="${id}"]`);
  if (el) {
    el.classList.add('deleting');
    el.addEventListener('animationend', () => el.remove());
  }
}

function updateTaskInDOM(task) {
  const el = activeList.querySelector(`[data-id="${task.id}"]`);
  if (el) {
    const textEl = el.querySelector('.task-text');
    if (textEl) textEl.textContent = task.text;
  }
}

function updateCompletedCount() {
  const count = completedList.querySelectorAll('.completed-item').length;
  completedLabel.textContent = `已完成 (${count})`;
}

function renderCompletedSection() {
  if (config.completedCollapsed) {
    completedList.classList.add('collapsed');
    completedArrow.classList.remove('expanded');
  } else {
    completedList.classList.remove('collapsed');
    completedArrow.classList.add('expanded');
  }
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// === Actions ===
async function addTask() {
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  input.focus();
  await window.electronAPI.addTask(text);
}

async function completeTask(id) {
  debounce(`complete-${id}`, async () => {
    await window.electronAPI.completeTask(id);
  });
}

async function deleteTask(id) {
  debounce(`delete-${id}`, async () => {
    await window.electronAPI.deleteTask(id);
  });
}

async function editTask(id, text) {
  const trimmed = text.trim();
  if (!trimmed) return;
  await window.electronAPI.editTask(id, trimmed);
}

function startEdit(id, taskEl) {
  const textEl = taskEl.querySelector('.task-text');
  const currentText = textEl.textContent;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'task-edit-input';
  input.value = currentText;
  input.addEventListener('blur', () => finishEdit(id, input, taskEl, currentText));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') {
      input.value = currentText;
      input.blur();
    }
  });
  textEl.replaceWith(input);
  input.focus();
  input.select();
}

function finishEdit(id, input, taskEl, originalText) {
  const newText = input.value.trim();
  const textEl = document.createElement('span');
  textEl.className = 'task-text';
  textEl.textContent = newText || originalText;
  textEl.addEventListener('dblclick', () => startEdit(id, taskEl));
  input.replaceWith(textEl);
  if (newText && newText !== originalText) {
    editTask(id, newText);
  }
}

// === Event listeners ===
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    debounce('add-task', addTask);
  }
});

completedToggle.addEventListener('click', async () => {
  config.completedCollapsed = !config.completedCollapsed;
  renderCompletedSection();
  await window.electronAPI.setConfig('completedCollapsed', config.completedCollapsed);
});

// Right-click context menu
document.addEventListener('contextmenu', (e) => {
  // Only show on non-interactive areas (drag regions)
  if (e.target.closest('.task-item, .completed-item, #input-area, #completed-toggle')) {
    return;
  }
  e.preventDefault();
  contextMenu.style.top = `${e.clientY}px`;
  contextMenu.style.left = `${e.clientX}px`;
  contextMenu.classList.add('visible');
});

document.addEventListener('click', () => {
  contextMenu.classList.remove('visible');
});

contextMenu.querySelector('[data-action="add"]').addEventListener('click', () => {
  input.focus();
  contextMenu.classList.remove('visible');
});

contextMenu.querySelector('[data-action="quit"]').addEventListener('click', () => {
  window.electronAPI.hideWindow();
  contextMenu.classList.remove('visible');
});

// === Init ===
async function init() {
  const data = await window.electronAPI.getTasks();
  tasks = data.tasks;
  config = data.config;
  renderAll();

  window.electronAPI.onTaskDelta(applyDelta);
}

init();
```

- [ ] **Step 2: Commit**

```bash
git add renderer/renderer.js
git commit -m "feat: add renderer JS with delta-based DOM updates and IPC debounce"
```

---

### Task 6: Main Process — WriteQueue, JSON I/O, IPC Handlers

**Files:**
- Modify: `main.js`

**Interfaces:**
- Consumes: IPC channel names from preload.js
- Produces: `WriteQueue` class, `handleIpc()` function, all IPC handlers

- [ ] **Step 1: Add WriteQueue class and data I/O to main.js**

Insert after the `require` lines and before `createWindow`:

```js
const { app, BrowserWindow, screen, ipcMain, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');

// === Data path ===
const dataDir = path.join(app.getPath('appData'), 'desktop-todo');
const dataPath = path.join(dataDir, 'tasks.json');

// === WriteQueue: serializes all JSON mutations ===
class WriteQueue {
  constructor() {
    this._queue = Promise.resolve();
  }

  enqueue(fn) {
    const promise = this._queue.then(() => fn());
    this._queue = promise.catch(() => {}); // swallow errors to keep queue alive
    return promise;
  }
}

const writeQueue = new WriteQueue();

// === Data helpers ===
function ensureDataDir() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

function readData() {
  try {
    if (!fs.existsSync(dataPath)) return defaultData();
    const raw = fs.readFileSync(dataPath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return defaultData();
  }
}

function writeData(data) {
  ensureDataDir();
  fs.writeFileSync(dataPath, JSON.stringify(data, null, 2), 'utf-8');
}

function defaultData() {
  return {
    config: { completedCollapsed: false, autoStart: false },
    tasks: []
  };
}

function makeTask(text) {
  return {
    id: crypto.randomUUID(),
    text,
    completed: false,
    createdAt: new Date().toISOString(),
    completedAt: null
  };
}

// === Completed task cleanup (7-day purge) ===
function purgeOldCompleted(data) {
  const now = Date.now();
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  data.tasks = data.tasks.filter(t => {
    if (!t.completed || !t.completedAt) return true;
    return now - new Date(t.completedAt).getTime() < sevenDays;
  });
  return data;
}

// === IPC handlers ===
function setupIpc() {
  ipcMain.handle('get-tasks', async () => {
    return readData();
  });

  ipcMain.handle('add-task', async (_event, text) => {
    return writeQueue.enqueue(() => {
      const data = readData();
      const task = makeTask(text);
      data.tasks.unshift(task);
      writeData(data);
      sendDelta({ type: 'added', task });
      return task;
    });
  });

  ipcMain.handle('complete-task', async (_event, id) => {
    return writeQueue.enqueue(() => {
      const data = readData();
      const task = data.tasks.find(t => t.id === id);
      if (!task) return null;
      task.completed = true;
      task.completedAt = new Date().toISOString();
      writeData(data);
      sendDelta({ type: 'completed', task });
      return task;
    });
  });

  ipcMain.handle('delete-task', async (_event, id) => {
    return writeQueue.enqueue(() => {
      const data = readData();
      data.tasks = data.tasks.filter(t => t.id !== id);
      writeData(data);
      sendDelta({ type: 'deleted', task: { id } });
      return true;
    });
  });

  ipcMain.handle('edit-task', async (_event, id, text) => {
    return writeQueue.enqueue(() => {
      const data = readData();
      const task = data.tasks.find(t => t.id === id);
      if (!task) return null;
      task.text = text;
      writeData(data);
      sendDelta({ type: 'edited', task });
      return task;
    });
  });

  ipcMain.handle('set-config', async (_event, key, value) => {
    return writeQueue.enqueue(() => {
      const data = readData();
      data.config[key] = value;
      writeData(data);
      sendDelta({ type: 'config-changed', task: { [key]: value } });
      return true;
    });
  });

  ipcMain.on('hide-window', () => {
    if (mainWindow) mainWindow.hide();
  });
}

function sendDelta(delta) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('task-delta', delta);
  }
}
```

- [ ] **Step 2: Update createWindow to call setupIpc and purgeOldCompleted**

In `createWindow()`, add after `mainWindow.loadFile(...)`:

```js
  // Setup IPC handlers (only once)
  if (!app._ipcSetup) {
    setupIpc();
    app._ipcSetup = true;
  }

  // Purge old completed tasks on first window creation
  if (!app._purgeDone) {
    writeQueue.enqueue(() => {
      const data = readData();
      const purged = purgeOldCompleted(data);
      writeData(purged);
    });
    app._purgeDone = true;
  }
```

Also update `saveBounds` and `loadBounds` to use the shared data path:

```js
function saveBounds(win) {
  if (!win) return;
  const bounds = win.getBounds();
  writeQueue.enqueue(() => {
    const data = readData();
    if (!data.config) data.config = {};
    data.config.windowBounds = bounds;
    writeData(data);
  });
}

function loadBounds() {
  try {
    const data = readData();
    return data.config?.windowBounds || null;
  } catch { return null; }
}
```

- [ ] **Step 3: Ensure main.js requires are correct**

Top of `main.js` should now be:

```js
const { app, BrowserWindow, screen, ipcMain, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
```

- [ ] **Step 4: Commit**

```bash
git add main.js
git commit -m "feat: add WriteQueue, JSON I/O, IPC handlers, 7-day purge"
```

---

### Task 7: Main Process — System Tray

**Files:**
- Modify: `main.js`
- Create: `assets/tray-icon-light.png` (placeholder generated via script)
- Create: `assets/tray-icon-dark.png` (placeholder generated via script)

**Interfaces:**
- Consumes: `nativeTheme` from Electron
- Produces: System tray with theme-aware icons and context menu

- [ ] **Step 1: Generate tray icons**

Since we can't use image files directly, we'll create them programmatically using nativeImage. Add to `main.js`:

```js
const { nativeImage, Tray, Menu } = require('electron');

// Insert at the top-level requires, updating the destructured import:
// const { app, BrowserWindow, screen, ipcMain, nativeTheme, nativeImage, Tray, Menu } = require('electron');

let tray = null;

function createTrayIcon(isDark) {
  // Create a simple 16x16 checkbox icon programmatically
  const size = 16;
  const img = nativeImage.createEmpty();
  // Use a simple data URL for a checkbox icon
  const color = isDark ? '#FFFFFF' : '#333333';
  const canvas = `data:image/svg+xml,${encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">
      <rect x="1.5" y="1.5" width="13" height="13" rx="2" fill="none" stroke="${color.replace('#', '%23')}" stroke-width="1.5"/>
      <polyline points="4,8 7,11 12,5" fill="none" stroke="${color.replace('#', '%23')}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `)}`;
  return nativeImage.createFromDataURL(canvas).resize({ width: 16, height: 16 });
}

function createTray() {
  const isDark = nativeTheme.shouldUseDarkColors;
  const icon = createTrayIcon(isDark);
  tray = new Tray(icon);
  tray.setToolTip('Desktop Todo');

  updateTrayMenu();

  tray.on('click', () => {
    if (mainWindow) {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    }
  });

  // Listen for theme changes
  nativeTheme.on('updated', () => {
    const isDark = nativeTheme.shouldUseDarkColors;
    tray.setImage(createTrayIcon(isDark));
  });
}

function updateTrayMenu() {
  if (!tray) return;

  const data = readData();
  const autoStartEnabled = data.config?.autoStart || false;

  const menu = Menu.buildFromTemplate([
    {
      label: '显示/隐藏',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      }
    },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: autoStartEnabled,
      click: (menuItem) => {
        toggleAutoStart(menuItem.checked);
      }
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}
```

- [ ] **Step 2: Call createTray in createWindow**

Add after `setupIpc()` call in `createWindow()`:

```js
  if (!tray) {
    createTray();
  }
```

- [ ] **Step 3: Update updateTrayMenu after config changes**

In the `set-config` IPC handler, after writing data, add:

```js
      updateTrayMenu();
```

- [ ] **Step 4: Commit**

```bash
git add main.js
git commit -m "feat: add system tray with theme-aware icons and context menu"
```

---

### Task 8: Main Process — Auto-Start (Registry)

**Files:**
- Modify: `main.js`

**Interfaces:**
- Consumes: `config.autoStart` from JSON data
- Produces: `toggleAutoStart()` function, first-launch dialog

- [ ] **Step 1: Add auto-start logic to main.js**

```js
// Auto-start via registry
const Registry = require('winreg');

const AUTO_START_KEY = '\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const AUTO_START_VALUE = 'DesktopTodo';

function getExePath() {
  // In development, use process.execPath (electron.exe)
  // In production, this is the packaged exe
  return `"${process.execPath}"`;
}

function toggleAutoStart(enable) {
  const regKey = new Registry({ hive: Registry.HKCU, key: AUTO_START_KEY });

  if (enable) {
    regKey.set(AUTO_START_VALUE, Registry.REG_SZ, getExePath(), (err) => {
      if (err) console.error('Failed to set auto-start:', err);
    });
  } else {
    regKey.remove(AUTO_START_VALUE, (err) => {
      if (err) console.error('Failed to remove auto-start:', err);
    });
  }

  // Persist config
  writeQueue.enqueue(() => {
    const data = readData();
    data.config.autoStart = enable;
    writeData(data);
    updateTrayMenu();
  });
}

function checkAndFixAutoStart() {
  const regKey = new Registry({ hive: Registry.HKCU, key: AUTO_START_KEY });
  regKey.get(AUTO_START_VALUE, (err, item) => {
    if (err) return; // Key doesn't exist, nothing to fix
    const currentPath = getExePath();
    if (item && item.value !== currentPath) {
      // Path changed (user moved install), re-write
      toggleAutoStart(true);
    }
  });
}

function showFirstLaunchDialog() {
  const data = readData();
  if (data.config._firstLaunchDone) return;

  const { dialog } = require('electron');
  dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: 'Desktop Todo',
    message: '是否开机自启动？',
    buttons: ['是', '否'],
    defaultId: 0
  }).then(({ response }) => {
    const enable = response === 0;
    writeQueue.enqueue(() => {
      const data = readData();
      data.config.autoStart = enable;
      data.config._firstLaunchDone = true;
      writeData(data);
    });
    if (enable) {
      toggleAutoStart(true);
    }
    updateTrayMenu();
  });
}
```

- [ ] **Step 2: Install winreg dependency**

```bash
npm install winreg
```

- [ ] **Step 3: Call checkAndFixAutoStart and showFirstLaunchDialog in createWindow**

Add after tray creation:

```js
  checkAndFixAutoStart();
  showFirstLaunchDialog();
```

- [ ] **Step 4: Commit**

```bash
git add main.js package.json package-lock.json
git commit -m "feat: add auto-start via registry with first-launch dialog"
```

---

### Task 9: Window Bounds Persistence & Polish

**Files:**
- Modify: `main.js`
- Modify: `renderer/style.css`

**Interfaces:**
- Consumes: WriteQueue for saving bounds
- Produces: DPI-aware window position restore

- [ ] **Step 1: Ensure bounds save/load is wired correctly**

The `saveBounds` and `loadBounds` functions were already defined in Task 6. Verify the `saveBounds` call in `createWindow`:

```js
  // Save bounds on resize (already in createWindow from Task 2)
  mainWindow.on('resize', () => saveBounds(mainWindow));
  mainWindow.on('move', () => saveBounds(mainWindow));
```

- [ ] **Step 2: Add min-height enforcement in CSS**

Add to `renderer/style.css`:

```css
#app {
  min-height: 180px;
}
```

Already present from Task 4, but verify.

- [ ] **Step 3: Handle window show with bounds validation**

In the tray click handler and `second-instance` handler, when showing the window, validate bounds:

```js
function showWindow() {
  if (!mainWindow) return;
  const bounds = mainWindow.getBounds();
  const valid = validateBounds(bounds);
  if (valid.x !== bounds.x || valid.y !== bounds.y) {
    mainWindow.setBounds(valid);
  }
  mainWindow.show();
  mainWindow.focus();
}
```

Update tray click handler and `second-instance` handler to use `showWindow()`.

- [ ] **Step 4: Commit**

```bash
git add main.js renderer/style.css
git commit -m "feat: add DPI-aware window bounds persistence"
```

---

### Task 10: Packaging Configuration

**Files:**
- Create: `build.json` (electron-builder config)

**Interfaces:**
- Produces: Packaged `.exe` in `dist/` directory

- [ ] **Step 1: Create electron-builder config**

Add to `package.json`:

```json
{
  "build": {
    "appId": "com.desktop-todo.app",
    "productName": "Desktop Todo",
    "directories": {
      "output": "dist"
    },
    "files": [
      "main.js",
      "preload.js",
      "renderer/**/*",
      "node_modules/**/*"
    ],
    "win": {
      "target": "nsis",
      "icon": "assets/icon.png"
    },
    "nsis": {
      "oneClick": false,
      "allowToChangeInstallationDirectory": true,
      "createDesktopShortcut": false,
      "createStartMenuShortcut": true
    }
  }
}
```

- [ ] **Step 2: Generate app icon**

Create a simple 256x256 icon programmatically or use a placeholder:

```bash
# We'll skip the icon for now and use electron's default
# builder will warn but works without it
```

- [ ] **Step 3: Build**

```bash
npx electron-builder --win
```

- [ ] **Step 4: Commit**

```bash
git add package.json
git commit -m "chore: add electron-builder packaging config"
```

---

### Task 11: Integration Test & Final Polish

**Files:**
- No new files, manual verification

- [ ] **Step 1: Start the app**

```bash
npx electron .
```

- [ ] **Step 2: Verify core flows**

1. Add 3 tasks via input + Enter
2. Check off 1 task → slides out, appears in completed section
3. Toggle completed section collapse → state persists on restart
4. Close window (Alt+F4) → minimizes to tray, process still running
5. Click tray icon → window shows/hides
6. Right-click tray → menu shows auto-start toggle and quit
7. Double-click task text → edit mode, Enter to save
8. Delete a completed task → fades out
9. Restart app → tasks persist, completed tasks still there
10. Right-click empty area → context menu appears

- [ ] **Step 3: Verify edge cases**

1. Empty task text → ignored
2. Rapid double-click checkbox → only one toggle
3. Try launching second instance → focuses existing window
4. Check `%APPDATA%/desktop-todo/tasks.json` → valid JSON

- [ ] **Step 4: Final commit**

```bash
git add -A
git commit -m "chore: final integration verification"
```

---

## Implementation Order

```
Task 1  (scaffold)
  ↓
Task 2  (main process: window + lock + close)
  ↓
Task 3  (preload)
  ↓
Task 4  (renderer HTML/CSS)
  ↓
Task 5  (renderer JS)
  ↓
Task 6  (main process: WriteQueue + IPC + cleanup)
  ↓
Task 7  (system tray)
  ↓
Task 8  (auto-start)
  ↓
Task 9  (bounds persistence)
  ↓
Task 10 (packaging)
  ↓
Task 11 (integration test)
```

Tasks 1-6 are strictly sequential (each depends on the previous). Tasks 7-9 can be done in any order after Task 6. Task 10 requires all others. Task 11 is final.