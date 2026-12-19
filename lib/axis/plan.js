// Works out what the Axis mails mean for the room calendar, following the
// same rules as the "Enter Axis bookings in room calendar" task:
//
// - Cancellations first (found by the Booking ID note, else by guest name,
//   room type and dates), then new bookings in the order received.
// - A room must be free ("-") on every night, on every month tab the stay
//   touches, and keeps the same room number across tabs.
// - 2 Standard rooms for the same dates: the pair 11+12, else 13+14, else any
//   free Standard rooms (said in the report).
// - Rooms 11 and 14 are kept for one-night stays, or used when nothing else
//   is free.
// - Not enough rooms of the type on some night: overbooking alert, nothing
//   written. Enough rooms each night but no room free the whole stay: room
//   change needed, nothing written.
// - Each booking gets its own green, the same on every month tab, and a note
//   "Booking ID: <reference> (<channel>)".
//
// Nothing here writes anything: it returns a list of steps for apply.js.
const { ROOMS, typeOfRoom, tabFor } = require('./calendar');

const GREENS = ['#b6d7a8', '#93c47d', '#d9ead3', '#a9d18e', '#c6e0b4', '#8fce00', '#b4e3a1', '#cfe8c0', '#9fd49f', '#bde5b0'];
const LESS_PREFERRED = ['11', '14'];
const PAIRS = [['11', '12'], ['13', '14']];

function nightsOf(checkIn, checkOut) {
    const nights = [];
    for (let d = new Date(`${checkIn}T00:00:00Z`); d.toISOString().slice(0, 10) < checkOut; d.setUTCDate(d.getUTCDate() + 1)) {
        nights.push(d.toISOString().slice(0, 10));
        if (nights.length > 60) break;
    }
    return nights;
}

function shortDate(iso) {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
}

function dateRanges(isos) {
    if (!isos.length) return '';
    const sorted = [...isos].sort();
    const parts = [];
    let start = sorted[0];
    let prev = sorted[0];
    for (let i = 1; i <= sorted.length; i++) {
        const cur = sorted[i];
        const next = new Date(`${prev}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        if (cur !== next.toISOString().slice(0, 10)) {
            parts.push(start === prev ? shortDate(start) : `${shortDate(start)} - ${shortDate(prev)}`);
            start = cur;
        }
        prev = cur;
    }
    return parts.join(', ');
}

function normalName(text) {
    return String(text || '').toLowerCase()
        .replace(/\b(mmt|agoda|make ?my ?trip|goibibo|booking\.com|airbnb|direct|walk[ -]?in|offline)\b/g, '')
        .replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Same guest if the names match, or one is the start of the other
// ("Krishna" in the sheet for "Krishna Kumar" in the mail).
function sameGuest(sheetText, guest) {
    const a = normalName(sheetText);
    const b = normalName(guest);
    if (!a || !b) return false;
    return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `) || a.split(' ')[0] === b.split(' ')[0] && a.split(' ')[0].length >= 4;
}

function noteRef(note) {
    const m = String(note || '').match(/Booking ID:\s*([A-Za-z0-9-]+)/i);
    return m ? m[1] : null;
}

// Month parts of one room's stay: [{ tab, row, startCol, endCol, nights }]
function partsFor(calendar, room, nights) {
    const byTab = {};
    nights.forEach((iso) => { (byTab[tabFor(iso)] = byTab[tabFor(iso)] || []).push(iso); });
    return Object.entries(byTab).map(([tab, isos]) => {
        const t = calendar.tabs[tab];
        return { tab, row: t.roomRow[room], startCol: t.dateCol[isos[0]], endCol: t.dateCol[isos[isos.length - 1]], nights: isos };
    });
}

function slot(calendar, room, iso) {
    const t = calendar.tabs[tabFor(iso)];
    return t && t.cells[`${room}|${iso}`];
}

function missingTabs(calendar, nights, rooms) {
    const problems = new Set();
    nights.forEach((iso) => {
        const t = calendar.tabs[tabFor(iso)];
        if (!t) problems.add(`The calendar has no "${tabFor(iso)}" tab.`);
        else if (!t.dateCol[iso]) problems.add(`The "${tabFor(iso)}" tab has no column for ${shortDate(iso)}.`);
        else rooms.forEach((r) => { if (!t.roomRow[r]) problems.add(`The "${tabFor(iso)}" tab has no row for room ${r}.`); });
    });
    return [...problems];
}

// Marks nights in the in-memory calendar so later mails see earlier changes.
function occupy(calendar, room, nights, text, note) {
    nights.forEach((iso) => Object.assign(slot(calendar, room, iso), { free: false, text, note }));
}

function release(calendar, block, tab) {
    const t = calendar.tabs[tab];
    Object.values(t.cells).forEach((c) => {
        if (c.row >= block.top && c.row <= block.bottom && c.col >= block.left && c.col <= block.right) {
            Object.assign(c, { free: true, text: '-', note: '', master: null });
        }
    });
}

function planCancellation(calendar, mail, result) {
    const allNights = [...new Set(mail.rooms.flatMap((r) => (r.checkIn && r.checkOut ? nightsOf(r.checkIn, r.checkOut) : [])))];
    const tabs = [...new Set(allNights.map(tabFor))].filter((t) => calendar.tabs[t]);
    const types = new Set(mail.rooms.map((r) => r.type).filter(Boolean));
    const found = new Map(); // "tab|master" -> { tab, block, text, room }
    const wrongId = [];

    tabs.forEach((tab) => {
        Object.values(calendar.tabs[tab].cells).forEach((c) => {
            if (c.free || !c.master) return;
            const key = `${tab}|${c.master}`;
            if (found.has(key)) return;
            const ref = noteRef(c.note);
            const byNote = ref === mail.reference;
            const byDetails = !ref && sameGuest(c.text, mail.guest) && allNights.includes(c.iso)
                && (!types.size || types.has(typeOfRoom(c.room)));
            if (byNote || byDetails) found.set(key, { tab, block: c.block, text: c.text, room: c.room, master: c.master });
            else if (ref && ref !== mail.reference && sameGuest(c.text, mail.guest) && allNights.includes(c.iso)) {
                wrongId.push(`${c.text} in room ${c.room} (${tab}) has Booking ID ${ref}, not ${mail.reference}; left as it is.`);
            }
        });
    });
    [...new Set(wrongId)].forEach((w) => result.notes.push(w));

    if (!found.size) {
        result.outcome = 'nothing';
        result.summary = 'Not in the calendar, nothing to remove.';
        result.markRead = true;
        return [];
    }
    const steps = [];
    found.forEach((f) => {
        steps.push({ action: 'clear', tab: f.tab, block: f.block, master: f.master, text: f.text, room: f.room });
        release(calendar, f.block, f.tab);
    });
    const rooms = [...new Set([...found.values()].map((f) => f.room))].sort();
    result.outcome = 'cancel';
    result.summary = `Remove ${[...found.values()][0].text} from room ${rooms.join(', ')} (${[...new Set([...found.values()].map((f) => f.tab))].join(', ')}).`;
    result.markRead = true;
    return steps;
}

function freeAllNights(calendar, room, nights) {
    return nights.every((iso) => { const s = slot(calendar, room, iso); return s && s.free; });
}

function preferenceOrder(type, oneNight) {
    if (type === 'Superior') return [...ROOMS.Superior];
    const main = ROOMS.Standard.filter((r) => !LESS_PREFERRED.includes(r));
    return oneNight ? [...LESS_PREFERRED, ...main] : [...main, ...LESS_PREFERRED];
}

function chooseRooms(calendar, type, nights, count) {
    const free = preferenceOrder(type, nights.length === 1).filter((r) => freeAllNights(calendar, r, nights));
    if (type === 'Standard' && count === 2) {
        const pair = PAIRS.find((p) => p.every((r) => free.includes(r)));
        if (pair) return { rooms: [...pair], paired: true };
        if (free.length >= 2) return { rooms: free.slice(0, 2), paired: false };
    }
    if (free.length >= count) return { rooms: free.slice(0, count), paired: null };
    return null;
}

function overbookingInfo(calendar, type, nights, count, mail) {
    const short = nights.filter((iso) => ROOMS[type].filter((r) => { const s = slot(calendar, r, iso); return s && s.free; }).length < count);
    if (!short.length) return null;
    const holders = new Set();
    short.forEach((iso) => ROOMS[type].forEach((r) => { const s = slot(calendar, r, iso); if (s && !s.free) holders.add(s.text); }));
    const other = type === 'Standard' ? 'Superior' : 'Standard';
    const otherFree = ROOMS[other].filter((r) => short.every((iso) => { const s = slot(calendar, r, iso); return s && s.free; }));
    return {
        type,
        dates: dateRanges(short),
        message: [
            `Overbooking: ${type} room on ${dateRanges(short)}`,
            `New booking: ${mail.guest}, ${shortDate(mail.rooms[0].checkIn)} - ${shortDate(mail.rooms[0].checkOut)} (${mail.channel} ${mail.reference}${mail.received ? `, received ${shortDate(mail.received.slice(0, 10))}` : ''})`,
            `Already booked: ${[...holders].join(', ') || 'none'}`,
            `${other} rooms free on those dates: ${otherFree.join(', ') || 'none'}`,
        ].join('\n'),
    };
}

function planBooking(calendar, mail, result, color) {
    if (mail.problems.length) {
        result.outcome = 'skip';
        result.summary = `Skipped: ${mail.problems.join(' ')}`;
        return [];
    }
    const nightsAll = [...new Set(mail.rooms.flatMap((r) => nightsOf(r.checkIn, r.checkOut)))];
    const typesRooms = [...new Set(mail.rooms.map((r) => r.type))].flatMap((t) => ROOMS[t]);
    const missing = missingTabs(calendar, nightsAll, typesRooms);
    if (missing.length) {
        result.outcome = 'skip';
        result.summary = `Skipped: ${missing.join(' ')}`;
        return [];
    }

    // Already in the calendar? (note with this ID, or same guest on these nights)
    const existing = new Map(); // room -> fill
    nightsAll.forEach((iso) => typesRooms.forEach((room) => {
        const s = slot(calendar, room, iso);
        if (s && !s.free && (noteRef(s.note) === mail.reference || (!noteRef(s.note) && sameGuest(s.text, mail.guest)))) {
            if (!existing.has(room)) existing.set(room, s.fill);
        }
    }));
    if (existing.size >= mail.rooms.length) {
        const steps = [];
        const added = [];
        // Add any month part that is missing, in the same room and colour.
        [...existing.keys()].slice(0, mail.rooms.length).forEach((room, n) => {
            const nights = nightsOf(mail.rooms[n].checkIn, mail.rooms[n].checkOut);
            partsFor(calendar, room, nights).forEach((part) => {
                const present = part.nights.some((iso) => { const s = slot(calendar, room, iso); return !s.free; });
                if (present) return;
                if (part.nights.every((iso) => slot(calendar, room, iso).free)) {
                    steps.push({ action: 'write', ...part, room, text: mail.label, note: `Booking ID: ${mail.reference} (${mail.channel})`, color: existing.get(room) || color });
                    occupy(calendar, room, part.nights, mail.label, `Booking ID: ${mail.reference} (${mail.channel})`);
                    added.push(`${part.tab} for room ${room}`);
                }
            });
        });
        result.outcome = steps.length ? 'book' : 'already';
        result.summary = steps.length
            ? `Already in room ${[...existing.keys()].join(', ')}; add the missing part: ${added.join(', ')}.`
            : `Already in the calendar (room ${[...existing.keys()].join(', ')}).`;
        result.markRead = true;
        return steps;
    }
    if (existing.size) {
        result.outcome = 'skip';
        result.summary = `Skipped: only some rooms of this booking are in the calendar (room ${[...existing.keys()].join(', ')}). Please check by hand.`;
        return [];
    }

    // Group the rooms by type and dates, then find rooms for each group.
    const groups = {};
    mail.rooms.forEach((r) => {
        const key = `${r.type}|${r.checkIn}|${r.checkOut}`;
        (groups[key] = groups[key] || { type: r.type, checkIn: r.checkIn, checkOut: r.checkOut, count: 0 }).count++;
    });
    const choices = [];
    const alerts = [];
    let roomChange = false;
    Object.values(groups).forEach((g) => {
        const nights = nightsOf(g.checkIn, g.checkOut);
        const taken = choices.flatMap((c) => c.rooms);
        // Hide rooms already picked for another group of this booking.
        const saved = taken.map((room) => nights.map((iso) => { const s = slot(calendar, room, iso); const was = s && s.free; if (s) s.free = false; return [s, was]; }));
        const pick = chooseRooms(calendar, g.type, nights, g.count);
        saved.flat().forEach(([s, was]) => { if (s) s.free = was; });
        if (pick) { choices.push({ ...g, nights, ...pick }); return; }
        const over = overbookingInfo(calendar, g.type, nights, g.count, mail);
        if (over) alerts.push(over); else roomChange = true;
    });

    if (alerts.length) {
        result.outcome = 'overbooking';
        result.summary = `Overbooking: not enough ${alerts.map((a) => a.type).join(' and ')} rooms on ${alerts.map((a) => a.dates).join('; ')}. Nothing written.`;
        result.alert = alerts.map((a) => a.message).join('\n\n');
        return [];
    }
    if (roomChange) {
        result.outcome = 'room-change';
        result.summary = 'Enough rooms each night, but no single room is free for the whole stay. A room change is needed; nothing written.';
        return [];
    }

    const steps = [];
    const used = [];
    choices.forEach((c) => {
        c.rooms.forEach((room) => {
            partsFor(calendar, room, c.nights).forEach((part) => {
                steps.push({ action: 'write', ...part, room, text: mail.label, note: `Booking ID: ${mail.reference} (${mail.channel})`, color });
            });
            occupy(calendar, room, c.nights, mail.label, `Booking ID: ${mail.reference} (${mail.channel})`);
            used.push(room);
        });
        if (c.paired === false) result.notes.push('Pair 11+12 or 13+14 was not free, so other Standard rooms were used.');
    });
    const tabs = [...new Set(steps.map((s) => s.tab))];
    result.outcome = 'book';
    result.summary = `Add to room ${used.join(', ')}${tabs.length > 1 ? ` (split across ${tabs.join(' and ')})` : ''}.`;
    result.markRead = true;
    return steps;
}

// mails: parsed mails with messageId. Returns { results, steps }.
function makePlan(calendar, mails, colorStart = Math.floor(Math.random() * GREENS.length)) {
    const results = [];
    const steps = [];
    const cancelledRefs = new Set(mails.filter((m) => m && m.kind === 'cancellation').map((m) => m.reference));
    const ordered = [
        ...mails.filter((m) => m && m.kind === 'cancellation'),
        ...mails.filter((m) => m && m.kind === 'booking'),
    ];
    let colorIndex = colorStart;
    ordered.forEach((mail) => {
        const result = {
            messageId: mail.messageId, kind: mail.kind, channel: mail.channel, reference: mail.reference,
            guest: mail.guest, label: mail.label,
            stays: mail.rooms.map((r) => `${r.type || '?'} ${r.checkIn ? shortDate(r.checkIn) : '?'} - ${r.checkOut ? shortDate(r.checkOut) : '?'}`),
            outcome: null, summary: '', notes: [], markRead: false, alert: null,
        };
        let mailSteps = [];
        if (mail.kind === 'booking' && cancelledRefs.has(mail.reference)) {
            result.outcome = 'nothing';
            result.summary = 'Cancelled in a later mail, so not added.';
            result.markRead = true;
        } else if (mail.kind === 'cancellation') {
            mailSteps = planCancellation(calendar, mail, result);
        } else {
            mailSteps = planBooking(calendar, mail, result, GREENS[colorIndex % GREENS.length]);
            if (result.outcome === 'book') colorIndex++;
        }
        mailSteps.forEach((s) => { s.messageId = mail.messageId; s.reference = mail.reference; });
        steps.push(...mailSteps);
        results.push(result);
    });
    return { results, steps };
}

module.exports = { makePlan, nightsOf, sameGuest, dateRanges, GREENS };
