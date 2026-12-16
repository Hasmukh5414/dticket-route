// D-Ticket Route – Deutschlandticket-first live journey planner
// Data: Transitous (MOTIS, DELFI open data for all German operators) directly,
// plus DB and regional HAFAS systems through the optional live-data worker.
{
'use strict';
const API = 'https://api.transitous.org';
const DT_MODES = 'TRAM,SUBWAY,FERRY,BUS,REGIONAL_RAIL,SUBURBAN';
const ALL_MODES = 'TRAM,SUBWAY,FERRY,BUS,COACH,RAIL,FUNICULAR,AERIAL_LIFT,OTHER';
const BAD_MODES = new Set(['HIGHSPEED_RAIL','LONG_DISTANCE','NIGHT_RAIL','COACH','AIRPLANE','FUNICULAR','AERIAL_LIFT','AREAL_LIFT','CABLE_CAR','ODM','RIDE_SHARING']);
const BAD_NAME = /^(ICE|IC|EC|ECE|EN|NJ|RJ|RJX|TGV|FLX|IR|WB|THA|EST)(\s|\d|$)/i;
const BAD_AGENCY = /flix|zugspitz|seilbahn|bergbahn|westbahn|eurostar|thalys|fernverkehr|nightjet/i;
const MODE_COLOR = {BUS:'#7b2a8c',TRAM:'#c8102e',SUBWAY:'#0062a8',SUBURBAN:'#138a36',REGIONAL_RAIL:'#5c5c5c',REGIONAL_FAST_RAIL:'#5c5c5c',RAIL:'#5c5c5c',FERRY:'#00809d',LONG_DISTANCE:'#111',HIGHSPEED_RAIL:'#111'};
const EUROPE = new Set('DE AT CH NL BE LU FR DK PL CZ IT LI'.split(' '));
const DE_CENTER = '51.16,10.45';
const SRC_NAME = {transitous:'DELFI', db:'DB', vrn:'VRN', saar:'saarVV', sbm:'S-Bahn München', rmv:'RMV', nvv:'NVV', vbb:'VBB', nahsh:'NAH.SH', vbn:'VBN', vmt:'VMT', insa:'INSA', avv:'AVV', vsn:'VSN', nrw:'mobil.nrw', bvg:'BVG', invg:'INVG', rsag:'RSAG', vos:'VOS', bayern:'Bayern-Fahrplan', bw:'bwegt', vrr:'VRR', vrnefa:'VRN', vvo:'VVO', nds:'efa.de'};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
};
const DEFAULT_OPTS = {xfer:'normal', speed:'normal', hills:'LOW', wheelchair:false, bike:false, buffer:0, showPaid:true, workerUrl:'', notify:false};
const opts = Object.assign({}, DEFAULT_OPTS, store.get('opts', {}));
const saveOpts = () => store.set('opts', opts);
let workerUrl = opts.workerUrl;

const S = {from:null, to:null, when:'now', res:null, sort:store.get('sort2','departure'), cur:null, curParams:null,
  track:false, timer:null, agoT:null, lastUpd:0, alts:null, myPos:store.get('lastPos', null), view:'home',
  trip:null, board:null, notified:{}, watchId:null, map:null, resTimer:null};

/* ---------------- time ---------------- */
const d = t => t ? new Date(t) : null;
const hm = t => t ? d(t).toLocaleTimeString('de-DE', {hour:'2-digit', minute:'2-digit', hour12:false}) : '';
const mins = (a, b) => Math.round((d(a) - d(b)) / 60000);
const dur = s => { s = Math.round(s / 60); return s < 60 ? s + ' min' : Math.floor(s / 60) + ' h ' + String(s % 60).padStart(2, '0'); };
const sameDay = (a, b) => a.toDateString() === b.toDateString();
function dayLabel(t) {
  const x = d(t), n = new Date(); if (sameDay(x, n)) return '';
  const tm = new Date(n); tm.setDate(n.getDate() + 1); if (sameDay(x, tm)) return 'Tomorrow';
  return x.toLocaleDateString('en-GB', {weekday:'short', day:'numeric', month:'short'});
}
function timeCell(rt, sch) {
  const m = rt && sch ? mins(rt, sch) : 0; let h = esc(hm(rt));
  if (m !== 0) h = `<span class="${m > 0 ? 'late' : 'warn'}">${h}</span><span class="old">${esc(hm(sch))}</span>`;
  return h;
}
const delayTxt = (rt, sch) => { if (!rt || !sch) return ''; const m = mins(rt, sch); return m > 0 ? `<span class="late">+${m}</span>` : m < 0 ? `<span class="warn">${m}</span>` : ''; };
const km = (a, b) => { const R = 6371, t = Math.PI / 180, dLa = (b[0] - a[0]) * t, dLo = (b[1] - a[1]) * t;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * t) * Math.cos(b[0] * t) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const gmaps = (to, from, mode) => 'https://www.google.com/maps/dir/?api=1' + (from ? `&origin=${from.lat},${from.lon}` : '') + `&destination=${to.lat},${to.lon}&travelmode=${mode || 'walking'}`;
const localInput = dt => { const x = new Date(dt); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };

/* ---------------- API ---------------- */
async function getJSON(url, o) {
  const r = await fetch(url, Object.assign({headers:{Accept:'application/json'}}, o || {}));
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.json();
}
const SPEED = {slow:1.0, normal:1.3, fast:1.6};
function planParams(extra) {
  const p = {numItineraries:'6', detailedTransfers:'true', directModes:'WALK', maxDirectTime:'2700', maxPreTransitTime:'1500', maxPostTransitTime:'1500',
    elevationCosts:opts.hills, pedestrianSpeed:String(SPEED[opts.speed] || 1.3), language:'de'};
  if (opts.wheelchair) p.pedestrianProfile = 'WHEELCHAIR';
  if (opts.bike) p.requireBikeTransport = 'true';
  if (+opts.buffer) p.additionalTransferTime = String(opts.buffer);
  // realistic change times like DB: open data often has bare 0–2 min footpaths inside big stations
  const X = {fast:['2', '1.0'], normal:['3', '1.5'], relaxed:['5', '2.0']}[opts.xfer] || ['3', '1.5'];
  p.minTransferTime = X[0]; p.transferTimeFactor = X[1]; p.searchWindow = '2700';
  return Object.assign(p, extra);
}
async function plan(params, modes) {
  const q = new URLSearchParams(planParams(Object.assign({transitModes: modes || DT_MODES}, params)));
  return getJSON(`${API}/api/v6/plan?${q}`);
}
async function geocode(text) {
  const p = new URLSearchParams({text, language:'de', place:S.myPos ? S.myPos.join(',') : DE_CENTER, placeBias:S.myPos ? '1.5' : '1', numResults:'40'});
  const r = await getJSON(`${API}/api/v1/geocode?${p}`);
  // keep only places inside Europe (by coordinates, since some results have no country code)
  const inEurope = m => m.lat >= 43 && m.lat <= 57.5 && m.lon >= -2 && m.lon <= 24 && (!m.country || EUROPE.has(String(m.country).toUpperCase()));
  const inDE = m => m.country ? m.country === 'DE' : (m.lat >= 47.2 && m.lat <= 55.1 && m.lon >= 5.8 && m.lon <= 15.1);
  return r.filter(inEurope).sort((a, b) => inDE(b) - inDE(a) || (b.type === 'STOP') - (a.type === 'STOP') || 0);
}
const refreshItin = id => getJSON(`${API}/api/v6/refresh-itinerary?${new URLSearchParams({itineraryId:id, detailedTransfers:'true'})}`);
const getTrip = id => getJSON(`${API}/api/v6/trip?${new URLSearchParams({tripId:id, language:'de'})}`);
const getBoard = (stopId, time, cursor) => getJSON(`${API}/api/v6/stoptimes?${new URLSearchParams(Object.assign({stopId, n:'30', language:'de'}, cursor ? {pageCursor:cursor} : {time:new Date(time || Date.now()).toISOString()}))}`);

// ----- live-data worker (DB + regional systems) -----
async function workerJourneys(p) {
  if (!workerUrl) return null;
  const q = new URLSearchParams({from:p.fromLL, to:p.toLL, fromName:p.fromName || '', toName:p.toName || '', time:p.time || new Date().toISOString(), arriveBy:p.arriveBy ? 'true' : 'false'});
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 14000);
  try { return await getJSON(`${workerUrl.replace(/\/$/, '')}/journeys?${q}`, {signal:ctl.signal}); }
  catch (e) { return {error:String(e.message || e)}; }
  finally { clearTimeout(tm); }
}
async function workerCheck(legs) {
  if (!workerUrl || !legs.length) return null;
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 18000);
  try {
    return await getJSON(`${workerUrl.replace(/\/$/, '')}/check`, {method:'POST', signal:ctl.signal, headers:{'Content-Type':'application/json', Accept:'application/json'},
      body:JSON.stringify({legs:legs.map(l => ({line:lname(l), schedDep:l.scheduledStartTime, schedArr:l.scheduledEndTime,
        from:{lat:l.from.lat, lon:l.from.lon, name:l.from.name, stopId:l.from.stopId, parentId:l.from.parentId}, to:{lat:l.to.lat, lon:l.to.lon, name:l.to.name, stopId:l.to.stopId, parentId:l.to.parentId}}))})});
  } catch (e) { return null; } finally { clearTimeout(tm); }
}

/* ---------------- city names for generic stops ("Hauptbahnhof" -> "Stuttgart, Hauptbahnhof") ---------------- */
const GENERIC = /^(haupt)?(bahnhof|bf|hbf)\b|^(zob|busbahnhof|bahnhof zob|rathaus|markt(platz)?|post|kirche|schule|mitte|zentrum|bahnhofsplatz|bahnhofstra(ß|ss)e|hauptstra(ß|ss)e|friedhof|kreuzung|ort|dorf)\b/i;
const needsCity = p => p && p.name && p.lat != null && !p._city && p.stopId && !/^(START|END)$/.test(p.name) && !/,/.test(p.name.replace(/\(.*?\)/g, '')) && (GENERIC.test(p.name.trim()) || !/\s/.test(p.name.trim()) && p.name.length < 12);
const cityCache = store.get('cities', {});
const cityKey = p => `${(+p.lat).toFixed(3)},${(+p.lon).toFixed(3)}`;
async function cityFor(p) {
  const k = cityKey(p); if (k in cityCache) return cityCache[k];
  try {
    const r = await getJSON(`${API}/api/v1/reverse-geocode?${new URLSearchParams({place:`${p.lat},${p.lon}`, numResults:'1'})}`);
    const a = (r[0] && r[0].areas) || []; const c = (a.find(x => x.default) || a.find(x => x.adminLevel === 8) || a.find(x => x.adminLevel === 6) || {}).name || '';
    cityCache[k] = c; store.set('cities', cityCache); return c;
  } catch (e) { return ''; }
}
function placesOf(its) { const out = []; for (const it of its) for (const l of it.legs) out.push(l.from, l.to, ...(l.intermediateStops || [])); return out; }
async function addCities(places, rerender) {
  const todo = places.filter(needsCity); if (!todo.length) return;
  const keys = [...new Set(todo.map(cityKey))].slice(0, 12);
  await Promise.all(keys.map(k => cityFor(todo.find(p => cityKey(p) === k))));
  let changed = false;
  for (const p of todo) { const c = cityCache[cityKey(p)]; if (c && !p.name.toLowerCase().includes(c.toLowerCase())) { p.name = `${c}, ${p.name}`; changed = true; } p._city = true; }
  if (changed && rerender) rerender();
}

/* ---------------- itinerary helpers ---------------- */
const isTransit = l => !['WALK','BIKE','CAR','RENTAL','FLEX','CAR_PARKING','CAR_DROPOFF'].includes(l.mode);
const lname = l => l.displayName || l.routeShortName || l.tripShortName || (l.category && l.category.shortName) || l.mode;
const normLine = s => String(s || '').toUpperCase().replace(/\(.*?\)/g, '').replace(/\s+/g, '').replace(/^(BUS|STR|TRAM)(?=\d)/, '');
const placeStr = p => p.stopId && /^[a-z]{2}-/.test(p.stopId) ? p.stopId : `${p.lat},${p.lon}`;
function isPaid(l) {
  if (!isTransit(l)) return false;
  const n = lname(l) || '', c = (l.category && (l.category.shortName || l.category.id)) || '';
  return BAD_MODES.has(l.mode) || BAD_NAME.test(n) || BAD_NAME.test(c) || BAD_AGENCY.test(l.agencyName || '') || /zugspitz/i.test(n);
}
const abroad = l => isTransit(l) && [l.from, l.to].some(p => p && p.stopId && /^[a-z]{2}-/.test(p.stopId) && !/^de-/.test(p.stopId));
const dtOK = it => !it.legs.some(isPaid);
const tLegs = it => it.legs.filter(isTransit);
const sigLeg = l => normLine(lname(l)) + '@' + Math.round(d(l.scheduledStartTime) / 60000);
const sigIt = it => tLegs(it).map(sigLeg).join('|');

function walkInfo(l) {
  let up = 0, down = 0, stairs = 0, lift = 0, steep = 0;
  for (const s of l.steps || []) {
    up += s.elevationUp || 0; down += s.elevationDown || 0;
    if (s.relativeDirection === 'STAIRS') stairs++;
    if (s.relativeDirection === 'ELEVATOR') lift++;
    if (s.fromLevel !== s.toLevel && s.relativeDirection !== 'ELEVATOR' && s.relativeDirection !== 'STAIRS') stairs++;
    if (s.distance > 25) steep = Math.max(steep, Math.max(s.elevationUp || 0, s.elevationDown || 0) / s.distance * 100);
  }
  const feel = steep >= 8 || up >= 40 ? 'Steep' : steep >= 4 || up >= 15 ? 'Some uphill' : 'Flat';
  return {up:Math.round(up), down:Math.round(down), stairs, lift, steep:Math.round(steep), feel};
}
function analyze(it) {
  const legs = it.legs, T = []; legs.forEach((l, i) => { if (isTransit(l)) T.push(i); });
  const xfers = []; let worst = null, broken = null;
  for (const l of legs) if (isTransit(l) && (l.cancelled || (l.from && l.from.cancelled) || (l.to && l.to.cancelled))) { broken = {type:'cancel', leg:l}; break; }
  for (let k = 0; k < T.length - 1; k++) {
    const a = legs[T[k]], b = legs[T[k + 1]];
    if (b.interlineWithPreviousLeg) continue;
    let walk = 0; for (let j = T[k] + 1; j < T[k + 1]; j++) walk += legs[j].duration || 0;
    const margin = (d(b.startTime) - d(a.endTime)) / 60000 - walk / 60;
    const x = {after:T[k], before:T[k + 1], margin:Math.floor(margin), walk:Math.round(walk / 60), at:a.to.name, a, b};
    xfers.push(x); if (!worst || x.margin < worst.margin) worst = x;
    if (!broken && margin < 0) broken = {type:'missed', x};
  }
  // reliability: chance every change works, from the buffer left after live delays
  let rel = 1; for (const x of xfers) rel *= 1 - (x.margin < 0 ? 1 : x.margin < 1 ? .4 : x.margin < 3 ? .15 : x.margin < 6 ? .06 : .02);
  const walkMin = legs.filter(l => !isTransit(l)).reduce((s, l) => s + (l.duration || 0), 0) / 60;
  return {xfers, worst, broken, rel, walkMin, live:tLegs(it).some(l => l.realTime)};
}
const relBadge = r => r >= .9 ? '<span class="rel h">Reliable</span>' : r >= .7 ? '<span class="rel m">Tight</span>' : '<span class="rel l">Risky</span>';
const xcls = m => m < 0 ? 'r' : m < 3 ? 'a' : 'g';
const xtxt = x => x.margin < 0 ? `Connection likely missed at ${x.at}` : `${x.margin} min to change` + (x.walk ? ` (incl. ${x.walk} min walk)` : '');
function score(it) {
  const A = analyze(it);
  return d(it.endTime) / 60000 + 8 * it.transfers + 7 * Math.max(0, it.transfers - 2) + .6 * Math.max(0, A.walkMin - 5) + 50 * (1 - A.rel) + (A.broken ? 500 : 0) + (dtOK(it) ? 0 : 1e6);
}
const SORTS = {best:(a, b) => score(a) - score(b), arrival:(a, b) => d(a.endTime) - d(b.endTime) || d(b.startTime) - d(a.startTime),
  departure:(a, b) => d(a.startTime) - d(b.startTime), transfers:(a, b) => a.transfers - b.transfers || d(a.endTime) - d(b.endTime),
  walk:(a, b) => analyze(a).walkMin - analyze(b).walkMin || d(a.endTime) - d(b.endTime)};

/* ----- merging live data from several sources ----- */
function addAlt(l, src, x) { l._alt = l._alt || {}; l._alt[src] = x; }
function bestLive(l) {
  // conservative: if sources disagree, use the larger delay so connections aren't over-promised
  const cands = [];
  if (l.realTime && !l._fromWorker) cands.push({src:'transitous', dep:l._baseDep || l.startTime, arr:l._baseArr || l.endTime, trk:l.from.track, atrk:l.to.track, cancelled:l.cancelled});
  for (const [src, x] of Object.entries(l._alt || {})) if (x.rt) cands.push(Object.assign({src}, x));
  if (!cands.length) return;
  l._baseDep = l._baseDep || l.startTime; l._baseArr = l._baseArr || l.endTime;
  const dep = cands.filter(c => c.dep).sort((a, b) => d(b.dep) - d(a.dep))[0];
  const arr = cands.filter(c => c.arr).sort((a, b) => d(b.arr) - d(a.arr))[0];
  if (dep) { l.startTime = dep.dep; l.from.departure = dep.dep; l._depSrc = dep.src; }
  if (arr) { l.endTime = arr.arr; l.to.arrival = arr.arr; l._arrSrc = arr.src; }
  const t = cands.find(c => c.trk && c.trk !== l.from.scheduledTrack) || cands.find(c => c.trk);
  if (t) l.from.track = t.trk;
  const a = cands.find(c => c.atrk && c.atrk !== l.to.scheduledTrack) || cands.find(c => c.atrk);
  if (a) l.to.track = a.atrk;
  const cx = cands.filter(c => c.cancelled); if (cx.length) { l.cancelled = true; l._cxSrc = cx.map(c => c.src); }
  l.realTime = true;
}
function fixTimes(it) {
  const legs = it.legs;
  for (let i = 0; i < legs.length; i++) if (!isTransit(legs[i])) {
    const prev = legs[i - 1], next = legs[i + 1];
    if (!prev && next) { legs[i].endTime = next.startTime; legs[i].startTime = new Date(d(next.startTime) - legs[i].duration * 1000).toISOString(); }
    else if (prev) { legs[i].startTime = prev.endTime; legs[i].endTime = new Date(d(prev.endTime) - 0 + legs[i].duration * 1000).toISOString(); }
  }
  it.startTime = legs[0].startTime; it.endTime = legs[legs.length - 1].endTime;
  it.duration = (d(it.endTime) - d(it.startTime)) / 1000;
}
function mergeInto(base, other, src) {
  base._src = Array.from(new Set([...(base._src || ['transitous']), src]));
  const A = tLegs(base), B = tLegs(other);
  A.forEach((l, i) => { const o = B[i]; if (!o) return;
    addAlt(l, src, {rt:o.realTime, dep:o.startTime, arr:o.endTime, trk:o.from.track, atrk:o.to.track, cancelled:o.cancelled});
    if ((!l.intermediateStops || !l.intermediateStops.length) && o.intermediateStops) l.intermediateStops = o.intermediateStops;
    bestLive(l); });
  fixTimes(base);
}
// a connection is pointless if another leaves later (or same), arrives earlier (or same) and needs no more changes
function prune(its) {
  return its.filter(a => !its.some(b => b !== a && dtOK(b) === dtOK(a) && !analyze(b).broken &&
    +d(b.startTime) >= +d(a.startTime) && +d(b.endTime) <= +d(a.endTime) && b.transfers <= a.transfers &&
    (+d(b.startTime) > +d(a.startTime) || +d(b.endTime) < +d(a.endTime) || b.transfers < a.transfers)));
}
function mergeAll(lists) {
  // lists: [{src, its}] — Transitous first so its richer data (maps, walking) is the base
  const map = new Map(), out = [];
  for (const {src, its} of lists) for (const it of its || []) {
    const k = sigIt(it);
    if (!k) continue;
    if (map.has(k)) { if (src !== 'transitous') mergeInto(map.get(k), it, src); continue; }
    it._src = it._src || [src];
    if (src !== 'transitous') it.legs.forEach(l => { l._fromWorker = true; });
    map.set(k, it); out.push(it);
  }
  return out;
}

/* ---------------- views & navigation ---------------- */
const VIEWS = ['home','results','journey','trip','board','saved','settings'];
const TITLES = {home:'D-Ticket Route', results:'Connections', journey:'Journey', trip:'Train / bus', board:'Departures', saved:'Saved', settings:'Settings'};
function show(v, push = true) {
  if (!VIEWS.includes(v)) v = 'home';
  if (S.view === 'trip' && v !== 'trip') clearInterval(S.tripT);
  S.view = v;
  for (const x of VIEWS) $('v-' + x).classList.toggle('hide', x !== v);
  $('ttl').textContent = TITLES[v];
  $('back').classList.toggle('hide', ['home','saved','settings'].includes(v));
  document.querySelectorAll('nav.tabs button').forEach(b => b.setAttribute('aria-current', (b.dataset.tab === v || (b.dataset.tab === 'home' && ['results','journey','trip','board'].includes(v))) ? 'page' : 'false'));
  if (push && location.hash !== '#' + v) history.pushState({v}, '', '#' + v);
  window.scrollTo(0, 0);
  if (v === 'journey') setTimeout(drawMap, 50);
}
window.addEventListener('popstate', e => {
  const v = (e.state && e.state.v) || location.hash.slice(1) || 'home';
  const ok = v === 'home' || v === 'saved' || v === 'settings' || (v === 'results' && S.res) || (v === 'journey' && S.cur) || (v === 'trip' && S.trip) || (v === 'board' && S.board);
  show(ok ? v : 'home', false);
  if (v === 'saved') renderSaved(); if (v === 'settings') renderSettings();
});
$('back').onclick = () => history.back();
document.querySelectorAll('nav.tabs button').forEach(b => b.onclick = () => {
  const t = b.dataset.tab;
  if (t === 'home') { show(S.cur && S.track ? 'journey' : 'home'); }
  if (t === 'saved') { renderSaved(); show('saved'); }
  if (t === 'settings') { renderSettings(); show('settings'); }
});

/* ---------------- home / search form ---------------- */
let gT = null, gSeq = 0;
function bindField(inp, box, key) {
  inp.addEventListener('input', () => {
    S[key] = null; clearTimeout(gT); const v = inp.value.trim();
    if (v.length < 2) { box.classList.add('hide'); return; }
    gT = setTimeout(async () => {
      const seq = ++gSeq;
      try {
        const r = await geocode(v); if (seq !== gSeq || inp.value.trim() !== v) return;
        box.innerHTML = r.slice(0, 8).map((m, i) => {
          const area = m.areas && m.areas.length ? (m.areas.find(a => a.default) || m.areas[0]).name : '';
          return `<button data-i="${i}"><b>${esc(m.name)}</b><small>${m.type === 'STOP' ? 'Stop' : m.type === 'ADDRESS' ? 'Address' : 'Place'}${area ? ' · ' + esc(area) : ''}${m.country && m.country !== 'DE' ? ' · ' + esc(m.country) : ''}</small></button>`;
        }).join('') || '<button disabled><small>No matches in Germany or neighbouring countries</small></button>';
        box.classList.remove('hide');
        box.onclick = e => { const b = e.target.closest('button[data-i]'); if (!b) return; const m = r[+b.dataset.i];
          S[key] = {name:m.name, place:m.type === 'STOP' ? m.id : `${m.lat},${m.lon}`, ll:`${m.lat},${m.lon}`};
          inp.value = m.name; box.classList.add('hide'); if (key === 'from') $('to').focus(); };
      } catch (e) { box.innerHTML = '<button disabled><small>Search unavailable – check your connection</small></button>'; box.classList.remove('hide'); }
    }, 220);
  });
  inp.addEventListener('blur', () => setTimeout(() => box.classList.add('hide'), 250));
}
bindField($('from'), $('sfrom'), 'from'); bindField($('to'), $('sto'), 'to');
$('to').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });

function locate() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('Location not available'));
    navigator.geolocation.getCurrentPosition(p => { S.myPos = [+p.coords.latitude.toFixed(5), +p.coords.longitude.toFixed(5)]; S.posAt = Date.now(); store.set('lastPos', S.myPos); res(S.myPos); },
      e => rej(e), {enableHighAccuracy:true, timeout:12000, maximumAge:30000});
  });
}
$('loc').onclick = async () => {
  $('from').value = 'Locating…';
  try { const p = await locate(); S.from = {name:'My location', place:p.join(','), ll:p.join(',')}; $('from').value = 'My location'; }
  catch (e) { $('from').value = ''; $('herr').innerHTML = '<div class="err">Couldn\'t get your location. Allow location access for this app, or type a stop.</div>'; }
};
$('swap').onclick = () => { [S.from, S.to] = [S.to, S.from]; const a = $('from').value; $('from').value = $('to').value; $('to').value = a; };
function setWhen(w) {
  S.when = w; document.querySelectorAll('#v-home .seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.w === w));
  $('when').classList.toggle('hide', w === 'now'); if (w !== 'now' && !$('when').value) $('when').value = localInput(Date.now());
}
document.querySelectorAll('#v-home .seg button').forEach(b => b.onclick = () => setWhen(b.dataset.w));
$('go').onclick = () => search();

function renderHome() {
  const fav = store.get('favs', []), rec = store.get('recent', []);
  $('hfav').innerHTML = fav.length ? `<p class="sec">Favourite routes</p><div class="favs">${fav.map((x, i) => `<button data-f="${i}">${esc(x.from.name)} → ${esc(x.to.name)}</button>`).join('')}</div>` : '';
  $('hrecent').innerHTML = rec.length ? `<p class="sec">Recent</p><div class="list">${rec.map((x, i) => `<button class="li" data-r="${i}"><span>${esc(x.from.name)}</span><span class="mut">→</span><span>${esc(x.to.name)}</span></button>`).join('')}</div>` : '';
  const pick = x => { S.from = x.from; S.to = x.to; $('from').value = x.from.name; $('to').value = x.to.name; setWhen('now'); search(); };
  $('hfav').onclick = e => { const b = e.target.closest('[data-f]'); if (b) pick(fav[+b.dataset.f]); };
  $('hrecent').onclick = e => { const b = e.target.closest('[data-r]'); if (b) pick(rec[+b.dataset.r]); };
}
function saveRecent() {
  if (S.from.name === 'My location') return;
  const r = store.get('recent', []).filter(x => !(x.from.place === S.from.place && x.to.place === S.to.place));
  r.unshift({from:S.from, to:S.to}); store.set('recent', r.slice(0, 8)); renderHome();
}

/* ---------------- search ---------------- */
function llOf(p) { if (p.ll) return p.ll; if (/^-?\d/.test(p.place)) return p.place; return ''; }
async function search(mode) {
  // mode: undefined (new search), 'earlier', 'later', 'refresh'
  const posP = freshPos().catch(() => false);
  $('herr').innerHTML = '';
  if (!S.from || !S.to) { $('herr').innerHTML = '<div class="err">Pick a start and a destination from the suggestions.</div>'; return; }
  if (S.from.place === S.to.place || (llOf(S.from) && llOf(S.to) && km(llOf(S.from).split(',').map(Number), llOf(S.to).split(',').map(Number)) < 0.05)) {
    $('herr').innerHTML = '<div class="err">Start and destination are the same place. Pick a different destination.</div>'; return; }
  const btn = $('go'); if (!mode) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Checking all sources…'; }
  let base = {fromPlace:S.from.place, toPlace:S.to.place};
  let time = null, arriveBy = false;
  if (S.when !== 'now' && $('when').value) { time = new Date($('when').value).toISOString(); arriveBy = S.when === 'arr'; }
  if (mode === 'earlier' || mode === 'later') {
    const its = S.res.its.concat(S.res.paid);
    const t = mode === 'later' ? Math.max(...its.map(x => +d(x.startTime))) + 60000 : Math.min(...its.map(x => +d(x.startTime))) - 50 * 60000;
    time = new Date(t || Date.now()).toISOString(); arriveBy = false;
  }
  const p = Object.assign({}, base, time ? {time} : {}, arriveBy ? {arriveBy:'true'} : {});
  if (mode === 'earlier' && S.res.prevD) p.pageCursor = S.res.prevD;
  if (mode === 'later' && S.res.nextD) p.pageCursor = S.res.nextD;
  const pPaid = Object.assign({}, p); if (mode === 'earlier' && S.res.prevP) pPaid.pageCursor = S.res.prevP; else if (mode === 'later' && S.res.nextP) pPaid.pageCursor = S.res.nextP; else delete pPaid.pageCursor;
  const fromLL = llOf(S.from), toLL = llOf(S.to);
  if (mode && S.view === 'results') { const s = document.querySelector('#v-results .srcs'); if (s) s.innerHTML = '<span><span class="spin"></span> updating…</span>'; }
  try {
    const [rd, rp, rw] = await Promise.allSettled([
      plan(p), opts.showPaid ? plan(pPaid, ALL_MODES) : Promise.resolve({itineraries:[]}),
      fromLL && toLL ? workerJourneys({fromLL, toLL, fromName:S.from.name, toName:S.to.name, time:time || new Date().toISOString(), arriveBy}) : Promise.resolve(null),
    ]);
    if (rd.status !== 'fulfilled' && rp.status !== 'fulfilled') throw rd.reason || rp.reason;
    const D = rd.status === 'fulfilled' ? rd.value : {itineraries:[]}, P = rp.status === 'fulfilled' ? rp.value : {itineraries:[]};
    const lists = [{src:'transitous', its:[...(D.itineraries || []), ...(P.itineraries || [])]}];
    const sources = {transitous:{ok:rd.status === 'fulfilled', name:'DELFI'}};
    const W = rw.status === 'fulfilled' ? rw.value : null;
    if (W && W.sources) for (const [id, s] of Object.entries(W.sources)) {
      sources[id] = {ok:s.ok, name:s.name, err:s.error};
      if (s.ok && Array.isArray(s.data)) lists.push({src:id, its:s.data});
    } else if (W && W.error) sources.worker = {ok:false, name:'DB & regional', err:W.error};
    const all = mergeAll(lists);
    const now = Date.now() - 2 * 60000;
    let ok = prune(all.filter(dtOK)), paid = prune(all.filter(x => !dtOK(x)));
    if (!time) { ok = ok.filter(x => d(x.startTime) > now); paid = paid.filter(x => d(x.startTime) > now); }
    else if (!arriveBy && mode !== 'earlier') { const t0 = +d(time) - 2 * 60000; ok = ok.filter(x => +d(x.startTime) >= t0); paid = paid.filter(x => +d(x.startTime) >= t0); }
    if (mode === 'earlier' || mode === 'later') {
      const seen = new Set(S.res.its.concat(S.res.paid).map(sigIt));
      ok = S.res.its.concat(ok.filter(x => !seen.has(sigIt(x)))); paid = S.res.paid.concat(paid.filter(x => !seen.has(sigIt(x))));
      Object.assign(S.res, {its:ok, paid, sources});
      if (mode === 'earlier') { S.res.prevD = D.previousPageCursor; S.res.prevP = P.previousPageCursor; } else { S.res.nextD = D.nextPageCursor; S.res.nextP = P.nextPageCursor; }
    } else {
      const direct = (D.direct || []).find(x => x.legs && x.legs.length === 1 && x.legs[0].mode === 'WALK') || null;
      S.res = {its:ok, paid, direct, sources, params:p, arriveBy, time, prevD:D.previousPageCursor, nextD:D.nextPageCursor, prevP:P.previousPageCursor, nextP:P.nextPageCursor};
      if (!mode) saveRecent();
    }
    // wait briefly for the position (location rules) and for the less-walking check
    const refP = refineEgress(S.res.its.concat(S.res.paid)).catch(() => false);
    const gotPos = await Promise.race([posP, new Promise(r => setTimeout(() => r('late'), 4000))]);
    const refined = await Promise.race([refP, new Promise(r => setTimeout(() => r('late'), 3500))]);
    if (refined === 'late') refP.then(ch => { if (ch) { if (S.view === 'results') renderResults(); if (S.view === 'journey') renderJourney(); } });
    renderResults();
    addCities(placesOf(S.res.its.concat(S.res.paid)), () => { if (S.view === 'results') renderResults(); });
    if (gotPos === 'late') posP.then(ok => { if (ok && S.view === 'results') renderResults(); });
    if (S.view !== 'results') show('results');
    clearInterval(S.resTimer);
    if (S.when === 'now') S.resTimer = setInterval(() => { if (S.view === 'results' && !document.hidden) search('refresh'); }, 60000);
  } catch (e) {
    const msg = `<div class="err"><b>Search failed.</b> ${esc(e.message)}. Check your internet connection and try again.</div>`;
    if (S.view === 'results') $('v-results').insertAdjacentHTML('afterbegin', msg); else $('herr').innerHTML = msg;
  } finally { btn.disabled = false; btn.textContent = 'Find routes'; }
}

/* ----- less walking at the end: stay on to a later stop closer to the destination ----- */
const tripCache = new Map();
async function tripStops(tripId) {
  if (!tripCache.has(tripId)) tripCache.set(tripId, getTrip(tripId).then(r => { const l = r.legs && (r.legs.find(isTransit) || r.legs[0]); return l ? [l.from, ...(l.intermediateStops || []), l.to] : []; }).catch(() => []));
  return tripCache.get(tripId);
}
const walkSecs = km1 => km1 * 1300 / (SPEED[opts.speed] || 1.3);
async function refineEgress(its) {
  const dest = llOf(S.to); if (!dest) return false;
  const D = dest.split(',').map(Number); let changed = false;
  await Promise.all(its.slice(0, 10).map(async it => {
    const n = it.legs.length, last = it.legs[n - 1], ride = it.legs[n - 2];
    if (!last || !ride || last.mode !== 'WALK' || !isTransit(ride) || !ride.tripId || (last.duration || 0) < 180 || ride._fromWorker) return;
    const st = await tripStops(ride.tripId); if (!st.length) return;
    const rt = +d(ride.to.scheduledArrival || ride.scheduledEndTime);
    const base = id => String(id || '').replace(/^(de-DELFI_)?(de:\d{5}:\d+).*$/, '$2');
    let i = st.findIndex(s => s.stopId && (s.stopId === ride.to.stopId || (base(s.stopId) === base(ride.to.stopId) && Math.abs(+d(s.scheduledArrival || s.arrival) - rt) <= 120000)));
    if (i < 0) i = st.findIndex(s => s.lat != null && ride.to.lat != null && km([s.lat, s.lon], [ride.to.lat, ride.to.lon]) < 0.2 && Math.abs(+d(s.scheduledArrival || s.arrival || s.departure) - rt) <= 180000);
    if (i < 0) return;
    const oldEnd = +d(it.endTime); let best = null;
    for (let k = i + 1; k < st.length; k++) {
      const s = st[k]; if (s.lat == null || s.cancelled) continue;
      const arr = s.arrival || s.departure; if (!arr) continue;
      const w = walkSecs(km([s.lat, s.lon], D)); const end = +d(arr) + w * 1000;
      if (w < (last.duration || 0) - 120 && end <= oldEnd + 4 * 60000 && (!best || w < best.w)) best = {k, s, w, end, arr};
    }
    if (!best) return;
    // rewrite: ride further, then a short walk
    const passed = st.slice(i, best.k).map(x => Object.assign({}, x));
    ride.intermediateStops = (ride.intermediateStops || []).concat(passed);
    ride.to = Object.assign({}, best.s, {arrival:best.arr});
    ride.endTime = best.arr; ride.scheduledEndTime = best.s.scheduledArrival || best.arr;
    ride.duration = (d(ride.endTime) - d(ride.startTime)) / 1000;
    ride._stayOn = true;
    const sEnd = new Date(+d(ride.scheduledEndTime) + Math.round(best.w) * 1000).toISOString();
    Object.assign(last, {scheduledStartTime:ride.scheduledEndTime, scheduledEndTime:sEnd, from:Object.assign({}, best.s), duration:Math.round(best.w), distance:Math.round(km([best.s.lat, best.s.lon], D) * 1000), steps:[], legGeometry:null, _est:true});
    fixTimes(it); changed = true;
  }));
  return changed;
}

/* ---------------- results ---------------- */
function chipFor(l, attrs) {
  if (!isTransit(l)) return '';
  const bg = l.routeColor ? '#' + l.routeColor : (MODE_COLOR[l.mode] || '#333'), fg = l.routeTextColor ? '#' + l.routeTextColor : '#fff';
  return `<span class="chip${isPaid(l) ? ' paid' : ''}" style="background:${esc(bg)};color:${esc(fg)}" ${attrs || ''}>${isPaid(l) ? '€ ' : ''}${esc(String(lname(l)).replace(/\s*\(\d+\)$/, ''))}</span>`;
}
// how long it takes the user to reach the first stop from where they are (only if near and position is fresh)
function reachInfo(it) {
  const ns = nearStart(it); if (!ns || S.from.name === 'My location' && !isTransit(it.legs[0])) return null;
  const f = tLegs(it)[0]; const walkMin = ns.dist < 0.08 ? 0 : Math.ceil(ns.dist * 1.3 / ((SPEED[opts.speed] || 1.3) * 0.06));
  if (walkMin > 40) return null;
  const leaveIn = Math.floor((d(f.startTime) - Date.now()) / 60000) - walkMin - 1;
  if (leaveIn > 120) return null;
  return {walkMin, leaveIn};
}
function itinSummary(it) {
  const A = analyze(it), f = tLegs(it)[0] || it.legs[0];
  const depS = it.legs[0].scheduledStartTime, arrS = it.legs[it.legs.length - 1].scheduledEndTime;
  const dDep = mins(it.startTime, depS), dArr = mins(it.endTime, arrS), day = dayLabel(it.startTime);
  const chips = it.legs.map(l => isTransit(l) ? chipFor(l) : (l.duration > 150 ? `<span class="chip walk">🚶 ${Math.round(l.duration / 60)}</span>` : '')).filter(Boolean).join('<span class="sep">›</span>');
  const src = (it._src || ['transitous']).map(s => SRC_NAME[s] || s);
  const ri = S.from.name !== 'My location' ? reachInfo(it) : null;
  const longWait = A.xfers.filter(x => x.margin >= 30);
  const bdg = (S.badges && S.badges[sigIt(it)]) || [];
  return `${bdg.length || day ? `<div class="meta" style="margin:0 0 2px">${bdg.map(b => `<span class="rel ${b === 'Recommended' ? 'h' : 'm'}" style="margin:0 4px 0 0">${b}</span>`).join('')}${esc(day)}</div>` : ''}<div class="t"><span class="big">${esc(hm(it.startTime))}</span>${dDep ? `<span class="old">${esc(hm(depS))}</span>` : ''}<span class="mut">→</span><span class="big">${esc(hm(it.endTime))}</span>${dArr ? `<span class="old">${esc(hm(arrS))}</span>` : ''}</div>
  <div class="meta">${esc(dur(it.duration))} · ${it.transfers} change${it.transfers === 1 ? '' : 's'}${A.xfers.length ? relBadge(A.rel) : ''} · ${A.live ? '<span class="ok">● live</span>' : 'timetable'}${dArr > 0 ? ` · <span class="late">+${dArr}</span>` : ''}${f && f.from && f.from.track ? ' · Pl. ' + esc(f.from.track) : ''}</div>
  <div class="chips">${chips}</div>
  <div class="srcs" style="margin-top:6px">${src.map(s => `<span>${esc(s)}</span>`).join('')}</div>
  ${dtOK(it) ? '' : `<div class="risk paidt">€ Extra ticket needed for ${esc(it.legs.filter(isPaid).map(lname).join(', '))}</div>`}
  ${it.legs.some(abroad) ? '<div class="risk warn">Part of this route is outside Germany – check ticket validity</div>' : ''}
  ${ri ? (ri.leaveIn < 0 ? `<div class="risk late">You probably can't make this one – it's ${ri.walkMin} min to ${esc(tLegs(it)[0].from.name)}</div>` : `<div class="risk ok">Leave ${ri.leaveIn <= 0 ? 'now' : 'in ' + ri.leaveIn + ' min'} (${ri.walkMin} min to the stop)</div>`) : ''}
  ${longWait.length ? `<div class="risk warn">Long wait: ${longWait.map(x => `${x.margin} min at ${esc(x.at)}`).join(', ')}</div>` : ''}
  ${S.res && S.res.direct && +d(S.res.direct.endTime) <= +d(it.endTime) && it.legs.some(isTransit) ? `<div class="risk ok">🚶 Walking is faster (${Math.round(S.res.direct.duration / 60)} min)</div>` : ''}
  ${A.broken ? `<div class="risk late">⚠ ${A.broken.type === 'cancel' ? 'A train or bus on this route is cancelled' : esc(xtxt(A.broken.x))}</div>` : A.worst && A.worst.margin < 3 ? `<div class="risk warn">Tight change at ${esc(A.worst.at)}: ${A.worst.margin} min</div>` : ''}`;
}
function srcLine(sources) {
  return `<div class="srcs">Checked: ${Object.entries(sources || {}).map(([id, s]) => `<span class="${s.ok ? 'y' : 'n'}" title="${esc(s.err || '')}">${esc(SRC_NAME[id] || s.name || id)}</span>`).join('')}${!workerUrl ? '<span>DB &amp; regional: server not connected</span>' : ''}</div>`;
}
// general "do I even need transit?" rules, shown above the results
function smartHints(R, its) {
  let h = '';
  if (!its.length && !R.direct && !(R.paid || []).length) h += '<div class="info">Nothing found. If your start or destination is an address far from any stop, try picking the nearest station instead.</div>';
  if (its.length && (S.when === 'now' && !R.time)) {
    const first = Math.min(...its.map(x => +d(x.startTime)));
    if (!sameDay(new Date(first), new Date()) || first - Date.now() > 3 * 3600000)
      h += `<div class="alert amber"><b>No more Deutschlandticket connections ${sameDay(new Date(first), new Date()) ? 'for the next few hours' : 'today'}</b>The next one leaves ${esc(dayLabel(new Date(first).toISOString()) || 'today')} at ${esc(hm(new Date(first).toISOString()))}.${(R.paid || []).some(x => +d(x.startTime) < first) ? ' There are earlier options with an extra ticket below.' : ''}</div>`;
  }
  if (R.arriveBy && R.time && its.length) {
    const best = its.filter(x => +d(x.endTime) <= +d(R.time)).sort((a, b) => d(b.startTime) - d(a.startTime))[0];
    if (best) h += `<div class="info">Latest Deutschlandticket option: leave ${esc(hm(best.startTime))}, arrive ${esc(hm(best.endTime))} – ${mins(R.time, best.endTime)} min before ${esc(hm(R.time))}.</div>`;
  }
  const toLL = llOf(S.to), fromLL = llOf(S.from), isNow = S.when === 'now' && !R.time;
  const pos = S.myPos && S.posAt && Date.now() - S.posAt < 10 * 60000 ? S.myPos : null;
  if (isNow && !pos && !store.get('lastPos', null) && !store.get('locAsked', false)) h += `<div class="info">Allow your location so the app can tell when you're already near your destination or need to leave. <button class="btn sm" id="ruseloc">Use my location</button> <button class="btn sm" id="rnoloc" style="border:0">Not now</button></div>`;
  if (isNow && pos && toLL) {
    const dTo = km(pos, toLL.split(',').map(Number));
    const dFrom = fromLL ? km(pos, fromLL.split(',').map(Number)) : 99;
    const dest = {lat:toLL.split(',')[0], lon:toLL.split(',')[1]};
    const dist = x => x < 1 ? Math.round(x * 1000) + ' m' : x.toFixed(1) + ' km';
    const walkM = Math.max(1, Math.round(dTo * 1.3 / ((SPEED[opts.speed] || 1.3) * 0.06)));
    if (dTo <= 0.4) h += `<div class="alert amber"><b>📍 You seem to be at your destination already</b>You're about ${dist(dTo)} from ${esc(S.to.name)} – no bus or train needed.<div class="tl"><a href="${esc(gmaps(dest))}" target="_blank" rel="noopener">Walk there in Google Maps ↗</a></div></div>`;
    else if (dTo <= 1.5 && dTo < dFrom && S.from.name !== 'My location') h += `<div class="alert amber"><b>📍 You're only ${dist(dTo)} from ${esc(S.to.name)}</b>You're closer to your destination than to ${esc(S.from.name)} – walk there directly in about ${walkM} min.<div class="tl"><a href="${esc(gmaps(dest))}" target="_blank" rel="noopener">Walk from my location ↗</a></div></div>`;
    else if (S.from.name !== 'My location' && dFrom > 1 && dFrom <= 10) h += `<div class="info">You're ${dist(dFrom)} from ${esc(S.from.name)}. <button class="btn sm" id="rfromhere">Plan from my location instead</button></div>`;
  }
  const w = R.direct;
  if (w && !/You seem to be at|You're only/.test(h)) {
    const bestArr = its.length ? Math.min(...its.map(x => +d(x.endTime))) : Infinity;
    const walkArr = +d(w.endTime), m = Math.round(w.duration / 60), wl = w.legs[0];
    if (walkArr <= bestArr + 3 * 60000 || m <= 12) {
      const wi = walkInfo(wl);
      h += `<div class="alert" style="background:var(--green);color:#fff"><b>🚶 Just walk: ${m} min${wl.distance ? ` (${(wl.distance / 1000).toFixed(1)} km)` : ''}</b>${walkArr <= bestArr ? 'Walking gets you there as fast as or faster than any bus or train.' : 'It\'s a short walk – the bus saves little time.'}${wl.steps && wl.steps.length ? ` ${esc(wi.feel)}${wi.up ? ` (↗${wi.up} m)` : ''}.` : ''}<div class="tl"><a href="${esc(gmaps(wl.to, S.from.name === 'My location' ? null : wl.from))}" target="_blank" rel="noopener" style="background:#fff;color:#111">Walking route in Google Maps ↗</a></div></div>`;
    }
  }
  return h;
}
function renderResults() {
  const R = S.res, el = $('v-results'); const sorter = SORTS[S.sort] || SORTS.best;
  const bad = it => (analyze(it).broken ? 2 : 0) + ((reachInfo(it) || {leaveIn:0}).leaveIn < 0 ? 1 : 0);
  const its = R.its.slice().sort((a, b) => bad(a) - bad(b) || sorter(a, b)), paid = R.paid.slice().sort(SORTS.arrival);
  const bestArr = its.length ? Math.min(...its.map(x => +d(x.endTime))) : Infinity;
  S.badges = {}; const okIts = its.filter(x => !analyze(x).broken);
  if (okIts.length > 1) {
    const tag = (x, t) => { const k = sigIt(x); (S.badges[k] = S.badges[k] || []).push(t); };
    tag(okIts.slice().sort(SORTS.best)[0], 'Recommended');
    const fast = okIts.slice().sort((a, b) => a.duration - b.duration)[0]; tag(fast, 'Fastest');
    const few = okIts.slice().sort(SORTS.transfers)[0]; if (few.transfers < fast.transfers) tag(few, 'Fewest changes');
  }
  const paidShow = paid.filter(x => its.length < 2 || +d(x.endTime) < bestArr - 5 * 60000).slice(0, 4);
  const whenTxt = S.when === 'now' && !R.time ? 'Now' : `${R.arriveBy ? 'Arrive' : 'Depart'} ${hm(R.time)}${dayLabel(R.time) ? ' · ' + dayLabel(R.time) : ''}`;
  const isFav = store.get('favs', []).some(x => x.from.place === S.from.place && x.to.place === S.to.place);
  el.innerHTML = `<div class="route"><b>${esc(S.from.name)} → ${esc(S.to.name)}</b><span style="white-space:nowrap"><button class="btn sm" id="rfav" aria-label="Favourite route">${isFav ? '★' : '☆'}</button> <button class="btn sm" id="rref" aria-label="Refresh">↻</button> <button class="btn sm" id="rret" aria-label="Return trip">⇄</button></span></div>
  ${srcLine(R.sources)}
  ${smartHints(R, its)}
  <div class="tbar"><button class="btn sm" id="rprev">‹ Earlier</button><button class="mid" id="rwhen">${esc(whenTxt)} ✎</button><button class="btn sm" id="rnext">Later ›</button></div>
  <div id="redit"></div>
  <div class="sortb" role="group" aria-label="Sort">${[['best','Best'],['departure','Departure'],['arrival','Arrival'],['transfers','Fewest changes'],['walk','Least walking']].map(([k, t]) => `<button data-s="${k}" aria-pressed="${S.sort === k}">${t}</button>`).join('')}</div>
  <p class="sec" style="margin-top:8px">Covered by Deutschlandticket</p>
  ${its.length ? its.map(it => `<button class="it" data-k="d${R.its.indexOf(it)}">${itinSummary(it)}</button>`).join('') : `<div class="err">No Deutschlandticket-only connection found in this time window.${paidShow.length ? ' Options with an extra ticket are below.' : ''} Try “Later ›”.</div>`}
  ${paidShow.length ? `<div class="paidsec"><p class="sec">Faster or only option – needs an extra ticket</p>${paidShow.map(it => `<button class="it" data-k="p${R.paid.indexOf(it)}">${itinSummary(it)}</button>`).join('')}</div>` : ''}
  <button class="more" id="rmore">Later connections</button>`;
  el.onclick = e => {
    const b = e.target.closest('.it'); if (b) { const k = b.dataset.k; openJourney(k[0] === 'd' ? R.its[+k.slice(1)] : R.paid[+k.slice(1)], R.params); return; }
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'rprev') search('earlier'); else if (t.id === 'rnext' || t.id === 'rmore') search('later');
    else if (t.id === 'rref') search('refresh');
    else if (t.id === 'rfav') toggleFav();
    else if (t.id === 'ruseloc') { t.innerHTML = '<span class="spin"></span>'; locate().then(() => renderResults()).catch(() => { store.set('locAsked', true); renderResults(); }); }
    else if (t.id === 'rnoloc') { store.set('locAsked', true); renderResults(); }
    else if (t.id === 'rret') { [S.from, S.to] = [S.to, S.from]; $('from').value = S.from.name; $('to').value = S.to.name; setWhen('now'); search(); }
    else if (t.id === 'rfromhere') { S.from = {name:'My location', place:S.myPos.join(','), ll:S.myPos.join(',')}; $('from').value = 'My location'; search('refresh'); }
    else if (t.id === 'rwhen') editWhen();
    else if (t.dataset.s) { S.sort = t.dataset.s; store.set('sort2', S.sort); renderResults(); }
  };
}
function toggleFav() {
  let f = store.get('favs', []); const i = f.findIndex(x => x.from.place === S.from.place && x.to.place === S.to.place);
  if (i >= 0) f.splice(i, 1); else if (S.from.name !== 'My location') f.unshift({from:S.from, to:S.to});
  store.set('favs', f.slice(0, 10)); renderHome(); renderResults();
}
function editWhen() {
  const box = $('redit'); if (box.innerHTML) { box.innerHTML = ''; return; }
  const cur = S.res.time || new Date().toISOString();
  box.innerHTML = `<div class="edit"><div class="seg" role="group"><button data-w="now" aria-pressed="${S.when === 'now'}">Now</button><button data-w="dep" aria-pressed="${S.when === 'dep'}">Depart</button><button data-w="arr" aria-pressed="${S.when === 'arr'}">Arrive</button></div>
    <div class="row"><input type="datetime-local" id="rwt" value="${localInput(cur)}"><button class="btn red" id="rwgo">Update</button></div></div>`;
  let w = S.when;
  box.onclick = e => { const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.w) { w = t.dataset.w; box.querySelectorAll('[data-w]').forEach(x => x.setAttribute('aria-pressed', x.dataset.w === w)); }
    if (t.id === 'rwgo') { setWhen(w); if (w !== 'now') $('when').value = $('rwt').value; box.innerHTML = ''; search('refresh'); } };
}

/* ---------------- journey detail ---------------- */
function openJourney(it, params, keepTrack) {
  S.cur = it; S.curParams = params || S.curParams; S.alts = null;
  if (!keepTrack) stopTrack(true);
  renderJourney(); show('journey');
  addCities(placesOf([it]), () => { if (S.view === 'journey') renderJourney(); });
  if (S.to) refineEgress([it]).then(ch => { if (ch && S.view === 'journey' && S.cur === it) renderJourney(); }).catch(() => {});
  liveCheck();
  freshPos().then(ok => { if (ok && S.view === 'journey') renderJourney(); });
}
// get a fresh position without prompting: only if location was allowed before (iOS reports 'prompt' even when allowed)
async function freshPos() {
  if (S.posAt && Date.now() - S.posAt < 3 * 60000) return true;
  let allowed = !!store.get('lastPos', null);
  try { const st = navigator.permissions && await navigator.permissions.query({name:'geolocation'}); if (st && st.state === 'granted') allowed = true; if (st && st.state === 'denied') allowed = false; } catch (e) {}
  if (!allowed) return false;
  try { await Promise.race([locate(), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 6000))]); return true; } catch (e) { return false; }
}
// is the user near the journey's first stop right now (within 10 km, with a recent position)?
function nearStart(it) {
  const f = tLegs(it)[0]; if (!f || !S.myPos || !S.posAt || Date.now() - S.posAt > 10 * 60000 || f.from.lat == null) return null;
  const dist = km(S.myPos, [f.from.lat, f.from.lon]); return dist <= 10 ? {dist, stop:f.from} : null;
}
function trk(p) {
  if (!p) return ''; const t = p.track || p.scheduledTrack; if (!t) return '';
  const chg = p.track && p.scheduledTrack && p.track !== p.scheduledTrack;
  return `<span class="trk${chg ? ' chg' : ''}">${chg ? 'now ' : ''}Pl. ${esc(t)}</span>${chg ? ` <span class="old" style="font-size:13px">Pl. ${esc(p.scheduledTrack)}</span>` : ''}`;
}
const alertsHTML = arr => (arr || []).slice(0, 3).map(a => `<div class="msg">${esc(a.headerText)}${a.descriptionText && a.descriptionText !== a.headerText ? '<br><span class="mut">' + esc(String(a.descriptionText).slice(0, 260)) + '</span>' : ''}</div>`).join('');
function ticketLinks(l) {
  const L = [], u = l.ticketUrls || {}, ua = navigator.userAgent;
  const app = /iPhone|iPad/.test(ua) ? u.ios : /Android/.test(ua) ? u.android : null;
  if (app) L.push(['Buy in app', app]); if (u.web) L.push(['Buy ticket', u.web]);
  if (l.agencyFareUrl) L.push(['Fares', l.agencyFareUrl]);
  if (['HIGHSPEED_RAIL','LONG_DISTANCE','NIGHT_RAIL'].includes(l.mode) || /^(ICE|IC|EC|ECE)(\s|\d|$)/i.test(lname(l) || '')) L.push(['Book on bahn.de', 'https://www.bahn.de/']);
  if (/zugspitz/i.test((l.agencyName || '') + ' ' + lname(l))) L.push(['Zugspitzbahn tickets', 'https://zugspitze.de/en/Tickets-Prices']);
  if (l.agencyUrl) L.push(['Official website', l.agencyUrl]);
  L.push(['Search tickets', 'https://www.google.com/search?q=' + encodeURIComponent(`${l.agencyName || ''} ${lname(l)} ${l.from.name} ${l.to.name} Ticket`)]);
  const seen = new Set(); return L.filter(([, h]) => /^https?:/i.test(h) && !seen.has(h) && seen.add(h));
}
function liveCompare(l) {
  const parts = [];
  if (l._alt) {
    const base = l._baseDep && l.realTime && !l._fromWorker ? mins(l._baseDep, l.scheduledStartTime) : null;
    if (base != null) parts.push(`DELFI ${base > 0 ? '+' + base : base === 0 ? 'on time' : base}`);
    for (const [s, x] of Object.entries(l._alt)) if (x.rt && x.dep) { const m = mins(x.dep, l.scheduledStartTime); parts.push(`${SRC_NAME[s] || s} ${m > 0 ? '+' + m : m === 0 ? 'on time' : m}${x.cancelled ? ' cancelled' : ''}`); }
  }
  return parts.length > 1 ? `<div class="cmp">Live sources: ${esc(parts.join(' · '))}${l._depSrc ? ` – using ${esc(SRC_NAME[l._depSrc] || l._depSrc)}` : ''}</div>` : parts.length === 1 ? `<div class="cmp">Live: ${esc(parts[0])}</div>` : '';
}
// position of a vehicle on a leg right now
function legStops(l) {
  return [{name:l.from.name, lat:l.from.lat, lon:l.from.lon, arr:l.from.departure || l.startTime, dep:l.from.departure || l.startTime}]
    .concat((l.intermediateStops || []).map(s => ({name:s.name, lat:s.lat, lon:s.lon, arr:s.arrival || s.departure, dep:s.departure || s.arrival, cancelled:s.cancelled})))
    .concat([{name:l.to.name, lat:l.to.lat, lon:l.to.lon, arr:l.to.arrival || l.endTime, dep:l.to.arrival || l.endTime}]);
}
function legPos(l, now = Date.now()) {
  const st = legStops(l);
  if (now < +d(st[0].dep)) return {state:'before', mins:Math.ceil((d(st[0].dep) - now) / 60000)};
  if (now >= +d(st[st.length - 1].arr)) return {state:'after'};
  for (let i = 0; i < st.length - 1; i++) {
    const a = st[i], b = st[i + 1];
    if (now >= +d(a.arr) && now < +d(a.dep)) return {state:'at', i, stop:a, frac:0, st};
    if (now >= +d(a.dep) && now < +d(b.arr)) return {state:'between', i, a, b, frac:(now - d(a.dep)) / (d(b.arr) - d(a.dep)), st};
  }
  return {state:'after'};
}
function progHTML(l) {
  const p = legPos(l);
  if (p.state === 'between') {
    const done = (p.i + p.frac) / (p.st.length - 1) * 100;
    return `<div class="prog">● Now between ${esc(p.a.name)} and ${esc(p.b.name)} – next stop ${esc(hm(p.b.arr))}<div class="pb"><i style="width:${done.toFixed(1)}%"></i></div></div>`;
  }
  if (p.state === 'at') return `<div class="prog">● Now at ${esc(p.stop.name)}<div class="pb"><i style="width:${(p.i / (p.st.length - 1) * 100).toFixed(1)}%"></i></div></div>`;
  if (p.state === 'before' && p.mins <= 30) return `<div class="prog" style="color:var(--amber)">Departs in ${p.mins} min</div>`;
  return '';
}
function walkHTML(l, i, n) {
  const w = walkInfo(l), from = l.from, to = l.to;
  // first walk: from the user's location, only when they're near; other walks: only if they're real walks
  let g = null, gl = 'Open walk in Google Maps ↗';
  if (i === 0) { if (nearStart(S.cur)) { g = gmaps(to); gl = 'Directions from my location ↗'; } }
  else if ((l.duration || 0) >= 180 || (l.distance || 0) >= 250) g = gmaps(to, from);
  const dirs = (l.steps || []).filter(s => s.distance >= 15 || ['STAIRS','ELEVATOR'].includes(s.relativeDirection)).slice(0, 25).map(s => {
    const dir = {LEFT:'Turn left', HARD_LEFT:'Sharp left', SLIGHTLY_LEFT:'Bear left', RIGHT:'Turn right', HARD_RIGHT:'Sharp right', SLIGHTLY_RIGHT:'Bear right', CONTINUE:'Continue', DEPART:'Start', STAIRS:'Take the stairs', ELEVATOR:'Take the lift', UTURN_LEFT:'U-turn', UTURN_RIGHT:'U-turn', CIRCLE_CLOCKWISE:'Roundabout', CIRCLE_COUNTERCLOCKWISE:'Roundabout'}[s.relativeDirection] || 'Continue';
    return `<li>${esc(dir)}${s.streetName && !/^\d+$/.test(s.streetName) ? ' on ' + esc(s.streetName) : ''} · ${Math.round(s.distance)} m${s.elevationUp > 2 ? ` ↗${Math.round(s.elevationUp)} m` : ''}</li>`;
  }).join('');
  const bits = [`${Math.max(1, Math.round(l.duration / 60))} min`]; if (l.distance) bits.push(`${Math.round(l.distance)} m`);
  if (l._est) bits.push('estimated');
  if (l.steps && l.steps.length) { bits.push(w.feel + (w.up ? ` (↗${w.up} m ↘${w.down} m)` : '')); if (w.stairs) bits.push(`${w.stairs}× stairs`); if (w.lift) bits.push(`${w.lift}× lift`); }
  return `<div class="walkt">🚶 <b>Walk</b>${i === 0 ? ` from ${esc(from.name === 'START' ? 'start' : from.name)}` : ''}${i === n - 1 ? ` to ${esc(to.name === 'END' ? 'destination' : to.name)}` : ''} <span class="wl">· ${esc(bits.join(' · '))}</span>
    ${g ? `<div class="tl" style="margin-top:4px"><a href="${esc(g)}" target="_blank" rel="noopener">${gl}</a></div>` : ''}
    ${dirs ? `<details><summary>Step-by-step directions</summary><ol>${dirs}</ol></details>` : ''}</div>`;
}
function renderJourney() {
  const it = S.cur, A = analyze(it), el = $('v-journey');
  const xBy = {}; A.xfers.forEach(x => { xBy[x.before] = x; });
  const ago = S.lastUpd ? Math.round((Date.now() - S.lastUpd) / 1000) : null;
  const saved = store.get('saved', []).some(x => x.sig === sigIt(it));
  let h = `<div class="live${S.track ? ' on' : ''}"><span class="dot"></span><span class="s" id="jlive">${S.track ? `Live tracking · ${ago != null ? 'updated ' + (ago < 60 ? ago + 's' : Math.round(ago / 60) + ' min') + ' ago' : 'starting…'}` : (A.live ? 'Live data available' : 'Timetable only')}</span>
    <button class="btn sm${S.track ? '' : ' red'}" id="tbtn">${S.track ? 'Stop' : 'Track live'}</button><button class="btn sm" id="jsave" aria-label="Save journey">${saved ? '★' : '☆'}</button><button class="btn sm" id="hbtn">◎ Re-plan</button><button class="btn sm" id="jshare" aria-label="Copy journey">⧉</button></div>`;
  if (S.track && opts.notify === false && 'Notification' in window) h += `<div class="info">Turn on alerts to get a notification when a connection breaks or your platform changes. <button class="btn sm" id="nbtn">Enable alerts</button></div>`;
  if (A.broken) {
    const where = A.broken.type === 'cancel' ? `${esc(lname(A.broken.leg))} is cancelled${A.broken.leg._cxSrc ? ' (reported by ' + esc(A.broken.leg._cxSrc.map(s => SRC_NAME[s] || s).join(', ')) + ')' : ''}` : `You will likely miss ${esc(lname(A.broken.x.b))} at ${esc(A.broken.x.at)} (${-A.broken.x.margin} min short)`;
    h += `<div class="alert"><b>⚠ ${where}</b>${S.alts ? (S.alts.length ? 'Best new routes from there:' : 'No alternative found yet – tap ◎ Re-plan to search from where you are.') : '<span class="spin"></span> Finding a new route…'}${S.alts && S.alts.length ? `<div class="alts">${S.alts.map((a, i) => `<button class="it" data-alt="${i}">${itinSummary(a)}</button>`).join('')}</div>` : ''}</div>`;
  } else if (A.worst && A.worst.margin < 3) h += `<div class="alert amber"><b>Tight change at ${esc(A.worst.at)}</b>Only ${A.worst.margin} min${A.worst.walk ? ` including ${A.worst.walk} min walk` : ''}. With live tracking on, you'll get a new route automatically if it breaks.</div>`;
  if (!dtOK(it)) h += `<div class="alert gold"><b>€ Not fully covered by the Deutschlandticket</b>${esc(it.legs.filter(isPaid).map(l => `${lname(l)} (${l.from.name} → ${l.to.name})`).join(', '))} needs a separate ticket. Buy links are at that part below.</div>`;
  if (it.legs.some(abroad)) h += `<div class="info">Part of this route runs outside Germany. The Deutschlandticket is only valid on some cross-border sections – check before you travel.</div>`;
  h += `<div class="route"><b>${esc(hm(it.startTime))} → ${esc(hm(it.endTime))}${dayLabel(it.startTime) ? ' · ' + esc(dayLabel(it.startTime)) : ''}</b><span class="mut">${esc(dur(it.duration))} · ${it.transfers} change${it.transfers === 1 ? '' : 's'}${A.xfers.length ? relBadge(A.rel) : ''}</span></div>`;
  h += `<div class="srcs">${(it._src || ['transitous']).map(s => `<span class="y">${esc(SRC_NAME[s] || s)}</span>`).join('')}</div>`;
  h += `<div id="map"></div>`;
  const ns = nearStart(it);
  if (ns && isTransit(it.legs[0]) && ns.dist > 0.15) {
    const mode = ns.dist <= 2.5 ? 'walking' : 'transit';
    h += `<div class="leg"><div></div><div class="bar w"></div><div class="walkt">📍 You're ${ns.dist < 1 ? Math.round(ns.dist * 1000) + ' m' : ns.dist.toFixed(1) + ' km'} from ${esc(ns.stop.name)}<div class="tl" style="margin-top:4px"><a href="${esc(gmaps(ns.stop, null, mode))}" target="_blank" rel="noopener">Directions from my location ↗</a></div></div></div>`;
  }
  it.legs.forEach((l, i) => {
    if (!isTransit(l)) {
      if ((l.duration || 0) < 45 && i > 0 && i < it.legs.length - 1) return;
      h += `<div class="leg"><div></div><div class="bar w"></div>${walkHTML(l, i, it.legs.length)}</div>`; return;
    }
    const c = l.routeColor ? '#' + l.routeColor : (MODE_COLOR[l.mode] || '#333');
    const x = xBy[i]; if (x) h += `<div class="leg"><div></div><div></div><div><span class="xfer ${xcls(x.margin)}">${esc(xtxt(x))}</span></div></div>`;
    if (l.interlineWithPreviousLeg) h += `<div class="leg"><div></div><div></div><div class="xfer g">Stay seated – the train continues as ${esc(lname(l))}</div></div>`;
    const inter = l.intermediateStops || [], now = Date.now();
    h += `<div class="leg" style="--c:${esc(c)}"><div class="tm">${timeCell(l.startTime, l.scheduledStartTime)}</div><div class="bar"></div><div class="stop"><button class="n" data-board="${i}:f">${esc(l.from.name)}</button>${trk(l.from)}${l.from.cancelled ? ' <span class="cx">stop cancelled</span>' : ''}</div></div>
    <div class="leg" style="--c:${esc(c)}"><div></div><div class="bar"></div><div class="ride"><div class="ln">${chipFor(l, `data-trip="${i}" role="button" tabindex="0" style="cursor:pointer"`)}<span class="hd">→ ${esc(l.headsign || l.to.name)}</span>${l.cancelled ? '<span class="cx">CANCELLED</span>' : ''}</div>
      <div class="ag">${(/\((\d+)\)$/.exec(lname(l)) || [])[1] ? 'Train ' + esc(/\((\d+)\)$/.exec(lname(l))[1]) + ' · ' : ''}${esc(l.agencyName || '')}${l.realTime ? ' · <span class="ok">live</span>' : ' · timetable'} · ${esc(dur(l.duration))}${l.tripId && !l._fromWorker ? ` · <a href="#" data-trip="${i}">all stops &amp; live position</a>` : ''}</div>
      ${l._stayOn ? `<div class="cmp ok">Stay on until ${esc(l.to.name)} – shorter walk to your destination</div>` : ''}${liveCompare(l)}${progHTML(l)}
      ${inter.length ? `<details class="inter"${legPos(l).state === 'between' || legPos(l).state === 'at' ? ' open' : ''}><summary>${inter.length} stop${inter.length > 1 ? 's' : ''} in between</summary><ol>${inter.map(s => { const t = s.arrival || s.departure; return `<li class="${s.cancelled ? 'x' : d(t) < now ? 'past' : ''}"><span>${esc(hm(t))}</span><span>${esc(s.name)} ${delayTxt(t, s.scheduledArrival || s.scheduledDeparture)}${s.track ? ` <span class="mut">Pl. ${esc(s.track)}</span>` : ''}</span></li>`; }).join('')}</ol></details>` : ''}
      ${isPaid(l) ? `<div class="paidbox"><b>€ Extra ticket needed</b> – not valid with the Deutschlandticket${l.reservation === 'COMPULSORY' ? '. Reservation required.' : ''}<div class="tl">${ticketLinks(l).map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)} ↗</a>`).join('')}</div></div>` : ''}
      ${alertsHTML(l.alerts)}</div></div>
    <div class="leg" style="--c:${esc(c)}"><div class="tm">${timeCell(l.endTime, l.scheduledEndTime)}</div><div class="bar"></div><div class="stop"><button class="n" data-board="${i}:t">${esc(l.to.name)}</button>${trk(l.to)}${l.to.cancelled ? ' <span class="cx">stop cancelled</span>' : ''}</div></div>`;
  });
  h += `<p class="meta" style="margin-top:18px">Red times include live delays; struck-through times are the timetable. Tap a stop for its departures, or a line for all its stops and where it is now.</p>`;
  el.innerHTML = h;
  if (S.view === 'journey') setTimeout(drawMap, 30);
}
$('v-journey').addEventListener('click', e => {
  const t = e.target.closest('button,a,[data-trip]'); if (!t) return;
  if (t.dataset.trip != null) { e.preventDefault(); openTrip(S.cur.legs[+t.dataset.trip]); return; }
  if (t.dataset.board) { const [i, w] = t.dataset.board.split(':'); const l = S.cur.legs[+i]; openBoard(w === 'f' ? l.from : l.to, w === 'f' ? l.scheduledStartTime : l.scheduledEndTime); return; }
  if (t.id === 'tbtn') S.track ? stopTrack() : startTrack();
  else if (t.id === 'hbtn') replanFromHere();
  else if (t.id === 'jsave') toggleSave();
  else if (t.id === 'jshare') copyJourney(t);
  else if (t.id === 'nbtn') enableNotify();
  else if (t.dataset.alt != null) { const a = S.alts[+t.dataset.alt]; S.cur = a; S.alts = null; persistTrack(); renderJourney(); window.scrollTo(0, 0); tick(); }
});
function copyJourney(btn) {
  const it = S.cur, lines = [`${hm(it.startTime)} → ${hm(it.endTime)} (${dur(it.duration)})`];
  for (const l of tLegs(it)) lines.push(`${hm(l.startTime)} ${l.from.name}${l.from.track ? ' Pl. ' + l.from.track : ''} – ${lname(l)} → ${hm(l.endTime)} ${l.to.name}${l.to.track ? ' Pl. ' + l.to.track : ''}`);
  const txt = lines.join('\n');
  (navigator.share ? navigator.share({text:txt}).catch(() => {}) : navigator.clipboard.writeText(txt).then(() => { btn.textContent = '✓'; setTimeout(() => btn.textContent = '⧉', 1500); })).catch(() => {});
}

/* ---------------- map ---------------- */
function decode(enc, prec) {
  const f = Math.pow(10, prec || 6), out = []; let i = 0, lat = 0, lng = 0;
  while (i < enc.length) {
    let b, s = 0, r = 0; do { b = enc.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); lat += r & 1 ? ~(r >> 1) : r >> 1;
    s = 0; r = 0; do { b = enc.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); lng += r & 1 ? ~(r >> 1) : r >> 1;
    out.push([lat / f, lng / f]);
  }
  return out;
}
function legLine(l) {
  if (l.legGeometry && l.legGeometry.points) try { const p = decode(l.legGeometry.points, l.legGeometry.precision); if (p.length > 1) return p; } catch (e) {}
  return legStops(l).filter(s => s.lat != null).map(s => [s.lat, s.lon]);
}
function posOnLine(line, a, b, frac) {
  // interpolate along the polyline between the points closest to stops a and b
  const near = s => { let bi = 0, bd = Infinity; line.forEach((p, i) => { const dd = (p[0] - s.lat) ** 2 + (p[1] - s.lon) ** 2; if (dd < bd) { bd = dd; bi = i; } }); return bi; };
  let i0 = near(a), i1 = near(b); if (i1 <= i0) return [a.lat + (b.lat - a.lat) * frac, a.lon + (b.lon - a.lon) * frac];
  const seg = line.slice(i0, i1 + 1), len = []; let tot = 0;
  for (let k = 1; k < seg.length; k++) { const dd = Math.hypot(seg[k][0] - seg[k - 1][0], (seg[k][1] - seg[k - 1][1]) * .65); len.push(dd); tot += dd; }
  let target = tot * frac;
  for (let k = 0; k < len.length; k++) { if (target <= len[k]) { const f = len[k] ? target / len[k] : 0; return [seg[k][0] + (seg[k + 1][0] - seg[k][0]) * f, seg[k][1] + (seg[k + 1][1] - seg[k][1]) * f]; } target -= len[k]; }
  return seg[seg.length - 1];
}
function vehicleMarkers(legs, layer) {
  for (const l of legs) {
    if (!isTransit(l)) continue; const p = legPos(l);
    if (p.state !== 'between' && p.state !== 'at') continue;
    const pos = p.state === 'at' ? [p.stop.lat, p.stop.lon] : posOnLine(legLine(l), p.a, p.b, p.frac);
    if (pos[0] == null) continue;
    const c = l.routeColor ? '#' + l.routeColor : (MODE_COLOR[l.mode] || '#333');
    L.circleMarker(pos, {radius:10, color:'#fff', weight:3, fillColor:c, fillOpacity:1}).bindTooltip(lname(l) + ' – now', {permanent:true, direction:'top', offset:[0, -8]}).addTo(layer);
  }
}
function drawMap(target, legs) {
  const el = target || $('map'); if (!el || typeof L === 'undefined') return;
  legs = legs || (S.cur && S.cur.legs); if (!legs) return;
  if (el._map) { el._map.remove(); el._map = null; }
  const m = L.map(el, {zoomControl:false, attributionControl:true}); el._map = m;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:19, attribution:'© OpenStreetMap'}).addTo(m);
  const g = L.featureGroup().addTo(m);
  for (const l of legs) {
    const line = legLine(l); if (line.length < 2) continue;
    const c = isTransit(l) ? (l.routeColor ? '#' + l.routeColor : (MODE_COLOR[l.mode] || '#333')) : '#777';
    L.polyline(line, {color:c, weight:isTransit(l) ? 5 : 4, dashArray:isTransit(l) ? null : '4 8', opacity:.9}).addTo(g);
    if (isTransit(l)) for (const s of [l.from, l.to]) if (s.lat != null) L.circleMarker([s.lat, s.lon], {radius:5, color:c, weight:3, fillColor:'#fff', fillOpacity:1}).bindTooltip(s.name).addTo(g);
  }
  vehicleMarkers(legs, g);
  if (S.myPos && (S.track || S.view === 'trip')) L.circleMarker(S.myPos, {radius:7, color:'#fff', weight:2, fillColor:'#1a73e8', fillOpacity:1}).bindTooltip('You').addTo(g);
  try { m.fitBounds(g.getBounds(), {padding:[24, 24]}); } catch (e) { m.setView([51.16, 10.45], 6); }
}

/* ---------------- trip view (all stops + live position) ---------------- */
async function openTrip(l) {
  S.trip = {leg:l, data:null, err:null}; renderTrip(); show('trip');
  const load = async () => {
    try { const r = await getTrip(l.tripId); S.trip.data = r.legs && r.legs[0] ? r : null; S.trip.err = null; if (S.trip.data) await addCities(placesOf([S.trip.data])); }
    catch (e) { S.trip.err = e.message; }
    if (S.view === 'trip') renderTrip();
  };
  await load(); clearInterval(S.tripT); S.tripT = setInterval(() => { if (S.view === 'trip' && !document.hidden) load(); }, 30000);
}
function renderTrip() {
  const T = S.trip, el = $('v-trip'), base = T.leg;
  const tl = T.data ? T.data.legs.find(isTransit) || T.data.legs[0] : base;
  const st = [Object.assign({}, tl.from, {arrival:tl.from.arrival, departure:tl.from.departure || tl.startTime, scheduledDeparture:tl.from.scheduledDeparture || tl.scheduledStartTime})]
    .concat(tl.intermediateStops || []).concat([Object.assign({}, tl.to, {arrival:tl.to.arrival || tl.endTime, scheduledArrival:tl.to.scheduledArrival || tl.scheduledEndTime})]);
  const p = legPos(tl), now = Date.now();
  const yourFrom = base.from.name, yourTo = base.to.name;
  el.innerHTML = `<div class="route"><span>${chipFor(tl)} <b>→ ${esc(tl.headsign || tl.to.name)}</b></span><button class="btn sm" id="trref">↻</button></div>
  <div class="ag">${esc(tl.agencyName || '')} · ${tl.realTime ? '<span class="ok">live</span>' : 'timetable'} · updates every 30 s</div>
  ${T.err ? `<div class="err">Couldn't load the full trip (${esc(T.err)}). Showing your part only.</div>` : ''}
  ${progHTML(tl)}
  <div id="tmap" style="height:240px;margin:10px 0;border-radius:6px;background:var(--card)"></div>
  <ol class="stops">${st.map((s, i) => {
    const t = s.departure || s.arrival, sch = s.scheduledDeparture || s.scheduledArrival;
    const past = d(s.arrival || s.departure) < now && !(p.state === 'at' && p.i === i);
    const here = p.state === 'at' && p.i === i, mine = s.name === yourFrom || s.name === yourTo;
    const nextUp = p.state === 'between' && p.i + 1 === i;
    return `<li class="${s.cancelled ? 'x' : here ? 'here' : past ? 'past' : ''}"><span>${esc(hm(t))}</span><span>${nextUp ? '<b class="ok">▶ </b>' : ''}${mine ? '<b>' : ''}${esc(s.name)}${mine ? '</b>' : ''} ${delayTxt(t, sch)}${s.track ? ` <span class="mut">Pl. ${esc(s.track)}</span>` : ''}${here ? ' <b>● here now</b>' : ''}${s.cancelled ? ' <span class="cx">cancelled</span>' : ''}</span></li>`;
  }).join('')}</ol>`;
  $('trref').onclick = () => openTrip(base);
  setTimeout(() => drawMap($('tmap'), [tl]), 30);
}

/* ---------------- departures board ---------------- */
async function openBoard(place, time) {
  S.board = {place, time:Math.max(Date.now() - 5 * 60000, +d(time) - 15 * 60000), list:[], err:null, loading:true}; renderBoard(); show('board');
  await loadBoard();
}
async function loadBoard(cursor, append) {
  const B = S.board;
  try {
    const id = B.place.parentId || B.place.stopId;
    if (!id) throw new Error('No stop id for this place');
    const r = await getBoard(id, B.time, cursor);
    B.list = append === 'prev' ? (r.stopTimes || []).concat(B.list) : append === 'next' ? B.list.concat(r.stopTimes || []) : (r.stopTimes || []);
    B.prev = r.previousPageCursor; B.next = r.nextPageCursor; B.err = null;
  } catch (e) { B.err = e.message; }
  B.loading = false; renderBoard();
}
function renderBoard() {
  const B = S.board, el = $('v-board');
  el.innerHTML = `<div class="route"><b>${esc(B.place.name)}</b></div>
  <div class="tbar"><button class="btn sm" id="bprev">‹ Earlier</button><span class="mid" style="padding-top:10px">Departures</span><button class="btn sm" id="bnext">Later ›</button></div>
  ${B.loading ? '<p><span class="spin"></span> Loading…</p>' : ''}${B.err ? `<div class="err">${esc(B.err)}</div>` : ''}
  ${B.list.map((s, i) => { const p = s.place, l = Object.assign({}, s, {from:p, to:p}); const t = p.departure || p.arrival, sch = p.scheduledDeparture || p.scheduledArrival;
    return `<button class="brd" data-i="${i}"><span class="big" style="font-size:18px">${esc(hm(t))}</span><span>${chipFor(l)}</span><span class="h">${esc(s.headsign || '')}${s.cancelled || s.tripCancelled ? ' <span class="cx">cancelled</span>' : ''}</span><span>${delayTxt(t, sch)}${p.track ? ` <span class="trk${p.scheduledTrack && p.track !== p.scheduledTrack ? ' chg' : ''}">${esc(p.track)}</span>` : ''}</span></button>`; }).join('')}`;
  el.onclick = e => { const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'bprev' && B.prev) loadBoard(B.prev, 'prev'); else if (t.id === 'bnext' && B.next) loadBoard(B.next, 'next');
    else if (t.dataset.i) { const s = B.list[+t.dataset.i]; if (s.tripId) openTrip(Object.assign({}, s, {from:s.place, to:s.place, startTime:s.place.departure, endTime:s.place.arrival || s.place.departure, scheduledStartTime:s.place.scheduledDeparture, scheduledEndTime:s.place.scheduledArrival})); } };
}

/* ---------------- live tracking ---------------- */
function persistTrack() { if (S.track) store.set('tracked', {it:S.cur, params:S.curParams, from:S.from, to:S.to}); }
function startTrack() {
  S.track = true; S.notified = {}; persistTrack(); renderJourney(); tick();
  clearInterval(S.timer); S.timer = setInterval(tick, 60000);
  clearInterval(S.agoT); S.agoT = setInterval(() => { const s = $('jlive'); if (s && S.track && S.lastUpd) { const a = Math.round((Date.now() - S.lastUpd) / 1000); s.textContent = `Live tracking · updated ${a < 60 ? a + 's' : Math.round(a / 60) + ' min'} ago`; } }, 5000);
  try { navigator.wakeLock && navigator.wakeLock.request('screen').then(w => { S.wl = w; }).catch(() => {}); } catch (e) {}
  if (navigator.geolocation && S.watchId == null) S.watchId = navigator.geolocation.watchPosition(p => { S.myPos = [p.coords.latitude, p.coords.longitude]; S.posAt = Date.now(); }, () => {}, {enableHighAccuracy:true, maximumAge:20000});
}
function stopTrack(silent) {
  S.track = false; clearInterval(S.timer); clearInterval(S.agoT); store.del('tracked');
  try { S.wl && S.wl.release(); } catch (e) {}
  if (S.watchId != null) { navigator.geolocation.clearWatch(S.watchId); S.watchId = null; }
  if (!silent && S.view === 'journey' && S.cur) renderJourney();
}
async function refreshCurrent() {
  const it = S.cur;
  if (it.id && !/^[a-z]+:/.test(it.id)) { try { const r = await refreshItin(it.id); if (r && r.legs && r.legs.length) { r._src = it._src; return r; } } catch (e) {} }
  const first = it.legs[0], last = it.legs[it.legs.length - 1];
  const params = S.curParams || {fromPlace:placeStr(first.from), toPlace:placeStr(last.to)};
  const r = await plan({fromPlace:params.fromPlace, toPlace:params.toPlace, time:new Date(d(first.scheduledStartTime) - 10 * 60000).toISOString(), numItineraries:'10', searchWindow:'3600'}, dtOK(it) ? DT_MODES : ALL_MODES);
  const want = sigIt(it); const f = (r.itineraries || []).find(x => sigIt(x) === want); if (f) f._src = it._src; return f || null;
}
async function liveCheck() {
  // cross-check upcoming legs with DB and regional systems
  if (!workerUrl || !S.cur) return;
  const now = Date.now(), legs = tLegs(S.cur).filter(l => d(l.endTime) > now - 5 * 60000).slice(0, 4);
  const r = await workerCheck(legs); if (!r || !r.sources) return;
  for (const [src, s] of Object.entries(r.sources)) if (s.ok && Array.isArray(s.data)) s.data.forEach((x, i) => {
    const l = legs[i]; if (!l || (!x.dep && !x.arr)) return;
    addAlt(l, src, {rt:(x.dep && x.dep.delay != null) || (x.arr && x.arr.delay != null), dep:x.dep && x.dep.when, arr:x.arr && x.arr.when,
      trk:x.dep && x.dep.platform, atrk:x.arr && x.arr.platform, cancelled:(x.dep && x.dep.cancelled) || (x.arr && x.arr.cancelled)});
    bestLive(l);
  });
  fixTimes(S.cur); S.cur._src = Array.from(new Set([...(S.cur._src || ['transitous']), ...Object.keys(r.sources).filter(k => r.sources[k].ok)]));
  if (S.view === 'journey') renderJourney();
}
async function tick() {
  if (!S.track || !S.cur) return;
  const before = JSON.stringify(tLegs(S.cur).map(l => [l.from.track, l.to.track]));
  try {
    const fresh = await refreshCurrent();
    if (fresh) { tLegs(fresh).forEach((l, i) => { const o = tLegs(S.cur)[i]; if (o && o._alt) { l._alt = o._alt; } }); S.cur = fresh; }
    await liveCheck();
    S.lastUpd = Date.now(); persistTrack();
    const A = analyze(S.cur);
    if (A.broken) { S.alts = null; renderJourney(); notify('Connection at risk', A.broken.type === 'cancel' ? `${lname(A.broken.leg)} is cancelled. Finding a new route…` : `You'll likely miss ${lname(A.broken.x.b)} at ${A.broken.x.at}. Finding a new route…`, 'broken' + sigIt(S.cur)); await findAlternatives(A); }
    else S.alts = null;
    const after = JSON.stringify(tLegs(S.cur).map(l => [l.from.track, l.to.track]));
    if (before !== after) notify('Platform change', tLegs(S.cur).map(l => `${lname(l)}: Pl. ${l.from.track || '?'}`).join(', '), 'trk' + after);
    const next = tLegs(S.cur).find(l => d(l.startTime) > Date.now());
    if (next) { const m = mins(next.startTime, new Date().toISOString()); if (m <= 4 && m >= 0) notify(`${lname(next)} leaves in ${m} min`, `${next.from.name}${next.from.track ? ', platform ' + next.from.track : ''}`, 'dep' + sigLeg(next)); }
    if (Date.now() > +d(S.cur.endTime) + 5 * 60000) stopTrack();
  } catch (e) {}
  if (S.view === 'journey') renderJourney();
}
async function findAlternatives(A) {
  let from, time; const legs = S.cur.legs;
  if (A.broken.type === 'missed') { const a = A.broken.x.a; from = placeStr(a.to); time = a.endTime; }
  else { const idx = legs.indexOf(A.broken.leg); const prev = legs.slice(0, idx).reverse().find(isTransit);
    if (prev) { from = placeStr(prev.to); time = prev.endTime; } else { from = S.myPos ? S.myPos.join(',') : placeStr(A.broken.leg.from); time = new Date().toISOString(); } }
  const last = legs[legs.length - 1]; const to = (S.curParams && S.curParams.toPlace) || placeStr(last.to);
  const q = {fromPlace:from, toPlace:to, time:new Date(Math.max(Date.now() - 60000, +d(time))).toISOString()};
  try {
    const r = await plan(q); S.alts = (r.itineraries || []).filter(dtOK).filter(x => !analyze(x).broken).slice(0, 3);
    if (!S.alts.length && opts.showPaid) { const r2 = await plan(q, ALL_MODES); S.alts = (r2.itineraries || []).filter(x => !analyze(x).broken).slice(0, 3); }
  } catch (e) { S.alts = []; }
  if (S.view === 'journey') renderJourney();
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {}
}
async function replanFromHere() {
  const b = $('hbtn'); if (b) b.innerHTML = '<span class="spin"></span>';
  try {
    const p = await locate(); const last = S.cur.legs[S.cur.legs.length - 1];
    S.from = {name:'My location', place:p.join(','), ll:p.join(',')}; $('from').value = 'My location';
    if (!S.to) S.to = {name:last.to.name, place:(S.curParams && S.curParams.toPlace) || placeStr(last.to), ll:`${last.to.lat},${last.to.lon}`};
    setWhen('now'); stopTrack(true); await search('refresh');
  } catch (e) {
    if (b) b.textContent = '◎ Re-plan';
    $('v-journey').insertAdjacentHTML('afterbegin', '<div class="err">Couldn\'t get your location. Allow location access, or go back and search from your current stop.</div>');
  }
}
async function enableNotify() {
  try { const p = await Notification.requestPermission(); opts.notify = p === 'granted'; saveOpts(); } catch (e) {}
  renderJourney();
}
async function notify(title, body, tag) {
  if (S.notified[tag]) return; S.notified[tag] = 1;
  try { navigator.vibrate && navigator.vibrate(200); } catch (e) {}
  if (!opts.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) reg.showNotification(title, {body, tag, icon:'icon-192.png'}); else new Notification(title, {body, tag}); } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.track) tick(); });

/* ---------------- saved journeys ---------------- */
function toggleSave() {
  let s = store.get('saved', []); const k = sigIt(S.cur); const i = s.findIndex(x => x.sig === k);
  if (i >= 0) s.splice(i, 1); else s.unshift({sig:k, it:S.cur, params:S.curParams, from:S.from, to:S.to, savedAt:Date.now()});
  store.set('saved', s.slice(0, 30)); renderJourney();
}
function renderSaved() {
  const s = store.get('saved', []).filter(x => +d(x.it.endTime) > Date.now() - 6 * 3600000); store.set('saved', s);
  const el = $('v-saved');
  el.innerHTML = `<p class="sec">Saved journeys</p>${s.length ? s.map((x, i) => `<div style="position:relative"><button class="it" data-i="${i}">${itinSummary(x.it)}<div class="meta">${esc((x.from && x.from.name) || x.it.legs[0].from.name)} → ${esc((x.to && x.to.name) || x.it.legs[x.it.legs.length - 1].to.name)}</div></button><button class="btn sm" data-del="${i}" style="position:absolute;right:0;top:12px" aria-label="Remove">✕</button></div>`).join('') : '<p class="mut">Tap ☆ on a journey to save it here. Saved journeys refresh with live data when you open them.</p>'}
  <p class="sec">Favourite routes</p>${store.get('favs', []).map(x => `<div class="mut" style="padding:6px 0">${esc(x.from.name)} → ${esc(x.to.name)}</div>`).join('') || '<p class="mut">Tap ☆ next to a route on the results page.</p>'}`;
  el.onclick = e => { const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.del) { s.splice(+t.dataset.del, 1); store.set('saved', s); renderSaved(); return; }
    if (t.dataset.i) { const x = s[+t.dataset.i]; S.from = x.from || S.from; S.to = x.to || S.to; openJourney(x.it, x.params);
      refreshCurrent().then(f => { if (f && S.cur === x.it) { S.cur = f; renderJourney(); } }).catch(() => {}); } };
}

/* ---------------- settings ---------------- */
function renderSettings() {
  const el = $('v-settings');
  el.innerHTML = `<div class="set">
  <p class="sec">Walking</p>
  <label>Walking speed<select id="o-speed"><option value="slow">Slow</option><option value="normal">Normal</option><option value="fast">Fast</option></select></label>
  <label><span>Avoid hills<small>Prefer flatter walking routes</small></span><select id="o-hills"><option value="NONE">No</option><option value="LOW">A bit</option><option value="HIGH">Strongly</option></select></label>
  <label><span>Step-free (wheelchair, pram, luggage)<small>Avoid stairs on walks and changes</small></span><input type="checkbox" id="o-wheelchair"></label>
  <p class="sec">Connections</p>
  <label><span>Change time<small>Normal is close to DB's own change times</small></span><select id="o-xfer"><option value="fast">Fast (open-data minimum)</option><option value="normal">Normal (DB-like, min 3 min)</option><option value="relaxed">Relaxed (min 5 min)</option></select></label>
  <label><span>Extra time at each change<small>On top of the normal minimum</small></span><select id="o-buffer"><option value="0">None</option><option value="2">+2 min</option><option value="5">+5 min</option><option value="10">+10 min</option></select></label>
  <label><span>I'm taking a bike<small>Only trains and buses that allow bikes</small></span><input type="checkbox" id="o-bike"></label>
  <label><span>Show routes needing an extra ticket<small>ICE/IC, FlixTrain, mountain railways (marked €)</small></span><input type="checkbox" id="o-showPaid"></label>
  <p class="sec">Live data from DB &amp; regional systems</p>
  <label style="display:block"><span>Live-data server address<small>Your Cloudflare Worker, e.g. https://dticket-route.yourname.workers.dev</small></span>
    <input class="txt" id="o-workerUrl" style="width:100%;margin-top:6px" placeholder="https://…workers.dev" inputmode="url" autocomplete="off"></label>
  <div class="row"><button class="btn" id="o-test">Test connection</button><span id="o-res" class="mut"></span></div>
  <p class="sec">Alerts</p>
  <label><span>Notifications during live tracking<small>Broken connections, platform changes, departing soon</small></span><input type="checkbox" id="o-notify"></label>
  <p class="note">Routing uses the RAPTOR-based MOTIS engine (the same family of algorithms used by DB and most journey planners) on the Germany-wide DELFI timetable and live feeds. Results from DB and regional systems are merged in; when sources disagree on a delay, the larger delay is used so tight changes aren't over-promised. App version 2.1 (build 13).</p></div>`;
  for (const k of ['xfer','speed','hills','buffer']) { const s = $('o-' + k); s.value = String(opts[k]); s.onchange = () => { opts[k] = k === 'buffer' ? +s.value : s.value; saveOpts(); }; }
  for (const k of ['wheelchair','bike','showPaid']) { const c = $('o-' + k); c.checked = !!opts[k]; c.onchange = () => { opts[k] = c.checked; saveOpts(); }; }
  const n = $('o-notify'); n.checked = !!opts.notify && 'Notification' in window && Notification.permission === 'granted';
  n.onchange = async () => { if (n.checked) { try { opts.notify = (await Notification.requestPermission()) === 'granted'; } catch (e) { opts.notify = false; } n.checked = opts.notify; } else opts.notify = false; saveOpts(); };
  const w = $('o-workerUrl'); w.value = opts.workerUrl || workerUrl || '';
  w.onchange = () => { opts.workerUrl = w.value.trim(); workerUrl = opts.workerUrl || CONFIG.workerUrl || ''; saveOpts(); };
  $('o-test').onclick = async () => {
    const r = $('o-res'); const u = (w.value.trim() || workerUrl).replace(/\/$/, ''); if (!u) { r.textContent = 'Enter an address first.'; return; }
    r.innerHTML = '<span class="spin"></span>';
    try { const j = await getJSON(u + '/health'); r.innerHTML = `<span class="ok">Connected</span> – ${esc((j.regions || []).length)} regional systems + DB`; }
    catch (e) { r.innerHTML = `<span class="late">Not reachable</span> (${esc(e.message)})`; }
  };
}

/* ---------------- start ---------------- */
let CONFIG = {};
fetch('config.json', {cache:'no-store'}).then(r => r.ok ? r.json() : {}).then(c => { CONFIG = c || {}; if (!opts.workerUrl && CONFIG.workerUrl) workerUrl = CONFIG.workerUrl; }).catch(() => {});
renderHome();
history.replaceState({v:'home'}, '', '#home');
const saved = store.get('tracked', null);
if (saved && saved.it && saved.it.legs && Date.now() < +d(saved.it.endTime) + 5 * 60000) {
  S.from = saved.from; S.to = saved.to; if (S.from) $('from').value = S.from.name; if (S.to) $('to').value = S.to.name;
  S.cur = saved.it; S.curParams = saved.params; renderJourney(); show('journey'); startTrack();
} else store.del('tracked');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
