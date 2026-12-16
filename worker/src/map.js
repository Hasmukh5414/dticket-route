// ---------- mapping FPTF -> MOTIS-like ----------
export const iso = t => t ? new Date(t).toISOString() : null;
export function modeOf(line) {
	if (!line) return 'BUS';
	const n = (line.name || line.productName || '').trim().toUpperCase();
	const p = (line.product || '').toLowerCase();
	if (/^(ICE|IC|EC|ECE|EN|NJ|RJ|RJX|TGV|FLX)\b/.test(n) || /nationalexpress|national$|long-distance|express-train|^ice$|^ic$/.test(p)) return 'LONG_DISTANCE';
	if (line.mode === 'bus') return /coach|flix/.test(p + n.toLowerCase()) ? 'COACH' : 'BUS';
	if (line.mode === 'ferry' || /ferry/.test(p)) return 'FERRY';
	if (line.mode === 'taxi' || /dial|taxi|ast/.test(p)) return 'ODM';
	if (/tram|strassenbahn/.test(p) || line.mode === 'tram') return 'TRAM';
	if (/subway|u-bahn/.test(p) || /^U\s?\d/.test(n)) return 'SUBWAY';
	if (/suburban|s-bahn|urban-train/.test(p) || /^S\s?\d/.test(n)) return 'SUBURBAN';
	if (/cable|gondola|aerial/.test(p) || line.mode === 'gondola') return 'AERIAL_LIFT';
	return 'REGIONAL_RAIL';
}
function place(stop, o = {}) {
	const loc = stop && (stop.location || stop);
	return {
		name: (stop && stop.name) || (loc && loc.address) || '',
		stopId: stop && stop.id ? String(stop.id) : undefined,
		lat: loc && loc.latitude, lon: loc && loc.longitude,
		...o,
	};
}
export function mapLeg(l, src) {
	const base = {
		startTime: iso(l.departure || l.plannedDeparture), endTime: iso(l.arrival || l.plannedArrival),
		scheduledStartTime: iso(l.plannedDeparture || l.departure), scheduledEndTime: iso(l.plannedArrival || l.arrival),
	};
	base.duration = Math.max(0, (new Date(base.endTime) - new Date(base.startTime)) / 1000);
	if (l.walking || !l.line) {
		return {mode: 'WALK', ...base, distance: l.distance || undefined, realTime: false,
			from: place(l.origin), to: place(l.destination)};
	}
	const line = l.line;
	const stops = (l.stopovers || []).slice(1, -1).map(s => place(s.stop, {
		arrival: iso(s.arrival || s.plannedArrival), scheduledArrival: iso(s.plannedArrival),
		departure: iso(s.departure || s.plannedDeparture), scheduledDeparture: iso(s.plannedDeparture),
		track: s.departurePlatform || s.arrivalPlatform || undefined,
		cancelled: !!s.cancelled,
	}));
	return {
		mode: modeOf(line), ...base,
		realTime: l.departureDelay != null || l.arrivalDelay != null,
		cancelled: !!l.cancelled,
		displayName: line.name, routeShortName: line.name, tripId: l.tripId,
		headsign: l.direction || undefined,
		agencyName: (line.operator && line.operator.name) || undefined,
		from: place(l.origin, {departure: base.startTime, scheduledDeparture: base.scheduledStartTime,
			track: l.departurePlatform || undefined, scheduledTrack: l.plannedDeparturePlatform || l.departurePlatform || undefined}),
		to: place(l.destination, {arrival: base.endTime, scheduledArrival: base.scheduledEndTime,
			track: l.arrivalPlatform || undefined, scheduledTrack: l.plannedArrivalPlatform || l.arrivalPlatform || undefined}),
		intermediateStops: stops,
		alerts: (l.remarks || []).filter(r => r.type === 'warning' || r.type === 'status').slice(0, 3)
			.map(r => ({headerText: r.summary || r.text || '', descriptionText: r.text || ''})),
		_src: src,
	};
}
export function mapJourney(j, src) {
	const legs = j.legs.map(l => mapLeg(l, src));
	const transit = legs.filter(l => l.mode !== 'WALK');
	const start = legs[0].startTime, end = legs[legs.length - 1].endTime;
	return {
		id: src + ':' + (j.refreshToken || Math.random().toString(36).slice(2)),
		startTime: start, endTime: end, duration: (new Date(end) - new Date(start)) / 1000,
		transfers: Math.max(0, transit.length - 1), legs, _src: [src],
	};
}

