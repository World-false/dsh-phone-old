// 便签本 · note-book（v1.1.0）
// 多条便签、自动防抖存盘、卸载前补存、一键复制、字数统计，兼容旧版单条 { text } 存档。
module.exports = function mount(ctx) {
  var doc = ctx.root.ownerDocument || document;
  var texts = {
    zh: {
      newNote: '新建',
      copy: '复制',
      copied: '已复制',
      copyFailed: '复制失败',
      del: '删除',
      untitled: '空白便签',
      placeholder: '随手记点什么…',
      saved: '已保存',
      saving: '保存中…',
      chars: function (n) { return n + ' 字'; },
      permission: '未申请存储权限，内容仅本次有效',
    },
    en: {
      newNote: 'New',
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed',
      del: 'Delete',
      untitled: 'Untitled',
      placeholder: 'Jot something down…',
      saved: 'Saved',
      saving: 'Saving…',
      chars: function (n) { return n + ' chars'; },
      permission: 'No storage permission — changes will not persist',
    },
  };

  var locale = ctx.locale === 'en' ? 'en' : 'zh';
  var t = texts[locale];
  var hasStorage = !Array.isArray(ctx.permissions) || ctx.permissions.indexOf('storage') >= 0;

  var STYLE = [
    '.nbapp-wrap{box-sizing:border-box;height:100%;display:flex;flex-direction:column;padding:10px;gap:8px;',
    'font-size:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-overlay)}',
    '.nbapp-bar{display:flex;align-items:center;gap:4px;min-height:24px}',
    '.nbapp-tabs{flex:1;min-width:0;display:flex;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:none}',
    '.nbapp-tabs::-webkit-scrollbar{display:none}',
    '.nbapp-tab{flex:0 0 auto;max-width:92px;height:22px;padding:0 8px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);',
    'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:20px;',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}',
    '.nbapp-tab[data-active="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);',
    'color:var(--dsw-alias-label-primary-foreground);font-weight:600}',
    '.nbapp-btn{flex:0 0 auto;height:22px;padding:0 7px;border-radius:7px;border:1px solid var(--dsw-alias-border-l1);',
    'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:10px;cursor:pointer}',
    '.nbapp-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}',
    '.nbapp-btn:disabled{opacity:.45;cursor:default}',
    '.nbapp-btn-danger:hover:not(:disabled){color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
    '.nbapp-editor{box-sizing:border-box;flex:1;min-height:0;width:100%;resize:none;padding:9px 10px;border-radius:10px;',
    'font-size:12px;line-height:18px;font-family:inherit;color:var(--dsw-alias-label-primary);',
    'background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);outline:none}',
    '.nbapp-editor:focus{border-color:var(--dsw-alias-brand-primary)}',
    '.nbapp-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;min-height:22px}',
    '.nbapp-status{font-size:10px;line-height:14px;color:var(--dsw-alias-label-caption);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.nbapp-actions{display:flex;align-items:center;gap:4px;flex:0 0 auto}',
  ].join('');

  var styleEl = doc.createElement('style');
  styleEl.textContent = STYLE;

  var wrap = doc.createElement('div');
  wrap.className = 'nbapp-wrap';

  var bar = doc.createElement('div');
  bar.className = 'nbapp-bar';

  var tabsEl = doc.createElement('div');
  tabsEl.className = 'nbapp-tabs';

  var newBtn = doc.createElement('button');
  newBtn.type = 'button';
  newBtn.className = 'nbapp-btn';
  newBtn.textContent = '+ ' + t.newNote;

  bar.appendChild(tabsEl);
  bar.appendChild(newBtn);

  var editor = doc.createElement('textarea');
  editor.className = 'nbapp-editor';
  editor.placeholder = t.placeholder;

  var foot = doc.createElement('div');
  foot.className = 'nbapp-foot';

  var statusEl = doc.createElement('div');
  statusEl.className = 'nbapp-status';

  var actions = doc.createElement('div');
  actions.className = 'nbapp-actions';

  var copyBtn = doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'nbapp-btn';
  copyBtn.textContent = t.copy;

  var delBtn = doc.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'nbapp-btn nbapp-btn-danger';
  delBtn.textContent = t.del;

  actions.appendChild(copyBtn);
  actions.appendChild(delBtn);
  foot.appendChild(statusEl);
  foot.appendChild(actions);

  wrap.appendChild(styleEl);
  wrap.appendChild(bar);
  wrap.appendChild(editor);
  wrap.appendChild(foot);

  var MAX_NOTES = 20;
  var notes = [{ id: 'n1', text: '' }];
  var activeId = 'n1';
  var saveState = hasStorage ? 'idle' : 'noperm'; // idle | saving | saved | error | noperm
  var saveError = '';
  var dirty = false;
  var saveTimer = 0;
  var copyTimer = 0;
  var disposed = false;

  function activeNote() {
    for (var i = 0; i < notes.length; i += 1) {
      if (notes[i].id === activeId) return notes[i];
    }
    activeId = notes[0].id;
    return notes[0];
  }

  function labelOf(note) {
    var first = String(note.text || '').split(/\r?\n/)[0].trim();
    return first !== '' ? first.slice(0, 12) : t.untitled;
  }

  function renderStatus() {
    var cur = activeNote();
    var count = String(cur.text || '').length;
    var suffix = '';
    if (saveState === 'saving') suffix = ' · ' + t.saving;
    else if (saveState === 'saved') suffix = ' · ' + t.saved;
    else if (saveState === 'error') suffix = ' · ' + (saveError || t.permission);
    else if (saveState === 'noperm') suffix = ' · ' + t.permission;
    statusEl.textContent = t.chars(count) + suffix;
    copyBtn.disabled = count === 0;
    delBtn.disabled = notes.length <= 1 && count === 0;
  }

  function renderTabs() {
    while (tabsEl.firstChild) tabsEl.removeChild(tabsEl.firstChild);
    for (var i = 0; i < notes.length; i += 1) {
      (function (item) {
        var btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'nbapp-tab';
        btn.setAttribute('data-active', item.id === activeId ? 'true' : 'false');
        btn.textContent = labelOf(item);
        btn.title = labelOf(item);
        btn.addEventListener('click', function () {
          if (item.id === activeId) return;
          activeId = item.id;
          editor.value = item.text;
          renderTabs();
          renderStatus();
          editor.focus();
        });
        tabsEl.appendChild(btn);
      })(notes[i]);
    }
  }

  function flushSave() {
    if (saveTimer !== 0) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    if (!dirty || !hasStorage || typeof ctx.storage.set !== 'function') return;
    dirty = false;
    var payload = {
      version: 2,
      activeId: activeId,
      notes: notes.map(function (one) { return { id: one.id, text: one.text }; }),
      text: activeNote().text,
    };
    ctx.storage.set(payload).then(
      function () {
        if (disposed) return;
        saveState = 'saved';
        renderStatus();
      },
      function (error) {
        if (disposed) return;
        dirty = true;
        saveState = 'error';
        saveError = error && error.message ? error.message : '';
        renderStatus();
      },
    );
  }

  function scheduleSave() {
    if (!hasStorage) return;
    dirty = true;
    saveState = 'saving';
    renderStatus();
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushSave, 500);
  }

  function hydrate(value) {
    if (value && Array.isArray(value.notes) && value.notes.length > 0) {
      notes = value.notes
        .filter(function (one) { return one && typeof one.id === 'string'; })
        .slice(0, MAX_NOTES)
        .map(function (one) { return { id: one.id, text: typeof one.text === 'string' ? one.text : '' }; });
      if (notes.length === 0) notes = [{ id: 'n1', text: '' }];
      activeId = typeof value.activeId === 'string' ? value.activeId : notes[0].id;
    } else if (value && typeof value.text === 'string') {
      // 向下兼容旧版 v1.0.0 单条 { text } 存档
      notes = [{ id: 'n1', text: value.text }];
      activeId = 'n1';
    }
    var cur = activeNote();
    editor.value = cur.text;
    saveState = 'saved';
    renderTabs();
    renderStatus();
  }

  if (hasStorage && typeof ctx.storage.get === 'function') {
    ctx.storage.get().then(
      function (value) {
        if (disposed) return;
        if (value !== null && value !== undefined) hydrate(value);
        else renderStatus();
      },
      function (error) {
        if (disposed) return;
        hasStorage = false;
        saveState = 'error';
        saveError = error && error.message ? error.message : '';
        renderStatus();
      },
    );
  }

  editor.addEventListener('input', function () {
    var cur = activeNote();
    cur.text = editor.value;
    renderTabs();
    scheduleSave();
  });

  newBtn.addEventListener('click', function () {
    if (notes.length >= MAX_NOTES) return;
    var nextId = 'n' + Date.now().toString(36) + notes.length;
    notes.unshift({ id: nextId, text: '' });
    activeId = nextId;
    editor.value = '';
    renderTabs();
    scheduleSave();
    editor.focus();
  });

  delBtn.addEventListener('click', function () {
    if (notes.length <= 1) {
      notes[0].text = '';
      editor.value = '';
    } else {
      notes = notes.filter(function (one) { return one.id !== activeId; });
      activeId = notes[0].id;
      editor.value = notes[0].text;
    }
    renderTabs();
    scheduleSave();
  });

  copyBtn.addEventListener('click', function () {
    var content = activeNote().text;
    if (!content) return;
    var showTip = function (msg) {
      copyBtn.textContent = msg;
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(function () {
        if (!disposed) copyBtn.textContent = t.copy;
      }, 1200);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(content).then(
        function () { showTip(t.copied); },
        function () { showTip(t.copyFailed); },
      );
    } else {
      try {
        editor.select();
        doc.execCommand('copy');
        showTip(t.copied);
      } catch {
        showTip(t.copyFailed);
      }
    }
  });

  var offChange = ctx.onChange(function (snapshot) {
    if (disposed || !snapshot || typeof snapshot !== 'object') return;
    if (snapshot.locale === 'zh' || snapshot.locale === 'en') {
      locale = snapshot.locale;
      t = texts[locale];
      newBtn.textContent = '+ ' + t.newNote;
      editor.placeholder = t.placeholder;
      copyBtn.textContent = t.copy;
      delBtn.textContent = t.del;
      renderTabs();
      renderStatus();
    }
  });

  renderTabs();
  renderStatus();
  ctx.root.appendChild(wrap);

  return function unmount() {
    disposed = true;
    flushSave();
    window.clearTimeout(copyTimer);
    if (typeof offChange === 'function') offChange();
    if (wrap.parentNode !== null) wrap.parentNode.removeChild(wrap);
  };
};
