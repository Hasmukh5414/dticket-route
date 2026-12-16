// D-Ticket Route – live data proxy (Cloudflare Worker)
// Queries DB (bahn.de / DB Navigator APIs via db-vendo-client) and regional
// HAFAS systems (VRN, saarVV, S-Bahn München, RMV, ...) in parallel, because
// those servers do not allow direct requests from a browser (no CORS).
// Responses are mapped to the same shape as the Transitous/MOTIS API so the
// app can merge them.
import {createClient as createDb} from 'db-vendo-client';
import {profile as dbProfile} from 'db-vendo-client/p/dbnav/index.js';
import {createClient as createHafas} from 'hafas-client';
import {profile as vrn} from 'hafas-client/p/vrn/index.js';
import {profile as saar} from 'hafas-client/p/saarfahrplan/index.js';
import {profile as sbm} from 'hafas-client/p/sbahn-muenchen/index.js';
import {profile as rmv} from 'hafas-client/p/rmv/index.js';
import {profile as nvv} from 'hafas-client/p/nvv/index.js';
import {profile as vbb} from 'hafas-client/p/vbb/index.js';
import {profile as nahsh} from 'hafas-client/p/nahsh/index.js';
import {profile as vbn} from 'hafas-client/p/vbn/index.js';
import {profile as vmt} from 'hafas-client/p/vmt/index.js';
import {profile as insa} from 'hafas-client/p/insa/index.js';
import {profile as avv} from 'hafas-client/p/avv/index.js';
import {profile as vsn} from 'hafas-client/p/vsn/index.js';
import {profile as mobilNrw} from 'hafas-client/p/mobil-nrw/index.js';
import {profile as bvg} from 'hafas-client/p/bvg/index.js';
import {profile as invg} from 'hafas-client/p/invg/index.js';
import {profile as rsag} from 'hafas-client/p/rsag/index.js';
import {profile as vos} from 'hafas-client/p/vos/index.js';

const UA = 'dticket-route (+https://github.com/Hasmukh5414/dticket-route)';

// Regional systems with rough bounding boxes [minLat, minLon, maxLat, maxLon]
const REGIONS = [
	{id: 'vrn', name: 'VRN', profile: vrn, bbox: [48.95, 7.25, 49.85, 9.35]},
	{id: 'saar', name: 'saarVV', profile: saar, bbox: [49.1, 6.35, 49.65, 7.45]},
	{id: 'sbm', name: 'S-Bahn München', profile: sbm, bbox: [47.4, 10.8, 48.6, 12.4]},
	{id: 'rmv', name: 'RMV', profile: rmv, bbox: [49.85, 7.75, 51.0, 10.25]},
	{id: 'nvv', name: 'NVV', profile: nvv, bbox: [50.85, 8.75, 51.7, 10.25]},
	{id: 'vbb', name: 'VBB', profile: vbb, bbox: [51.3, 11.2, 53.6, 14.8]},
	{id: 'nahsh', name: 'NAH.SH', profile: nahsh, bbox: [53.3, 8.2, 55.1, 11.4]},
	{id: 'vbn', name: 'VBN', profile: vbn, bbox: [52.4, 7.6, 53.8, 9.4]},
	{id: 'vmt', name: 'VMT', profile: vmt, bbox: [50.2, 9.8, 51.65, 12.7]},
	{id: 'insa', name: 'INSA', profile: insa, bbox: [50.9, 10.5, 53.1, 13.2]},
	{id: 'avv', name: 'AVV', profile: avv, bbox: [50.5, 5.9, 51.0, 6.6]},
	{id: 'vsn', name: 'VSN', profile: vsn, bbox: [51.3, 9.3, 52.2, 10.5]},
	{id: 'nrw', name: 'mobil.nrw (VRR, VRS, ...)', profile: mobilNrw, bbox: [50.3, 5.85, 52.55, 9.5]},
	{id: 'bvg', name: 'BVG', profile: bvg, bbox: [52.3, 13.05, 52.7, 13.8]},
	{id: 'invg', name: 'INVG', profile: invg, bbox: [48.6, 11.2, 48.95, 11.65]},
	{id: 'rsag', name: 'RSAG', profile: rsag, bbox: [53.95, 11.9, 54.25, 12.3]},
	{id: 'vos', name: 'VOS', profile: vos, bbox: [52.0, 7.6, 52.7, 8.5]},
];

const clients = {};
const db = () => clients.db || (clients.db = createDb(dbProfile, UA, {enrichStations: false}));
const reg = r => clients[r.id] || (clients[r.id] = createHafas(r.profile, UA));
const inBox = (b, lat, lon) => lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3];
const regionsFor = (...pts) => REGIONS.filter(r => pts.some(p => p && inBox(r.bbox, p[0], p[1])));
const efaFor = (...pts) => EFA_PROVIDERS.filter(r => pts.some(p => p && inBox(r.bbox, p[0], p[1])));
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
// DHID (national stop id) from DELFI/EFA ids like "de-DELFI_de:07312:9035:3:3" -> "de:07312:9035"
const dhid = id => { const m = /(de:\d{5}:\d+)/.exec(String(id || '')); return m ? m[1] : null; };

const withTimeout = (p, ms, label) => Promise.race([
	p,
	new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' timed out')), ms)),
]);

import {iso, mapJourney} from './map.js';
import {EFA_PROVIDERS, efaJourneys, efaBoard} from './efa.js';

// ---------- journeys ----------
const loc = (p, name) => ({type: 'location', latitude: p[0], longitude: p[1], address: name || `${p[0]},${p[1]}`});
async function journeysFrom(client, src, from, to, opt) {
	const res = await client.journeys(loc(from.p, from.name), loc(to.p, to.name), opt);
	return (res.journeys || []).map(j => mapJourney(j, src));
}
async function handleJourneys(q) {
	const from = {p: q.get('from').split(',').map(Number), name: q.get('fromName') || ''};
	const to = {p: q.get('to').split(',').map(Number), name: q.get('toName') || ''};
	const when = q.get('time') ? new Date(q.get('time')) : new Date();
	const arrive = q.get('arriveBy') === 'true';
	const base = {results: 6, stopovers: true, remarks: true, ...(arrive ? {arrival: when} : {departure: when})};
	const tasks = [['db', 'DB', () => journeysFrom(db(), 'db', from, to, {...base, deutschlandTicketConnectionsOnly: true})]];
	// regional EFA systems covering start, destination or the middle of the route – chosen automatically
	for (const pv of efaFor(from.p, to.p, mid(from.p, to.p))) {
		tasks.push([pv.id, pv.name, () => efaJourneys(pv, from.p, to.p, when, arrive, UA)]);
	}
	for (const r of regionsFor(from.p, to.p)) {
		const products = {};
		for (const pr of r.profile.products || []) {
			if (/long|national|express|ice|^ic|fern/i.test(pr.id) && !/regional/i.test(pr.id)) products[pr.id] = false;
		}
		tasks.push([r.id, r.name, () => journeysFrom(reg(r), r.id, from, to, {...base, products})]);
	}
	return collect(tasks, 12000);
}

// ---------- live check of specific legs ----------
const norm = s => String(s || '').toUpperCase().replace(/\(.*?\)/g, '').replace(/\s+/g, '').replace(/^(BUS|STR|TRAM)(?=\d)/, '');
async function board(client, kind, p, name, when) {
	const near = await client.nearby({type: 'location', latitude: p[0], longitude: p[1]}, {results: 3, distance: 600, poi: false});
	const st = (name && near.find(s => s.name && name.split(/[ ,]/)[0] && s.name.toLowerCase().includes(name.split(/[ ,]/)[0].toLowerCase()))) || near[0];
	if (!st) return {station: null, list: []};
	const fn = kind === 'arr' ? 'arrivals' : 'departures';
	const r = await client[fn](st.id, {when: new Date(when.getTime() - 20 * 60000), duration: 80, results: 80, remarks: false});
	const list = (r.departures || r.arrivals || r || []);
	return {station: st.name, list};
}
async function check(client, src, legs) {
	const out = [];
	for (const l of legs) {
		const r = {};
		for (const kind of ['dep', 'arr']) {
			const s = kind === 'dep' ? l.from : l.to;
			if (!s || s.lat == null) continue;
			const sched = new Date(kind === 'dep' ? l.schedDep : l.schedArr);
			const b = await board(client, kind, [s.lat, s.lon], s.name, sched);
			const m = b.list.find(x => x.line && norm(x.line.name) === norm(l.line) &&
				Math.abs(new Date(x.plannedWhen || x.when) - sched) <= 90000);
			if (m) r[kind] = {when: iso(m.when), planned: iso(m.plannedWhen), delay: m.delay, platform: m.platform,
				plannedPlatform: m.plannedPlatform, cancelled: !!m.cancelled, station: b.station};
		}
		out.push(r);
	}
	return out;
}
async function efaCheck(pv, legs) {
	const out = [];
	for (const l of legs) {
		const r = {};
		for (const kind of ['dep', 'arr']) {
			const s = kind === 'dep' ? l.from : l.to; const id = s && (dhid(s.stopId) || dhid(s.parentId));
			if (!id || s.lat == null || !inBox(pv.bbox, s.lat, s.lon)) continue;
			const sched = new Date(kind === 'dep' ? l.schedDep : l.schedArr);
			const list = await efaBoard(pv, id, kind, sched, UA);
			const m = list.find(x => norm(x.line) === norm(l.line) && Math.abs(new Date(x.planned) - sched) <= 90000);
			if (m) r[kind] = {when: m.when, planned: m.planned, delay: m.delay, platform: m.platform, plannedPlatform: m.plannedPlatform, cancelled: m.cancelled};
		}
		out.push(r);
	}
	return out;
}
async function handleCheck(body) {
	const legs = (body.legs || []).slice(0, 4);
	const pts = legs.flatMap(l => [l.from && [l.from.lat, l.from.lon], l.to && [l.to.lat, l.to.lon]]).filter(Boolean);
	const tasks = [['db', 'DB', () => check(db(), 'db', legs)]];
	for (const pv of efaFor(...pts)) tasks.push([pv.id, pv.name, () => efaCheck(pv, legs)]);
	for (const r of regionsFor(...pts).slice(0, 3)) tasks.push([r.id, r.name, () => check(reg(r), r.id, legs)]);
	return collect(tasks, 15000);
}

async function collect(tasks, ms) {
	const res = await Promise.allSettled(tasks.map(([id, name, fn]) => withTimeout(fn(), ms, name)));
	const sources = {};
	res.forEach((r, i) => {
		const [id, name] = tasks[i];
		sources[id] = r.status === 'fulfilled'
			? {ok: true, name, data: r.value}
			: {ok: false, name, error: String(r.reason && r.reason.message || r.reason).slice(0, 200)};
	});
	return {sources};
}

// ---------- HTTP ----------
const ALLOWED = [/^https:\/\/hasmukh5414\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
function cors(req) {
	const o = req.headers.get('Origin') || '';
	return {
		'Access-Control-Allow-Origin': ALLOWED.some(r => r.test(o)) ? o : 'https://hasmukh5414.github.io',
		'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
		'Access-Control-Allow-Headers': 'Content-Type',
		'Vary': 'Origin',
	};
}
const json = (req, data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
	status, headers: {'Content-Type': 'application/json; charset=utf-8', ...cors(req), ...extra},
});

export default {
	async fetch(req, env, ctx) {
		if (req.method === 'OPTIONS') return new Response(null, {headers: cors(req)});
		const url = new URL(req.url);
		try {
			if (url.pathname === '/health') {
				return json(req, {ok: true, regions: [...EFA_PROVIDERS.map(r => r.name), ...REGIONS.map(r => r.name)]});
			}
			if (url.pathname === '/journeys') {
				const cache = caches.default;
				const key = new Request(url.toString(), {method: 'GET'});
				const hit = await cache.match(key);
				if (hit) return new Response(hit.body, {headers: {...Object.fromEntries(hit.headers), ...cors(req)}});
				const data = await handleJourneys(url.searchParams);
				const resp = json(req, data, 200, {'Cache-Control': 'max-age=30'});
				ctx.waitUntil(cache.put(key, resp.clone()));
				return resp;
			}
			if (url.pathname === '/check' && req.method === 'POST') {
				return json(req, await handleCheck(await req.json()));
			}
			return json(req, {error: 'not found'}, 404);
		} catch (e) {
			return json(req, {error: String(e && e.message || e)}, 500);
		}
	},
};
