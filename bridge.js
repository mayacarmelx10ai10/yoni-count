/* קריאה וכתיבה ל"הקיר של יוני" דרך Google Sheets API, עם חשבון הגוגל של המשתמש.
 *  - הרשימה נקראת מהטאב "רשימת ספירה" בכל טעינה.
 *  - בקיר נכתבת רק עמודת הספירה: B, ובבירץ' C (חבילות סגורות). מוצר שלא הוקלד לא משתנה.
 *  - כל ספירה נשמרת בטאב "היסטוריית ספירות" (שורה לכל מוצר). תיקון שומר את הערך הישן.
 */
(function (root) {
  'use strict';

  var LIST_TAB = 'רשימת ספירה';
  var HISTORY_TAB = 'היסטוריית ספירות';
  var HISTORY_HEAD = ['מזהה', 'תאריך', 'מוצר', 'כמות', 'ערך לפני תיקון', 'תוקן בתאריך', 'מצב בקיר', 'בקיר לפני הספירה'];
  var cfg = { sheetId: '', getToken: null, base: 'https://sheets.googleapis.com/v4/spreadsheets/' };

  function configure(o) { for (var k in o) if (o[k] !== undefined) cfg[k] = o[k]; }

  function fail(text, code) { var e = new Error(text); e.code = code; return e; }

  // a network failure stays a TypeError, so the app can tell "no signal" apart
  async function api(path, method, body) {
    var token = await cfg.getToken();
    var res = await fetch(cfg.base + cfg.sheetId + path, {
      method: method || 'GET',
      headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) throw fail('פג תוקף ההתחברות', 'auth');
    if (res.status === 403 || res.status === 404) {
      // Google's own reason, so a setup problem can be told apart from a missing permission
      var why = await res.json().then(function (j) { return j.error.message; }, function () { return ''; });
      throw fail('אין גישה לקובץ. צריך להתנתק ולבחור אותו מחדש. (' + res.status + ': ' + why + ')', 'access');
    }
    if (!res.ok) throw fail('גוגל החזיר שגיאה (' + res.status + ')');
    return res.json();
  }

  var quote = function (tab) { return "'" + tab.replace(/'/g, "''") + "'"; };
  var range = function (tab, a1) { return encodeURIComponent(quote(tab) + (a1 ? '!' + a1 : '')); };
  var clean = function (v) { return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim(); };

  async function read(tab, a1, render) {
    var j = await api('/values/' + range(tab, a1) + '?valueRenderOption=' + (render || 'UNFORMATTED_VALUE'));
    return j.values || [];
  }

  async function tabNames() {
    var j = await api('?fields=sheets.properties(title)');
    return j.sheets.map(function (s) { return s.properties.title; });
  }

  async function items(tabs) {
    if (tabs.indexOf(LIST_TAB) < 0) throw fail('בקובץ הזה חסר הטאב ' + LIST_TAB);
    var rows = await read(LIST_TAB, 'A2:D');
    return rows.filter(function (r) { return clean(r[0]); }).map(function (r) {
      return { n: clean(r[0]), g: clean(r[1]), tab: clean(r[2]), wall: clean(r[3]) };
    });
  }

  async function historyRows(tabs) {
    if (tabs.indexOf(HISTORY_TAB) < 0) {
      await api(':batchUpdate', 'POST', { requests: [{ addSheet: { properties: {
        title: HISTORY_TAB, rightToLeft: true, gridProperties: { frozenRowCount: 1 } } } }] });
      tabs.push(HISTORY_TAB);
    }
    var rows = await read(HISTORY_TAB, 'A1:H');
    // a new tab, or one made before the last column was added
    if (!rows.length || rows[0].length < HISTORY_HEAD.length) {
      await api('/values/' + range(HISTORY_TAB, 'A1:H1') + '?valueInputOption=RAW', 'PUT', { values: [HISTORY_HEAD] });
      rows[0] = HISTORY_HEAD;
    }
    return rows;
  }

  // newest first
  function counts(rows) {
    var byId = {}, order = [];
    rows.slice(1).forEach(function (r) {
      var id = String(r[0] || '');
      if (!id) return;
      if (!byId[id]) {
        byId[id] = { id: id, date: String(r[1]), values: {}, total: 0, fixed: 0, missed: 0 };
        order.push(byId[id]);
      }
      var c = byId[id];
      c.values[clean(r[2])] = Number(r[3]);
      c.total += Number(r[3]);
      if (r[4] !== undefined && r[4] !== '') {
        c.fixed++;
        if (String(r[5] || '') > (c.fixedAt || '')) c.fixedAt = String(r[5]);
      }
      if (r[6] && r[6] !== 'נכתב' && r[6] !== 'תיקון ספירה ישנה') c.missed++;
    });
    return order.reverse();
  }

  var seen = null;   // the tab names at the last read, so a send does not wait for them first

  async function load() {
    var tabs = seen = await tabNames();
    var both = await Promise.all([items(tabs), historyRows(tabs)]);
    var list = both[0], history = counts(both[1]).slice(0, 30);
    return { items: list.map(function (it) { return { n: it.n, g: it.g }; }), history: history };
  }

  async function writeWall(values, list, tabs, before) {
    var status = {}, targets = {}, sheets = {}, data = [];
    list.forEach(function (it) {
      if (values[it.n] === undefined) return;
      if (!it.tab || !it.wall) { status[it.n] = 'אין שורה בקיר'; return; }
      var key = it.tab + '|' + it.wall;
      (targets[key] = targets[key] || { tab: it.tab, wall: it.wall, names: [] }).names.push(it.n);
    });
    var wanted = Object.keys(targets).map(function (k) { return targets[k].tab; })
      .filter(function (tab, i, all) { return all.indexOf(tab) === i && tabs.indexOf(tab) >= 0; });
    await Promise.all(wanted.map(async function (tab) {
      var cols = await Promise.all([read(tab, 'A:A'), read(tab, 'B:C', 'FORMULA')]);
      // a tab with barrels in B (birch) has the counted packages in C, under this heading
      var at = cols[1].slice(0, 5).some(function (r) { return clean(r[1]).indexOf('חבילות סגורות') >= 0; }) ? 1 : 0;
      sheets[tab] = { names: cols[0].map(function (r) { return clean(r[0]); }), col: 'BC'.charAt(at),
        cells: cols[1].map(function (r) { return r[at]; }) };
    }));
    for (var key in targets) {
      var t = targets[key];
      var mark = function (s) { t.names.forEach(function (n) { status[n] = s; }); };
      var first = values[t.names[0]];
      if (t.names.some(function (n) { return values[n] !== first; })) { mark('שני מספרים שונים לאותה שורה'); continue; }
      if (tabs.indexOf(t.tab) < 0) { mark('הטאב לא נמצא'); continue; }
      var found = [];
      sheets[t.tab].names.forEach(function (name, i) { if (name === t.wall) found.push(i); });
      if (!found.length) { mark('השם לא נמצא בקיר'); continue; }
      if (found.length > 1) { mark('השם מופיע פעמיים בקיר'); continue; }
      var cell = String(sheets[t.tab].cells[found[0]] || '');
      // a sum of stacks such as =11+19+70 is a hand count and may be replaced; a formula that reads other cells stays
      if (cell.charAt(0) === '=' && !/^=[\d\s+*.()-]+$/.test(cell)) { mark('בתא יש נוסחה'); continue; }
      var was = sheets[t.tab].cells[found[0]];   // a 0 is a real value, only an empty cell stays empty
      t.names.forEach(function (n) { before[n] = was === undefined ? '' : was; });
      data.push({ range: quote(t.tab) + '!' + sheets[t.tab].col + (found[0] + 1), values: [[first]] });
      mark('נכתב');
    }
    if (data.length) await api('/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data: data });
    return status;
  }

  // a new count, or a correction of an existing one (same id)
  async function send(req) {
    var known = seen && seen.indexOf(LIST_TAB) >= 0 && seen.indexOf(HISTORY_TAB) >= 0;
    var tabs, both;
    if (known) {
      var all = await Promise.all([tabNames(), items(seen), historyRows(seen.slice())]);
      tabs = seen = all[0];
      both = [all[1], all[2]];
    } else {
      tabs = seen = await tabNames();
      both = await Promise.all([items(tabs), historyRows(tabs)]);
    }
    var list = both[0], values = {};
    list.forEach(function (it) {
      var v = req.values[it.n];
      if (v === undefined || v === null || v === '') return;
      v = Number(v);
      if (!(v >= 0 && v <= 9999 && v === Math.floor(v))) throw fail('מספר לא תקין: ' + it.n);
      values[it.n] = v;
    });
    if (!req.id || !Object.keys(values).length) throw fail('אין מה לשלוח');

    var data = both[1];
    var rowOf = {}, latestId = '';
    data.slice(1).forEach(function (r, i) {
      latestId = String(r[0] || '') || latestId;
      if (String(r[0]) === req.id) rowOf[clean(r[2])] = i + 2;
    });
    var isFix = Object.keys(rowOf).length > 0;

    // a correction of an older count stays in the history, so it does not overwrite a newer one on the wall
    var changed = {};
    Object.keys(values).forEach(function (n) {
      if (!rowOf[n] || Number(data[rowOf[n] - 1][3]) !== values[n]) changed[n] = values[n];
    });
    var old = isFix && latestId !== req.id;
    var before = {};
    var status = old ? {} : await writeWall(changed, list, tabs, before);
    var now = new Date().toISOString(), added = [], updates = [];
    Object.keys(changed).forEach(function (n) {
      var state = old ? 'תיקון ספירה ישנה' : status[n];
      if (rowOf[n]) {
        updates.push({ range: quote(HISTORY_TAB) + '!D' + rowOf[n] + ':G' + rowOf[n], values: [[changed[n], data[rowOf[n] - 1][3], now, state]] });
      } else {
        added.push([req.id, isFix ? data[rowOf[Object.keys(rowOf)[0]] - 1][1] : now, n, changed[n], '', '', state, before[n] === undefined ? '' : before[n]]);
      }
    });
    if (updates.length) await api('/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data: updates });
    if (added.length) {
      await api('/values/' + range(HISTORY_TAB, 'A1') + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', 'POST', { values: added });
    }

    // the history is already in hand: no second read of the file before answering
    updates.forEach(function (u) {
      var i = Number(u.range.match(/!D(\d+)/)[1]) - 1, v = u.values[0], r = data[i];
      data[i] = [r[0], r[1], r[2], v[0], v[1], v[2], v[3], r[7]];
    });
    var problems = Object.keys(status).filter(function (n) { return status[n] !== 'נכתב'; })
      .map(function (n) { return { n: n, why: status[n] }; });
    var out = { items: list.map(function (it) { return { n: it.n, g: it.g }; }), history: counts(data.concat(added)).slice(0, 30) };
    out.written = Object.keys(status).length - problems.length;
    out.problems = problems;
    out.oldFix = old;
    return out;
  }

  var Bridge = { configure: configure, load: load, send: send };
  if (typeof module !== 'undefined') module.exports = Bridge;
  else root.Bridge = Bridge;
})(this);
