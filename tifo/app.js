'use strict';

/* =====================================================================
 * Tifo 听写 · 本地版
 *   句子听写（原站题型）：整句音频 + 挖空填词 + 背景图
 *   单词听写（备用）：单词音频 → 写词
 * 数据：data/index.json + data/g/<id>.json
 * 媒体：media/<id>/*（单词/例句/真题）、media-s/<id>/*（句子音频 + 背景图）
 * 存档：localStorage（tifo.v1.*）
 * ===================================================================== */

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const LS_KEY = 'tifo.v1';
const emptySave = () => ({ progress: {}, stats: { attempts: 0, correct: 0, days: {} }, mode: 'sentence' });
const store = {
  data: emptySave(),
  load() {
    this.data = emptySave();
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) this.data = Object.assign(this.data, JSON.parse(raw));
    } catch {}
    this.data.progress = this.data.progress || {};
    this.data.stats = { attempts: 0, correct: 0, days: {}, ...this.data.stats };
    this.data.stats.days = this.data.stats.days || {};
    if (!this.data.mode) this.data.mode = 'sentence';
    return this;
  },
  save() {
    this.data.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(this.data));
      window.IeltsStudySync?.notifyChange();
    } catch {}
  },
  prog(gid) {
    const k = String(gid);
    if (!this.data.progress[k]) this.data.progress[k] = { done: {}, wrong: {}, pos: 0 };
    const p = this.data.progress[k];
    p.done = p.done || {};
    p.wrong = p.wrong || {};
    p.pos = p.pos || 0;
    return p;
  },
  bump(ok) {
    const s = this.data.stats;
    s.attempts++;
    if (ok) s.correct++;
    const d = new Date().toISOString().slice(0, 10);
    s.days[d] = (s.days[d] || 0) + 1;
    this.save();
  },
};
store.load();

/* ---------------- 状态 ---------------- */
const S = {
  index: null,
  cache: new Map(),
  allLoaded: false,
  wordsIndex: null,
  cur: null,
  queue: [],
  i: 0,
  mode: 'seq',
  modeType: store.data.mode || 'sentence',   // sentence | word
  answered: [],
  revealed: false,
  subject: 'all',
  autoNextTimer: null,
};

/* ---------------- 工具 ---------------- */
const norm = (s) =>
  String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9'\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const loose = (s) => norm(s).replace(/[-\s]/g, '');

function toast(msg, ms = 1600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

function shuffle(a) {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ---------------- 视图切换 ---------------- */
function show(name) {
  $$('.view').forEach((v) => (v.hidden = v.id !== `view-${name}`));
  $$('.nav-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.view === name));
  if (name !== 'practice') window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- 数据加载 ---------------- */
async function loadGroup(gid) {
  const k = String(gid);
  if (S.cache.has(k)) return S.cache.get(k);
  const r = await fetch(`data/g/${k}.json`);
  if (!r.ok) throw new Error(`词包 ${gid} 载入失败`);
  const d = await r.json();
  S.cache.set(k, d);
  return d;
}

async function loadAllGroups() {
  if (S.allLoaded) return;
  const list = S.index.groups.slice();
  let done = 0;
  const worker = async () => {
    for (;;) {
      const g = list.shift();
      if (!g) return;
      try {
        await loadGroup(g.id);
        done++;
        if (done % 20 === 0) $('#lobbySub').textContent = `正在建立词条索引 ${done}…`;
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  S.allLoaded = true;
  buildWordsIndex();
}

function buildWordsIndex() {
  const arr = [];
  for (const [, g] of S.cache) for (const w of g.words) arr.push({ gid: g.id, gname: g.name, w });
  S.wordsIndex = arr;
}

/* ---------------- 大厅 ---------------- */
async function renderLobby() {
  const idx = await (await fetch('data/index.json')).json();
  S.index = idx;
  const doneWords = Object.values(store.data.progress).reduce((s, p) => s + Object.keys(p.done || {}).length, 0);
  $('#lobbySub').textContent =
    `${idx.totalGroups} 个词包 · ${idx.totalWords} 个词条 · ${idx.totalSentences || 0} 道句子题 · 已过 ${doneWords} 条` +
    (S.modeType === 'sentence' ? ' · 当前：句子听写' : ' · 当前：单词听写');
  renderGrid();
  show('lobby');
}

function renderGrid() {
  const kw = $('#search').value.trim().toLowerCase();
  const sub = S.subject;
  const grid = $('#groupGrid');
  const list = S.index.groups.filter((g) => {
    if (sub !== 'all' && String(g.subjectId) !== sub) return false;
    if (kw && !g.name.toLowerCase().includes(kw)) return false;
    return true;
  });

  grid.innerHTML = list
    .map((g) => {
      const p = store.data.progress[String(g.id)];
      const done = p ? Object.keys(p.done || {}).length : 0;
      const wrong = p ? Object.keys(p.wrong || {}).length : 0;
      const pct = Math.min(100, Math.round((done / g.count) * 100));
      return `<article class="card" data-gid="${g.id}">
        <div class="card-cover">${g.cover ? `<img src="${esc(g.cover)}" alt="" loading="lazy">` : '📘'}</div>
        <div class="card-body">
          <div class="card-title">${esc(g.name)}</div>
          <div class="card-intro">${esc(g.intro || '')}</div>
          <div class="card-meta">
            <span class="pill ${g.subjectId === 3 ? 'wr' : 'li'}">${esc(g.subject)}</span>
            <span class="pill">${g.count} 题</span>
            ${done ? `<span class="pill done">${done}/${g.count} · ${pct}%</span>` : ''}
            ${wrong ? `<span class="pill" style="background:#fdeceb;color:#f04438">错 ${wrong}</span>` : ''}
          </div>
        </div>
      </article>`;
    })
    .join('');

  if (!list.length) grid.innerHTML = `<div class="sub" style="grid-column:1/-1;padding:30px;text-align:center">没有匹配的词包</div>`;

  grid.querySelectorAll('.card').forEach((el) => el.addEventListener('click', () => startGroup(Number(el.dataset.gid))));
}

function renderSearchHits(kw) {
  const box = $('#searchHits');
  const q = kw.trim().toLowerCase();
  if (q.length < 2) { box.hidden = true; box.innerHTML = ''; return; }
  if (!S.wordsIndex) {
    box.hidden = false;
    box.innerHTML = `<div class="sub" style="padding:8px 2px">正在建立词条索引…</div>`;
    loadAllGroups().then(() => renderSearchHits(kw));
    return;
  }
  const hits = S.wordsIndex.filter((x) => x.w.en.toLowerCase().includes(q) || (x.w.cn || '').includes(q)).slice(0, 24);
  if (!hits.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<div class="sub" style="margin-bottom:8px">词条命中 ${hits.length} 条</div>` +
    hits.map((h) => `<div class="hit" data-gid="${h.gid}" data-en="${esc(h.w.en)}">
        <div><b>${esc(h.w.en)}</b> <span>${esc(h.w.cn)}</span></div>
        <span>${esc(h.gname)}</span>
      </div>`).join('');
  box.querySelectorAll('.hit').forEach((el) =>
    el.addEventListener('click', () => startGroup(Number(el.dataset.gid), { jumpTo: el.dataset.en }))
  );
}

/* ---------------- 开始练习 ---------------- */
function resetStage() {
  $('#detail').hidden = true;
  $('#answer').value = '';
  $('#answer').disabled = false;
  $('#answer').classList.remove('is-ok', 'is-bad');
  $('#feedback').textContent = '';
  $('#feedback').className = 'answer-feedback';
  $('#hintCn').textContent = '';
  $('#btnHint').hidden = false;
  $('#sentInput').value = '';
  $('#sentInput').disabled = false;
  $('#sentInput').classList.remove('is-ok', 'is-bad');
  $('#sentInput').style.width = '180px';
  $('#dictHint').textContent = '';
  $('#dictVerdict').textContent = '';
  $('#dictVerdict').className = 'dict-verdict';
  S.revealed = false;
  clearTimeout(S.autoNextTimer);
}

async function startGroup(gid, opts = {}) {
  const g = await loadGroup(gid);
  S.cur = g;
  S.answered = [];
  resetStage();

  const p = store.prog(gid);
  let words = g.words.slice();
  if (S.mode === 'shuffle') words = shuffle(words);
  S.queue = words;
  S.i = 0;

  if (opts.jumpTo) {
    const k = words.findIndex((w) => w.en === opts.jumpTo);
    S.i = k >= 0 ? k : 0;
  } else if (!opts.fresh && p.pos > 0 && p.pos < words.length) {
    S.i = p.pos;
    toast(`从上次的 ${p.pos + 1} / ${words.length} 继续`);
  }

  $('#pGroupName').textContent = g.name;
  $('#btnMode').textContent = S.mode === 'seq' ? '顺序' : '随机';
  $('#pPlan').textContent = S.modeType === 'sentence' ? '句子听写' : '单词听写';
  $('#btnModeType').textContent = S.modeType === 'sentence' ? '切到单词' : '切到句子';
  $('#stage-sentence').hidden = S.modeType !== 'sentence';
  $('#stage-word').hidden = S.modeType !== 'word';

  show('practice');
  renderQuestion();
}

function currentWord() { return S.queue[S.i]; }

function renderQuestion() {
  if (!currentWord()) return finish();
  const total = S.queue.length;
  $('#pProgress').textContent = `${S.i + 1} / ${total}`;
  $('#progressFill').style.width = `${(S.i / total) * 100}%`;
  resetStage();
  if (S.modeType === 'sentence') renderSentence();
  else renderWord();
}

/* ---- 句子听写 ---- */
function renderSentence() {
  const w = currentWord();
  const s = w.sent;
  if (!s) { renderWord(); return; }

  $('#dictTag').textContent = '听力真题原文';
  $('#sentLeft').textContent = s.left;
  $('#sentRight').textContent = s.right;
  const inp = $('#sentInput');
  inp.value = '';
  inp.disabled = false;
  inp.style.width = '180px';

  if (s.img) $('#dictBg').style.backgroundImage = `url("${s.img}")`;
  else $('#dictBg').style.backgroundImage = 'none';

  playSentence();
  setTimeout(() => inp.focus(), 50);
}

function playSentence() {
  const w = currentWord();
  if (w && w.sent && w.sent.au) playUrl(w.sent.au, w.sent.text, $('#sentPlay'));
  else toast('这题没有句子音频');
}

/* ---- 单词听写 ---- */
function renderWord() {
  const w = currentWord();
  $('#hintCn').textContent = '';
  $('#btnHint').hidden = false;
  const inp = $('#answer');
  inp.value = '';
  inp.disabled = false;
  inp.classList.remove('is-ok', 'is-bad');
  $('#feedback').textContent = '';
  $('#feedback').className = 'answer-feedback';
  inp.focus();
  playWord();
}

/* ---------------- 音频 ---------------- */
const player = new Audio();
player.preload = 'auto';
let playback = 0;

function playUrl(url, text, btn = $('#btnPlay')) {
  if (!url) return;
  const run = ++playback;
  const fallback = window.TifoAudioFallback;
  const finish = () => {
    if (run === playback) btn.classList.remove('is-playing');
  };
  fallback?.stop();
  player.onerror = null;
  player.pause();
  $('#btnPlay').classList.remove('is-playing');
  $('#sentPlay').classList.remove('is-playing');
  btn.classList.add('is-playing');
  let handled = false;
  const failed = (error) => {
    if (run !== playback || handled) return;
    handled = true;
    if (error?.name !== 'NotAllowedError' && fallback?.speak(url, text, finish, toast)) return;
    finish();
    toast(error?.name === 'NotAllowedError' ? '浏览器挡住了自动播放，点重播再试' : '音频未能播放，请点重播');
  };
  if (fallback?.needsSpeech(player, url)) {
    failed();
    return;
  }
  player.src = url;
  player.onended = finish;
  player.onerror = () => { if (player.error) failed(player.error); };
  player.play()?.catch(failed);
}

function playWord() {
  const w = currentWord();
  if (!w) return;
  if (w.au && w.au.length) playUrl(w.au[0], w.en);
  else if (w.exAu) playUrl(w.exAu, w.ex);
  else toast('这条没有音频');
}

function playExample() {
  const w = currentWord();
  if (!w) return;
  if (w.exAu) playUrl(w.exAu, w.ex);
  else toast('没有例句音频');
}

function playExam() {
  const w = currentWord();
  if (!w) return;
  if (w.examAu) playUrl(w.examAu, w.exam);
  else toast('没有真题音频');
}

/* ---------------- 提交 ---------------- */
function submit() {
  if (S.modeType === 'sentence') return submitSentence();
  return submitWord();
}

function submitSentence() {
  if (S.revealed) { next(); return; }
  const w = currentWord();
  if (!w || !w.sent) return;
  const inp = $('#sentInput');
  const val = inp.value;
  if (!val.trim()) { toast('先写点东西'); return; }

  const ans = w.sent.ans;
  const strict = norm(val) === norm(ans);
  const close = !strict && loose(val) === loose(ans);
  const ok = strict || close;

  inp.classList.add(ok ? 'is-ok' : 'is-bad');
  inp.disabled = true;
  const v = $('#dictVerdict');
  if (strict) {
    v.className = 'dict-verdict ok';
    v.innerHTML = '✓ 完全正确';
  } else if (close) {
    v.className = 'dict-verdict ok';
    v.innerHTML = `✓ 正确（连字符/空格可忽略）→ <span class="ans">${esc(ans)}</span>`;
  } else {
    v.className = 'dict-verdict bad';
    v.innerHTML = `✗ 正确答案：<span class="ans">${esc(ans)}</span>`;
  }
  $('#dictHint').textContent = w.sent.tr || '';

  recordAnswer(w, ok, val);
  S.revealed = true;

  if (!ok) {
    renderDetail(w);
    $('#detail').hidden = false;
    setTimeout(() => $('#detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 120);
  } else {
    S.autoNextTimer = setTimeout(() => { if (S.revealed) next(); }, 1100);
  }
}

function submitWord() {
  if (S.revealed) { next(); return; }
  const w = currentWord();
  if (!w) return;
  const inp = $('#answer');
  const val = inp.value;
  if (!val.trim()) { toast('先写点东西'); return; }

  const strict = norm(val) === norm(w.en);
  const close = !strict && loose(val) === loose(w.en);
  const ok = strict || close;

  inp.classList.add(ok ? 'is-ok' : 'is-bad');
  inp.disabled = true;
  const fb = $('#feedback');
  if (strict) {
    fb.className = 'answer-feedback ok';
    fb.innerHTML = '✓ 完全正确';
  } else if (close) {
    fb.className = 'answer-feedback ok';
    fb.innerHTML = `✓ 正确（连字符/空格可忽略）→ <span class="corr">${esc(w.en)}</span>`;
  } else {
    fb.className = 'answer-feedback bad';
    fb.innerHTML = `✗ 正确答案：<span class="corr">${esc(w.en)}</span>`;
  }

  recordAnswer(w, ok, val);
  S.revealed = true;
  renderDetail(w);
  $('#detail').hidden = false;
  $('#detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function recordAnswer(w, ok, val) {
  const p = store.prog(S.cur.id);
  const key = w.id ?? w.en;
  if (ok) { p.done[key] = p.done[key] || 1; delete p.wrong[key]; }
  else p.wrong[key] = { ...p.wrong[key], en: w.en, cn: w.cn, recordedAt: new Date().toISOString() };
  p.pos = S.i + 1;
  store.save();
  store.bump(ok);
  S.answered.push({ w, ok, input: String(val ?? '') });
}

function next() {
  clearTimeout(S.autoNextTimer);
  S.i++;
  if (S.i >= S.queue.length) return finish();
  renderQuestion();
}

function skip() {
  if (S.revealed) { next(); return; }
  const w = currentWord();
  if (!w) return;
  if (S.modeType === 'sentence') {
    const inp = $('#sentInput');
    inp.classList.add('is-bad');
    inp.disabled = true;
    const v = $('#dictVerdict');
    v.className = 'dict-verdict bad';
    v.innerHTML = `已跳过 → 正确答案：<span class="ans">${esc(w.sent.ans)}</span>`;
    $('#dictHint').textContent = w.sent.tr || '';
    recordAnswer(w, false, '');
    S.revealed = true;
    renderDetail(w);
    $('#detail').hidden = false;
  } else {
    const inp = $('#answer');
    inp.classList.add('is-bad');
    inp.disabled = true;
    $('#feedback').className = 'answer-feedback bad';
    $('#feedback').innerHTML = `已跳过 → 正确答案：<span class="corr">${esc(w.en)}</span>`;
    recordAnswer(w, false, '');
    S.revealed = true;
    renderDetail(w);
    $('#detail').hidden = false;
  }
}

/* ---------------- 解析卡 ---------------- */
function renderDetail(w) {
  $('#dWord').textContent = w.en;
  $('#dPhon').innerHTML = [w.uk && `UK ${esc(w.uk)}`, w.us && `US ${esc(w.us)}`]
    .filter(Boolean).map((x) => `<span>${x}</span>`).join('');
  $('#dCn').textContent = [w.pos, w.cn].filter(Boolean).join(' · ');

  if (w.img) {
    $('#dFig').hidden = false;
    $('#dImg').src = w.img;
    $('#dFigCap').textContent = w.ex || '';
  } else {
    $('#dFig').hidden = true;
    $('#dFigCap').textContent = '';
  }

  const row = (id, txt, label) => {
    const el = $(id);
    if (txt) { el.hidden = false; $(label).textContent = txt; } else el.hidden = true;
  };
  row('#dExamRow', w.exam, '#dExam');
  $('#dExamCn').textContent = w.examCn || '';
  row('#dUseRow', w.use, '#dUse');
  row('#dChunkRow', (w.chunk || []).join(' · '), '#dChunk');
  row('#dSynRow', (w.syn || []).join(' · '), '#dSyn');
  row('#dAntRow', (w.ant || []).join(' · '), '#dAnt');
  row('#dTipRow', w.tip, '#dTip');

  $('#dPlayUk').hidden = !(w.au && w.au.length);
  $('#dPlayEx').hidden = !w.exAu;
  $('#dPlayExam').hidden = !w.examAu;
}

/* ---------------- 结算 ---------------- */
function finish() {
  const total = S.answered.length;
  const right = S.answered.filter((a) => a.ok).length;
  const wrong = S.answered.filter((a) => !a.ok);
  const acc = total ? Math.round((right / total) * 100) : 0;

  $('#rTitle').textContent = total === S.queue.length && S.queue.length > 1 ? '本组完成 🎉' : '练习结束';
  $('#rTotal').textContent = total;
  $('#rCorrect').textContent = right;
  $('#rWrong').textContent = wrong.length;
  $('#rAcc').textContent = acc + '%';

  $('#resultWrong').innerHTML = wrong.length
    ? wrong.map((a) => `<div class="wr-item"><span>${esc(a.w.en)}</span><em>${esc(a.w.cn || '')}</em></div>`).join('')
    : '<div class="sub" style="text-align:center">没有错题，漂亮</div>';

  $('#btnRedoWrong').hidden = !wrong.length;
  $('#btnRedoWrong').onclick = () => startWrongOnly();
  show('result');
}

/* ---------------- 只练错题 ---------------- */
async function startWrongOnly() {
  const gid = S.cur ? S.cur.id : null;
  if (!gid) return;
  const g = await loadGroup(gid);
  const p = store.prog(gid);
  const words = g.words.filter((w) => p.wrong[w.id ?? w.en]);
  if (!words.length) { toast('本组没有错题'); return; }

  S.cur = g;
  S.queue = S.mode === 'shuffle' ? shuffle(words) : words;
  S.i = 0;
  S.answered = [];
  resetStage();
  $('#pGroupName').textContent = g.name + ' · 只练错题';
  $('#pProgress').textContent = '';
  $('#progressFill').style.width = '0%';
  show('practice');
  renderQuestion();
}

/* ---------------- 错题本 ---------------- */
async function renderWrongBook() {
  const items = [];
  for (const [gid, p] of Object.entries(store.data.progress)) {
    const wrongs = Object.values(p.wrong || {});
    if (!wrongs.length) continue;
    items.push({ gid: Number(gid), list: wrongs });
  }
  $('#wrongSub').textContent = items.length
    ? `${items.reduce((s, x) => s + x.list.length, 0)} 条，分布在 ${items.length} 个词包`
    : '还没有错题';

  const html = [];
  for (const it of items) {
    let name = `词包 ${it.gid}`;
    try { name = (await loadGroup(it.gid)).name; } catch {}
    html.push(`<div class="wrong-group">
      <h3>${esc(name)} <span>${it.list.length} 条 <button class="mini-btn" data-practice="${it.gid}">练这一组错题</button></span></h3>
      ${it.list.map((w) => `<div class="wrong-item"><b>${esc(w.en)}</b><em>${esc(w.cn || '')}</em></div>`).join('')}
    </div>`);
  }
  $('#wrongList').innerHTML = html.join('') || '<div class="sub">干净得很</div>';
  $$('#wrongList [data-practice]').forEach((b) =>
    b.addEventListener('click', async () => {
      const gid = Number(b.dataset.practice);
      await loadGroup(gid);
      S.cur = S.cache.get(String(gid));
      startWrongOnly();
    })
  );
}

/* ---------------- 统计 ---------------- */
function renderStats() {
  const s = store.data.stats;
  const acc = s.attempts ? Math.round((s.correct / s.attempts) * 100) : 0;
  const groupsTouched = Object.keys(store.data.progress).length;
  const doneWords = Object.values(store.data.progress).reduce((n, p) => n + Object.keys(p.done || {}).length, 0);
  const wrongWords = Object.values(store.data.progress).reduce((n, p) => n + Object.keys(p.wrong || {}).length, 0);
  const today = new Date().toISOString().slice(0, 10);
  const last7 = Array.from({ length: 7 }, (_, k) => {
    const d = new Date(Date.now() - (6 - k) * 864e5).toISOString().slice(0, 10);
    return { d, n: s.days[d] || 0 };
  });
  const max = Math.max(1, ...last7.map((x) => x.n));

  $('#statsGrid').innerHTML = `
    <div class="stat-card"><b>${esc(s.attempts)}</b><span>累计答题</span></div>
    <div class="stat-card"><b>${acc}%</b><span>一次听对率</span></div>
    <div class="stat-card"><b>${doneWords}</b><span>已掌握词条</span></div>
    <div class="stat-card"><b>${wrongWords}</b><span>错题待清</span></div>
    <div class="stat-card"><b>${groupsTouched}</b><span>练过的词包</span></div>
    <div class="stat-card"><b>${esc(s.days[today] || 0)}</b><span>今天答了</span></div>
    <div class="stat-card" style="grid-column:1/-1">
      <b style="font-size:15px;color:var(--ink)">最近 7 天</b>
      <div style="display:flex;align-items:flex-end;gap:10px;height:70px;margin-top:12px">
        ${last7.map((x) => `<div style="flex:1;text-align:center">
          <div style="height:${Math.round((x.n / max) * 50) + 4}px;background:linear-gradient(180deg,#9b7bff,#7c5cff);border-radius:6px 6px 3px 3px"></div>
          <div style="font-size:10px;color:var(--ink-3);margin-top:5px">${x.d.slice(5)}</div>
        </div>`).join('')}
      </div>
    </div>`;
}

/* ---------------- 事件 ---------------- */
function bind() {
  $$('.nav-btn').forEach((b) =>
    b.addEventListener('click', async () => {
      const v = b.dataset.view;
      if (v === 'lobby') { renderLobby(); return; }
      if (v === 'wrong') { await renderWrongBook(); show('wrong'); return; }
      if (v === 'stats') { renderStats(); show('stats'); return; }
    })
  );

  $('#search').addEventListener('input', (e) => {
    renderGrid();
    renderSearchHits(e.target.value);
  });
  $('#search').addEventListener('focus', () => {
    if (!S.allLoaded) loadAllGroups().then(() => renderSearchHits($('#search').value));
  });

  $$('#subjectSeg .seg-btn').forEach((b) =>
    b.addEventListener('click', () => {
      $$('#subjectSeg .seg-btn').forEach((x) => x.classList.remove('is-active'));
      b.classList.add('is-active');
      S.subject = b.dataset.sub;
      renderGrid();
    })
  );

  // 播放/提示
  $('#btnPlay').addEventListener('click', playWord);
  $('#sentPlay').addEventListener('click', playSentence);
  $('#btnHint').addEventListener('click', () => {
    const w = currentWord();
    if (!w) return;
    $('#hintCn').textContent = w.cn || '';
    $('#btnHint').hidden = true;
  });

  // 模式
  $('#btnMode').addEventListener('click', () => {
    S.mode = S.mode === 'seq' ? 'shuffle' : 'seq';
    $('#btnMode').textContent = S.mode === 'seq' ? '顺序' : '随机';
    if (S.cur) startGroup(S.cur.id, { fresh: true });
  });
  $('#btnModeType').addEventListener('click', () => {
    S.modeType = S.modeType === 'sentence' ? 'word' : 'sentence';
    store.data.mode = S.modeType;
    store.save();
    if (S.cur) startGroup(S.cur.id, { fresh: true });
  });

  $('#btnQuit').addEventListener('click', async () => {
    clearTimeout(S.autoNextTimer);
    await renderLobby();
  });
  $('#btnNext').addEventListener('click', next);
  $('#dPlayUk').addEventListener('click', () => {
    const w = currentWord();
    if (w && w.au && w.au.length) playUrl(w.au[w.au.length - 1], w.en);
  });
  $('#dPlayEx').addEventListener('click', playExample);
  $('#dPlayExam').addEventListener('click', playExam);

  $('#btnRedoAll').addEventListener('click', () => startGroup(S.cur.id, { fresh: true }));
  $('#btnBackLobby').addEventListener('click', () => renderLobby());
  $('#btnClearWrong').addEventListener('click', () => {
    Object.keys(store.data.progress).forEach((k) => (store.data.progress[k].wrong = {}));
    store.save();
    renderWrongBook();
    toast('错题已清空');
  });

  // 句子输入框
  const sInp = $('#sentInput');
  sInp.addEventListener('input', () => {
    sInp.style.width = Math.max(180, Math.min(560, sInp.value.length * 15 + 60)) + 'px';
  });
  sInp.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); submitSentence(); return; }
    if (e.key === 'Tab') { e.preventDefault(); playSentence(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); skip(); return; }
    if (e.key === 'Alt') { e.preventDefault(); $('#dictHint').textContent = currentWord()?.sent?.tr || '(无翻译)'; return; }
    if (e.key === 'Control') {
      e.preventDefault();
      const w = currentWord();
      if (w && w.sent) { $('#dictVerdict').className = 'dict-verdict'; $('#dictVerdict').innerHTML = `答案：<span class="ans">${esc(w.sent.ans)}</span>`; }
      return;
    }
  });

  // 单词输入框
  const wInp = $('#answer');
  wInp.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); submitWord(); }
    else if (e.key === 'Tab') { e.preventDefault(); skip(); }
  });

  // 全局快捷键
  document.addEventListener('keydown', (e) => {
    if ($('#view-practice').hidden || $('dialog[open]') || e.target.closest?.('#ielts-hub-bar')) return;
    if (e.key === 'Escape') { clearTimeout(S.autoNextTimer); renderLobby(); return; }

    if (S.modeType === 'sentence') {
      const inInput = document.activeElement === sInp;
      if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) { e.preventDefault(); playSentence(); return; }
      if (!inInput) {
        if (e.key === ' ') { e.preventDefault(); playSentence(); }
        else if (e.key === 'Enter') { e.preventDefault(); S.revealed ? next() : submitSentence(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); skip(); }
        else if (e.key === 'Tab') { e.preventDefault(); playSentence(); }
      }
    } else {
      const inInput = document.activeElement === wInp;
      if (e.ctrlKey && (e.code === 'Space' || e.key === ' ')) { e.preventDefault(); playWord(); return; }
      if (e.ctrlKey && e.key === '2') { e.preventDefault(); playExample(); return; }
      if (e.ctrlKey && e.key === '3') { e.preventDefault(); playExam(); return; }
      if (!inInput) {
        if (e.key === ' ') { e.preventDefault(); playWord(); }
        else if (e.key === '2') { e.preventDefault(); playExample(); }
        else if (e.key === '3') { e.preventDefault(); playExam(); }
        else if (e.key === 'Enter') { e.preventDefault(); S.revealed ? next() : submitWord(); }
      }
    }
  });
}

/* ---------------- 启动 ---------------- */
(async function boot() {
  bind();
  window.addEventListener('ielts-hub:updated', ({ detail }) => {
    if (detail.source === 'local-edit' || !detail.keys.includes(LS_KEY)) return;
    store.load();
    if (!$('#view-practice').hidden) {
      toast('学习进度已同步，本题可以继续作答。');
      return;
    }
    S.modeType = store.data.mode;
    if (!$('#view-lobby').hidden) renderLobby().catch(() => toast('进度已同步，请刷新查看。'));
    if (!$('#view-wrong').hidden) renderWrongBook().catch(() => toast('进度已同步，请刷新查看。'));
    if (!$('#view-stats').hidden) renderStats();
  });
  await renderLobby();
  setTimeout(() => loadAllGroups(), 1200);
})();
