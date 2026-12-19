// Reads an AxisRooms booking or cancellation mail.
//
// Subjects look like "BOOKING on Go-MMT [0196136450]" or
// "CANCELLATION on Agoda [2072135379]". The body is an HTML table of
// label/value rows: "Booker Name" (Go-MMT) or "Guest Name" (Agoda), then one
// block per room with "Room Name", "Check In" and "Check Out" (dd/mm/yyyy).
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function htmlToLines(html) {
    return String(html)
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]+>/g, '\n')
        .replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e) => {
            if (ENTITIES[e.toLowerCase()] != null) return ENTITIES[e.toLowerCase()];
            if (/^#x/i.test(e)) return String.fromCharCode(parseInt(e.slice(2), 16));
            if (/^#/.test(e)) return String.fromCharCode(Number(e.slice(1)));
            return m;
        })
        .split('\n')
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
}

// "19/12/2026" -> "2026-12-19"
function parseDate(text) {
    const m = String(text || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return null;
    const [, d, mo, y] = m.map(Number);
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCMonth() !== mo - 1) return null;
    return date.toISOString().slice(0, 10);
}

function roomType(name) {
    if (/superior/i.test(name)) return 'Superior';
    if (/standard/i.test(name)) return 'Standard';
    return null;
}

// Sheet label: "Name MMT" for Go-MMT, "Name Agoda" for Agoda, "Name" otherwise.
function sheetLabel(guest, channel) {
    if (/mmt|makemytrip|goibibo/i.test(channel)) return `${guest} MMT`;
    if (/agoda/i.test(channel)) return `${guest} Agoda`;
    return guest;
}

// Returns { kind, channel, reference, guest, rooms: [{ type, roomName, checkIn, checkOut }], problems }
function parseMail({ subject, html, receivedTime }) {
    const problems = [];
    const s = String(subject || '').match(/^\s*(BOOKING|CANCELLATION)\s+on\s+(.+?)\s*\[\s*([^\]]+?)\s*\]/i);
    if (!s) return null; // not a booking mail
    const kind = s[1].toUpperCase() === 'BOOKING' ? 'booking' : 'cancellation';
    const channel = s[2].trim();
    const reference = s[3].trim();

    const lines = htmlToLines(html);
    const valueAfter = (i) => lines[i + 1] || '';
    let guest = '';
    let roomCount = 1;
    const rooms = [];
    let current = null;
    for (let i = 0; i < lines.length; i++) {
        const label = lines[i].toLowerCase();
        if (label === 'booker name' || label === 'guest name') {
            if (!guest) guest = valueAfter(i);
        } else if (label === 'number of rooms') {
            roomCount = parseInt(valueAfter(i), 10) || 1;
        } else if (label === 'room name') {
            current = { roomName: valueAfter(i), type: roomType(valueAfter(i)), checkIn: null, checkOut: null };
            rooms.push(current);
        } else if (label === 'check in' && current) {
            current.checkIn = parseDate(valueAfter(i));
        } else if (label === 'check out' && current) {
            current.checkOut = parseDate(valueAfter(i));
        }
    }

    // Some single-block mails stand for several identical rooms.
    if (rooms.length === 1 && roomCount > 1) {
        for (let n = 1; n < roomCount; n++) rooms.push({ ...rooms[0] });
    } else if (rooms.length && rooms.length !== roomCount) {
        problems.push(`The mail says ${roomCount} room(s) but lists ${rooms.length}.`);
    }
    if (!guest) problems.push('No guest name in the mail.');
    if (!rooms.length) problems.push('No room details in the mail.');
    rooms.forEach((r, n) => {
        if (!r.type) problems.push(`Room ${n + 1} has an unknown room type ("${r.roomName}").`);
        if (!r.checkIn || !r.checkOut || r.checkOut <= r.checkIn) problems.push(`Room ${n + 1} has unreadable dates.`);
    });

    return {
        kind, channel, reference, guest,
        label: guest ? sheetLabel(guest, channel) : '',
        rooms,
        received: receivedTime ? new Date(Number(receivedTime)).toISOString() : null,
        problems,
    };
}

module.exports = { parseMail, htmlToLines, parseDate, sheetLabel };
