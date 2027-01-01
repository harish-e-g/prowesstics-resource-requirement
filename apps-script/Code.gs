/**
 * Prowesstics resource requirement form: Google Sheet backend.
 *
 * Paste this whole file into the Sheet's Extensions > Apps Script editor,
 * set the three Script Properties (see SETUP.md) and deploy as a web app.
 * The form on GitHub Pages calls the web app URL. Answers are stored in this
 * Sheet; the access codes stay in Script Properties, never in the page.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CHUNK = 45000;            // stay under the 50,000 character cell limit
const STORE = 'Store';          // machine sheet: one row per record, JSON
const RESPONSES = 'Responses';  // readable sheet: one row per question and answer
const SUMMARY = 'Summary';      // readable sheet: one row per respondent

/* ---------- entry points ---------- */

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); }
  catch (err) { return out_({ error: 'Bad request', status: 400 }); }
  try { return out_(route_(req)); }
  catch (err) { return out_({ error: 'Server error: ' + err.message, status: 500 }); }
}

function doGet() {
  setup();
  return out_({ ok: true, service: 'prowesstics-resource-requirement',
    configured: !!pin_('ACCESS_PIN') && !!pin_('ADMIN_PIN') });
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  const r = String(req.route || '');
  const method = String(req.method || 'GET').toUpperCase();
  const q = req.query || {};
  if (r === 'auth') return auth_(req.body || {});
  const s = verify_(req.token);
  if (!s) return { error: 'Not signed in', status: 401 };
  if (r === 'data') return method === 'PUT' ? put_(s, q, req.body || {}) : get_(s, q);
  return { error: 'Not found', status: 404 };
}

/* ---------- auth ---------- */

function props_() { return PropertiesService.getScriptProperties(); }

/* The signing secret is made once, on first use, and kept in Script Properties. */
function secret_() {
  let s = props_().getProperty('TOKEN_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props_().setProperty('TOKEN_SECRET', s);
  }
  return s;
}

/* Access codes: Script Properties if set, otherwise the Settings tab of the Sheet
   (cell B1 = client access code, B2 = Prowesstics admin code). */
function pin_(name) {
  const fromProps = props_().getProperty(name);
  if (fromProps) return String(fromProps).trim();
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Settings');
  if (!sh) return '';
  const row = name === 'ACCESS_PIN' ? 1 : 2;
  return String(sh.getRange(row, 2).getValue() || '').trim();
}

/* Run once from the editor (or it runs on first deploy check) to create the Settings tab. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('Settings');
  if (!sh) {
    sh = ss.insertSheet('Settings');
    sh.getRange(1, 1, 3, 2).setValues([
      ['Client access code', ''],
      ['Prowesstics admin code', ''],
      ['Type two different 4 digit codes in column B. Keep this Sheet private.', '']
    ]);
    sh.setColumnWidth(1, 240);
  }
  secret_();
}

function b64_(str) { return Utilities.base64EncodeWebSafe(str, Utilities.Charset.UTF_8).replace(/=+$/, ''); }
function unb64_(str) {
  const pad = str + '==='.slice((str.length + 3) % 4);
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(pad)).getDataAsString('UTF-8');
}
function hmac_(body) {
  return Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(body, secret_())).replace(/=+$/, '');
}

function sign_(payload) {
  const body = b64_(JSON.stringify(payload));
  return body + '.' + hmac_(body);
}

function verify_(token) {
  if (!token || typeof token !== 'string' || token.indexOf('.') < 0) return null;
  const parts = token.split('.');
  if (hmac_(parts[0]) !== parts[1]) return null;
  try {
    const p = JSON.parse(unb64_(parts[0]));
    if (!p.exp || Date.now() > p.exp) return null;
    return p;
  } catch (err) { return null; }
}

function nameFromEmail_(email) {
  const local = String(email).split('@')[0] || '';
  return local.split(/[._-]+/).filter(String)
    .map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ') || email;
}

function auth_(body) {
  const email = String(body.email || '').trim().toLowerCase();
  const pin = String(body.pin || '').trim();
  if (!EMAIL_RE.test(email)) return { error: 'Enter a valid email address', status: 400 };

  const accessPin = pin_('ACCESS_PIN');
  const adminPin = pin_('ADMIN_PIN');
  if (adminPin && adminPin === accessPin) return { error: 'The two codes in Settings must differ', status: 500 };
  if (!accessPin) return { error: 'The form is not configured yet', status: 500 };

  let role = null;
  if (adminPin && pin === adminPin) role = 'prowesstics';
  else if (pin === accessPin) role = 'client';
  if (!role) return { error: 'That code is not recognised', status: 401 };

  const name = String(body.name || '').trim() || nameFromEmail_(email);
  const token = sign_({ email: email, role: role, name: name, exp: Date.now() + 30 * DAY_MS });
  return { token: token, email: email, role: role, name: name };
}

/* ---------- storage ---------- */

function sheet_(name, header) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (header) {
      sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  }
  return sh;
}

function store_() { return sheet_(STORE, ['Key', 'Updated', 'Data']); }

function findRow_(key) {
  const sh = store_();
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const keys = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < keys.length; i++) if (keys[i][0] === key) return i + 2;
  return 0;
}

function readKey_(key) {
  const row = findRow_(key);
  if (!row) return null;
  const sh = store_();
  const width = sh.getLastColumn();
  const cells = sh.getRange(row, 3, 1, Math.max(1, width - 2)).getValues()[0];
  try { return JSON.parse(cells.join('')); } catch (err) { return null; }
}

function writeKey_(key, obj) {
  const json = JSON.stringify(obj);
  const chunks = [];
  for (let i = 0; i < json.length; i += CHUNK) chunks.push(json.slice(i, i + CHUNK));
  const sh = store_();
  let row = findRow_(key);
  if (!row) row = sh.getLastRow() + 1;
  const width = Math.max(sh.getLastColumn(), chunks.length + 2);
  const values = [key, new Date()].concat(chunks);
  while (values.length < width) values.push('');
  sh.getRange(row, 1, 1, width).setValues([values]);
}

function allRecords_() {
  const sh = store_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const width = sh.getLastColumn();
  const rows = sh.getRange(2, 1, last - 1, width).getValues();
  const outRecs = [];
  rows.forEach(function (r) {
    if (String(r[0]).indexOf('rec/') !== 0) return;
    try { outRecs.push(JSON.parse(r.slice(2).join(''))); } catch (err) {}
  });
  return outRecs;
}

const recKey_ = function (email) { return 'rec/' + String(email).trim().toLowerCase(); };

function blank_(s) {
  return { email: s.email, name: s.name, answers: {}, rows: [],
    meta: { log: [], createdAt: new Date().toISOString() }, updatedAt: null };
}

/* ---------- data routes ---------- */

function get_(s, q) {
  const scope = q.scope || 'me';
  const admin = s.role === 'prowesstics';
  if (scope === 'shared') return readKey_('shared') || { recommendations: {}, notes: {} };
  if (scope === 'all') {
    if (!admin) return { error: 'Not permitted', status: 403 };
    const recs = allRecords_();
    recs.sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); });
    return { records: recs };
  }
  if (scope === 'one') {
    if (!admin) return { error: 'Not permitted', status: 403 };
    return readKey_(recKey_(q.email || '')) || { error: 'Not found', status: 404 };
  }
  return readKey_(recKey_(s.email)) || blank_(s);
}

function put_(s, q, body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if ((q.scope || '') === 'shared') {
      if (s.role !== 'prowesstics') return { error: 'Not permitted', status: 403 };
      const payload = { recommendations: body.recommendations || {}, notes: body.notes || {},
        updatedAt: new Date().toISOString() };
      writeKey_('shared', payload);
      return { ok: true, updatedAt: payload.updatedAt };
    }
    const target = (s.role === 'prowesstics' && body.email) ? String(body.email).toLowerCase() : s.email;
    const existing = readKey_(recKey_(target));
    const rec = {
      email: target,
      name: body.name || (existing && existing.name) || s.name,
      answers: body.answers || {},
      rows: Array.isArray(body.rows) ? body.rows : [],
      meta: Object.assign({}, existing && existing.meta, body.meta || {}),
      updatedAt: new Date().toISOString()
    };
    writeKey_(recKey_(target), rec);
    refreshReadable_();
    return { ok: true, updatedAt: rec.updatedAt };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- readable sheets, rebuilt on every save ---------- */

function refreshReadable_() {
  const recs = allRecords_().sort(function (a, b) {
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  const sum = sheet_(SUMMARY, null);
  const sumRows = [['Respondent', 'Email', 'Questions answered', 'Submitted', 'Status', 'Last updated']];
  recs.forEach(function (r) {
    const rows = r.rows || [];
    const answered = rows.filter(function (x) { return x.a && x.a !== 'Not answered'; }).length;
    sumRows.push([r.name || '', r.email || '', answered + ' of ' + rows.length,
      r.meta && r.meta.submittedAt ? new Date(r.meta.submittedAt) : 'Not submitted',
      r.meta && r.meta.locked ? 'Locked' : 'Open',
      r.updatedAt ? new Date(r.updatedAt) : '']);
  });
  sum.clear();
  sum.getRange(1, 1, sumRows.length, 6).setValues(sumRows);
  sum.getRange(1, 1, 1, 6).setFontWeight('bold');
  sum.setFrozenRows(1);

  const resp = sheet_(RESPONSES, null);
  const all = [['Respondent', 'Email', 'Section', 'Question', 'Answer']];
  recs.forEach(function (r) {
    (r.rows || []).forEach(function (x) {
      all.push([r.name || '', r.email || '', x.section || '', x.q || '', x.a || '']);
    });
  });
  resp.clear();
  resp.getRange(1, 1, all.length, 5).setValues(all);
  resp.getRange(1, 1, 1, 5).setFontWeight('bold');
  resp.setFrozenRows(1);
}
