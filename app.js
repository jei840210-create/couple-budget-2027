/* 2027 부부 가계부 — standalone GitHub Pages web app
 * 로그인 전(기기에만 저장): localStorage — tx:<id>, cfg:budget, cfg:theme
 * 로그인 후(부부 실시간 연동): Firebase Auth + Firestore
 *   households/{hid}                 { ownerUid, memberUids(최대 2명), inviteCode, budget, createdAt, updatedAt }
 *   households/{hid}/items/{itemId}  { id, date, who, category, amount, memo, pay, createdAt, updatedAt, deleted }
 *   invites/{code}                   { ownerUid, householdId, createdAt }
 *   users/{uid}                      { householdId, email, createdAt }
 */
(() => {
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyBDcBBxD18iYisFSEGUF0PoKG5JiB3e920',
    authDomain: 'couple-budget-2027.firebaseapp.com',
    projectId: 'couple-budget-2027',
    storageBucket: 'couple-budget-2027.firebasestorage.app',
    messagingSenderId: '377554299246',
    appId: '1:377554299246:web:dcb5f64ed1c6498b2c397f'
  };

  const CATS = [
    { name: '식비', icon: 'cat-food', tone: 'food' },
    { name: '장보기', icon: 'cat-grocery', tone: 'grocery' },
    { name: '외식', icon: 'cat-dining', tone: 'dining' },
    { name: '생활용품', icon: 'cat-household', tone: 'household' },
    { name: '교통', icon: 'cat-transit', tone: 'transit' },
    { name: '주거비', icon: 'cat-housing', tone: 'housing' },
    { name: '기타', icon: 'glyph-ellipsis', tone: 'etc' }
  ];
  const WHO_LABEL = { '남편': '인용', '아내': '별봉이' };
  const KEY_TX_PREFIX = 'tx:';
  const KEY_BUDGET = 'cfg:budget';
  const KEY_THEME = 'cfg:theme';
  const INVITE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  let curMonth = (new Date().getFullYear() === 2026 && new Date().getMonth() === 11) ? 0 : 1; // 0 = 2026-12, 1..12 = 2027-01..12
  let filterWho = 'all';
  let filterCat = null;
  let editingId = null;
  let deleteArmed = false;
  let formWho = '남편';
  let formCat = '식비';
  let formPay = '카드';

  // ---- 실시간 연동 상태 ----
  let fbReady = false;
  let fbAuth = null;
  let fbDb = null;
  let currentUser = null;
  let syncMode = 'local';       // 'local' | 'cloud'
  let householdId = null;
  let householdData = null;
  let cloudTxs = new Map();
  let cloudDocIds = new Map();
  let cloudBudget = 0;
  let unsubHousehold = null;
  let unsubItems = null;
  let pendingInvite = readInviteFromUrl();
  let localOnly = false;
  let signupMode = false;
  let handlingSignIn = false;
  let logoutArmed = false;
  let migrateDismissed = false;
  let lastJoinError = '';

  try {
    const savedWho = sessionStorage.getItem('lastWho');
    if (savedWho === '남편' || savedWho === '아내') formWho = savedWho;
  } catch (e) {}

  const $ = id => document.getElementById(id);
  const fmt = n => Math.round(n || 0).toLocaleString('ko-KR');
  const parseNum = s => parseInt(String(s || '').replace(/[^\d]/g, ''), 10) || 0;

  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  // ---------------- 데이터 읽기 (로컬 / 실시간 공통) ----------------

  function loadTransactions() {
    const list = [];
    if (syncMode === 'cloud') {
      cloudTxs.forEach(obj => {
        if (!obj || obj.deleted) return;
        if (obj.id && obj.date && typeof obj.amount === 'number') list.push(obj);
      });
    } else {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(KEY_TX_PREFIX)) continue;
        try {
          const obj = JSON.parse(localStorage.getItem(k));
          if (obj && obj.id && obj.date && typeof obj.amount === 'number') list.push(obj);
        } catch (e) {}
      }
    }
    list.sort((a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || '')));
    return list;
  }

  function getTxById(id) {
    if (syncMode === 'cloud') return cloudTxs.get(id) || null;
    const raw = localStorage.getItem(KEY_TX_PREFIX + id);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function loadBudget() {
    if (syncMode === 'cloud') return cloudBudget > 0 ? cloudBudget : 0;
    const v = parseNum(localStorage.getItem(KEY_BUDGET));
    return v > 0 ? v : 0;
  }

  function monthPrefix(m) {
    if (m === 0) return '2026-12';
    return `2027-${String(m).padStart(2, '0')}`;
  }

  function monthTitle(m) {
    return m === 0 ? '2026년 12월' : `2027년 ${m}월`;
  }

  function monthNumber(m) {
    return m === 0 ? 12 : m;
  }

  function catIconHtml(cat, size) {
    const info = CATS.find(c => c.name === cat) || CATS[CATS.length - 1];
    return `<svg class="glyph cat-icon tone-${info.tone}" style="width:${size}px;height:${size}px" aria-hidden="true"><use href="#${info.icon}"></use></svg>`;
  }

  function render() {
    const monthNo = monthNumber(curMonth);
    $('monthLabel').textContent = monthTitle(curMonth);
    $('prevMonth').disabled = curMonth <= 0;
    $('nextMonth').disabled = curMonth >= 12;

    const all = loadTransactions();
    const mp = monthPrefix(curMonth);
    const inMonth = all.filter(t => t.date.startsWith(mp));

    let total = 0, sumMe = 0, sumWife = 0;
    const byCat = {};
    CATS.forEach(c => { byCat[c.name] = 0; });

    inMonth.forEach(t => {
      total += t.amount;
      if (t.who === '남편') sumMe += t.amount;
      else if (t.who === '아내') sumWife += t.amount;
      if (byCat[t.category] === undefined) byCat[t.category] = 0;
      byCat[t.category] += t.amount;
    });

    $('heroTitle').textContent = `${monthNo}월 부부 총 지출`;
    $('heroCount').textContent = `${inMonth.length}건`;
    $('heroTotal').textContent = fmt(total);
    $('sumMe').textContent = `${fmt(sumMe)}원`;
    $('sumWife').textContent = `${fmt(sumWife)}원`;

    const budget = loadBudget();
    const bar = $('heroBar');
    if (budget > 0) {
      const pct = Math.min(100, Math.round((total / budget) * 100));
      bar.style.width = `${pct}%`;
      bar.classList.toggle('over', total > budget);
      const diff = budget - total;
      if (diff >= 0) {
        $('heroBudgetLine').textContent = `예산 ${fmt(budget)}원 중 ${fmt(diff)}원 남음 (${pct}%)`;
      } else {
        $('heroBudgetLine').textContent = `예산 ${fmt(budget)}원보다 ${fmt(-diff)}원 초과`;
      }
    } else {
      bar.style.width = '0%';
      bar.classList.remove('over');
      $('heroBudgetLine').textContent = '예산 미설정 · 오른쪽 위 톱니로 정해 보세요';
    }

    // Categories
    const maxCat = Math.max(1, ...Object.values(byCat));
    $('catHint').textContent = filterCat ? `${filterCat}만 보는 중 · 다시 눌러 해제` : '누르면 모아 보기';
    $('catList').innerHTML = CATS.map(c => {
      const amt = byCat[c.name] || 0;
      const pct = Math.round((amt / maxCat) * 100);
      const selected = filterCat === c.name;
      return `
        <button type="button" class="cat-row" data-cat="${c.name}" style="${filterCat && !selected ? 'opacity:.45' : ''}">
          <span class="cat-pic">${catIconHtml(c.name, 30)}</span>
          <div class="cat-mid">
            <div class="cat-name-line">
              <span>${c.name}</span>
              ${total > 0 && amt > 0 ? `<span class="caption">${Math.round((amt / total) * 100)}%</span>` : ''}
            </div>
            <div class="cat-track"><div class="cat-fill" style="width:${pct}%"></div></div>
          </div>
          <div class="cat-amt">${fmt(amt)}원</div>
        </button>
      `;
    }).join('');

    $('catList').querySelectorAll('.cat-row').forEach(btn => {
      btn.addEventListener('click', () => {
        const c = btn.dataset.cat;
        filterCat = filterCat === c ? null : c;
        render();
      });
    });

    // Filtered list
    let filtered = inMonth;
    if (filterWho !== 'all') filtered = filtered.filter(t => t.who === filterWho);
    if (filterCat) filtered = filtered.filter(t => t.category === filterCat);

    const listSum = filtered.reduce((s, t) => s + t.amount, 0);
    const labelParts = [];
    if (filterWho !== 'all') labelParts.push(WHO_LABEL[filterWho] || filterWho);
    if (filterCat) labelParts.push(filterCat);
    $('listTitle').textContent = labelParts.length ? `${labelParts.join(' · ')} 내역` : '지출 내역';
    $('listSum').textContent = `${fmt(listSum)}원`;

    if (filtered.length === 0) {
      $('txList').innerHTML = `<div class="empty">${inMonth.length === 0 ? `아직 ${monthNo}월 기록이 없어요.<br>아래 <b>지출 기록</b> 버튼으로 첫 내역을 남겨 보세요.` : '조건에 맞는 내역이 없어요.'}</div>`;
      return;
    }

    const groups = {};
    filtered.forEach(t => {
      (groups[t.date] = groups[t.date] || []).push(t);
    });
    const dates = Object.keys(groups).sort((a, b) => b.localeCompare(a));

    $('txList').innerHTML = dates.map(d => {
      const parts = d.split('-');
      const dayTitle = `${Number(parts[1])}월 ${Number(parts[2])}일`;
      const rows = groups[d].map(t => {
        const dotColor = t.who === '남편' ? 'var(--who-me)' : 'var(--who-wife)';
        const whoText = WHO_LABEL[t.who] || t.who;
        const memoText = escapeHtml(t.memo || t.category);
        return `
          <button type="button" class="tx-row" data-id="${t.id}">
            ${catIconHtml(t.category, 32)}
            <div class="tx-main">
              <div class="tx-memo">${memoText}</div>
              <div class="tx-meta">
                <span class="dot" style="background:${dotColor}"></span>
                <span>${whoText}</span>
                <span>·</span>
                <span>${escapeHtml(t.category)}</span>
                <span>·</span>
                <span>${escapeHtml(t.pay || '카드')}</span>
              </div>
            </div>
            <div class="tx-amt">${fmt(t.amount)}원</div>
          </button>
        `;
      }).join('');
      return `<div class="tx-group-date">${dayTitle}</div>${rows}`;
    }).join('');

    $('txList').querySelectorAll('.tx-row').forEach(btn => {
      btn.addEventListener('click', () => openEdit(btn.dataset.id));
    });
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function renderCatGrid() {
    $('catGrid').innerHTML = CATS.map(c => `
      <button type="button" class="cat-chip ${formCat === c.name ? 'active' : ''}" data-cat="${c.name}">
        ${catIconHtml(c.name, 26)}
        <span>${c.name}</span>
      </button>
    `).join('');
    $('catGrid').querySelectorAll('.cat-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        formCat = btn.dataset.cat;
        renderCatGrid();
      });
    });
  }

  function syncSeg(containerId, val) {
    $(containerId).querySelectorAll('.seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.val === val);
    });
  }

  function defaultDateForMonth(m) {
    const now = new Date();
    if (m === 0) {
      const d = (now.getFullYear() === 2026 && now.getMonth() === 11) ? now.getDate() : 1;
      return `2026-12-${String(d).padStart(2, '0')}`;
    }
    const d = (now.getFullYear() === 2027 && now.getMonth() + 1 === m) ? now.getDate() : 1;
    return `2027-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function syncModalLock() {
    const anyOpen = $('txOverlay').classList.contains('open') || $('budgetOverlay').classList.contains('open');
    document.documentElement.classList.toggle('modal-open', anyOpen);
    document.body.classList.toggle('modal-open', anyOpen);
  }

  function openAdd() {
    editingId = null;
    deleteArmed = false;
    $('txSheetTitle').textContent = '지출 기록';
    $('txAmount').value = '';
    $('txMemo').value = '';
    $('txDate').value = defaultDateForMonth(curMonth);
    $('deleteTx').style.display = 'none';
    $('deleteTx').classList.remove('armed');
    $('deleteTx').textContent = '삭제';
    syncSeg('whoSeg', formWho);
    syncSeg('paySeg', formPay);
    renderCatGrid();
    $('txOverlay').classList.add('open');
    syncModalLock();
    setTimeout(() => $('txAmount').focus(), 80);
  }

  function openEdit(id) {
    const obj = getTxById(id);
    if (!obj) return;
    editingId = id;
    deleteArmed = false;
    formWho = obj.who || '남편';
    formCat = obj.category || '기타';
    formPay = obj.pay || '카드';
    $('txSheetTitle').textContent = '지출 수정';
    $('txAmount').value = fmt(obj.amount);
    $('txMemo').value = obj.memo || '';
    $('txDate').value = obj.date || defaultDateForMonth(curMonth);
    $('deleteTx').style.display = '';
    $('deleteTx').classList.remove('armed');
    $('deleteTx').textContent = '삭제';
    syncSeg('whoSeg', formWho);
    syncSeg('paySeg', formPay);
    renderCatGrid();
    $('txOverlay').classList.add('open');
    syncModalLock();
  }

  function closeTx() {
    $('txOverlay').classList.remove('open');
    syncModalLock();
  }

  // Firestore에는 앱에 필요한 필드만 저장한다
  function cleanTxDoc(tx, now) {
    return {
      id: String(tx.id || ''),
      date: String(tx.date || ''),
      who: tx.who === '아내' ? '아내' : '남편',
      category: String(tx.category || '기타'),
      amount: Math.round(Number(tx.amount) || 0),
      memo: String(tx.memo || ''),
      pay: String(tx.pay || '카드'),
      createdAt: tx.createdAt || now,
      updatedAt: now,
      deleted: !!tx.deleted
    };
  }

  function afterSavedDate(date) {
    const savedYear = parseInt(date.split('-')[0], 10);
    const savedMonth = parseInt(date.split('-')[1], 10);
    if (savedYear === 2026 && savedMonth === 12) curMonth = 0;
    else if (savedYear === 2027 && savedMonth >= 1 && savedMonth <= 12) curMonth = savedMonth;
  }

  async function saveTx() {
    const amount = parseNum($('txAmount').value);
    if (amount <= 0) {
      showToast('금액을 입력해 주세요');
      $('txAmount').focus();
      return;
    }
    if ($('saveTx').disabled) return;
    const date = $('txDate').value || defaultDateForMonth(curMonth);
    const memo = $('txMemo').value.trim();
    const id = editingId || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    const now = new Date().toISOString();
    const wasEditing = !!editingId;

    if (syncMode === 'cloud') {
      if (!householdId) { showToast('가계부 연결을 확인하고 다시 시도해 주세요'); return; }
      const prev = cloudTxs.get(id) || {};
      const obj = cleanTxDoc({
        id, date, who: formWho, category: formCat, amount, memo, pay: formPay,
        createdAt: prev.createdAt || now,
        deleted: false
      }, now);
      $('saveTx').disabled = true;
      try {
        const docId = cloudDocIds.get(id) || id;
        await fbDb.collection('households').doc(householdId).collection('items').doc(docId).set(obj);
      } catch (e) {
        console.error(e);
        showToast('저장하지 못했어요. 연결을 확인해 주세요');
        $('saveTx').disabled = false;
        return;
      }
      $('saveTx').disabled = false;
    } else {
      const prevRaw = editingId ? (localStorage.getItem(KEY_TX_PREFIX + id) || '{}') : '{}';
      let prevObj = {};
      try { prevObj = JSON.parse(prevRaw); } catch (e) {}
      const obj = {
        id, date, who: formWho, category: formCat, amount, memo, pay: formPay,
        createdAt: prevObj.createdAt || now
      };
      localStorage.setItem(KEY_TX_PREFIX + id, JSON.stringify(obj));
    }

    try { sessionStorage.setItem('lastWho', formWho); } catch (e) {}
    afterSavedDate(date);
    closeTx();
    render();
    showToast(wasEditing ? '수정했어요' : '저장했어요');
  }

  async function handleDelete() {
    if (!editingId) return;
    if (!deleteArmed) {
      deleteArmed = true;
      $('deleteTx').classList.add('armed');
      $('deleteTx').textContent = '정말 삭제';
      return;
    }
    const id = editingId;
    if (syncMode === 'cloud') {
      if (!householdId) return;
      const prev = cloudTxs.get(id);
      if (prev) {
        try {
          const docId = cloudDocIds.get(id) || id;
          await fbDb.collection('households').doc(householdId).collection('items').doc(docId)
            .set(cleanTxDoc(Object.assign({}, prev, { deleted: true }), new Date().toISOString()));
        } catch (e) {
          console.error(e);
          showToast('삭제하지 못했어요. 연결을 확인해 주세요');
          return;
        }
      }
    } else {
      localStorage.removeItem(KEY_TX_PREFIX + id);
    }
    closeTx();
    render();
    showToast('삭제했어요');
  }

  function exportCsv() {
    const list = loadTransactions().slice().sort((a, b) => a.date.localeCompare(b.date));
    const header = ['날짜', '구분', '항목', '내용', '결제수단', '금액'];
    const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [header.join(',')].concat(
      list.map(t => [t.date, WHO_LABEL[t.who] || t.who, t.category, t.memo || '', t.pay || '', t.amount].map(esc).join(','))
    );
    const bom = '\uFEFF';
    const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '2027_부부가계부.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('엑셀용 파일을 준비했어요');
  }

  // ---- CSV import (same format as the export: 날짜,구분,항목,내용,결제수단,금액) ----
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell); cell = '';
      } else if (ch === '\r') {
        // ignore CR
      } else if (ch === '\n') {
        row.push(cell); cell = '';
        rows.push(row); row = [];
      } else {
        cell += ch;
      }
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(c => String(c).trim() !== ''));
  }

  async function importCsvText(text) {
    const rows = parseCsv(String(text || '').replace(/^\uFEFF/, ''));
    const result = { added: 0, skipped: 0, invalid: 0, lastDate: null };
    if (!rows.length) return result;

    let start = 0;
    let idx = { date: 0, who: 1, cat: 2, memo: 3, pay: 4, amount: 5 };
    const first = rows[0].map(s => String(s).trim());
    if (first.some(c => /날짜|date/i.test(c)) || first.some(c => /금액|amount/i.test(c))) {
      start = 1;
      const find = (re, fb) => { const i = first.findIndex(c => re.test(c)); return i >= 0 ? i : fb; };
      idx = {
        date: find(/날짜|date/i, 0),
        who: find(/구분|누가|who/i, 1),
        cat: find(/항목|분류|카테고리|category/i, 2),
        memo: find(/내용|메모|memo/i, 3),
        pay: find(/결제|수단|pay/i, 4),
        amount: find(/금액|amount/i, 5)
      };
    }

    const keyOf = t => [t.date, t.who, t.category, t.amount, t.memo || '', t.pay || ''].join('|');
    const existing = new Set(loadTransactions().map(keyOf));
    const now = new Date().toISOString();
    const fresh = [];

    for (let r = start; r < rows.length; r++) {
      const cols = rows[r].map(s => String(s == null ? '' : s).trim());
      const dm = (cols[idx.date] || '').match(/^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})$/);
      if (!dm) { result.invalid++; continue; }
      const date = `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
      const amount = parseInt((cols[idx.amount] || '').replace(/[^\d]/g, ''), 10) || 0;
      if (amount <= 0) { result.invalid++; continue; }

      const whoRaw = cols[idx.who] || '';
      const who = /아내|별봉|wife/i.test(whoRaw) ? '아내' : '남편';

      const catRaw = cols[idx.cat] || '';
      const category = CATS.some(c => c.name === catRaw) ? catRaw : '기타';

      const memo = cols[idx.memo] || '';
      const payRaw = cols[idx.pay] || '';
      const pay = /계좌/.test(payRaw) ? '계좌이체' : (/현금/.test(payRaw) ? '현금' : '카드');

      const obj = { date, who, category, amount, memo, pay };
      const key = keyOf(obj);
      if (existing.has(key)) { result.skipped++; continue; }
      existing.add(key);

      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      fresh.push({ id, date, who, category, amount, memo, pay, createdAt: now });
      result.added++;
      result.lastDate = date;
    }

    if (fresh.length) {
      if (syncMode === 'cloud') {
        if (!householdId) throw new Error('no-household');
        const colRef = fbDb.collection('households').doc(householdId).collection('items');
        for (let i = 0; i < fresh.length; i += 400) {
          const batch = fbDb.batch();
          fresh.slice(i, i + 400).forEach(obj => {
            batch.set(colRef.doc(obj.id), cleanTxDoc(obj, now));
          });
          await batch.commit();
        }
      } else {
        fresh.forEach(obj => localStorage.setItem(KEY_TX_PREFIX + obj.id, JSON.stringify(obj)));
      }
    }
    return result;
  }

  function handleImportFile(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await importCsvText(reader.result);
        if (res.lastDate) {
          const y = parseInt(res.lastDate.split('-')[0], 10);
          const m = parseInt(res.lastDate.split('-')[1], 10);
          if (y === 2026 && m === 12) curMonth = 0;
          else if (y === 2027 && m >= 1 && m <= 12) curMonth = m;
          filterCat = null;
          render();
        }
        if (res.added === 0 && res.skipped === 0) {
          showToast(res.invalid > 0 ? '가져올 수 있는 내역이 없어요. CSV 형식을 확인해 주세요' : 'CSV에 내역이 없어요');
        } else {
          const parts = [`CSV에서 ${res.added}건을 가져왔어요`];
          if (res.skipped) parts.push(`이미 있는 ${res.skipped}건은 건너뜀`);
          if (res.invalid) parts.push(`형식이 맞지 않는 ${res.invalid}건은 건너뜀`);
          showToast(parts.join(' · '));
        }
      } catch (err) {
        console.error(err);
        showToast('CSV를 가져오지 못했어요. 연결을 확인해 주세요');
      }
    };
    reader.onerror = () => showToast('파일을 읽지 못했어요');
    reader.readAsText(file, 'utf-8');
  }

  // ---- Copy current month summary as plain text (to paste to 자비스) ----
  function buildSummaryText() {
    const mp = monthPrefix(curMonth);
    const inMonth = loadTransactions().filter(t => t.date.startsWith(mp));
    let total = 0, sumMe = 0, sumWife = 0;
    const byCat = {};
    CATS.forEach(c => { byCat[c.name] = 0; });
    inMonth.forEach(t => {
      total += t.amount;
      if (t.who === '남편') sumMe += t.amount;
      else if (t.who === '아내') sumWife += t.amount;
      if (byCat[t.category] === undefined) byCat[t.category] = 0;
      byCat[t.category] += t.amount;
    });

    const lines = [];
    lines.push(`[${monthTitle(curMonth)} 부부 가계부 요약]`);
    lines.push(`총 지출 ${fmt(total)}원 (${inMonth.length}건) · 인용 ${fmt(sumMe)}원 · 별봉이 ${fmt(sumWife)}원`);
    const budget = loadBudget();
    if (budget > 0) {
      const diff = budget - total;
      const pct = Math.round((total / budget) * 100);
      lines.push(diff >= 0
        ? `예산 ${fmt(budget)}원 중 ${fmt(diff)}원 남음 (${pct}%)`
        : `예산 ${fmt(budget)}원보다 ${fmt(-diff)}원 초과 (${pct}%)`);
    }
    const cats = CATS
      .map(c => ({ name: c.name, amt: byCat[c.name] || 0 }))
      .filter(c => c.amt > 0)
      .map(c => `${c.name} ${fmt(c.amt)}원`);
    if (cats.length) lines.push(`항목별: ${cats.join(' / ')}`);
    if (inMonth.length) {
      lines.push('');
      lines.push('내역:');
      inMonth.slice()
        .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''))
        .forEach(t => {
          lines.push(`- ${t.date} ${WHO_LABEL[t.who] || t.who} · ${t.category} · ${fmt(t.amount)}원${t.memo ? ' · ' + t.memo : ''} (${t.pay || '카드'})`);
        });
    }
    return lines.join('\n');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  // ================= Firebase 로그인 · 실시간 연동 · 초대 =================

  function readInviteFromUrl() {
    try {
      const raw = new URLSearchParams(location.search).get('invite');
      if (!raw) return null;
      const code = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      return code || null;
    } catch (e) { return null; }
  }

  function clearInviteFromUrl() {
    pendingInvite = null;
    try {
      if (/[?&]invite=/.test(location.search)) history.replaceState(null, '', location.pathname);
    } catch (e) {}
    const info = $('authInviteInfo');
    if (info) info.hidden = true;
  }

  function updateAuthInviteInfo() {
    const info = $('authInviteInfo');
    if (!info) return;
    if (pendingInvite && !currentUser) {
      info.textContent = `초대 코드 ${pendingInvite}로 들어왔어요. 로그인하면 부부 가계부에 바로 연결돼요.`;
      info.hidden = false;
    } else {
      info.hidden = true;
    }
  }

  function showAuthMessage(msg) {
    const el = $('authMsg');
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function setAuthBusy(busy) {
    ['googleLogin', 'emailSubmit', 'localModeBtn'].forEach(id => {
      const el = $(id);
      if (el) el.disabled = !!busy;
    });
  }

  function showAuthScreen() {
    $('authScreen').hidden = false;
    updateAuthInviteInfo();
  }

  function hideAuthScreen() {
    $('authScreen').hidden = true;
    showAuthMessage('');
  }

  function friendlyAuthError(e) {
    const code = (e && e.code) || '';
    switch (code) {
      case 'auth/invalid-email': return '이메일 주소를 확인해 주세요.';
      case 'auth/missing-password': return '비밀번호를 입력해 주세요.';
      case 'auth/weak-password': return '비밀번호는 6자 이상으로 정해 주세요.';
      case 'auth/email-already-in-use': return '이미 가입된 이메일이에요. "이미 계정이 있으면 로그인하기"로 바꿔서 해 주세요.';
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
      case 'auth/invalid-login-credentials': return '이메일 또는 비밀번호가 맞지 않아요.';
      case 'auth/too-many-requests': return '잠시 후에 다시 시도해 주세요.';
      case 'auth/popup-closed-by-user':
      case 'auth/cancelled-popup-request': return '로그인 창을 닫았어요. 다시 눌러 주세요.';
      case 'auth/popup-blocked': return '로그인 창이 막혀 있어요. 다시 한 번 눌러 주세요.';
      case 'auth/operation-not-allowed': return '이 로그인 방법이 아직 켜져 있지 않아요.';
      case 'auth/unauthorized-domain': return '이 주소에서는 로그인할 수 없게 설정돼 있어요.';
      case 'auth/network-request-failed': return '인터넷 연결을 확인해 주세요.';
      case 'permission-denied': return '이 가계부에 접근할 권한이 없어요.';
      case 'unavailable': return '인터넷 연결이 끊겨 있어요. 연결되면 다시 시도해 주세요.';
      default: return '문제가 생겼어요. 잠시 후 다시 시도해 주세요.';
    }
  }

  function initFirebase() {
    if (typeof window.firebase === 'undefined' || !window.firebase.initializeApp) return false;
    try {
      window.firebase.initializeApp(FIREBASE_CONFIG);
      fbAuth = window.firebase.auth();
      fbDb = window.firebase.firestore();
      try {
        fbDb.enablePersistence({ synchronizeTabs: true }).catch(() => {});
      } catch (e) {}
      fbReady = true;
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  }

  function detachCloud() {
    if (unsubHousehold) { try { unsubHousehold(); } catch (e) {} unsubHousehold = null; }
    if (unsubItems) { try { unsubItems(); } catch (e) {} unsubItems = null; }
  }

  function leaveCloud() {
    detachCloud();
    syncMode = 'local';
    householdId = null;
    householdData = null;
    cloudTxs = new Map();
    cloudDocIds = new Map();
    cloudBudget = 0;
    resetLogout();
    updateSettingsUI();
    updateStoreNote();
    updateMigrationUI();
  }

  function genInviteCode() {
    let out = '';
    try {
      const buf = new Uint32Array(6);
      crypto.getRandomValues(buf);
      for (let i = 0; i < 6; i++) out += INVITE_CHARS[buf[i] % INVITE_CHARS.length];
    } catch (e) {
      for (let i = 0; i < 6; i++) out += INVITE_CHARS[Math.floor(Math.random() * INVITE_CHARS.length)];
    }
    return out;
  }

  async function createHousehold(user) {
    const hid = user.uid;
    let code = '';
    for (let i = 0; i < 6; i++) {
      const c = genInviteCode();
      const snap = await fbDb.collection('invites').doc(c).get();
      if (!snap.exists) { code = c; break; }
    }
    if (!code) throw new Error('invite-code-unavailable');
    const now = new Date().toISOString();
    const batch = fbDb.batch();
    batch.set(fbDb.collection('households').doc(hid), {
      ownerUid: user.uid,
      memberUids: [user.uid],
      inviteCode: code,
      budget: 0,
      createdAt: now,
      updatedAt: now
    });
    batch.set(fbDb.collection('invites').doc(code), {
      ownerUid: user.uid,
      householdId: hid,
      createdAt: now
    });
    batch.set(fbDb.collection('users').doc(user.uid), {
      householdId: hid,
      email: user.email || '',
      createdAt: now
    });
    await batch.commit();
    return hid;
  }

  async function joinHouseholdByInvite(code, user) {
    lastJoinError = '';
    const invSnap = await fbDb.collection('invites').doc(code).get();
    if (!invSnap.exists) {
      lastJoinError = '초대 링크를 찾을 수 없어요. 링크를 다시 확인해 주세요.';
      return null;
    }
    const inv = invSnap.data() || {};
    const hid = inv.householdId;
    if (!hid) { lastJoinError = '초대 정보가 올바르지 않아요.'; return null; }
    const hRef = fbDb.collection('households').doc(hid);
    // 규칙상 아직 멤버가 아니면 가계부 문서를 먼저 읽을 수 없으므로,
    // memberUids에 나를 더하는 업데이트를 먼저 시도한다.
    // 이미 멤버면 바뀌는 값이 없어 그대로 허용되고, 두 명이 꽉 찼으면 규칙이 거부한다.
    try {
      await hRef.update({ memberUids: window.firebase.firestore.FieldValue.arrayUnion(user.uid) });
    } catch (e) {
      const errCode = (e && e.code) || '';
      if (errCode === 'permission-denied') {
        lastJoinError = '이 가계부는 이미 두 사람이 함께 쓰고 있어요. 새 초대 링크를 받아 주세요.';
      } else if (errCode === 'not-found') {
        lastJoinError = '초대한 가계부를 찾을 수 없어요.';
      } else {
        lastJoinError = friendlyAuthError(e);
      }
      return null;
    }
    await fbDb.collection('users').doc(user.uid).set({
      householdId: hid,
      email: user.email || '',
      joinedAt: new Date().toISOString()
    }, { merge: true });
    pendingInvite = null;
    return hid;
  }

  async function enterHousehold(hid) {
    detachCloud();
    syncMode = 'cloud';
    householdId = hid;
    householdData = null;
    cloudTxs = new Map();
    cloudDocIds = new Map();
    cloudBudget = 0;

    await new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      unsubHousehold = fbDb.collection('households').doc(hid).onSnapshot(snap => {
        if (snap.exists) {
          householdData = snap.data() || {};
          cloudBudget = parseNum(householdData.budget);
        } else {
          householdData = null;
          cloudBudget = 0;
        }
        finish();
        updateSettingsUI();
        updateStoreNote();
        updateMigrationUI();
        render();
      }, err => {
        console.error(err);
        finish();
        showToast(friendlyAuthError(err));
      });
    });

    unsubItems = fbDb.collection('households').doc(hid).collection('items').onSnapshot(qs => {
      qs.docChanges().forEach(ch => {
        if (ch.type === 'removed') {
          cloudTxs.delete(ch.doc.id);
          cloudDocIds.delete(ch.doc.id);
          cloudTxs.forEach((v, k) => {
            if (v && v.id === ch.doc.id) {
              cloudTxs.delete(k);
              cloudDocIds.delete(k);
            }
          });
          return;
        }
        const data = ch.doc.data();
        if (data) {
          const txId = String(data.id || ch.doc.id);
          cloudTxs.set(txId, data);
          cloudDocIds.set(txId, ch.doc.id);
        }
      });
      updateSettingsUI();
      updateMigrationUI();
      render();
    }, err => {
      console.error(err);
    });

    updateSettingsUI();
    updateStoreNote();
    updateMigrationUI();
    render();
  }

  async function handleSignedIn(user) {
    if (handlingSignIn) return;
    handlingSignIn = true;
    setAuthBusy(true);
    showAuthMessage('');
    try {
      const userSnap = await fbDb.collection('users').doc(user.uid).get();
      let hid = userSnap.exists ? (userSnap.data().householdId || null) : null;

      // 이미 내 가계부가 있는데 초대 링크로 들어온 경우: 초대한 가계부가 다르면 그쪽으로 연결
      if (hid && pendingInvite) {
        try {
          const invSnap = await fbDb.collection('invites').doc(pendingInvite).get();
          const inviteHid = invSnap.exists ? invSnap.data().householdId : null;
          if (inviteHid && inviteHid !== hid) {
            const joinedHid = await joinHouseholdByInvite(pendingInvite, user);
            if (joinedHid) hid = joinedHid;
          }
        } catch (e) {
          console.error(e);
        }
      }

      if (!hid) {
        if (pendingInvite) {
          const joinedHid = await joinHouseholdByInvite(pendingInvite, user);
          if (!joinedHid) {
            const msg = lastJoinError || '초대 링크를 확인하지 못했어요. 링크를 다시 받아 주세요.';
            try { await fbAuth.signOut(); } catch (e) {}
            showAuthMessage(msg);
            return;
          }
          hid = joinedHid;
        } else {
          hid = await createHousehold(user);
        }
      }

      await enterHousehold(hid);
      clearInviteFromUrl();
      hideAuthScreen();
      localOnly = false;
    } catch (err) {
      console.error(err);
      const msg = friendlyAuthError(err);
      try { await fbAuth.signOut(); } catch (e) {}
      showAuthMessage(msg);
    } finally {
      handlingSignIn = false;
      setAuthBusy(false);
    }
  }

  function bindAuth() {
    fbAuth.onAuthStateChanged(user => {
      currentUser = user || null;
      if (user) {
        handleSignedIn(user);
      } else {
        leaveCloud();
        if (!localOnly) showAuthScreen(); else hideAuthScreen();
        updateAuthInviteInfo();
        render();
      }
    });
  }

  // ---- 설정(톱니) 화면의 계정 · 연동 상태 · 초대 UI ----
  function buildInviteLink() {
    const code = (householdData && householdData.inviteCode) || '';
    return `${location.origin}${location.pathname}?invite=${code}`;
  }

  function updateSettingsUI() {
    if (!$('setEmail')) return;
    const cloud = syncMode === 'cloud' && !!currentUser;
    const emailEl = $('setEmail');
    const statusEl = $('setStatus');
    const dotEl = $('setStatusDot');
    if (cloud) {
      emailEl.textContent = (currentUser && currentUser.email) ? currentUser.email : '로그인한 계정';
      const online = navigator.onLine !== false;
      statusEl.textContent = online ? '연동됨 · 두 기기 자동 저장' : '오프라인 · 연결되면 자동으로 맞춰져요';
      dotEl.className = 'status-dot ' + (online ? 'ok' : 'off');
    } else {
      emailEl.textContent = '로그인하지 않음';
      statusEl.textContent = '이 기기에만 저장 중';
      dotEl.className = 'status-dot';
    }
    $('setLocalActions').hidden = cloud;
    $('setCloudExtras').hidden = !cloud;

    if (cloud) {
      const members = (householdData && Array.isArray(householdData.memberUids)) ? householdData.memberUids : [];
      const code = (householdData && householdData.inviteCode) || '';
      const joined = members.length >= 2;
      $('inviteBox').hidden = joined;
      $('inviteJoined').hidden = !joined;
      $('inviteDesc').textContent = joined
        ? '두 분 모두 연결됐어요. 두 기기의 기록이 실시간으로 함께 맞춰져요.'
        : '별봉이가 아래 링크로 들어와 로그인하면 자동으로 연결돼요. (두 사람까지)';
      $('inviteCode').textContent = code || '••••••';
      $('inviteLink').textContent = code ? buildInviteLink() : '';
    }
  }

  function updateStoreNote() {
    const note = $('storeNote');
    if (!note) return;
    note.textContent = syncMode === 'cloud'
      ? '두 분 폰의 기록이 실시간으로 함께 저장돼요. 홈 화면에 추가하면 앱처럼 열려요.'
      : '기록은 이 기기 브라우저에만 저장돼요. 홈 화면에 추가하면 앱처럼 열려요.';
  }

  function resetLogout() {
    logoutArmed = false;
    const b = $('logoutBtn');
    if (b) { b.classList.remove('armed'); b.textContent = '로그아웃'; }
  }

  // ---- 이 기기에만 남아 있는 기록을 연동 가계부로 옮기기 ----
  function collectLocalTxEntries() {
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(KEY_TX_PREFIX)) continue;
      try {
        const obj = JSON.parse(localStorage.getItem(k));
        if (obj && obj.id && obj.date && typeof obj.amount === 'number') {
          out.push({ key: k, obj });
        }
      } catch (e) {}
    }
    return out;
  }

  function updateMigrationUI() {
    const card = $('migrateCard');
    if (!card) return;
    const n = collectLocalTxEntries().length;
    if (syncMode === 'cloud' && n > 0 && !migrateDismissed) {
      $('migrateTitle').textContent = `이 기기에만 있던 기록 ${n}건이 있어요`;
      card.hidden = false;
    } else {
      card.hidden = true;
    }
  }

  async function migrateLocalToCloud() {
    if (syncMode !== 'cloud' || !householdId) return 0;
    const entries = collectLocalTxEntries();
    if (!entries.length) return 0;
    const now = new Date().toISOString();
    const colRef = fbDb.collection('households').doc(householdId).collection('items');
    for (let i = 0; i < entries.length; i += 400) {
      const batch = fbDb.batch();
      entries.slice(i, i + 400).forEach(({ obj }) => {
        batch.set(colRef.doc(String(obj.id)), cleanTxDoc(obj, now));
      });
      await batch.commit();
    }
    const localBudget = parseNum(localStorage.getItem(KEY_BUDGET));
    if (localBudget > 0 && !(cloudBudget > 0)) {
      await fbDb.collection('households').doc(householdId).update({ budget: localBudget, updatedAt: now });
      cloudBudget = localBudget;
    }
    entries.forEach(({ key }) => localStorage.removeItem(key));
    localStorage.removeItem(KEY_BUDGET);
    render();
    return entries.length;
  }

  // ---------------- Events (기존 기능) ----------------
  $('prevMonth').addEventListener('click', () => { if (curMonth > 0) { curMonth--; filterCat = null; render(); } });
  $('nextMonth').addEventListener('click', () => { if (curMonth < 12) { curMonth++; filterCat = null; render(); } });

  $('whoFilter').querySelectorAll('.pill').forEach(btn => {
    btn.addEventListener('click', () => {
      filterWho = btn.dataset.who;
      $('whoFilter').querySelectorAll('.pill').forEach(b => b.classList.toggle('active', b === btn));
      render();
    });
  });

  $('openAdd').addEventListener('click', openAdd);
  $('closeTx').addEventListener('click', closeTx);
  $('txOverlay').addEventListener('click', e => { if (e.target === $('txOverlay')) closeTx(); });
  $('saveTx').addEventListener('click', saveTx);
  $('deleteTx').addEventListener('click', handleDelete);

  $('whoSeg').querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      formWho = btn.dataset.val;
      syncSeg('whoSeg', formWho);
    });
  });
  $('paySeg').querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      formPay = btn.dataset.val;
      syncSeg('paySeg', formPay);
    });
  });

  $('txAmount').addEventListener('input', e => {
    const n = parseNum(e.target.value);
    e.target.value = n > 0 ? fmt(n) : '';
  });
  $('budgetInput').addEventListener('input', e => {
    const n = parseNum(e.target.value);
    e.target.value = n > 0 ? fmt(n) : '';
  });

  $('openBudget').addEventListener('click', () => {
    resetLogout();
    updateSettingsUI();
    const b = loadBudget();
    $('budgetInput').value = b > 0 ? fmt(b) : '';
    $('budgetOverlay').classList.add('open');
    syncModalLock();
  });
  $('closeBudget').addEventListener('click', () => {
    $('budgetOverlay').classList.remove('open');
    syncModalLock();
  });
  $('budgetOverlay').addEventListener('click', e => {
    if (e.target === $('budgetOverlay')) {
      $('budgetOverlay').classList.remove('open');
      syncModalLock();
    }
  });
  ['txOverlay', 'budgetOverlay'].forEach(id => {
    $(id).addEventListener('touchmove', e => {
      if (e.target === $(id)) e.preventDefault();
    }, { passive: false });
  });

  $('saveBudget').addEventListener('click', async () => {
    const b = parseNum($('budgetInput').value);
    if (syncMode === 'cloud') {
      if (!householdId) { showToast('가계부 연결을 확인하고 다시 시도해 주세요'); return; }
      try {
        await fbDb.collection('households').doc(householdId).update({ budget: b, updatedAt: new Date().toISOString() });
      } catch (e) {
        console.error(e);
        showToast('예산을 저장하지 못했어요. 연결을 확인해 주세요');
        return;
      }
      cloudBudget = b;
    } else {
      if (b > 0) localStorage.setItem(KEY_BUDGET, String(b));
      else localStorage.removeItem(KEY_BUDGET);
    }
    $('budgetOverlay').classList.remove('open');
    syncModalLock();
    render();
    showToast(b > 0 ? `월 예산 ${fmt(b)}원으로 저장했어요` : '예산 설정을 해제했어요');
  });

  $('exportCsv').addEventListener('click', exportCsv);

  $('importCsv').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (file) handleImportFile(file);
    e.target.value = '';
  });

  $('copySummary').addEventListener('click', async () => {
    const ok = await copyText(buildSummaryText());
    showToast(ok ? '이번 달 내역을 복사했어요. 자비스에 붙여 보세요' : '복사에 실패했어요. 다시 한 번 눌러 주세요');
  });

  // ---------------- Events (로그인 · 동기화) ----------------
  async function submitEmail() {
    if (handlingSignIn) return;
    if (!fbReady) {
      showAuthMessage('지금은 인터넷에 연결되지 않아 로그인할 수 없어요. 아래 "이 기기에만 저장해서 쓰기"로 계속 쓸 수 있어요.');
      return;
    }
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showAuthMessage('이메일 주소를 입력해 주세요.');
      $('authEmail').focus();
      return;
    }
    if (!password || password.length < 6) {
      showAuthMessage('비밀번호는 6자 이상으로 입력해 주세요.');
      $('authPassword').focus();
      return;
    }
    showAuthMessage('');
    setAuthBusy(true);
    try {
      if (signupMode) await fbAuth.createUserWithEmailAndPassword(email, password);
      else await fbAuth.signInWithEmailAndPassword(email, password);
    } catch (err) {
      showAuthMessage(friendlyAuthError(err));
      if (!handlingSignIn) setAuthBusy(false);
    }
  }

  function updateEmailModeUI() {
    $('emailSubmit').textContent = signupMode ? '회원가입하고 시작하기' : '이메일로 로그인';
    $('emailModeToggle').textContent = signupMode ? '이미 계정이 있으면 로그인하기' : '처음이면 회원가입하기';
    $('authPassword').setAttribute('autocomplete', signupMode ? 'new-password' : 'current-password');
    showAuthMessage('');
  }

  $('googleLogin').addEventListener('click', async () => {
    if (handlingSignIn) return;
    if (!fbReady) {
      showAuthMessage('지금은 인터넷에 연결되지 않아 로그인할 수 없어요. 아래 "이 기기에만 저장해서 쓰기"로 계속 쓸 수 있어요.');
      return;
    }
    showAuthMessage('');
    setAuthBusy(true);
    try {
      const provider = new window.firebase.auth.GoogleAuthProvider();
      await fbAuth.signInWithPopup(provider);
    } catch (err) {
      const code = (err && err.code) || '';
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        try {
          await fbAuth.signInWithRedirect(new window.firebase.auth.GoogleAuthProvider());
          return;
        } catch (e2) {
          showAuthMessage(friendlyAuthError(e2));
        }
      } else {
        showAuthMessage(friendlyAuthError(err));
      }
      if (!handlingSignIn) setAuthBusy(false);
    }
  });

  $('emailSubmit').addEventListener('click', submitEmail);
  $('emailModeToggle').addEventListener('click', () => {
    signupMode = !signupMode;
    updateEmailModeUI();
  });
  $('authPassword').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submitEmail(); }
  });
  $('authEmail').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); $('authPassword').focus(); }
  });

  $('localModeBtn').addEventListener('click', () => {
    localOnly = true;
    hideAuthScreen();
    render();
    updateStoreNote();
    showToast('이 기기에만 저장해서 쓰는 중이에요');
  });

  $('loginFromSettings').addEventListener('click', () => {
    $('budgetOverlay').classList.remove('open');
    syncModalLock();
    localOnly = false;
    showAuthScreen();
  });

  $('logoutBtn').addEventListener('click', async () => {
    if (syncMode !== 'cloud') return;
    if (!logoutArmed) {
      logoutArmed = true;
      $('logoutBtn').classList.add('armed');
      $('logoutBtn').textContent = '정말 로그아웃할까요? 한 번 더 눌러 주세요';
      return;
    }
    resetLogout();
    $('budgetOverlay').classList.remove('open');
    syncModalLock();
    try { await fbAuth.signOut(); } catch (e) { console.error(e); }
    showToast('로그아웃했어요');
  });

  $('copyInvite').addEventListener('click', async () => {
    if (!householdData || !householdData.inviteCode) return;
    const ok = await copyText(buildInviteLink());
    showToast(ok ? '초대 링크를 복사했어요. 별봉이에게 보내 주세요' : '복사에 실패했어요. 다시 한 번 눌러 주세요');
  });

  $('migrateLater').addEventListener('click', () => {
    migrateDismissed = true;
    updateMigrationUI();
  });

  $('migrateNow').addEventListener('click', async () => {
    const btn = $('migrateNow');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const n = await migrateLocalToCloud();
      showToast(n > 0 ? `${n}건을 부부 가계부로 옮겼어요` : '옮길 기록이 없어요');
    } catch (e) {
      console.error(e);
      showToast('옮기지 못했어요. 연결을 확인하고 다시 시도해 주세요');
    }
    btn.disabled = false;
    updateMigrationUI();
  });

  window.addEventListener('online', () => { updateSettingsUI(); });
  window.addEventListener('offline', () => { updateSettingsUI(); });

  // Theme toggle (matte black default <-> white)
  function applyTheme(t) {
    const mode = t === 'white' ? 'white' : 'black';
    document.documentElement.setAttribute('data-theme', mode);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'white' ? '#F2F2F7' : '#141414');
    const icon = $('themeIcon');
    if (icon) {
      icon.innerHTML = mode === 'black'
        ? '<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>';
    }
  }
  applyTheme(localStorage.getItem(KEY_THEME) || 'black');
  $('toggleTheme').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'white' ? 'black' : 'white';
    localStorage.setItem(KEY_THEME, next);
    applyTheme(next);
    showToast(next === 'white' ? '화이트 테마로 바꿨어요' : '매트 블랙 테마로 바꿨어요');
  });

  // Boot
  render();
  updateStoreNote();
  updateSettingsUI();
  updateAuthInviteInfo();

  const firebaseOk = initFirebase();
  if (firebaseOk) {
    bindAuth();
  } else {
    $('authSub').textContent = '지금은 인터넷에 연결되지 않아 로그인할 수 없어요';
    showAuthMessage('인터넷에 연결되면 두 분이 함께 쓰는 가계부로 로그인할 수 있어요. 아래 "이 기기에만 저장해서 쓰기"로 계속 쓸 수 있어요.');
  }

  // Service worker (offline shell, installable PWA)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
})();
