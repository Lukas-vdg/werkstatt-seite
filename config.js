// UpFone Werkstatt – Backend-Zugang (dasselbe Supabase-Projekt wie der Tracker).
// Der Publishable/Anon-Key ist KEIN Geheimnis: ohne Login greift keine RLS-Policy,
// und alles Werkstatt-Spezifische läuft über die Funktionen aus Migration 0038.
// Der service_role-Key gehört NIEMALS hier hinein.
window.WERKSTATT_CONFIG = {
  SUPABASE_URL: 'https://govqazzvcrdhslwczsqk.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_Q6B7LYP-FkNk9luAfNUB3A_hr_dgXNz',
  // Aus dem Anmeldenamen wird name@team.upfone.de (Konto ohne echtes Postfach,
  // legt Lukas in Supabase unter Authentication > Users an).
  MAIL_DOMAIN: 'team.upfone.de',
  // Leer = Adresse, unter der die Seite gerade läuft (für den NFC-Link).
  BASIS_URL: '',
};
