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