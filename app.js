(function () {
  var STORE = 'yoni-count-v2';
  var MONTHLY = 'פעם בחודש';
  var $ = function (id) { return document.getElementById(id); };
  var list = $('list'), rows = [];

  var state = {};
  try { state = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) {}
  state.items = state.items || [];
  state.history = state.history || [];
  state.failed = state.failed || [];   // sends that did not reach the wall, kept on this phone
  state.draft = state.draft || { id: '', values: {} };
  delete state.url;
  delete state.key;
  var save = function () { localStorage.setItem(STORE, JSON.stringify(state)); };

  var conf = window.APP_CONFIG || {};
  // the app was pointed at another file (test copy to the real wall): start clean on this phone
  if (conf.sheetId && state.sheetId && state.sheetId !== conf.sheetId) {
    delete state.sheetId; delete state.fix;
    state.items = []; state.history = []; state.failed = []; state.draft = { id: '', values: {} };
    save();
  }
  var tok = { t: '', e: 0 };
  try { tok = JSON.parse(sessionStorage.getItem('tok')) || tok; } catch (e) {}
  var signedIn = function () { return !!tok.t && Date.now() < tok.e - 30000; };
  var client = null, waiting = null;

  // must be called from a tap, otherwise the Google window is blocked
  function signIn() {
    return new Promise(function (ok, no) {
      if (!window.google || !google.accounts) return no(new Error('אין קליטה, או שגוגל עדיין נטען. נסה שוב.'));
      if (!client) client = google.accounts.oauth2.initTokenClient({
        client_id: conf.clientId,
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: function (r) {
          if (r.error) return waiting.no(new Error('ההתחברות לא הושלמה'));
          tok = { t: r.access_token, e: Date.now() + (r.expires_in || 3600) * 1000 };
          sessionStorage.setItem('tok', JSON.stringify(tok));
          state.consented = true;
          save();
          waiting.ok();
        },
        error_callback: function () { waiting.no(new Error('ההתחברות לא הושלמה')); }
      });
      waiting = { ok: ok, no: no };
      client.requestAccessToken({ prompt: state.consented ? '' : 'consent' });
    });
  }

  Bridge.configure({
    sheetId: state.sheetId,
    base: conf.apiBase,
    getToken: function () {
      if (signedIn()) return Promise.resolve(tok.t);
      var e = new Error('צריך להתחבר לגוגל');
      e.code = 'auth';
      return Promise.reject(e);
    }
  });

  function useFile(id) {
    state.sheetId = id;
    state.items = [];
    state.history = [];
    save();
    Bridge.configure({ sheetId: id });
    refresh();
  }

  // the wall is known in advance; Google asks to approve it once, after that it opens by itself
  function openWall() {
    if (!conf.sheetId) return chooseFile();
    Bridge.configure({ sheetId: conf.sheetId });
    loading = true;
    build();
    Bridge.load().then(function (r) {
      loading = false;
      state.sheetId = conf.sheetId;
      keep(r);
      build();
    }).catch(function (e) {
      loading = false;
      build();
      if (e.code === 'access') chooseFile();
      else note(e instanceof TypeError ? NO_SIGNAL : e.message);
    });
  }

  // the list is slow to arrive: a line for Yoni with an animation
  function loader() {
    var box = el('div', 'wait');
    box.innerHTML = '<div class="say">רגע יוני, מסדרים את הרשימה…</div><div class="sort">' +
      [110, 72, 128, 90, 58, 116, 84, 100]
        .map(function (w, i) { return '<i style="--d:' + (0.7 + i * 0.6).toFixed(1) + 's"><u style="--w:' + w + 'px"></u></i>'; }).join('') +
      '</div>';
    return box;
  }

  // Google's file chooser: the app gets access to the chosen file only
  function chooseFile() {
    gapi.load('picker', function () {
      var view = new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS).setMode(google.picker.DocsViewMode.LIST);
      if (conf.sheetId) view.setFileIds(conf.sheetId);   // shows the wall only
      new google.picker.PickerBuilder().setAppId(conf.appId).setOAuthToken(tok.t).setDeveloperKey(conf.apiKey)
        .setLocale('iw').addView(view)
        .setCallback(function (d) {
          if (d.action !== google.picker.Action.PICKED) return;
          useFile(d.docs[0].id);
        }).build().setVisible(true);
    });
  }

  var view = 'count';   // 'count' | 'history'
  var active = -1;      // index of the row being typed, -1 = none
  var fresh = false;    // first digit replaces the existing number
  var changed = false;  // the active number was edited
  var busy = false;
  var loading = false;  // first read of the wall
  var failed = false;   // the list could not be read

  // values are kept by product name, so reordering the list keeps the numbers
  var cur = function () { return state.fix || state.draft; };
  var has = function (i) { return cur().values[state.items[i].n] !== undefined; };

  // a plain message, or with tap: the "not connected" banner with its button
  function note(text, tap) {
    var n = $('note');
    n.textContent = tap ? '' : text || '';
    n.hidden = !text;
    n.className = tap ? 'off' : '';
    if (!tap) return;
    n.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7H7a5 5 0 0 0 0 10h2M15 7h2a5 5 0 0 1 0 10h-2M4 4l16 16"/></svg>';
    var button = el('button', '', 'להתחבר');
    button.onclick = function (e) { e.stopPropagation(); tap(); };
    n.append(el('b', '', text), button);
  }

  // the connecting animation, while the list is read from the wall
  function connecting(on, done, text) {
    $('conn').hidden = !on;
    $('conn').className = 'full' + (done ? ' done' : '');
    $('conn-text').textContent = done ? 'מחובר ✓' : text || 'מתחבר לקיר של יוני…';
  }
  function reconnect() {
    signIn().then(function () {
      note('');
      connecting(true);
      var since = Date.now();
      return Bridge.load().then(keep).then(function () {
        setTimeout(function () {
          connecting(true, true);
          build();
          setTimeout(function () { connecting(false); }, 1500);
        }, Math.max(0, 3000 - (Date.now() - since)));   // long enough to be seen
      });
    }).catch(function (e) {
      connecting(false);
      if (e.code === 'auth') tok = { t: '', e: 0 };
      if (signedIn()) note(e instanceof TypeError ? NO_SIGNAL : e.message);
      else note('לא מחובר לקיר', reconnect);
    });
  }

  // full screen answer after sending: green with a tick, or pink with a retry button
  function result(ok, title, text, retry, after) {
    var box = $('result');
    box.textContent = '';
    box.className = 'full ' + (ok ? 'ok' : 'fail');
    var closed = false;
    var close = function () {
      if (closed) return;
      closed = true;
      box.hidden = true;
      if (after) after();
    };
    if (ok) box.innerHTML = '<svg class="mark" viewBox="0 0 108 108" aria-hidden="true"><circle class="ring" cx="54" cy="54" r="48"/><circle class="disc" cx="54" cy="54" r="40"/><path class="tick" d="M36 55l13 13 24-27"/></svg>';
    box.appendChild(el('h3', '', title));
    if (text) box.appendChild(el('p', '', text));
    if (retry) {
      var again = el('button', '', 'לנסות שוב');
      again.onclick = function () { close(); retry(); };
      var back = el('button', 'link', 'חזרה לרשימה');
      back.onclick = close;
      box.append(again, back);
      box.onclick = null;
    } else {
      box.onclick = close;
      setTimeout(close, 2600);
    }
    box.hidden = false;
  }

  // our own dialog instead of the system one
  var answer = null;
  function ask(o, yes, no) {
    $('dlg-title').textContent = o.title;
    $('dlg-text').textContent = o.text;
    $('dlg-ok').textContent = o.ok;
    $('dlg-ok').className = o.danger ? 'danger' : '';
    $('dlg-no').textContent = o.no;
    $('dlg').hidden = false;
    answer = function (ok) {
      answer = null;
      $('dlg').hidden = true;
      if (ok) yes();
      else if (no) no();
    };
  }
  $('dlg-ok').onclick = function () { if (answer) answer(true); };
  $('dlg-no').onclick = function () { if (answer) answer(false); };

  function keep(r) {
    state.items = r.items;
    state.history = r.history;
    save();
    return r;
  }

  var NO_SIGNAL = 'אין קליטה. אפשר להמשיך לספור, המספרים נשמרים בטלפון.';

  function refresh() {
    if (!state.sheetId) return build();
    if (!signedIn()) {
      note('לא מחובר לקיר', reconnect);
      return build();
    }
    note('');
    failed = false;
    Bridge.load().then(keep).then(function () {
      if (active < 0) build();
    }).catch(function (e) {
      if (e.code === 'auth') { tok = { t: '', e: 0 }; return refresh(); }
      note(e instanceof TypeError ? NO_SIGNAL : e.message);
      failed = true;
      build();
    });
    build();
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  // search by any part of the name; dots and quotes are ignored, so "מדפ 6" finds "מ.ד.פ 6"
  // a number matches from its start only, so "6" finds 6 and not 3.06
  var plain = function (t) { return t.replace(/['"׳״\-]/g, '').replace(/([^\d])\.|\.(?!\d)/g, '$1').toLowerCase(); };
  var holds = function (name, w) {
    return /^\d/.test(w) ? new RegExp('(^|[^\\d.])' + w.replace(/[^\d]/g, '\\$&')).test(name) : name.indexOf(w) >= 0;
  };
  function filter() {
    var words = plain($('q').value).split(/\s+/).filter(Boolean);
    var head = null, shown = 0, any = 0;
    Array.prototype.forEach.call(list.children, function (n) {
      if (n.tagName === 'H2') {
        if (head) head.hidden = !shown;
        head = n;
        shown = 0;
      } else if (n.classList.contains('row')) {
        var name = plain(n.firstChild.textContent);
        n.hidden = !words.every(function (w) { return holds(name, w); });
        if (!n.hidden) { shown++; any++; }
      }
    });
    if (head) head.hidden = !shown;
    var none = $('none');
    if (none) none.remove();
    if (words.length && !any && rows.length) {
      none = el('div', 'empty', 'לא נמצא מוצר כזה');
      none.id = 'none';
      list.appendChild(none);
    }
  }
  function clearSearch() {
    $('q').value = '';
    $('q').blur();
    filter();
  }

  function build() {
    var top = list.scrollTop;
    var slow = loading || (state.sheetId && view === 'count' && !state.items.length && !failed && signedIn());
    if (slow && list.querySelector('.wait')) return render();   // keep the animation running
    list.textContent = '';
    rows = [];
    if (slow) list.appendChild(loader());
    else if (!state.sheetId) buildSetup();
    else if (view === 'history') buildHistory();
    else if (!state.items.length) list.appendChild(el('div', 'empty', 'הרשימה עוד לא נטענה'));
    else {
      var group = null;
      state.items.forEach(function (it, i) {
        if (it.g !== group) {
          group = it.g;
          list.appendChild(el('h2', '', group));
        }
        var row = el('button', 'row');
        var num = el('b');
        num.dir = 'ltr';
        row.append(el('span', '', it.n), num);
        // tapping the chosen row again closes the keypad
        row.onclick = function () { leave(function () { select(i === active ? -1 : i); }); };
        list.appendChild(row);
        rows.push(row);
      });
    }
    filter();
    list.scrollTop = top;
    render();
  }

  var greeting = ['היי יוני 👋', 'טוב לראות אותך. בוא נספור'];
  var asked = false;
  function weather() {
    if (asked) return;
    asked = true;
    var at = conf.place || { lat: 32.08, lon: 34.78 };   // a fixed place, the phone's location is not used
    fetch('https://api.open-meteo.com/v1/forecast?latitude=' + at.lat + '&longitude=' + at.lon + '&current=temperature_2m,precipitation')
      .then(function (r) { return r.json(); })
      .then(function (r) {
        var t = r.current.temperature_2m, hour = new Date().getHours();
        greeting = r.current.precipitation > 0 ? ['גשם בחוץ, יוני 🌧️', 'שים מעיל. הלוחות מחכים ביובש']
          : t >= 29 ? ['חם היום, יוני 🥵', 'כוס מים קרים ואז סופרים']
          : t <= 14 ? ['קריר בחוץ, יוני 🧣', 'קפה חם ביד ויוצאים לספור']
          : hour < 11 ? ['בוקר טוב, יוני ☀️', 'יום מושלם לספירה']
          : hour < 17 ? ['צהריים טובים, יוני 🌤️', 'מזג אוויר נעים לספירה']
          : ['ערב טוב, יוני 🌙', 'עוד ספירה אחת והביתה'];
        if ($('hello')) { $('hello').textContent = greeting[0]; $('hello-sub').textContent = greeting[1]; }
      }).catch(function () {});
  }

  // what the app does, on the first screen: boards are counted, fill the app, and go to the wall together
  function demo() {
    var P = [['MDF 4', 5], ['MDF 6', 3], ['טווין', 4]];
    var rows = P.map(function (p) { return '<p><span>' + p[0] + '</span><b>' + p[1] + '</b></p>'; }).join('');
    var d = el('div', 'demo');
    d.setAttribute('aria-hidden', 'true');
    d.innerHTML = '<div class="yard">' + P.map(function (p) {
      return '<div class="stack">' + new Array(p[1] + 1).join('<i></i>') + '<em></em></div>';
    }).join('') + '</div>' +
      '<div class="phone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M11 18h2"/></svg>' + rows +
      '<div class="go">שלח לקיר</div></div>' +
      '<div class="sheet"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 9h8v8H8zM8 13h8M12 9v8"/></svg><h6>הקיר של יוני</h6>' + rows + '</div>';
    var all = function (q) { return d.querySelectorAll(q); };
    var stacks = all('.stack'), app = all('.phone b'), wall = all('.sheet b'), send = d.querySelector('.go');
    var on = function (list, yes) { list.forEach(function (e) { e.classList.toggle('on', yes); }); };
    function run(first) {
      if (!first && !d.isConnected) return;   // left the first screen
      on(all('.stack i'), false); on(app, false); on(wall, false);
      stacks.forEach(function (s) { s.lastChild.textContent = ''; });
      send.className = 'go';
      var t = 400;
      var at = function (ms, f) { setTimeout(f, ms); };
      P.forEach(function (p, k) {
        stacks[k].querySelectorAll('i').forEach(function (board, i) {
          at(t, function () { board.classList.add('on'); stacks[k].lastChild.textContent = i + 1; });
          t += 250;
        });
        at(t + 100, function () { app[k].classList.add('on'); });
        t += 450;
      });
      at(t, function () { send.className = 'go ready'; }); t += 700;
      at(t, function () { send.className = 'go ready press'; }); t += 350;
      at(t, function () { send.className = 'go ready'; on(wall, true); }); t += 3200;
      at(t, run);
    }
    run(true);
    return d;
  }

  function buildSetup() {
    if (!conf.clientId) {
      list.appendChild(el('div', 'empty', 'האפליקציה עוד לא מחוברת לגוגל'));
      return;
    }
    weather();
    var box = el('div', 'hello');
    var title = el('h2', '', greeting[0]), sub = el('p', '', greeting[1]);
    title.id = 'hello';
    sub.id = 'hello-sub';
    var ok = el('button', '', 'התחברות עם גוגל');
    ok.onclick = function () {
      note('');
      (signedIn() ? Promise.resolve() : signIn()).then(openWall).catch(function (e) { note(e.message); });
    };
    box.append(title, sub, demo(), ok);
    list.appendChild(box);
  }

  var two = function (n) { return (n < 10 ? '0' : '') + n; };
  var day = function (iso) {
    var d = new Date(iso);
    return 'יום ' + ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][d.getDay()] + ' ' + d.getDate() + '.' + (d.getMonth() + 1);
  };
  var shortDay = function (iso) { var d = new Date(iso); return d.getDate() + '.' + (d.getMonth() + 1); };
  var time = function (iso) { var d = new Date(iso); return two(d.getHours()) + ':' + two(d.getMinutes()); };

  function buildHistory() {
    state.failed.forEach(function (f) {
      var card = el('div', 'card');
      var text = el('div');
      text.append(el('h4', '', day(f.at)), el('small', 'bad', '✕ לא נשלח לקיר · ' + time(f.at)));
      card.appendChild(text);
      // the numbers are still waiting only if this is the count that is open now
      if (f.id === cur().id) {
        var again = el('button', '', 'לשלוח שוב');
        again.onclick = upload;
        card.appendChild(again);
      }
      var k = Object.keys(f.values).length;
      card.appendChild(el('p', '', k === 1 ? 'מוצר אחד' : k + ' מוצרים'));
      list.appendChild(card);
    });
    if (!state.history.length && !state.failed.length) {
      list.appendChild(el('div', 'empty', 'עוד לא נשלחה ספירה'));
      return;
    }
    state.history.forEach(function (c, i) {
      var card = el('div', 'card');
      var text = el('div');
      var prev = state.history[i + 1];
      var n = Object.keys(c.values).length;
      var sum = c.total.toLocaleString('he-IL') + ' חבילות סגורות · ' + (n === 1 ? 'מוצר אחד' : n + ' מוצרים');
      if (prev) {
        var diff = c.total - prev.total;
        sum += ' · \u200E' + (diff > 0 ? '+' : '') + diff;
      }
      var sent = c.missed ? el('small', 'part', 'נשלח לקיר ' + time(c.date) + ' · ' + (c.missed === 1 ? 'מוצר אחד לא נכתב' : c.missed + ' לא נכתבו'))
        : el('small', 'good', '✓ נשלח לקיר ' + time(c.date));
      if (c.fixed) sent.textContent += ' · תוקן ' + c.fixed;
      text.append(el('h4', '', day(c.date)), sent);
      var fix = el('button');
      fix.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>תיקון';
      fix.onclick = function () {
        state.fix = { id: c.id, date: c.date, values: Object.assign({}, c.values) };
        save();
        view = 'count';
        note(i ? 'זו לא הספירה האחרונה: התיקון יישמר בהיסטוריה ולא ישנה את הקיר.' : '');
        list.scrollTop = 0;
        build();
      };
      card.append(text, fix, el('p', '', sum));
      list.appendChild(card);
    });
  }

  // weekly items first; monthly ones only after the weekly count is complete
  function firstMissing() {
    var monthly = -1;
    for (var i = 0; i < state.items.length; i++) {
      if (has(i)) continue;
      if (state.items[i].g !== MONTHLY) return i;
      if (monthly < 0) monthly = i;
    }
    return monthly;
  }

  function render() {
    var weekly = 0, weeklyDone = 0, monthlyDone = 0;
    var counting = view === 'count' && rows.length > 0;
    state.items.forEach(function (it, i) {
      var done = has(i);
      if (it.g === MONTHLY) { if (done) monthlyDone++; }
      else { weekly++; if (done) weeklyDone++; }
      if (!counting || !rows[i]) return;
      rows[i].lastChild.textContent = done ? cur().values[it.n] : '';
      rows[i].classList.toggle('act', i === active);
    });
    $('title').textContent = view === 'history' ? 'היסטוריה' : state.fix ? 'תיקון ספירה ' + shortDay(state.fix.date) : 'ספירה';
    $('title').className = state.fix && view === 'count' ? 'long' : '';
    $('count').textContent = !counting ? '' : state.fix ? '' : weeklyDone + ' מתוך ' + weekly +
      (monthlyDone ? ' · חודשי ' + monthlyDone : '');
    $('nav').hidden = !state.fix || view !== 'count' || active >= 0;
    $('search').hidden = !counting || active >= 0;
    $('tabs').hidden = !state.sheetId || !!state.fix || active >= 0;
    $('tab-count').className = view === 'count' ? 'on' : '';
    $('tab-history').className = view === 'history' ? 'on' : '';
    $('close').hidden = active < 0;
    $('pad').hidden = active < 0;
    $('go').hidden = !counting || active >= 0;
    var miss = counting ? firstMissing() : -1;
    $('resume').hidden = !!state.fix;
    $('resume').disabled = miss < 0;
    label($('resume'), 'המשך', miss < 0 ? 'הכול מולא' : state.items[miss].n);
    var n = Object.keys(cur().values).length;
    $('send').hidden = !n;
    $('send').disabled = busy;
    // sending becomes the main button once the weekly list is full
    var full = weekly > 0 && weeklyDone === weekly;
    $('resume').className = full ? 'second' : '';
    $('send').className = full || $('resume').hidden ? '' : 'second';
    if (busy) label($('send'), 'שולח…');
    else if (state.fix) {
      // count only what differs from what was sent
      var sent = state.history.filter(function (c) { return c.id === state.fix.id; })[0];
      var changes = Object.keys(state.fix.values).filter(function (k) { return !sent || sent.values[k] !== Number(state.fix.values[k]); }).length;
      label($('send'), 'שליחה לקיר (' + changes + ')');
      $('send').disabled = !changes;
    }
    else label($('send'), 'שלח לקיר (' + n + ')');
  }

  function label(button, text, sub) {
    button.textContent = text;
    if (sub) button.appendChild(el('small', '', sub));
  }

  // asks before leaving a number that moved more than 50% since the previous count
  function leave(go) {
    if (active < 0 || !changed) return go();
    var name = state.items[active].n;
    var v = cur().values[name];
    var id = cur().id;
    var past = state.history.filter(function (c) {
      return c.id !== id && c.values[name] !== undefined && (!state.fix || c.date < state.fix.date);
    })[0];
    var done = function () { changed = false; go(); };
    if (v !== undefined && past && past.values[name] > 0 &&
        Math.abs(v - past.values[name]) / past.values[name] > 0.5) {
      ask({ title: 'האם ספירה של ' + v + ' ל״' + name + '״ נכונה?', text: 'זה שונה מאוד מהספירה הקודמת.', ok: 'כן, נכון', no: 'לא, לתקן' },
        done, function () { fresh = true; });
    } else done();
  }

  function select(i) {
    active = i;
    fresh = true;
    changed = false;
    note('');
    // the list goes back to full, so "next" continues from the chosen product
    var searched = i >= 0 && !!$('q').value;
    if (searched) clearSearch();
    render();
    // the row stays where it was tapped; the list moves only if the keypad would cover it
    if (i >= 0 && rows[i]) rows[i].scrollIntoView({ block: searched ? 'center' : 'nearest' });
  }

  function press(k) {
    if (active < 0 || busy || answer || !$('result').hidden) return;
    var name = state.items[active].n;
    var values = cur().values;
    var v = values[name] === undefined ? '' : String(values[name]);
    if (k === 'next') {
      leave(function () { select(active + 1 < state.items.length ? active + 1 : -1); });
      return;
    }
    if (k === 'back') v = v.slice(0, -1);
    else {
      if (fresh || v === '0') v = '';
      v = (v + k).slice(0, 4);
    }
    fresh = false;
    changed = true;
    if (v === '') delete values[name];
    else values[name] = Number(v);
    if (!cur().id) cur().id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    save();
    render();
  }

  function send() {
    var fixing = !!state.fix;
    var missing = state.items.filter(function (it) {
      return it.g !== MONTHLY && cur().values[it.n] === undefined;
    }).length;
    if (fixing || !missing) return upload();
    ask({ title: missing === 1 ? 'מוצר אחד עדיין לא נספר' : missing + ' מוצרים עדיין לא נספרו',
          text: missing === 1 ? 'הכמות של המוצר שלא נספר תישאר בקיר ללא שינוי.' : 'הכמויות של המוצרים שלא נספרו יישארו בקיר ללא שינוי.',
          ok: 'לשלוח בכל זאת', no: 'להמשיך לספור' }, upload);
  }

  function upload() {
    var fixing = !!state.fix;
    busy = true;
    note('');
    render();
    // signIn starts inside the tap that asked to send
    (signedIn() ? Promise.resolve() : signIn()).then(function () {
      connecting(true, false, 'שולח לקיר של יוני…');   // after sign-in, so Google's window is not covered
      return Bridge.send({ id: cur().id, values: cur().values });
    }).then(keep).then(function (r) {
      connecting(false);
      busy = false;
      var sentId = cur().id;
      state.failed = state.failed.filter(function (f) { return f.id !== sentId; });
      if (fixing) delete state.fix;
      else state.draft = { id: '', values: {} };
      view = 'history';
      save();
      var written = r.written === 1 ? 'מוצר אחד עודכן בקיר' : r.written + ' מוצרים עודכנו בקיר';
      var problems = !r.problems.length ? '' : 'לא נכתבו בקיר (' + r.problems.length + '), נשמרו בהיסטוריה:\n' +
        r.problems.map(function (p) { return p.n + ' - ' + p.why; }).join('\n');
      list.scrollTop = 0;
      build();
      var after = function () { note(problems); };
      if (r.oldFix) result(true, 'התיקון נשמר בהיסטוריה', 'הקיר לא השתנה.', null, after);
      else result(true, r.written ? written : 'הקיר לא השתנה', '', null, after);
    }).catch(function (e) {
      connecting(false);
      busy = false;
      if (e.code === 'auth') tok = { t: '', e: 0 };
      var id = cur().id;
      state.failed = [{ id: id, at: new Date().toISOString(), values: Object.assign({}, cur().values) }]
        .concat(state.failed.filter(function (f) { return f.id !== id; })).slice(0, 10);
      save();
      build();
      result(false, 'השליחה לקיר נכשלה', 'המספרים שמורים בטלפון.' + (e instanceof TypeError ? '' : '\n' + e.message), upload);
    });
  }

  $('q').oninput = function () { filter(); list.scrollTop = 0; };
  $('q').onkeydown = function (e) { if (e.key === 'Enter') $('q').blur(); };

  // dragging the list closes the keypad, to look around without choosing another row
  var from = null;
  var shut = function () { if (active >= 0) leave(function () { select(-1); }); };
  list.addEventListener('touchstart', function (e) { from = e.touches[0].clientY; }, { passive: true });
  list.addEventListener('touchmove', function (e) {
    if (from !== null && Math.abs(e.touches[0].clientY - from) > 30) { from = null; shut(); }
  }, { passive: true });
  list.addEventListener('wheel', function (e) { if (Math.abs(e.deltaY) > 8) shut(); }, { passive: true });

  $('pad').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (b) press(b.dataset.k);
  });
  $('resume').onclick = function () { select(firstMissing()); };
  $('send').onclick = send;
  $('close').onclick = function () { leave(function () { select(-1); }); };
  function show(next) {
    view = next;
    $('q').value = '';
    note('');
    list.scrollTop = 0;
    build();
  }
  // cancels a correction
  $('nav').onclick = function () { delete state.fix; save(); show('count'); };
  $('tab-count').onclick = function () { show('count'); };
  $('tab-history').onclick = function () { show('history'); };
  $('logout').onclick = function () {
    $('logout').className = 'on danger';
    ask({ title: 'להתנתק מהאפליקציה?', text: 'נתונים שטרם נשלחו לקיר של יוני יישמרו בטלפון.',
          ok: 'כן, להתנתק', no: 'לא, להישאר', danger: true }, disconnect, function () { $('logout').className = ''; });
  };
  function disconnect() {
    $('logout').className = '';
    tok = { t: '', e: 0 };
    sessionStorage.removeItem('tok');
    delete state.sheetId;
    state.items = [];
    state.history = [];
    save();
    show('count');
  }
  $('note').onclick = function () { if ($('note').className !== 'off') note(''); };
  document.addEventListener('keydown', function (e) {
    if (e.target.tagName === 'INPUT') return;
    if (/^[0-9]$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); press('next'); }
    else if (e.key === 'Escape') { if (answer) answer(false); else leave(function () { select(-1); }); }
  });

  refresh();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
})();
