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
    return now - new Date(t.completedAt).getTime() <= sevenDays;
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

  // Close → minimize to tray (do NOT quit)
  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  // Save bounds on move/resize
  mainWindow.on('resize', () => saveBounds(mainWindow));
  mainWindow.on('move', () => saveBounds(mainWindow));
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

function loadBounds() {
  try {
    const data = readData();
    return data.config?.windowBounds || null;
  } catch { return null; }
}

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