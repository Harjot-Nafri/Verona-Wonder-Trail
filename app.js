// Fase 3: accesso anonimo, nickname, sblocco sedi dal QR, mappa e pagina sede.
(function () {
  var cfg = window.WT_CONFIG;
  var cta = document.getElementById('cta');
  var note = document.getElementById('note');
  var progress = document.getElementById('progress');
  var who = document.getElementById('who');
  var form = document.getElementById('nick-form');
  var input = document.getElementById('nick');
  var mapEl = document.getElementById('map');
  var panel = document.getElementById('sede-panel');
  var spNome = document.getElementById('sp-nome');
  var spState = document.getElementById('sp-state');
  var spBody = document.getElementById('sp-body');
  var listEl = document.getElementById('sedi-list');
  var tabsEl = document.getElementById('tabs');
  var tab = 'flora';
  var scanEl = document.getElementById('scan');
  var video = document.getElementById('scan-video');
  var canvas = document.getElementById('scan-canvas');
  var scanMsg = document.getElementById('scan-msg');
  var scanClose = document.getElementById('scan-close');

  function say(text) { if (note) note.textContent = text; }

  if (!window.supabase || !cfg || !cfg.SUPABASE_URL || !cfg.SUPABASE_KEY) {
    say('Il collegamento al server non è disponibile in questo momento.');
    return;
  }

  var sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
  var session = null;
  window.WT = { sb: sb, ready: false, getSedi: function () { return { sedi: sedi, contenuti: contenuti }; } };

  // stato della mappa
  var map = null;
  var markers = {};
  var sedi = [];
  var unlocked = {};
  var contenuti = {};
  var selected = null;
  var fitted = false;

  async function ensureSession() {
    var res = await sb.auth.getSession();
    if (res.data && res.data.session) { session = res.data.session; return true; }
    var anon = await sb.auth.signInAnonymously();
    if (anon.error || !anon.data || !anon.data.session) return false;
    session = anon.data.session;
    return true;
  }

  var lastNew = null;
  var lastNewId = null;

  async function unlockWith(sede, key) {
    lastNew = null;
    lastNewId = null;
    var pre = null;
    try { pre = await sb.from('sblocchi').select('sede_id').eq('sede_id', sede); } catch (e) { pre = null; }
    var wasNew = !!(pre && !pre.error && pre.data && pre.data.length === 0);
    var res = await sb.rpc('sblocca_sede', { p_sede: sede, p_chiave: key });
    if (res.error || !res.data || !res.data.ok) {
      say('Questo QR non è valido. Riprova a inquadrarlo.');
      return null;
    }
    var info = await sb.from('sedi').select('nome').eq('id', sede).maybeSingle();
    var nome = info.data && info.data.nome ? info.data.nome : 'nuova sede';
    say('Sede sbloccata: ' + nome);
    if (wasNew) { lastNew = nome; lastNewId = sede; }
    return sede;
  }

  // true = percorso completo dopo il QR; false = solo animazione di sblocco (modalità sicura)
  var PERCORSO_ON = true;

  // aspetta che la pagina sia caricata e visibile (su iPhone, aperta dal QR, può partire in background)
  function pageReady() {
    return new Promise(function (res) {
      var done = false;
      function ok() { if (done) return; done = true; res(); }
      function check() { if (document.readyState === 'complete' && document.visibilityState === 'visible') ok(); }
      document.addEventListener('visibilitychange', check);
      window.addEventListener('load', check);
      check();
      setTimeout(ok, 5000);
    });
  }

  async function celebrate() {
    if (!lastNew) return;
    await pageReady();
    var nome = lastNew, id = lastNewId;
    lastNew = null;
    lastNewId = null;
    var n = Object.keys(unlocked).length;
    try {
      if (PERCORSO_ON && window.WT_PERCORSO && id) {
        await window.WT_PERCORSO.run({ sede: id, nome: nome, n: n, total: sedi.length, contenuti: contenuti });
        if (n >= sedi.length && sedi.length) await window.WT_PERCORSO.finale({ sedi: sedi, contenuti: contenuti });
      } else if (window.WT_UNLOCK) {
        await window.WT_UNLOCK({ nome: nome, n: n, total: sedi.length, punti: 20 });
      }
    } catch (e) { /* il percorso non deve bloccare lo sblocco */ }
  }

  async function unlockFromUrl() {
    var params = new URLSearchParams(window.location.search);
    var sede = params.get('sede');
    var key = params.get('k');
    if (!sede || !key) return null;
    window.history.replaceState({}, '', window.location.pathname);
    return unlockWith(sede, key);
  }

  // ---- scanner QR con la fotocamera ----
  var stream = null;
  var scanning = false;
  var busy = false;
  var lastTick = 0;
  var FALLBACK = 'Puoi anche inquadrare il QR con la fotocamera del telefono.';

  function stopScan() {
    scanning = false;
    if (stream) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      stream = null;
    }
    if (video) video.srcObject = null;
    if (scanEl) scanEl.hidden = true;
    document.body.style.overflow = '';
    if (cta) cta.focus();
  }

  async function startScan() {
    if (!session) { say('Un attimo, sto preparando il tuo accesso. Riprova.'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.jsQR) {
      say('Non riesco ad aprire la fotocamera da qui. ' + FALLBACK);
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
    } catch (err) {
      if (err && err.name === 'NotAllowedError') {
        say('Per scansionare serve il permesso alla fotocamera. ' + FALLBACK);
      } else {
        say('Non riesco ad aprire la fotocamera. ' + FALLBACK);
      }
      return;
    }
    video.srcObject = stream;
    try { await video.play(); } catch (e) { /* alcuni browser partono da soli */ }
    scanMsg.textContent = 'Inquadra il QR della sede';
    scanEl.hidden = false;
    document.body.style.overflow = 'hidden';
    scanning = true;
    busy = false;
    scanClose.focus();
    window.requestAnimationFrame(tick);
  }

  function tick(ts) {
    if (!scanning) return;
    if (!busy && ts - lastTick >= 120 && video.readyState >= 2 && video.videoWidth) {
      lastTick = ts;
      var w = Math.min(video.videoWidth, 640);
      var h = Math.round(video.videoHeight * w / video.videoWidth);
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      var img = ctx.getImageData(0, 0, w, h);
      var code = window.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
      if (code && code.data) handleCode(code.data);
    }
    window.requestAnimationFrame(tick);
  }

  async function handleCode(text) {
    busy = true;
    var sede = null, key = null;
    try {
      var u = new URL(text);
      sede = u.searchParams.get('sede');
      key = u.searchParams.get('k');
    } catch (e) { /* non è un link */ }
    if (!sede || !key) {
      scanMsg.textContent = 'Questo QR non è di Wonder Trail.';
      setTimeout(function () { busy = false; }, 1500);
      return;
    }
    scanMsg.textContent = 'Controllo il QR…';
    var ok = await unlockWith(sede, key);
    if (ok) {
      stopScan();
      await loadSedi();
      await celebrate();
      showSede(ok, false);
      if (window.WT_VIEW) window.WT_VIEW('mappa');
    } else {
      scanMsg.textContent = 'Questo QR non è valido. Riprova.';
      setTimeout(function () { busy = false; }, 1500);
    }
  }

  if (cta) cta.addEventListener('click', startScan);
  if (scanClose) scanClose.addEventListener('click', stopScan);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && scanning) stopScan();
  });
  window.addEventListener('pagehide', function () { if (scanning) stopScan(); });

  async function loadProfile() {
    var res = await sb.from('profili').select('nickname').eq('user_id', session.user.id).maybeSingle();
    if (res.data && res.data.nickname) {
      if (who) who.textContent = '@' + res.data.nickname;
      if (form) form.hidden = true;
    } else if (form) {
      form.hidden = false;
    }
  }

  function updateProgress() {
    if (!progress || !sedi.length) return;
    var n = Object.keys(unlocked).length;
    progress.textContent = 'Sedi sbloccate: ' + n + ' su ' + sedi.length;
  }

  function pinIcon(on, sel) {
    return window.L.divIcon({
      className: 'pinbox',
      html: '<span class="pin' + (on ? ' on' : '') + (sel ? ' sel' : '') + '"></span>',
      iconSize: [36, 36]
    });
  }

  var tiles = null;
  var ask = null;
  function syncTiles() {
    if (!map) return;
    var on = !!(window.WT_CONSENT && window.WT_CONSENT.map());
    if (on && !tiles) {
      tiles = window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(map);
    } else if (!on && tiles) {
      map.removeLayer(tiles);
      tiles = null;
    }
    if (on && ask) { ask.remove(); ask = null; }
    if (!on && !ask) {
      ask = document.createElement('div');
      ask.className = 'map-ask';
      var p = document.createElement('p');
      p.textContent = 'La mappa di sfondo è fornita da OpenStreetMap, un servizio esterno. Le sedi restano visibili anche senza.';
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = 'Attiva la mappa';
      b.addEventListener('click', function () { if (window.WT_CONSENT) window.WT_CONSENT.open(); });
      ask.appendChild(p);
      ask.appendChild(b);
      mapEl.appendChild(ask);
    }
  }
  document.addEventListener('wt:consent', syncTiles);

  function drawMap() {
    if (!window.L || !mapEl) return;
    if (!map) {
      map = window.L.map(mapEl, { center: [45.4384, 10.9916], zoom: 13, zoomControl: true });
      syncTiles();
    }
    var pts = [];
    sedi.forEach(function (s) {
      if (typeof s.lat !== 'number' || typeof s.lng !== 'number') return;
      pts.push([s.lat, s.lng]);
      var on = !!unlocked[s.id];
      if (markers[s.id]) {
        markers[s.id].setIcon(pinIcon(on, selected === s.id));
      } else {
        var m = window.L.marker([s.lat, s.lng], {
          icon: pinIcon(on, false),
          title: s.nome,
          keyboard: true
        }).addTo(map);
        m.on('click', function () { showSede(s.id, false); });
        markers[s.id] = m;
      }
    });
    if (!fitted && pts.length) {
      map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 });
      fitted = true;
    }
    setTimeout(function () { map.invalidateSize(); }, 200);
  }

  function hasCategories() {
    return sedi.some(function (s) { return !!s.categoria; });
  }

  function drawTabs() {
    if (!tabsEl) return;
    tabsEl.hidden = !hasCategories();
    ['flora', 'fauna'].forEach(function (cat) {
      var b = document.getElementById('tab-' + cat);
      if (!b) return;
      var tot = 0, got = 0;
      sedi.forEach(function (s) {
        if (s.categoria === cat) { tot++; if (unlocked[s.id]) got++; }
      });
      b.textContent = (cat === 'flora' ? 'Flora' : 'Fauna') + ' · ' + got + '/' + tot;
      b.setAttribute('aria-selected', tab === cat ? 'true' : 'false');
    });
  }

  function setTab(cat) {
    tab = cat;
    drawTabs();
    drawList();
  }

  if (tabsEl) {
    ['flora', 'fauna'].forEach(function (cat) {
      var b = document.getElementById('tab-' + cat);
      if (b) b.addEventListener('click', function () { setTab(cat); });
    });
  }

  function drawList() {
    if (!listEl) return;
    listEl.textContent = '';
    var filtra = hasCategories();
    sedi.forEach(function (s) {
      if (filtra && s.categoria !== tab) return;
      var on = !!unlocked[s.id];
      var c = contenuti[s.id] || {};
      var li = document.createElement('li');
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'card' + (on ? ' on' : '');
      if (selected === s.id) b.setAttribute('aria-current', 'true');
      b.setAttribute('aria-label', s.nome + (on ? ', sbloccata' : ', bloccata'));

      var ph = document.createElement('span');
      ph.className = 'ph';
      if (s.immagine) {
        var img = document.createElement('img');
        img.src = s.immagine;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        ph.appendChild(img);
      }
      if (!on) {
        var lock = document.createElement('span');
        lock.className = 'lock';
        lock.setAttribute('aria-hidden', 'true');
        lock.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"></rect><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>';
        ph.appendChild(lock);
      }

      var txt = document.createElement('span');
      txt.className = 'txt2';
      var t1 = document.createElement('span');
      t1.className = 'sp';
      t1.textContent = on ? (c.specie || 'Sbloccata') : 'Da scoprire';
      var t2 = document.createElement('span');
      t2.className = 'sd';
      t2.textContent = s.nome;
      txt.appendChild(t1); txt.appendChild(t2);

      b.appendChild(ph); b.appendChild(txt);
      b.addEventListener('click', function () { showSede(s.id, true); });
      li.appendChild(b);
      listEl.appendChild(li);
    });
  }

  function addBlock(title, text) {
    var h = document.createElement('h4');
    h.textContent = title;
    var p = document.createElement('p');
    p.className = 'txt';
    p.textContent = text;
    spBody.appendChild(h);
    spBody.appendChild(p);
  }

  function showSede(id, moveFocus) {
    var s = null;
    sedi.forEach(function (x) { if (x.id === id) s = x; });
    if (!s || !panel) return;
    var prev = selected;
    selected = id;
    if (s.categoria && s.categoria !== tab) { tab = s.categoria; drawTabs(); }
    var on = !!unlocked[id];
    spNome.textContent = s.nome;
    spBody.textContent = '';
    panel.className = 'panel' + (on ? '' : ' locked');
    if (on) {
      spState.textContent = 'Sede sbloccata';
      var c = contenuti[id] || {};
      if (c.specie) {
        var alb = document.createElement('div');
        alb.className = 'alb';
        if (s.immagine) {
          var pimg = document.createElement('img');
          pimg.className = 'pimg';
          pimg.src = s.immagine;
          pimg.alt = c.specie;
          alb.appendChild(pimg);
        }
        var at = document.createElement('div');
        at.className = 'alb-t';
        var ah = document.createElement('h4');
        ah.textContent = c.specie;
        at.appendChild(ah);
        if (c.specie_sci) {
          var ai = document.createElement('em');
          ai.textContent = c.specie_sci;
          at.appendChild(ai);
        }
        alb.appendChild(at);
        if (c.specie_sapevi) {
          var ak = document.createElement('div');
          ak.className = 'alb-k';
          var al = document.createElement('b');
          al.textContent = 'Lo sapevi?';
          var ap = document.createElement('span');
          ap.textContent = c.specie_sapevi;
          ak.appendChild(al);
          ak.appendChild(ap);
          alb.appendChild(ak);
        }
        if (c.specie_desc) {
          var ad = document.createElement('p');
          ad.className = 'alb-d';
          ad.textContent = c.specie_desc;
          alb.appendChild(ad);
        }
        var an = document.createElement('p');
        an.className = 'alb-n';
        an.textContent = [c.specie_nota, 'Specie inclusa nell\u2019inventario del Parco naturale regionale della Lessinia. Associazione didattica proposta a un checkpoint urbano: non \u00e8 un avvistamento. La foto \u00e8 illustrativa, non prova di presenza locale.'].filter(Boolean).join(' ');
        alb.appendChild(an);
        if (c.specie_credito) {
          var ac = document.createElement('p');
          ac.className = 'alb-c';
          var cm = /CC BY(-SA)? (\d\.\d)/.exec(c.specie_credito);
          if (cm) {
            ac.appendChild(document.createTextNode('Immagine: ' + c.specie_credito.slice(0, cm.index)));
            var lic = document.createElement('a');
            lic.href = 'https://creativecommons.org/licenses/' + (cm[1] ? 'by-sa' : 'by') + '/' + cm[2] + '/deed.it';
            lic.target = '_blank';
            lic.rel = 'noopener';
            lic.textContent = cm[0];
            ac.appendChild(lic);
            ac.appendChild(document.createTextNode(c.specie_credito.slice(cm.index + cm[0].length) + ' \u00b7 ridimensionata'));
          } else {
            ac.textContent = 'Immagine: ' + c.specie_credito;
          }
          alb.appendChild(ac);
        }
        spBody.appendChild(alb);
      }
    } else {
      spState.textContent = 'Sede ancora bloccata';
      addBlock('Come si sblocca', 'Vai in questa sede e inquadra il QR con la fotocamera del telefono.');
    }
    panel.hidden = false;
    if (prev && markers[prev]) markers[prev].setIcon(pinIcon(!!unlocked[prev], false));
    if (markers[id]) {
      markers[id].setIcon(pinIcon(on, true));
      map.panTo(markers[id].getLatLng());
    }
    drawList();
    if (moveFocus) {
      panel.scrollIntoView({ block: 'nearest' });
      panel.focus({ preventScroll: true });
    }
  }

  async function loadSedi() {
    var s = await sb.from('sedi').select('id,nome,ordine,lat,lng,categoria,immagine').order('ordine');
    if (s.error) s = await sb.from('sedi').select('id,nome,ordine,lat,lng,categoria').order('ordine');
    if (s.error) s = await sb.from('sedi').select('id,nome,ordine,lat,lng').order('ordine');
    var b = await sb.from('sblocchi').select('sede_id');
    var c = await sb.from('sedi_contenuti').select('sede_id,storia,fun_fact,specie,specie_sci,specie_sapevi,specie_desc,specie_nota,specie_credito');
    if (c.error) c = await sb.from('sedi_contenuti').select('sede_id,storia,fun_fact,specie');
    if (c.error) c = await sb.from('sedi_contenuti').select('sede_id,storia,fun_fact');
    if (s.error || !s.data) return;
    sedi = s.data;
    unlocked = {};
    (b.data || []).forEach(function (r) { unlocked[r.sede_id] = true; });
    contenuti = {};
    (c.data || []).forEach(function (r) { contenuti[r.sede_id] = r; });
    updateProgress();
    drawMap();
    drawTabs();
    drawList();
    if (selected) showSede(selected, false);
  }

  if (form) {
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var nick = (input.value || '').trim();
      if (nick.length < 2 || nick.length > 20) {
        say('Il nickname deve avere da 2 a 20 caratteri.');
        return;
      }
      var res = await sb.from('profili').insert({ user_id: session.user.id, nickname: nick });
      if (res.error) {
        say(/nickname_non_consentito/.test(res.error.message || '') ? 'Questo nickname non è consentito. Scegline un altro.' : 'Non sono riuscito a salvare il nickname. Riprova.');
        return;
      }
      say('Benvenuto, @' + nick);
      await loadProfile();
    });
  }

  (async function start() {
    try {
      var ok = await ensureSession();
      if (!ok) {
        say('Non riesco ad accedere. Riprova tra poco.');
        return;
      }
      window.WT.ready = true;
      document.dispatchEvent(new Event('wt:ready'));
      var fresh = await unlockFromUrl();
      await loadProfile();
      await loadSedi();
      if (fresh) {
        await celebrate();
        showSede(fresh, false);
        if (window.WT_VIEW) window.WT_VIEW('mappa');
      }
    } catch (err) {
      say('Qualcosa non ha funzionato. Riprova tra poco.');
    }
  })();
})();
