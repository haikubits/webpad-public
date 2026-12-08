(() => {
  if (globalThis.__webpadMounted) return;
  globalThis.__webpadMounted = true;

  // This shell lives in the webpage. It owns only window chrome; notes exist solely in the extension frame.
  const extensionOrigin = `chrome-extension://${chrome.runtime.id}`;
  const host = document.createElement('webpad-notepad');
  for (const [property, value] of Object.entries({
    all: 'initial', position: 'fixed', top: '0', left: '0',
    width: '0', height: '0', display: 'block', 'z-index': '2147483647',
    'pointer-events': 'none', 'color-scheme': 'light'
  })) host.style.setProperty(property, value, 'important');
  const root = host.attachShadow({ mode: 'closed' });
  const stylesheet = new CSSStyleSheet();
  stylesheet.replaceSync(`
    * { box-sizing: border-box; }
    .launcher[hidden] { display: none !important; }
    /* Hidden with visibility, not display: re-displaying an isolated frame can leave Chrome's occlusion state stale. */
    .pad[hidden] { visibility: hidden; pointer-events: none; }
    button { font: inherit; cursor: pointer; }
    button:focus-visible { outline: 3px solid #6d947f; outline-offset: 3px; }
    svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
    .pad, .launcher {
      position: fixed; pointer-events: auto; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 14px; line-height: 1.5; font-weight: 400; letter-spacing: normal;
      text-align: left; direction: ltr; color: #4b4d40; color-scheme: light;
    }
    .pad {
      right: 28px; bottom: 28px; width: 370px; height: 390px;
      min-width: min(280px, calc(100vw - 24px)); min-height: min(240px, calc(100dvh - 24px));
      max-width: calc(100vw - 24px); max-height: calc(100dvh - 24px);
      display: flex; flex-direction: column; overflow: hidden;
      border: 1px solid #dcdac6; border-radius: 13px; background: #fffef7;
      box-shadow: 0 20px 70px #26352521, 0 3px 12px #2635250a;
    }
    .header {
      flex-shrink: 0; display: flex; align-items: center; justify-content: space-between;
      gap: 10px; padding: 13px 14px 13px 19px; background: #f6f1d8;
      border-bottom: 1px solid #e8e2c6; cursor: grab; touch-action: none; user-select: none;
    }
    .header:active { cursor: grabbing; }
    .title { display: flex; align-items: center; gap: 9px; font-size: 13px; font-weight: 600; color: #514d35; }
    .title svg { width: 17px; height: 17px; color: #8d8150; }
    .actions { display: flex; gap: 4px; }
    .icon-button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: #8c866b; }
    .icon-button:hover { background: #e9e2c1; color: #514d35; }
    .body { position: relative; display: flex; flex: 1; min-height: 0; }
    iframe { display: block; flex: 1; width: 100%; height: 100%; border: 0; outline: none; background: #fffef7; color-scheme: light; }
    .base { flex-shrink: 0; display: flex; justify-content: flex-end; height: 14px; }
    .grip { display: grid; place-items: center; width: 18px; height: 14px; color: #b9b394; cursor: nwse-resize; touch-action: none; }
    .grip svg { width: 11px; height: 11px; }
    .fallback { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; text-align: center; color: #514d35; }
    .fallback p { max-width: 280px; margin: 0; font-size: 13px; }
    .fallback div { display: flex; gap: 8px; }
    .fallback button { padding: 7px 12px; border: 1px solid #dedecb; border-radius: 6px; background: #f3f1df; color: #514d35; font-size: 12px; }
    .launcher {
      right: 20px; bottom: 20px; display: flex; align-items: center; gap: 9px; padding: 12px 16px;
      max-width: calc(100vw - 24px); border: 1px solid #e1d9b6; border-radius: 12px;
      background: #f6f1d8; color: #514d35; font-size: 13px; box-shadow: 0 6px 24px #26352518;
    }
    .launcher:hover { background: #eee7c5; }
    @media (max-width: 480px) { .pad { right: 12px; bottom: 12px; } .launcher { right: 12px; bottom: 12px; } }
  `);
  root.adoptedStyleSheets = [stylesheet];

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

  const noteIcon = () => icon(['M5 4h14v12l-4 4H5z', 'M15 20v-4h4M9 8h6M9 12h5']);
  const sidePanel = element('button', {
    type: 'button', class: 'icon-button', 'aria-label': 'Open in side panel', title: 'Open in side panel'
  }, icon(['M4 5h16v14H4z', 'M14 5v14']));
  const minimize = element('button', { type: 'button', class: 'icon-button', 'aria-label': 'Minimize notepad', title: 'Minimize' }, icon(['M6 12h12']));
  const close = element('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close notepad', title: 'Close; reopen with the Webpad toolbar button' }, icon(['m7 7 10 10M17 7 7 17']));
  const header = element('div', { class: 'header' },
    element('div', { class: 'title', id: 'webpad-title' }, noteIcon(), 'Quick note'),
    element('div', { class: 'actions' }, sidePanel, minimize, close));
  const body = element('div', { class: 'body' });
  const grip = element('div', { class: 'grip', title: 'Resize', 'aria-hidden': 'true' }, icon(['M20 10 10 20M20 16l-4 4']));
  const pad = element('section', { class: 'pad', 'aria-labelledby': 'webpad-title', hidden: '' },
    header, body, element('div', { class: 'base' }, grip));
  const launcher = element('button', {
    class: 'launcher', type: 'button', 'aria-label': 'Open Webpad notepad', hidden: ''
  }, noteIcon(), 'Quick note');
  root.append(pad, launcher);
  document.documentElement.append(host);

  let view = 'minimized';
  let viewChange = 0;
  let started = false;
  let previousFocus = null;
  let frame = null;
  let port = null;
  let editorReady = null;
  let layoutTimer;
  let drag = null;
  let sizing = null;

  async function request(type, fields = {}) {
    const result = await chrome.runtime.sendMessage({ type: `webpad:${type}`, ...fields });
    if (!result?.ok) throw new Error(result?.error || 'Webpad did not respond.');
    return result;
  }

  function focusEditor() {
    if (view !== 'open' || !frame || !port) return;
    frame.focus();
    port.postMessage({ type: 'focus' });
  }

  function teardown(target) {
    if (target !== frame) return;
    frame.remove();
    port.close();
    frame = null;
    port = null;
    editorReady = null;
  }

  function openSidePanel() {
    request('open-panel').then(
      () => changeView('minimized', { focus: false }),
      error => console.warn('Webpad could not open the side panel.', error)
    );
  }

  function showFallback() {
    const openPanel = element('button', { type: 'button' }, 'Open in side panel');
    const retry = element('button', { type: 'button' }, 'Try again');
    openPanel.addEventListener('click', openSidePanel);
    retry.addEventListener('click', () => { void ensureEditor().then(focusEditor, () => {}); });
    body.replaceChildren(element('div', { class: 'fallback', role: 'status' },
      element('p', {}, 'Webpad can\u2019t open securely on this page. Your notes are available in the side panel.'),
      element('div', {}, openPanel, retry)));
  }

  // Each editor frame proves to the worker that this shell created it by presenting a one-time grant.
  function ensureEditor() {
    if (editorReady) return editorReady;
    const iframe = element('iframe', {
      title: 'Webpad notes', allow: 'clipboard-write', src: chrome.runtime.getURL('editor.html')
    });
    const channel = new MessageChannel();
    let settle;
    const done = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    done.catch(() => {});
    frame = iframe;
    port = channel.port1;
    editorReady = done;
    let timer;
    const fail = error => {
      clearTimeout(timer);
      if (frame !== iframe) return;
      console.warn('Webpad could not open its notepad here.', error);
      teardown(iframe);
      showFallback();
      settle.reject(error);
    };
    timer = setTimeout(() => fail(new Error('Webpad did not start.')), 10000);
    const grant = request('grant').then(result => result.grant);
    grant.catch(fail);
    let loads = 0;
    iframe.addEventListener('load', () => {
      if (++loads > 1) {
        // The verified editor never navigates itself; a later load means its document was replaced.
        if (frame !== iframe) return;
        teardown(iframe);
        if (view === 'open') void ensureEditor().then(focusEditor, () => {});
        return;
      }
      grant.then(value => {
        if (frame !== iframe) return;
        iframe.contentWindow.postMessage({ type: 'webpad:init', grant: value }, extensionOrigin, [channel.port2]);
        clearTimeout(timer);
        timer = setTimeout(() => fail(new Error('Webpad cannot run in this page.')), 3000);
      }, () => {});
    });
    port.onmessage = ({ data }) => {
      if (frame !== iframe) return;
      if (data?.type === 'hello') {
        clearTimeout(timer);
        timer = setTimeout(() => fail(new Error('Webpad could not verify its notepad.')), 10000);
      } else if (data?.type === 'ready') {
        clearTimeout(timer);
        port.postMessage({ type: 'shown', shown: view === 'open' });
        settle.resolve();
      } else if (data?.type === 'view' && ['open', 'minimized'].includes(data.view)) {
        changeView(data.view);
      } else if (data?.type === 'open-panel') {
        openSidePanel();
      }
    };
    body.replaceChildren(iframe);
    return done;
  }

  function setView(next, focus = false) {
    const wasOpen = view === 'open' && !pad.hidden;
    view = next;
    pad.hidden = next !== 'open';
    launcher.hidden = next !== 'minimized';
    port?.postMessage({ type: 'shown', shown: next === 'open' });
    if (next === 'open') {
      if (!wasOpen && focus) previousFocus = document.activeElement;
      keepInViewport();
      const opening = ensureEditor();
      if (focus) opening.then(focusEditor, () => {});
    } else {
      if (frame && root.activeElement === frame) frame.blur();
      if (focus) {
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus !== host) previousFocus.focus();
        if (next === 'minimized') launcher.focus();
      }
    }
  }

  function changeView(next, { focus = true } = {}) {
    viewChange++;
    setView(next, focus);
    request('shell-save', { view: next }).catch(error => console.warn('Webpad could not remember its view.', error));
  }

  function positionPad(left, top) {
    pad.style.left = `${Math.max(12, Math.min(left, innerWidth - pad.offsetWidth - 12))}px`;
    pad.style.top = `${Math.max(12, Math.min(top, innerHeight - pad.offsetHeight - 12))}px`;
    pad.style.right = 'auto';
    pad.style.bottom = 'auto';
  }

  function keepInViewport() {
    if (pad.hidden) return;
    const bounds = pad.getBoundingClientRect();
    positionPad(bounds.left, bounds.top);
  }

  function rememberLayout() {
    if (pad.hidden || !started) return;
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      if (pad.hidden) return;
      const bounds = pad.getBoundingClientRect();
      request('shell-save', {
        layout: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height }
      }).catch(error => console.warn('Webpad could not remember its layout.', error));
    }, 200);
  }

  launcher.addEventListener('click', () => changeView('open'));
  minimize.addEventListener('click', () => changeView('minimized'));
  close.addEventListener('click', () => changeView('closed'));
  sidePanel.addEventListener('click', openSidePanel);
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && view === 'open') {
      event.preventDefault();
      changeView('minimized');
    }
    event.stopPropagation();
  });
  for (const type of ['keyup', 'keypress', 'input', 'beforeinput', 'paste', 'copy', 'cut', 'pointerdown', 'click']) {
    root.addEventListener(type, event => event.stopPropagation());
  }

  header.addEventListener('pointerdown', event => {
    if (event.target.closest('button') || event.button !== 0) return;
    const bounds = pad.getBoundingClientRect();
    drag = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener('pointermove', event => {
    if (drag) positionPad(event.clientX - drag.x, event.clientY - drag.y);
  });
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const bounds = pad.getBoundingClientRect();
    positionPad(bounds.left, bounds.top);
    sizing = { x: event.clientX, y: event.clientY, width: bounds.width, height: bounds.height, left: bounds.left, top: bounds.top };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove', event => {
    if (!sizing) return;
    pad.style.width = `${Math.max(280, sizing.width + event.clientX - sizing.x)}px`;
    pad.style.height = `${Math.max(240, sizing.height + event.clientY - sizing.y)}px`;
    positionPad(sizing.left, sizing.top);
  });
  function endPointerAction() {
    if (drag || sizing) rememberLayout();
    drag = null;
    sizing = null;
  }
  for (const target of [header, grip]) {
    target.addEventListener('pointerup', endPointerAction);
    target.addEventListener('pointercancel', endPointerAction);
    target.addEventListener('lostpointercapture', endPointerAction);
  }
  window.addEventListener('resize', keepInViewport);
  new ResizeObserver(() => { keepInViewport(); rememberLayout(); }).observe(pad);

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'webpad:toggle') {
      changeView(view === 'open' ? 'minimized' : 'open');
      respond({ ok: true });
    } else if (message?.type === 'webpad:prepare') {
      shellReady.then(ensureEditor).then(
        () => respond({ ok: true }),
        error => respond({ ok: false, error: error.message })
      );
      return true;
    }
  });

  async function start() {
    const startViewChange = viewChange;
    try {
      const { view: savedView, layout } = await request('shell-load');
      if (layout) {
        pad.style.width = `${Math.max(280, layout.width)}px`;
        pad.style.height = `${Math.max(240, layout.height)}px`;
        positionPad(layout.left, layout.top);
      }
      if (startViewChange === viewChange) setView(savedView);
    } catch (error) {
      console.warn('Webpad could not load its layout.', error);
      if (startViewChange === viewChange) setView('minimized');
    }
    started = true;
    keepInViewport();
  }

  const shellReady = start();
})();
