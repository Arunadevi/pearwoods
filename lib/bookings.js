// Reads today's check-ins from the bookings Zoho Sheet in WorkDrive.
//
// The sheet ("booking26-27" etc., one per April-March year) has a tab per
// month ("dec26"). Row 1 holds the dates (from column B), column A holds the
// room numbers. A guest's "Name SOURCE" is written in the cell of their first
// night; longer stays are merged across the following nights, and a booking
// of two rooms is merged across both room rows. "-" means the room is free.
// So a check-in is a filled cell in today's column that starts its merge.
const ExcelJS = require('exceljs');
const JSZip = require('jszip');

const ACCOUNTS_URL = process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
const API_URL = process.env.ZOHO_API_URL || 'https://www.zohoapis.com';
const DOWNLOAD_URL = process.env.ZOHO_DOWNLOAD_URL || 'https://download.zoho.com';
// WorkDrive folder that holds booking21-22.xlsx, booking22-23 ... booking26-27.
const BOOKINGS_FOLDER_ID = process.env.BOOKINGS_FOLDER_ID || '9uap70c2428c77b5248e68f8a762e668a98fd';
const TIME_ZONE = 'Asia/Kolkata';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SOURCE = /\s+(mmt|make ?my ?trip|agoda|goibibo|booking\.com|airbnb|direct|walk[ -]?in)\s*$/i;
const CACHE_MS = 2 * 60 * 1000;

let token = null; // { value, expires }
let cache = null; // { key, at, checkins }

// Today's date in India, whatever time zone the server runs in.
function todayInIndia(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now);
    const get = (type) => Number(parts.find((p) => p.type === type).value);
    return { year: get('year'), month: get('month'), day: get('day') };
}

function isoDate({ year, month, day }) {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// April 2026 - March 2027 is "booking26-27".
function workbookName({ year, month }) {
    const start = month >= 4 ? year : year - 1;
    const yy = (n) => String(n % 100).padStart(2, '0');
    return `booking${yy(start)}-${yy(start + 1)}`;
}

function sheetName({ year, month }) {
    return MONTHS[month - 1] + String(year % 100).padStart(2, '0');
}

function cellText(value) {
    if (value == null) return '';
    if (typeof value === 'object') {
        if (value.richText) return value.richText.map((r) => r.text).join('');
        if ('result' in value) return cellText(value.result);
        if (value.text) return String(value.text);
        if (value instanceof Date) return '';
    }
    return String(value);
}

function splitGuest(text) {
    const clean = text.replace(/\s+/g, ' ').trim();
    const match = clean.match(SOURCE);
    if (!match) return { name: clean, source: '' };
    let source = match[1];
    if (/^mmt$/i.test(source)) source = 'MMT';
    else if (/^walk/i.test(source)) source = 'Walk in';
    else source = source.charAt(0).toUpperCase() + source.slice(1).toLowerCase();
    return { name: clean.slice(0, match.index).trim(), source };
}

function sameDay(value, day) {
    // Dates in the sheet are formulas; they come back as midnight UTC.
    const cellDate = value && typeof value === 'object' && 'result' in value ? value.result : value;
    return cellDate instanceof Date
        && cellDate.getUTCFullYear() === day.year
        && cellDate.getUTCMonth() + 1 === day.month
        && cellDate.getUTCDate() === day.day;
}

// Zoho's xlsx export links cell comments in a way exceljs can't read, so drop
// each tab's links to comments, drawings and tables (we only need the cell values).
async function withoutSheetExtras(buffer) {
    const zip = await JSZip.loadAsync(buffer);
    Object.keys(zip.files)
        .filter((path) => /^xl\/worksheets\/_rels\/.+\.rels$/.test(path))
        .forEach((path) => zip.remove(path));
    // exceljs fails on a tab that still mentions a table whose link is gone.
    await Promise.all(zip.file(/^xl\/worksheets\/[^/]+\.xml$/).map(async (file) => {
        const xml = await file.async('string');
        if (xml.includes('<tableParts')) zip.file(file.name, xml.replace(/<tableParts\b[^>]*\/>|<tableParts\b[\s\S]*?<\/tableParts>/g, ''));
    }));
    return zip.generateAsync({ type: 'nodebuffer' });
}

// One guest booking several rooms is often written in each room's row
// separately; show them as one check-in with all the rooms ("13-14").
function clubRooms(checkins) {
    const byGuest = new Map();
    checkins.forEach((c) => {
        const key = `${c.name.toLowerCase()}|${c.source.toLowerCase()}`;
        const seen = byGuest.get(key);
        if (seen) seen.rooms.push(...c.rooms.filter((r) => !seen.rooms.includes(r)));
        else byGuest.set(key, { ...c, rooms: [...c.rooms] });
    });
    return [...byGuest.values()].map((c) => {
        const rooms = c.rooms.sort((a, b) => Number(a) - Number(b));
        return { ...c, rooms, roomKey: rooms.join('-') };
    });
}

// Pulls the check-ins for `day` out of a workbook buffer (xlsx).
async function checkinsFromWorkbook(buffer, day) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await withoutSheetExtras(buffer));
    const name = sheetName(day);
    const sheet = workbook.worksheets.find((ws) => ws.name.trim().toLowerCase() === name);
    if (!sheet) throw new Error(`The bookings sheet has no "${name}" tab.`);

    let column = null;
    const header = sheet.getRow(1);
    for (let c = 2; c <= sheet.columnCount; c++) {
        if (sameDay(header.getCell(c).value, day)) { column = c; break; }
    }
    if (!column) throw new Error(`The "${name}" tab has no column for ${isoDate(day)}.`);

    // Room rows: consecutive numbers in column A, after the "Room no" row.
    const rooms = {};
    for (let r = 2; r <= sheet.rowCount; r++) {
        const label = cellText(sheet.getCell(r, 1).value).trim();
        if (/^\d+(\.0+)?$/.test(label)) rooms[r] = String(parseInt(label, 10));
        else if (Object.keys(rooms).length) break;
    }

    const checkins = [];
    Object.keys(rooms).map(Number).forEach((row) => {
        const cell = sheet.getCell(row, column);
        if (cell.isMerged && cell.master.address !== cell.address) return; // stay continues
        const text = cellText(cell.value).trim();
        if (!text || /^-+$/.test(text)) return;
        const merge = sheet._merges[cell.address];
        const bottom = merge ? merge.model.bottom : row;
        const roomList = [];
        for (let r = row; r <= bottom; r++) if (rooms[r]) roomList.push(rooms[r]);
        checkins.push({ ...splitGuest(text), rooms: roomList });
    });
    return clubRooms(checkins);
}

async function accessToken() {
    if (token && token.expires > Date.now() + 60 * 1000) return token.value;
    const { ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN } = process.env;
    if (!ZOHO_CLIENT_ID || !ZOHO_CLIENT_SECRET || !ZOHO_REFRESH_TOKEN) {
        throw new Error('Zoho keys are not set up (ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN).');
    }
    const body = new URLSearchParams({
        refresh_token: ZOHO_REFRESH_TOKEN,
        client_id: ZOHO_CLIENT_ID,
        client_secret: ZOHO_CLIENT_SECRET,
        grant_type: 'refresh_token',
    });
    const res = await fetch(`${ACCOUNTS_URL}/oauth/v2/token`, { method: 'POST', body });
    const data = await res.json();
    if (!res.ok || !data.access_token) throw new Error(`Zoho sign-in failed: ${data.error || res.status}`);
    token = { value: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
    return token.value;
}

async function zoho(url) {
    const res = await fetch(url, {
        headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}`, Accept: 'application/vnd.api+json' },
    });
    if (!res.ok) throw new Error(`Zoho WorkDrive answered ${res.status} for ${url.split('?')[0]}`);
    return res;
}

async function findWorkbookId(name) {
    for (let offset = 0; offset < 500; offset += 50) {
        const url = `${API_URL}/workdrive/api/v1/files/${BOOKINGS_FOLDER_ID}/files?page%5Blimit%5D=50&page%5Boffset%5D=${offset}`;
        const { data = [] } = await (await zoho(url)).json();
        const file = data.find((f) => (f.attributes.name || '').replace(/\.xlsx$/i, '') === name);
        if (file) return file.id;
        if (data.length < 50) break;
    }
    throw new Error(`Could not find the "${name}" sheet in WorkDrive.`);
}

async function downloadWorkbook(name) {
    if (process.env.BOOKINGS_XLSX_FILE) { // local testing with a downloaded copy
        return require('fs').promises.readFile(process.env.BOOKINGS_XLSX_FILE);
    }
    const id = await findWorkbookId(name);
    const res = await zoho(`${DOWNLOAD_URL}/v1/workdrive/download/${id}`);
    return Buffer.from(await res.arrayBuffer());
}

async function todaysCheckins() {
    const day = todayInIndia();
    const key = isoDate(day);
    if (cache && cache.key === key && Date.now() - cache.at < CACHE_MS) return cache.result;
    const buffer = await downloadWorkbook(workbookName(day));
    const result = { date: key, checkins: await checkinsFromWorkbook(buffer, day) };
    cache = { key, at: Date.now(), result };
    return result;
}

module.exports = {
    todaysCheckins, checkinsFromWorkbook, todayInIndia, isoDate, workbookName, sheetName, splitGuest,
    accessToken, downloadWorkbook, findWorkbookId, withoutSheetExtras, cellText,
    BOOKINGS_FOLDER_ID,
};
