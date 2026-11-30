(() => {
  'use strict';

  const MASTERY = 'reading-piaget-v2';
  const CUSTOM = 'reading-piaget-custom-v1';
  const FORMAT = 'reading-piaget-progress-v1';
  const TITLE_ID = '__meta__:title';
  const sync = window.IeltsStudySync;
  const { isCustomWord } = sync;
  const $ = (selector) => document.querySelector(selector);
  const list = $('#word-list');
  const dialog = $('#word-dialog');
  const form = $('#word-form');
  const batchDialog = $('#batch-dialog');
  const batchTitle = $('#batch-title-input');
  const batchText = $('#batch-text');
  const batchPriority = $('#batch-priority');
  const search = $('#search');
  const heading = $('#reading-title');
  const defaultTitle = heading.textContent;
  const playButton = $('#play-list');
  const listenMode = $('#listen-mode');
  let builtIn = [], custom = new Map(), progress = {}, visible = [];
  let filter = 'all', hideEnglish = false, hideChinese = false, editEntry = null;
  let playback = 0, continuous = false;

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
  }

  function reload() {
    progress = read(MASTERY, {});
    custom = new Map(sync.customEntries(read(CUSTOM, [])).map((entry) => [entry.id, entry]));
  }

  const isBuiltInOverride = (id) => id.startsWith('builtin:');
  const storageId = (entry) => typeof entry.id === 'number' ? 'builtin:' + entry.id : entry.id;
  const isMastered = (entry) => progress[entry.id] === true;
  const activeWords = () => sync.activeReadingWords(builtIn, custom);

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
    playButton.textContent = '▶ 连续朗读';
    playButton.setAttribute('aria-pressed', 'false');
    list.querySelector('.is-speaking')?.classList.remove('is-speaking');
  }

  function speak(entry, row, run, mode = 'en1', next) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      stop();
      message('此浏览器没有可用的朗读功能。');
      return;
    }
    list.querySelector('.is-speaking')?.classList.remove('is-speaking');
    row?.classList.add('is-speaking');
    const phrases = [[entry.w, 'en-GB']];
    if (mode === 'en2') phrases.push([entry.w, 'en-GB']);
    if (mode === 'en_zh' && typeof entry.m === 'string' && entry.m.trim()) phrases.push([entry.m, 'zh-CN']);
    let index = 0;
    const sayNext = () => {
      if (run !== playback) return;
      if (index === phrases.length) {
        row?.classList.remove('is-speaking');
        next?.();
        return;
      }
      const [text, lang] = phrases[index++];
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = .86;
      utterance.onend = sayNext;
      utterance.onerror = () => {
        if (run !== playback) return;
        stop();
        message('朗读未能播放，请检查设备的语音设置后重试。');
      };
      window.speechSynthesis.speak(utterance);
    };
    sayNext();
  }

  function headerStats(all) {
    const count = all.filter(isMastered).length;
    $('#reading-stats').textContent =
      '阅读已掌握 ' + count + ' / ' + all.length + ' 词 · 自定义 ' +
      all.filter(isCustomWord).length + ' 条 · 当前显示 ' + visible.length + ' 条';
  }

  function render() {
    const needle = search.value.trim().toLowerCase();
    const all = activeWords();
    visible = all.filter((entry) => {
      if (filter === 'mastered' && !isMastered(entry)) return false;
      if (filter === 'unmastered' && isMastered(entry)) return false;
      if (['productive', 'recognise'].includes(filter) && entry.c !== filter) return false;
      return !needle || [entry.w, entry.p, entry.m, entry.u].some((value) => String(value || '').toLowerCase().includes(needle));
    });
    list.replaceChildren(...visible.map(wordRow));
    $('#empty').hidden = visible.length !== 0;
    heading.textContent = document.title = custom.get(TITLE_ID)?.title || defaultTitle;
    headerStats(all);
  }

  function wordRow(entry) {
    const mastered = isMastered(entry);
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
        headerStats(activeWords());
      }
      window.IeltsStudySync?.notifyChange();
    });
    label.prepend(checkbox);
    const edit = element('button', '', '编辑');
    edit.type = 'button';
    edit.addEventListener('click', () => openWord(entry));
    const remove = element('button', 'danger', '删除');
    remove.type = 'button';
    remove.addEventListener('click', () => deleteWord(entry));
    actions.append(say, label, edit, remove);
    row.append(actions);
    return row;
  }

  function openWord(entry = null) {
    editEntry = entry;
    $('#word-dialog-title').textContent = entry ? '编辑词条 / 备注' : '添加生词 / 备注';
    for (const field of ['w', 'p', 'm', 'u']) form.elements[field].value = entry?.[field] ?? '';
    form.elements.priority.checked = entry?.c === 'productive';
    $('#delete-word').hidden = !entry;
    message('', $('#word-form-message'));
    sync.showDialog(dialog);
  }

  function saveWords() {
    localStorage.setItem(CUSTOM, JSON.stringify([...custom.values()]));
    stop();
    render();
    window.IeltsStudySync?.notifyChange();
  }

  function updatedAt(previous) {
    const timestamp = previous?.updatedAt ?? previous?.recordedAt;
    const last = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp) || 0;
    return new Date(Math.max(Date.now(), last + 1)).toISOString();
  }

  function markDeleted(entries) {
    for (const entry of entries) {
      const id = storageId(entry);
      custom.set(id, { ...entry, id, deleted: true, updatedAt: updatedAt(entry) });
    }
  }

  function confirmWordRemoval(entries, prompt) {
    if (!window.confirm(prompt)) return null;
    const confirmed = new Set(entries.map((entry) => entry.id));
    reload();
    return activeWords().filter((entry) => confirmed.has(entry.id));
  }

  function deleteWord(entry) {
    if (!window.confirm('删除这个词条？')) return;
    reload();
    const current = activeWords().find((item) => item.id === entry.id);
    if (current) {
      markDeleted([current]);
      saveWords();
    }
    sync.closeDialog(dialog);
    message('词条已删除。');
  }

  function wordKey(word) {
    return word.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function newCustomId(key) {
    const base = 'custom:' + key;
    let id = base;
    // A renamed word keeps its ID and mastery.
    for (let suffix = 2; custom.has(id); suffix++) id = base + ':' + suffix;
    return id;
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
    const editId = editEntry && storageId(editEntry);
    const matching = [...custom.values()].filter((entry) => isCustomWord(entry) && wordKey(entry.w) === key);
    const savingCustom = !editEntry || isCustomWord(editEntry);
    if (savingCustom && matching.some((entry) => entry.deleted !== true && entry.id !== editId)) {
      message('已记录这个生词，请在词单中编辑原词条。', $('#word-form-message'));
      return;
    }
    const id = editId ?? matching[0]?.id ?? newCustomId(key);
    const c = form.elements.priority.checked ? 'productive' : 'recognise';
    custom.set(id, { id, w, p, m, c, u, updatedAt: updatedAt(custom.get(id)) });
    saveWords();
    sync.closeDialog(dialog);
    message('词条已保存。');
  });

  $('#add-word').addEventListener('click', () => openWord());
  $('#close-word').addEventListener('click', () => sync.closeDialog(dialog));
  $('#delete-word').addEventListener('click', () => { if (editEntry) deleteWord(editEntry); });

  $('#delete-mastered').addEventListener('click', () => {
    reload();
    const entries = activeWords().filter(isMastered);
    if (!entries.length) return message('没有可删除的已掌握词条。');
    markDeleted(entries);
    saveWords();
    message('已删除 ' + entries.length + ' 条已掌握词条。');
  });
  $('#clear-all-words').addEventListener('click', () => {
    reload();
    const entries = activeWords();
    if (!entries.length) return message('当前词单已清空。');
    const confirmed = confirmWordRemoval(entries, '清空当前词单中的全部 ' + entries.length + ' 条词条？');
    if (!confirmed) return;
    markDeleted(confirmed);
    if (confirmed.length) saveWords();
    message('已删除 ' + confirmed.length + ' 条词条。');
  });
  $('#restore-default-words').addEventListener('click', () => {
    reload();
    const removed = [...custom.values()]
      .filter((entry) => isBuiltInOverride(entry.id) && entry.deleted === true)
      .map((entry) => entry.id);
    if (!removed.length) return message('默认词条均已显示在词单中。');
    if (!window.confirm('恢复已删除的默认词条？')) return;
    reload();
    let restored = 0;
    for (const id of removed) {
      const current = custom.get(id);
      if (current?.deleted !== true) continue;
      const { deleted, ...entry } = current;
      // A newer active override supersedes the deletion on other devices.
      custom.set(id, { ...entry, updatedAt: updatedAt(entry) });
      restored++;
    }
    if (restored) saveWords();
    message('已恢复 ' + restored + ' 条默认词条。');
  });

  function parseBatch(text) {
    return text.split(/\r\n?|\n/).flatMap((raw) => {
      // Keep leading and trailing tabs so empty pasted columns retain their positions.
      const line = raw.replace(/^[^\S\t]+/, '').replace(/^(?:\d+[.)]|[-•*])(?:\s+|$)/, '');
      if (!line.trim()) return [];
      let w, p = '', m = '', u = '';
      const delimiter = line.includes('\t') ? '\t' : line.includes('|') ? '|' : '';
      if (delimiter) {
        const fields = line.split(delimiter).map((field) => field.trim());
        if (fields.length === 2) {
          w = fields[0];
          if (/^\/[^/]+\/$/.test(fields[1])) p = fields[1];
          else m = fields[1];
        } else {
          const [word, ipa, meaning, ...notes] = fields;
          [w, p, m, u] = [word, ipa, meaning, notes.join(delimiter === '|' ? ' | ' : '\t')];
        }
      } else {
        const match = line.match(/^(.+?)(?:\s+(\/[^/]+\/)\s*|\s+-\s+|\s*[–—:：]\s*)(.*)$/);
        [w, p = '', m = ''] = match ? match.slice(1).map((field) => field?.trim()) : [line.trim()];
      }
      return w ? [{ w, p, m, u }] : [];
    });
  }

  batchTitle.placeholder = defaultTitle;
  $('#batch-import-btn').addEventListener('click', () => {
    reload();
    batchTitle.value = batchTitle.defaultValue = custom.get(TITLE_ID)?.title || '';
    batchText.value = '';
    batchPriority.checked = false;
    message('', $('#batch-form-message'));
    sync.showDialog(batchDialog);
  });
  $('#close-batch').addEventListener('click', () => sync.closeDialog(batchDialog));
  $('#batch-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const replace = event.submitter?.id === 'batch-replace';
    const title = batchTitle.value.trim();
    const renamed = title !== batchTitle.defaultValue.trim();
    const imported = parseBatch(batchText.value);
    if (!imported.length && (replace || !renamed)) {
      message('请粘贴要导入的词条，或填写新标题后选择追加。', $('#batch-form-message'));
      return;
    }
    reload();
    const entries = activeWords();
    if (replace && entries.length) {
      const confirmed = confirmWordRemoval(entries, '删除当前词单的旧词条，并导入粘贴的新词条？');
      if (!confirmed) return;
      markDeleted(confirmed);
    }
    const activeKeys = new Set(activeWords().map((entry) => wordKey(entry.w)));
    const knownWords = new Map([...custom.values()].filter(isCustomWord).map((entry) => [wordKey(entry.w), entry]));
    const c = batchPriority.checked ? 'productive' : 'recognise';
    let added = 0;
    for (const entry of imported) {
      const key = wordKey(entry.w);
      if (activeKeys.has(key)) continue;
      activeKeys.add(key);
      const previous = knownWords.get(key);
      const id = previous?.id ?? newCustomId(key);
      custom.delete(id);
      custom.set(id, { id, ...entry, c, updatedAt: updatedAt(previous) });
      added++;
    }
    if (renamed) {
      custom.set(TITLE_ID, { id: TITLE_ID, w: TITLE_ID, title, updatedAt: updatedAt(custom.get(TITLE_ID)) });
    }
    if (added || renamed) saveWords();
    sync.closeDialog(batchDialog);
    const result = imported.length ? '已导入 ' + added + ' 条词条。' : '';
    const duplicates = imported.length - added;
    message(result + (duplicates ? '已跳过 ' + duplicates + ' 条重复词条。' : '') +
      (renamed ? '词单标题已更新。' : ''));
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

  playButton.addEventListener('click', () => {
    if (continuous) { stop(); return; }
    if (!visible.length) return;
    stop();
    const run = playback;
    const mode = listenMode.value;
    continuous = true;
    playButton.textContent = '■ 停止朗读';
    playButton.setAttribute('aria-pressed', 'true');
    let index = 0;
    const next = () => {
      if (run !== playback) return;
      if (index === visible.length) { stop(); return; }
      const row = list.children[index];
      row?.scrollIntoView({ block: 'nearest' });
      speak(visible[index++], row, run, mode, next);
    };
    next();
  });

  $('#export-reading').addEventListener('click', () => {
    reload();
    sync.download({ format: FORMAT, progress, custom: [...custom.values()] }, '阅读记词进度.json');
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
  render();
  fetch('./words.json').then((response) => {
    if (!response.ok) throw new Error('词单载入失败');
    return response.json();
  }).then((entries) => {
    builtIn = entries;
    for (const id of ['delete-mastered', 'clear-all-words', 'batch-replace']) $('#' + id).disabled = false;
    stop();
    render();
  }).catch(() => message('词单载入失败，请刷新重试。'));
})();
