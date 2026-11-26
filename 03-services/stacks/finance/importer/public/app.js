'use strict';

const state = {
  csrf: null,
  accounts: [],
  selectedFiles: [],
  previewId: null,
  preview: null,
  mappings: {},
  busy: false,
};

const ERROR_MESSAGES = {
  invalid_password: 'Incorrect password.',
  too_many_attempts: 'Too many attempts. Wait a few minutes and try again.',
  unauthorized: 'Your session expired. Sign in again.',
  invalid_csrf: 'The page is out of date. Reload and try again.',
  no_files: 'Choose at least one CSV file.',
  file_too_large: 'A file is larger than the configured upload limit.',
  upload_limit_exceeded: 'Too many files or the upload is too large.',
  actual_unavailable: 'Could not reach Actual Budget. Check the server and try again.',
  preview_expired: 'This preview expired. Upload the files again.',
  import_in_progress: 'An import is already running. Wait for it to finish.',
  import_failed: 'The import did not complete. Check the server logs and try again.',
  internal_error: 'Unexpected server error.',
};

function $(id) {
  return document.getElementById(id);
}

function errorText(code, fallback) {
  return ERROR_MESSAGES[code] || fallback || code || 'Something went wrong.';
}

async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  let body = options.body;

  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  if (state.csrf && method !== 'GET' && method !== 'HEAD') {
    headers['x-csrf-token'] = state.csrf;
  }

  const response = await fetch(path, {
    method,
    headers,
    body,
    credentials: 'same-origin',
    cache: 'no-store',
  });

  let data = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  }

  if (!response.ok) {
    const err = new Error((data && data.error) || `HTTP ${response.status}`);
    err.status = response.status;
    err.code = data && data.error;
    err.detail = data && data.detail;
    throw err;
  }

  return data;
}

function showLogin(message) {
  state.csrf = null;
  state.previewId = null;
  state.preview = null;
  state.mappings = {};
  $('app-view').hidden = true;
  $('login-view').hidden = false;
  $('login-error').textContent = message || '';
  $('password').value = '';
  $('password').focus();
}

function showApp() {
  $('login-view').hidden = true;
  $('app-view').hidden = false;
}

function setBusy(busy) {
  state.busy = busy;
  $('preview-button').disabled = busy || state.selectedFiles.length === 0;
  $('clear-button').disabled = busy || state.selectedFiles.length === 0;
  $('login-button').disabled = busy;
  refreshImportButton();
}

function updateConnectionStatus(text, isError) {
  const node = $('connection-status');
  node.textContent = text;
  node.classList.toggle('error', Boolean(isError));
}

async function loadAccounts() {
  try {
    const data = await api('/api/accounts');
    state.accounts = Array.isArray(data.accounts) ? data.accounts : [];
    updateConnectionStatus(
      state.accounts.length
        ? `Connected to Actual · ${state.accounts.length} open account${state.accounts.length === 1 ? '' : 's'}`
        : 'Connected to Actual · no open accounts found',
      false,
    );
  } catch (err) {
    state.accounts = [];
    if (err.status === 401) {
      showLogin(errorText('unauthorized'));
      return;
    }
    updateConnectionStatus(
      'Could not reach Actual Budget yet. The importer will retry when you preview a file.',
      true,
    );
  }
}

function accountName(accountId) {
  const account = state.accounts.find((item) => item.id === accountId);
  if (account) return account.name;
  if (!accountId) return '—';
  return `Unknown account (${String(accountId).slice(0, 8)}…)`;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function formatPeriod(start, end, fallback) {
  if (start && end) return `${start} → ${end}`;
  if (fallback) return fallback;
  if (start) return start;
  return '—';
}

function statusLabel(status) {
  const labels = {
    imported: 'Imported',
    already_present: 'Already present',
    error: 'Error',
    needs_account: 'Account mapping required',
  };
  return labels[status] || status || '—';
}

function statusClass(status) {
  return `status-${String(status || '').replace(/[^a-z_]/gi, '')}`;
}

function createElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createPill(text, kind) {
  return createElement('span', `pill ${kind || ''}`.trim(), text);
}

function renderSelectedFiles() {
  const list = $('selected-files');
  list.replaceChildren();
  for (const file of state.selectedFiles) {
    list.append(createElement('li', '', file.name));
  }
  $('preview-button').disabled = state.busy || state.selectedFiles.length === 0;
  $('clear-button').disabled = state.busy || state.selectedFiles.length === 0;
}

function addFiles(fileList) {
  const incoming = Array.from(fileList || []);
  const next = [...state.selectedFiles];
  let rejected = 0;

  for (const file of incoming) {
    const isCsv = /\.csv$/i.test(file.name) || file.type === 'text/csv';
    if (!isCsv || file.size === 0) {
      rejected += 1;
      continue;
    }
    if (next.some((item) => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) {
      continue;
    }
    next.push(file);
  }

  state.selectedFiles = next;
  $('upload-error').textContent = rejected
    ? `${rejected} file${rejected === 1 ? ' was' : 's were'} skipped because it was empty or not a CSV.`
    : '';
  renderSelectedFiles();
}

function clearSelection() {
  state.selectedFiles = [];
  $('file-input').value = '';
  $('upload-error').textContent = '';
  renderSelectedFiles();
}

function clearPreview() {
  state.previewId = null;
  state.preview = null;
  state.mappings = {};
  $('preview-section').hidden = true;
  $('preview-files').replaceChildren();
  $('import-error').textContent = '';
}

async function previewFiles() {
  if (!state.selectedFiles.length || state.busy) return;

  setBusy(true);
  $('upload-error').textContent = '';
  $('result-section').hidden = true;

  const form = new FormData();
  for (const file of state.selectedFiles) {
    form.append('files', file, file.name);
  }

  try {
    const data = await api('/api/preview', { method: 'POST', body: form });
    state.previewId = data.previewId;
    state.preview = data;
    state.mappings = {};
    renderPreview();
    $('preview-section').hidden = false;
    $('preview-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    if (err.status === 401) {
      showLogin(errorText('unauthorized'));
    } else {
      $('upload-error').textContent = errorText(err.code, err.message);
    }
  } finally {
    setBusy(false);
  }
}

function currentMappings() {
  const mappings = {};
  for (const [ibanFp, accountId] of Object.entries(state.mappings)) {
    if (ibanFp && accountId) mappings[ibanFp] = accountId;
  }
  return mappings;
}

async function remapPreview() {
  if (!state.previewId || state.busy) return;

  setBusy(true);
  $('import-error').textContent = '';
  try {
    const data = await api('/api/preview/remap', {
      method: 'POST',
      body: { previewId: state.previewId, mappings: currentMappings() },
    });
    state.preview = data;
    renderPreview();
  } catch (err) {
    if (err.status === 401) {
      showLogin(errorText('unauthorized'));
    } else {
      $('import-error').textContent = errorText(err.code, err.message);
    }
  } finally {
    setBusy(false);
  }
}

function refreshImportButton() {
  const button = $('import-button');
  if (!state.preview || !Array.isArray(state.preview.files)) {
    button.disabled = true;
    button.textContent = 'Import new transactions';
    return;
  }

  const files = state.preview.files.filter((file) => !file.error);
  const totalNew = files.reduce((sum, file) => sum + (file.newCount || 0), 0);
  const allMapped = files.length > 0 && files.every((file) => Boolean(file.accountId));
  button.disabled = state.busy || !allMapped || totalNew === 0;
  button.textContent = totalNew > 0 ? `Import ${totalNew} new transaction${totalNew === 1 ? '' : 's'}` : 'Nothing new to import';
}

function renderPreview() {
  const container = $('preview-files');
  container.replaceChildren();

  if (!state.preview || !Array.isArray(state.preview.files)) {
    refreshImportButton();
    return;
  }

  for (const file of state.preview.files) {
    const item = createElement('div', 'preview-item');

    const head = createElement('div', 'preview-head');
    head.append(createElement('span', 'preview-name', file.fileName));
    if (file.error) head.append(createPill('Parse error', 'error'));
    else if (file.needsAccount) head.append(createPill('Needs account', 'present'));
    else head.append(createPill(accountName(file.accountId), ''));
    item.append(head);

    const meta = createElement(
      'div',
      'preview-meta',
      `${formatPeriod(file.periodStart, file.periodEnd, file.fileDate)} · ${file.rowCount} row${file.rowCount === 1 ? '' : 's'}`,
    );
    item.append(meta);

    if (file.error) {
      item.append(createElement('div', 'error', file.error));
    } else if (file.needsAccount) {
      const row = createElement('div', 'account-row');
      row.append(createElement('label', '', `Map ${file.ibanMasked || 'this IBAN'} to an Actual account`));
      const select = document.createElement('select');
      select.dataset.ibanFp = file.ibanFp;
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Choose account…';
      select.append(placeholder);
      for (const account of [...state.accounts].sort((a, b) => a.name.localeCompare(b.name))) {
        const option = document.createElement('option');
        option.value = account.id;
        option.textContent = account.name;
        select.append(option);
      }
      select.value = state.mappings[file.ibanFp] || '';
      select.disabled = state.busy;
      select.addEventListener('change', () => {
        if (select.value) state.mappings[file.ibanFp] = select.value;
        else delete state.mappings[file.ibanFp];
        remapPreview();
      });
      row.append(select);
      item.append(row);
    } else {
      const counts = createElement('div', 'counts');
      counts.append(createPill(`${file.newCount || 0} new`, 'new'));
      counts.append(createPill(`${file.alreadyPresent || 0} already present`, 'present'));
      if (file.statementAlreadyImported) {
        counts.append(createPill('Exact statement already recorded', 'present'));
      }
      item.append(counts);
    }

    container.append(item);
  }

  refreshImportButton();
}

async function runImport() {
  if (!state.previewId || state.busy) return;

  setBusy(true);
  $('import-error').textContent = '';
  try {
    const data = await api('/api/import', {
      method: 'POST',
      body: { previewId: state.previewId, mappings: currentMappings() },
    });
    renderResult(data);
    clearPreview();
    clearSelection();
    await loadHistory();
  } catch (err) {
    if (err.status === 401) {
      showLogin(errorText('unauthorized'));
    } else {
      $('import-error').textContent = errorText(err.code, err.message);
    }
  } finally {
    setBusy(false);
  }
}

function renderResult(result) {
  const container = $('result-files');
  container.replaceChildren();

  const files = Array.isArray(result.results) ? result.results : [];
  if (!files.length) {
    container.append(createElement('p', 'muted', 'No files were processed.'));
  }

  for (const file of files) {
    const item = createElement('div', 'preview-item');
    const head = createElement('div', 'preview-head');
    head.append(createElement('span', 'preview-name', file.fileName));
    head.append(createPill(statusLabel(file.status), file.status === 'error' ? 'error' : file.status === 'already_present' ? 'present' : 'new'));
    item.append(head);

    if (file.error) {
      item.append(createElement('div', 'error', file.error));
    }

    const counts = createElement('div', 'counts');
    counts.append(createPill(`${file.added || 0} added`, 'new'));
    counts.append(createPill(`${file.alreadyPresent || 0} already present`, 'present'));
    if (file.updated) counts.append(createPill(`${file.updated} updated`, ''));
    item.append(counts);

    container.append(item);
  }

  $('result-section').hidden = false;
  $('result-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadHistory() {
  const body = $('history-body');
  body.replaceChildren();
  const loadingRow = document.createElement('tr');
  const loadingCell = createElement('td', 'muted', 'Loading…');
  loadingCell.colSpan = 7;
  loadingRow.append(loadingCell);
  body.append(loadingRow);

  try {
    const data = await api('/api/history?limit=50');
    const history = Array.isArray(data.history) ? data.history : [];
    body.replaceChildren();

    if (!history.length) {
      const row = document.createElement('tr');
      const cell = createElement('td', 'muted', 'No imports recorded yet.');
      cell.colSpan = 7;
      row.append(cell);
      body.append(row);
      return;
    }

    for (const entry of history) {
      const row = document.createElement('tr');
      row.append(createElement('td', '', formatDate(entry.imported_at)));
      row.append(createElement('td', '', accountName(entry.account_id)));
      row.append(createElement('td', '', formatPeriod(entry.period_start, entry.period_end, entry.file_date)));
      row.append(createElement('td', '', entry.row_count));
      row.append(createElement('td', '', entry.added_count));
      row.append(createElement('td', '', entry.already_present));
      row.append(createElement('td', statusClass(entry.status), statusLabel(entry.status)));
      body.append(row);
    }
  } catch (err) {
    body.replaceChildren();
    if (err.status === 401) {
      showLogin(errorText('unauthorized'));
      return;
    }
    const row = document.createElement('tr');
    const cell = createElement('td', 'error', errorText(err.code, err.message));
    cell.colSpan = 7;
    row.append(cell);
    body.append(row);
  }
}

async function init() {
  try {
    const session = await api('/api/session');
    if (session.authenticated) {
      state.csrf = session.csrf;
      showApp();
      await Promise.all([loadAccounts(), loadHistory()]);
    } else {
      showLogin('');
    }
  } catch {
    showLogin('Could not reach the importer. Reload the page.');
  }
}

function bindEvents() {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.busy) return;
    const password = $('password').value;
    if (!password) return;

    setBusy(true);
    $('login-error').textContent = '';
    try {
      const data = await api('/api/login', { method: 'POST', body: { password } });
      state.csrf = data.csrf;
      $('password').value = '';
      showApp();
      await Promise.all([loadAccounts(), loadHistory()]);
    } catch (err) {
      $('login-error').textContent = errorText(err.code, err.message);
      $('password').select();
    } finally {
      setBusy(false);
    }
  });

  $('logout-button').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST', body: {} });
    } catch {
      // Ignore failures; the cookie is cleared client-side by showing login.
    }
    showLogin('');
  });

  const dropzone = $('dropzone');
  const fileInput = $('file-input');

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fileInput.click();
    }
  });
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('dragover');
    addFiles(event.dataTransfer?.files);
  });
  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  $('preview-button').addEventListener('click', previewFiles);
  $('clear-button').addEventListener('click', clearSelection);
  $('import-button').addEventListener('click', runImport);
  $('cancel-preview-button').addEventListener('click', clearPreview);
  $('refresh-history').addEventListener('click', loadHistory);
}

bindEvents();
init();
