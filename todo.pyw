#!/usr/bin/env pythonw
"""Desktop Sticky Todo List — Always-on-top, transparent, single-instance."""

import tkinter as tk
from tkinter import ttk, messagebox
import json
import os
import sys
import socket
import threading
import time
import uuid
import winreg
import ctypes
from ctypes import wintypes

# === Constants ===
APP_DIR = os.path.join(os.environ['APPDATA'], 'desktop-todo')
DATA_FILE = os.path.join(APP_DIR, 'tasks.json')
SIGNAL_PORT = 12345

WINDOW_WIDTH = 320
MIN_HEIGHT = 180
MAX_HEIGHT = 500
ITEM_HEIGHT = 36

# === Data helpers ===
def ensure_dir():
    os.makedirs(APP_DIR, exist_ok=True)

def read_data():
    try:
        if not os.path.exists(DATA_FILE):
            return default_data()
        with open(DATA_FILE, 'r', encoding='utf-8') as f:
            return json.load(f)
    except (json.JSONDecodeError, IOError):
        return default_data()

def write_data(data):
    ensure_dir()
    with open(DATA_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

def default_data():
    return {
        'config': {'completedCollapsed': False, 'autoStart': False},
        'tasks': []
    }

def make_task(text):
    return {
        'id': str(uuid.uuid4()),
        'text': text,
        'completed': False,
        'createdAt': time.strftime('%Y-%m-%dT%H:%M:%S.000Z'),
        'completedAt': None
    }

def purge_old_completed():
    data = read_data()
    now = time.time()
    seven_days = 7 * 24 * 60 * 60
    changed = False
    new_tasks = []
    for t in data['tasks']:
        if t['completed'] and t['completedAt']:
            try:
                completed_time = time.mktime(time.strptime(t['completedAt'][:19], '%Y-%m-%dT%H:%M:%S'))
                if now - completed_time > seven_days:
                    changed = True
                    continue
            except (ValueError, OSError):
                pass
        new_tasks.append(t)
    if changed:
        data['tasks'] = new_tasks
        write_data(data)

# === Single Instance ===
instance_socket = None

def check_single_instance():
    global instance_socket
    try:
        instance_socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        instance_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        instance_socket.bind(('127.0.0.1', SIGNAL_PORT))
        instance_socket.settimeout(0.1)
        return True
    except socket.error:
        return False

def signal_existing():
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.sendto(b'show', ('127.0.0.1', SIGNAL_PORT))
        sock.close()
    except Exception:
        pass

# === Auto Start ===
def get_exe_path():
    # Return the path to pythonw.exe with the script
    script = os.path.abspath(sys.argv[0])
    pythonw = sys.executable.replace('python.exe', 'pythonw.exe')
    return f'"{pythonw}" "{script}"'

def toggle_auto_start(enable):
    try:
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r'Software\Microsoft\Windows\CurrentVersion\Run',
            0, winreg.KEY_SET_VALUE | winreg.KEY_QUERY_VALUE
        )
        if enable:
            winreg.SetValueEx(key, 'DesktopTodo', 0, winreg.REG_SZ, get_exe_path())
        else:
            try:
                winreg.DeleteValue(key, 'DesktopTodo')
            except FileNotFoundError:
                pass
        winreg.CloseKey(key)
    except Exception:
        pass

    # Persist config
    data = read_data()
    data['config']['autoStart'] = enable
    write_data(data)

def check_and_fix_auto_start():
    data = read_data()
    if not data['config'].get('autoStart'):
        return
    try:
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r'Software\Microsoft\Windows\CurrentVersion\Run',
            0, winreg.KEY_READ
        )
        try:
            current_value, _ = winreg.QueryValueEx(key, 'DesktopTodo')
        except FileNotFoundError:
            current_value = None
        winreg.CloseKey(key)

        expected = get_exe_path()
        if current_value != expected:
            toggle_auto_start(True)
    except Exception:
        pass

# === Visual config ===
BG_COLOR = '#1e1e1e'
ITEM_BG = '#2a2a2a'
INPUT_BG = '#333333'
TEXT_COLOR = '#ffffff'
SUB_TEXT_COLOR = '#999999'
ACCENT_COLOR = '#4a90e2'
DELETE_COLOR = '#666666'
COMPLETED_OPACITY = '#555555'


class TodoApp:
    def __init__(self):
        self.root = tk.Tk()
        self.root.withdraw()  # Hide until fully built

        self.data = read_data()
        self.task_widgets = {}  # id -> (frame, check_var, label)
        self.completed_widgets = {}  # id -> (frame, label, del_btn)
        self.editing = None

        self.setup_window()
        self.setup_styles()
        self.setup_ui()
        self.render_all()
        self.update_window_height()

        # Position window
        self.root.update_idletasks()
        self.position_window()

        # Show if not launched at boot
        if '--hidden' not in sys.argv:
            self.root.deiconify()

        # Start signal poller
        self.running = True
        self.poll_thread = threading.Thread(target=self.poll_signal, daemon=True)
        self.poll_thread.start()

        self.root.mainloop()

    def setup_window(self):
        self.root.title('Desktop Todo')
        self.root.overrideredirect(True)
        self.root.attributes('-topmost', True)
        self.root.attributes('-alpha', 0.92)
        self.root.configure(bg=BG_COLOR)
        self.root.minsize(WINDOW_WIDTH, MIN_HEIGHT)
        self.root.maxsize(WINDOW_WIDTH, MAX_HEIGHT)

        # Make window draggable
        self._drag_x = 0
        self._drag_y = 0
        self.root.bind('<Button-1>', self._start_drag)
        self.root.bind('<B1-Motion>', self._do_drag)

        # Close to tray
        self.root.protocol('WM_DELETE_WINDOW', self.hide_window)

        # Resize from bottom edge
        self.root.bind('<Button-1>', self._check_resize_start, add='+')
        self.root.bind('<B1-Motion>', self._do_resize, add='+')
        self.root.bind('<ButtonRelease-1>', self._stop_resize)

    def setup_styles(self):
        style = ttk.Style()
        style.theme_use('clam')
        style.configure('TFrame', background=BG_COLOR)
        style.configure('TLabel', background=BG_COLOR, foreground=TEXT_COLOR)
        style.configure('TButton', background=BG_COLOR, foreground=TEXT_COLOR)
        style.configure('TCheckbutton', background=BG_COLOR, foreground=TEXT_COLOR)

    def setup_ui(self):
        # Main container
        self.main_frame = tk.Frame(self.root, bg=BG_COLOR)
        self.main_frame.pack(fill=tk.BOTH, expand=True, padx=10, pady=8)

        # Header: cat emoji + close button
        header = tk.Frame(self.main_frame, bg=BG_COLOR)
        header.pack(fill=tk.X, pady=(0, 4))

        self.cat_label = tk.Label(
            header, text='🐱', font=('Segoe UI', 12),
            bg=BG_COLOR, fg=SUB_TEXT_COLOR
        )
        self.cat_label.pack(side=tk.LEFT)

        close_btn = tk.Label(
            header, text='×', font=('Segoe UI', 14),
            bg=BG_COLOR, fg=SUB_TEXT_COLOR, cursor='hand2'
        )
        close_btn.pack(side=tk.RIGHT)
        close_btn.bind('<Button-1>', lambda e: self.hide_window())
        close_btn.bind('<Enter>', lambda e: close_btn.configure(fg='#ff4444'))
        close_btn.bind('<Leave>', lambda e: close_btn.configure(fg=SUB_TEXT_COLOR))

        # Input area
        input_frame = tk.Frame(self.main_frame, bg=BG_COLOR)
        input_frame.pack(fill=tk.X, pady=(0, 6))

        self.input_var = tk.StringVar()
        self.task_input = tk.Entry(
            input_frame, textvariable=self.input_var,
            font=('Segoe UI', 11), bg=INPUT_BG, fg=TEXT_COLOR,
            insertbackground=TEXT_COLOR, relief=tk.FLAT, bd=0,
            highlightthickness=0
        )
        self.task_input.pack(fill=tk.X, ipady=6, ipadx=8)
        self.task_input.bind('<Return>', lambda e: self.add_task())
        self.task_input.bind('<Escape>', lambda e: self.task_input.selection_clear())
        self.task_input.focus_set()

        # Active task list (scrollable)
        self.task_canvas = tk.Canvas(
            self.main_frame, bg=BG_COLOR, bd=0,
            highlightthickness=0, width=WINDOW_WIDTH - 20
        )
        self.task_scrollbar = ttk.Scrollbar(self.main_frame, orient=tk.VERTICAL)
        self.task_scrollbar.configure(command=self.task_canvas.yview)

        self.task_container = tk.Frame(self.task_canvas, bg=BG_COLOR)
        self.task_container.bind('<Configure>',
            lambda e: self.task_canvas.configure(scrollregion=self.task_canvas.bbox('all')))
        self.task_canvas.create_window((0, 0), window=self.task_container, anchor='nw',
                                       tags='task_container')
        self.task_canvas.configure(yscrollcommand=self.task_scrollbar.set)

        self.task_canvas.pack(fill=tk.BOTH, expand=True, side=tk.LEFT)
        # Scrollbar shown only when needed
        self.task_canvas.bind('<Enter>', self._bind_mousewheel)
        self.task_canvas.bind('<Leave>', self._unbind_mousewheel)

        # Completed section
        self.completed_header = tk.Frame(self.main_frame, bg=BG_COLOR)
        self.completed_header.pack(fill=tk.X, pady=(8, 2))

        self.completed_arrow = tk.Label(
            self.completed_header, text='▶', font=('Segoe UI', 8),
            bg=BG_COLOR, fg=SUB_TEXT_COLOR, cursor='hand2'
        )
        self.completed_arrow.pack(side=tk.LEFT)

        self.completed_label = tk.Label(
            self.completed_header, text='已完成 (0)', font=('Segoe UI', 10),
            bg=BG_COLOR, fg=SUB_TEXT_COLOR, cursor='hand2'
        )
        self.completed_label.pack(side=tk.LEFT, padx=(4, 0))

        self.completed_header.bind('<Button-1>', lambda e: self.toggle_completed())
        self.completed_arrow.bind('<Button-1>', lambda e: self.toggle_completed())
        self.completed_label.bind('<Button-1>', lambda e: self.toggle_completed())

        self.completed_container = tk.Frame(self.main_frame, bg=BG_COLOR)
        self.completed_container.pack(fill=tk.X)

        # Right-click context menu
        self.ctx_menu = tk.Menu(self.root, tearoff=0, bg='#2a2a2a', fg=TEXT_COLOR,
                                activebackground='#444', activeforeground=TEXT_COLOR)
        self.ctx_menu.add_command(label='添加任务', command=lambda: self.task_input.focus_set())
        self.ctx_menu.add_separator()
        self.ctx_menu.add_command(label='开机自启', command=self.toggle_auto_start_menu)
        self.ctx_menu.add_separator()
        self.ctx_menu.add_command(label='隐藏窗口', command=self.hide_window)
        self.ctx_menu.add_command(label='退出程序', command=self.quit_app)

        self.root.bind('<Button-3>', self.show_context_menu)

    def show_context_menu(self, event):
        # Update auto-start checkmark
        data = read_data()
        enabled = data['config'].get('autoStart', False)
        self.ctx_menu.entryconfigure(2, label='✓ 开机自启' if enabled else '   开机自启')
        try:
            self.ctx_menu.tk_popup(event.x_root, event.y_root)
        finally:
            self.ctx_menu.grab_release()

    def toggle_auto_start_menu(self):
        data = read_data()
        enabled = not data['config'].get('autoStart', False)
        toggle_auto_start(enabled)

    def _start_drag(self, event):
        # Only start drag if clicking on empty area or header
        widget = event.widget
        if isinstance(widget, (tk.Label, tk.Frame)) and widget != self.task_input:
            if not hasattr(event.widget, '_task_id'):
                self._drag_x = event.x
                self._drag_y = event.y
                self._dragging = True
            else:
                self._dragging = False
        else:
            self._dragging = False

    def _do_drag(self, event):
        if getattr(self, '_dragging', False) and not getattr(self, '_resizing', False):
            x = self.root.winfo_x() + event.x - self._drag_x
            y = self.root.winfo_y() + event.y - self._drag_y
            self.root.geometry(f'+{x}+{y}')

    def _check_resize_start(self, event):
        h = self.root.winfo_height()
        if event.y >= h - 8 and event.y <= h:
            self._resizing = True
            self._resize_start_y = event.y_root
            self._resize_start_h = h
        else:
            self._resizing = False

    def _do_resize(self, event):
        if getattr(self, '_resizing', False):
            new_h = self._resize_start_h + (event.y_root - self._resize_start_y)
            new_h = max(MIN_HEIGHT, min(MAX_HEIGHT, new_h))
            self.root.geometry(f'{WINDOW_WIDTH}x{new_h}')

    def _stop_resize(self, event):
        self._resizing = False

    def _bind_mousewheel(self, event):
        self.task_canvas.bind_all('<MouseWheel>', self._on_mousewheel)

    def _unbind_mousewheel(self, event):
        self.task_canvas.unbind_all('<MouseWheel>')

    def _on_mousewheel(self, event):
        self.task_canvas.yview_scroll(int(-1 * (event.delta / 120)), 'units')

    def position_window(self):
        screen_w = self.root.winfo_screenwidth()
        screen_h = self.root.winfo_screenheight()
        saved = self.data.get('config', {}).get('windowBounds')
        if saved:
            x = max(0, min(saved.get('x', screen_w - WINDOW_WIDTH - 40), screen_w - WINDOW_WIDTH))
            y = max(0, min(saved.get('y', 40), screen_h - 100))
        else:
            x = screen_w - WINDOW_WIDTH - 40
            y = 40
        self.root.geometry(f'+{x}+{y}')
        self.root.geometry(f'{WINDOW_WIDTH}x{MIN_HEIGHT}')

    def update_window_height(self):
        active_count = sum(1 for t in self.data['tasks'] if not t['completed'])
        completed_visible = 0
        if not self.data['config'].get('completedCollapsed', False):
            completed_visible = sum(1 for t in self.data['tasks'] if t['completed'])

        # Calculate needed height
        header_h = 30
        input_h = 40
        item_h = 34
        section_h = 30
        padding = 30

        active_h = max(1, active_count) * item_h + 20
        completed_h = completed_visible * item_h + section_h if completed_visible > 0 else section_h

        needed = header_h + input_h + active_h + completed_h + padding
        h = max(MIN_HEIGHT, min(MAX_HEIGHT, needed))
        self.root.geometry(f'{WINDOW_WIDTH}x{h}')

    def hide_window(self):
        self._save_bounds()
        self.root.withdraw()

    def show_window(self):
        self.root.deiconify()
        self.root.lift()
        self.root.focus_force()
        self.task_input.focus_set()

    def quit_app(self):
        self._save_bounds()
        self.running = False
        if instance_socket:
            instance_socket.close()
        self.root.destroy()
        sys.exit(0)

    def show_first_launch_dialog(self):
        result = messagebox.askquestion(
            'Desktop Todo',
            '是否开机自启动？',
            parent=self.root
        )
        enable = result == 'yes'
        data = read_data()
        data['config']['autoStart'] = enable
        data['config']['_firstLaunchDone'] = True
        write_data(data)
        toggle_auto_start(enable)

    def _save_bounds(self):
        try:
            x = self.root.winfo_x()
            y = self.root.winfo_y()
            self.data['config']['windowBounds'] = {'x': x, 'y': y}
            write_data(self.data)
        except Exception:
            pass

    def poll_signal(self):
        while self.running:
            try:
                if instance_socket:
                    data, _ = instance_socket.recvfrom(1024)
                    if data == b'show':
                        self.root.after(0, self.show_window)
            except socket.timeout:
                pass
            except Exception:
                break
            time.sleep(0.5)

    # === Task operations ===
    def add_task(self):
        text = self.task_input.get().strip()
        if not text:
            return
        self.task_input.delete(0, tk.END)

        task = make_task(text)
        self.data['tasks'].insert(0, task)
        write_data(self.data)
        self.render_all()
        self.update_window_height()

    def complete_task(self, task_id):
        for t in self.data['tasks']:
            if t['id'] == task_id:
                t['completed'] = True
                t['completedAt'] = time.strftime('%Y-%m-%dT%H:%M:%S.000Z')
                break
        write_data(self.data)
        self.render_all()
        self.update_window_height()

    def delete_task(self, task_id):
        self.data['tasks'] = [t for t in self.data['tasks'] if t['id'] != task_id]
        write_data(self.data)
        self.render_all()
        self.update_window_height()

    def start_edit(self, task_id, label):
        if self.editing:
            self.finish_edit()

        task = next((t for t in self.data['tasks'] if t['id'] == task_id), None)
        if not task:
            return

        self.editing = task_id
        edit_var = tk.StringVar(value=task['text'])
        edit_entry = tk.Entry(
            label.master, textvariable=edit_var,
            font=('Segoe UI', 11), bg=INPUT_BG, fg=TEXT_COLOR,
            insertbackground=TEXT_COLOR, relief=tk.FLAT, bd=0
        )
        edit_entry.place(x=label.winfo_x(), y=label.winfo_y(),
                         width=label.winfo_width(), height=label.winfo_height())

        def save():
            new_text = edit_var.get().strip()
            edit_entry.destroy()
            self.editing = None
            if new_text and new_text != task['text']:
                task['text'] = new_text
                write_data(self.data)
                self.render_all()

        def cancel():
            edit_entry.destroy()
            self.editing = None

        edit_entry.bind('<Return>', lambda e: save())
        edit_entry.bind('<Escape>', lambda e: cancel())
        edit_entry.bind('<FocusOut>', lambda e: save())
        edit_entry.focus_set()
        edit_entry.select_range(0, tk.END)

    def finish_edit(self):
        if self.editing:
            for widget in self.task_container.winfo_children():
                if isinstance(widget, tk.Entry):
                    widget.event_generate('<FocusOut>')
                    break

    def toggle_completed(self):
        collapsed = self.data['config'].get('completedCollapsed', False)
        self.data['config']['completedCollapsed'] = not collapsed
        write_data(self.data)
        self.render_completed()
        self.update_window_height()

    # === Render ===
    def render_all(self):
        self.render_active()
        self.render_completed()

    def render_active(self):
        # Clear existing
        for widget in self.task_container.winfo_children():
            widget.destroy()
        self.task_widgets.clear()

        active_tasks = [t for t in self.data['tasks'] if not t['completed']]

        for task in active_tasks:
            self._add_task_row(task)

        # Update scrollbar visibility
        if len(active_tasks) > 8:
            self.task_scrollbar.pack(fill=tk.Y, side=tk.RIGHT, after=self.task_canvas)
        else:
            self.task_scrollbar.pack_forget()

    def _add_task_row(self, task):
        row = tk.Frame(self.task_container, bg=ITEM_BG, cursor='hand2')
        row.pack(fill=tk.X, pady=2, ipady=3)
        row._task_id = task['id']

        # Checkbox
        check_var = tk.BooleanVar(value=False)
        cb = tk.Checkbutton(
            row, variable=check_var,
            bg=ITEM_BG, fg=TEXT_COLOR,
            selectcolor=ITEM_BG, activebackground=ITEM_BG,
            activeforeground=TEXT_COLOR,
            bd=0, highlightthickness=0,
            command=lambda tid=task['id']: self.complete_task(tid)
        )
        cb.pack(side=tk.LEFT, padx=(4, 0))

        # Task text
        label = tk.Label(
            row, text=task['text'][:50],
            font=('Segoe UI', 11), bg=ITEM_BG, fg=TEXT_COLOR,
            anchor=tk.W
        )
        label.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(4, 8), pady=4)
        label.bind('<Double-Button-1>', lambda e, tid=task['id'], lbl=label: self.start_edit(tid, lbl))

        # Right-click on task row
        row.bind('<Button-3>', lambda e, tid=task['id']: self._task_context_menu(e, tid))
        label.bind('<Button-3>', lambda e, tid=task['id']: self._task_context_menu(e, tid))
        cb.bind('<Button-3>', lambda e, tid=task['id']: self._task_context_menu(e, tid))

        self.task_widgets[task['id']] = (row, check_var, label)

    def _task_context_menu(self, event, task_id):
        menu = tk.Menu(self.root, tearoff=0, bg='#2a2a2a', fg=TEXT_COLOR,
                       activebackground='#444', activeforeground=TEXT_COLOR)
        menu.add_command(label='完成', command=lambda: self.complete_task(task_id))
        menu.add_command(label='编辑', command=lambda: self._edit_from_menu(task_id))
        menu.add_command(label='删除', command=lambda: self.delete_task(task_id))
        try:
            menu.tk_popup(event.x_root, event.y_root)
        finally:
            menu.grab_release()

    def _edit_from_menu(self, task_id):
        for tid, (row, _, label) in self.task_widgets.items():
            if tid == task_id:
                self.start_edit(task_id, label)
                break

    def render_completed(self):
        for widget in self.completed_container.winfo_children():
            widget.destroy()
        self.completed_widgets.clear()

        completed_tasks = [t for t in self.data['tasks'] if t['completed']]
        collapsed = self.data['config'].get('completedCollapsed', False)

        self.completed_label.configure(text=f'已完成 ({len(completed_tasks)})')
        self.completed_arrow.configure(text='▶' if collapsed else '▼')

        if collapsed:
            return

        for task in completed_tasks:
            row = tk.Frame(self.completed_container, bg=BG_COLOR)
            row.pack(fill=tk.X, pady=1)

            # Checkmark
            tk.Label(row, text='✓', font=('Segoe UI', 10),
                     bg=BG_COLOR, fg=SUB_TEXT_COLOR).pack(side=tk.LEFT, padx=(8, 4))

            # Task text (strikethrough)
            label = tk.Label(
                row, text=task['text'][:50],
                font=('Segoe UI', 10, 'overstrike'),
                bg=BG_COLOR, fg=COMPLETED_OPACITY, anchor=tk.W
            )
            label.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=4)

            # Delete button
            del_btn = tk.Label(
                row, text='✕', font=('Segoe UI', 10),
                bg=BG_COLOR, fg=DELETE_COLOR, cursor='hand2'
            )
            del_btn.pack(side=tk.RIGHT, padx=(0, 8))
            del_btn.bind('<Button-1>', lambda e, tid=task['id']: self.delete_task(tid))
            del_btn.bind('<Enter>', lambda e, btn=del_btn: btn.configure(fg='#ff4444'))
            del_btn.bind('<Leave>', lambda e, btn=del_btn: btn.configure(fg=DELETE_COLOR))

            self.completed_widgets[task['id']] = (row, label, del_btn)


def main():
    # Check single instance
    if not check_single_instance():
        signal_existing()
        sys.exit(0)

    # Purge old completed tasks
    purge_old_completed()

    # Check and fix auto-start
    check_and_fix_auto_start()

    # Launch app
    app = TodoApp()

    # First launch dialog (shown after window is ready)
    data = read_data()
    if not data['config'].get('_firstLaunchDone'):
        app.root.after(500, app.show_first_launch_dialog)

    # Launch app
    app = TodoApp()


if __name__ == '__main__':
    main()