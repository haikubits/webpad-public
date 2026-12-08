// Serialize note mutations so concurrent pages never overwrite unrelated notes.
let operations = Promise.resolve();
let sessionOperations = Promise.resolve();
const selectionMenuId = 'webpad-new-note-from-selection';
const currentNoteMenuId = 'webpad-append-selection';
const extensionOrigin = `chrome-extension://${chrome.runtime.id}`;
const notebookTypes = new Set(['webpad:load', 'webpad:create', 'webpad:save', 'webpad:append', 'webpad:rename', 'webpad:delete']);
const views = new Set(['open', 'minimized', 'closed']);

// Content scripts share a renderer process with the website, so only extension pages may read notes.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  .catch(error => console.error('Webpad could not restrict note storage to extension pages.', error));

function newNote(notes, text = '') {
  let number = 1;
  while (notes.some(note => note.title === `Note ${number}`)) number++;
  return { id: crypto.randomUUID(), title: `Note ${number}`, text };
}

async function readNotebook() {
  const data = await chrome.storage.local.get(['webpadNotebook', 'webpadNote']);
  if (data.webpadNotebook !== undefined) {
    const book = data.webpadNotebook;
    if (!Number.isSafeInteger(book?.revision) || !Array.isArray(book.notes) || !book.notes.length ||
        book.notes.some(note => !note || typeof note.id !== 'string' || !note.id ||
          typeof note.title !== 'string' || typeof note.text !== 'string') ||
        new Set(book.notes.map(note => note.id)).size !== book.notes.length) {
      throw new Error('Saved notes are invalid. No changes were made.');
    }
    return book;
  }
  if (data.webpadNote !== undefined && typeof data.webpadNote?.text !== 'string') {
    throw new Error('The previous note could not be read. No changes were made.');
  }
  const notebook = { revision: 1, notes: [newNote([], data.webpadNote?.text ?? '')] };
  // Keep the old storage key as a migration backup.
  await chrome.storage.local.set({ webpadNotebook: notebook });
  return notebook;
}

async function updateNotebook(message) {
  const notebook = await readNotebook();
  if (message.type === 'webpad:load') return { notebook };
  let noteId = message.noteId;
  if (message.type === 'webpad:append' && noteId === undefined) {
    const { webpadActiveNote } = await chrome.storage.local.get(['webpadActiveNote']);
    noteId = notebook.notes.some(note => note.id === webpadActiveNote)
      ? webpadActiveNote : notebook.notes[0].id;
  }
  let selected = notebook.notes.find(note => note.id === noteId);
  if (message.type === 'webpad:create') {
    if (message.text !== undefined && typeof message.text !== 'string') {
      throw new Error('Invalid note text.');
    }
    selected = newNote(notebook.notes, message.text ?? '');
    notebook.notes.push(selected);
  } else {
    if (typeof noteId !== 'string' || !noteId || noteId.length > 100) {
      throw new Error('Invalid note ID.');
    }
    if (!selected) {
      if (message.type !== 'webpad:save' || message.restore !== true) {
        const error = new Error('This note was deleted in another tab.');
        error.code = 'NOTE_DELETED';
        throw error;
      }
      if (typeof message.title !== 'string' || !message.title.trim() || message.title.length > 80) {
        throw new Error('A restored note needs a name of 1 to 80 characters.');
      }
      selected = { id: noteId, title: message.title, text: '' };
      notebook.notes.push(selected);
    }
    if (message.type === 'webpad:save') {
      if (typeof message.text !== 'string') throw new Error('Invalid note text.');
      selected.text = message.text;
    } else if (message.type === 'webpad:append') {
      if (typeof message.text !== 'string' || !message.text.length ||
          (message.baseText !== undefined && typeof message.baseText !== 'string')) {
        throw new Error('Invalid selection text.');
      }
      const base = message.baseText ?? selected.text;
      selected.text = base + (base ? '\n\n' : '') + message.text;
    } else if (message.type === 'webpad:rename') {
      if (typeof message.title !== 'string' || !message.title.trim() || message.title.trim().length > 80) {
        throw new Error('Note names must contain 1 to 80 characters.');
      }
      selected.title = message.title.trim();
    } else if (message.type === 'webpad:delete') {
      notebook.notes = notebook.notes.filter(note => note.id !== noteId);
      if (!notebook.notes.length) notebook.notes.push(newNote([]));
    }
  }
  notebook.revision++;
  await chrome.storage.local.set({
    webpadNotebook: notebook,
    ...(['webpad:create', 'webpad:append'].includes(message.type) && message.open === true
      ? { webpadActiveNote: selected.id, webpadView: 'open' } : {})
  });
  return { notebook, noteId: selected.id };
}

function queueNotebook(message) {
  const run = () => updateNotebook(message);
  operations = operations.then(run, run);
  return operations;
}

function withSession(task) {
  const run = () => task();
  sessionOperations = sessionOperations.then(run, run);
  return sessionOperations;
}

function isShell(sender) {
  return sender.id === chrome.runtime.id && Number.isInteger(sender.tab?.id) &&
    sender.frameId === 0 && sender.origin !== extensionOrigin;
}

function isEditorPage(sender) {
  if (sender.id !== chrome.runtime.id || sender.origin !== extensionOrigin || typeof sender.url !== 'string') return false;
  try {
    return new URL(sender.url).pathname === '/editor.html';
  } catch {
    return false;
  }
}

// Webpages can embed editor.html, so an embedded editor is trusted only after presenting a shell-issued grant.
async function isTrustedEditor(sender) {
  if (!isEditorPage(sender)) return false;
  if (sender.tab) {
    if (sender.frameId === 0) return true;
    const { webpadEditors = {} } = await chrome.storage.session.get('webpadEditors');
    return Object.hasOwn(webpadEditors, sender.documentId) && webpadEditors[sender.documentId].tabId === sender.tab.id;
  }
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'], documentIds: [sender.documentId] });
  return contexts.length > 0;
}

function issueGrant(tabId) {
  return withSession(async () => {
    const { webpadGrants = {} } = await chrome.storage.session.get('webpadGrants');
    const now = Date.now();
    for (const [grant, entry] of Object.entries(webpadGrants)) {
      if (entry.expires <= now) delete webpadGrants[grant];
    }
    const grant = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    webpadGrants[grant] = { tabId, expires: now + 60000 };
    await chrome.storage.session.set({ webpadGrants });
    return grant;
  });
}

function authorizeEditor(grant, sender) {
  return withSession(async () => {
    const data = await chrome.storage.session.get(['webpadGrants', 'webpadEditors', 'webpadTabEditors']);
    const grants = data.webpadGrants || {};
    const valid = typeof grant === 'string' && /^[0-9a-f]{32}$/.test(grant) && Object.hasOwn(grants, grant);
    const entry = valid ? grants[grant] : null;
    if (entry) delete grants[grant];
    if (!entry || entry.expires <= Date.now() || entry.tabId !== sender.tab.id || typeof sender.documentId !== 'string') {
      if (entry) await chrome.storage.session.set({ webpadGrants: grants });
      throw new Error('This notepad was not opened by Webpad.');
    }
    const editors = data.webpadEditors || {};
    const tabEditors = data.webpadTabEditors || {};
    delete editors[tabEditors[sender.tab.id]];
    editors[sender.documentId] = { tabId: sender.tab.id };
    tabEditors[sender.tab.id] = sender.documentId;
    await chrome.storage.session.set({ webpadGrants: grants, webpadEditors: editors, webpadTabEditors: tabEditors });
  });
}

function validLayout(layout) {
  return Boolean(layout) && typeof layout === 'object' &&
    ['left', 'top', 'width', 'height'].every(key => Number.isFinite(layout[key]) && Math.abs(layout[key]) <= 100000);
}

async function loadShellState() {
  const data = await chrome.storage.local.get(['webpadView', 'webpadLayout']);
  return {
    view: views.has(data.webpadView) ? data.webpadView : 'minimized',
    layout: validLayout(data.webpadLayout) ? data.webpadLayout : null
  };
}

async function saveShellState(message) {
  const update = {};
  if (message.view !== undefined) {
    if (!views.has(message.view)) throw new Error('Invalid view.');
    update.webpadView = message.view;
  }
  if (message.layout !== undefined) {
    if (!validLayout(message.layout)) throw new Error('Invalid layout.');
    const { left, top, width, height } = message.layout;
    update.webpadLayout = { left, top, width, height };
  }
  if (!Object.keys(update).length) throw new Error('Nothing to save.');
  await chrome.storage.local.set(update);
  return {};
}

function forbidden() {
  const error = new Error('This part of the page cannot access Webpad notes.');
  error.code = 'FORBIDDEN';
  return Promise.reject(error);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  const type = message?.type;
  let task;
  if (notebookTypes.has(type)) {
    task = isTrustedEditor(sender).then(trusted => trusted ? queueNotebook(message) : forbidden());
  } else if (type === 'webpad:authorize') {
    task = isEditorPage(sender) && sender.tab && sender.frameId !== 0
      ? authorizeEditor(message.grant, sender).then(() => ({})) : forbidden();
  } else if (type === 'webpad:grant') {
    task = isShell(sender) ? issueGrant(sender.tab.id).then(grant => ({ grant })) : forbidden();
  } else if (type === 'webpad:shell-load') {
    task = isShell(sender) ? loadShellState() : forbidden();
  } else if (type === 'webpad:shell-save') {
    task = isShell(sender) ? saveShellState(message) : forbidden();
  } else if (type === 'webpad:open-panel') {
    // Opening the side panel requires the user's click, so it must not wait on other work.
    task = isShell(sender) ? chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(() => ({})) : forbidden();
  } else {
    return;
  }
  task.then(
    result => respond({ ok: true, ...result }),
    error => {
      if (error.code === 'FORBIDDEN') console.warn(`Webpad rejected an unauthorized ${type} request.`);
      else console.error('Webpad could not complete a request.', error);
      respond({ ok: false, error: error.message, code: error.code });
    }
  );
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  withSession(async () => {
    const data = await chrome.storage.session.get(['webpadEditors', 'webpadTabEditors']);
    const editors = data.webpadEditors || {};
    const tabEditors = data.webpadTabEditors || {};
    for (const [documentId, entry] of Object.entries(editors)) {
      if (entry.tabId === tabId) delete editors[documentId];
    }
    delete tabEditors[tabId];
    await chrome.storage.session.set({ webpadEditors: editors, webpadTabEditors: tabEditors });
  }).catch(error => console.error('Webpad could not clean up a closed tab.', error));
});

function confirmed(result) {
  if (!result?.ok) {
    const error = new Error(result?.error || 'Webpad did not confirm the action. Check the note before retrying.');
    error.retained = result?.retained === true;
    throw error;
  }
}

async function ensureShell(tabId) {
  const [context] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => Boolean(globalThis.__webpadMounted)
  });
  if (!context?.result) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  }
}

async function clearTabError(tabId) {
  await chrome.action.setBadgeText({ tabId, text: '' });
  await chrome.action.setTitle({ tabId, title: 'Show or hide Webpad' });
}

async function sendToShell(tabId, message) {
  await ensureShell(tabId);
  confirmed(await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }));
}

// Captured text goes straight to the verified editor document, never through the page shell.
async function prepareEditor(tabId) {
  await sendToShell(tabId, { type: 'webpad:prepare' });
  const { webpadTabEditors = {} } = await chrome.storage.session.get('webpadTabEditors');
  const documentId = webpadTabEditors[tabId];
  if (typeof documentId !== 'string') throw new Error('Webpad could not verify its notepad on this page.');
  return documentId;
}

async function deliverToEditor(tabId, documentId, message) {
  confirmed(await chrome.tabs.sendMessage(tabId, message, { documentId }));
  await clearTabError(tabId);
}

async function showTabError(tabId, title) {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#a24935' });
  await chrome.action.setBadgeText({ tabId, text: '!' });
  await chrome.action.setTitle({ tabId, title });
}

function canHostWebpad(url) {
  return typeof url === 'string' && /^(https?|file):/i.test(url) &&
    !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)([/?#]|$)/i.test(url);
}

chrome.action.onClicked.addListener(async tab => {
  if (!tab.id) return;
  if (!canHostWebpad(tab.url)) {
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } catch (error) {
      console.warn('Webpad could not open the side panel.', error);
      await showTabError(tab.id, 'Webpad cannot open on this page. Open it from Chrome\u2019s side panel menu.');
    }
    return;
  }
  try {
    await sendToShell(tab.id, { type: 'webpad:toggle' });
    await clearTabError(tab.id);
  } catch (error) {
    console.warn('Webpad is unavailable on this page.', error);
    await showTabError(tab.id, 'Webpad cannot run on this page. Open your notes from Chrome\u2019s side panel menu. For local files, enable "Allow access to file URLs" in extension settings.');
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    if (chrome.runtime.lastError) {
      console.error('Webpad could not reset its context menu.', chrome.runtime.lastError.message);
      return;
    }
    const parentId = 'webpad-send-selection';
    for (const item of [
      { id: parentId, title: 'Send to Webpad' },
      { id: currentNoteMenuId, parentId, title: 'Current note' },
      { id: selectionMenuId, parentId, title: 'New note' }
    ]) {
      chrome.contextMenus.create({
        ...item,
        contexts: ['selection'],
        documentUrlPatterns: ['http://*/*', 'https://*/*', 'file://*/*']
      }, () => {
        if (chrome.runtime.lastError) {
          console.error('Webpad could not create its context menu.', chrome.runtime.lastError.message);
        }
      });
    }
  });
});

async function captureSelection(info, tab) {
  if (![selectionMenuId, currentNoteMenuId].includes(info.menuItemId)) return;
  if (!tab?.id) {
    console.error('Webpad could not capture a selection without a browser tab.');
    return;
  }
  let saved = false;
  let currentNoteRequestSent = false;
  const append = info.menuItemId === currentNoteMenuId;
  try {
    if (typeof info.selectionText !== 'string' || !info.selectionText.length) {
      throw new Error('No selected text was provided.');
    }
    if (append) {
      let documentId;
      try {
        documentId = await prepareEditor(tab.id);
      } catch (error) {
        console.warn('Webpad cannot display here; appending to the last selected saved note.', error);
      }
      if (documentId) {
        currentNoteRequestSent = true;
        await deliverToEditor(tab.id, documentId, { type: 'webpad:append-selection', text: info.selectionText });
        return;
      }
    }
    const result = await queueNotebook({
      type: append ? 'webpad:append' : 'webpad:create', text: info.selectionText, open: true
    });
    saved = true;
    if (append) {
      await showTabError(tab.id, 'Selection appended to the last selected note. Webpad cannot open on this page; open it on a regular website or in the side panel to view the note.');
      return;
    }
    const documentId = await prepareEditor(tab.id);
    await deliverToEditor(tab.id, documentId, {
      type: 'webpad:open-note', noteId: result.noteId, notebook: result.notebook
    });
  } catch (error) {
    console.error(saved ? 'Webpad saved the selection but could not display it.' : 'Webpad could not save the selection.', error);
    let title = 'Could not save the selection. Please try again; your existing notes are unchanged.';
    if (saved) {
      title = 'Selection saved as a new note. Webpad could not open on this page; open it on a regular website or in the side panel to view the note.';
    } else if (error.retained) {
      title = 'Could not save the selection. Appended text is kept as an unsaved draft in Webpad; use Retry or copy it.';
    } else if (currentNoteRequestSent) {
      title = 'Could not confirm the append. Check the current note in Webpad before retrying.';
    }
    await showTabError(tab.id, title);
  }
}

chrome.contextMenus.onClicked.addListener(captureSelection);
