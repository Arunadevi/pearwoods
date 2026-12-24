// Who is in which room, from the bookings sheet: everyone staying tonight,
// plus guests whose last night was yesterday (they check out today, which is
// when their food bill is made up).
//
// A stay that runs over a month end is written on both month tabs, and an
// extended stay may be written as two cells side by side; both are joined
// back into one stay here. A guest with several rooms is one stay.
const bookings = require('./bookings');
const { loadCalendar, ALL_ROOMS, tabFor } = require('./axis/calendar');

const LOOK_BACK_DAYS = 62;
const LOOK_AHEAD_DAYS = 31;
const CACHE_MS = 2 * 60 * 1000;

let cache = null; // { key, at, result }

function addDays(iso, n) {
    const date = new Date(`${iso}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + n);
    return date.toISOString().slice(0, 10);
}

const sameGuest = (a, b) => a.name.toLowerCase() === b.name.toLowerCase();

// The unbroken stays in one room around `today`, oldest first.
function roomStays(tabs, room, today) {
    const stays = [];
    let current = null;
    for (let n = -LOOK_BACK_DAYS; n <= LOOK_AHEAD_DAYS; n++) {
        const iso = addDays(today, n);
        const tab = tabs[tabFor(iso)];
        const slot = tab && tab.cells[`${room}|${iso}`];
        if (!slot || slot.free) { current = null; continue; }
        const guest = bookings.splitGuest(slot.text);
        if (current && sameGuest(current, guest)) {
            current.to = iso;
            if (!current.source) current.source = guest.source;
        } else {
            current = { ...guest, rooms: [room], from: iso, to: iso };
            stays.push(current);
        }
    }
    return stays;
}

function staysFromTabs(tabs, today) {
    const yesterday = addDays(today, -1);
    const stays = [];
    ALL_ROOMS.forEach((room) => {
        roomStays(tabs, room, today)
            .filter((s) => s.from <= today && s.to >= yesterday)
            .forEach((s) => {
                const other = stays.find((o) => sameGuest(o, s) && o.source === s.source
                    && !o.rooms.includes(room) && o.from <= s.to && s.from <= o.to);
                if (!other) return stays.push(s);
                other.rooms.push(room);
                if (s.from < other.from) other.from = s.from;
                if (s.to > other.to) other.to = s.to;
            });
    });
    stays.forEach((s) => s.rooms.sort((a, b) => Number(a) - Number(b)));
    // `to` is the last night; the guest leaves the morning after.
    return stays.map(({ to, ...s }) => ({ ...s, checkOut: addDays(to, 1) }))
        .sort((a, b) => Number(a.rooms[0]) - Number(b.rooms[0]) || a.from.localeCompare(b.from));
}

async function currentStays() {
    const day = bookings.todayInIndia();
    const today = bookings.isoDate(day);
    if (cache && cache.key === today && Date.now() - cache.at < CACHE_MS) return cache.result;
    const { tabs } = await loadCalendar(await bookings.downloadWorkbook(bookings.workbookName(day)));
    if (!tabs[tabFor(today)]) throw new Error(`The bookings sheet has no "${tabFor(today)}" tab.`);
    // Each April-March year is its own sheet, so a stay over 31 March is in two.
    if (day.month === 4 || day.month === 3) {
        const other = day.month === 4 ? { year: day.year, month: 3 } : { year: day.year, month: 4 };
        try {
            const more = await loadCalendar(await bookings.downloadWorkbook(bookings.workbookName(other)));
            Object.entries(more.tabs).forEach(([name, tab]) => { if (!tabs[name]) tabs[name] = tab; });
        } catch (err) {
            console.error('Neighbouring bookings sheet not read:', err.message);
        }
    }
    const result = staysFromTabs(tabs, today);
    cache = { key: today, at: Date.now(), result };
    return result;
}

module.exports = { currentStays, staysFromTabs, addDays };
