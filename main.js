const { app, BrowserWindow, screen, ipcMain, nativeTheme, nativeImage, Tray, Menu } = require('electron');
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
      updateTrayMenu();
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

// === System Tray ===
function createTrayIcon(isDark) {
  const size = 16;
  const color = isDark ? '#FFFFFF' : '#333333';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">
    <rect x="1.5" y="1.5" width="13" height="13" rx="2" fill="none" stroke="${color}" stroke-width="1.5"/>
    <polyline points="4,8 7,11 12,5" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  const canvas = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  return nativeImage.createFromDataURL(canvas).resize({ width: 16, height: 16 });
}

function createTray() {
  const isDark = nativeTheme.shouldUseDarkColors;
  const icon = createTrayIcon(isDark);
  tray = new Tray(icon);
  tray.setToolTip('Desktop Todo');

  updateTrayMenu();

  tray.on('click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        showWindow();
      }
    }
  });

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
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isVisible()) {
            mainWindow.hide();
          } else {
            showWindow();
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

function toggleAutoStart(enable) {
  app.setLoginItemSettings({
    openAtLogin: enable,
    path: process.execPath,
    args: ['--hidden']
  });

  writeQueue.enqueue(() => {
    const data = readData();
    data.config.autoStart = enable;
    writeData(data);
    updateTrayMenu();
    sendDelta({ type: 'config-changed', task: { autoStart: enable } });
  });
}

function checkAndFixAutoStart() {
  const settings = app.getLoginItemSettings();
  const data = readData();

  // If config says auto-start is on, ensure OS setting matches
  // Also check if the executable path has changed
  if (data.config.autoStart) {
    const currentPath = process.execPath;
    const registeredPath = settings.openAtLogin ? settings.path : null;
    if (!settings.openAtLogin || registeredPath !== currentPath) {
      app.setLoginItemSettings({
        openAtLogin: true,
        path: currentPath,
        args: ['--hidden']
      });
    }
  }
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
    } else {
      updateTrayMenu();
    }
  });
}

// Single-instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  return;
}

let mainWindow = null;
let tray = null;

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

  // If launched with --hidden (auto-start), don't show the window
  if (process.argv.includes('--hidden')) {
    mainWindow.hide();
  }

  // Setup IPC handlers (only once)
  if (!app._ipcSetup) {
    setupIpc();
    app._ipcSetup = true;
  }

  // Create system tray (only once)
  if (!tray) {
    createTray();
  }

  // Auto-start: check/fix registry on startup, show first-launch dialog
  if (!app._autoStartDone) {
    checkAndFixAutoStart();
    showFirstLaunchDialog();
    app._autoStartDone = true;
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

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    showWindow();
  }
});

app.on('ready', createWindow);

app.on('window-all-closed', () => {
  // Don't quit on Windows — app lives in tray
  if (process.platform !== 'darwin') {
    // Do nothing, app stays alive in tray
  }
});

app.on('activate', () => {
  if (mainWindow) showWindow();
});

// Mark app as quitting (used by close handler to allow actual quit)
app.isQuitting = false;