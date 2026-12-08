(() => {
  // In a webpage, Webpad's page shell embeds this extension page; in the side panel it is top-level.
  const embedded = window.parent !== window;
  const workerUrl = chrome.runtime.getURL('background.js');

  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  }

  function icon(paths) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  const previewToggle = element('button', {
    type: 'button', class: 'preview-toggle', 'aria-label': 'Markdown preview',
    'aria-pressed': 'false', 'aria-controls': 'webpad-preview', title: 'Preview Markdown', disabled: ''
  }, 'Preview');
  const note = element('textarea', {
    'aria-label': 'Your quick note', placeholder: 'A thought, a link, a little reminder...',
    spellcheck: 'true', disabled: ''
  });
  const preview = element('div', {
    class: 'preview', id: 'webpad-preview', role: 'region',
    'aria-label': 'Rendered Markdown', tabindex: '0', hidden: ''
  });
  const tabs = element('div', { class: 'note-tabs', role: 'tablist', 'aria-label': 'Notes' });
  const addNote = element('button', {
    type: 'button', class: 'icon-button add-note', 'aria-label': 'New note', title: 'New note', disabled: ''
  }, icon(['M12 5v14M5 12h14']));
  const renameNote = element('button', {
    type: 'button', class: 'icon-button rename-note', 'aria-label': 'Rename note', title: 'Rename note', disabled: ''
  }, icon(['m14 4 6 6M4 20l5-1L20 8l-4-4L5 15z']));
  const deleteNote = element('button', {
    type: 'button', class: 'icon-button delete-note', 'aria-label': 'Delete note', title: 'Delete note', disabled: ''
  }, icon(['M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5']));
  const noteAction = element('form', { class: 'note-form', hidden: '' });
  const editor = element('div', { class: 'editor', id: 'webpad-editor', role: 'tabpanel' }, note, preview);
  const statusLabel = element('span', {}, 'Loading note...');
  const retry = element('button', { class: 'text-button', type: 'button', hidden: '' }, 'Retry');
  const status = element('span', { class: 'status', role: 'status' },
    element('span', { class: 'dot', 'aria-hidden': 'true' }), statusLabel, retry);
  const copyLabel = element('span', {}, 'Copy text');
  const copy = element('button', { class: 'copy', type: 'button', disabled: '' },
    icon(['M8 8h12v13H8zM15 8V3H3v13h5']), copyLabel);
  const pad = element('main', { class: 'pad', 'aria-label': 'Webpad notes' },
    element('div', { class: 'note-bar' }, tabs, previewToggle, addNote, renameNote, deleteNote),
    noteAction, editor, element('div', { class: 'footer' }, status, copy));
  const noticeText = element('p');
  const noticeButton = element('button', { type: 'button' }, 'Open in side panel');
  const notice = element('div', { class: 'notice', role: 'status', hidden: '' }, noticeText, noticeButton);
  const announcement = element('span', { class: 'sr-only', role: 'status' });
  document.body.append(pad, notice, announcement);
  document.body.classList.add(embedded ? 'embedded' : 'panel');

  let previewing = false;
  let loaded = false;
  let notebook = { revision: 0, notes: [] };
  let activeId = null;
  const drafts = new Map();
  let busy = false;
  let managementDone = Promise.resolve();
  let failedOperation = null;
  let tabsSignature = '';
  let copyReset;
  let authorized = !embedded;
  let unavailable = false;
  let shellPort = null;
  let visible = !embedded;
  let shown = !embedded;
  let intersecting = !embedded;
  let noticeTimer;
  let focusPending = false;
  let restoreFocus = null;

  function setStatus(text, error = false) {
    statusLabel.textContent = text;
    status.classList.toggle('error', error);
    retry.hidden = !error;
  }

  function resetCopy() {
    clearTimeout(copyReset);
    copyLabel.textContent = 'Copy text';
    copy.disabled = note.disabled || note.value.length === 0;
  }

  function renderPreview() {
    try {
      preview.replaceChildren(note.value.trim()
        ? globalThis.webpadRenderMarkdown(note.value)
        : element('p', { class: 'preview-empty' }, 'Nothing to preview yet.'));
    } catch (error) {
      console.error('Webpad could not render Markdown.', error);
      preview.replaceChildren(element('p', { role: 'alert' }, 'Could not render Markdown. Switch to Edit to view your text.'));
    }
  }

  function focusEditor() {
    if (!visible) {
      focusPending = true;
      return;
    }
    focusPending = false;
    (previewing ? preview : note).focus();
  }

  function setPreview(next, focus = true) {
    previewing = next;
    note.hidden = next;
    preview.hidden = !next;
    previewToggle.textContent = next ? 'Edit' : 'Preview';
    previewToggle.setAttribute('aria-pressed', String(next));
    previewToggle.title = next ? 'Edit Markdown source' : 'Preview Markdown';
    if (next) renderPreview();
    if (focus) focusEditor();
  }

  function visibleNotes() {
    return [...notebook.notes, ...Array.from(drafts, ([id, draft]) => ({
      id, title: draft.title, text: draft.text
    })).filter(draft => !notebook.notes.some(saved => saved.id === draft.id))];
  }

  function renderTabs() {
    const entries = visibleNotes();
    const signature = JSON.stringify([activeId, entries.map(entry => [
      entry.id, entry.title, drafts.get(entry.id)?.error ?? drafts.has(entry.id)
    ])]);
    if (signature !== tabsSignature) {
      const focusedId = document.activeElement?.getAttribute('data-note-id');
      tabs.replaceChildren(...entries.map(entry => {
        const draft = drafts.get(entry.id);
        const tab = element('button', {
          type: 'button', class: 'note-tab', role: 'tab', id: `webpad-tab-${entry.id}`,
          'data-note-id': entry.id, 'aria-selected': String(entry.id === activeId),
          'aria-controls': 'webpad-editor', tabindex: entry.id === activeId ? '0' : '-1',
          title: entry.title + (draft ? ` (${draft.error || 'Saving...'})` : '')
        }, entry.title + (draft ? ' *' : ''));
        tab.addEventListener('click', () => selectNote(entry.id));
        return tab;
      }));
      Array.from(tabs.children).find(tab => tab.dataset.noteId === focusedId)?.focus();
      tabsSignature = signature;
    }
    for (const tab of tabs.children) tab.disabled = busy || !loaded;
  }

  function renderStatus() {
    const draft = drafts.get(activeId);
    if (failedOperation) setStatus(failedOperation.message, true);
    else if (draft?.error) setStatus(draft.error, true);
    else setStatus(draft ? 'Saving...' : 'Saved on this device');
    retry.disabled = busy || Boolean(draft?.pending);
  }

  function refreshEditor() {
    if (!loaded) return;
    const entries = visibleNotes();
    if (!entries.some(entry => entry.id === activeId)) {
      activeId = entries[0].id;
      noteAction.hidden = true;
      void savePreference('webpadActiveNote', activeId);
    }
    const entry = entries.find(entry => entry.id === activeId);
    const text = drafts.get(activeId)?.text ?? entry.text;
    if (note.value !== text) {
      note.value = text;
      if (previewing) renderPreview();
      resetCopy();
    }
    note.setAttribute('aria-label', `Note: ${entry.title}`);
    editor.setAttribute('aria-labelledby', `webpad-tab-${activeId}`);
    note.disabled = busy;
    previewToggle.disabled = busy;
    addNote.disabled = busy;
    renameNote.disabled = busy || !notebook.notes.some(saved => saved.id === activeId);
    deleteNote.disabled = busy;
    for (const control of noteAction.elements) control.disabled = busy;
    renderTabs();
    renderStatus();
  }

  function receiveNotebook(next) {
    if (next.revision <= notebook.revision) return;
    notebook = next;
    for (const [id, draft] of drafts) {
      if (!notebook.notes.some(entry => entry.id === id)) {
        draft.error = 'Deleted elsewhere; retry to restore';
      }
    }
    refreshEditor();
  }

  function selectNote(id, focus = true) {
    if (busy || !visibleNotes().some(entry => entry.id === id)) return;
    activeId = id;
    failedOperation = null;
    noteAction.hidden = true;
    resetCopy();
    refreshEditor();
    void savePreference('webpadActiveNote', id);
    if (focus) focusEditor();
    else Array.from(tabs.children).find(tab => tab.dataset.noteId === id)?.focus();
  }

  async function command(type, fields = {}) {
    const result = await chrome.runtime.sendMessage({ type: `webpad:${type}`, ...fields });
    if (!result?.ok) {
      const error = new Error(result?.error || 'No confirmation received.');
      error.code = result?.code;
      throw error;
    }
    return result;
  }

  async function savePreference(key, value) {
    try {
      await chrome.storage.local.set({ [key]: value });
    } catch (error) {
      console.error('Webpad could not save its note selection.', error);
      announcement.textContent = 'Could not remember the selected note. Your text is unchanged.';
    }
  }

  async function load() {
    try {
      const [result, data] = await Promise.all([
        command('load'),
        chrome.storage.local.get(['webpadActiveNote'])
      ]);
      receiveNotebook(result.notebook);
      activeId = notebook.notes.some(entry => entry.id === data.webpadActiveNote)
        ? data.webpadActiveNote : notebook.notes[0].id;
      loaded = true;
      refreshEditor();
      resetCopy();
    } catch (error) {
      console.error('Webpad could not load your note.', error);
      setStatus('Could not load note', true);
    }
  }

  async function saveNote(id = activeId, restore = false) {
    const draft = drafts.get(id);
    if (!draft) return;
    draft.pending = true;
    draft.error = null;
    renderStatus();
    try {
      const result = await command('save', { noteId: id, text: draft.text, title: draft.title, restore });
      if (drafts.get(id) === draft) drafts.delete(id);
      receiveNotebook(result.notebook);
      refreshEditor();
    } catch (error) {
      console.error('Webpad could not save your note.', error);
      if (drafts.get(id) === draft) {
        draft.pending = false;
        draft.error = error.code === 'NOTE_DELETED'
          ? 'Deleted elsewhere; retry to restore' : 'Not saved; retry or copy';
        refreshEditor();
      }
    }
  }

  function manageNote(type, fields = {}) {
    if (busy) return managementDone;
    managementDone = performNoteAction(type, fields);
    return managementDone;
  }

  async function performNoteAction(type, fields) {
    busy = true;
    failedOperation = null;
    let appendedDraft;
    if (type === 'append') {
      const entry = visibleNotes().find(item => item.id === fields.noteId);
      const base = drafts.get(fields.noteId)?.text ?? entry.text;
      appendedDraft = { text: base + (base ? '\n\n' : '') + fields.text, title: entry.title, pending: true, error: null };
      drafts.set(fields.noteId, appendedDraft);
    }
    refreshEditor();
    try {
      let result;
      if (type === 'delete' && !notebook.notes.some(entry => entry.id === fields.noteId)) {
        drafts.delete(fields.noteId);
      } else {
        result = await command(type, fields);
        if (type === 'delete') drafts.delete(fields.noteId);
        if (type === 'append' && drafts.get(fields.noteId) === appendedDraft) drafts.delete(fields.noteId);
        receiveNotebook(result.notebook);
      }
      noteAction.hidden = true;
      if (type === 'create') {
        activeId = result.noteId;
        setPreview(false, false);
        void savePreference('webpadActiveNote', activeId);
      }
      return { ok: true };
    } catch (error) {
      console.error(`Webpad could not ${type} the note.`, error);
      if (appendedDraft) {
        appendedDraft.pending = false;
        appendedDraft.error = error.code === 'NOTE_DELETED'
          ? 'Deleted elsewhere; retry to restore' : 'Not saved; retry or copy';
      } else {
        failedOperation = {
          message: `Could not ${type} note`,
          retry: () => { void manageNote(type, fields); }
        };
      }
      announcement.textContent = error.message;
      return { ok: false, error: error.message, retained: Boolean(appendedDraft) };
    } finally {
      busy = false;
      refreshEditor();
      resetCopy();
      if (!failedOperation) focusEditor();
    }
  }

  function showNoteAction(type) {
    const id = activeId;
    const entry = visibleNotes().find(item => item.id === id);
    const cancel = element('button', { type: 'button', class: 'cancel-note-action' }, 'Cancel');
    cancel.addEventListener('click', () => {
      noteAction.hidden = true;
      focusEditor();
    });
    noteAction.replaceChildren();
    if (type === 'rename') {
      const name = element('input', { type: 'text', 'aria-label': 'Note name', maxlength: '80', required: '' });
      name.value = entry.title;
      noteAction.append(name, element('button', { type: 'submit' }, 'Save'), cancel);
    } else {
      noteAction.append(element('span', {}, 'Delete this note?'),
        element('button', { type: 'submit', class: 'confirm-delete' }, 'Delete'), cancel);
    }
    noteAction.onsubmit = event => {
      event.preventDefault();
      event.stopPropagation();
      const name = noteAction.querySelector('input');
      if (name && !name.value.trim()) {
        name.setCustomValidity('Enter a note name.');
        name.reportValidity();
        return;
      }
      void manageNote(type, { noteId: id, ...(name ? { title: name.value.trim() } : {}) });
    };
    noteAction.hidden = false;
    const name = noteAction.querySelector('input');
    if (name) { name.focus(); name.select(); }
    else cancel.focus();
  }

  function toShell(message) {
    shellPort?.postMessage(message);
  }

  function showNotice(kind) {
    notice.hidden = !kind;
    noticeButton.hidden = kind !== 'covered';
    if (kind === 'covered') {
      noticeText.textContent = 'Webpad is hidden while something on this page covers it. Move the notepad, or open your notes in the side panel.';
    } else if (kind === 'unavailable') {
      noticeText.textContent = 'This notepad can only be opened by Webpad.';
    }
  }

  // Page content cannot read this frame, but it could cover it to intercept clicks or typing.
  // Notes stay hidden and inert unless the browser confirms the frame is unobstructed.
  function updateNotice() {
    clearTimeout(noticeTimer);
    if (unavailable) {
      showNotice('unavailable');
      return;
    }
    showNotice(null);
    if (visible || !shown || !intersecting || !authorized) return;
    noticeTimer = setTimeout(() => {
      if (!visible && shown && intersecting) showNotice('covered');
    }, 400);
  }

  function setVisible(next, nowIntersecting) {
    const wasVisible = visible;
    visible = next;
    intersecting = nowIntersecting;
    pad.inert = !next;
    document.body.classList.toggle('concealed', !next);
    updateNotice();
    if (unavailable) return;
    if (!next) {
      if (wasVisible && pad.contains(document.activeElement)) {
        restoreFocus = document.activeElement;
        document.activeElement.blur();
      }
      return;
    }
    if (wasVisible) return;
    if (focusPending) focusEditor();
    else if (restoreFocus?.isConnected && document.hasFocus()) restoreFocus.focus();
    restoreFocus = null;
  }

  if (embedded) {
    document.body.classList.add('concealed');
    pad.inert = true;
    new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      // Partially clipped or covered frames could expose selected controls for UI redressing.
      setVisible(entry.isVisible && entry.isIntersecting && entry.intersectionRatio >= 0.99, entry.isIntersecting);
    }, { threshold: [0, 0.99, 1], trackVisibility: true, delay: 100 }).observe(document.documentElement);
  }

  note.addEventListener('input', () => {
    if (!activeId || !loaded) return;
    failedOperation = null;
    drafts.set(activeId, {
      text: note.value, title: visibleNotes().find(entry => entry.id === activeId).title,
      pending: false, error: null
    });
    resetCopy();
    if (previewing) renderPreview();
    void saveNote();
  });
  addNote.addEventListener('click', () => { void manageNote('create'); });
  renameNote.addEventListener('click', () => showNoteAction('rename'));
  deleteNote.addEventListener('click', () => showNoteAction('delete'));
  noteAction.addEventListener('input', event => event.target.setCustomValidity?.(''));
  noteAction.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      noteAction.hidden = true;
      focusEditor();
      event.stopPropagation();
    }
  });
  tabs.addEventListener('keydown', event => {
    const entries = visibleNotes();
    const index = entries.findIndex(entry => entry.id === activeId);
    let next;
    if (event.key === 'ArrowRight') next = (index + 1) % entries.length;
    if (event.key === 'ArrowLeft') next = (index + entries.length - 1) % entries.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = entries.length - 1;
    if (next !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      selectNote(entries[next].id, false);
    }
  });
  previewToggle.addEventListener('click', () => setPreview(!previewing));
  retry.addEventListener('click', () => {
    if (!loaded) void load();
    else if (failedOperation) failedOperation.retry();
    else void saveNote(activeId, !notebook.notes.some(entry => entry.id === activeId));
  });
  noticeButton.addEventListener('click', () => toShell({ type: 'open-panel' }));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && embedded && authorized && !event.defaultPrevented) {
      event.preventDefault();
      toShell({ type: 'view', view: 'minimized' });
    }
  });

  function copyWithSelection(text) {
    const previousFocus = document.activeElement;
    const buffer = element('textarea', { class: 'copy-buffer', 'aria-hidden': 'true', tabindex: '-1' });
    buffer.value = text;
    document.body.append(buffer);
    buffer.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      buffer.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    }
  }

  copy.addEventListener('click', async () => {
    const text = note.value;
    const copiedId = activeId;
    clearTimeout(copyReset);
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (error) {
      // The embedding page's permissions policy can block the async Clipboard API.
      copied = activeId === copiedId && note.value === text && copyWithSelection(text);
      if (!copied) console.warn('Webpad could not access the clipboard.', error);
    }
    if (copied) {
      announcement.textContent = 'Note copied to clipboard.';
      if (activeId === copiedId && note.value === text) {
        copyLabel.textContent = 'Copied!';
        copyReset = setTimeout(resetCopy, 2000);
      }
      return;
    }
    if (activeId !== copiedId || note.value !== text) {
      announcement.textContent = 'Clipboard unavailable. Return to the note and copy it manually.';
      return;
    }
    setPreview(false);
    note.select();
    copyLabel.textContent = 'Copy manually';
    announcement.textContent = 'Text selected. Press Control+C or Command+C to copy.';
    copyReset = setTimeout(resetCopy, 4000);
  });

  async function handleCapturedSelection(message) {
    await ready;
    while (busy) await managementDone;
    if (!loaded) throw new Error('The saved notes could not be loaded.');
    if (message.type === 'webpad:append-selection') {
      if (typeof message.text !== 'string' || !message.text.length) throw new Error('No selected text was provided.');
      const draft = drafts.get(activeId);
      noteAction.hidden = true;
      setPreview(false, false);
      toShell({ type: 'view', view: 'open' });
      return manageNote('append', {
        noteId: activeId, text: message.text, open: true,
        ...(draft ? { baseText: draft.text } : {})
      });
    }
    receiveNotebook(message.notebook);
    if (!notebook.notes.some(entry => entry.id === message.noteId)) {
      throw new Error('The captured note is no longer available.');
    }
    setPreview(false, false);
    selectNote(message.noteId);
    toShell({ type: 'view', view: 'open' });
    return { ok: true };
  }

  function receiveShell() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        removeEventListener('message', receive);
        reject(new Error('Webpad was not opened by its page shell.'));
      }, 15000);
      function receive(event) {
        const data = event.data;
        if (event.source !== window.parent || data?.type !== 'webpad:init' ||
            typeof data.grant !== 'string' || event.ports.length !== 1) return;
        removeEventListener('message', receive);
        clearTimeout(timer);
        resolve({ grant: data.grant, port: event.ports[0] });
      }
      addEventListener('message', receive);
    });
  }

  async function start() {
    if (embedded) {
      try {
        const { grant, port } = await receiveShell();
        port.postMessage({ type: 'hello' });
        const result = await chrome.runtime.sendMessage({ type: 'webpad:authorize', grant });
        if (!result?.ok) throw new Error(result?.error || 'Webpad could not verify this notepad.');
        shellPort = port;
        port.onmessage = event => {
          if (event.data?.type === 'focus') focusEditor();
          else if (event.data?.type === 'shown') {
            shown = event.data.shown === true;
            if (!shown) focusPending = false;
            updateNotice();
          }
        };
        authorized = true;
      } catch (error) {
        console.warn('Webpad did not load notes in an unverified frame.', error);
        unavailable = true;
        document.body.classList.add('unavailable');
        updateNotice();
        return;
      }
    }
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.webpadNotebook?.newValue) return;
      receiveNotebook(changes.webpadNotebook.newValue);
    });
    chrome.runtime.onMessage.addListener((message, sender, respond) => {
      if (sender.id !== chrome.runtime.id || sender.url !== workerUrl) return;
      if (['webpad:open-note', 'webpad:append-selection'].includes(message?.type)) {
        handleCapturedSelection(message).then(
          result => respond(result),
          error => {
            console.error('Webpad could not open the captured note.', error);
            respond({ ok: false, error: error.message });
          }
        );
        return true;
      }
    });
    await load();
    toShell({ type: 'ready' });
  }

  const ready = start();
})();
