// Demo-Modus (index.html?demo): dieselbe Seite gegen eine Attrappe im Speicher,
// ohne Login und ohne Supabase. Zum Anschauen und zum Testen der Oberfläche.
// Die echten Regeln stehen in 0038_werkstatt.sql; hier nur so viel davon, wie
// die Oberfläche zum Vorführen braucht. Neu laden = alles wieder wie am Anfang.
'use strict';

(() => {
  if (!/[?&]demo\b/.test(location.search)) return;

  const MO = '00000000-0000-4000-8000-00000000a001';
  const LU = '00000000-0000-4000-8000-00000000b001';
  let uid = MO;
  let beiWechsel = () => {};
  const pad = (n) => String(n).padStart(2, '0');
  const isoTag = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const tag0 = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
  const um = (n, h, m = 0) => { const d = tag0(n); d.setHours(h, m, 0, 0); return d.toISOString(); };
  const id = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
  const isoWt = (d) => ((d.getDay() + 6) % 7) + 1;
  const jetztIso = () => new Date().toISOString();
  const MAX_MS = 10 * 3600 * 1000;

  const db = {
    profile: [
      { user_id: MO, display_name: 'Test Mitarbeiter', role: 'worker', hourly_rate_cents: 1400 },
      { user_id: LU, display_name: 'Lukas', role: 'admin', hourly_rate_cents: 1400 },
    ],
    personen: [{ user_id: MO, aktiv: true, seit: isoTag(tag0(-6)) }],
    sessions: [], stempel: [], antraege: [], schichten: [], fenster: [], sperren: [],
    einst: { tag_code: 'demo-aufkleber', max_stunden: 10 },
  };
  let fid = 1;

  // ---- Beispieldaten ----
  for (const w of [1, 2, 3, 4, 5]) db.fenster.push({ id: fid++, wochentag: w, von: '14:00:00', bis: '20:00:00' });
  db.fenster.push({ id: fid++, wochentag: 6, von: '10:00:00', bis: '16:00:00' });
  const sitzung = (n, h1, m1, h2, m2, q1 = 'nfc', q2 = 'nfc') => {
    const s = { id: id(), user_id: MO, started_at: um(n, h1, m1), ended_at: um(n, h2, m2), note: null, corrects_session_id: null, taetigkeit: 'reparatur' };
    db.sessions.push(s);
    db.stempel.push({ session_id: s.id, aktion: 'start', quelle: q1 }, { session_id: s.id, aktion: 'stopp', quelle: q2 });
    return s;
  };
  sitzung(-6, 15, 2, 18, 14);
  sitzung(-5, 14, 31, 17, 48, 'nfc', 'app');
  sitzung(-3, 15, 0, 19, 5);
  sitzung(-2, 16, 12, 18, 40);
  db.antraege.push({ id: id(), user_id: MO, art: 'nachtrag', beginn: um(-1, 10, 0), ende: um(-1, 12, 30), von_tag: null, bis_tag: null,
    session_id: null, grund: 'Handy war leer, NFC ging nicht', attest: false, status: 'offen', antwort: '', created_at: um(-1, 13, 0), entschieden_at: null });
  db.schichten.push(
    { id: id(), user_id: MO, tag: isoTag(tag0(1)), von: '15:00:00', bis: '18:00:00', status: 'bestaetigt', notiz: '', antwort: 'passt', created_at: um(-2, 19, 0), entschieden_at: um(-2, 20, 0) },
    { id: id(), user_id: MO, tag: isoTag(tag0(2)), von: '14:30:00', bis: '18:30:00', status: 'angefragt', notiz: '3x Akkutausch', antwort: '', created_at: um(0, 9, 0), entschieden_at: null },
  );
  const weihnacht = new Date().getMonth() === 11 && new Date().getDate() < 24;
  if (weihnacht) db.sperren.push({ id: fid++, von: `${new Date().getFullYear()}-12-24`, bis: `${new Date().getFullYear()}-12-26`, grund: 'Weihnachten' });

  // ---- Lesen (wie RLS: Mitarbeiter nur eigene Zeilen, Admin alles) ----
  const admin = () => uid === LU;
  const meins = (r) => admin() || r.user_id === uid;
  const kopie = (x) => JSON.parse(JSON.stringify(x));
  const korrigiert = () => new Set(db.sessions.map((s) => s.corrects_session_id).filter(Boolean));
  const effektiv = () => { const k = korrigiert(); return db.sessions.filter((s) => !k.has(s.id)); };
  const ueberschneidet = (u, b, e, ohne) => effektiv().some((s) => s.user_id === u && s.id !== ohne
    && Date.parse(s.started_at) < Date.parse(e) && (s.ended_at ? Date.parse(s.ended_at) : Date.now()) > Date.parse(b)
    && (s.ended_at ? Date.parse(s.ended_at) : Date.now()) > Date.parse(s.started_at));
  const offen = (u) => db.sessions.find((s) => s.user_id === u && !s.ended_at);
  const nein = (grund) => ({ ok: false, grund });
  const heute = () => isoTag(new Date());

  const RPC = {
    werkstatt_stempeln({ p_aktion, p_tag, p_ende }) {
      if (admin()) throw new Error('Kein Zugang zur Werkstatt');
      const o = offen(uid);
      const maxEnde = o ? new Date(Date.parse(o.started_at) + MAX_MS).toISOString() : null;
      if (p_aktion === 'status') return { ok: true, offen: o ? kopie(o) : null, max_ende: maxEnde, jetzt: jetztIso() };
      let quelle = 'app';
      if (p_tag) { if (p_tag !== db.einst.tag_code) return nein('tag_unbekannt'); quelle = 'nfc'; }
      if (p_aktion === 'start') {
        if (o) return { ...nein('laeuft_schon'), offen: kopie(o) };
        const s = { id: id(), user_id: uid, started_at: jetztIso(), ended_at: null, note: null, corrects_session_id: null, taetigkeit: 'reparatur' };
        db.sessions.push(s);
        db.stempel.push({ session_id: s.id, aktion: 'start', quelle });
        return { ok: true, aktion: 'start', quelle, session: kopie(s) };
      }
      if (!o) return nein('nichts_offen');
      let ende = jetztIso();
      if (Date.now() - Date.parse(o.started_at) > MAX_MS) {
        if (!p_ende) return { ...nein('ende_noetig'), offen: kopie(o), max_ende: maxEnde };
        if (Date.parse(p_ende) <= Date.parse(o.started_at) || Date.parse(p_ende) > Date.parse(maxEnde)) return nein('ende_ungueltig');
        ende = p_ende; quelle = 'nachgetragen';
        db.antraege.unshift({ id: id(), user_id: uid, art: 'ende_nachgetragen', beginn: o.started_at, ende, session_id: o.id, grund: 'Ausstempeln vergessen, Ende selbst angegeben', status: 'offen', antwort: '', created_at: jetztIso() });
      }
      o.ended_at = ende;
      db.stempel.push({ session_id: o.id, aktion: 'stopp', quelle });
      return { ok: true, aktion: 'stopp', quelle, session: kopie(o) };
    },
    werkstatt_antrag_stellen({ p_art, p_beginn, p_ende, p_von_tag, p_bis_tag, p_session_id, p_grund = '', p_attest = false }) {
      const a = { id: id(), user_id: uid, art: p_art, beginn: null, ende: null, von_tag: null, bis_tag: null, session_id: null,
        grund: String(p_grund || '').trim(), attest: !!p_attest, status: 'offen', antwort: '', created_at: jetztIso(), entschieden_at: null };
      let n = 0;
      if (p_art === 'nachtrag' || p_art === 'korrektur') {
        if (Date.parse(p_ende) > Date.now()) return nein('zukunft');
        if (Date.parse(p_ende) - Date.parse(p_beginn) > MAX_MS) return nein('zu_lang');
        if (!a.grund) return nein('grund_fehlt');
        if (ueberschneidet(uid, p_beginn, p_ende, p_session_id)) return nein('ueberschneidung');
        Object.assign(a, { beginn: p_beginn, ende: p_ende, session_id: p_art === 'korrektur' ? p_session_id : null });
      } else if (p_art === 'krank') {
        Object.assign(a, { von_tag: p_von_tag, bis_tag: p_bis_tag });
        for (const s of db.schichten) if (s.user_id === uid && s.tag >= p_von_tag && s.tag <= p_bis_tag && ['angefragt', 'bestaetigt'].includes(s.status)) { s.status = 'krank'; s.antwort = 'krank gemeldet'; n++; }
      } else if (p_art === 'urlaub') {
        if (p_von_tag < heute()) return nein('zeitraum');
        Object.assign(a, { von_tag: p_von_tag, bis_tag: p_bis_tag });
      }
      db.antraege.unshift(a);
      return { ok: true, id: a.id, schichten_krank: n };
    },
    werkstatt_antrag_zurueckziehen({ p_id }) {
      const a = db.antraege.find((x) => x.id === p_id && x.user_id === uid && x.status === 'offen');
      if (!a) return nein('nicht_offen');
      a.status = 'zurueckgezogen';
      return { ok: true };
    },
    werkstatt_gesund({ p_id }) {
      const a = db.antraege.find((x) => x.id === p_id && x.art === 'krank');
      if (!a || a.bis_tag < heute()) return nein('nicht_aktiv');
      const gestern = isoTag(tag0(-1));
      a.bis_tag = a.von_tag > gestern ? a.von_tag : gestern;
      return { ok: true };
    },
    werkstatt_schicht_anfragen({ p_tag, p_von, p_bis, p_notiz }) {
      const von = p_von.length === 5 ? p_von + ':00' : p_von, bis = p_bis.length === 5 ? p_bis + ':00' : p_bis;
      const wt = isoWt(new Date(`${p_tag}T12:00`));
      if (db.fenster.length && !db.fenster.some((f) => f.wochentag === wt && f.von <= von && f.bis >= bis)) return nein('ausserhalb');
      if (db.sperren.some((s) => s.von <= p_tag && p_tag <= s.bis)) return nein('gesperrt');
      if (db.antraege.some((a) => a.user_id === uid && ['krank', 'urlaub'].includes(a.art) && ['offen', 'bestaetigt'].includes(a.status) && a.von_tag <= p_tag && p_tag <= a.bis_tag)) return nein('abwesend');
      if (db.schichten.some((s) => s.user_id === uid && s.tag === p_tag && ['angefragt', 'bestaetigt'].includes(s.status) && s.von < bis && s.bis > von)) return nein('ueberschneidung');
      db.schichten.push({ id: id(), user_id: uid, tag: p_tag, von, bis, status: 'angefragt', notiz: p_notiz || '', antwort: '', created_at: jetztIso(), entschieden_at: null });
      db.schichten.sort((a, b) => (a.tag + a.von).localeCompare(b.tag + b.von));
      return { ok: true };
    },
    werkstatt_schicht_absagen({ p_id, p_grund }) {
      const s = db.schichten.find((x) => x.id === p_id && x.user_id === uid && ['angefragt', 'bestaetigt'].includes(x.status));
      if (!s) return nein('nicht_absagbar');
      s.status = 'abgesagt';
      if (p_grund) s.notiz = `${s.notiz} | Abgesagt: ${p_grund}`.trim();
      return { ok: true };
    },
    werkstatt_entscheiden({ p_was, p_id, p_ok, p_antwort = '' }) {
      if (!admin()) throw new Error('Nur für Lukas');
      if (p_was === 'schicht') {
        const s = db.schichten.find((x) => x.id === p_id && x.status === 'angefragt');
        if (!s) return nein('nicht_offen');
        Object.assign(s, { status: p_ok ? 'bestaetigt' : 'abgelehnt', antwort: p_antwort, entschieden_at: jetztIso() });
        return { ok: true };
      }
      const a = db.antraege.find((x) => x.id === p_id && x.status === 'offen');
      if (!a) return nein('nicht_offen');
      if (p_ok && a.art === 'nachtrag') {
        const s = { id: id(), user_id: a.user_id, started_at: a.beginn, ended_at: a.ende, note: `Nachtrag, bestätigt von Lukas: ${a.grund}`, corrects_session_id: null, taetigkeit: 'reparatur' };
        db.sessions.push(s);
      }
      if (p_ok && a.art === 'korrektur') {
        db.sessions.push({ id: id(), user_id: a.user_id, started_at: a.beginn, ended_at: a.ende, note: `Korrektur, bestätigt von Lukas: ${a.grund}`, corrects_session_id: a.session_id, taetigkeit: 'reparatur' });
      }
      if (p_ok && a.art === 'urlaub') {
        for (const s of db.schichten) if (s.user_id === a.user_id && s.tag >= a.von_tag && s.tag <= a.bis_tag && ['angefragt', 'bestaetigt'].includes(s.status)) { s.status = 'abgesagt'; s.antwort = 'Urlaub'; }
      }
      Object.assign(a, { status: p_ok ? 'bestaetigt' : 'abgelehnt', antwort: p_antwort, entschieden_at: jetztIso() });
      return { ok: true };
    },
    werkstatt_korrigieren({ p_session_id, p_beginn, p_ende, p_grund }) {
      if (!admin()) throw new Error('Nur für Lukas');
      const s = db.sessions.find((x) => x.id === p_session_id);
      if (!s) return nein('session_unbekannt');
      if (!String(p_grund || '').trim()) return nein('grund_fehlt');
      if (!s.ended_at) { s.ended_at = p_ende; s.note = `Beendet von Lukas: ${p_grund}`; db.stempel.push({ session_id: s.id, aktion: 'stopp', quelle: 'lukas' }); return { ok: true }; }
      db.sessions.push({ id: id(), user_id: s.user_id, started_at: p_beginn, ended_at: p_ende, note: `Korrektur von Lukas: ${p_grund}`, corrects_session_id: s.id, taetigkeit: 'reparatur' });
      for (const a of db.antraege) if (a.session_id === s.id && a.status === 'offen') Object.assign(a, { status: 'bestaetigt', antwort: 'von Lukas berichtigt', entschieden_at: jetztIso() });
      return { ok: true };
    },
    werkstatt_tag_neu() {
      if (!admin()) throw new Error('Nur für Lukas');
      db.einst.tag_code = id().replace(/-/g, '');
      return db.einst.tag_code;
    },
  };

  const warte = (x) => new Promise((r) => setTimeout(() => r(kopie(x)), 120));

  const api = {
    rpc: async (name, args = {}) => warte(RPC[name](args)),
    profile: () => warte(db.profile.filter(meins)),
    personen: () => warte(db.personen.filter(meins)),
    sitzungen: (von, bis, u) => warte(effektiv().filter((s) => meins(s) && (!u || s.user_id === u)
      && Date.parse(s.started_at) >= von.getTime() && Date.parse(s.started_at) < bis.getTime())
      .sort((a, b) => b.started_at.localeCompare(a.started_at))),
    sitzungenIds: (ids) => warte(db.sessions.filter((s) => ids.includes(s.id) && meins(s))),
    offene: () => warte(db.sessions.filter((s) => !s.ended_at && meins(s))),
    stempel: (ids) => warte(db.stempel.filter((x) => ids.includes(x.session_id))),
    antraege: () => warte(db.antraege.filter(meins)),
    schichten: (ab) => warte(db.schichten.filter((s) => meins(s) && s.tag >= ab)),
    fenster: () => warte([...db.fenster].sort((a, b) => a.wochentag - b.wochentag || a.von.localeCompare(b.von))),
    sperren: (ab) => warte(db.sperren.filter((s) => s.bis >= ab)),
    einstellungen: () => warte(admin() ? [db.einst] : []),
    fensterNeu: async (rows) => { for (const r of rows) db.fenster.push({ id: fid++, wochentag: r.wochentag, von: `${r.von}:00`.slice(0, 8), bis: `${r.bis}:00`.slice(0, 8) }); return warte(true); },
    fensterWeg: async (x) => { db.fenster = db.fenster.filter((f) => f.id !== Number(x)); return warte(true); },
    sperreNeu: async (r) => { db.sperren.push({ id: fid++, ...r }); return warte(true); },
    sperreWeg: async (x) => { db.sperren = db.sperren.filter((s) => s.id !== Number(x)); return warte(true); },
  };

  function leiste() {
    const el = document.getElementById('demo');
    if (!el) return;
    el.className = 'demo-leiste';
    el.innerHTML = `<div class="wrap"><b>DEMO</b> (nichts wird gespeichert) · Ansicht:
      <button data-demo="${MO}" class="${uid === MO ? 'an' : ''}">Mitarbeiter</button>
      <button data-demo="${LU}" class="${uid === LU ? 'an' : ''}">Lukas</button>
      <button data-demo="nfc">📲 Aufkleber antippen</button></div>`;
  }
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-demo]');
    if (!b) return;
    if (b.dataset.demo === 'nfc') {
      if (uid !== MO) { uid = MO; leiste(); beiWechsel(uid, true); }
      location.hash = `#/stempel?t=${db.einst.tag_code}`;
      return;
    }
    uid = b.dataset.demo;
    leiste();
    beiWechsel(uid);
  });
  document.addEventListener('DOMContentLoaded', leiste);

  window.WerkstattDemo = {
    api,
    uid: () => uid,
    beiWechsel: (fn) => { beiWechsel = fn; },
  };
})();
