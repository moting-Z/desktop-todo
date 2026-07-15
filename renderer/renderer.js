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
async function addTask(text) {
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
  debounce(`edit-${id}`, async () => {
    await window.electronAPI.editTask(id, trimmed);
  });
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
    const text = input.value.trim();
    debounce('add-task', () => addTask(text));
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