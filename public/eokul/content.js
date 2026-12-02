/**
 * Pansiyon Nöbet — e-Okul Form Yardımcısı (Content Script)
 *
 * Güvenlik İlkesi:
 * - Giriş, şifre, güvenlik kodu (CAPTCHA) veya MEBBİS Ajanda adımlarına ASLA müdahale etmez.
 * - Yalnızca kullanıcının kendi oturumuyla açtığı e-Okul / e-Pansiyon Belletmen Nöbet
 *   tablosunda, kullanıcının yüklediği JSON dosyasındaki atamaları form alanlarına doldurur.
 */
(() => {
  if (window.__PN_EOKUL_ASSISTANT_LOADED__) return;
  window.__PN_EOKUL_ASSISTANT_LOADED__ = true;

  const STORAGE_KEY = 'pn_eokul_resume_state_v1';

  const state = {
    open: false,
    jsonData: null,
    columnMappings: [], // [{ key, title, eokulSlot, clickNobetci }]
    eokulOptions: [],   // [{ value, text, norm, index }]
    nameMap: {},        // { appTeacherName: { value, text, confidence } }
    running: false,
    paused: false,
    stopRequested: false,
    logs: [],
    stats: { done: 0, skipped: 0, failed: 0, total: 0 }
  };

  let rootEl = null;
  let fabEl = null;
  let panelEl = null;

  // ===================== YARDIMCI FONKSİYONLAR =====================

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function normTr(str) {
    return String(str || '')
      .toLocaleUpperCase('tr-TR')
      .replace(/Ç/g, 'C')
      .replace(/Ğ/g, 'G')
      .replace(/İ/g, 'I')
      .replace(/I/g, 'I')
      .replace(/Ö/g, 'O')
      .replace(/Ş/g, 'S')
      .replace(/Ü/g, 'U')
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || window;
    const style = win.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  /**
   * Mevcut belge + aynı origin içindeki tüm <iframe> / <frame> belgelerini döner.
   * e-Okul / MEBBİS tabloları çoğunlukla iframe içinde yüklendiği için kritik önemdedir.
   */
  function getSearchDocuments() {
    const docs = [];
    const seen = new Set();

    function collect(doc) {
      if (!doc || seen.has(doc)) return;
      seen.add(doc);
      docs.push(doc);
      let frames = [];
      try {
        frames = Array.from(doc.querySelectorAll('iframe, frame'));
      } catch (_) {}
      for (const fr of frames) {
        try {
          if (fr.contentDocument) collect(fr.contentDocument);
        } catch (_) {
          // Cross-origin iframe: o iframe kendi content.js örneğini çalıştırır
        }
      }
    }

    collect(document);
    return docs;
  }

  function isSameOriginWithTop() {
    if (window === window.top) return true;
    try {
      return Boolean(window.top && window.top.document);
    } catch (_) {
      return false;
    }
  }

  function getClickableElements(scope) {
    const root = scope || document;
    const sel = [
      'button',
      'a',
      'input[type="button"]',
      'input[type="submit"]',
      '[role="button"]',
      '[onclick]',
      '.btn',
      '.badge',
      '.label',
      'span',
      'label',
      'div'
    ].join(', ');
    return Array.from(root.querySelectorAll(sel));
  }

  function getElementLabel(el) {
    if (!el) return '';
    if (el.tagName === 'INPUT') return (el.value || '').trim();
    return (el.innerText || el.textContent || '').trim();
  }

  /**
   * Belirli bir etikete (örn. "PERSONEL SEC", "LISTEYE EKLE", "SIL") uyan en içteki
   * tıklanabilir elemanları döner (span.badge, a, button, div.btn vb. hepsini kapsar).
   */
  function findActionElements(scope, matchFn) {
    const candidates = getClickableElements(scope).filter(el => {
      if (el.closest && el.closest('#pn-eokul-root')) return false;
      const tag = el.tagName;
      if (tag === 'TABLE' || tag === 'TBODY' || tag === 'THEAD' || tag === 'TR' || tag === 'TD' || tag === 'TH' || tag === 'SCRIPT' || tag === 'STYLE') {
        return false;
      }
      // Büyük kapsayıcı div/span'ları ele (en fazla 4 alt düğüm içeren küçük buton/etiketler)
      if ((tag === 'DIV' || tag === 'SPAN' || tag === 'LABEL') && el.children.length > 4) {
        return false;
      }
      const label = getElementLabel(el);
      if (!label || label.length > 60) return false;
      return matchFn(normTr(label), label, el);
    });

    // İç içe eşleşmelerden (örn. <button><span>Personel Seç</span></button>) yalnızca en uygun olanı tut:
    // Eğer parent bir <button> veya <a> ise parent'ı tut; değilse en içteki elemanı tut.
    const set = new Set(candidates);
    return candidates.filter(el => {
      // Kendi içinde başka eşleşen child varsa:
      const hasMatchingChild = candidates.some(other => other !== el && el.contains(other));
      if (hasMatchingChild) {
        return el.tagName === 'BUTTON' || el.tagName === 'A';
      }
      // Kendi üstünde eşleşen bir <button> veya <a> varsa child'ı ele
      let p = el.parentElement;
      while (p) {
        if (set.has(p) && (p.tagName === 'BUTTON' || p.tagName === 'A')) {
          return false;
        }
        p = p.parentElement;
      }
      return true;
    });
  }

  function normalizeDateTr(raw) {
    const m = String(raw || '').match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    if (!m) return '';
    return `${m[1].padStart(2, '0')}.${m[2].padStart(2, '0')}.${m[3]}`;
  }

  // ===================== STORAGE (SAYFA YENİLEME / POSTBACK DESTEĞİ) =====================

  function saveResumeState(payload) {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [STORAGE_KEY]: payload });
      } else {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function loadResumeState() {
    return new Promise(resolve => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get([STORAGE_KEY], res => {
            resolve(res && res[STORAGE_KEY] ? res[STORAGE_KEY] : null);
          });
          return;
        }
        const raw = sessionStorage.getItem(STORAGE_KEY);
        resolve(raw ? JSON.parse(raw) : null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  function clearResumeState() {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.remove([STORAGE_KEY]);
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
    } catch (_) {}
  }

  // ===================== E-OKUL TABLO VE MODAL ALGILAMA =====================

  function scanEokulTable() {
    const docs = getSearchDocuments();
    const allSelectBtns = [];
    let totalTables = 0;

    for (const doc of docs) {
      totalTables += doc.querySelectorAll('table').length;
      const foundInDoc = findActionElements(doc, (norm) => {
        return norm === 'PERSONEL SEC' || (norm.includes('PERSONEL SEC') && norm.length <= 24);
      });
      for (const el of foundInDoc) {
        allSelectBtns.push(el);
      }
    }

    // Her <td> hücresinden yalnızca 1 "Personel Seç" elemanı al (iç içe span/a çakışmasını önle)
    const seenTds = new Set();
    const rowMap = new Map();
    for (const btn of allSelectBtns) {
      const tr = btn.closest('tr');
      const td = btn.closest('td');
      if (!tr || !td) continue;
      if (seenTds.has(td)) continue;
      seenTds.add(td);
      if (!rowMap.has(tr)) {
        rowMap.set(tr, []);
      }
      rowMap.get(tr).push(btn);
    }

    const rows = [];
    let maxSlots = 0;

    rowMap.forEach((btns, tr) => {
      const tds = Array.from(tr.children).filter(c => c.tagName === 'TD' || c.tagName === 'TH');
      let dateTr = '';
      for (let i = 0; i < Math.min(6, tds.length); i++) {
        const txt = (tds[i].innerText || tds[i].textContent || '').trim();
        const normalized = normalizeDateTr(txt);
        if (normalized) {
          dateTr = normalized;
          break;
        }
      }
      if (!dateTr) return;

      const slots = btns.map((selectBtn, idx) => {
        const actionTd = selectBtn.closest('td');
        const nameTd = actionTd ? actionTd.previousElementSibling : null;
        const deleteMatches = actionTd
          ? findActionElements(actionTd, (norm) => norm === 'SIL')
          : [];
        const nobetciMatches = actionTd
          ? findActionElements(actionTd, (norm) => norm.includes('NOBETCI BELLETICI'))
          : [];

        const rawName = nameTd ? (nameTd.innerText || nameTd.textContent || '').trim() : '';
        const cleaned = rawName.replace(/[\u00A0\s]+/g, ' ').trim();
        const isEmpty = !cleaned || cleaned === '-' || cleaned === '—' || normTr(cleaned) === 'SECINIZ';

        return {
          slotNumber: idx + 1,
          selectBtn,
          actionTd,
          nameTd,
          deleteBtn: deleteMatches[0] || null,
          nobetciBtn: nobetciMatches[0] || null,
          currentName: isEmpty ? '' : cleaned,
          isFilled: !isEmpty
        };
      });

      if (slots.length > maxSlots) maxSlots = slots.length;
      rows.push({ dateTr, tr, slots });
    });

    return {
      found: rows.length > 0,
      rows,
      maxSlots,
      byDate: new Map(rows.map(r => [r.dateTr, r])),
      diag: {
        docs: docs.length,
        tables: totalTables,
        selectButtons: allSelectBtns.length
      }
    };
  }

  function findVisiblePersonelModal() {
    // Sayfanın ana "Kaydet" butonuna ASLA dokunmamak için yalnızca "Listeye Ekle" butonunu ara
    const docs = getSearchDocuments();
    for (const doc of docs) {
      const addBtns = findActionElements(doc, (norm) => norm === 'LISTEYE EKLE').filter(el => isVisible(el));
      for (const addBtn of addBtns) {
        let cur = addBtn.parentElement;
        for (let depth = 0; depth < 8 && cur && cur !== doc.body; depth++) {
          const txt = normTr(cur.innerText || cur.textContent || '');
          if (
            txt.includes('PERSONEL LISTESI') ||
            cur.getAttribute('role') === 'dialog' ||
            cur.classList.contains('modal-content') ||
            cur.classList.contains('modal')
          ) {
            return { modalEl: cur, addBtn, doc };
          }
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  async function waitForPersonelModal(timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = findVisiblePersonelModal();
      if (found) return found;
      await sleep(70);
    }
    return null;
  }

  async function waitForModalClose(modalEl, timeoutMs = 6000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!modalEl || !modalEl.isConnected || !isVisible(modalEl)) {
        return true;
      }
      if (!findVisiblePersonelModal()) {
        return true;
      }
      await sleep(70);
    }
    return false;
  }

  function findCancelButton(modalEl) {
    if (!modalEl) return null;
    const btns = findActionElements(modalEl, (norm) => norm === 'IPTAL' || norm === 'KAPAT' || norm === 'VAZGEC');
    if (btns.length > 0) return btns[0];
    const closeIcon = modalEl.querySelector('.close, .btn-close, [data-dismiss="modal"], [data-bs-dismiss="modal"], button[aria-label="Close"]');
    return closeIcon || null;
  }

  function isPlaceholderOption(value, text) {
    const n = normTr(text);
    if (!n) return true;
    if (n === 'SECINIZ' || n === 'PERSONEL SECINIZ' || n === 'OGRETMEN SECINIZ' || n === 'SECIM YAPINIZ') return true;
    if (String(value || '').trim() === '' || String(value || '').trim() === '0' || String(value || '').trim() === '-1') {
      if (n.includes('SEC') || n === '-' || n === '--') return true;
    }
    return false;
  }

  function findCustomDropdownTrigger(modalEl) {
    const candidates = Array.from(modalEl.querySelectorAll(
      '[role="combobox"], .select2-selection, .select-dropdown, .dropdown-toggle, .form-select, .v-select, .ant-select-selector, input[readonly]'
    )).filter(el => isVisible(el));
    if (candidates.length > 0) return candidates[0];

    // Metni "Seciniz" / "Seçiniz" olan görünür kontrolü ara
    const all = Array.from(modalEl.querySelectorAll('div, span, button, input')).filter(el => isVisible(el));
    return all.find(el => {
      if (el.children.length > 2) return false;
      const t = normTr(el.tagName === 'INPUT' ? (el.value || el.placeholder) : el.textContent);
      return t === 'SECINIZ';
    }) || null;
  }

  function collectVisibleCustomOptions(docScope) {
    const selectors = [
      '.select2-results__option',
      '[role="option"]',
      'ul.dropdown-content li',
      '.dropdown-menu.show .dropdown-item',
      '.MuiMenuItem-root',
      '.ant-select-item-option',
      '.v-list-item',
      '.choices__item--choice'
    ];
    const docs = docScope ? [docScope] : getSearchDocuments();
    const els = [];
    for (const d of docs) {
      for (const sel of selectors) {
        d.querySelectorAll(sel).forEach(el => {
          if (!el.closest('#pn-eokul-root') && isVisible(el)) {
            els.push(el);
          }
        });
      }
    }
    return els;
  }

  async function readModalOptions(modalEl) {
    const doc = (modalEl && modalEl.ownerDocument) || document;
    const win = doc.defaultView || window;
    const selectEl = modalEl.querySelector('select');
    if (selectEl && selectEl.options && selectEl.options.length > 0) {
      const opts = [];
      for (let i = 0; i < selectEl.options.length; i++) {
        const o = selectEl.options[i];
        const text = (o.textContent || o.label || '').trim();
        if (isPlaceholderOption(o.value, text)) continue;
        opts.push({
          mode: 'native-select',
          index: i,
          value: o.value,
          text,
          norm: normTr(text)
        });
      }
      if (opts.length > 0) return opts;
    }

    // Özel (custom) açılır liste desteği
    const trigger = findCustomDropdownTrigger(modalEl);
    if (trigger) {
      trigger.click();
      await sleep(260);
      const itemEls = collectVisibleCustomOptions(doc);
      const opts = [];
      itemEls.forEach((el, idx) => {
        const text = (el.innerText || el.textContent || '').trim();
        if (isPlaceholderOption('', text)) return;
        opts.push({
          mode: 'custom-dropdown',
          index: idx,
          value: text,
          text,
          norm: normTr(text)
        });
      });
      // Açık listeyi kapat
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(100);
      return opts;
    }

    return [];
  }

  function applyNativeSelectValue(selectEl, targetOption) {
    const doc = (selectEl && selectEl.ownerDocument) || document;
    const win = doc.defaultView || window;
    const idx = Array.from(selectEl.options).findIndex(o =>
      o.value === targetOption.value && normTr(o.textContent) === targetOption.norm
    );
    const fallbackIdx = idx >= 0
      ? idx
      : Array.from(selectEl.options).findIndex(o => normTr(o.textContent) === targetOption.norm);

    if (fallbackIdx < 0) return false;
    const chosen = selectEl.options[fallbackIdx];

    try {
      const nativeSetter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value').set;
      nativeSetter.call(selectEl, chosen.value);
    } catch (_) {
      selectEl.value = chosen.value;
    }
    chosen.selected = true;
    selectEl.selectedIndex = fallbackIdx;

    selectEl.dispatchEvent(new win.Event('input', { bubbles: true }));
    selectEl.dispatchEvent(new win.Event('change', { bubbles: true }));
    selectEl.dispatchEvent(new win.Event('blur', { bubbles: true }));
    return true;
  }

  async function selectModalOption(modalEl, targetOption) {
    const doc = (modalEl && modalEl.ownerDocument) || document;
    const win = doc.defaultView || window;
    const selectEl = modalEl.querySelector('select');

    // 1. Önce native <select> üzerinden seç
    if (selectEl && selectEl.options && selectEl.options.length > 0) {
      const ok = applyNativeSelectValue(selectEl, targetOption);
      // Eğer native <select> görsel olarak gizliyse (Select2 / Materialize / Bootstrap-Select sarmalayıcısı)
      // görsel açılır listeyi de tıklayarak senkronize etmeyi dene
      if (!isVisible(selectEl)) {
        const trigger = findCustomDropdownTrigger(modalEl);
        if (trigger) {
          trigger.click();
          await sleep(220);
          const itemEls = collectVisibleCustomOptions(doc);
          const matchEl = itemEls.find(el => normTr(el.innerText || el.textContent) === targetOption.norm);
          if (matchEl) {
            matchEl.click();
            await sleep(120);
            return true;
          }
          doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
      }
      if (ok) return true;
    }

    // 2. Saf özel dropdown
    const trigger = findCustomDropdownTrigger(modalEl);
    if (trigger) {
      trigger.click();
      await sleep(260);
      const itemEls = collectVisibleCustomOptions(doc);
      const matchEl = itemEls.find(el => normTr(el.innerText || el.textContent) === targetOption.norm);
      if (matchEl) {
        matchEl.click();
        await sleep(150);
        return true;
      }
    }

    return false;
  }

  function isNobetciButtonAlreadyActive(btn) {
    if (!btn) return false;
    const cls = String(btn.className || '').toLowerCase();
    if (cls.includes('btn-success') || cls.includes('bg-success') || cls.includes('badge-success') || cls.includes('label-success') || cls.includes('green')) {
      return true;
    }
    try {
      const win = (btn.ownerDocument && btn.ownerDocument.defaultView) || window;
      const bg = win.getComputedStyle(btn).backgroundColor || '';
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        const r = parseInt(m[1], 10);
        const g = parseInt(m[2], 10);
        const b = parseInt(m[3], 10);
        if (g > r + 25 && g > b + 15) return true;
      }
    } catch (_) {}
    return false;
  }

  async function tryConfirmAnyDialog() {
    await sleep(220);
    const docs = getSearchDocuments();
    for (const doc of docs) {
      const confirmBtns = findActionElements(doc, (norm) => {
        return norm === 'EVET' || norm === 'TAMAM' || norm === 'ONAYLA' || norm === 'SIL';
      }).filter(el => {
        if (!isVisible(el)) return false;
        return Boolean(el.closest('.modal, .swal2-popup, [role="dialog"], .ui-dialog, .bootbox, .alertify'));
      });
      if (confirmBtns.length > 0) {
        confirmBtns[0].click();
        await sleep(250);
        return true;
      }
    }
    return false;
  }

  // ===================== TÜRKÇE AKILLI İSİM EŞLEŞTİRME =====================

  function matchTeacherName(appName, eokulOptions) {
    const appNorm = normTr(appName);
    if (!appNorm || !Array.isArray(eokulOptions) || eokulOptions.length === 0) {
      return null;
    }

    // 1. Tam eşleşme
    const exact = eokulOptions.filter(o => o.norm === appNorm);
    if (exact.length === 1) {
      return { value: exact[0].value, text: exact[0].text, norm: exact[0].norm, confidence: 'exact' };
    }

    const appTokens = appNorm.split(' ').filter(Boolean);
    if (appTokens.length === 0) return null;

    // 2. Tüm kelimeleri içeren (örn. e-Okul'da "AD SOYAD - BRANŞ" veya "TC - AD SOYAD" varsa)
    const tokenContains = eokulOptions.filter(o => {
      const optTokens = o.norm.split(' ').filter(Boolean);
      return appTokens.every(tok => optTokens.includes(tok));
    });
    if (tokenContains.length === 1) {
      return { value: tokenContains[0].value, text: tokenContains[0].text, norm: tokenContains[0].norm, confidence: 'token' };
    }

    // 3. Baş harf kısaltması genişletme (örn. "M. BURAK KARABULUT" <-> "MEHMET BURAK KARABULUT")
    const appLast = appTokens[appTokens.length - 1];
    const initialMatches = eokulOptions.filter(o => {
      const optTokens = o.norm.split(' ').filter(Boolean);
      if (optTokens.length < 2) return false;
      if (!optTokens.includes(appLast)) return false;

      // Her app token'ı ya birebir eşleşmeli ya da tek harf kısaltmaysa o harfle başlayan token bulunmalı
      let cursor = 0;
      for (const tok of appTokens) {
        let foundIdx = -1;
        for (let j = cursor; j < optTokens.length; j++) {
          if (optTokens[j] === tok || (tok.length === 1 && optTokens[j].startsWith(tok))) {
            foundIdx = j;
            break;
          }
        }
        if (foundIdx < 0) return false;
        cursor = foundIdx + 1;
      }
      return true;
    });
    if (initialMatches.length === 1) {
      return { value: initialMatches[0].value, text: initialMatches[0].text, norm: initialMatches[0].norm, confidence: 'initial' };
    }

    return null;
  }

  function getUniqueTeachersInSelectedColumns() {
    if (!state.jsonData || !Array.isArray(state.jsonData.days)) return [];
    const activeKeys = new Set(state.columnMappings.filter(m => m.eokulSlot > 0).map(m => m.key));
    const names = new Set();
    state.jsonData.days.forEach(day => {
      if (day.isClosed || !day.slots) return;
      activeKeys.forEach(k => {
        const val = String(day.slots[k] || '').trim();
        if (val) names.add(val);
      });
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'tr'));
  }

  // ===================== GÖREV KUYRUĞU OLUŞTURMA VE ÇALIŞTIRMA =====================

  function buildDutyQueue(dayStart, dayEnd) {
    if (!state.jsonData || !Array.isArray(state.jsonData.days)) return [];
    const activeMaps = state.columnMappings.filter(m => m.eokulSlot > 0);
    const queue = [];

    state.jsonData.days.forEach(day => {
      if (day.isClosed) return;
      const dParts = String(day.dateTr || '').split('.');
      const dayNum = dParts.length === 3 ? parseInt(dParts[0], 10) : 0;
      if (dayNum < dayStart || dayNum > dayEnd) return;

      activeMaps.forEach(m => {
        const teacherName = String((day.slots && day.slots[m.key]) || '').trim();
        if (!teacherName) return;
        queue.push({
          dateTr: day.dateTr,
          dayName: day.dayName || '',
          columnKey: m.key,
          columnTitle: m.title,
          eokulSlot: m.eokulSlot,
          clickNobetci: !!m.clickNobetci,
          teacherName
        });
      });
    });

    return queue;
  }

  function appendLog(msg, level = 'info') {
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    state.logs.push({ ts, msg, level });
    if (state.logs.length > 200) state.logs.shift();
    renderLogBox();
  }

  async function runPreflightNameCheck() {
    const scan = scanEokulTable();
    if (!scan.found) {
      appendLog('Bu sayfada e-Okul Belletmen tablosu ("Personel Seç") bulunamadı.', 'err');
      return false;
    }

    const firstRow = scan.rows.find(r => r.slots.length > 0);
    if (!firstRow) return false;

    appendLog('e-Okul PERSONEL LİSTESİ okunuyor...', 'info');
    firstRow.slots[0].selectBtn.click();

    const modalInfo = await waitForPersonelModal(6000);
    if (!modalInfo) {
      appendLog('PERSONEL LİSTESİ penceresi açılmadı. Lütfen bir kez manuel "Personel Seç" deneyin.', 'err');
      return false;
    }

    await sleep(220);
    const options = await readModalOptions(modalInfo.modalEl);
    const cancelBtn = findCancelButton(modalInfo.modalEl);
    if (cancelBtn) {
      cancelBtn.click();
      await waitForModalClose(modalInfo.modalEl, 4000);
    }

    if (options.length === 0) {
      appendLog('e-Okul personel açılır listesinde seçenek okunamadı.', 'err');
      return false;
    }

    state.eokulOptions = options;
    const uniqueTeachers = getUniqueTeachersInSelectedColumns();
    let matchedCount = 0;

    uniqueTeachers.forEach(name => {
      if (state.nameMap[name] && state.nameMap[name].manual) {
        matchedCount++;
        return;
      }
      const match = matchTeacherName(name, options);
      if (match) {
        state.nameMap[name] = match;
        matchedCount++;
      } else {
        state.nameMap[name] = null;
      }
    });

    const missing = uniqueTeachers.length - matchedCount;
    appendLog(
      `e-Okul'da ${options.length} personel okundu. ${matchedCount}/${uniqueTeachers.length} öğretmen otomatik eşleşti` +
      (missing > 0 ? ` (${missing} öğretmen için manuel seçim yapın).` : ' — tüm isimler hazır!'),
      missing > 0 ? 'warn' : 'ok'
    );

    renderMatchSection();
    return true;
  }

  async function processQueue(queue, startIndex, options) {
    state.running = true;
    state.paused = false;
    state.stopRequested = false;
    state.stats = options.stats || { done: 0, skipped: 0, failed: 0, total: queue.length };
    updateRunControls();

    const delayMs = options.delayMs || 550;
    const filledBehavior = options.filledBehavior || 'skip'; // 'skip' | 'overwrite'

    for (let i = startIndex; i < queue.length; i++) {
      while (state.paused && !state.stopRequested) {
        await sleep(200);
      }
      if (state.stopRequested) {
        appendLog('İşlem kullanıcı tarafından durduruldu.', 'warn');
        clearResumeState();
        break;
      }

      const task = queue[i];
      updateProgressUI(i, queue.length, `${task.dateTr} • ${task.eokulSlot}.Belletmen • ${task.teacherName}`);

      // Sayfa yenilenmesi (PostBack) olursa kaldığı yerden devam edebilmek için sonraki indeksi kaydet
      saveResumeState({
        running: true,
        pathname: window.location.pathname,
        queue,
        nextIndex: i + 1,
        nameMap: state.nameMap,
        eokulOptions: state.eokulOptions,
        options: { delayMs, filledBehavior, stats: state.stats },
        savedAt: Date.now()
      });

      const scan = scanEokulTable();
      const row = scan.byDate.get(task.dateTr);
      if (!row) {
        state.stats.skipped++;
        appendLog(`${task.dateTr} satırı e-Okul tablosunda yok (atlandı).`, 'warn');
        continue;
      }

      const slot = row.slots[task.eokulSlot - 1];
      if (!slot || !slot.selectBtn) {
        state.stats.failed++;
        appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen sütunu bulunamadı.`, 'err');
        continue;
      }

      const mapped = state.nameMap[task.teacherName];

      // Dolu hücre kontrolü
      if (slot.isFilled) {
        const targetNorm = mapped ? mapped.norm : normTr(task.teacherName);
        if (normTr(slot.currentName) === targetNorm) {
          // Zaten aynı öğretmen yazılı — sadece Nöbetçi Belletici isteniyorsa kontrol et
          if (task.clickNobetci && slot.nobetciBtn && !isNobetciButtonAlreadyActive(slot.nobetciBtn)) {
            slot.nobetciBtn.click();
            await sleep(delayMs);
            appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen zaten aynı, Nöbetçi Belletici işaretlendi.`, 'ok');
          } else {
            state.stats.skipped++;
            appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen zaten dolu (${slot.currentName}) — atlandı.`, 'info');
          }
          continue;
        }

        if (filledBehavior === 'skip') {
          state.stats.skipped++;
          appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen dolu (${slot.currentName}) — atlandı.`, 'warn');
          continue;
        }

        // Önce Sil butonuna bas
        if (slot.deleteBtn) {
          slot.deleteBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
          slot.deleteBtn.click();
          await tryConfirmAnyDialog();
          await sleep(delayMs);
        }
      }

      // Tablo yeniden çizildiyse satırı tazele
      const freshScan = scanEokulTable();
      const freshRow = freshScan.byDate.get(task.dateTr);
      const freshSlot = freshRow ? freshRow.slots[task.eokulSlot - 1] : null;
      if (!freshSlot || !freshSlot.selectBtn) {
        state.stats.failed++;
        appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen butonu bulunamadı.`, 'err');
        continue;
      }

      freshSlot.selectBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
      await sleep(80);
      freshSlot.selectBtn.click();

      const modalInfo = await waitForPersonelModal(6000);
      if (!modalInfo) {
        state.stats.failed++;
        appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen: PERSONEL LİSTESİ penceresi açılmadı.`, 'err');
        continue;
      }

      await sleep(160);

      // Eğer önden eşleştirme yapılmadıysa ilk açılan pencereden seçenekleri otomatik oku
      let resolvedOption = mapped;
      if (!resolvedOption) {
        const liveOptions = await readModalOptions(modalInfo.modalEl);
        if (liveOptions.length > 0) {
          state.eokulOptions = liveOptions;
          resolvedOption = matchTeacherName(task.teacherName, liveOptions);
          if (resolvedOption) {
            state.nameMap[task.teacherName] = resolvedOption;
          }
        }
      }

      if (!resolvedOption) {
        const cancelBtn = findCancelButton(modalInfo.modalEl);
        if (cancelBtn) {
          cancelBtn.click();
          await waitForModalClose(modalInfo.modalEl, 4000);
        }
        state.stats.failed++;
        appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen: "${task.teacherName}" e-Okul listesinde eşleşmedi!`, 'err');
        continue;
      }

      const selectedOk = await selectModalOption(modalInfo.modalEl, resolvedOption);
      if (!selectedOk) {
        const cancelBtn = findCancelButton(modalInfo.modalEl);
        if (cancelBtn) {
          cancelBtn.click();
          await waitForModalClose(modalInfo.modalEl, 4000);
        }
        state.stats.failed++;
        appendLog(`${task.dateTr} • ${task.eokulSlot}.Belletmen: "${resolvedOption.text}" seçilemedi.`, 'err');
        continue;
      }

      await sleep(140);
      modalInfo.addBtn.click();
      await waitForModalClose(modalInfo.modalEl, 6000);
      await sleep(delayMs);

      // İsteğe bağlı: Kırmızı "Nöbetçi Belletici" butonuna tıkla (Belleticiler için açık, Etüt için kapalı)
      if (task.clickNobetci) {
        const afterScan = scanEokulTable();
        const afterRow = afterScan.byDate.get(task.dateTr);
        const afterSlot = afterRow ? afterRow.slots[task.eokulSlot - 1] : null;
        if (afterSlot && afterSlot.nobetciBtn && !isNobetciButtonAlreadyActive(afterSlot.nobetciBtn)) {
          afterSlot.nobetciBtn.click();
          await sleep(220);
          // Eğer Nöbetçi Belletici butonu da PERSONEL LİSTESİ penceresi açarsa aynı personeli seçip ekle
          const nbModal = findVisiblePersonelModal();
          if (nbModal) {
            await selectModalOption(nbModal.modalEl, resolvedOption);
            await sleep(120);
            nbModal.addBtn.click();
            await waitForModalClose(nbModal.modalEl, 5000);
          } else {
            await tryConfirmAnyDialog();
          }
          await sleep(Math.max(300, Math.round(delayMs * 0.7)));
        }
      }

      state.stats.done++;
      appendLog(
        `${task.dateTr} • ${task.eokulSlot}.Belletmen: ${resolvedOption.text}` +
        (task.clickNobetci ? ' (+Nöbetçi Belletici)' : '') + ' ✓',
        'ok'
      );
    }

    clearResumeState();
    state.running = false;
    state.paused = false;
    updateProgressUI(queue.length, queue.length, `Tamamlandı — Eklenen: ${state.stats.done}, Atlanan: ${state.stats.skipped}, Hata: ${state.stats.failed}`);
    appendLog(`Bitti! Eklenen: ${state.stats.done} | Atlanan: ${state.stats.skipped} | Eşleşmeyen/Hata: ${state.stats.failed}. Şimdi tabloyu kontrol edip e-Okul'daki Kaydet butonuna kendiniz basabilirsiniz.`, 'ok');
    updateRunControls();
  }

  // ===================== ARAYÜZ (FLOATING PANEL) =====================

  function ensureInlineStyles() {
    try {
      if (document.getElementById('pn-eokul-inline-style')) return;
      const css = window.__PN_EOKUL_INLINE_CSS__;
      if (typeof css === 'string' && css.trim()) {
        const st = document.createElement('style');
        st.id = 'pn-eokul-inline-style';
        st.textContent = css;
        (document.head || document.documentElement).appendChild(st);
      }
    } catch (_) {}
  }

  function tryApplyPreloadedPayload(payloadOverride, forceReload = false) {
    const payload = payloadOverride || window.__PN_EOKUL_PRELOADED_PAYLOAD__;
    if (!payload || !Array.isArray(payload.days) || !Array.isArray(payload.columns)) return false;
    if (state.jsonData && !forceReload) return true;
    ensureUI();
    handleJsonObject(payload, true);
    return true;
  }

  function ensureUI() {
    ensureInlineStyles();
    if (rootEl && rootEl.isConnected) return;

    rootEl = document.createElement('div');
    rootEl.id = 'pn-eokul-root';

    fabEl = document.createElement('button');
    fabEl.type = 'button';
    fabEl.className = 'pn-fab';
    fabEl.innerHTML = '<span>🚀</span><span>e-Okul Nöbet Yardımcısı</span>';
    fabEl.addEventListener('click', () => setPanelOpen(true));

    panelEl = document.createElement('div');
    panelEl.className = 'pn-panel pn-hidden';
    panelEl.innerHTML = `
      <div class="pn-header">
        <div class="pn-title-wrap">
          <div class="pn-title">🚀 e-Okul Nöbet Form Yardımcısı</div>
          <div class="pn-subtitle">Pansiyon Nöbet Programı → e-Okul Belletmen Aktarımı</div>
        </div>
        <div class="pn-header-btns">
          <button type="button" class="pn-icon-btn" id="pn-btn-rescan" title="e-Okul tablosunu yeniden tara">↻</button>
          <button type="button" class="pn-icon-btn" id="pn-btn-minimize" title="Küçült">—</button>
        </div>
      </div>
      <div class="pn-body">
        <div id="pn-table-status" class="pn-status-strip pn-status-warn">Tablo taranıyor...</div>

        <!-- 1. JSON Dosyası Yükleme -->
        <div class="pn-card">
          <div class="pn-card-title"><span>1. Aktarım Dosyasını Seç (.json)</span></div>
          <label class="pn-dropzone" id="pn-dropzone">
            <strong>📂 e-Okul Aktarım Dosyasını Seç veya Sürükle</strong>
            <small>Nöbet Programındaki "🚀 e-Okul Aktar" butonundan indirdiğiniz .json dosyası</small>
            <input type="file" id="pn-file-input" accept=".json,application/json" style="display:none;">
          </label>
          <div id="pn-file-meta" class="pn-file-meta pn-hidden"></div>
        </div>

        <!-- 2. Sütun Eşleştirme -->
        <div id="pn-map-card" class="pn-card pn-hidden">
          <div class="pn-card-title"><span>2. Sütun Eşleştirme</span></div>
          <table class="pn-map-table">
            <thead>
              <tr>
                <th>Program Sütunu</th>
                <th style="width:112px;">e-Okul Sütunu</th>
                <th style="width:104px; text-align:center;" title="İşaretsiz (Varsayılan): Yalnızca personeli ekler, Belletici/Nöbetçi Belletici seçimini size bırakır. İşaretli: Nöbetçi Belletici butonuna da tıklar.">Nöbetçi B.</th>
              </tr>
            </thead>
            <tbody id="pn-map-tbody"></tbody>
          </table>
          <div class="pn-hint">Varsayılan olarak <strong>yalnızca öğretmenleri ekler</strong>; Belletici / Nöbetçi Belletici seçimini size bırakır. (İsterseniz ilgili sütunu işaretleyebilirsiniz.)</div>
        </div>

        <!-- 3. İsim Eşleştirme Kontrolü -->
        <div id="pn-match-card" class="pn-card pn-hidden">
          <div class="pn-card-title">
            <span>3. Öğretmen İsim Eşleştirme</span>
            <button type="button" id="pn-btn-preflight" class="pn-btn pn-btn-secondary" style="flex:0; min-width:auto; padding:4px 8px; font-size:11px;">🔍 Listeyi Oku & Eşleştir</button>
          </div>
          <div id="pn-match-summary" class="pn-hint" style="margin-top:0;">Başlamadan önce "Listeyi Oku & Eşleştir" butonuna basarak tüm isimlerin e-Okul ile uyuştuğunu doğrulayabilirsiniz.</div>
          <div id="pn-match-list" class="pn-match-list pn-hidden"></div>
        </div>

        <!-- 4. Ayarlar & Çalıştırma -->
        <div id="pn-run-card" class="pn-card pn-hidden">
          <div class="pn-card-title"><span>4. Otomatik Doldurma</span></div>
          <div class="pn-row-2" style="margin-bottom:7px;">
            <div class="pn-field">
              <label for="pn-day-start">Başlangıç Günü</label>
              <input type="number" id="pn-day-start" class="pn-input" value="1" min="1" max="31">
            </div>
            <div class="pn-field">
              <label for="pn-day-end">Bitiş Günü</label>
              <input type="number" id="pn-day-end" class="pn-input" value="31" min="1" max="31">
            </div>
          </div>
          <div class="pn-row-2" style="margin-bottom:9px;">
            <div class="pn-field">
              <label for="pn-filled-mode">Dolu Hücreler</label>
              <select id="pn-filled-mode" class="pn-select">
                <option value="skip" selected>Atla (Korunsun)</option>
                <option value="overwrite">Önce Sil, Yeniden Yaz</option>
              </select>
            </div>
            <div class="pn-field">
              <label for="pn-speed">İşlem Hızı</label>
              <select id="pn-speed" class="pn-select">
                <option value="900">Yavaş / Güvenli (900 ms)</option>
                <option value="550" selected>Normal (550 ms)</option>
                <option value="300">Hızlı (300 ms)</option>
              </select>
            </div>
          </div>

          <div class="pn-btn-row" style="margin-bottom:8px;">
            <button type="button" id="pn-btn-start" class="pn-btn pn-btn-success">▶ Doldurmayı Başlat</button>
            <button type="button" id="pn-btn-pause" class="pn-btn pn-btn-warning pn-hidden">⏸ Duraklat</button>
            <button type="button" id="pn-btn-stop" class="pn-btn pn-btn-danger pn-hidden">⏹ Durdur</button>
          </div>

          <div class="pn-progress-wrap">
            <div class="pn-progress-bar"><div id="pn-progress-fill" class="pn-progress-fill"></div></div>
            <div class="pn-progress-text">
              <span id="pn-progress-label">Hazır</span>
              <span id="pn-progress-pct">0%</span>
            </div>
          </div>
        </div>

        <div id="pn-log-box" class="pn-log pn-hidden"></div>

        <div class="pn-footer-note">
          🔒 Şifre/güvenlik adımları ve son <strong>Kaydet</strong> onayı tamamen sizdedir; eklenti Kaydet butonuna asla basmaz.
        </div>
      </div>
    `;

    rootEl.appendChild(fabEl);
    rootEl.appendChild(panelEl);
    document.body.appendChild(rootEl);

    bindUIEvents();
    refreshTableStatus();

    // Masaüstü / Web gömülü modda programdan aktarılan çizelgeyi otomatik yükle
    if (window.__PN_EOKUL_PRELOADED_PAYLOAD__ && !state.jsonData) {
      handleJsonObject(window.__PN_EOKUL_PRELOADED_PAYLOAD__, true);
    }
  }

  function setPanelOpen(isOpen) {
    ensureUI();
    state.open = isOpen;
    if (isOpen) {
      fabEl.classList.add('pn-hidden');
      panelEl.classList.remove('pn-hidden');
      refreshTableStatus();
    } else {
      panelEl.classList.add('pn-hidden');
      fabEl.classList.remove('pn-hidden');
    }
  }

  function refreshTableStatus() {
    if (!panelEl) return;
    const scan = scanEokulTable();
    const el = panelEl.querySelector('#pn-table-status');
    if (!el) return;
    if (scan.found) {
      el.className = 'pn-status-strip pn-status-ok';
      el.textContent = `✅ e-Okul Tablosu Algılandı: ${scan.rows.length} gün • ${scan.maxSlots} Belletmen sütunu`;
    } else {
      el.className = 'pn-status-strip pn-status-warn';
      el.textContent = '⚠️ Bu sayfada Belletmen tablosu ("Personel Seç") algılanmadı.';
    }
    return scan;
  }

  function handleJsonObject(data, isPreloaded = false) {
    if (!data || !Array.isArray(data.days) || !Array.isArray(data.columns)) {
      alert('Geçersiz dosya! Lütfen Pansiyon Nöbet Programındaki "🚀 e-Okul Aktar" butonundan indirdiğiniz .json dosyasını seçin.');
      return;
    }

    state.jsonData = data;
    const scan = refreshTableStatus();
    const maxSlots = Math.max(scan && scan.maxSlots ? scan.maxSlots : 0, 6);

    state.columnMappings = data.columns.map((col, idx) => {
      const isEtut = col.type === 'etut' || col.key === 'etut' || normTr(col.title).includes('ETUT');
      const defSlot = typeof col.defaultEokulSlot === 'number'
        ? col.defaultEokulSlot
        : (isEtut ? 0 : idx + 1);
      return {
        key: col.key,
        title: col.title || col.key,
        type: col.type || (isEtut ? 'etut' : 'duty'),
        eokulSlot: defSlot <= maxSlots ? defSlot : 0,
        clickNobetci: false // Varsayılan: Belletici / Nöbetçi Belletici seçimini kullanıcıya bırakır
      };
    });

    const totalDuties = data.days.reduce((sum, d) => {
      if (d.isClosed || !d.slots) return sum;
      return sum + Object.values(d.slots).filter(v => String(v || '').trim()).length;
    }, 0);

    const metaEl = panelEl.querySelector('#pn-file-meta');
    metaEl.classList.remove('pn-hidden');
    const sourceTag = isPreloaded ? ' <span style="color:#15803d; font-weight:700;">(Programdan Otomatik Yüklendi ✓)</span>' : '';
    metaEl.innerHTML = `<strong>📅 ${escapeHtml(data.monthName || '')} ${escapeHtml(String(data.year || ''))}</strong> — ${data.days.length} gün, toplam <strong>${totalDuties}</strong> nöbet kaydı yüklendi.${sourceTag}`;

    if (fabEl) {
      fabEl.innerHTML = `<span>🚀</span><span>e-Okul Botu (${totalDuties} Görev)</span>`;
    }

    const dropzoneEl = panelEl.querySelector('#pn-dropzone');
    if (dropzoneEl && isPreloaded) {
      const dzStrong = dropzoneEl.querySelector('strong');
      const dzSmall = dropzoneEl.querySelector('small');
      if (dzStrong) dzStrong.textContent = '🔄 Farklı Bir .json Dosyası Yüklemek İçin Tıklayın (İsteğe Bağlı)';
      if (dzSmall) dzSmall.textContent = 'Aktif ayın çizelgesi programdan otomatik aktarıldı; doğrudan 2. ve 3. adıma geçebilirsiniz.';
    }

    const dayEndEl = panelEl.querySelector('#pn-day-end');
    if (dayEndEl) dayEndEl.value = String(data.days.length || 31);

    panelEl.querySelector('#pn-map-card').classList.remove('pn-hidden');
    panelEl.querySelector('#pn-match-card').classList.remove('pn-hidden');
    panelEl.querySelector('#pn-run-card').classList.remove('pn-hidden');

    renderMappingTable(maxSlots);
    if (state.eokulOptions.length > 0) {
      const teachers = getUniqueTeachersInSelectedColumns();
      teachers.forEach(t => {
        if (!state.nameMap[t]) state.nameMap[t] = matchTeacherName(t, state.eokulOptions);
      });
      renderMatchSection();
    }
    appendLog(`${data.monthName || ''} ${data.year || ''} nöbet dosyası yüklendi (${totalDuties} görev).`, 'ok');
  }

  function renderMappingTable(maxSlots) {
    const tbody = panelEl.querySelector('#pn-map-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    const slotCount = Math.max(maxSlots || 6, 6);

    state.columnMappings.forEach((m, idx) => {
      const tr = document.createElement('tr');
      let optsHtml = '<option value="0">Aktarma (Atla)</option>';
      for (let s = 1; s <= slotCount; s++) {
        optsHtml += `<option value="${s}" ${m.eokulSlot === s ? 'selected' : ''}>${s}.Belletmen</option>`;
      }

      tr.innerHTML = `
        <td><strong>${escapeHtml(m.title)}</strong></td>
        <td><select class="pn-select pn-map-slot" data-idx="${idx}">${optsHtml}</select></td>
        <td style="text-align:center;">
          <label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer; font-size:10.5px; font-weight:700; color:${m.clickNobetci ? '#b91c1c' : '#334155'};">
            <input type="checkbox" class="pn-map-nb" data-idx="${idx}" ${m.clickNobetci ? 'checked' : ''}>
            <span class="pn-map-nb-lbl">${m.clickNobetci ? 'Nöbetçi B.' : 'Bana Bırak'}</span>
          </label>
        </td>
      `;
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.pn-map-slot').forEach(sel => {
      sel.addEventListener('change', (e) => {
        const idx = parseInt(e.target.dataset.idx, 10);
        state.columnMappings[idx].eokulSlot = parseInt(e.target.value, 10) || 0;
        if (state.eokulOptions.length > 0) renderMatchSection();
      });
    });

    tbody.querySelectorAll('.pn-map-nb').forEach(chk => {
      chk.addEventListener('change', (e) => {
        const idx = parseInt(e.target.dataset.idx, 10);
        const checked = !!e.target.checked;
        state.columnMappings[idx].clickNobetci = checked;
        const lbl = e.target.closest('label');
        if (lbl) {
          lbl.style.color = checked ? '#b91c1c' : '#334155';
          const sp = lbl.querySelector('.pn-map-nb-lbl');
          if (sp) sp.textContent = checked ? 'Nöbetçi B.' : 'Bana Bırak';
        }
      });
    });
  }

  function renderMatchSection() {
    const listEl = panelEl.querySelector('#pn-match-list');
    const sumEl = panelEl.querySelector('#pn-match-summary');
    if (!listEl || !sumEl) return;

    const teachers = getUniqueTeachersInSelectedColumns();
    if (teachers.length === 0 || state.eokulOptions.length === 0) {
      listEl.classList.add('pn-hidden');
      return;
    }

    let okCount = 0;
    listEl.innerHTML = '';

    teachers.forEach(name => {
      const mapped = state.nameMap[name];
      if (mapped) okCount++;

      const row = document.createElement('div');
      row.className = 'pn-match-item' + (mapped ? '' : ' pn-unmatched');

      const left = document.createElement('div');
      left.className = 'pn-match-name';
      left.title = name;
      left.textContent = (mapped ? '✅ ' : '⚠️ ') + name;

      const sel = document.createElement('select');
      sel.className = 'pn-select';
      const blankOpt = document.createElement('option');
      blankOpt.value = '';
      blankOpt.textContent = '— Seçilmedi (Atla) —';
      sel.appendChild(blankOpt);

      state.eokulOptions.forEach(opt => {
        const o = document.createElement('option');
        o.value = opt.value + '||' + opt.norm;
        o.textContent = opt.text;
        if (mapped && mapped.value === opt.value && mapped.norm === opt.norm) {
          o.selected = true;
        }
        sel.appendChild(o);
      });

      sel.addEventListener('change', () => {
        if (!sel.value) {
          state.nameMap[name] = null;
        } else {
          const found = state.eokulOptions.find(opt => (opt.value + '||' + opt.norm) === sel.value);
          state.nameMap[name] = found
            ? { value: found.value, text: found.text, norm: found.norm, confidence: 'manual', manual: true }
            : null;
        }
        renderMatchSection();
      });

      row.appendChild(left);
      row.appendChild(sel);
      listEl.appendChild(row);
    });

    sumEl.innerHTML = `<strong>${okCount}/${teachers.length}</strong> öğretmen eşleşti.` +
      (okCount < teachers.length ? ' Turuncu satırları listeden elle seçebilirsiniz.' : ' Tüm isimler tam uyumlu!');
    listEl.classList.remove('pn-hidden');
  }

  function updateProgressUI(current, total, label) {
    if (!panelEl) return;
    const fill = panelEl.querySelector('#pn-progress-fill');
    const lbl = panelEl.querySelector('#pn-progress-label');
    const pct = panelEl.querySelector('#pn-progress-pct');
    const p = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
    if (fill) fill.style.width = p + '%';
    if (lbl) lbl.textContent = label || '';
    if (pct) pct.textContent = p + '%';
  }

  function renderLogBox() {
    if (!panelEl) return;
    const box = panelEl.querySelector('#pn-log-box');
    if (!box) return;
    if (state.logs.length === 0) {
      box.classList.add('pn-hidden');
      return;
    }
    box.classList.remove('pn-hidden');
    box.innerHTML = state.logs.map(l =>
      `<div class="pn-log-${l.level}">[${l.ts}] ${escapeHtml(l.msg)}</div>`
    ).join('');
    box.scrollTop = box.scrollHeight;
  }

  function updateRunControls() {
    if (!panelEl) return;
    const btnStart = panelEl.querySelector('#pn-btn-start');
    const btnPause = panelEl.querySelector('#pn-btn-pause');
    const btnStop = panelEl.querySelector('#pn-btn-stop');
    const btnPre = panelEl.querySelector('#pn-btn-preflight');

    if (state.running) {
      btnStart.classList.add('pn-hidden');
      btnPause.classList.remove('pn-hidden');
      btnStop.classList.remove('pn-hidden');
      btnPause.textContent = state.paused ? '▶ Devam Et' : '⏸ Duraklat';
      if (btnPre) btnPre.disabled = true;
    } else {
      btnStart.classList.remove('pn-hidden');
      btnPause.classList.add('pn-hidden');
      btnStop.classList.add('pn-hidden');
      if (btnPre) btnPre.disabled = false;
    }
  }

  function bindUIEvents() {
    panelEl.querySelector('#pn-btn-minimize').addEventListener('click', () => setPanelOpen(false));
    panelEl.querySelector('#pn-btn-rescan').addEventListener('click', () => {
      const scan = refreshTableStatus();
      if (scan.found) {
        appendLog(`Tablo yenilendi: ${scan.rows.length} gün, ${scan.maxSlots} Belletmen sütunu bulundu.`, 'ok');
      } else {
        const d = scan.diag || {};
        appendLog(`Tablo bulunamadı (Belge: ${d.docs || 1}, Tablo: ${d.tables || 0}, "Personel Seç": ${d.selectButtons || 0}). Ayı seçip tabloyu listeledikten sonra ↻ butonuna basın.`, 'warn');
      }
    });

    const fileInput = panelEl.querySelector('#pn-file-input');
    const dropzone = panelEl.querySelector('#pn-dropzone');

    const loadFile = (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          handleJsonObject(JSON.parse(String(reader.result || '')));
        } catch (err) {
          alert('JSON dosyası okunamadı: ' + (err && err.message ? err.message : err));
        }
      };
      reader.readAsText(file, 'UTF-8');
    };

    fileInput.addEventListener('change', (e) => {
      loadFile(e.target.files && e.target.files[0]);
      fileInput.value = '';
    });

    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('pn-drag');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('pn-drag'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('pn-drag');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        loadFile(e.dataTransfer.files[0]);
      }
    });

    panelEl.querySelector('#pn-btn-preflight').addEventListener('click', async () => {
      await runPreflightNameCheck();
    });

    panelEl.querySelector('#pn-btn-start').addEventListener('click', async () => {
      const scan = refreshTableStatus();
      if (!scan || !scan.found) {
        alert('Bu sayfada e-Okul Belletmen tablosu bulunamadı. Lütfen önce Belletici Nöbeti sayfasını açın.');
        return;
      }

      const dayStart = Math.max(1, parseInt(panelEl.querySelector('#pn-day-start').value, 10) || 1);
      const dayEnd = Math.min(31, parseInt(panelEl.querySelector('#pn-day-end').value, 10) || 31);
      const filledBehavior = panelEl.querySelector('#pn-filled-mode').value || 'skip';
      const delayMs = parseInt(panelEl.querySelector('#pn-speed').value, 10) || 550;

      const queue = buildDutyQueue(dayStart, dayEnd);
      if (queue.length === 0) {
        alert('Seçilen gün aralığı ve sütun eşleştirmesinde aktarılacak nöbet kaydı bulunamadı.');
        return;
      }

      if (state.eokulOptions.length === 0) {
        const ok = await runPreflightNameCheck();
        if (!ok) return;
      }

      appendLog(`${dayStart}–${dayEnd}. günler arası ${queue.length} nöbet aktarımı başlıyor...`, 'info');
      await processQueue(queue, 0, { delayMs, filledBehavior });
    });

    panelEl.querySelector('#pn-btn-pause').addEventListener('click', () => {
      state.paused = !state.paused;
      appendLog(state.paused ? 'İşlem duraklatıldı.' : 'İşleme devam ediliyor...', 'warn');
      updateRunControls();
    });

    panelEl.querySelector('#pn-btn-stop').addEventListener('click', () => {
      state.stopRequested = true;
      state.paused = false;
      clearResumeState();
    });
  }

  // ===================== BAŞLATMA & POSTBACK DEVAM KONTROLÜ =====================

  async function initAssistant() {
    // Aynı origin içindeki alt iframe'lerde ikinci bir panel açma — üst pencere (window.top) bu iframe'i otomatik tarar
    if (window !== window.top && isSameOriginWithTop()) {
      return;
    }

    const scan = scanEokulTable();
    const saved = await loadResumeState();

    // Sayfa yenilendiyse ve devam eden aktif bir aktarım kuyruğu varsa otomatik devam et
    if (
      scan.found &&
      saved &&
      saved.running &&
      saved.pathname === window.location.pathname &&
      Array.isArray(saved.queue) &&
      saved.nextIndex < saved.queue.length &&
      (Date.now() - (saved.savedAt || 0)) < 10 * 60 * 1000
    ) {
      ensureUI();
      setPanelOpen(true);
      state.nameMap = saved.nameMap || {};
      state.eokulOptions = saved.eokulOptions || [];
      panelEl.querySelector('#pn-run-card').classList.remove('pn-hidden');
      appendLog(`Sayfa yenilemesi sonrası ${saved.nextIndex + 1}/${saved.queue.length}. kayıttan devam ediliyor...`, 'info');
      await sleep(500);
      processQueue(saved.queue, saved.nextIndex, saved.options || {});
      return;
    }

    if (scan.found) {
      ensureUI();
      // Web konsol/yer imi ile doğrudan açıldıysa paneli hemen aç, aksi halde sağ altta kapsül butonu göster
      setPanelOpen(!!window.__PN_EOKUL_AUTO_OPEN__);
    } else if (window.__PN_EOKUL_AUTO_OPEN__ && window === window.top) {
      ensureUI();
      setPanelOpen(true);
    } else if (document.body && typeof MutationObserver !== 'undefined') {
      // e-Okul'da "Ay Seç → Listele" ile tablo sonradan AJAX veya iframe içinde yüklenirse otomatik algıla
      let timer = null;
      const checkAndShow = () => {
        if (scanEokulTable().found) {
          obs.disconnect();
          if (pollTimer) clearInterval(pollTimer);
          ensureUI();
          setPanelOpen(false);
        }
      };
      const obs = new MutationObserver(() => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(checkAndShow, 600);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      // Alt iframe içeriği sonradan yüklendiğinde de algıla (60 saniye boyunca 2 sn aralıkla hafif kontrol)
      let polls = 0;
      const pollTimer = setInterval(() => {
        polls++;
        if (polls > 30 || (rootEl && rootEl.isConnected)) {
          clearInterval(pollTimer);
          return;
        }
        checkAndShow();
      }, 2000);
    }
  }

  function handleToggleRequest() {
    if (window !== window.top && isSameOriginWithTop()) return;
    const scan = scanEokulTable();
    if (scan.found) {
      if (window !== window.top) {
        try { window.top.postMessage({ type: 'PN_CHILD_HAS_TABLE' }, '*'); } catch (_) {}
      }
      ensureUI();
      if (rootEl) rootEl.style.display = '';
      setPanelOpen(!state.open);
    } else if (window === window.top) {
      // Alt cross-origin iframe'lere de toggle mesajı ilet
      try {
        Array.from(document.querySelectorAll('iframe, frame')).forEach(fr => {
          try { fr.contentWindow.postMessage({ type: 'PN_TOGGLE_PANEL' }, '*'); } catch (_) {}
        });
      } catch (_) {}
      ensureUI();
      if (rootEl) rootEl.style.display = '';
      setPanelOpen(!state.open);
    }
  }

  function handlePayloadUpdateFromHost(payload) {
    if (!payload || !Array.isArray(payload.days)) return;
    window.__PN_EOKUL_PRELOADED_PAYLOAD__ = payload;
    if (rootEl && rootEl.isConnected) {
      handleJsonObject(payload, true);
    }
    if (window === window.top) {
      try {
        Array.from(document.querySelectorAll('iframe, frame')).forEach(fr => {
          try { fr.contentWindow.postMessage({ type: 'PN_UPDATE_PAYLOAD', payload }, '*'); } catch (_) {}
        });
      } catch (_) {}
    }
  }

  // Pencere / Cross-origin iframe mesajlarını dinle
  window.addEventListener('message', (ev) => {
    if (!ev || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'PN_CHILD_HAS_TABLE' && window === window.top) {
      if (rootEl && !scanEokulTable().found) {
        rootEl.style.display = 'none';
      }
    } else if (ev.data.type === 'PN_TOGGLE_PANEL') {
      handleToggleRequest();
    } else if (ev.data.type === 'PN_UPDATE_PAYLOAD' && ev.data.payload) {
      handlePayloadUpdateFromHost(ev.data.payload);
    }
  });

  // Extension araç çubuğu simgesi mesajını dinle
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'PN_TOGGLE_PANEL') {
        handleToggleRequest();
      }
    });
  }

  // Dinamik yüklenen (AJAX/SPA) e-Okul tabloları için kısa bir bekleme sonrası kontrol et
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(initAssistant, 500);
  } else {
    window.addEventListener('DOMContentLoaded', () => setTimeout(initAssistant, 500));
  }

  // Host (Masaüstü WebView2 / Web Yer İmi) ve test kancası
  window.__pnEokulAssistant = {
    scanEokulTable,
    handleJsonObject,
    runPreflightNameCheck,
    setPanelOpen,
    togglePanel: handleToggleRequest,
    loadPreloadedPayload: handlePayloadUpdateFromHost,
    getState: () => state
  };
})();
