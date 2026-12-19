// The room calendar (bookingYY-YY workbook) as the Axis script sees it.
//
// Each month tab ("dec26") has a row of dates (one column per day from
// column B) and room rows (column A: 11, 12, 13, 14, 21, 24, 22, 23). A
// booking is one merged cell holding the guest's name across its nights; "-"
// is a free night. Booking IDs live in cell notes ("Booking ID: 0196136450
// (Go-MMT)"). Rows under the rooms (tariffs, totals) are never touched.
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const { withoutSheetExtras, cellText } = require('../bookings');

const ROOMS = { Standard: ['11', '12', '13', '14', '21', '24'], Superior: ['22', '23'] };
const ALL_ROOMS = [...ROOMS.Standard, ...ROOMS.Superior];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function typeOfRoom(room) {
    return ROOMS.Superior.includes(room) ? 'Superior' : 'Standard';
}

// "2026-12-19" -> "dec26"
function tabFor(iso) {
    return MONTHS[Number(iso.slice(5, 7)) - 1] + iso.slice(2, 4);
}

function columnLetter(col) {
    let s = '';
    for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
}

function address(row, col) {
    return `${columnLetter(col)}${row}`;
}

function parseAddress(ref) {
    const m = String(ref).match(/^([A-Z]+)(\d+)$/);
    if (!m) return null;
    let col = 0;
    for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
    return { row: Number(m[2]), col };
}

function isoOf(value) {
    const v = value && typeof value === 'object' && 'result' in value ? value.result : value;
    if (!(v instanceof Date) || Number.isNaN(v.getTime())) return null;
    return v.toISOString().slice(0, 10);
}

function xmlText(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

// Cell notes per tab: { dec26: { B3: 'Booking ID: ...' } }. exceljs can't read
// Zoho's comment links, so read the comment files straight from the xlsx.
async function readNotes(buffer) {
    const zip = await JSZip.loadAsync(buffer);
    const read = async (path) => (zip.file(path) ? zip.file(path).async('string') : '');
    const workbook = await read('xl/workbook.xml');
    const rels = await read('xl/_rels/workbook.xml.rels');
    const relTarget = {};
    rels.replace(/<Relationship\b[^>]*>/g, (tag) => {
        const id = (tag.match(/\bId="([^"]+)"/) || [])[1];
        const target = (tag.match(/\bTarget="([^"]+)"/) || [])[1];
        if (id && target) relTarget[id] = target.replace(/^\/?xl\//, '').replace(/^\//, '');
        return tag;
    });
    const notes = {};
    const sheets = [];
    workbook.replace(/<sheet\b[^>]*>/g, (tag) => {
        const name = xmlText((tag.match(/\bname="([^"]*)"/) || [])[1] || '');
        const rid = (tag.match(/\br:id="([^"]+)"/) || [])[1];
        if (name && rid && relTarget[rid]) sheets.push({ name: name.trim().toLowerCase(), path: `xl/${relTarget[rid]}` });
        return tag;
    });
    for (const { name, path } of sheets) {
        const dir = path.replace(/[^/]+$/, '');
        const sheetRels = await read(`${dir}_rels/${path.split('/').pop()}.rels`);
        const commentTargets = [];
        sheetRels.replace(/<Relationship\b[^>]*>/g, (tag) => {
            if (/\/comments"/.test(tag)) commentTargets.push((tag.match(/\bTarget="([^"]+)"/) || [])[1]);
            return tag;
        });
        for (const target of commentTargets) {
            if (!target) continue;
            const full = target.startsWith('/') ? target.slice(1)
                : (dir + target).split('/').reduce((acc, part) => {
                    if (part === '..') acc.pop(); else if (part !== '.') acc.push(part);
                    return acc;
                }, []).join('/');
            const xml = await read(full);
            xml.replace(/<comment\b[^>]*\bref="([A-Z]+\d+)"[^>]*>([\s\S]*?)<\/comment>/g, (m, ref, inner) => {
                const text = [];
                inner.replace(/<t\b[^>]*>([\s\S]*?)<\/t>/g, (mm, t) => { text.push(xmlText(t)); return mm; });
                (notes[name] = notes[name] || {})[ref] = text.join('').trim();
                return m;
            });
        }
    }
    return notes;
}

function fillOf(cell) {
    const f = cell.fill;
    if (f && f.type === 'pattern' && f.fgColor && f.fgColor.argb) return `#${f.fgColor.argb.slice(-6).toLowerCase()}`;
    return null;
}

// Builds { tabs: { dec26: Tab } } from a workbook buffer.
async function loadCalendar(buffer) {
    const notes = await readNotes(buffer);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await withoutSheetExtras(buffer));
    const tabs = {};
    workbook.worksheets.forEach((ws) => {
        const name = ws.name.trim().toLowerCase();
        if (!/^[a-z]{3}\d{2}$/.test(name)) return;
        const tab = readTab(ws, notes[name] || {});
        if (tab) tabs[name] = tab;
    });
    return { tabs };
}

function readTab(ws, notes) {
    // The date row: the first of rows 1-4 with many dates from column B on.
    let dateRow = null;
    const dateCol = {};
    for (let r = 1; r <= 4 && !dateRow; r++) {
        const found = {};
        for (let c = 2; c <= Math.min(ws.columnCount, 40); c++) {
            const iso = isoOf(ws.getCell(r, c).value);
            if (iso) found[iso] = c;
        }
        if (Object.keys(found).length >= 20) { dateRow = r; Object.assign(dateCol, found); }
    }
    if (!dateRow) return null;

    const roomRow = {};
    for (let r = dateRow + 1; r <= Math.min(ws.rowCount, dateRow + 15); r++) {
        const label = cellText(ws.getCell(r, 1).value).trim();
        const m = label.match(/^(\d+)(\.0+)?$/);
        if (m && ALL_ROOMS.includes(m[1])) roomRow[m[1]] = r;
        else if (Object.keys(roomRow).length) break;
    }

    const merges = Object.values(ws._merges || {}).map((m) => m.model);
    const mergeAt = (row, col) => merges.find((m) => row >= m.top && row <= m.bottom && col >= m.left && col <= m.right) || null;
    const cells = {}; // "room|iso" -> slot
    Object.entries(roomRow).forEach(([room, row]) => {
        Object.entries(dateCol).forEach(([iso, col]) => {
            const merge = mergeAt(row, col);
            const masterRow = merge ? merge.top : row;
            const masterCol = merge ? merge.left : col;
            const master = ws.getCell(masterRow, masterCol);
            const text = cellText(master.value).replace(/\s+/g, ' ').trim();
            const ref = address(masterRow, masterCol);
            cells[`${room}|${iso}`] = {
                room, iso, row, col,
                free: !text || /^-+$/.test(text),
                text,
                master: ref,
                block: merge ? { ...merge } : { top: row, left: col, bottom: row, right: col },
                note: notes[ref] || '',
                fill: fillOf(master),
            };
        });
    });
    return { name: ws.name.trim().toLowerCase(), dateRow, dateCol, roomRow, cells };
}

module.exports = {
    loadCalendar, readNotes, ROOMS, ALL_ROOMS, typeOfRoom, tabFor, address, parseAddress, columnLetter,
};
