#!/usr/bin/env node
/**
 * Synchronise les classes (classroom slots) d'un groupe 360Learning
 * vers un fichier classes.json lu par calendrier.html.
 *
 * API utilisée (360Learning API v2) :
 *   POST /api/v2/oauth2/token                       (client_credentials, token valable 1 h)
 *   GET  /api/v2/classrooms?groupId[eq]=<groupId>   (scope classrooms:read, 500 / page)
 *   GET  /api/v2/classrooms/{id}/slots              (scope classrooms:read, 100 / page)
 *   GET  /api/v2/classroom-slots/{id}/registrations (optionnel, pour les places restantes)
 * Pagination : en-tête HTTP Link rel="next".
 *
 * Variables d'environnement :
 *   L360_CLIENT_ID, L360_CLIENT_SECRET   (obligatoires — jamais dans le HTML)
 *   L360_GROUP_ID                        (24 caractères hex ; vide = toute la plateforme)
 *   L360_BASE_URL         défaut https://app.360learning.com
 *   OUTPUT_FILE           défaut classes.json
 *   PAST_DAYS             défaut 30  (garde les classes terminées depuis moins de N jours)
 *   INCLUDE_VIRTUAL_LINKS défaut false (les liens Teams/Zoom ne sont PAS publiés)
 *   INCLUDE_REGISTRATIONS défaut false (true = calcule les places restantes, + d'appels API)
 *
 * Usage local :  L360_CLIENT_ID=... L360_CLIENT_SECRET=... L360_GROUP_ID=... node sync-classes.mjs
 * Node 18+ requis (fetch natif). Aucune dépendance.
 */
import { writeFile } from 'node:fs/promises';

const env = process.env;
const BASE = (env.L360_BASE_URL || 'https://app.360learning.com').replace(/\/$/, '');
const CLIENT_ID = env.L360_CLIENT_ID;
const CLIENT_SECRET = env.L360_CLIENT_SECRET;
const GROUP_ID = (env.L360_GROUP_ID || '').trim();
const OUTPUT_FILE = env.OUTPUT_FILE || 'classes.json';
const PAST_DAYS = Number(env.PAST_DAYS ?? 30);
const INCLUDE_VIRTUAL_LINKS = env.INCLUDE_VIRTUAL_LINKS === 'true';
const INCLUDE_REGISTRATIONS = env.INCLUDE_REGISTRATIONS === 'true';
const API_VERSION = { '360-api-version': 'v2.0' };

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('❌ L360_CLIENT_ID et L360_CLIENT_SECRET sont obligatoires.');
  process.exit(1);
}
if (GROUP_ID && !/^[a-fA-F0-9]{24}$/.test(GROUP_ID)) {
  console.error('❌ L360_GROUP_ID doit faire 24 caractères hexadécimaux.');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getToken() {
  const res = await fetch(`${BASE}/api/v2/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...API_VERSION },
    body: JSON.stringify({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
  });
  if (!res.ok) throw new Error(`Token : HTTP ${res.status} ${await res.text()}`);
  const json = await res.json();
  const token = json.access_token || json.accessToken || json.token;
  if (!token) throw new Error('Token : réponse sans access_token');
  return token;
}

function nextLink(linkHeader) {
  if (!linkHeader) return null;
  const m = linkHeader.split(',').map((s) => s.trim()).find((s) => /rel="?next"?/.test(s));
  if (!m) return null;
  const url = m.match(/<([^>]+)>/)?.[1];
  return url ? new URL(url, BASE).toString() : null;
}

/** GET paginé (en-tête Link) avec relance sur 429. */
async function getAll(token, url) {
  const items = [];
  let next = url;
  while (next) {
    let res;
    for (let attempt = 0; attempt < 5; attempt++) {
      res = await fetch(next, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...API_VERSION } });
      if (res.status !== 429) break;
      const wait = Number(res.headers.get('retry-after') || 2 ** attempt) * 1000;
      console.warn(`⏳ 429 reçu, nouvelle tentative dans ${wait / 1000}s`);
      await sleep(wait);
    }
    if (!res.ok) throw new Error(`GET ${next} : HTTP ${res.status} ${await res.text()}`);
    const page = await res.json();
    items.push(...(Array.isArray(page) ? page : page.data || []));
    next = nextLink(res.headers.get('link'));
  }
  return items;
}

/** Exécute fn sur chaque élément avec une concurrence limitée. */
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); }
  }));
  return out;
}

const isUrl = (s) => /^https?:\/\//i.test(s || '');

async function main() {
  const token = await getToken();
  console.log('🔑 Token obtenu');

  const classroomsUrl = new URL(`${BASE}/api/v2/classrooms`);
  if (GROUP_ID) classroomsUrl.searchParams.set('groupId[eq]', GROUP_ID);
  const classrooms = await getAll(token, classroomsUrl.toString());
  console.log(`🏫 ${classrooms.length} classe(s) trouvée(s)${GROUP_ID ? ` dans le groupe ${GROUP_ID}` : ''}`);

  const limitDate = Date.now() - PAST_DAYS * 86400000;
  const slotsPerClassroom = await mapLimit(classrooms, 4, async (c) => {
    const slots = await getAll(token, `${BASE}/api/v2/classrooms/${c._id}/slots`);
    return slots.map((s) => ({ s, c }));
  });

  const kept = slotsPerClassroom.flat().filter(({ s }) => new Date(s.endDate).getTime() >= limitDate);

  const events = await mapLimit(kept, 4, async ({ s, c }) => {
    const virtual = !!s.virtual;
    const ev = {
      id: s._id,
      classroomId: c._id,
      classroomName: c.name,
      title: s.name || c.name,
      start: s.startDate,
      end: s.endDate,
      timezone: s.timezone || 'Europe/Paris',
      virtual,
      // En présentiel : l'adresse est publiée. En virtuel : le lien n'est publié que si INCLUDE_VIRTUAL_LINKS=true.
      location: virtual ? (INCLUDE_VIRTUAL_LINKS ? s.location : null) : s.location,
      webinarProvider: s.webinarProvider || null,
      durationHours: s.reportedDuration ?? null,
      maxCapacity: s.maxCapacity ?? null,
      selfRegistration: !!s.selfRegistration?.enabled,
      registrationCutoff: s.selfRegistration?.cutoffDate || null,
      contextType: s.context?.type || null,
      trainerCount: Array.isArray(s.trainerIds) ? s.trainerIds.length : 0,
    };
    if (INCLUDE_REGISTRATIONS) {
      const regs = await getAll(token, `${BASE}/api/v2/classroom-slots/${s._id}/registrations`);
      ev.registeredCount = regs.length;
    }
    if (virtual && !INCLUDE_VIRTUAL_LINKS && isUrl(ev.location)) ev.location = null;
    return ev;
  });

  events.sort((a, b) => new Date(a.start) - new Date(b.start));

  const payload = { generatedAt: new Date().toISOString(), groupId: GROUP_ID || null, count: events.length, events };
  await writeFile(OUTPUT_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`✅ ${events.length} créneau(x) écrit(s) dans ${OUTPUT_FILE}`);
}

main().catch((err) => { console.error('❌', err.message); process.exit(1); });
