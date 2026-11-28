(() => {
  'use strict';

  const MASTERY = 'reading-piaget-v2';
  const CUSTOM = 'reading-piaget-custom-v1';
  const FORMAT = 'reading-piaget-progress-v1';
  const sync = window.IeltsStudySync;
  const $ = (selector) => document.querySelector(selector);
  const list = $('#word-list');
  const dialog = $('#word-dialog');
  const form = $('#word-form');
  const search = $('#search');
  let builtIn = [], custom = [], progress = {}, visible = [];
  let filter = 'all', hideEnglish = false, hideChinese = false, editId = null;
  let playback = 0, continuous = false;

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  function reload() {
    progress = read(MASTERY, {});
    custom = sync.customEntries(read(CUSTOM, []));
  }

  function message(text, target = $('#reading-message')) {
    target.textContent = text;
    target.hidden = !text;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function stop() {
    playback++;
    continuous = false;
    window.speechSynthesis?.cancel();
    $('#play-list').textContent = '▶ 连续朗读';
    list.querySelector('.is-speaking')?.classList.remove('is-speaking');
  }

  function speak(entry, row, run, next) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      stop();
      message('此浏览器没有可用的朗读功能。');
      return;
    }
    list.querySelector('.is-speaking')?.classList.remove('is-speaking');
    row?.classList.add('is-speaking');
    const utterance = new SpeechSynthesisUtterance(entry.w);
    utterance.lang = 'en-GB';
    utterance.rate = .86;
    utterance.onend = () => {
      if (run !== playback) return;
      row?.classList.remove('is-speaking');
      if (next) next();
    };
    utterance.onerror = () => {
      if (run !== playback) return;
      stop();
      message('朗读未能播放，请检查设备的英语语音设置后重试。');
    };
    window.speechSynthesis.speak(utterance);
  }

  function headerStats() {
    const count = builtIn.filter((entry) => progress[entry.id] === true).length;
    $('#reading-stats').textContent =
      '阅读已掌握 ' + count + ' / ' + builtIn.length + ' 词 · 自定义 ' +
      custom.filter((entry) => !entry.deleted).length + ' 条 · 当前显示 ' + visible.length + ' 条';
  }

  function render() {
    const needle = search.value.trim().toLowerCase();
    const all = [...builtIn, ...custom.filter((entry) => !entry.deleted).map((entry) => ({ ...entry, custom: true }))];
    visible = all.filter((entry) => {
      if (filter === 'mastered' && !progress[entry.id]) return false;
      if (filter === 'unmastered' && progress[entry.id]) return false;
      if (['productive', 'recognise'].includes(filter) && entry.c !== filter) return false;
      return !needle || [entry.w, entry.p, entry.m, entry.u].some((value) => String(value || '').toLowerCase().includes(needle));
    });
    list.replaceChildren(...visible.map(wordRow));
    $('#empty').hidden = visible.length !== 0;
    headerStats();
  }

  function wordRow(entry) {
    const mastered = progress[entry.id] === true;
    const row = element('li', 'word' + (mastered ? ' is-mastered' : ''));
    const priority = entry.c === 'productive';
    row.append(element('span', 'badge' + (priority ? ' priority' : ''), priority ? '重点精练' : '仅需识记'));
    const title = element('h2', '', hideEnglish ? '••••••' : entry.w);
    title.lang = 'en';
    row.append(title);
    if (entry.p && !hideEnglish) row.append(element('p', 'ipa', entry.p));
    if (entry.m) row.append(element('p', 'meaning', hideChinese ? '••••••' : entry.m));
    if (entry.u && !hideChinese) row.append(element('p', 'note', entry.u));

    const actions = element('div', 'word-actions');
    const say = element('button', '', '🔊');
    say.type = 'button';
    say.setAttribute('aria-label', hideEnglish ? '朗读单词' : '朗读 ' + entry.w);
    say.addEventListener('click', () => {
      stop();
      speak(entry, row, playback);
    });
    const label = element('label', 'mastery', '掌握');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = mastered;
    checkbox.setAttribute('aria-label', hideEnglish ? '已掌握' : '已掌握 ' + entry.w);
    checkbox.addEventListener('change', () => {
      progress = { ...read(MASTERY, {}), [entry.id]: checkbox.checked };
      localStorage.setItem(MASTERY, JSON.stringify(progress));
      if (['mastered', 'unmastered'].includes(filter)) {
        stop();
        render();
      } else {
        row.classList.toggle('is-mastered', checkbox.checked);
        headerStats();
      }
      window.IeltsStudySync?.notifyChange();
    });
    label.prepend(checkbox);
    actions.append(say, label);
    if (entry.custom) {
      const edit = element('button', '', '编辑');
      edit.type = 'button';
      edit.addEventListener('click', () => openWord(entry));
      actions.append(edit);
    }
    row.append(actions);
    return row;
  }

  function openWord(entry = {}) {
    editId = entry.id ?? null;
    $('#word-dialog-title').textContent = editId ? '编辑生词 / 备注' : '添加生词 / 备注';
    for (const field of ['w', 'p', 'm', 'u']) form.elements[field].value = entry[field] ?? '';
    form.elements.priority.checked = entry.c === 'productive';
    $('#delete-word').hidden = editId === null;
    message('', $('#word-form-message'));
    sync.showDialog(dialog);
  }

  function saveWords(entries) {
    localStorage.setItem(CUSTOM, JSON.stringify(entries));
    reload();
    stop();
    render();
    window.IeltsStudySync?.notifyChange();
    sync.closeDialog(dialog);
  }

  function wordKey(word) {
    return word.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const [w, p, m, u] = ['w', 'p', 'm', 'u'].map((name) => form.elements[name].value.trim());
    if (!w) {
      message('请输入英文单词或短语。', $('#word-form-message'));
      return;
    }
    reload();
    const key = wordKey(w);
    const existing = custom.find((entry) => wordKey(entry.w) === key);
    if (existing && !existing.deleted && existing.id !== editId) {
      message('已记录这个生词，请在词单中编辑原词条。', $('#word-form-message'));
      return;
    }
    const id = editId ?? existing?.id ?? ('custom:' + key);
    const entry = { id, w, p, m, c: form.elements.priority.checked ? 'productive' : 'recognise', u, updatedAt: new Date().toISOString() };
    saveWords([...custom.filter((item) => item.id !== id && wordKey(item.w) !== key), entry]);
    message('生词已保存。');
  });

  $('#add-word').addEventListener('click', () => openWord());
  $('#close-word').addEventListener('click', () => sync.closeDialog(dialog));
  $('#delete-word').addEventListener('click', () => {
    if (!window.confirm('删除这个自定义词条？')) return;
    reload();
    saveWords(custom.map((entry) => entry.id === editId ? { ...entry, deleted: true, updatedAt: new Date().toISOString() } : entry));
    message('自定义词条已删除。');
  });

  $('#filters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    filter = button.dataset.filter;
    $('#filters [aria-pressed="true"]').setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    stop();
    render();
  });
  search.addEventListener('input', () => { stop(); render(); });
  for (const [id, language] of [['toggle-en', '英文'], ['toggle-zh', '中文']]) {
    const button = $('#' + id);
    button.addEventListener('click', () => {
      const hiding = button.getAttribute('aria-pressed') !== 'true';
      if (id === 'toggle-en') hideEnglish = hiding;
      else hideChinese = hiding;
      button.setAttribute('aria-pressed', String(hiding));
      button.textContent = (hiding ? '显示' : '隐藏') + language;
      stop();
      render();
    });
  }

  $('#play-list').addEventListener('click', () => {
    if (continuous) { stop(); return; }
    if (!visible.length) return;
    stop();
    const run = playback;
    continuous = true;
    $('#play-list').textContent = '■ 停止朗读';
    let index = 0;
    const next = () => {
      if (run !== playback) return;
      if (index === visible.length) { stop(); return; }
      const row = list.children[index];
      row?.scrollIntoView({ block: 'nearest' });
      speak(visible[index++], row, run, next);
    };
    next();
  });

  $('#export-reading').addEventListener('click', () => {
    reload();
    sync.download({ format: FORMAT, progress, custom }, '阅读记词进度.json');
  });
  const file = $('#reading-file');
  $('#import-reading').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    if (!file.files.length) return;
    try {
      const data = JSON.parse(await file.files[0].text());
      if (data?.format !== FORMAT || !data.progress) throw new Error('无效的阅读记词备份。');
      sync.mergeReading(data.progress, data.custom);
      message('阅读进度及自定义词条已合并。');
    } catch {
      message('无法导入。请选择从阅读记词本导出的 JSON 文件。');
    } finally {
      file.value = '';
    }
  });

  window.addEventListener('ielts-hub:updated', ({ detail }) => {
    if (detail.source === 'local-edit' || !detail.keys.some((key) => key === MASTERY || key === CUSTOM)) return;
    reload();
    stop();
    render();
  });

  reload();
  fetch('./words.json').then((response) => {
    if (!response.ok) throw new Error('词单载入失败');
    return response.json();
  }).then((entries) => {
    builtIn = entries;
    render();
  }).catch(() => message('词单载入失败，请刷新重试。'));
})();
