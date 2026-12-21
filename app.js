// UpFone Werkstatt – Handy-Seite für die Werkstatt (Stempeluhr, Planung, Krankmeldung, Anträge)
// und Lukas (Bestätigen, freie Zeiten, NFC-Aufkleber).
//
// Kein Framework, kein Build: nur fetch gegen Supabase (GoTrue + PostgREST),
// wie im Tracker. Alle Regeln (wer darf was, Server-Uhr, Überschneidungen)
// stehen in supabase/migrations/0038_werkstatt.sql – hier wird nur angezeigt.
//
// Mit ?demo läuft alles gegen eine Attrappe im Speicher (demo.js), ohne Login.
'use strict';

(() => {
  const CFG = window.WERKSTATT_CONFIG;
  const DEMO = /[?&]demo\b/.test(location.search);
  const MINIJOB = { 2026: 603, 2027: 633 };   // wie lohn/mitarbeiter.json
  const MAX_MONAT_STD = 40;                    // Vertrag § 4 Abs. 2
  const MIN_WOCHE_STD = 3;                     // Vertrag § 4 Abs. 1
  const PLAN_TAGE = 21;

  // ------------------------------------------------------------------ Hilfen
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const isoTag = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const tagAus = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const kurzZeit = (t) => String(t || '').slice(0, 5);
  const lokal = (tag, zeit) => new Date(`${tag}T${zeit}`);
  const dtLokal = (d) => `${isoTag(d)}T${hhmm(d)}`;
  const plusTage = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const isoWt = (d) => ((d.getDay() + 6) % 7) + 1;
  const montag = (d) => plusTage(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -(isoWt(d) - 1));
  const WT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const WT_ISO = ['', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const datumKurz = (d) => `${WT[d.getDay()]} ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`;
  const tagKurz = (iso) => datumKurz(tagAus(iso));
  const sek = (s) => Math.max(0, ((s.ended_at ? Date.parse(s.ended_at) : Date.now()) - Date.parse(s.started_at)) / 1000);
  const dauer = (sekunden) => { const m = Math.floor(sekunden / 60); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
  const uhr = (sekunden) => { const s = Math.floor(sekunden); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
  const euro = (x) => x.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  const zahl1 = (x) => x.toLocaleString('de-DE', { maximumFractionDigits: 1 });
  const vorname = (n) => String(n || '').split(' ')[0] || 'du';
  const tageZwischen = (a, b) => Math.round((tagAus(b) - tagAus(a)) / 86400000) + 1;

  const GRUENDE = {
    tag_unbekannt: 'Dieser Aufkleber ist nicht (mehr) gültig. Sag Lukas Bescheid.',
    laeuft_schon: 'Du bist schon eingestempelt.',
    nichts_offen: 'Du bist gerade nicht eingestempelt.',
    andere_taetigkeit: 'Gerade läuft eine andere Arbeitszeit (Tracker). Beende sie dort.',
    ende_noetig: 'Deine Uhr läuft schon sehr lange. Wann hast du wirklich aufgehört?',
    ende_ungueltig: 'Diese Uhrzeit geht nicht: Sie muss nach dem Start liegen und höchstens 10 Std. danach.',
    zeit_ungueltig: 'Bitte Beginn und Ende prüfen.',
    zukunft: 'Das Ende liegt in der Zukunft.',
    zu_lang: 'Mehr als 10 Stunden am Stück geht nicht.',
    zu_alt: 'Das ist mehr als 31 Tage her. Bitte direkt mit Lukas klären.',
    grund_fehlt: 'Bitte schreib kurz dazu, warum.',
    session_unbekannt: 'Diese Zeit gibt es nicht (mehr).',
    nur_werkstatt: 'Nur Werkstatt-Zeiten kann man hier ändern.',
    laeuft_noch: 'Diese Zeit läuft noch. Erst ausstempeln.',
    schon_korrigiert: 'Diese Zeit wurde schon korrigiert.',
    schon_beantragt: 'Für diese Zeit gibt es schon einen offenen Antrag.',
    ueberschneidung: 'Das überschneidet sich mit einer anderen Zeit.',
    zeitraum: 'Dieser Zeitraum geht so nicht.',
    schon_gemeldet: 'Für diese Tage bist du schon krank gemeldet.',
    vergangen: 'Diese Zeit liegt in der Vergangenheit.',
    zu_weit: 'Höchstens 60 Tage im Voraus.',
    ausserhalb: 'Das liegt außerhalb der freien Zeiten.',
    gesperrt: 'An dem Tag ist die Werkstatt zu.',
    abwesend: 'An dem Tag bist du krank oder im Urlaub eingetragen.',
    nicht_absagbar: 'Das kann man nicht mehr absagen.',
    nicht_offen: 'Das wurde schon erledigt.',
    nicht_aktiv: 'Diese Krankmeldung ist schon vorbei.',
  };
  const grundText = (g) => GRUENDE[g] || `Das ging nicht (${g}).`;

  class NichtAngemeldet extends Error {}

  // ------------------------------------------------------------------- Login
  const AUTH_KEY = 'upfone_werkstatt_auth';
  const Auth = {
    get() { try { return JSON.parse(localStorage.getItem(AUTH_KEY)); } catch (_) { return null; } },
    clear() { localStorage.removeItem(AUTH_KEY); },
    speichern(j) {
      localStorage.setItem(AUTH_KEY, JSON.stringify({
        access_token: j.access_token, refresh_token: j.refresh_token,
        expires_at: Date.now() + (j.expires_in || 3600) * 1000, user_id: j.user && j.user.id,
      }));
    },
    // "Name" -> name@team.upfone.de ; eine echte E-Mail geht auch.
    mail(name) {
      const n = String(name || '').trim().toLowerCase();
      if (n.includes('@')) return n;
      return n.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '') + '@' + CFG.MAIL_DOMAIN;
    },
    async post(pfad, body, token) {
      let r;
      try {
        r = await fetch(`${CFG.SUPABASE_URL}/auth/v1/${pfad}`, {
          method: 'POST',
          headers: { apikey: CFG.SUPABASE_ANON_KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(body || {}),
        });
      } catch (_) { throw new Error('Keine Verbindung. Bist du im WLAN oder hast du mobile Daten?'); }
      return r;
    },
    async login(name, pw) {
      const r = await this.post('token?grant_type=password', { email: this.mail(name), password: pw });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 400 ? 'Name oder Passwort falsch.' : (j.msg || j.error_description || 'Anmeldung fehlgeschlagen.'));
      this.speichern(j);
    },
    // Einmal-Link einlösen und eigenes Passwort setzen. Der Code gilt nur einmal: klappt
    // danach das Passwort nicht (z. B. zu kurz), geht es mit derselben Sitzung weiter.
    _neu: null,
    async einrichten(code, pw) {
      if (!this._neu || this._neu.code !== code) {
        const r = await this.post('verify', { type: 'recovery', token_hash: code });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.access_token) {
          throw new Error(r.status === 403 ? 'Der Link ist abgelaufen oder wurde schon benutzt. Lass dir von Lukas einen neuen schicken.' : (j.msg || 'Das ging nicht. Gleich nochmal versuchen.'));
        }
        this._neu = { code, sitzung: j };
      }
      const sitzung = this._neu.sitzung;
      let r;
      try {
        r = await fetch(`${CFG.SUPABASE_URL}/auth/v1/user`, {
          method: 'PUT',
          headers: { apikey: CFG.SUPABASE_ANON_KEY, 'Content-Type': 'application/json', Authorization: `Bearer ${sitzung.access_token}` },
          body: JSON.stringify({ password: pw }),
        });
      } catch (_) { throw new Error('Keine Verbindung. Bist du im WLAN oder hast du mobile Daten?'); }
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error_code === 'weak_password' ? 'Das Passwort ist zu einfach. Nimm ein längeres.' : (j.msg || 'Das Passwort wurde nicht gespeichert.'));
      }
      this._neu = null;
      this.speichern(sitzung);
    },
    _laeuft: null,
    async token(erzwingen = false) {
      const a = this.get();
      if (!a) throw new NichtAngemeldet();
      if (!erzwingen && a.expires_at - 60000 > Date.now()) return a.access_token;
      if (!this._laeuft) this._laeuft = this._erneuern(a).finally(() => { this._laeuft = null; });
      return this._laeuft;
    },
    async _erneuern(a) {
      // Andere Tabs (jeder NFC-Tipp öffnet einen) haben vielleicht schon erneuert.
      const frisch = this.get();
      if (frisch && frisch.access_token !== a.access_token && frisch.expires_at - 60000 > Date.now()) return frisch.access_token;
      const r = await this.post('token?grant_type=refresh_token', { refresh_token: (frisch || a).refresh_token });
      if (r.status === 400 || r.status === 401) { this.clear(); throw new NichtAngemeldet(); }
      if (!r.ok) throw new Error('Server gerade nicht erreichbar. Gleich nochmal versuchen.');
      const j = await r.json();
      this.speichern(j);
      return j.access_token;
    },
    async logout() {
      const a = this.get();
      this.clear();
      if (a) this.post('logout', {}, a.access_token).catch(() => {});
    },
  };

  async function rest(pfad, { method = 'GET', body, prefer } = {}, nochmal = true) {
    const token = await Auth.token();
    let r;
    try {
      r = await fetch(`${CFG.SUPABASE_URL}/rest/v1/${pfad}`, {
        method,
        headers: {
          apikey: CFG.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (_) { throw new Error('Keine Verbindung. Bist du im WLAN oder hast du mobile Daten?'); }
    if (r.status === 401) {
      if (nochmal) { await Auth.token(true); return rest(pfad, { method, body, prefer }, false); }
      Auth.clear();
      throw new NichtAngemeldet();
    }
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch (_) { j = null; }
    if (!r.ok) throw new Error((j && (j.message || j.hint)) || `Fehler ${r.status}`);
    return text ? j : true;  // DELETE / return=minimal: leerer Körper heißt "hat geklappt"
  }

  const q = encodeURIComponent;
  const echt = {
    rpc: (name, args = {}) => rest(`rpc/${name}`, { method: 'POST', body: args }),
    profile: () => rest('profiles?select=user_id,display_name,role,hourly_rate_cents'),
    personen: () => rest('werkstatt_personen?select=user_id,aktiv,seit'),
    sitzungen: (von, bis, uid) => rest(`effective_work_sessions?select=id,user_id,started_at,ended_at,note,corrects_session_id&taetigkeit=eq.reparatur&started_at=gte.${q(von.toISOString())}&started_at=lt.${q(bis.toISOString())}${uid ? `&user_id=eq.${uid}` : ''}&order=started_at.desc`),
    sitzungenIds: (ids) => (ids.length ? rest(`work_sessions?select=id,user_id,started_at,ended_at,note,corrects_session_id,taetigkeit&id=in.(${ids.join(',')})`) : Promise.resolve([])),
    offene: () => rest('work_sessions?select=id,user_id,started_at,ended_at,note&ended_at=is.null&taetigkeit=eq.reparatur'),
    stempel: (ids) => (ids.length ? rest(`werkstatt_stempel?select=session_id,aktion,quelle&session_id=in.(${ids.join(',')})`) : Promise.resolve([])),
    antraege: () => rest('werkstatt_antraege?select=*&order=created_at.desc&limit=150'),
    schichten: (ab) => rest(`werkstatt_schichten?select=*&tag=gte.${ab}&order=tag,von`),
    fenster: () => rest('werkstatt_fenster?select=*&order=wochentag,von'),
    sperren: (ab) => rest(`werkstatt_sperren?select=*&bis=gte.${ab}&order=von`),
    einstellungen: () => rest('werkstatt_einstellungen?select=tag_code,max_stunden'),
    fensterNeu: (rows) => rest('werkstatt_fenster', { method: 'POST', body: rows, prefer: 'return=minimal' }),
    fensterWeg: (id) => rest(`werkstatt_fenster?id=eq.${Number(id)}`, { method: 'DELETE' }),
    sperreNeu: (row) => rest('werkstatt_sperren', { method: 'POST', body: row, prefer: 'return=minimal' }),
    sperreWeg: (id) => rest(`werkstatt_sperren?id=eq.${Number(id)}`, { method: 'DELETE' }),
  };

  let api = echt;

  // ------------------------------------------------------------------- Zustand
  const S = { uid: null, ich: null, istAdmin: false, istWerkstatt: false, namen: {}, satz: {}, maxStd: 10 };

  async function ladeIch() {
    const [profile, personen] = await Promise.all([api.profile(), api.personen()]);
    S.namen = {}; S.satz = {};
    for (const p of profile) { S.namen[p.user_id] = p.display_name || 'Unbekannt'; S.satz[p.user_id] = (p.hourly_rate_cents || 0) / 100; }
    S.ich = profile.find((p) => p.user_id === S.uid) || { user_id: S.uid, display_name: '', role: 'worker', hourly_rate_cents: 0 };
    S.istAdmin = !!(S.ich && S.ich.role === 'admin');
    S.istWerkstatt = personen.some((p) => p.user_id === S.uid && p.aktiv);
    S.personen = personen.filter((p) => p.aktiv).map((p) => p.user_id);
  }

  // ------------------------------------------------------------------- Anzeige
  const main = () => $('#inhalt');
  let tickTimer = null;

  function toast(text, fehler = false) {
    const t = document.createElement('div');
    t.className = 'toast' + (fehler ? ' fehler' : '');
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), fehler ? 5000 : 2800);
  }

  function kopf(titel, zurueck) {
    const k = $('#kopf');
    k.innerHTML = `<div class="wrap">
      ${zurueck ? `<button class="zurueck" data-act="zurueck">‹ Zurück</button>` : `
        <img class="logo hell" src="logo.png" alt="UpFone"><img class="logo dunkel" src="logo-weiss.png" alt="UpFone">`}
      <span class="titel">${esc(titel)}</span>
      <span class="rechts"></span></div>`;
  }

  function zeige(html) {
    main().innerHTML = html;
    window.scrollTo(0, 0);
    tick();
  }

  // Laufende Uhren (data-seit = ISO-Start) jede Sekunde neu schreiben.
  function tick() {
    for (const el of document.querySelectorAll('[data-seit]')) {
      const s = (Date.now() - Date.parse(el.dataset.seit)) / 1000;
      el.textContent = el.dataset.format === 'kurz' ? dauer(s) : uhr(s);
    }
  }

  const fehlerSeite = (e) => `<div class="karte"><div class="hinweis schlecht">${esc(e.message || e)}</div>
    <div class="formfuss"><button class="knopf zweit" data-act="neu-laden">Nochmal versuchen</button></div></div>`;

  // -------------------------------------------------------------------- Router
  function route() {
    const h = location.hash.replace(/^#\/?/, '');
    const [pfad, query] = h.split('?');
    return { pfad: pfad || '', p: new URLSearchParams(query || '') };
  }
  const gehe = (pfad) => { location.hash = '#/' + pfad; };

  async function zeichnen() {
    const { pfad, p } = route();
    if (!DEMO && pfad === 'einrichten') return viewEinrichten(p);   // auch ohne Anmeldung
    if (!DEMO && !Auth.get()) return viewLogin();
    try {
      if (!S.ich) await ladeIch();
      if (!S.istAdmin && !S.istWerkstatt) return viewKeinZugang();
      const W = {
        '': viewStart, 'stempel-ok': viewStart, stempel: viewStempel, planen: viewPlanen, zeiten: viewZeiten,
        krank: viewKrank, nachtrag: viewNachtrag, urlaub: viewUrlaub, korrektur: viewKorrektur,
        'admin/zeiten': viewAdminZeiten, 'admin/korrigieren': viewAdminKorrigieren,
        'admin/fenster': viewAdminFenster, 'admin/nfc': viewAdminNfc,
      };
      let v = W[pfad] || viewStart;
      if (pfad.startsWith('admin/') && !S.istAdmin) v = viewStart;
      await v(p);
    } catch (e) {
      if (e instanceof NichtAngemeldet) { S.ich = null; return viewLogin(); }
      kopf('Werkstatt', !!pfad);
      zeige(fehlerSeite(e));
    }
  }

  // --------------------------------------------------------------------- Login
  function viewLogin() {
    kopf('Werkstatt');
    zeige(`<div class="karte" style="margin-top:28px">
      <h2>Anmelden</h2>
      <form data-form="login">
        <label class="feld">Name<input name="name" autocomplete="username" autocapitalize="none" required placeholder="Dein Vorname"></label>
        <label class="feld">Passwort<input name="pw" type="password" autocomplete="current-password" required></label>
        <div class="formfuss"><button class="knopf">Anmelden</button></div>
      </form>
      <p class="klein">Du bleibst angemeldet. Passwort vergessen? Frag Lukas.</p></div>`);
  }

  // Erster Besuch über den Link von Lukas: eigenes Passwort aussuchen.
  function viewEinrichten(p) {
    const name = p.get('n') || '';
    kopf('Werkstatt');
    zeige(`<div class="karte" style="margin-top:28px">
      <h2>Willkommen${name ? `, ${esc(name)}` : ''} 👋</h2>
      <p>Such dir ein Passwort aus. Danach kannst du sofort stempeln.</p>
      <form data-form="einrichten" data-code="${esc(p.get('c') || '')}">
        <label class="feld">Dein Name zum Anmelden<input name="name" autocomplete="username" readonly value="${esc(name)}"></label>
        <label class="feld">Neues Passwort (mindestens 8 Zeichen)<input name="pw" type="password" autocomplete="new-password" minlength="8" required></label>
        <label class="feld">Passwort nochmal<input name="pw2" type="password" autocomplete="new-password" minlength="8" required></label>
        <div class="formfuss"><button class="knopf">Speichern und loslegen</button></div>
      </form>
      <p class="klein">Das Passwort kennst nur du. Du bleibst auf diesem Handy angemeldet.</p></div>`);
  }

  function viewKeinZugang() {
    kopf('Werkstatt');
    zeige(`<div class="karte"><div class="hinweis warn">Dein Konto ist nicht für die Werkstatt freigeschaltet. Sag Lukas Bescheid.</div>
      <div class="formfuss"><button class="knopf zweit" data-act="abmelden">Abmelden</button></div></div>`);
  }

  // ---------------------------------------------------- Start (Mitarbeiter/Lukas)
  function viewStart(p) { return S.istAdmin && !S.istWerkstatt ? viewAdminStart(p) : viewMeinStart(p); }

  function statistik(sitz, satz, jetzt = new Date()) {
    const mon1 = new Date(jetzt.getFullYear(), jetzt.getMonth(), 1);
    const wo = montag(jetzt);
    let monat = 0, woche = 0, heute = 0;
    const heuteIso = isoTag(jetzt);
    for (const s of sitz) {
      const st = new Date(s.started_at);
      const d = sek(s);
      if (st >= mon1) monat += d;
      if (st >= wo) woche += d;
      if (isoTag(st) === heuteIso) heute += d;
    }
    const grenze = MINIJOB[jetzt.getFullYear()] || MINIJOB[2027];
    const verdient = (monat / 3600) * satz;
    const restEuro = Math.max(0, grenze - verdient);
    const restStd = Math.max(0, Math.min(MAX_MONAT_STD - monat / 3600, satz ? restEuro / satz : 0));
    return { monat, woche, heute, verdient, grenze, restEuro, restStd };
  }

  function zahlenHtml(z) {
    const wPct = Math.min(100, (z.woche / 3600 / MIN_WOCHE_STD) * 100);
    const mPct = Math.min(100, (z.monat / 3600 / MAX_MONAT_STD) * 100);
    return `<div class="zahlen">
      <div class="zahl"><div class="wert">${dauer(z.woche)}</div><div class="was">Std. diese Woche (Ziel mind. ${MIN_WOCHE_STD})</div>
        <div class="balken ${wPct >= 100 ? 'voll' : ''}"><i style="width:${wPct}%"></i></div></div>
      <div class="zahl"><div class="wert">${dauer(z.monat)}</div><div class="was">Std. im ${MON[new Date().getMonth()]} (höchstens ${MAX_MONAT_STD})</div>
        <div class="balken ${mPct >= 95 ? 'zuviel' : ''}"><i style="width:${mPct}%"></i></div></div>
      <div class="zahl"><div class="wert">${euro(z.verdient)}</div><div class="was">verdient im ${MON[new Date().getMonth()]} (brutto)</div></div>
      <div class="zahl"><div class="wert">${zahl1(z.restStd)}</div><div class="was">Std. gehen diesen Monat noch (Minijob ${z.grenze} €)</div></div>
    </div>`;
  }

  const SCHICHT_STATUS = {
    angefragt: ['wartet auf Lukas', 'warn'], bestaetigt: ['bestätigt', 'gut'], abgelehnt: ['abgelehnt', 'schlecht'],
    abgesagt: ['abgesagt', ''], krank: ['krank', 'schlecht'],
  };
  const schichtChip = (s) => { const [t, c] = SCHICHT_STATUS[s.status] || [s.status, '']; return `<span class="chip ${c}">${t}</span>`; };

  const ANTRAG_ART = { nachtrag: 'Zeit nachtragen', korrektur: 'Zeit korrigieren', ende_nachgetragen: 'Ausstempeln vergessen', krank: 'Krankmeldung', urlaub: 'Urlaub' };
  const ANTRAG_STATUS = { offen: ['wartet auf Lukas', 'warn'], bestaetigt: ['bestätigt', 'gut'], abgelehnt: ['abgelehnt', 'schlecht'], zurueckgezogen: ['zurückgezogen', ''] };
  const antragChip = (a) => {
    if (a.art === 'krank') return a.status === 'offen' ? '<span class="chip warn">noch nicht gesehen</span>' : '<span class="chip gut">Lukas weiß Bescheid</span>';
    const [t, c] = ANTRAG_STATUS[a.status] || [a.status, ''];
    return `<span class="chip ${c}">${t}</span>`;
  };
  function antragText(a) {
    if (a.beginn) {
      const b = new Date(a.beginn), e = new Date(a.ende);
      return `${datumKurz(b)} ${hhmm(b)}–${hhmm(e)} (${dauer((e - b) / 1000)} Std.)`;
    }
    if (a.von_tag) return a.von_tag === a.bis_tag ? tagKurz(a.von_tag) : `${tagKurz(a.von_tag)} – ${tagKurz(a.bis_tag)} (${tageZwischen(a.von_tag, a.bis_tag)} Tage)`;
    return '';
  }

  function uhrKarte(st, mitTag = '') {
    if (!st.offen) {
      return `<div class="karte uhr">
        <div class="zustand">Du bist ausgestempelt</div>
        <div class="zeit aus">0:00:00</div>
        <button class="knopf" data-act="start" data-tag="${esc(mitTag)}">▶&nbsp; Arbeit beginnen</button>
        <p class="klein" style="margin:10px 0 0">Am einfachsten: Handy an den Aufkleber an der Werkstatt-Tür halten.</p></div>`;
    }
    const start = new Date(st.offen.started_at);
    const maxEnde = st.max_ende ? new Date(st.max_ende) : null;
    if (maxEnde && Date.now() > maxEnde.getTime()) {
      const bis = new Date(Math.min(Date.now(), maxEnde.getTime()));
      return `<div class="karte">
        <h2>Ausstempeln vergessen?</h2>
        <p style="margin:0">Deine Uhr läuft seit <b>${datumKurz(start)} ${hhmm(start)}</b>. Wann hast du wirklich aufgehört?</p>
        <form data-form="ende" data-tag="${esc(mitTag)}">
          <label class="feld">Ende<input type="datetime-local" name="ende" required min="${dtLokal(start)}" max="${dtLokal(bis)}" value=""></label>
          <div class="formfuss"><button class="knopf stopp">Ende speichern</button></div>
        </form>
        <p class="klein">Lukas sieht, dass du das Ende selbst eingetragen hast, und schaut kurz drüber.</p></div>`;
    }
    return `<div class="karte uhr">
      <div class="zustand"><span class="punkt"></span>Du arbeitest seit ${hhmm(start)} Uhr</div>
      <div class="zeit" data-seit="${esc(st.offen.started_at)}">${uhr(sek(st.offen))}</div>
      <button class="knopf stopp" data-act="stopp" data-tag="${esc(mitTag)}">■&nbsp; Feierabend</button></div>`;
  }

  async function viewMeinStart() {
    kopf('Werkstatt');
    const jetzt = new Date();
    const von = new Date(Math.min(new Date(jetzt.getFullYear(), jetzt.getMonth(), 1), montag(jetzt)));
    const [st, sitz, schichten, antraege] = await Promise.all([
      api.rpc('werkstatt_stempeln', { p_aktion: 'status' }),
      api.sitzungen(von, plusTage(jetzt, 1), S.uid),
      api.schichten(isoTag(jetzt)),
      api.antraege(),
    ]);
    const z = statistik(sitz, (S.ich.hourly_rate_cents || 0) / 100, jetzt);
    const heute = isoTag(jetzt);
    const krank = antraege.find((a) => a.art === 'krank' && ['offen', 'bestaetigt'].includes(a.status) && a.von_tag <= heute && heute <= a.bis_tag);
    const urlaub = antraege.find((a) => a.art === 'urlaub' && a.status === 'bestaetigt' && a.von_tag <= heute && heute <= a.bis_tag);
    const naechste = schichten.filter((s) => ['angefragt', 'bestaetigt'].includes(s.status)).slice(0, 4);
    const offen = antraege.filter((a) => a.status === 'offen' && a.art !== 'krank');
    const vor3 = Date.now() - 3 * 86400000;
    const neu = [
      ...antraege.filter((a) => a.entschieden_at && Date.parse(a.entschieden_at) > vor3 && ['bestaetigt', 'abgelehnt'].includes(a.status) && a.art !== 'ende_nachgetragen')
        .map((a) => ({ at: a.entschieden_at, text: `${ANTRAG_ART[a.art]} ${antragText(a)}`, ok: a.status === 'bestaetigt', antwort: a.antwort, krank: a.art === 'krank' })),
      ...schichten.filter((s) => s.entschieden_at && Date.parse(s.entschieden_at) > vor3 && ['bestaetigt', 'abgelehnt'].includes(s.status))
        .map((s) => ({ at: s.entschieden_at, text: `Schicht ${tagKurz(s.tag)} ${kurzZeit(s.von)}–${kurzZeit(s.bis)}`, ok: s.status === 'bestaetigt', antwort: s.antwort })),
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 4);

    const heuteGeplant = schichten.filter((s) => s.tag === heute && s.status === 'bestaetigt');

    zeige(`
      <p style="margin:16px 0 0;font-size:22px;font-weight:700">Hallo ${esc(vorname(S.ich.display_name))} 👋</p>
      ${krank ? `<div class="karte"><div class="hinweis schlecht" style="margin:0">🤒 Du bist krank gemeldet bis <b>${tagKurz(krank.bis_tag)}</b> – gute Besserung!</div>
        <div class="knopfreihe"><button class="knopf zweit klein" data-act="gesund" data-id="${krank.id}">Ich bin wieder gesund</button>
        <a class="knopf zweit klein" href="#/krank">Länger krank</a></div></div>` : ''}
      ${urlaub ? `<div class="karte"><div class="hinweis gut" style="margin:0">🌴 Du hast Urlaub bis einschließlich <b>${tagKurz(urlaub.bis_tag)}</b></div></div>` : ''}
      ${uhrKarte(st)}
      ${heuteGeplant.length ? `<div class="hinweis gut">Heute geplant: ${heuteGeplant.map((s) => `${kurzZeit(s.von)}–${kurzZeit(s.bis)}`).join(', ')}</div>` : ''}
      ${neu.length ? `<div class="karte"><h2>Neu von Lukas</h2><ul class="liste">${neu.map((n) => `<li><div class="haupt">
          <div class="zeile1">${n.krank ? '👀 gesehen' : n.ok ? '✅ bestätigt' : '❌ abgelehnt'}</div>
          <div class="zeile2">${esc(n.text)}${n.antwort ? ` – „${esc(n.antwort)}“` : ''}</div></div></li>`).join('')}</ul></div>` : ''}
      <div class="karte"><h2>Deine Zahlen</h2>${zahlenHtml(z)}</div>
      <div class="aktionen">
        <a class="aktion" href="#/planen"><span class="ico">📅</span>Zeit planen<span class="unter">Wann kommst du?</span></a>
        <a class="aktion" href="#/zeiten"><span class="ico">🕒</span>Meine Zeiten<span class="unter">${offen.length ? `${offen.length} wartet auf Lukas` : 'Liste & Korrektur'}</span></a>
        <a class="aktion" href="#/krank"><span class="ico">🤒</span>Krank melden<span class="unter">Lukas wird informiert</span></a>
        <a class="aktion" href="#/nachtrag"><span class="ico">✍️</span>Zeit nachtragen<span class="unter">Stempeln vergessen?</span></a>
        <a class="aktion" href="#/urlaub"><span class="ico">🌴</span>Urlaub<span class="unter">beantragen</span></a>
        <a class="aktion" href="#/planen"><span class="ico">🗓️</span>Nächste Schichten<span class="unter">${naechste.length ? `${tagKurz(naechste[0].tag)} ${kurzZeit(naechste[0].von)}` : 'noch keine geplant'}</span></a>
      </div>
      ${naechste.length ? `<div class="karte"><h2>Geplant</h2><ul class="liste">${naechste.map((s) => `<li><div class="haupt">
          <div class="zeile1">${tagKurz(s.tag)} · ${kurzZeit(s.von)}–${kurzZeit(s.bis)}</div>${s.antwort ? `<div class="zeile2">„${esc(s.antwort)}“</div>` : ''}</div>
          <div class="rechts">${schichtChip(s)}</div></li>`).join('')}</ul></div>` : ''}
      <p style="text-align:center;margin:22px 0"><button class="link" data-act="abmelden">Abmelden</button></p>`);
  }

  // ------------------------------------------------------------ NFC-Aufkleber
  let stempelt = false;
  async function viewStempel(p) {
    if (stempelt) return;            // zweimal schnell hintereinander gezeichnet: nur einmal stempeln
    stempelt = true;
    try { await stempelSeite(p); } finally { stempelt = false; }
  }

  async function stempelSeite(p) {
    const tag = p.get('t') || '';
    // Neu laden darf nicht nochmal stempeln.
    history.replaceState(null, '', location.pathname + location.search + '#/stempel-ok');
    kopf('Stempeluhr', true);

    if (!S.istWerkstatt) {
      const e = await api.einstellungen();
      const ok = e[0] && e[0].tag_code === tag;
      return zeige(`<div class="karte ergebnis"><div class="gross">${ok ? '✅' : '⚠️'}</div>
        <h1>${ok ? 'Aufkleber funktioniert' : 'Aufkleber hat einen alten Code'}</h1>
        <p>${ok ? 'Du bist als Lukas angemeldet, deshalb wurde nicht gestempelt. Beim Mitarbeiter startet hier die Arbeitszeit.' : 'Bitte den Aufkleber neu beschreiben (Menü „NFC-Aufkleber“).'}</p>
        <a class="knopf zweit" href="#/">Zur Übersicht</a></div>`);
    }

    const st = await api.rpc('werkstatt_stempeln', { p_aktion: 'status' });
    if (!st.offen) {
      const r = await api.rpc('werkstatt_stempeln', { p_aktion: 'start', p_tag: tag });
      if (!r.ok) return zeige(`<div class="karte ergebnis"><div class="gross">⚠️</div><h1>Nicht gestempelt</h1><p>${esc(grundText(r.grund))}</p><a class="knopf zweit" href="#/">Zur Übersicht</a></div>`);
      const s = new Date(r.session.started_at);
      return zeige(`<div class="karte ergebnis"><div class="gross">✅</div>
        <h1>Eingestempelt um ${hhmm(s)}</h1>
        <p>Viel Erfolg, ${esc(vorname(S.ich.display_name))}! Wenn du gehst, halte das Handy wieder an den Aufkleber.</p>
        <a class="knopf zweit" href="#/">Zur Übersicht</a></div>`);
    }
    zeige(`${uhrKarte(st, tag).replace('Du arbeitest seit', 'Feierabend? Du arbeitest seit')}
      <p style="text-align:center"><a href="#/">Doch nicht, weiterarbeiten</a></p>`);
  }

  async function nachStopp(r) {
    const s = r.session;
    const d = sek(s);
    const jetzt = new Date();
    const heute = await api.sitzungen(new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate()), plusTage(jetzt, 1), S.uid);
    const summe = heute.reduce((a, x) => a + sek(x), 0);
    kopf('Stempeluhr', true);
    zeige(`<div class="karte ergebnis"><div class="gross">👋</div>
      <h1>Ausgestempelt um ${hhmm(new Date(s.ended_at))}</h1>
      <p>Diesmal ${dauer(d)} Std.${summe > d + 30 ? `, heute zusammen ${dauer(summe)} Std.` : ''} Schönen Feierabend!</p>
      ${r.quelle === 'nachgetragen' ? '<div class="hinweis">Lukas schaut kurz über das selbst eingetragene Ende.</div>' : ''}
      <div class="formfuss"><a class="knopf zweit" href="#/">Zur Übersicht</a></div></div>`);
  }

  // ------------------------------------------------------------------ Planen
  async function viewPlanen() {
    kopf('Zeit planen', true);
    const jetzt = new Date();
    const heute = isoTag(jetzt);
    const [fenster, sperren, schichten, antraege] = await Promise.all([
      api.fenster(), api.sperren(heute), api.schichten(heute), api.antraege(),
    ]);
    const abwesend = antraege.filter((a) => ['krank', 'urlaub'].includes(a.art) && ['offen', 'bestaetigt'].includes(a.status));
    let html = '';
    for (let i = 0; i < PLAN_TAGE; i++) {
      const d = plusTage(new Date(jetzt.getFullYear(), jetzt.getMonth(), jetzt.getDate()), i);
      const iso = isoTag(d);
      const wt = isoWt(d);
      const sperre = sperren.find((s) => s.von <= iso && iso <= s.bis);
      const weg = abwesend.find((a) => a.von_tag <= iso && iso <= a.bis_tag);
      const fen = fenster.filter((f) => f.wochentag === wt);
      const offenFrei = fenster.length === 0;
      const meine = schichten.filter((s) => s.tag === iso && s.status !== 'abgesagt');
      let frei = '';
      if (sperre) frei = `<div class="zu">Werkstatt zu${sperre.grund ? ` (${esc(sperre.grund)})` : ''}</div>`;
      else if (weg) frei = `<div class="zu">${weg.art === 'krank' ? 'Krank gemeldet' : 'Urlaub'}</div>`;
      else if (offenFrei) frei = '<div class="fenster">Frei nach Absprache</div>';
      else if (!fen.length) frei = '<div class="zu">Keine freie Zeit</div>';
      else frei = `<div class="fenster">Frei: ${fen.map((f) => `${kurzZeit(f.von)}–${kurzZeit(f.bis)}`).join(', ')}</div>`;
      const kannPlanen = !sperre && !weg && (offenFrei || fen.length);
      const vorschlag = fen[0] || { von: '15:00', bis: '18:00' };
      html += `<div class="tag">
        <div class="tagname"><span>${i === 0 ? 'Heute' : i === 1 ? 'Morgen' : WT_ISO[wt]}, ${pad(d.getDate())}.${pad(d.getMonth() + 1)}.</span>
          ${kannPlanen ? `<button class="link" data-act="plan-auf" data-tag="${iso}">+ Eintragen</button>` : ''}</div>
        ${frei}
        ${meine.length ? `<div class="meine">${meine.map((s) => `<div><span>${kurzZeit(s.von)}–${kurzZeit(s.bis)} ${schichtChip(s)}${s.antwort && s.status !== 'krank' ? `<br><span class="klein">„${esc(s.antwort)}“</span>` : ''}</span>
          ${['angefragt', 'bestaetigt'].includes(s.status) ? `<button class="link rot" data-act="absagen" data-id="${s.id}">Absagen</button>` : ''}</div>`).join('')}</div>` : ''}
        <form data-form="schicht" data-tag="${iso}" hidden>
          <div class="zwei">
            <label class="feld">Von<input type="time" name="von" step="900" required value="${kurzZeit(vorschlag.von)}"></label>
            <label class="feld">Bis<input type="time" name="bis" step="900" required value="${kurzZeit(vorschlag.bis)}"></label>
          </div>
          <label class="feld">Notiz (optional)<input name="notiz" maxlength="300" placeholder="z. B. Akkutausch 13 Pro"></label>
          <div class="formfuss"><button class="knopf klein">Bei Lukas anfragen</button></div>
        </form></div>`;
    }
    zeige(`<div class="karte"><h2>Wann kommst du?</h2>
      <p class="klein" style="margin:-4px 0 12px">Trag ein, wann du in der Werkstatt arbeiten willst. Lukas bestätigt es. So ist es abgesprochen.</p>
      ${html}</div>`);
  }

  // ------------------------------------------------------------- Meine Zeiten
  function monatAus(p) {
    const m = p.get('m');
    const jetzt = new Date();
    const [y, mo] = m && /^\d{4}-\d{2}$/.test(m) ? m.split('-').map(Number) : [jetzt.getFullYear(), jetzt.getMonth() + 1];
    return { von: new Date(y, mo - 1, 1), bis: new Date(y, mo, 1), y, mo };
  }
  const monatLink = (basis, y, mo, extra = '') => { const d = new Date(y, mo - 1, 1); return `#/${basis}?m=${d.getFullYear()}-${pad(d.getMonth() + 1)}${extra}`; };

  function quellenChip(s, stempelMap) {
    if (!s.ended_at) return '<span class="chip gut">läuft</span>';
    if (s.corrects_session_id) return '<span class="chip blau">korrigiert</span>';
    if (/^Nachtrag/.test(s.note || '')) return '<span class="chip">Nachtrag</span>';
    const st = stempelMap[s.id] || {};
    const q1 = st.start, q2 = st.stopp;
    if (q2 === 'nachgetragen') return '<span class="chip warn">Ende selbst eingetragen</span>';
    if (q2 === 'lukas') return '<span class="chip blau">von Lukas beendet</span>';
    if (q1 === 'nfc' && q2 === 'nfc') return '<span class="chip">NFC</span>';
    if (q1 || q2) return `<span class="chip">${q1 === 'nfc' ? 'NFC' : 'App'} / ${q2 === 'nfc' ? 'NFC' : q2 ? 'App' : '…'}</span>`;
    return '';
  }

  function zeitenListe(sitz, stempelMap, { korrektur, admin } = {}) {
    if (!sitz.length) return '<p class="leer">Keine Zeiten in diesem Monat.</p>';
    const tage = {};
    for (const s of sitz) (tage[isoTag(new Date(s.started_at))] ||= []).push(s);
    return Object.keys(tage).sort().reverse().map((t) => {
      const liste = tage[t].sort((a, b) => a.started_at.localeCompare(b.started_at));
      const summe = liste.reduce((a, s) => a + sek(s), 0);
      return `<div class="tagkopf">${tagKurz(t)} · ${dauer(summe)} Std.</div><ul class="liste">${liste.map((s) => {
        const b = new Date(s.started_at);
        const e = s.ended_at ? new Date(s.ended_at) : null;
        const alt = Date.now() - b.getTime() > 31 * 86400000;
        return `<li><div class="haupt"><div class="zeile1">${hhmm(b)} – ${e ? hhmm(e) : '…'}</div>
          <div class="zeile2">${quellenChip(s, stempelMap)}${admin && s.note ? ` <span class="klein">${esc(s.note)}</span>` : ''}</div></div>
          <div class="rechts">${e ? dauer(sek(s)) : `<span data-seit="${esc(s.started_at)}" data-format="kurz">${dauer(sek(s))}</span>`}<br>
          ${admin ? `<button class="link" data-act="gehe" data-ziel="admin/korrigieren?id=${s.id}">${e ? 'Ändern' : 'Beenden'}</button>`
            : (korrektur && e && !alt && !korrektur.has(s.id) ? `<button class="link" data-act="gehe" data-ziel="korrektur?id=${s.id}">Falsch?</button>` : '')}</div></li>`;
      }).join('')}</ul>`;
    }).join('');
  }

  async function viewZeiten(p) {
    kopf('Meine Zeiten', true);
    const m = monatAus(p);
    const [sitz, antraege] = await Promise.all([api.sitzungen(m.von, m.bis, S.uid), api.antraege()]);
    const stempel = await api.stempel(sitz.map((s) => s.id));
    const sm = {};
    for (const x of stempel) (sm[x.session_id] ||= {})[x.aktion] = x.quelle;
    const summe = sitz.reduce((a, s) => a + sek(s), 0);
    const satz = (S.ich.hourly_rate_cents || 0) / 100;
    const offeneKorr = new Set(antraege.filter((a) => a.art === 'korrektur' && a.status === 'offen').map((a) => a.session_id));
    const offen = antraege.filter((a) => a.status === 'offen' && a.art !== 'krank');
    const verlauf = antraege.filter((a) => a.status !== 'offen' || a.art === 'krank').slice(0, 12);
    zeige(`
      ${offen.length ? `<div class="karte"><h2>Wartet auf Lukas</h2>${offen.map((a) => `<div class="anfrage">
        <div class="kopfzeile"><b>${ANTRAG_ART[a.art]}</b>${antragChip(a)}</div>
        <div class="text">${antragText(a)}</div>${a.grund ? `<div class="grund">${esc(a.grund)}</div>` : ''}
        ${['nachtrag', 'korrektur', 'urlaub'].includes(a.art) ? `<button class="link rot" data-act="zurueckziehen" data-id="${a.id}">Zurückziehen</button>` : ''}</div>`).join('')}</div>` : ''}
      <div class="karte">
        <h2><a href="${monatLink('zeiten', m.y, m.mo - 1)}" style="text-decoration:none">‹</a>&nbsp; ${MON[m.mo - 1]} ${m.y} &nbsp;<a href="${monatLink('zeiten', m.y, m.mo + 1)}" style="text-decoration:none">›</a>
          <span class="neben">${dauer(summe)} Std. · ${euro((summe / 3600) * satz)}</span></h2>
        ${zeitenListe(sitz, sm, { korrektur: offeneKorr })}
        <div class="formfuss"><a class="knopf zweit klein" href="#/nachtrag">+ Vergessene Zeit nachtragen</a></div>
      </div>
      ${verlauf.length ? `<div class="karte"><h2>Deine Anträge</h2>${verlauf.map((a) => `<div class="anfrage">
        <div class="kopfzeile"><b>${ANTRAG_ART[a.art]}</b>${antragChip(a)}</div>
        <div class="text">${antragText(a)}</div>${a.antwort ? `<div class="grund">Lukas: „${esc(a.antwort)}“</div>` : ''}</div>`).join('')}</div>` : ''}`);
  }

  // --------------------------------------------------------------- Formulare
  function viewKrank() {
    kopf('Krank melden', true);
    const h = isoTag(new Date());
    zeige(`<div class="karte"><h2>Krank melden</h2>
      <form data-form="krank">
        <div class="zwei">
          <label class="feld">Ab<input type="date" name="von" required value="${h}"></label>
          <label class="feld">Voraussichtlich bis<input type="date" name="bis" required value="${h}"></label>
        </div>
        <label class="check"><input type="checkbox" name="attest"> Ich war beim Arzt / bin krankgeschrieben</label>
        <label class="feld">Nachricht an Lukas (optional, keine Diagnose nötig)<textarea name="grund" maxlength="500"></textarea></label>
        <div class="formfuss"><button class="knopf">Krankmeldung senden</button></div>
      </form>
      <div class="hinweis">Deine geplanten Schichten in der Zeit werden automatisch abgesagt.
      Bist du länger als 3 Tage krank, brauchst du eine Krankschreibung vom Arzt (Vertrag § 10).</div></div>`);
  }

  function viewNachtrag() {
    kopf('Zeit nachtragen', true);
    zeige(`<div class="karte"><h2>Stempeln vergessen?</h2>
      <form data-form="nachtrag">
        <label class="feld">Tag<input type="date" name="tag" required value="${isoTag(new Date())}" max="${isoTag(new Date())}"></label>
        <div class="zwei">
          <label class="feld">Von<input type="time" name="von" required></label>
          <label class="feld">Bis<input type="time" name="bis" required></label>
        </div>
        <label class="feld">Warum nicht gestempelt?<textarea name="grund" required maxlength="500" placeholder="z. B. Handy war leer"></textarea></label>
        <div class="formfuss"><button class="knopf">An Lukas schicken</button></div>
      </form>
      <div class="hinweis">Die Zeit zählt, sobald Lukas sie bestätigt hat. Bitte innerhalb von 7 Tagen nachtragen.</div></div>`);
  }

  function viewUrlaub() {
    kopf('Urlaub', true);
    const morgen = isoTag(plusTage(new Date(), 1));
    zeige(`<div class="karte"><h2>Urlaub beantragen</h2>
      <form data-form="urlaub">
        <div class="zwei">
          <label class="feld">Von<input type="date" name="von" required value="${morgen}" min="${isoTag(new Date())}"></label>
          <label class="feld">Bis<input type="date" name="bis" required value="${morgen}" min="${isoTag(new Date())}"></label>
        </div>
        <label class="feld">Notiz (optional)<input name="grund" maxlength="300"></label>
        <div class="formfuss"><button class="knopf">Bei Lukas beantragen</button></div>
      </form>
      <div class="hinweis">Bitte rechtzeitig vorher beantragen (Vertrag § 9). Geplante Schichten in der Zeit werden abgesagt, wenn Lukas zustimmt.</div></div>`);
  }

  async function viewKorrektur(p) {
    kopf('Zeit korrigieren', true);
    const id = p.get('id');
    const [s] = await api.sitzungenIds(id ? [id] : []);
    if (!s || s.user_id !== S.uid) return zeige(fehlerSeite(new Error('Diese Zeit gibt es nicht.')));
    const b = new Date(s.started_at), e = new Date(s.ended_at);
    zeige(`<div class="karte"><h2>Zeit korrigieren</h2>
      <p style="margin:0">Gestempelt: <b>${datumKurz(b)} ${hhmm(b)}–${hhmm(e)}</b> (${dauer(sek(s))} Std.)</p>
      <form data-form="korrektur" data-id="${s.id}" data-tag="${isoTag(b)}">
        <div class="zwei">
          <label class="feld">Richtig von<input type="time" name="von" required value="${hhmm(b)}"></label>
          <label class="feld">Richtig bis<input type="time" name="bis" required value="${hhmm(e)}"></label>
        </div>
        <label class="feld">Was war falsch?<textarea name="grund" required maxlength="500" placeholder="z. B. zu spät eingestempelt, war schon um 15 Uhr da"></textarea></label>
        <div class="formfuss"><button class="knopf">An Lukas schicken</button></div>
      </form></div>`);
  }

  // =========================================================== Lukas (Admin)
  async function viewAdminStart() {
    kopf('Werkstatt · Lukas');
    const jetzt = new Date();
    const von = new Date(Math.min(new Date(jetzt.getFullYear(), jetzt.getMonth(), 1), montag(jetzt)));
    const [offene, antraege, schichten, sitz] = await Promise.all([
      api.offene(), api.antraege(), api.schichten(isoTag(jetzt)), api.sitzungen(von, plusTage(jetzt, 1)),
    ]);
    const einst = await api.einstellungen().catch(() => []);
    const maxStd = Number((einst[0] && einst[0].max_stunden) || 10);
    const offenA = antraege.filter((a) => a.status === 'offen');
    const offenS = schichten.filter((s) => s.status === 'angefragt');
    const bezugIds = [...new Set(offenA.filter((a) => a.session_id).map((a) => a.session_id))];
    const [bezug, stempelOffen] = await Promise.all([api.sitzungenIds(bezugIds), api.stempel(offene.map((s) => s.id))]);
    const bez = Object.fromEntries(bezug.map((s) => [s.id, s]));
    const quelleStart = Object.fromEntries(stempelOffen.filter((x) => x.aktion === 'start').map((x) => [x.session_id, x.quelle]));
    const name = (uid) => esc(vorname(S.namen[uid] || 'Unbekannt'));
    const leute = S.personen.length ? S.personen : [...new Set(sitz.map((s) => s.user_id))];

    const da = leute.map((uid) => {
      const o = offene.find((s) => s.user_id === uid);
      if (!o) return `<li><div class="haupt"><div class="zeile1">⚪ ${name(uid)}</div><div class="zeile2">nicht eingestempelt</div></div></li>`;
      const zuLang = sek(o) > maxStd * 3600;
      return `<li><div class="haupt"><div class="zeile1">🟢 ${name(uid)} arbeitet</div>
        <div class="zeile2">seit ${datumKurz(new Date(o.started_at))} ${hhmm(new Date(o.started_at))} · ${quelleStart[o.id] === 'nfc' ? 'per NFC' : 'per App'}</div>
        ${zuLang ? '<div class="hinweis warn">Läuft über 10 Std. – vermutlich Ausstempeln vergessen.</div>' : ''}</div>
        <div class="rechts"><span data-seit="${esc(o.started_at)}" data-format="kurz">${dauer(sek(o))}</span><br>
        <button class="link" data-act="gehe" data-ziel="admin/korrigieren?id=${o.id}">Beenden</button></div></li>`;
    }).join('');

    const knoepfe = (was, id, ja = 'Bestätigen', nein = 'Ablehnen') => `
      <input class="antwort" data-antwort="${id}" placeholder="Antwort (optional)" maxlength="300">
      <div class="knopfreihe"><button class="knopf klein" data-act="entscheiden" data-was="${was}" data-id="${id}" data-ok="1">${ja}</button>
      ${nein ? `<button class="knopf zweit klein" data-act="entscheiden" data-was="${was}" data-id="${id}" data-ok="0">${nein}</button>` : ''}</div>`;

    const items = [
      ...offenS.map((s) => ({ at: s.created_at, html: `<div class="anfrage">
        <div class="kopfzeile"><b>📅 ${name(s.user_id)} möchte kommen</b><span class="chip warn">Schicht</span></div>
        <div class="text">${tagKurz(s.tag)} · ${kurzZeit(s.von)}–${kurzZeit(s.bis)}</div>${s.notiz ? `<div class="grund">${esc(s.notiz)}</div>` : ''}
        ${knoepfe('schicht', s.id)}</div>` })),
      ...offenA.map((a) => {
        let text = antragText(a), extra = '', k = knoepfe('antrag', a.id);
        if (a.art === 'korrektur' && bez[a.session_id]) {
          const o = bez[a.session_id];
          text = `gestempelt ${datumKurz(new Date(o.started_at))} ${hhmm(new Date(o.started_at))}–${hhmm(new Date(o.ended_at))} → richtig ${hhmm(new Date(a.beginn))}–${hhmm(new Date(a.ende))} (${dauer((Date.parse(a.ende) - Date.parse(a.beginn)) / 1000)} Std.)`;
        }
        if (a.art === 'krank') { extra = `<div class="text">Krankschreibung: ${a.attest ? 'ja' : 'noch nicht'}</div>`; k = knoepfe('antrag', a.id, 'Gesehen', ''); }
        if (a.art === 'ende_nachgetragen') {
          k = `<div class="knopfreihe"><button class="knopf klein" data-act="entscheiden" data-was="antrag" data-id="${a.id}" data-ok="1">Passt</button>
            <button class="knopf zweit klein" data-act="gehe" data-ziel="admin/korrigieren?id=${a.session_id}">Ende ändern</button></div>`;
        }
        const ico = { nachtrag: '✍️', korrektur: '🛠️', ende_nachgetragen: '⏰', krank: '🤒', urlaub: '🌴' }[a.art];
        return { at: a.created_at, html: `<div class="anfrage">
          <div class="kopfzeile"><b>${ico} ${name(a.user_id)}: ${ANTRAG_ART[a.art]}</b></div>
          <div class="text">${text}</div>${extra}${a.grund ? `<div class="grund">${esc(a.grund)}</div>` : ''}${k}</div>` };
      }),
    ].sort((a, b) => a.at.localeCompare(b.at));

    const stunden = leute.map((uid) => {
      const z = statistik(sitz.filter((s) => s.user_id === uid), S.satz[uid] || 0, jetzt);
      return `<li><div class="haupt"><div class="zeile1">${name(uid)}</div>
        <div class="zeile2">Woche ${dauer(z.woche)} Std. · ${MON[jetzt.getMonth()]} ${dauer(z.monat)} Std. = ${euro(z.verdient)}</div>
        <div class="klein">bis zur Minijob-Grenze noch ${euro(z.restEuro)} (≈ ${zahl1(z.restStd)} Std.)</div></div>
        <div class="rechts"><button class="link" data-act="gehe" data-ziel="admin/zeiten?u=${uid}">Zeiten</button></div></li>`;
    }).join('');

    const bald = schichten.filter((s) => ['bestaetigt', 'krank', 'abgesagt'].includes(s.status) && s.tag <= isoTag(plusTage(jetzt, 14)));

    zeige(`
      <div class="karte"><h2>Gerade da</h2><ul class="liste">${da || '<li class="leer">Noch niemand in der Werkstatt eingetragen.</li>'}</ul></div>
      <div class="karte"><h2>Zu erledigen ${items.length ? `<span class="neben chip warn">${items.length}</span>` : ''}</h2>
        ${items.length ? items.map((i) => i.html).join('') : '<p class="leer">Nichts offen. 👍</p>'}</div>
      <div class="karte"><h2>Stunden</h2><ul class="liste">${stunden || '<li class="leer">–</li>'}</ul></div>
      <div class="karte"><h2>Nächste 14 Tage</h2>${bald.length ? `<ul class="liste">${bald.map((s) => `<li><div class="haupt">
        <div class="zeile1">${tagKurz(s.tag)} · ${kurzZeit(s.von)}–${kurzZeit(s.bis)}</div><div class="zeile2">${name(s.user_id)}${s.notiz ? ` · ${esc(s.notiz)}` : ''}</div></div>
        <div class="rechts">${schichtChip(s)}</div></li>`).join('')}</ul>` : '<p class="leer">Nichts geplant.</p>'}</div>
      <div class="aktionen">
        <a class="aktion" href="#/admin/fenster"><span class="ico">🗓️</span>Freie Zeiten<span class="unter">wann die Werkstatt frei ist</span></a>
        <a class="aktion" href="#/admin/nfc"><span class="ico">📲</span>NFC-Aufkleber<span class="unter">Link & neuer Code</span></a>
      </div>
      <p style="text-align:center;margin:22px 0"><button class="link" data-act="abmelden">Abmelden</button></p>`);
  }

  async function viewAdminZeiten(p) {
    kopf('Werkstatt-Zeiten', true);
    const m = monatAus(p);
    const uid = p.get('u') || S.personen[0];
    const sitz = await api.sitzungen(m.von, m.bis, uid);
    const stempel = await api.stempel(sitz.map((s) => s.id));
    const sm = {};
    for (const x of stempel) (sm[x.session_id] ||= {})[x.aktion] = x.quelle;
    const summe = sitz.reduce((a, s) => a + sek(s), 0);
    const extra = `&u=${uid}`;
    zeige(`<div class="karte">
      <h2><a href="${monatLink('admin/zeiten', m.y, m.mo - 1, extra)}" style="text-decoration:none">‹</a>&nbsp; ${esc(S.namen[uid] || '')} · ${MON[m.mo - 1]} ${m.y} &nbsp;<a href="${monatLink('admin/zeiten', m.y, m.mo + 1, extra)}" style="text-decoration:none">›</a>
        <span class="neben">${dauer(summe)} Std. · ${euro((summe / 3600) * (S.satz[uid] || 0))}</span></h2>
      ${zeitenListe(sitz, sm, { admin: true })}
      <p class="klein">Abgerechnet wird am Monatsende wie bei Felix und Fabian: <code>python3 lohn/abrechnung.py monat ${m.y}-${pad(m.mo)}</code></p></div>`);
  }

  async function viewAdminKorrigieren(p) {
    kopf('Zeit ändern', true);
    const [s] = await api.sitzungenIds([p.get('id')].filter(Boolean));
    if (!s) return zeige(fehlerSeite(new Error('Diese Zeit gibt es nicht.')));
    const b = new Date(s.started_at);
    if (!s.ended_at) {
      return zeige(`<div class="karte"><h2>Laufende Uhr beenden</h2>
        <p style="margin:0">${esc(S.namen[s.user_id] || '')} ist eingestempelt seit <b>${datumKurz(b)} ${hhmm(b)}</b>.</p>
        <form data-form="admin-korr" data-id="${s.id}" data-offen="1" data-beginn="${esc(s.started_at)}">
          <label class="feld">Ende<input type="datetime-local" name="ende" required min="${dtLokal(b)}" max="${dtLokal(new Date())}" value="${dtLokal(new Date(Math.min(Date.now(), b.getTime() + 4 * 3600000)))}"></label>
          <label class="feld">Grund<input name="grund" required maxlength="300" placeholder="z. B. Ausstempeln vergessen, war um 19 Uhr weg"></label>
          <div class="formfuss"><button class="knopf stopp">Beenden</button></div></form></div>`);
    }
    const e = new Date(s.ended_at);
    zeige(`<div class="karte"><h2>Zeit ändern</h2>
      <p style="margin:0">${esc(S.namen[s.user_id] || '')}: <b>${datumKurz(b)} ${hhmm(b)}–${hhmm(e)}</b> (${dauer(sek(s))} Std.)</p>
      ${s.note ? `<p class="klein">${esc(s.note)}</p>` : ''}
      <form data-form="admin-korr" data-id="${s.id}">
        <label class="feld">Tag<input type="date" name="tag" required value="${isoTag(b)}"></label>
        <div class="zwei">
          <label class="feld">Von<input type="time" name="von" required value="${hhmm(b)}"></label>
          <label class="feld">Bis<input type="time" name="bis" required value="${hhmm(e)}"></label>
        </div>
        <label class="feld">Grund (steht im Nachweis)<input name="grund" required maxlength="300"></label>
        <div class="formfuss"><button class="knopf">Speichern</button></div>
      </form>
      <div class="formfuss"><button class="knopf zweit klein" data-act="streichen" data-id="${s.id}" data-beginn="${esc(s.started_at)}">Ganz streichen (zählt 0 Min.)</button></div>
      <p class="klein">Die alte Zeit bleibt im Hintergrund stehen (Nachweis nach § 17 MiLoG), gezählt wird nur die neue.</p></div>`);
  }

  async function viewAdminFenster() {
    kopf('Freie Zeiten', true);
    const heute = isoTag(new Date());
    const [fenster, sperren] = await Promise.all([api.fenster(), api.sperren(heute)]);
    let wochen = '';
    for (let wt = 1; wt <= 7; wt++) {
      const f = fenster.filter((x) => x.wochentag === wt);
      wochen += `<li><div class="haupt"><div class="zeile1">${WT_ISO[wt]}</div>
        <div class="zeile2">${f.length ? f.map((x) => `${kurzZeit(x.von)}–${kurzZeit(x.bis)} <button class="link rot" data-act="fenster-weg" data-id="${x.id}">✕</button>`).join(' &nbsp; ') : '<span class="klein">keine freie Zeit</span>'}</div></div></li>`;
    }
    zeige(`<div class="karte"><h2>Jede Woche frei</h2>
        ${fenster.length ? '' : '<div class="hinweis">Noch nichts eingetragen: Dein Mitarbeiter darf dann jede Zeit anfragen, du bestätigst einzeln.</div>'}
        <ul class="liste">${wochen}</ul>
        <form data-form="fenster">
          <div class="drei">
            <label class="feld">Tag<select name="wt">
              <option value="1-5">Mo–Fr</option><option value="1-6">Mo–Sa</option>
              ${[1, 2, 3, 4, 5, 6, 7].map((w) => `<option value="${w}">${WT_ISO[w]}</option>`).join('')}</select></label>
            <label class="feld">Von<input type="time" name="von" required value="14:00" step="900"></label>
            <label class="feld">Bis<input type="time" name="bis" required value="20:00" step="900"></label>
          </div>
          <div class="formfuss"><button class="knopf klein">+ Hinzufügen</button></div></form></div>
      <div class="karte"><h2>Werkstatt zu (einzelne Tage)</h2>
        ${sperren.length ? `<ul class="liste">${sperren.map((s) => `<li><div class="haupt"><div class="zeile1">${s.von === s.bis ? tagKurz(s.von) : `${tagKurz(s.von)} – ${tagKurz(s.bis)}`}</div>
          <div class="zeile2">${esc(s.grund)}</div></div><div class="rechts"><button class="link rot" data-act="sperre-weg" data-id="${s.id}">Löschen</button></div></li>`).join('')}</ul>` : '<p class="leer">Keine.</p>'}
        <form data-form="sperre">
          <div class="zwei"><label class="feld">Von<input type="date" name="von" required value="${heute}"></label>
          <label class="feld">Bis<input type="date" name="bis" required value="${heute}"></label></div>
          <label class="feld">Grund (sieht der Mitarbeiter)<input name="grund" maxlength="100" placeholder="z. B. Familienbesuch"></label>
          <div class="formfuss"><button class="knopf klein">+ Tage sperren</button></div></form>
        <p class="klein">Schon bestätigte Schichten an gesperrten Tagen bleiben bestehen. Sag dann kurz Bescheid.</p></div>`);
  }

  async function viewAdminNfc() {
    kopf('NFC-Aufkleber', true);
    const e = await api.einstellungen();
    const code = e[0] ? e[0].tag_code : '';
    const basis = CFG.BASIS_URL || (location.origin + location.pathname);
    const url = `${basis}#/stempel?t=${code}`;
    zeige(`<div class="karte"><h2>Link für den Aufkleber</h2>
      <div class="code" id="nfc-url">${esc(url)}</div>
      <div class="knopfreihe"><button class="knopf klein" data-act="kopieren" data-text="${esc(url)}">Link kopieren</button></div>
      <ol class="schritte">
        <li>App <b>„NFC Tools“</b> (kostenlos) auf dein iPhone laden.</li>
        <li><b>Schreiben</b> → <b>Datensatz hinzufügen</b> → <b>URL / URI</b> → Link einfügen → OK.</li>
        <li><b>Schreiben</b> tippen und das iPhone oben an den Aufkleber halten.</li>
        <li>Optional: <b>Weitere Optionen → Sperren</b>, dann kann niemand den Aufkleber überschreiben (geht nicht rückgängig).</li>
        <li>Testen: Aufkleber mit deinem Handy antippen. Bei dir steht dann „Aufkleber funktioniert“, gestempelt wird nur beim Mitarbeiter.</li>
      </ol></div>
      <div class="karte"><h2>Neuer Code</h2>
        <p style="margin:0 0 10px">Wenn der Link irgendwo gelandet ist, wo er nicht hingehört: neuen Code erzeugen und den Aufkleber neu beschreiben. Der alte Aufkleber stempelt dann nicht mehr.</p>
        <button class="knopf zweit klein" data-act="tag-neu">Neuen Code erzeugen</button></div>`);
  }

  // ------------------------------------------------------------------ Aktionen
  async function schicke(fn, knopf) {
    if (knopf) knopf.disabled = true;
    try { return await fn(); } catch (e) {
      if (e instanceof NichtAngemeldet) { S.ich = null; viewLogin(); return null; }
      toast(e.message || String(e), true);
      return null;
    } finally { if (knopf) knopf.disabled = false; }
  }

  async function stempeln(aktion, tag, ende, knopf) {
    const r = await schicke(() => api.rpc('werkstatt_stempeln', { p_aktion: aktion, p_tag: tag || null, p_ende: ende || null }), knopf);
    if (!r) return;
    if (!r.ok) {
      if (r.grund === 'ende_noetig') return zeichnen();
      return toast(grundText(r.grund), true);
    }
    if (aktion === 'start') { toast(`Eingestempelt um ${hhmm(new Date(r.session.started_at))}`); return zeichnen(); }
    return nachStopp(r);
  }

  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-act]');
    if (!el) return;
    const a = el.dataset.act;
    if (a === 'zurueck') { if (['korrektur', 'admin/korrigieren'].includes(route().pfad) && history.length > 1) history.back(); else gehe(''); return; }
    if (a === 'gehe') return gehe(el.dataset.ziel);
    if (a === 'neu-laden') return zeichnen();
    if (a === 'abmelden') { if (DEMO) return toast('In der Demo gibt es kein Abmelden.'); await Auth.logout(); S.ich = null; return viewLogin(); }
    if (a === 'start') return stempeln('start', el.dataset.tag, null, el);
    if (a === 'stopp') return stempeln('stopp', el.dataset.tag, null, el);
    if (a === 'plan-auf') {
      const f = document.querySelector(`form[data-form="schicht"][data-tag="${el.dataset.tag}"]`);
      f.hidden = !f.hidden;
      return;
    }
    if (a === 'absagen') {
      const grund = prompt('Schicht absagen. Grund für Lukas (optional):', '');
      if (grund === null) return;
      const r = await schicke(() => api.rpc('werkstatt_schicht_absagen', { p_id: el.dataset.id, p_grund: grund }), el);
      if (r) { r.ok ? toast('Abgesagt. Lukas wird informiert.') : toast(grundText(r.grund), true); zeichnen(); }
      return;
    }
    if (a === 'gesund') {
      const r = await schicke(() => api.rpc('werkstatt_gesund', { p_id: el.dataset.id }), el);
      if (r) { r.ok ? toast('Schön, dass du wieder fit bist!') : toast(grundText(r.grund), true); zeichnen(); }
      return;
    }
    if (a === 'zurueckziehen') {
      if (!confirm('Antrag wirklich zurückziehen?')) return;
      const r = await schicke(() => api.rpc('werkstatt_antrag_zurueckziehen', { p_id: el.dataset.id }), el);
      if (r) { r.ok ? toast('Zurückgezogen.') : toast(grundText(r.grund), true); zeichnen(); }
      return;
    }
    if (a === 'entscheiden') {
      const inp = document.querySelector(`[data-antwort="${el.dataset.id}"]`);
      const r = await schicke(() => api.rpc('werkstatt_entscheiden', {
        p_was: el.dataset.was, p_id: el.dataset.id, p_ok: el.dataset.ok === '1', p_antwort: inp ? inp.value : '',
      }), el);
      if (r) { r.ok ? toast(el.dataset.ok === '1' ? 'Erledigt ✓' : 'Abgelehnt.') : toast(grundText(r.grund), true); zeichnen(); }
      return;
    }
    if (a === 'streichen') {
      const grund = prompt('Zeit ganz streichen. Grund (steht im Nachweis):', 'versehentlich eingestempelt');
      if (!grund) return;
      const r = await schicke(() => api.rpc('werkstatt_korrigieren', { p_session_id: el.dataset.id, p_beginn: el.dataset.beginn, p_ende: el.dataset.beginn, p_grund: grund }), el);
      if (r) { if (r.ok) { toast('Gestrichen.'); history.back(); } else toast(grundText(r.grund), true); }
      return;
    }
    if (a === 'fenster-weg') { if (await schicke(() => api.fensterWeg(el.dataset.id), el) !== null) zeichnen(); return; }
    if (a === 'sperre-weg') { if (await schicke(() => api.sperreWeg(el.dataset.id), el) !== null) zeichnen(); return; }
    if (a === 'kopieren') {
      try { await navigator.clipboard.writeText(el.dataset.text); toast('Kopiert.'); } catch (_) { toast('Kopieren ging nicht. Link lange drücken und kopieren.', true); }
      return;
    }
    if (a === 'tag-neu') {
      if (!confirm('Neuen Code erzeugen? Der alte Aufkleber stempelt danach nicht mehr.')) return;
      if (await schicke(() => api.rpc('werkstatt_tag_neu'), el)) { toast('Neuer Code. Jetzt den Aufkleber neu beschreiben.'); zeichnen(); }
    }
  });

  document.addEventListener('submit', async (ev) => {
    const f = ev.target.closest('form[data-form]');
    if (!f) return;
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(f).entries());
    const knopf = f.querySelector('button');
    const art = f.dataset.form;
    const fertig = (r, text, ziel = '') => {
      if (!r) return;
      if (!r.ok) return toast(grundText(r.grund), true);
      toast(text);
      gehe(ziel);
    };

    if (art === 'einrichten') {
      if (d.pw !== d.pw2) return toast('Die beiden Passwörter sind nicht gleich.', true);
      knopf.disabled = true;
      try {
        await Auth.einrichten(f.dataset.code, d.pw);
        S.uid = Auth.get().user_id; S.ich = null;
        history.replaceState(null, '', location.pathname + location.search + '#/');
        toast('Fertig! Du bist angemeldet.');
        zeichnen();
      } catch (e) { toast(e.message, true); knopf.disabled = false; }
      return;
    }
    if (art === 'login') {
      knopf.disabled = true;
      try { await Auth.login(d.name, d.pw); S.uid = Auth.get().user_id; S.ich = null; await zeichnen(); } catch (e) { toast(e.message, true); } finally { knopf.disabled = false; }
      return;
    }
    if (art === 'ende') return stempeln('stopp', f.dataset.tag, new Date(d.ende).toISOString(), knopf);
    if (art === 'schicht') {
      if (d.von >= d.bis) return toast('„Bis“ muss nach „Von“ liegen.', true);
      const r = await schicke(() => api.rpc('werkstatt_schicht_anfragen', { p_tag: f.dataset.tag, p_von: d.von, p_bis: d.bis, p_notiz: d.notiz || '' }), knopf);
      if (r) { r.ok ? toast('Angefragt. Lukas bestätigt es.') : toast(grundText(r.grund), true); if (r.ok) zeichnen(); }
      return;
    }
    if (art === 'krank') {
      const r = await schicke(() => api.rpc('werkstatt_antrag_stellen', { p_art: 'krank', p_von_tag: d.von, p_bis_tag: d.bis, p_grund: d.grund || '', p_attest: !!d.attest }), knopf);
      if (r && r.ok) {
        kopf('Krank melden', true);
        return zeige(`<div class="karte ergebnis"><div class="gross">🤒</div><h1>Gute Besserung!</h1>
          <p>Lukas weiß Bescheid.${r.schichten_krank ? ` ${r.schichten_krank} geplante Schicht${r.schichten_krank > 1 ? 'en wurden' : ' wurde'} abgesagt.` : ''}</p>
          <a class="knopf zweit" href="#/">Zur Übersicht</a></div>`);
      }
      return fertig(r, '');
    }
    if (art === 'nachtrag') {
      const b = lokal(d.tag, d.von), e = lokal(d.tag, d.bis);
      if (e <= b) return toast('„Bis“ muss nach „Von“ liegen. Über Mitternacht bitte zwei Einträge.', true);
      const r = await schicke(() => api.rpc('werkstatt_antrag_stellen', { p_art: 'nachtrag', p_beginn: b.toISOString(), p_ende: e.toISOString(), p_grund: d.grund }), knopf);
      return fertig(r, 'Geschickt. Lukas bestätigt es.', 'zeiten');
    }
    if (art === 'korrektur') {
      const b = lokal(f.dataset.tag, d.von), e = lokal(f.dataset.tag, d.bis);
      if (e <= b) return toast('„Bis“ muss nach „Von“ liegen.', true);
      const r = await schicke(() => api.rpc('werkstatt_antrag_stellen', { p_art: 'korrektur', p_beginn: b.toISOString(), p_ende: e.toISOString(), p_session_id: f.dataset.id, p_grund: d.grund }), knopf);
      return fertig(r, 'Geschickt. Lukas bestätigt es.', 'zeiten');
    }
    if (art === 'urlaub') {
      const r = await schicke(() => api.rpc('werkstatt_antrag_stellen', { p_art: 'urlaub', p_von_tag: d.von, p_bis_tag: d.bis, p_grund: d.grund || '' }), knopf);
      return fertig(r, 'Beantragt. Lukas meldet sich.');
    }
    if (art === 'admin-korr') {
      let b, e;
      if (f.dataset.offen) { b = f.dataset.beginn; e = new Date(d.ende).toISOString(); }
      else {
        const bb = lokal(d.tag, d.von), ee = lokal(d.tag, d.bis);
        if (ee < bb) return toast('„Bis“ muss nach „Von“ liegen.', true);
        b = bb.toISOString(); e = ee.toISOString();
      }
      const r = await schicke(() => api.rpc('werkstatt_korrigieren', { p_session_id: f.dataset.id, p_beginn: b, p_ende: e, p_grund: d.grund }), knopf);
      if (r) { if (r.ok) { toast('Gespeichert.'); history.back(); } else toast(grundText(r.grund), true); }
      return;
    }
    if (art === 'fenster') {
      if (d.von >= d.bis) return toast('„Bis“ muss nach „Von“ liegen.', true);
      const tage = d.wt === '1-5' ? [1, 2, 3, 4, 5] : d.wt === '1-6' ? [1, 2, 3, 4, 5, 6] : [Number(d.wt)];
      if (await schicke(() => api.fensterNeu(tage.map((w) => ({ wochentag: w, von: d.von, bis: d.bis }))), knopf) !== null) zeichnen();
      return;
    }
    if (art === 'sperre') {
      if (d.bis < d.von) return toast('„Bis“ muss nach „Von“ liegen.', true);
      if (await schicke(() => api.sperreNeu({ von: d.von, bis: d.bis, grund: d.grund || '' }), knopf) !== null) zeichnen();
    }
  });

  // ---------------------------------------------------------------- Start
  window.addEventListener('hashchange', zeichnen);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !/stempel|einrichten/.test(location.hash) && !document.querySelector('form:not([hidden]) input:focus')) zeichnen();
  });
  setInterval(tick, 1000);

  if (DEMO && window.WerkstattDemo) {
    api = window.WerkstattDemo.api;
    S.uid = window.WerkstattDemo.uid();
    window.WerkstattDemo.beiWechsel((uid, nurSetzen) => {
      S.uid = uid; S.ich = null;
      if (nurSetzen) return;          // "Aufkleber antippen" setzt danach selbst den Link
      if (route().pfad) gehe(''); else zeichnen();
    });
  } else {
    const a = Auth.get();
    S.uid = a && a.user_id;
  }
  zeichnen();
})();
