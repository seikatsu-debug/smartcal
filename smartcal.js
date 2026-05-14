'use strict';

// ===== CONSTANTS =====
const today = new Date();
today.setHours(0, 0, 0, 0);

const PRI_ORDER = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
const PRI_CLS   = { Urgent: 'bu', High: 'bh', Medium: 'bm', Low: 'bl' };
const PRI_COL   = { Urgent: '#dc2626', High: '#d97706', Medium: '#059669', Low: '#2563eb' };

// ===== LOCKOUT CONFIG =====
const MAX_ATTEMPTS   = 5;    // failed attempts before lock
const LOCKOUT_MS     = 5 * 60 * 1000; // 5 minutes in ms

// ===== STATE =====
let currentUser  = '';
let tasks        = [];
let activityLog  = [];
let calMonthOffset = 0;
let modalTaskId  = null;
let calView      = 'month';

// ===== STORAGE =====
const storage = {
  getUsers:     ()    => JSON.parse(localStorage.getItem('sc_users') || '{}'),
  saveUsers:    (u)   => localStorage.setItem('sc_users', JSON.stringify(u)),
  getSession:   ()    => localStorage.getItem('sc_session') || '',
  setSession:   (u)   => localStorage.setItem('sc_session', u),
  clearSession: ()    => localStorage.removeItem('sc_session'),
  getTasks:     (u)   => JSON.parse(localStorage.getItem('sc_tasks_' + u) || '[]'),
  saveTasks:    (u,t) => localStorage.setItem('sc_tasks_' + u, JSON.stringify(t)),
  getLog:       (u)   => JSON.parse(localStorage.getItem('sc_log_' + u) || '[]'),
  saveLog:      (u,l) => localStorage.setItem('sc_log_' + u, JSON.stringify(l)),
  getDark:      (u)   => localStorage.getItem('sc_dark_' + u) === 'true',
  setDark:      (u,v) => localStorage.setItem('sc_dark_' + u, v),

  // --- Lockout helpers ---
  getLockout: (u) => JSON.parse(localStorage.getItem('sc_lock_' + u) || '{"attempts":0,"lockedUntil":0}'),
  saveLockout: (u, data) => localStorage.setItem('sc_lock_' + u, JSON.stringify(data)),
  resetLockout: (u) => localStorage.removeItem('sc_lock_' + u),
};

const saveTasks = () => storage.saveTasks(currentUser, tasks);
const saveLog   = () => storage.saveLog(currentUser, activityLog);

// ===== UTILS =====
function esc(s) {
  return (s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function todayStr() {
  return today.toISOString().split('T')[0];
}

function isOverdue(t) {
  if (t.status === 'completed') return false;
  const d = new Date(t.date);
  d.setHours(0, 0, 0, 0);
  return d < today;
}

function isDueToday(t) {
  if (t.status === 'completed') return false;
  const d = new Date(t.date);
  d.setHours(0, 0, 0, 0);
  return d.getTime() === today.getTime();
}

function daysLabel(t) {
  if (isOverdue(t)) return 'Overdue';
  const d = new Date(t.date);
  d.setHours(0, 0, 0, 0);
  const diff = Math.round((d - today) / 86400000);
  if (diff === 0) return 'Due today';
  return diff + ' day' + (diff !== 1 ? 's' : '') + ' left';
}

function getCountdown(t) {
  if (t.status === 'completed') return 'Completed';
  const d = new Date(t.date);
  if (t.endTime) {
    const [h, m] = t.endTime.split(':').map(Number);
    d.setHours(h, m, 0, 0);
  } else {
    d.setHours(23, 59, 59, 0);
  }
  const diff = d - new Date();
  if (diff <= 0) return 'Overdue!';
  const days  = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const mins  = Math.floor((diff % 3600000) / 60000);
  if (days > 0)  return days + 'd ' + hours + 'h remaining';
  if (hours > 0) return hours + 'h ' + mins + 'm remaining';
  return mins + 'm remaining';
}

function logAction(type, text) {
  activityLog.unshift({ type, text, time: new Date().toISOString() });
  if (activityLog.length > 200) activityLog = activityLog.slice(0, 200);
  saveLog();
}

// ===== AUTH HELPERS =====
function showAuth(page) {
  document.querySelectorAll('.auth-page').forEach(p => p.classList.remove('active'));
  clearAuthErrors();
  document.getElementById(page + 'Page').classList.add('active');
}

function clearAuthErrors() {
  document.querySelectorAll('.ferr').forEach(e => e.classList.remove('show'));
  document.querySelectorAll('input').forEach(e => e.classList.remove('error'));
  document.querySelectorAll('.msg-box').forEach(e => { e.classList.remove('show'); e.textContent = ''; });
}

function fieldErr(inputId, errId) {
  const inp = document.getElementById(inputId);
  const err = document.getElementById(errId);
  if (inp) inp.classList.add('error');
  if (err) err.classList.add('show');
}

function showMsg(boxId, msg, type) {
  const b = document.getElementById(boxId);
  if (!b) return;
  b.textContent = msg;
  b.className = 'msg-box ' + type + ' show';
}

function togglePw(inputId, btn) {
  const inp = document.getElementById(inputId);
  inp.type = inp.type === 'password' ? 'text' : 'password';
  btn.textContent = inp.type === 'password' ? 'Show' : 'Hide';
}

function checkStrength() {
  const pw = document.getElementById('suPassword').value;
  const fill = document.getElementById('strengthFill');
  const hint = document.getElementById('strengthHint');
  if (!pw) { fill.style.width = '0'; hint.textContent = ''; return; }
  let score = 0;
  if (pw.length >= 8) score++;
  if (/[A-Z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const colors = ['#dc2626', '#d97706', '#f59e0b', '#059669'];
  const labels = ['Too short', 'Weak', 'Good', 'Strong'];
  fill.style.background = colors[score - 1] || '#eee';
  fill.style.width = (score * 25) + '%';
  hint.textContent = labels[score - 1] || '';
}

// ===== LOCKOUT LOGIC =====
function getLockoutStatus(username) {
  const lock = storage.getLockout(username);
  const now  = Date.now();
  const isLocked = lock.lockedUntil > now;
  const remainingSec = isLocked ? Math.ceil((lock.lockedUntil - now) / 1000) : 0;
  return { isLocked, attempts: lock.attempts, remainingSec, lockedUntil: lock.lockedUntil };
}

function recordFailedAttempt(username) {
  const lock = storage.getLockout(username);
  const now  = Date.now();
  // reset if previous lock already expired
  if (lock.lockedUntil > 0 && lock.lockedUntil <= now) {
    lock.attempts = 0;
    lock.lockedUntil = 0;
  }
  lock.attempts++;
  if (lock.attempts >= MAX_ATTEMPTS) {
    lock.lockedUntil = now + LOCKOUT_MS;
  }
  storage.saveLockout(username, lock);
  return lock;
}

function formatLockTime(sec) {
  if (sec >= 60) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + 'm ' + (s > 0 ? s + 's' : '');
  }
  return sec + 's';
}

// Live countdown timer for lockout message
let lockCountdownTimer = null;

function startLockCountdown(username) {
  clearInterval(lockCountdownTimer);
  lockCountdownTimer = setInterval(() => {
    const { isLocked, remainingSec } = getLockoutStatus(username);
    if (!isLocked) {
      clearInterval(lockCountdownTimer);
      // Re-enable login button and clear lock message
      const btn = document.getElementById('loginSubmitBtn');
      if (btn) { btn.disabled = false; btn.textContent = 'Log In'; }
      showMsg('loginError', 'Account unlocked. You may try again.', 'ok');
      return;
    }
    showMsg('loginError',
      '🔒 Account temporarily locked. Too many failed attempts.\nTry again in ' + formatLockTime(remainingSec) + '.',
      'err'
    );
  }, 1000);
}

// ===== SIGN UP =====
function doSignup() {
  clearAuthErrors();
  const username = document.getElementById('suUsername').value.trim();
  const email    = document.getElementById('suEmail').value.trim();
  const pw       = document.getElementById('suPassword').value;
  const confirm  = document.getElementById('suConfirm').value;
  let ok = true;

  if (!username || !/^[a-zA-Z0-9_]+$/.test(username)) { fieldErr('suUsername', 'suUsernameErr'); ok = false; }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { fieldErr('suEmail', 'suEmailErr'); ok = false; }
  if (pw.length < 8)  { fieldErr('suPassword', 'suPasswordErr'); ok = false; }
  if (pw !== confirm) { fieldErr('suConfirm', 'suConfirmErr'); ok = false; }
  if (!ok) return;

  const users = storage.getUsers();

  // ---- Duplicate username check (case-insensitive) ----
  if (users[username.toLowerCase()]) {
    showMsg('signupError', 'That username is already taken. Please choose a different one.', 'err');
    fieldErr('suUsername', 'suUsernameErr');
    document.getElementById('suUsernameErr').textContent = 'Username already taken';
    return;
  }

  users[username.toLowerCase()] = {
    username, email,
    password: btoa(pw),
    created: new Date().toISOString()
  };
  storage.saveUsers(users);

  // Go back to login and show success message
  showAuth('login');
  setTimeout(() => showMsg('loginSuccess', '✅ Account created! Welcome, ' + username + '. Log in to get started.', 'ok'), 50);
}

// ===== LOGIN =====
function doLogin() {
  clearAuthErrors();
  const username = document.getElementById('liUsername').value.trim().toLowerCase();
  const pw       = document.getElementById('liPassword').value;
  let ok = true;

  if (!username) { fieldErr('liUsername', 'liUsernameErr'); ok = false; }
  if (!pw)       { fieldErr('liPassword', 'liPasswordErr'); ok = false; }
  if (!ok) return;

  const users = storage.getUsers();

  // If user doesn't exist, show generic error (don't reveal existence)
  if (!users[username]) {
    showMsg('loginError', 'Incorrect username or password.', 'err');
    return;
  }

  // ---- Check lockout BEFORE verifying password ----
  const lockStatus = getLockoutStatus(username);
  if (lockStatus.isLocked) {
    const btn = document.getElementById('loginSubmitBtn');
    if (btn) { btn.disabled = true; }
    showMsg('loginError',
      '🔒 Account temporarily locked. Too many failed attempts.\nTry again in ' + formatLockTime(lockStatus.remainingSec) + '.',
      'err'
    );
    startLockCountdown(username);
    return;
  }

  // ---- Verify password ----
  if (users[username].password !== btoa(pw)) {
    const lock = recordFailedAttempt(username);
    const remaining = MAX_ATTEMPTS - lock.attempts;

    if (lock.lockedUntil > Date.now()) {
      // Just got locked
      const btn = document.getElementById('loginSubmitBtn');
      if (btn) { btn.disabled = true; }
      showMsg('loginError',
        '🔒 Account locked after ' + MAX_ATTEMPTS + ' failed attempts. Try again in ' + formatLockTime(Math.ceil(LOCKOUT_MS / 1000)) + '.',
        'err'
      );
      startLockCountdown(username);
    } else {
      showMsg('loginError',
        'Incorrect password. ' + remaining + ' attempt' + (remaining !== 1 ? 's' : '') + ' remaining before account is locked.',
        'err'
      );
    }
    return;
  }

  // ---- Successful login ----
  clearInterval(lockCountdownTimer);
  storage.resetLockout(username);
  const btn = document.getElementById('loginSubmitBtn');
  if (btn) { btn.disabled = false; btn.textContent = 'Log In'; }

  storage.setSession(username);
  launchApp(username);
}

// ===== FORGOT PASSWORD =====
let fpTargetUser = '';

function doForgotStep1() {
  clearAuthErrors();
  const username = document.getElementById('fpUsername').value.trim().toLowerCase();
  if (!username) { fieldErr('fpUsername', 'fpUsernameErr'); return; }
  const users = storage.getUsers();
  if (!users[username]) { showMsg('forgotError', 'No account found with that username.', 'err'); return; }
  fpTargetUser = username;
  document.getElementById('fpStep1').style.display = 'none';
  document.getElementById('fpStep2').style.display = 'block';
  showMsg('forgotSuccess', 'Account found! Set your new password below.', 'ok');
}

function doForgotStep2() {
  clearAuthErrors();
  const newPw   = document.getElementById('fpNewPw').value;
  const confirm = document.getElementById('fpConfirm').value;
  let ok = true;
  if (newPw.length < 8) { fieldErr('fpNewPw', 'fpNewPwErr'); ok = false; }
  if (newPw !== confirm) { fieldErr('fpConfirm', 'fpConfirmErr'); ok = false; }
  if (!ok) return;
  const users = storage.getUsers();
  users[fpTargetUser].password = btoa(newPw);
  storage.saveUsers(users);
  // Also reset any lockout when password is reset
  storage.resetLockout(fpTargetUser);
  showAuth('login');
  setTimeout(() => showMsg('loginSuccess', '✅ Password reset! You can now log in with your new password.', 'ok'), 50);
}

// ===== LAUNCH APP =====
function launchApp(username) {
  currentUser  = username;
  tasks        = storage.getTasks(username);
  activityLog  = storage.getLog(username);

  if (storage.getDark(username)) document.body.classList.add('dark');
  document.querySelectorAll('.auth-page').forEach(p => p.classList.remove('active'));
  document.getElementById('appPage').style.display = 'block';
  initApp();
  scheduleRecurring();
  showSmartAlert();
}

function doLogout() {
  if (!confirm('Log out?')) return;
  clearInterval(lockCountdownTimer);
  storage.clearSession();
  currentUser = ''; tasks = []; activityLog = [];
  document.body.classList.remove('dark');
  document.getElementById('appPage').style.display = 'none';
  showAuth('login');
}

// ===== APP INIT =====
function initApp() {
  const users       = storage.getUsers();
  const displayName = users[currentUser]?.username || currentUser;
  const hr    = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';

  document.getElementById('greetMsg').textContent      = greet + ', ' + displayName + '!';
  document.getElementById('sideUser').textContent      = displayName;
  document.getElementById('avatarInitial').textContent = displayName.charAt(0).toUpperCase();
  document.getElementById('todayDate').textContent     = today.toLocaleDateString('en-PH', { weekday:'long', month:'long', day:'numeric', year:'numeric' });
  document.getElementById('tDate').value               = todayStr();
  document.getElementById('dayViewDate').value         = todayStr();

  const isDark = storage.getDark(currentUser);
  document.getElementById('darkBtn').textContent = isDark ? '☀️ Light Mode' : '🌙 Dark Mode';
  render();
}

// ===== DARK MODE =====
function toggleDark() {
  document.body.classList.toggle('dark');
  const isDark = document.body.classList.contains('dark');
  storage.setDark(currentUser, isDark);
  document.getElementById('darkBtn').textContent = isDark ? '☀️ Light Mode' : '🌙 Dark Mode';
  render();
}

// ===== SMART ALERT =====
function showSmartAlert() {
  const dueToday = tasks.filter(isDueToday);
  const overdue  = tasks.filter(isOverdue);
  const msgs = [];
  if (dueToday.length) msgs.push(dueToday.length + ' task' + (dueToday.length > 1 ? 's' : '') + ' due today');
  if (overdue.length)  msgs.push(overdue.length + ' overdue task' + (overdue.length > 1 ? 's' : ''));
  if (msgs.length) {
    document.getElementById('alertText').textContent = msgs.join('  |  ');
    document.getElementById('alertBar').style.display = 'flex';
  }
}

// ===== NAVIGATION =====
function showTab(name, el) {
  document.querySelectorAll('.tab').forEach(p => p.classList.remove('active'));
  const map = { dashboard:'tabDashboard', tasks:'tabTasks', calendar:'tabCalendar', analytics:'tabAnalytics', completed:'tabCompleted', history:'tabHistory' };
  const tab = document.getElementById(map[name]);
  if (tab) tab.classList.add('active');

  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  if (el) el.classList.add('active');

  if (name === 'calendar')  buildCal();
  if (name === 'completed') renderDone();
  if (name === 'analytics') renderAnalytics();
  if (name === 'history')   renderHistory();
  if (name === 'dashboard') render();
}

// ===== RECURRING TASKS =====
function scheduleRecurring() {
  const ts = todayStr();
  tasks.forEach(t => {
    if (!t.recurring || t.recurring === 'none') return;
    if (t.status === 'completed' || t.isRecurringInstance) return;
    const exists = tasks.find(x => x.recurringParent === t.id && x.date === ts);
    if (exists) return;
    const tDate = new Date(t.date);
    tDate.setHours(0, 0, 0, 0);
    if (tDate <= today) {
      tasks.push({
        ...t,
        id: Date.now() + Math.random(),
        date: ts, status: 'pending', completedAt: null,
        isRecurringInstance: true, recurringParent: t.id,
        name: t.name + ' (recurring)'
      });
    }
  });
  saveTasks();
}

// ===== TASK FORM =====
function cancelForm() {
  resetForm();
  showTab('dashboard', document.querySelector('.nav-btn'));
}

function resetForm() {
  document.getElementById('editId').value          = '';
  document.getElementById('formTitle').textContent = 'Add New Task';
  ['tName','tNotes','tStartTime','tEndTime'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('tTag').value       = '';
  document.getElementById('tRecurring').value = 'none';
  document.getElementById('tDate').value      = todayStr();
}

function openEditForm(id) {
  const t = tasks.find(x => x.id === id);
  if (!t) return;
  closeModalBtn();
  document.getElementById('editId').value          = id;
  document.getElementById('formTitle').textContent = 'Edit Task';
  document.getElementById('tName').value           = t.name;
  document.getElementById('tCat').value            = t.cat;
  document.getElementById('tDate').value           = t.date;
  document.getElementById('tPri').value            = t.priority;
  document.getElementById('tNotes').value          = t.notes || '';
  document.getElementById('tStartTime').value      = t.startTime || '';
  document.getElementById('tEndTime').value        = t.endTime || '';
  document.getElementById('tTag').value            = t.tag || '';
  document.getElementById('tRecurring').value      = t.recurring || 'none';
  showTab('tasks', document.querySelectorAll('.nav-btn')[1]);
}

function saveTask() {
  const n = document.getElementById('tName').value.trim();
  if (!n) { alert('Please enter a task name.'); return; }

  const editId = document.getElementById('editId').value;

  if (editId) {
    const t = tasks.find(x => x.id === Number(editId));
    if (t) {
      const oldName = t.name;
      t.name      = n;
      t.cat       = document.getElementById('tCat').value;
      t.date      = document.getElementById('tDate').value;
      t.priority  = document.getElementById('tPri').value;
      t.notes     = document.getElementById('tNotes').value.trim();
      t.startTime = document.getElementById('tStartTime').value;
      t.endTime   = document.getElementById('tEndTime').value;
      t.tag       = document.getElementById('tTag').value;
      t.recurring = document.getElementById('tRecurring').value;
      logAction('edit', 'Edited task: "' + oldName + '" > "' + n + '"');
    }
  } else {
    tasks.push({
      id: Date.now(),
      name: n,
      cat:       document.getElementById('tCat').value,
      date:      document.getElementById('tDate').value,
      priority:  document.getElementById('tPri').value,
      notes:     document.getElementById('tNotes').value.trim(),
      status:    'pending',
      created:   todayStr(),
      completedAt: null,
      startTime: document.getElementById('tStartTime').value,
      endTime:   document.getElementById('tEndTime').value,
      tag:       document.getElementById('tTag').value,
      recurring: document.getElementById('tRecurring').value,
      isRecurringInstance: false
    });
    logAction('add', 'Added task: "' + n + '"');
  }

  saveTasks();
  resetForm();
  render();
  showSmartAlert();
  showTab('dashboard', document.querySelector('.nav-btn'));
}

// ===== TASK ACTIONS =====
function toggleDone(id, event) {
  if (event) event.stopPropagation();
  const t = tasks.find(x => x.id === id);
  if (!t) return;
  t.status      = t.status === 'completed' ? 'pending' : 'completed';
  t.completedAt = t.status === 'completed' ? todayStr() : null;
  saveTasks();
  if (t.status === 'completed') logAction('complete', 'Completed: "' + t.name + '"');
  render();
  updateScoreMini();
}

function deleteTask(id, event) {
  if (event) event.stopPropagation();
  if (!confirm('Delete this task?')) return;
  const t = tasks.find(x => x.id === id);
  if (t) logAction('delete', 'Deleted: "' + t.name + '"');
  tasks = tasks.filter(x => x.id !== id);
  saveTasks();
  render();
  renderDone();
  closeModalBtn();
}

function clearDone() {
  if (!confirm('Remove all completed tasks?')) return;
  const count = tasks.filter(x => x.status === 'completed').length;
  tasks = tasks.filter(x => x.status !== 'completed');
  saveTasks(); render(); renderDone();
  logAction('delete', 'Cleared ' + count + ' completed task(s)');
}

function clearHistory() {
  if (!confirm('Clear all activity history?')) return;
  activityLog = [];
  saveLog();
  renderHistory();
}

// ===== RENDER DASHBOARD =====
function render() {
  const done  = tasks.filter(x => x.status === 'completed').length;
  const over  = tasks.filter(isOverdue).length;
  const pend  = tasks.length - done;
  const dueT  = tasks.filter(isDueToday);

  document.getElementById('sTotal').textContent = tasks.length;
  document.getElementById('sPend').textContent  = pend;
  document.getElementById('sDone').textContent  = done;
  document.getElementById('sOver').textContent  = over;
  document.getElementById('lPend').textContent  = pend;
  document.getElementById('lDone').textContent  = done;
  document.getElementById('lOver').textContent  = over;

  document.getElementById('overviewGrid').innerHTML = [
    { label:'Due Today', val:dueT.length },
    { label:'Pending',   val:pend },
    { label:'Completed', val:done },
    { label:'Overdue',   val:over }
  ].map(o => '<div class="overview-item"><div class="overview-item-label">' + o.label + '</div><div class="overview-item-val">' + o.val + '</div></div>').join('');

  const banner = document.getElementById('dueTodayBanner');
  if (dueT.length) {
    banner.style.display = 'flex';
    banner.innerHTML = '<strong>' + dueT.length + ' task' + (dueT.length > 1 ? 's' : '') + ' due today:</strong>&nbsp;' + dueT.map(t => '<em>' + esc(t.name) + '</em>').join(', ');
  } else { banner.style.display = 'none'; }

  const priF  = document.getElementById('filterPri').value;
  const catF  = document.getElementById('filterCat').value;
  const stF   = document.getElementById('filterStatus').value;
  const tagF  = document.getElementById('filterTag').value;
  const srch  = document.getElementById('searchInput').value.trim().toLowerCase();

  const filtered = [...tasks].filter(t => {
    if (priF && t.priority !== priF) return false;
    if (catF && t.cat !== catF) return false;
    if (stF === 'pending' && (t.status === 'completed' || isOverdue(t))) return false;
    if (stF === 'overdue' && !isOverdue(t)) return false;
    if (tagF && t.tag !== tagF) return false;
    if (srch && !t.name.toLowerCase().includes(srch) && !t.cat.toLowerCase().includes(srch) && !(t.tag || '').toLowerCase().includes(srch)) return false;
    return true;
  }).sort((a, b) => {
    if (a.status === 'completed' && b.status !== 'completed') return 1;
    if (a.status !== 'completed' && b.status === 'completed') return -1;
    return PRI_ORDER[a.priority] - PRI_ORDER[b.priority];
  });

  const list = document.getElementById('taskList');
  if (!filtered.length) {
    list.innerHTML = '<div class="empty">' + (tasks.length ? 'No tasks match your filters.' : 'No tasks yet. Click <strong>+ Add Task</strong> to begin!') + '</div>';
  } else {
    list.innerHTML = filtered.map(t => {
      const ov  = isOverdue(t);
      const dt  = isDueToday(t);
      const dl  = daysLabel(t);
      const dlC = ov ? ' over' : dt ? ' today' : '';
      const rowC = dt && t.status !== 'completed' ? ' due-today' : '';
      const tag = t.tag ? '<span class="task-tag">' + esc(t.tag) + '</span>' : '';
      const rec = t.recurring && t.recurring !== 'none' ? '<span class="rec-badge">' + t.recurring + '</span>' : '';
      const cd  = t.status !== 'completed' ? '<span class="countdown' + (ov ? ' over' : '') + '">' + getCountdown(t) + '</span>' : '';
      return '<div class="task-row' + rowC + '" onclick="openModal(' + t.id + ')">' +
        '<div class="chk' + (t.status === 'completed' ? ' done' : '') + '" onclick="toggleDone(' + t.id + ',event)"></div>' +
        '<div class="task-info"><div class="task-name' + (t.status === 'completed' ? ' done' : '') + '">' + esc(t.name) + tag + rec + '</div>' +
        '<div class="task-meta">' + esc(t.cat) + ' | ' + t.date + (t.startTime ? ' | ' + t.startTime + (t.endTime ? '-' + t.endTime : '') : '') + '</div></div>' +
        '<span class="badge ' + PRI_CLS[t.priority] + '">' + t.priority + '</span>' +
        cd +
        '<div class="days-left' + dlC + '">' + dl + '</div>' +
        '<div class="row-actions">' +
        '<button class="edit-btn" onclick="openEditForm(' + t.id + ');event.stopPropagation()" title="Edit">E</button>' +
        '<button class="del-btn" onclick="deleteTask(' + t.id + ',event)" title="Delete">X</button>' +
        '</div></div>';
    }).join('');
  }

  drawBar();
  drawDonut(pend - over, done, over);
  updateScoreMini();
}

// ===== CHARTS =====
function drawBar() {
  const pris = ['Urgent', 'High', 'Medium', 'Low'];
  const counts = pris.map(p => tasks.filter(t => t.priority === p).length);
  const max = Math.max(...counts, 1);
  document.getElementById('barChart').innerHTML = pris.map((p, i) =>
    '<div class="bar-col"><div class="bar-count">' + counts[i] + '</div>' +
    '<div class="bar-fill" style="height:' + Math.max(4, Math.round((counts[i] / max) * 80)) + 'px;background:' + PRI_COL[p] + '"></div>' +
    '<div class="bar-lbl">' + p.charAt(0) + '</div></div>'
  ).join('');
}

function drawDonut(pend, done, over) {
  const c = document.getElementById('donut');
  if (!c) return;
  const ctx   = c.getContext('2d');
  const total = pend + done + over || 1;
  ctx.clearRect(0, 0, 120, 120);
  let start = -Math.PI / 2;
  [[pend, '#7c3aed'], [done, '#059669'], [over, '#dc2626']].forEach(([v, col]) => {
    const angle = (v / total) * 2 * Math.PI;
    ctx.beginPath();
    ctx.moveTo(60, 60);
    ctx.arc(60, 60, 50, start, start + angle);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
    start += angle;
  });
  ctx.beginPath();
  ctx.arc(60, 60, 30, 0, 2 * Math.PI);
  ctx.fillStyle = document.body.classList.contains('dark') ? '#1a1040' : '#fff';
  ctx.fill();
  ctx.fillStyle = document.body.classList.contains('dark') ? '#ede9fe' : '#1e1033';
  ctx.font = 'bold 14px "DM Sans"';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tasks.length, 60, 60);
}

// ===== PRODUCTIVITY SCORE =====
function calcScore() {
  if (!tasks.length) return { score: 0, grade: '-', breakdown: [] };
  const done  = tasks.filter(x => x.status === 'completed').length;
  const over  = tasks.filter(isOverdue).length;
  const pend  = tasks.length - done;

  const completionRate = done / tasks.length;
  const overdueRate    = pend > 0 ? over / pend : 0;

  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    return d.toISOString().split('T')[0];
  });
  const consistencyCount = tasks.filter(t => t.status === 'completed' && last7.includes(t.completedAt)).length;
  const consistency = Math.min(consistencyCount / 7, 1);

  const raw   = Math.round(completionRate * 60 + consistency * 30 - overdueRate * 20);
  const score = Math.max(0, Math.min(100, raw));
  let grade = 'F';
  if (score >= 90) grade = 'A+';
  else if (score >= 80) grade = 'A';
  else if (score >= 70) grade = 'B';
  else if (score >= 60) grade = 'C';
  else if (score >= 50) grade = 'D';

  return {
    score, grade,
    breakdown: [
      { label: 'Completion Rate',      val: Math.round(completionRate * 100) + '%' },
      { label: 'Weekly Consistency',   val: consistencyCount + '/7 days' },
      { label: 'Overdue Tasks',        val: over },
    ]
  };
}

function updateScoreMini() {
  const { score } = calcScore();
  document.getElementById('scoreMiniVal').textContent  = score;
  document.getElementById('scoreMiniBar').style.width  = score + '%';
}

// ===== ANALYTICS =====
function renderAnalytics() {
  const { score, grade, breakdown } = calcScore();
  document.getElementById('prodScoreNum').textContent   = score;
  document.getElementById('prodScoreGrade').textContent = grade;
  document.getElementById('prodScoreBar').style.width   = score + '%';
  document.getElementById('prodScoreBreakdown').innerHTML = breakdown.map(b =>
    '<div class="score-factor"><span>' + b.label + '</span><span class="score-factor-val">' + b.val + '</span></div>'
  ).join('');

  const cats = ['Academic','Personal','Finance','Health','Business','Content','Marketing'];
  const catData = cats.map(cat => {
    const all  = tasks.filter(t => t.cat === cat);
    const done = all.filter(t => t.status === 'completed').length;
    return { cat, all: all.length, done, pct: all.length ? Math.round((done / all.length) * 100) : 0 };
  }).filter(c => c.all > 0);

  document.getElementById('catCompChart').innerHTML = catData.length
    ? catData.map(c =>
        '<div class="cat-comp-row">' +
        '<div class="cat-comp-label">' + c.cat + '</div>' +
        '<div class="cat-comp-bar-bg"><div class="cat-comp-bar-fill" style="width:' + c.pct + '%"></div></div>' +
        '<div class="cat-comp-pct">' + c.pct + '%</div></div>'
      ).join('')
    : '<div class="empty">No data yet</div>';

  const pris = ['Urgent','High','Medium','Low'];
  const priCounts = pris.map(p => tasks.filter(t => t.priority === p).length);
  const maxA = Math.max(...priCounts, 1);
  document.getElementById('analyticsBarChart').innerHTML = pris.map((p, i) =>
    '<div class="bar-col"><div class="bar-count">' + priCounts[i] + '</div>' +
    '<div class="bar-fill" style="height:' + Math.max(4, Math.round((priCounts[i] / maxA) * 80)) + 'px;background:' + PRI_COL[p] + '"></div>' +
    '<div class="bar-lbl">' + p + '</div></div>'
  ).join('');

  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (6 - i));
    return { date: d.toISOString().split('T')[0], label: d.toLocaleDateString('en', { weekday:'short' }) };
  });
  const weekly = last7.map(d => ({ ...d, count: tasks.filter(t => t.status === 'completed' && t.completedAt === d.date).length }));
  const maxW   = Math.max(...weekly.map(d => d.count), 1);
  document.getElementById('weeklyChart').innerHTML = weekly.map(d =>
    '<div class="bar-col"><div class="bar-count">' + d.count + '</div>' +
    '<div class="bar-fill" style="height:' + Math.max(4, Math.round((d.count / maxW) * 80)) + 'px;background:#7c3aed"></div>' +
    '<div class="bar-lbl">' + d.label + '</div></div>'
  ).join('');

  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const ds = d.toISOString().split('T')[0];
    if (tasks.some(t => t.status === 'completed' && t.completedAt === ds)) streak++;
    else break;
  }
  const recent = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (6 - i));
    return d.toISOString().split('T')[0];
  });
  document.getElementById('streakDisplay').innerHTML =
    '<div class="streak-num">' + streak + '</div>' +
    '<div class="streak-label">day streak</div>' +
    '<div class="streak-days">' + recent.map((ds, i) => {
      const active  = tasks.some(t => t.status === 'completed' && t.completedAt === ds);
      const isToday = i === 6;
      return '<div class="streak-day' + (active ? ' active' : '') + (isToday ? ' today-dot' : '') + '">' +
        new Date(ds + 'T12:00:00').toLocaleDateString('en', { weekday:'short' }).charAt(0) + '</div>';
    }).join('') + '</div>';
}

// ===== CALENDAR =====
function changeMonth(dir) { calMonthOffset += dir; buildCal(); }

function setCalView(view, btn) {
  calView = view;
  document.querySelectorAll('.vt').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('calMonthView').style.display = view === 'month' ? 'block' : 'none';
  document.getElementById('calDayView').style.display   = view === 'day' ? 'block' : 'none';
  if (view === 'day') buildDayView();
  else buildCal();
}

function buildCal() {
  const ref = new Date(today.getFullYear(), today.getMonth() + calMonthOffset, 1);
  const y = ref.getFullYear(), m = ref.getMonth();
  const first = new Date(y, m, 1);
  const last  = new Date(y, m + 1, 0);
  document.getElementById('calMonthLabel').textContent = ref.toLocaleDateString('en-PH', { month:'long', year:'numeric' });

  const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  let html = days.map(d => '<div class="cal-hdr">' + d + '</div>').join('');

  for (let i = 0; i < first.getDay(); i++) html += '<div></div>';
  for (let d = 1; d <= last.getDate(); d++) {
    const ds  = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    const isT = calMonthOffset === 0 && d === today.getDate();
    const dt  = tasks.filter(t => t.date === ds && t.status !== 'completed');
    const taskHtml = dt.slice(0, 2).map(t => '<div class="cal-task ' + PRI_CLS[t.priority] + '">' + esc(t.name) + '</div>').join('');
    html += '<div class="cal-day' + (isT ? ' today' : '') + '"><div class="cal-day-n">' + d + '</div>' +
      taskHtml + (dt.length > 2 ? '<div style="font-size:10px;color:var(--muted)">+' + (dt.length - 2) + ' more</div>' : '') + '</div>';
  }
  document.getElementById('calGrid').innerHTML = html;
}

function buildDayView() {
  const dateVal = document.getElementById('dayViewDate').value;
  if (!dateVal) return;
  const dayTasks  = tasks.filter(t => t.date === dateVal && t.status !== 'completed');
  const container = document.getElementById('timeBlockContainer');
  container.innerHTML = Array.from({ length: 24 }, (_, h) => {
    const hLabel   = h === 0 ? '12 AM' : h < 12 ? h + ' AM' : h === 12 ? '12 PM' : (h - 12) + ' PM';
    const hTasks   = dayTasks.filter(t => t.startTime && Number(t.startTime.split(':')[0]) === h);
    const allDay   = h === 8 ? dayTasks.filter(t => !t.startTime) : [];
    const combined = [...hTasks, ...allDay];
    return '<div class="time-hour"><div class="time-hour-label">' + hLabel + '</div><div class="time-hour-tasks">' +
      combined.map(t => '<div class="time-block-task ' + PRI_CLS[t.priority] + '" onclick="openModal(' + t.id + ')">' +
        esc(t.name) + (t.startTime ? ' (' + t.startTime + (t.endTime ? '-' + t.endTime : '') + ')' : ' (all day)') + '</div>'
      ).join('') + '</div></div>';
  }).join('');
}

// ===== COMPLETED =====
function renderDone() {
  const done = tasks.filter(x => x.status === 'completed');
  document.getElementById('doneSubtitle').textContent = done.length + ' task' + (done.length !== 1 ? 's' : '') + ' finished';
  const el = document.getElementById('doneList');
  if (!done.length) { el.innerHTML = '<div class="empty">No completed tasks yet.</div>'; return; }
  el.innerHTML = done.map(t =>
    '<div class="done-row">' +
    '<div class="done-check">✓</div>' +
    '<div style="flex:1"><div class="done-name">' + esc(t.name) + (t.tag ? '<span class="task-tag">' + esc(t.tag) + '</span>' : '') + '</div>' +
    '<div class="done-meta">' + esc(t.cat) + ' | Completed ' + (t.completedAt || '') + '</div>' +
    (t.notes ? '<div class="done-meta" style="font-style:italic">' + esc(t.notes) + '</div>' : '') + '</div>' +
    '<span class="badge ' + PRI_CLS[t.priority] + '">' + t.priority + '</span>' +
    '<button class="del-btn" onclick="deleteTask(' + t.id + ',event)">X</button>' +
    '</div>'
  ).join('');
}

// ===== HISTORY =====
function renderHistory() {
  const el = document.getElementById('historyList');
  if (!activityLog.length) { el.innerHTML = '<div class="empty">No activity yet.</div>'; return; }
  const emoji = { add:'+', edit:'E', complete:'✓', delete:'D' };
  el.innerHTML = activityLog.map(entry => {
    const dt = new Date(entry.time);
    const timeStr = dt.toLocaleDateString('en-PH', { month:'short', day:'numeric', year:'numeric' }) +
      ' ' + dt.toLocaleTimeString('en-PH', { hour:'2-digit', minute:'2-digit' });
    return '<div class="history-row">' +
      '<div class="history-icon">' + (emoji[entry.type] || '+') + '</div>' +
      '<div><div class="history-text">' + esc(entry.text) + '</div><div class="history-time">' + timeStr + '</div></div>' +
      '</div>';
  }).join('');
}

// ===== MODAL =====
function openModal(id) {
  const t = tasks.find(x => x.id === id);
  if (!t) return;
  modalTaskId = id;
  document.getElementById('modalBadge').className      = 'badge ' + PRI_CLS[t.priority];
  document.getElementById('modalBadge').textContent    = t.priority;
  document.getElementById('modalTitle').textContent    = t.name;
  document.getElementById('modalMeta').textContent     = t.cat + '  |  Due: ' + t.date + (t.status === 'completed' ? '  |  Completed' : '');
  document.getElementById('modalCountdown').textContent = getCountdown(t);
  document.getElementById('modalTimeBlock').textContent = t.startTime ? 'Time Block: ' + t.startTime + (t.endTime ? '-' + t.endTime : '') : '';
  document.getElementById('modalTag').textContent      = t.tag ? 'Tag: ' + t.tag : '';
  document.getElementById('modalNotes').textContent    = t.notes || '(No notes)';
  document.getElementById('modalToggleBtn').textContent = t.status === 'completed' ? 'Mark Pending' : 'Mark Complete';
  document.getElementById('modalOverlay').classList.add('open');
}

function closeModal(e) { if (e.target === document.getElementById('modalOverlay')) closeModalBtn(); }
function closeModalBtn() { document.getElementById('modalOverlay').classList.remove('open'); modalTaskId = null; }
function modalToggle()  { if (!modalTaskId) return; toggleDone(modalTaskId, null); openModal(modalTaskId); renderDone(); }
function modalEdit()    { if (!modalTaskId) return; openEditForm(modalTaskId); }
function modalDelete()  { if (!modalTaskId) return; deleteTask(modalTaskId, null); }

// ===== EXPORT =====
function exportData() {
  const { score } = calcScore();
  const data = {
    exportedAt: new Date().toISOString(),
    user: currentUser,
    tasks,
    activityLog,
    stats: { total: tasks.length, completed: tasks.filter(x => x.status === 'completed').length, overdue: tasks.filter(isOverdue).length, score }
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = 'smartcal_' + currentUser + '_' + todayStr() + '.json';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
  logAction('add', 'Exported data as JSON');
}

// ===== KEYBOARD =====
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModalBtn(); });
document.getElementById('liUsername').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
document.getElementById('liPassword').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
document.getElementById('suConfirm').addEventListener('keydown',  e => { if (e.key === 'Enter') doSignup(); });

// ===== BOOT — Login page first =====
(function init() {
  const session = storage.getSession();
  const users   = storage.getUsers();
  if (session && users[session]) {
    launchApp(session);
  } else {
    // Always show login first; signup is reached via the link
    showAuth('login');
  }
})();