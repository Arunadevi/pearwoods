// Saves check-in ID photos to Mega, in <year>/<month> folders
// (e.g. 2026/Dec), named dd-mm-room-name ("19-12-13-Kris.jpg").
//
// The Mega login lives only on the server, in the MEGA_EMAIL and MEGA_PASSWORD
// environment variables. It is never sent to the browser.
const { Storage } = require('megajs');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RELOAD_MS = 2 * 60 * 1000;

let storagePromise = null;
let lastReload = 0;

function login() {
    const { MEGA_EMAIL, MEGA_PASSWORD } = process.env;
    if (!MEGA_EMAIL || !MEGA_PASSWORD) {
        return Promise.reject(new Error('Mega login is not set up (MEGA_EMAIL, MEGA_PASSWORD).'));
    }
    const storage = new Storage({ email: MEGA_EMAIL, password: MEGA_PASSWORD, userAgent: 'PearwoodsCheckin/1.0' });
    return storage.ready.then(() => { lastReload = Date.now(); return storage; });
}

async function getStorage() {
    if (!storagePromise) {
        storagePromise = login().catch((err) => { storagePromise = null; throw err; });
    }
    const storage = await storagePromise;
    // Pick up files added elsewhere (Mega app, other devices) now and then.
    if (Date.now() - lastReload > RELOAD_MS) {
        lastReload = Date.now();
        await storage.reload(true).catch(() => {});
    }
    return storage;
}

async function childFolder(parent, name, create) {
    const found = (parent.children || []).find((f) => f.directory && f.name === name);
    if (found || !create) return found || null;
    return parent.mkdir(name);
}

// day = { year, month, day } (numbers)
async function monthFolder(day, create) {
    const storage = await getStorage();
    const year = await childFolder(storage.root, String(day.year), create);
    return year && childFolder(year, MONTHS[day.month - 1], create);
}

const pad = (n) => String(n).padStart(2, '0');

function fourLetters(name) {
    const letters = name.replace(/[^A-Za-z]/g, '').slice(0, 4);
    return letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase() || 'Gues';
}

// "19-12-13-Kris": every photo for this guest starts with this.
function filePrefix(day, room, guestName) {
    return `${pad(day.day)}-${pad(day.month)}-${room}-${fourLetters(guestName)}`;
}

const nameMatches = (fileName, prefix) => new RegExp(`^${prefix}(-\\d+)?\\.[a-z]+$`, 'i').test(fileName);

// Photos already uploaded for this guest today, oldest first.
async function listUploads(day, room, guestName) {
    const folder = await monthFolder(day, false);
    if (!folder) return [];
    const prefix = filePrefix(day, room, guestName);
    return (folder.children || [])
        .filter((f) => !f.directory && nameMatches(f.name, prefix))
        .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
        .map((f) => ({ id: f.nodeId, name: f.name }));
}

async function uploadPhoto(day, room, guestName, buffer, extension) {
    const folder = await monthFolder(day, true);
    const prefix = filePrefix(day, room, guestName);
    const taken = new Set((folder.children || []).map((f) => f.name.toLowerCase()));
    let name = `${prefix}.${extension}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${prefix}-${n}.${extension}`;
    const file = await folder.upload({ name, size: buffer.length }, buffer).complete;
    return { id: file.nodeId, name: file.name };
}

async function downloadPhoto(nodeId) {
    const storage = await getStorage();
    const file = storage.files[nodeId];
    if (!file || file.directory) return null;
    // Only check-in photos (year/month/dd-mm-room-name), not the rest of Mega.
    const month = file.parent;
    const year = month && month.parent;
    const isCheckinPhoto = /^\d{2}-\d{2}-\d+-[A-Za-z]{1,4}(-\d+)?\.[a-z]+$/i.test(file.name)
        && month && MONTHS.includes(month.name)
        && year && /^\d{4}$/.test(year.name) && year.parent === storage.root;
    if (!isCheckinPhoto) return null;
    return file.downloadBuffer();
}

module.exports = { listUploads, uploadPhoto, downloadPhoto, filePrefix };
