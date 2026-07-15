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