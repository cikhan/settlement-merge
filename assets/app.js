/* =========================================================
   정산모아 (SettlementMerge) — 정산 엑셀 10초 통합기
   Zero-backend: 모든 파싱·계산은 브라우저 안에서만 수행됩니다.
   ========================================================= */
(function () {
  'use strict';

  /* ---------------- 설정 ---------------- */
  var CONFIG = {
    freeLimit: 3,
    proPrice: 14900,
    pageSize: 50,
    maxFiles: 20,
    printRowLimit: 3000,
    sampleIsFree: true
  };
  var STORE_KEYS = { usage: 'sm_usage_v1', pro: 'sm_pro_v1' };
  var BASE_TITLE = document.title;

  var PLATFORMS = ['스마트스토어', '쿠팡', '배달의민족', '지마켓', '11번가', '토스쇼핑', '에이블리', '기타'];
  var PLATFORM_COLOR = {
    '스마트스토어': '#03a94f',
    '쿠팡': '#d93a30',
    '배달의민족': '#12a39d',
    '지마켓': '#c0296b',
    '11번가': '#d2542f',
    '토스쇼핑': '#4b5bd6',
    '에이블리': '#a13fc9',
    '기타': '#6b7a90'
  };

  var FIELDS = ['date', 'orderNo', 'product', 'revenue', 'fee', 'payout'];
  var FIELD_LABEL = {
    date: '날짜 (정산일)',
    orderNo: '주문 / 정산번호',
    product: '상품명',
    revenue: '매출액',
    fee: '수수료',
    payout: '정산금액'
  };
  // 매칭 우선순위: 금액 계열을 먼저 확인해야 '정산금액'이 날짜로 잡히지 않습니다.
  var FIELD_PRIORITY = ['payout', 'fee', 'revenue', 'orderNo', 'product', 'date'];
  var KEYWORDS = {
    payout: ['정산예정금액', '정산금액', '정산액', '지급액', '실지급액', '입금액', '정산예정', 'payout', 'net'],
    fee: ['판매수수료', '중개수수료', '플랫폼수수료', '수수료금액', '수수료', '이용료', 'commission', 'fee'],
    revenue: ['판매금액', '결제금액', '주문금액', '매출액', '매출금액', '판매가', 'gross', 'revenue', '매출'],
    orderNo: ['주문번호', '주문id', '주문no', '주문코드', '정산번호', '거래번호', '주문', 'orderno', 'orderid', 'order id'],
    product: ['상품명', '상품이름', '상품', '메뉴명', '메뉴', '품목명', '품목', '제품명', 'itemname', 'item', 'product'],
    date: ['정산일자', '정산일', '주문일자', '주문일', '거래일자', '거래일', '결제일', '판매일', '일자', '날짜', 'date']
  };

  /* ---------------- 상태 ---------------- */
  var state = {
    files: [],
    rows: [],
    sort: { key: 'date', dir: 'desc' },
    filter: { q: '', platform: 'all' },
    page: 1,
    pro: false,
    quotaPending: false,
    mappingFileId: null,
    busy: false
  };
  var fileSeq = 0;
  var toastTimer = null;
  var nf = new Intl.NumberFormat('ko-KR');

  /* ---------------- 유틸 ---------------- */
  function el(id) { return document.getElementById(id); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function won(n) {
    var v = Number(n);
    if (!isFinite(v)) v = 0;
    var sign = v < 0 ? '-' : '';
    return sign + nf.format(Math.round(Math.abs(v))) + '원';
  }
  function num(n) {
    var v = Number(n);
    if (!isFinite(v)) v = 0;
    return (v < 0 ? '-' : '') + nf.format(Math.round(Math.abs(v)));
  }
  function pct(rate) {
    if (!isFinite(rate)) rate = 0;
    return rate.toFixed(1) + '%';
  }
  function todayTag() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }
  function nowText() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function monthKey() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  }
  function localGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function localSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* private mode */ } }

  function toast(msg, ms) {
    var t = el('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3400);
  }

  /* ---------------- 사용량 / 플랜 ---------------- */
  function getUsage() {
    var u = null;
    try { u = JSON.parse(localGet(STORE_KEYS.usage) || 'null'); } catch (e) { u = null; }
    if (!u || typeof u !== 'object' || u.month !== monthKey()) u = { month: monthKey(), count: 0 };
    u.count = Math.max(0, Math.min(999, Number(u.count) || 0));
    return u;
  }
  function setUsage(u) { localSet(STORE_KEYS.usage, JSON.stringify(u)); }
  function consumeQuota() {
    var u = getUsage();
    u.count += 1;
    setUsage(u);
    return u;
  }
  function canMerge() {
    return state.pro || getUsage().count < CONFIG.freeLimit;
  }
  function updateQuotaUI() {
    var pill = el('quotaPill');
    var u = getUsage();
    if (state.pro) {
      pill.className = 'quota-pill is-pro';
      pill.innerHTML = '<span class="quota-plan">Pro 플랜</span> <b>무제한</b>';
      pill.title = 'Pro 플랜 (데모) — 통합 횟수 무제한';
    } else {
      var over = u.count >= CONFIG.freeLimit;
      pill.className = 'quota-pill' + (over ? ' is-over' : '');
      pill.innerHTML = '<span class="quota-plan">무료 플랜</span> <b>' + Math.min(u.count, 99) + '/' + CONFIG.freeLimit + '건</b>';
      pill.title = '이번 달 통합 사용량 ' + u.count + '/' + CONFIG.freeLimit + '건';
    }
    var headerPro = document.querySelector('.site-header [data-open-pro]');
    if (headerPro) headerPro.textContent = state.pro ? 'PRO 사용 중' : 'Pro 업그레이드';
  }

  /* ---------------- 숫자 / 날짜 파싱 ---------------- */
  function parseNum(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).trim();
    if (!s) return null;
    if (/^(-|—|–|n\/a|na|null)$/i.test(s)) return null;
    var neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    s = s.replace(/₩|원|krw|vat/gi, '').replace(/[\s,_]/g, '');
    if (s.charAt(0) === '-') { neg = !neg; s = s.slice(1); }
    if (s.charAt(0) === '+') s = s.slice(1);
    s = s.replace(/%$/, '');
    if (!/^\d*\.?\d+$/.test(s)) return null;
    var n = parseFloat(s);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }

  function fmtISODate(d) {
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  function normDate(v) {
    if (v === null || v === undefined || v === '') return '';
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return '';
      var y = v.getFullYear(), m = v.getMonth() + 1, dd = v.getDate();
      return y + '-' + pad2(m) + '-' + pad2(dd);
    }
    if (typeof v === 'number') {
      // Excel serial (1900 체계). 20000~80000 = 1954~2119년
      if (v > 20000 && v < 80000) {
        var ms = Math.round((v - 25569) * 86400000);
        var d = new Date(ms);
        if (!isNaN(d.getTime())) return fmtISODate(d);
      }
      return String(v);
    }
    var s = String(v).trim();
    if (!s) return '';
    s = s.replace(/\s*\(.*?\)\s*/g, ' ').trim();
    var m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
    if (m) return m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = s.match(/^(\d{2})[./-](\d{1,2})[./-](\d{1,2})$/);
    if (m) return '20' + m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
    m = s.match(/^(\d{1,2})[./-](\d{1,2})$/);
    if (m) return pad2(Number(m[1])) + '-' + pad2(Number(m[2]));
    return s.slice(0, 24);
  }

  function cellText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') {
      if (!isFinite(v)) return '';
      return Number.isInteger(v) ? v.toFixed(0) : String(v);
    }
    return String(v).replace(/\s+/g, ' ').trim();
  }

  /* ---------------- CSV / 인코딩 ---------------- */
  function decodeBytes(buffer) {
    var bytes = new Uint8Array(buffer);
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), enc: 'UTF-8' };
    }
    var utf8 = null;
    try {
      utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) { utf8 = null; }
    if (utf8 !== null) return { text: utf8, enc: 'UTF-8' };
    try {
      return { text: new TextDecoder('euc-kr').decode(bytes), enc: 'EUC-KR' };
    } catch (e2) {
      return { text: new TextDecoder('utf-8').decode(bytes), enc: 'UTF-8' };
    }
  }

  function detectDelimiter(text) {
    var line = text.split(/\r?\n/).find(function (l) { return l.trim() !== ''; }) || '';
    var counts = { ',': 0, '\t': 0, ';': 0 };
    var q = false;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (c === '"') { q = !q; continue; }
      if (!q && counts.hasOwnProperty(c)) counts[c] += 1;
    }
    var best = ',', max = 0;
    Object.keys(counts).forEach(function (k) { if (counts[k] > max) { max = counts[k]; best = k; } });
    return max > 0 ? best : ',';
  }

  function parseCSV(text, delim) {
    var rows = [], row = [], cell = '', inQuotes = false;
    var d = delim || detectDelimiter(text);
    for (var i = 0; i < text.length; i++) {
      var c = text.charAt(i);
      if (inQuotes) {
        if (c === '"') {
          if (text.charAt(i + 1) === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += c;
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === d) {
        row.push(cell); cell = '';
      } else if (c === '\n') {
        row.push(cell); rows.push(row); row = []; cell = '';
      } else if (c === '\r') {
        if (text.charAt(i + 1) !== '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      } else {
        cell += c;
      }
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /* ---------------- 헤더 / 컬럼 매핑 ---------------- */
  function normHeader(s) {
    return String(s === null || s === undefined ? '' : s)
      .toLowerCase()
      .replace(/[\s()\[\]{}·・_.\-/\\)'"]/g, '');
  }
  function matchField(header) {
    var h = normHeader(header);
    if (!h) return null;
    for (var i = 0; i < FIELD_PRIORITY.length; i++) {
      var field = FIELD_PRIORITY[i];
      var kws = KEYWORDS[field];
      for (var k = 0; k < kws.length; k++) {
        if (h.indexOf(normHeader(kws[k])) !== -1) return field;
      }
    }
    return null;
  }
  function mapHeaders(row) {
    var m = {};
    (row || []).forEach(function (cell, idx) {
      var field = matchField(cell);
      if (field && m[field] === undefined) m[field] = idx;
    });
    return m;
  }
  function detectHeader(aoa) {
    var best = { headerIndex: 0, mapping: {}, score: 0, found: false };
    var limit = Math.min(aoa.length, 25);
    for (var i = 0; i < limit; i++) {
      var row = aoa[i] || [];
      var cells = row.map(cellText).filter(function (t) { return t !== ''; });
      if (cells.length < 3) continue;
      // 데이터 행은 숫자가 많습니다. 숫자가 섞인 행은 헤더 후보에서 뺍니다.
      var numeric = cells.filter(function (t) { return parseNum(t) !== null; }).length;
      if (numeric >= 2 || numeric / cells.length > 0.34) continue;
      var mapping = mapHeaders(row);
      var score = Object.keys(mapping).length;
      if (score >= 2 && score > best.score) {
        best = { headerIndex: i, mapping: mapping, score: score, found: true };
      }
    }
    if (!best.found) {
      // 헤더를 못 찾으면 첫 줄을 헤더로 보고, 매핑 확인을 요청합니다.
      var m0 = mapHeaders(aoa[0] || []);
      return { headerIndex: 0, mapping: m0, score: Object.keys(m0).length, found: false };
    }
    return best;
  }
  function detectPlatform(filename, headers) {
    var s = String(filename || '').toLowerCase();
    var rules = [
      [/스마트스토어|스마트스토아|네이버|naver|smartstore/, '스마트스토어'],
      [/쿠팡|coupang/, '쿠팡'],
      [/배달의민족|배민|baemin|배달/, '배달의민족'],
      [/지마켓|gmarket|esm/, '지마켓'],
      [/11번가|11st/, '11번가'],
      [/토스|toss/, '토스쇼핑'],
      [/에이블리|ably/, '에이블리'],
      [/카카오|톡딜|선물하기/, '기타']
    ];
    for (var i = 0; i < rules.length; i++) {
      if (rules[i][0].test(s)) return rules[i][1];
    }
    var h = (headers || []).join(' ');
    if (/정산예정금액|주문id|판매수수료/i.test(h)) return '쿠팡';
    if (/메뉴명|중개수수료/.test(h)) return '배달의민족';
    if (/판매금액|정산금액/.test(h)) return '스마트스토어';
    return '기타';
  }

  /* ---------------- 파일 읽기 ---------------- */
  function readAnyFile(file) {
    return Promise.resolve().then(function () {
      var name = file.name || 'file';
      var ext = (name.split('.').pop() || '').toLowerCase();
      var isSheet = ['xlsx', 'xls', 'xlsm', 'xlsb'].indexOf(ext) !== -1;
      if (isSheet) {
        if (typeof XLSX === 'undefined') {
          throw new Error('엑셀 파일을 읽으려면 인터넷 연결이 필요합니다. CSV로 저장해 올려 주세요.');
        }
        return file.arrayBuffer().then(function (ab) {
          var wb = XLSX.read(new Uint8Array(ab), { type: 'array' });
          if (!wb.SheetNames || !wb.SheetNames.length) throw new Error('시트가 없는 파일입니다');
          var best = null;
          wb.SheetNames.forEach(function (sn) {
            var aoa = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '', blankrows: false });
            if (!best || aoa.length > best.aoa.length) best = { aoa: aoa, sheet: sn };
          });
          return { aoa: best.aoa, meta: (best.sheet || 'Sheet1') + ' 시트 · XLSX' };
        });
      }
      return file.arrayBuffer().then(function (ab) {
        var dec = decodeBytes(ab);
        return { aoa: parseCSV(dec.text), meta: dec.enc + ' · CSV' };
      });
    });
  }

  function buildFile(file, parsed) {
    var aoa = (parsed.aoa || []).filter(function (r) {
      return Array.isArray(r) && r.some(function (c) { return cellText(c) !== ''; });
    });
    if (!aoa.length) throw new Error('내용이 비어 있습니다');

    var det = detectHeader(aoa);
    var headerRow = aoa[det.headerIndex] || [];
    var headers = headerRow.map(function (h, i) { return cellText(h) || '열 ' + (i + 1); });
    var mapping = det.mapping;
    var critical = mapping.date !== undefined && mapping.product !== undefined &&
      (mapping.revenue !== undefined || mapping.payout !== undefined);
    var f = {
      id: 'f' + (++fileSeq),
      name: file.name || '정산파일',
      size: file.size || 0,
      platform: detectPlatform(file.name || '', headers),
      meta: parsed.meta || '',
      aoa: aoa,
      headerIndex: det.headerIndex,
      headers: headers,
      mapping: mapping,
      needsMapping: !critical || det.score < 3,
      rows: []
    };
    f.rows = normalizeFile(f);
    return f;
  }

  function isSummaryRow(text) {
    var s = String(text || '').replace(/\s+/g, '');
    return /^(합계|총계|소계|계|total|grandtotal|subtotal)(\(|:|$)/i.test(s) ||
      /^(합계|총계|소계)$/.test(s);
  }

  function normalizeFile(f) {
    var out = [];
    var aoa = f.aoa, m = f.mapping, hi = f.headerIndex;
    function get(row, field) { return m[field] !== undefined ? row[m[field]] : undefined; }

    for (var i = hi + 1; i < aoa.length; i++) {
      var row = aoa[i] || [];
      var nonEmpty = row.filter(function (c) { return cellText(c) !== ''; }).length;
      if (nonEmpty < 2) continue;
      var firstText = '';
      for (var k = 0; k < row.length; k++) {
        var t = cellText(row[k]);
        if (t !== '') { firstText = t; break; }
      }
      if (isSummaryRow(firstText)) continue;

      var revenue = parseNum(get(row, 'revenue'));
      var fee = parseNum(get(row, 'fee'));
      var payout = parseNum(get(row, 'payout'));
      if (revenue === null && fee === null && payout === null) continue;

      var rev = revenue, pay = payout;
      if (rev === null && pay !== null && fee !== null) rev = pay + fee;
      if (pay === null && rev !== null) pay = rev - (fee || 0);
      if (rev === null && pay === null) continue;
      if (fee === null && rev !== null && pay !== null) fee = rev - pay;

      out.push({
        id: f.id + '-' + out.length,
        fileId: f.id,
        fileName: f.name,
        platform: f.platform,
        date: normDate(get(row, 'date')),
        orderNo: cellText(get(row, 'orderNo')),
        product: cellText(get(row, 'product')) || '(상품명 없음)',
        revenue: rev || 0,
        fee: fee || 0,
        payout: pay || 0
      });
    }

    // 수수료가 음수로 적힌 파일은 부호를 통일합니다.
    var fees = out.map(function (r) { return r.fee; }).filter(function (v) { return v !== 0; });
    if (fees.length) {
      var sorted = fees.slice().sort(function (a, b) { return a - b; });
      var median = sorted[Math.floor(sorted.length / 2)];
      if (median < 0) out.forEach(function (r) { r.fee = -r.fee; });
    }
    return out;
  }

  /* ---------------- 파일 처리 플로우 ---------------- */
  function handleFiles(list, opts) {
    opts = opts || {};
    var arr = Array.prototype.slice.call(list || []);
    if (!arr.length || state.busy) return Promise.resolve();

    if (!opts.sample && !canMerge()) {
      updateQuotaUI();
      openProModal();
      toast('이번 달 무료 ' + CONFIG.freeLimit + '회를 모두 사용했어요. Pro는 무제한입니다.', 4200);
      return Promise.resolve();
    }

    var errors = [];
    state.busy = true;
    setButtonsBusy(true, opts.sample ? '샘플 불러오는 중' : '파일 읽는 중');

    if (!opts.append) state.files = [];
    if (!opts.sample) state.quotaPending = true;

    var chain = Promise.resolve();
    arr.forEach(function (file) {
      chain = chain.then(function () {
        return readAnyFile(file).then(function (parsed) {
          var f = buildFile(file, parsed);
          state.files.push(f);
          if (state.files.length > CONFIG.maxFiles) state.files.shift();
        })['catch'](function (err) {
          errors.push((file.name || '파일') + ': ' + (err && err.message ? err.message : '읽는 중 오류'));
        });
      });
    });

    return chain.then(function () {
      state.busy = false;
      setButtonsBusy(false);

      if (!state.files.length) {
        renderFiles();
        if (errors.length) toast(errors[0], 5200);
        return;
      }
      mergeAll({ source: opts.sample ? 'sample' : 'files' });

      if (errors.length) {
        toast(errors[0] + (state.rows.length ? ' · 나머지 파일은 통합했어요.' : ''), 5600);
      }

      var incomplete = state.files.filter(function (f) { return f.needsMapping; });
      if (incomplete.length) {
        toast('열 이름을 자동으로 다 찾지 못한 파일이 있어요. 매핑을 확인해 주세요.', 4600);
        openMappingModal(incomplete[0].id);
      }
    });
  }

  function setButtonsBusy(on, label) {
    var ids = ['pickBtn', 'sampleBtn', 'addFilesBtn'];
    ids.forEach(function (id) {
      var b = el(id);
      if (!b) return;
      b.disabled = on;
      if (id === 'sampleBtn') {
        if (on && label) {
          b.dataset.orig = b.dataset.orig || b.innerHTML;
          b.innerHTML = '<span class="spinner"></span>' + label + '…';
        } else if (b.dataset.orig) {
          b.innerHTML = b.dataset.orig;
          delete b.dataset.orig;
        }
      }
    });
    el('dropzone').classList.toggle('is-drag', false);
  }

  function mergeAll(opts) {
    opts = opts || {};
    var rows = [];
    state.files.forEach(function (f) {
      if (!f.rows || !f.rows.length) f.rows = normalizeFile(f);
      rows = rows.concat(f.rows);
    });
    state.rows = rows;
    state.page = 1;

    if (!rows.length) {
      renderFiles();
      if (state.files.length) toast('정산 내역을 찾지 못했어요. 컬럼 매핑을 확인해 주세요.', 4600);
      return;
    }

    if (rows.length && state.quotaPending) {
      state.quotaPending = false;
      var u = consumeQuota();
      if (!state.pro && u.count >= CONFIG.freeLimit) {
        toast('이번 달 무료 ' + CONFIG.freeLimit + '회를 모두 사용했어요. Pro는 무제한입니다.', 4800);
      }
    }

    renderFiles();
    renderResults();
    updateQuotaUI();

    if (opts.scroll !== false) scrollToResults();
    if (opts.source === 'files' || opts.source === 'sample') {
      var label = opts.source === 'sample' ? '샘플 체험' : '';
      toast((label ? label + ' · ' : '') + state.files.length + '개 파일, ' + nf.format(rows.length) + '건을 통합했어요.', 3600);
    }
  }

  function scrollToResults() {
    requestAnimationFrame(function () {
      var r = el('results');
      if (!r || r.hidden) return;
      var y = r.getBoundingClientRect().top + window.pageYOffset - 62;
      window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
    });
  }

  function resetAll() {
    state.files = [];
    state.rows = [];
    state.page = 1;
    state.quotaPending = false;
    state.filter = { q: '', platform: 'all' };
    el('searchInput').value = '';
    el('results').hidden = true;
    renderFiles();
    el('fileInput').value = '';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function loadSample() {
    var samples = window.SM_SAMPLE_FILES || [];
    if (!samples.length) { toast('샘플 데이터를 불러오지 못했어요.'); return; }
    state.quotaPending = false;
    var files = samples.map(function (s) {
      return new File([s.text], s.name, { type: 'text/csv' });
    });
    handleFiles(files, { sample: true });
  }

  /* ---------------- 렌더링: 파일 ---------------- */
  function platformOptions(selected) {
    return PLATFORMS.map(function (p) {
      return '<option value="' + esc(p) + '"' + (p === selected ? ' selected' : '') + '>' + esc(p) + '</option>';
    }).join('');
  }

  function renderFiles() {
    var panel = el('filePanel');
    var dz = el('dropzone');
    if (!state.files.length) {
      panel.hidden = true;
      dz.hidden = false;
      return;
    }
    dz.hidden = true;
    panel.hidden = false;

    el('fileSummary').textContent = '파일 ' + state.files.length + '개';
    el('fileMeta').textContent = state.rows.length
      ? '· ' + nf.format(state.rows.length) + '건 통합됨'
      : '· 통합할 내역 없음';

    el('fileChips').innerHTML = state.files.map(function (f) {
      return '<li class="file-chip">' +
        '<select class="badge-select" data-p="' + esc(f.platform) + '" data-file-platform="' + f.id + '" aria-label="플랫폼 변경">' +
        platformOptions(f.platform) + '</select>' +
        '<span class="fc-name">' + esc(f.name) + '</span>' +
        (f.needsMapping ? '<span class="fc-warn">매핑 확인</span>' : '') +
        '<span class="fc-meta">' + nf.format(f.rows.length) + '건 · ' + esc(f.meta) + '</span>' +
        '<span class="fc-tools">' +
        '<button class="link-btn" type="button" data-map="' + f.id + '">컬럼 매핑</button>' +
        '<button class="link-btn danger" type="button" data-remove="' + f.id + '">삭제</button>' +
        '</span>' +
        '</li>';
    }).join('');
  }

  /* ---------------- 렌더링: 결과 ---------------- */
  function totalsOf(rows) {
    var t = { revenue: 0, fee: 0, payout: 0, count: 0, refunds: 0 };
    rows.forEach(function (r) {
      t.revenue += r.revenue || 0;
      t.fee += r.fee || 0;
      t.payout += r.payout || 0;
      if ((r.payout || 0) < 0) t.refunds += 1;
      t.count += 1;
    });
    t.feeRate = t.revenue ? (t.fee / t.revenue) * 100 : 0;
    return t;
  }

  function byPlatform(rows) {
    var map = {};
    rows.forEach(function (r) {
      var p = r.platform || '기타';
      if (!map[p]) map[p] = { platform: p, revenue: 0, fee: 0, payout: 0, count: 0 };
      map[p].revenue += r.revenue || 0;
      map[p].fee += r.fee || 0;
      map[p].payout += r.payout || 0;
      map[p].count += 1;
    });
    return Object.keys(map).map(function (k) {
      var o = map[k];
      o.feeRate = o.revenue ? (o.fee / o.revenue) * 100 : 0;
      return o;
    }).sort(function (a, b) { return b.revenue - a.revenue; });
  }

  function periodOf(rows) {
    var dates = rows.map(function (r) { return r.date; })
      .filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d); })
      .sort();
    return { start: dates[0] || '', end: dates[dates.length - 1] || '' };
  }

  function renderResults() {
    var rows = state.rows;
    var t = totalsOf(rows);
    var period = periodOf(rows);
    var by = byPlatform(rows);

    el('results').hidden = false;

    el('periodText').textContent =
      (period.start ? period.start + ' ~ ' + period.end + ' · ' : '') +
      nf.format(t.count) + '건 · 파일 ' + state.files.length + '개';

    el('kpiRevenue').textContent = won(t.revenue);
    el('kpiRevenueSub').textContent = by.length + '개 플랫폼 합계';
    el('kpiFee').textContent = won(t.fee);
    el('kpiFeeRate').textContent = pct(t.feeRate);
    el('kpiPayout').textContent = won(t.payout);
    el('kpiCount').textContent = nf.format(t.count) + '건';
    el('kpiCountSub').textContent = t.refunds ? '환불·취소 ' + t.refunds + '건 포함' : '환불·취소 조정 포함';

    // 플랫폼별
    var maxRev = by.reduce(function (mx, p) { return Math.max(mx, Math.abs(p.revenue)); }, 1);
    var html = by.map(function (p) {
      var color = PLATFORM_COLOR[p.platform] || PLATFORM_COLOR['기타'];
      var w = Math.max(2, (Math.abs(p.revenue) / maxRev) * 100);
      return '<div class="bd-row">' +
        '<div class="bd-top">' +
        '<span class="badge" data-p="' + esc(p.platform) + '">' + esc(p.platform) + '</span>' +
        '<span class="bd-count">' + nf.format(p.count) + '건</span>' +
        '<span class="bd-amount">' + won(p.revenue) + '</span>' +
        '</div>' +
        '<div class="bd-bar"><i style="width:' + w.toFixed(1) + '%;background:' + color + '"></i></div>' +
        '<div class="bd-sub">수수료 ' + won(p.fee) + ' (' + pct(p.feeRate) + ') · 정산 ' + won(p.payout) + '</div>' +
        '</div>';
    }).join('');
    html += '<div class="bd-total"><span>' + by.length + '개 플랫폼 합계</span><b>순정산 ' + won(t.payout) + '</b></div>';
    el('breakdown').innerHTML = html;

    // 필터 옵션
    var pf = el('platformFilter');
    var current = state.filter.platform;
    var opts = '<option value="all">전체 플랫폼</option>' + by.map(function (p) {
      return '<option value="' + esc(p.platform) + '">' + esc(p.platform) + ' (' + p.count + ')</option>';
    }).join('');
    pf.innerHTML = opts;
    var exists = current === 'all' || by.some(function (p) { return p.platform === current; });
    state.filter.platform = exists ? current : 'all';
    pf.value = state.filter.platform;

    renderTable();
  }

  function filteredRows() {
    var q = state.filter.q.trim().toLowerCase();
    var pf = state.filter.platform;
    return state.rows.filter(function (r) {
      if (pf !== 'all' && r.platform !== pf) return false;
      if (!q) return true;
      return (r.product + ' ' + r.orderNo + ' ' + r.date + ' ' + r.platform).toLowerCase().indexOf(q) !== -1;
    });
  }

  function sortRows(rows) {
    var key = state.sort.key, mul = state.sort.dir === 'asc' ? 1 : -1;
    return rows.slice().sort(function (a, b) {
      var av = a[key], bv = b[key];
      if (typeof av === 'number' || typeof bv === 'number') {
        return ((av || 0) - (bv || 0)) * mul;
      }
      return String(av || '').localeCompare(String(bv || ''), 'ko') * mul;
    });
  }

  function renderTable() {
    var rows = sortRows(filteredRows());
    var total = rows.length;
    var pages = Math.max(1, Math.ceil(total / CONFIG.pageSize));
    if (state.page > pages) state.page = pages;
    var start = (state.page - 1) * CONFIG.pageSize;
    var pageRows = rows.slice(start, start + CONFIG.pageSize);

    el('tableCount').textContent = nf.format(total) + '건' + (total !== state.rows.length ? ' / 전체 ' + nf.format(state.rows.length) + '건' : '');
    el('pageInfo').textContent = total
      ? nf.format(start + 1) + '–' + nf.format(start + pageRows.length) + ' / ' + nf.format(total)
      : '0건';
    el('prevPage').disabled = state.page <= 1;
    el('nextPage').disabled = state.page >= pages;

    if (!pageRows.length) {
      el('tableBody').innerHTML = '<tr><td colspan="7"><div class="table-empty">조건에 맞는 정산 내역이 없습니다.</div></td></tr>';
      el('mobileList').innerHTML = '<li class="ml-empty">조건에 맞는 정산 내역이 없습니다.</li>';
      return;
    }

    el('tableBody').innerHTML = pageRows.map(function (r) {
      return '<tr>' +
        '<td class="date">' + esc(r.date || '–') + '</td>' +
        '<td class="pf"><span class="badge" data-p="' + esc(r.platform) + '">' + esc(r.platform) + '</span></td>' +
        '<td class="order">' + esc(r.orderNo || '–') + '</td>' +
        '<td class="product" title="' + esc(r.product) + '">' + esc(r.product) + '</td>' +
        '<td class="num">' + num(r.revenue) + '</td>' +
        '<td class="num' + (r.fee < 0 ? ' neg' : '') + '">' + num(r.fee) + '</td>' +
        '<td class="num' + (r.payout < 0 ? ' neg' : '') + '">' + num(r.payout) + '</td>' +
        '</tr>';
    }).join('');

    el('mobileList').innerHTML = pageRows.map(function (r) {
      return '<li class="ml-row">' +
        '<div class="ml-top">' +
        '<span class="badge" data-p="' + esc(r.platform) + '">' + esc(r.platform) + '</span>' +
        '<span class="ml-date">' + esc(r.date || '날짜 없음') + '</span>' +
        '<span class="ml-payout' + (r.payout < 0 ? ' neg' : '') + '">' + won(r.payout) + '</span>' +
        '</div>' +
        '<div class="ml-product">' + esc(r.product) + '</div>' +
        '<div class="ml-meta">매출 ' + num(r.revenue) + ' · 수수료 ' + num(r.fee) +
        (r.orderNo ? ' · ' + esc(r.orderNo) : '') + '</div>' +
        '</li>';
    }).join('');

    // 정렬 표시
    Array.prototype.forEach.call(document.querySelectorAll('.data-table th[data-sort]'), function (th) {
      th.classList.remove('sort-asc', 'sort-desc');
      if (th.getAttribute('data-sort') === state.sort.key) {
        th.classList.add(state.sort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
        th.setAttribute('aria-sort', state.sort.dir === 'asc' ? 'ascending' : 'descending');
      } else {
        th.removeAttribute('aria-sort');
      }
    });
  }

  /* ---------------- 내보내기 ---------------- */
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    var s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 2000);
  }

  function exportCSV() {
    if (!state.rows.length) return;
    var rows = sortRows(state.rows);
    var lines = [['정산일', '플랫폼', '주문/정산번호', '상품명', '매출액', '수수료', '정산금액']];
    rows.forEach(function (r) {
      lines.push([r.date, r.platform, r.orderNo, r.product, Math.round(r.revenue), Math.round(r.fee), Math.round(r.payout)]);
    });
    var csv = '\ufeff' + lines.map(function (l) { return l.map(csvCell).join(','); }).join('\r\n') + '\r\n';
    var period = periodOf(state.rows);
    var name = '정산모아_통합내역_' + (period.start || todayTag()) + (period.end ? '_' + period.end : '') + '.csv';
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), name);
    toast('통합 CSV를 저장했어요. 한글 엑셀에서 바로 열립니다.');
  }

  function exportXLSX() {
    if (!state.rows.length) return;
    if (typeof XLSX === 'undefined') {
      toast('인터넷 연결이 없어 엑셀 파일을 만들 수 없어요. CSV로 저장합니다.', 4200);
      exportCSV();
      return;
    }
    var t = totalsOf(state.rows), by = byPlatform(state.rows), period = periodOf(state.rows);
    var wb = XLSX.utils.book_new();

    var s = [];
    s.push(['정산모아 통합 정산 요약']);
    s.push(['출력일', nowText()]);
    s.push(['정산 기간', period.start ? period.start + ' ~ ' + period.end : '기간 미상']);
    s.push(['플랫폼', by.length + '개', '정산 건수', nf.format(t.count) + '건']);
    s.push([]);
    s.push(['플랫폼', '매출액(원)', '수수료(원)', '수수료율', '정산금액(원)', '건수']);
    by.forEach(function (p) { s.push([p.platform, p.revenue, p.fee, p.feeRate / 100, p.payout, p.count]); });
    s.push(['합계', t.revenue, t.fee, t.feeRate / 100, t.payout, t.count]);
    s.push([]);
    s.push(['※ 정산금액은 각 플랫폼 정산서에 적힌 금액이며, 없는 경우 매출액 − 수수료로 계산했습니다.']);
    s.push(['※ 수수료율 = 수수료 ÷ 매출액. 환불·취소 조정은 음수로 합산했습니다.']);

    var ws = XLSX.utils.aoa_to_sheet(s);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
    ws['!cols'] = [{ wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 10 }, { wch: 17 }, { wch: 8 }];
    for (var R = 5; R < 6 + by.length + 1; R++) {
      [1, 2, 4].forEach(function (C) {
        var c = ws[XLSX.utils.encode_cell({ r: R, c: C })];
        if (c && typeof c.v === 'number') c.z = '#,##0';
      });
      var rc = ws[XLSX.utils.encode_cell({ r: R, c: 3 })];
      if (rc && typeof rc.v === 'number') rc.z = '0.0%';
    }
    XLSX.utils.book_append_sheet(wb, ws, '요약');

    var detail = [['정산일', '플랫폼', '주문/정산번호', '상품명', '매출액(원)', '수수료(원)', '정산금액(원)']];
    sortRows(state.rows).forEach(function (r) {
      detail.push([r.date || '', r.platform, r.orderNo || '', r.product || '',
        Math.round(r.revenue), Math.round(r.fee), Math.round(r.payout)]);
    });
    var ws2 = XLSX.utils.aoa_to_sheet(detail);
    ws2['!cols'] = [{ wch: 12 }, { wch: 13 }, { wch: 22 }, { wch: 40 }, { wch: 14 }, { wch: 13 }, { wch: 15 }];
    ws2['!autofilter'] = { ref: 'A1:G' + detail.length };
    for (var r2 = 1; r2 < detail.length; r2++) {
      [4, 5, 6].forEach(function (C) {
        var c = ws2[XLSX.utils.encode_cell({ r: r2, c: C })];
        if (c && typeof c.v === 'number') c.z = '#,##0';
      });
    }
    XLSX.utils.book_append_sheet(wb, ws2, '정산내역');

    var fname = '정산모아_통합정산_' + (period.start ? period.start.replace(/-/g, '') : todayTag()) +
      (period.end ? '-' + period.end.replace(/-/g, '') : '') + '.xlsx';
    XLSX.writeFile(wb, fname, { compression: true });
    toast('세무사 제출용 통합 엑셀을 저장했어요.');
  }

  function buildPrintReport() {
    var rows = state.rows;
    var t = totalsOf(rows), by = byPlatform(rows), period = periodOf(rows);
    var sorted = rows.slice().sort(function (a, b) {
      return String(a.date).localeCompare(String(b.date)) || String(a.platform).localeCompare(String(b.platform), 'ko');
    });
    var limit = Math.min(sorted.length, CONFIG.printRowLimit);
    var shown = sorted.slice(0, limit);

    var detailHtml = shown.map(function (r) {
      return '<tr>' +
        '<td>' + esc(r.date || '–') + '</td>' +
        '<td>' + esc(r.platform) + '</td>' +
        '<td>' + esc(r.orderNo || '–') + '</td>' +
        '<td>' + esc(r.product) + '</td>' +
        '<td class="n">' + num(r.revenue) + '</td>' +
        '<td class="n">' + num(r.fee) + '</td>' +
        '<td class="n">' + num(r.payout) + '</td>' +
        '</tr>';
    }).join('');

    var platformHtml = by.map(function (p) {
      return '<tr><td>' + esc(p.platform) + '</td><td class="n">' + nf.format(p.count) + '</td>' +
        '<td class="n">' + num(p.revenue) + '</td><td class="n">' + num(p.fee) + '</td>' +
        '<td class="n">' + pct(p.feeRate) + '</td><td class="n">' + num(p.payout) + '</td></tr>';
    }).join('');

    var fileNames = state.files.length > 2
      ? state.files.slice(0, 2).map(function (f) { return f.name; }).join(', ') + ' 외 ' + (state.files.length - 2) + '개'
      : state.files.map(function (f) { return f.name; }).join(', ');

    el('printRoot').innerHTML =
      '<div class="pr-head">' +
      '<div class="pr-brand">정산모아<small>SETTLEMENTMERGE · 다채널 정산 통합 리포트</small></div>' +
      '<div class="pr-meta">출력일 ' + esc(nowText()) + '<br>정산 기간 ' + esc(period.start ? period.start + ' ~ ' + period.end : '기간 미상') +
      '<br>원본 ' + esc(fileNames) + '</div>' +
      '</div>' +
      '<h2 class="pr-title">통합 정산 요약</h2>' +
      '<p class="pr-sub">' + by.length + '개 플랫폼 · ' + nf.format(t.count) + '건 · 정산금액은 각 플랫폼 정산서 기준(또는 매출액 − 수수료)</p>' +
      '<div class="pr-kpi">' +
      '<div><span>총 매출액</span><strong>' + num(t.revenue) + '원</strong></div>' +
      '<div><span>총 수수료 (' + pct(t.feeRate) + ')</span><strong>' + num(t.fee) + '원</strong></div>' +
      '<div><span>순정산예정액</span><strong>' + num(t.payout) + '원</strong></div>' +
      '<div><span>정산 건수</span><strong>' + nf.format(t.count) + '건</strong></div>' +
      '</div>' +
      '<h4 class="pr-h">플랫폼별 요약</h4>' +
      '<table class="pr-table"><thead><tr><th>플랫폼</th><th>건수</th><th>매출액</th><th>수수료</th><th>수수료율</th><th>정산금액</th></tr></thead>' +
      '<tbody>' + platformHtml +
      '<tr class="pr-total"><td>합계</td><td class="n">' + nf.format(t.count) + '</td><td class="n">' + num(t.revenue) + '</td>' +
      '<td class="n">' + num(t.fee) + '</td><td class="n">' + pct(t.feeRate) + '</td><td class="n">' + num(t.payout) + '</td></tr>' +
      '</tbody></table>' +
      '<h4 class="pr-h">정산 상세 내역 (' + nf.format(limit) + '건' + (limit < sorted.length ? ' / 전체 ' + nf.format(sorted.length) + '건 중' : '') + ')</h4>' +
      '<table class="pr-table pr-detail"><thead><tr><th>정산일</th><th>플랫폼</th><th>주문/정산번호</th><th>상품명</th><th>매출액</th><th>수수료</th><th>정산금액</th></tr></thead>' +
      '<tbody>' + detailHtml +
      (limit === sorted.length
        ? '<tr class="pr-total"><td>합계</td><td>' + nf.format(t.count) + '건</td><td></td><td></td><td class="n">' +
          num(t.revenue) + '</td><td class="n">' + num(t.fee) + '</td><td class="n">' + num(t.payout) + '</td></tr>'
        : '') +
      '</tbody></table>' +
      '<div class="pr-foot">본 리포트는 정산모아에서 원본 정산 파일을 브라우저에서만 처리해 만든 결과입니다. ' +
      '정산금액은 플랫폼 정산서 기준이며, 세무 신고 전 원본과 대조해 확인해 주세요.' +
      (limit < sorted.length ? ' 상세 내역은 ' + nf.format(CONFIG.printRowLimit) + '건까지만 표시했습니다.' : '') + '</div>';
  }

  function printReport() {
    if (!state.rows.length) return;
    buildPrintReport();
    var period = periodOf(state.rows);
    var prev = document.title;
    document.title = '정산모아_통합정산요약_' + (period.start || todayTag());
    window.print();
    setTimeout(function () { document.title = prev || BASE_TITLE; }, 1500);
  }

  /* ---------------- 모달 ---------------- */
  function openModal(name) {
    var m = el(name + 'Modal');
    if (!m) return;
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    var focusable = m.querySelector('.btn-primary, .modal-x');
    if (focusable) setTimeout(function () { focusable.focus(); }, 30);
  }
  function closeModal(name) {
    var m = el(name + 'Modal');
    if (!m) return;
    m.hidden = true;
    document.body.style.overflow = '';
  }
  function closeAllModals() {
    closeModal('pro');
    closeModal('mapping');
  }

  function openProModal() {
    var u = getUsage();
    var box = el('usageBox');
    if (state.pro) {
      box.innerHTML = '<span>✅ <b>Pro 플랜</b> 사용 중 (데모) · 통합 횟수 무제한</span>';
    } else {
      var w = Math.min(100, (u.count / CONFIG.freeLimit) * 100);
      box.innerHTML = '<span>이번 달 무료 통합 <b>' + u.count + '/' + CONFIG.freeLimit + '건</b> 사용</span>' +
        '<div class="usage-bar"><i style="width:' + w + '%"></i></div>';
    }
    el('payNote').hidden = true;
    openModal('pro');
  }

  function openMappingModal(fileId) {
    var target = state.files.find(function (f) { return f.id === fileId; }) || state.files[0];
    if (!target) return;
    state.mappingFileId = target.id;

    var body = state.files.map(function (f) {
      var assignedCols = {};
      Object.keys(f.mapping).forEach(function (field) { assignedCols[f.mapping[field]] = field; });
      var rows = f.headers.map(function (h, i) {
        var sample = [];
        for (var r = f.headerIndex + 1; r < Math.min(f.aoa.length, f.headerIndex + 8) && sample.length < 2; r++) {
          var v = cellText((f.aoa[r] || [])[i]);
          if (v && v !== String(h)) sample.push(v);
        }
        var sel = '<select data-mcol="' + f.id + ':' + i + '">' +
          '<option value="">— 사용 안 함 —</option>' +
          FIELDS.map(function (field) {
            return '<option value="' + field + '"' + (assignedCols[i] === field ? ' selected' : '') + '>' +
              FIELD_LABEL[field] + '</option>';
          }).join('') + '</select>';
        return '<tr><td class="h-name">' + esc(h) + '</td>' +
          '<td class="h-sample">' + esc(sample.join(' · ')) + '</td>' +
          '<td>' + sel + '</td></tr>';
      }).join('');

      return '<div class="map-file">' +
        '<div class="map-file-head">' +
        '<span class="badge" data-p="' + esc(f.platform) + '">' + esc(f.platform) + '</span>' +
        '<strong>' + esc(f.name) + '</strong>' +
        '<span class="muted" style="font-size:11px;margin-left:auto">' + nf.format(f.rows.length) + '건 인식</span>' +
        '</div>' +
        '<table class="map-table"><thead><tr><th>원본 열</th><th>예시 값</th><th>항목 지정</th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table>' +
        '</div>';
    }).join('');

    el('mappingBody').innerHTML = body;
    openModal('mapping');
  }

  function saveMapping() {
    var selects = document.querySelectorAll('#mappingBody select[data-mcol]');
    var drafts = {};
    Array.prototype.forEach.call(selects, function (sel) {
      var parts = sel.getAttribute('data-mcol').split(':');
      var fid = parts[0], idx = Number(parts[1]);
      if (!drafts[fid]) drafts[fid] = {};
      var field = sel.value;
      if (field && drafts[fid][field] === undefined) drafts[fid][field] = idx;
    });
    var stillIncomplete = 0;
    Object.keys(drafts).forEach(function (fid) {
      var f = state.files.find(function (x) { return x.id === fid; });
      if (!f) return;
      f.mapping = drafts[fid];
      var ok = f.mapping.date !== undefined && f.mapping.product !== undefined &&
        (f.mapping.revenue !== undefined || f.mapping.payout !== undefined);
      f.needsMapping = !ok;
      if (!ok) stillIncomplete += 1;
      f.rows = normalizeFile(f);
      if (!f.rows.length) {
        var p = detectPlatform(f.name, f.headers);
        f.platform = p;
      }
    });
    closeModal('mapping');
    mergeAll({ source: 'edit' });
    if (stillIncomplete) toast('날짜·상품명·금액(매출 또는 정산) 열을 지정해야 합칠 수 있어요.', 4600);
  }

  /* ---------------- 이벤트 ---------------- */
  function bindEvents() {
    var pick = function (e) { e.stopPropagation(); el('fileInput').click(); };
    el('pickBtn').addEventListener('click', pick);
    el('addFilesBtn').addEventListener('click', pick);
    el('dropzone').addEventListener('click', function (e) {
      if (e.target.closest('button')) return;
      el('fileInput').click();
    });
    el('dropzone').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el('fileInput').click(); }
    });
    el('fileInput').addEventListener('change', function (e) {
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = '';
      handleFiles(files, { append: state.files.length > 0 });
    });
    el('sampleBtn').addEventListener('click', function (e) { e.stopPropagation(); loadSample(); });
    el('resetBtn').addEventListener('click', resetAll);

    // 파일 목록: 플랫폼 변경 / 매핑 / 삭제
    el('fileChips').addEventListener('change', function (e) {
      var sel = e.target.closest('select[data-file-platform]');
      if (!sel) return;
      var f = state.files.find(function (x) { return x.id === sel.getAttribute('data-file-platform'); });
      if (!f) return;
      f.platform = sel.value;
      sel.dataset.p = sel.value;
      mergeAll({ source: 'edit', scroll: false });
    });
    el('fileChips').addEventListener('click', function (e) {
      var mapBtn = e.target.closest('[data-map]');
      if (mapBtn) { openMappingModal(mapBtn.getAttribute('data-map')); return; }
      var delBtn = e.target.closest('[data-remove]');
      if (delBtn) {
        var id = delBtn.getAttribute('data-remove');
        state.files = state.files.filter(function (f) { return f.id !== id; });
        if (state.files.length) mergeAll({ source: 'edit', scroll: false });
        else resetAll();
      }
    });

    // 표 정렬
    Array.prototype.forEach.call(document.querySelectorAll('.data-table th[data-sort]'), function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-sort');
        if (state.sort.key === key) state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
        else { state.sort.key = key; state.sort.dir = key === 'date' ? 'desc' : 'asc'; }
        state.page = 1;
        renderTable();
      });
    });

    var searchTimer = null;
    el('searchInput').addEventListener('input', function (e) {
      clearTimeout(searchTimer);
      var v = e.target.value;
      searchTimer = setTimeout(function () {
        state.filter.q = v;
        state.page = 1;
        renderTable();
      }, 130);
    });
    el('platformFilter').addEventListener('change', function (e) {
      state.filter.platform = e.target.value;
      state.page = 1;
      renderTable();
    });
    el('prevPage').addEventListener('click', function () { if (state.page > 1) { state.page -= 1; renderTable(); } });
    el('nextPage').addEventListener('click', function () {
      var pages = Math.max(1, Math.ceil(filteredRows().length / CONFIG.pageSize));
      if (state.page < pages) { state.page += 1; renderTable(); }
    });

    // 내보내기
    ['xlsxBtn', 'xlsxBtnTop'].forEach(function (id) { el(id).addEventListener('click', exportXLSX); });
    ['csvBtn', 'csvBtnFoot'].forEach(function (id) { el(id).addEventListener('click', exportCSV); });
    ['printBtn', 'printBtnTop'].forEach(function (id) { el(id).addEventListener('click', printReport); });

    // 모달
    Array.prototype.forEach.call(document.querySelectorAll('[data-open-pro]'), function (b) {
      b.addEventListener('click', function () { openProModal(); });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
      b.addEventListener('click', function () { closeModal(b.getAttribute('data-close')); });
    });
    el('mappingSave').addEventListener('click', saveMapping);
    el('proPayBtn').addEventListener('click', function () {
      el('payNote').hidden = false;
      toast('결제 연동 전인 프로토타입입니다. 실제 결제는 이루어지지 않았어요.', 4000);
    });
    el('proDemoBtn').addEventListener('click', function () {
      state.pro = true;
      localSet(STORE_KEYS.pro, '1');
      updateQuotaUI();
      closeModal('pro');
      toast('Pro 데모가 켜졌어요. 이제 통합 횟수 제한 없이 쓸 수 있습니다.', 4200);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeAllModals();
    });

    // 드래그 앤 드롭 (페이지 어디에 놓아도)
    var dragDepth = 0;
    var hasFiles = function (e) {
      return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1;
    };
    window.addEventListener('dragenter', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      el('dropOverlay').hidden = false;
      el('dropzone').classList.add('is-drag');
    });
    window.addEventListener('dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', function (e) {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        el('dropOverlay').hidden = true;
        el('dropzone').classList.remove('is-drag');
      }
    });
    window.addEventListener('drop', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      el('dropOverlay').hidden = true;
      el('dropzone').classList.remove('is-drag');
      var files = Array.prototype.slice.call(e.dataTransfer.files || []);
      if (files.length) handleFiles(files, { append: state.files.length > 0 });
    });

    // 부드러운 앵커 이동
    Array.prototype.forEach.call(document.querySelectorAll('a[href^="#"]'), function (a) {
      a.addEventListener('click', function (e) {
        var id = a.getAttribute('href').slice(1);
        var target = document.getElementById(id);
        if (!target) return;
        e.preventDefault();
        var y = target.getBoundingClientRect().top + window.pageYOffset - 70;
        window.scrollTo({ top: y, behavior: 'smooth' });
      });
    });
  }

  /* ---------------- 시작 ---------------- */
  function init() {
    state.pro = localGet(STORE_KEYS.pro) === '1';
    updateQuotaUI();
    bindEvents();
    renderFiles();
    // 노후 브라우저 안내 (TextDecoder 미지원 등)
    if (typeof TextDecoder === 'undefined') {
      toast('브라우저를 최신 버전으로 업데이트하면 파일을 더 정확히 읽을 수 있어요.', 6000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 테스트·디버깅용 (읽기 전용 노출)
  window.__SM__ = {
    state: state,
    parseCSV: parseCSV,
    parseNum: parseNum,
    normDate: normDate,
    totals: function () { return totalsOf(state.rows); }
  };
})();
