// Generic client for EFA (Mentz) journey planners, used by many German
// regional transport associations. They all speak the same "rapidJSON" API
// and use the national stop ids (DHID, e.g. de:07312:9035).
import {iso} from './map.js';

export const EFA_PROVIDERS = [
	{id: 'bayern', name: 'Bayern-Fahrplan', base: 'https://bahnland-bayern.de/efa/', bbox: [47.2, 8.9, 50.6, 13.9]},
	{id: 'bw', name: 'bwegt (Baden-Württemberg)', base: 'https://www.efa-bw.de/nvbw/', bbox: [47.5, 7.5, 49.8, 10.5]},
	{id: 'vrr', name: 'VRR (NRW)', base: 'https://efa.vrr.de/vrr/', bbox: [50.3, 5.85, 52.55, 9.5]},
	{id: 'vrnefa', name: 'VRN', base: 'https://www.vrn.de/mngvrn/', bbox: [48.95, 7.25, 49.85, 9.35]},
	{id: 'vvo', name: 'VVO (Sachsen)', base: 'https://efa.vvo-online.de/std3/', bbox: [50.2, 11.85, 51.7, 15.05]},
	{id: 'nds', name: 'efa.de (Niedersachsen/Bremen)', base: 'https://www.efa.de/efa/', bbox: [51.29, 6.6, 53.9, 11.6]},
];

const COORD = 'WGS84[dd.ddddd]';
// EFA product classes
const MODE = {0: 'REGIONAL_RAIL', 13: 'REGIONAL_RAIL', 1: 'SUBURBAN', 2: 'SUBWAY', 3: 'TRAM', 4: 'TRAM', 5: 'BUS', 6: 'BUS',
	7: 'COACH', 8: 'AERIAL_LIFT', 9: 'FERRY', 10: 'ODM', 11: 'BUS', 14: 'LONG_DISTANCE', 15: 'LONG_DISTANCE', 16: 'LONG_DISTANCE', 17: 'BUS', 19: 'BUS'};
const WALK_CLASSES = new Set([97, 98, 99, 100]);

function berlinParts(date) {
	const f = new Intl.DateTimeFormat('en-GB', {timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false});
	const p = Object.fromEntries(f.formatToParts(date).map(x => [x.type, x.value]));
	return {date: `${p.year}${p.month}${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}${p.minute}`};
}
async function efaGet(base, endpoint, params, ua) {
	const q = new URLSearchParams({outputFormat: 'rapidJSON', coordOutputFormat: COORD, ...params});
	const r = await fetch(base + endpoint + '?' + q, {headers: {'User-Agent': ua, Accept: 'application/json'}});
	if (!r.ok) throw new Error('HTTP ' + r.status);
	return r.json();
}
const stopName = p => (p && (p.parent && p.parent.type === 'stop' ? p.parent.name : p.name)) || '';
const platformOf = p => p && p.properties && (p.properties.platformName || p.properties.platform) || undefined;
const plannedPlatformOf = p => p && p.properties && (p.properties.plannedPlatformName || p.properties.platformName) || undefined;
function place(p, extra) {
	const c = p && p.coord;
	return {name: stopName(p), stopId: p && (p.parent && p.parent.type === 'stop' ? p.parent.id : p.id), lat: c && c[0], lon: c && c[1],
		track: platformOf(p), scheduledTrack: plannedPlatformOf(p), ...extra};
}
const lineName = t => {
	if (!t) return '';
	const tt = t.properties && t.properties.trainType, num = t.disassembledName || t.number || '';
	return tt && !String(num).startsWith(tt) ? `${tt} ${num}`.trim() : String(num || t.name || '').trim();
};

function mapLeg(l, src) {
	const t = l.transportation || {}, cls = t.product && t.product.class;
	const o = l.origin || {}, d = l.destination || {};
	const dep = iso(o.departureTimeEstimated || o.departureTimePlanned), sdep = iso(o.departureTimePlanned || o.departureTimeEstimated);
	const arr = iso(d.arrivalTimeEstimated || d.arrivalTimePlanned), sarr = iso(d.arrivalTimePlanned || d.arrivalTimeEstimated);
	const base = {startTime: dep, endTime: arr, scheduledStartTime: sdep, scheduledEndTime: sarr, duration: l.duration || (new Date(arr) - new Date(dep)) / 1000};
	if (WALK_CLASSES.has(cls) || !t.product) {
		return {mode: 'WALK', ...base, distance: l.distance, realTime: false, from: place(o), to: place(d)};
	}
	let mode = MODE[cls] || 'REGIONAL_RAIL';
	const name = lineName(t);
	const attrs = (t.properties && t.properties.attributes) || [];
	if (/^(ICE|IC|EC|ECE|NJ|EN|FLX|RJX?)\b/i.test(name) || attrs.some(a => /LONG_DISTANCE|HIGHSPEED/.test(a))) mode = 'LONG_DISTANCE';
	const stops = (l.stopSequence || []).slice(1, -1).map(s => place(s, {
		arrival: iso(s.arrivalTimeEstimated || s.arrivalTimePlanned), scheduledArrival: iso(s.arrivalTimePlanned),
		departure: iso(s.departureTimeEstimated || s.departureTimePlanned), scheduledDeparture: iso(s.departureTimePlanned),
	}));
	return {
		mode, ...base, realTime: !!(o.departureTimeEstimated || d.arrivalTimeEstimated) && l.isRealtimeControlled !== false,
		cancelled: (l.realtimeStatus || []).includes('TRIP_CANCELLED'),
		displayName: name, routeShortName: name, headsign: t.destination && t.destination.name,
		agencyName: t.operator && t.operator.name, tripId: undefined,
		from: place(o, {departure: dep, scheduledDeparture: sdep}), to: place(d, {arrival: arr, scheduledArrival: sarr}),
		intermediateStops: stops,
		alerts: (l.infos || []).slice(0, 3).map(i => {
			const link = (i.infoLinks || [])[0] || {};
			const text = String(link.additionalText || i.content || link.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
			return {headerText: i.subtitle || i.title || (text.length > 90 ? text.slice(0, 90) + '…' : text), descriptionText: text.slice(0, 400)};
		}).filter(a => a.headerText),
		_src: src,
	};
}

export async function efaJourneys(pv, from, to, when, arriveBy, ua) {
	const {date, time} = berlinParts(when);
	const params = {
		type_origin: 'coord', name_origin: `${from[1]}:${from[0]}:${COORD}`,
		type_destination: 'coord', name_destination: `${to[1]}:${to[0]}:${COORD}`,
		itdDate: date, itdTime: time, itdTripDateTimeDepArr: arriveBy ? 'arr' : 'dep',
		calcNumberOfTrips: '5', useRealtime: '1', locationServerActive: '1', useProxFootSearch: '1',
		excludedMeans: 'checkbox',
	};
	// Deutschlandticket: no coaches, IC/ICE/EC
	for (let c = 0; c <= 19; c++) params['inclMOT_' + c] = [7, 14, 15, 16].includes(c) ? '0' : '1';
	const j = await efaGet(pv.base, 'XML_TRIP_REQUEST2', params, ua);
	return (j.journeys || []).map(jo => {
		const legs = jo.legs.map(l => mapLeg(l, pv.id));
		const transit = legs.filter(l => l.mode !== 'WALK');
		const start = legs[0].startTime, end = legs[legs.length - 1].endTime;
		return {id: pv.id + ':' + start + ':' + transit.map(l => l.displayName).join('-'), startTime: start, endTime: end,
			duration: (new Date(end) - new Date(start)) / 1000, transfers: Math.max(0, transit.length - 1), legs, _src: [pv.id]};
	}).filter(j => j.legs.length);
}

// live departures/arrivals at a stop given by its DHID (e.g. de:07312:9035)
export async function efaBoard(pv, dhid, kind, when, ua) {
	const {date, time} = berlinParts(new Date(when.getTime() - 20 * 60000));
	const j = await efaGet(pv.base, 'XML_DM_REQUEST', {
		type_dm: 'stop', name_dm: dhid, mode: 'direct', useRealtime: '1', limit: '80',
		itdDate: date, itdTime: time, depArr: kind === 'arr' ? 'arrival' : 'departure',
	}, ua);
	return (j.stopEvents || []).map(e => {
		const planned = kind === 'arr' ? e.arrivalTimePlanned : e.departureTimePlanned;
		const est = kind === 'arr' ? e.arrivalTimeEstimated : e.departureTimeEstimated;
		return {line: lineName(e.transportation), planned: iso(planned), when: iso(est || planned),
			delay: est ? Math.round((new Date(est) - new Date(planned)) / 1000) : null,
			platform: platformOf(e.location), plannedPlatform: plannedPlatformOf(e.location),
			cancelled: (e.realtimeStatus || []).includes('TRIP_CANCELLED') || e.isCancelled === true};
	});
}
