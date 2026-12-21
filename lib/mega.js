// Saves check-in ID photos to Mega, in <year>/<month> folders
// (e.g. 2026/Dec), named day-room-name ("19-room13-Kris.jpg", or
// "19-room13-14-Kris.jpg" for a guest with two rooms).
//
// Staff sign in with the Mega email and password on the check-in page. The
// password is used once to sign in and is not stored. The Mega session (not
// the password) is kept, encrypted, in a cookie on the phone for 30 days, so
// staff stay signed in across website restarts until they sign out.
const { Storage } = require('megajs');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RELOAD_MS = 2 * 60 * 1000;

// Turns Mega's error codes into something staff can act on.
function friendlyError(err) {
    const text = String((err && err.message) || err);
    if (/EMFAREQUIRED/.test(text)) return { message: 'This Mega account has two-step login. Enter the 6-digit code from your authenticator app too.', needsCode: true };
    if (/ENOENT|EARGS|invalid credentials/i.test(text)) return { message: 'Mega did not accept that email and password.' };
    if (/EFAILED|EEXPIRED|EACCESS/.test(text)) return { message: 'Mega did not accept the two-step code. Try the newest code.', needsCode: true };
    if (/EBLOCKED/.test(text)) return { message: 'Mega has blocked this account. Sign in at mega.nz to sort it out.' };
    if (/ERATELIMIT|EAGAIN|ETEMPUNAVAIL|ETOOMANY/.test(text)) return { message: 'Mega is busy right now. Wait a minute and try again.' };
    return { message: `Mega sign-in failed: ${text.split(':')[0]}` };
}

function watchErrors(storage) {
    storage.api.on('error', (err) => console.error('Mega connection:', err.message));
    storage.on('error', (err) => console.error('Mega:', err.message));
}

async function login(email, password, secondFactorCode) {
    const storage = new Storage({
        email,
        password,
        secondFactorCode: secondFactorCode || undefined,
        keepalive: false, // we reload the file list ourselves; Mega's live feed can crash the server on errors
        userAgent: 'PearwoodsCheckin/1.0',
    });
    watchErrors(storage);
    await storage.ready;
    storage.lastReload = Date.now();
    return storage;
}

// What's needed to pick the session up again later (no password).
function sessionData(storage) {
    const { key, sid, name, user } = storage.toJSON();
    return { key, sid, name, user, email: storage.email };
}

// Picks a saved session up again; fails if Mega has ended it (signed out).
async function resume(data) {
    const storage = Storage.fromJSON({
        key: data.key, sid: data.sid, name: data.name, user: data.user,
        options: { email: data.email, keepalive: false, userAgent: 'PearwoodsCheckin/1.0' },
    });
    storage.email = data.email;
    watchErrors(storage);
    await storage.reload(true);
    storage.lastReload = Date.now();
    return storage;
}

async function logout(storage) {
    try { await storage.close(); } catch (err) { /* already closed */ }
}

// Pick up files added elsewhere (Mega app, other devices) now and then.
async function fresh(storage) {
    if (Date.now() - (storage.lastReload || 0) > RELOAD_MS) {
        storage.lastReload = Date.now();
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
async function monthFolder(storage, day, create) {
    await fresh(storage);
    const year = await childFolder(storage.root, String(day.year), create);
    return year && childFolder(year, MONTHS[day.month - 1], create);
}

const pad = (n) => String(n).padStart(2, '0');

function fourLetters(name) {
    const letters = name.replace(/[^A-Za-z]/g, '').slice(0, 4);
    return letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase() || 'Gues';
}

// "19-room13-Kris": every photo for this guest starts with this.
function filePrefix(day, room, guestName) {
    return `${pad(day.day)}-room${room}-${fourLetters(guestName)}`;
}

const nameMatches = (fileName, prefix) => new RegExp(`^${prefix}(-\\d+)?\\.[a-z]+$`, 'i').test(fileName);

// Photos already uploaded for this guest today, oldest first.
async function listUploads(storage, day, room, guestName) {
    const folder = await monthFolder(storage, day, false);
    if (!folder) return [];
    const prefix = filePrefix(day, room, guestName);
    return (folder.children || [])
        .filter((f) => !f.directory && nameMatches(f.name, prefix))
        .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
        .map((f) => ({ id: f.nodeId, name: f.name }));
}

async function uploadPhoto(storage, day, room, guestName, buffer, extension) {
    const folder = await monthFolder(storage, day, true);
    const prefix = filePrefix(day, room, guestName);
    const taken = new Set((folder.children || []).map((f) => f.name.toLowerCase()));
    let name = `${prefix}.${extension}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${prefix}-${n}.${extension}`;
    const file = await folder.upload({ name, size: buffer.length }, buffer).complete;
    return { id: file.nodeId, name: file.name };
}

async function downloadPhoto(storage, nodeId) {
    const file = storage.files[nodeId];
    if (!file || file.directory) return null;
    // Only check-in photos (year/month/day-room-name), not the rest of Mega.
    const month = file.parent;
    const year = month && month.parent;
    const isCheckinPhoto = /^\d{2}-room\d+(-\d+)*-[A-Za-z]{1,4}(-\d+)?\.[a-z]+$/i.test(file.name)
        && month && MONTHS.includes(month.name)
        && year && /^\d{4}$/.test(year.name) && year.parent === storage.root;
    if (!isCheckinPhoto) return null;
    return file.downloadBuffer();
}

module.exports = { friendlyError, login, resume, sessionData, logout, listUploads, uploadPhoto, downloadPhoto, filePrefix };
