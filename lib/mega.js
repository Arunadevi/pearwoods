// Saves check-in ID photos to Mega, in the shared "pearwoods IDs" folder,
// under <year>/<month> (e.g. pearwoods IDs/2026/Dec), named day-room-name ("19-room13-Kris.jpg", or
// "19-room13-14-Kris.jpg" for a guest with two rooms).
//
// Staff sign in with the Mega email and password on the check-in page. The
// password is used once to sign in and is not stored. The Mega session (not
// the password) is kept, encrypted, in a cookie on the phone for 30 days, so
// staff stay signed in across website restarts until they sign out.
const crypto = require('crypto');
const { Storage } = require('megajs');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const RELOAD_MS = 2 * 60 * 1000;
const BILLS_FOLDER = process.env.MEGA_BILLS_FOLDER || 'foodbill';
const EXPENSES_FOLDER = process.env.MEGA_EXPENSES_FOLDER || 'expenses';
const IDS_FOLDER = process.env.MEGA_IDS_FOLDER || 'pearwoods IDs';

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

// megajs can open a folder shared *with* this account, but not the files
// inside it: those are locked with the folder's share key, which Mega sends
// as "sk" on the shared folder and megajs ignores. Unlock it here so photos
// another account saved in "pearwoods IDs" can be listed and shown.
function supportSharedFolders(storage) {
    const importFile = storage._importFile.bind(storage);
    storage._importFile = (f) => {
        if (f.sk && f.h && !(storage.extraShareKeys || {})[f.h]) {
            try {
                const key = Buffer.from(f.sk, 'base64');
                const shareKey = key.length > 32
                    ? storage.decryptRsaKey(key).slice(0, 16)
                    : (storage.aes.decryptECB(key), key);
                // Kept across reloads: without it, what this account saves in the
                // folder can't be opened by the account that shared it.
                addShareKeys(storage, { [f.h]: shareKey });
            } catch (err) {
                console.error('Could not open a shared Mega folder:', err.message);
            }
        }
        if (storage.seenHandles) storage.seenHandles.add(f.h);
        const known = storage.files[f.h];
        const file = importFile(f);
        // megajs doesn't look at a file it knows again, so it would miss a new name.
        if (known && known.name && f.a && known.sealedName && f.a !== known.sealedName) known.decryptAttributes(f.a);
        if (file && f.a) file.sealedName = f.a;
        if (f.p && file) file.parentHandle = f.p; // parent may not be loaded yet; linked in relink()
        return file;
    };
}

// Newer Mega accounts keep their share keys in an encrypted "^!keys" record
// instead of sending them with the file list, and megajs doesn't read it. So
// the owner of "pearwoods IDs" couldn't open anything another account saved
// in it. Read the share keys from that record (format from Mega's web client,
// js/keymgr.js): AES-GCM with a key derived from the master key, then
// tag/length/value fields; tag 48 holds 23-byte entries of
// node handle (6) + share key (16) + trust flag (1).
function shareKeysFromContainer(masterKey, blob) {
    if (!blob || blob.length < 14 + 16 || blob[0] !== 20) return {};
    const key = Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), Buffer.from([1]), 16));
    const decipher = crypto.createDecipheriv('aes-128-gcm', key, blob.subarray(2, 14));
    decipher.setAuthTag(blob.subarray(blob.length - 16));
    const plain = Buffer.concat([decipher.update(blob.subarray(14, blob.length - 16)), decipher.final()]);
    const keys = {};
    for (let p = 0; p + 4 <= plain.length;) {
        const tag = plain[p];
        const len = plain.readUIntBE(p + 1, 3);
        const value = plain.subarray(p + 4, p + 4 + len);
        p += 4 + len;
        if (tag !== 48) continue;
        for (let q = 0; q + 23 <= value.length; q += 23) {
            keys[value.subarray(q, q + 6).toString('base64url')] = Buffer.from(value.subarray(q + 6, q + 22));
        }
    }
    return keys;
}

// Keeps extra share keys in storage.shareKeys even though megajs replaces
// that object on every reload.
function addShareKeys(storage, keys) {
    storage.extraShareKeys = Object.assign(storage.extraShareKeys || {}, keys);
    if (!storage.mergesShareKeys) {
        let current = storage.shareKeys || {};
        Object.defineProperty(storage, 'shareKeys', {
            configurable: true,
            get: () => current,
            set: (value) => { current = Object.assign(value || {}, storage.extraShareKeys); },
        });
        storage.mergesShareKeys = true;
    }
    Object.assign(storage.shareKeys, keys);
}

async function loadKeyRecord(storage) {
    try {
        const res = await storage.api.request({ a: 'uga', u: storage.user, ua: '^!keys', v: 1 });
        const value = typeof res === 'string' ? res : res && res.av;
        const keys = shareKeysFromContainer(storage.key, value ? Buffer.from(value, 'base64url') : null);
        storage.keyRecordCount = Object.keys(keys).length;
        return keys;
    } catch (err) {
        storage.keyRecordCount = /ENOENT|-9/.test(err.message) ? 0 : `error ${err.message.split(':')[0]}`;
        return {};
    }
}

// Mega doesn't promise to list a folder before what's inside it; megajs only
// links a file to its folder if the folder came first. Link the rest now.
function relink(storage) {
    Object.values(storage.files).forEach((file) => {
        if (!file.parentHandle) return;
        const parent = storage.files[file.parentHandle];
        if (!parent || file.parent === parent) return;
        if (file.parent && file.parent.children) {
            const i = file.parent.children.indexOf(file);
            if (i >= 0) file.parent.children.splice(i, 1);
        }
        if (!parent.children) parent.children = [];
        if (!parent.children.includes(file)) parent.children.push(file);
        file.parent = parent;
    });
}

// Files megajs couldn't decrypt the first time are kept without a name, and
// it never looks at them again. Forget them so the next reload decrypts them
// with the share keys we now have.
function forgetUnreadable(storage) {
    let count = 0;
    Object.entries(storage.files).forEach(([handle, file]) => {
        if (file.name || file === storage.root || file === storage.trash || file === storage.inbox) return;
        if (file.parent && file.parent.children) {
            const i = file.parent.children.indexOf(file);
            if (i >= 0) file.parent.children.splice(i, 1);
        }
        delete storage.files[handle];
        count++;
    });
    return count;
}

// megajs never drops files from its list on reload, so photos removed in
// the Mega app (or here) would linger. Detach anything Mega no longer lists.
function detach(storage, file) {
    if (file.parent && file.parent.children) {
        const i = file.parent.children.indexOf(file);
        if (i >= 0) file.parent.children.splice(i, 1);
    }
    delete storage.files[file.nodeId];
}

// One reload at a time per session: they share the list of seen files.
function reload(storage) {
    const next = (storage.reloading || Promise.resolve()).catch(() => {}).then(() => reloadNow(storage));
    storage.reloading = next;
    return next;
}

async function reloadNow(storage) {
    storage.seenHandles = new Set();
    try {
        await storage.reload(true);
        if (storage.seenHandles.size) Object.values(storage.files).forEach((file) => {
            if (!storage.seenHandles.has(file.nodeId)) detach(storage, file);
        });
    } finally {
        storage.seenHandles = null;
    }
    relink(storage);
    storage.lastReload = Date.now();
}

// Reloads, and also picks up keys of folders shared since sign-in.
async function refresh(storage) {
    await reload(storage);
    await openSharedKeys(storage);
}

const encryptKey = (shareKey, key) => {
    const cipher = crypto.createCipheriv('aes-128-ecb', shareKey, null).setAutoPadding(false);
    return Buffer.concat([cipher.update(key), cipher.final()]).toString('base64url');
};

// Before the share keys were kept across reloads, files this account saved in a
// folder shared with it went without a key for the folder's owner, who then
// couldn't see them. Send Mega the keys again (it ignores ones it has).
async function sendOwnKeys(storage) {
    if (storage.sentOwnKeys) return;
    storage.sentOwnKeys = true;
    for (const folder of Object.values(storage.files)) {
        const shareKey = storage.shareKeys[folder.nodeId];
        if (!folder.directory || folder.parent || !shareKey) continue; // only folders shared with this account
        const mine = Object.values(storage.files).filter((f) => f.owner === storage.user && f.name && f.key && isInside(f, folder));
        if (!mine.length) continue;
        const keys = mine.flatMap((f, i) => [0, i, encryptKey(shareKey, f.key)]);
        try {
            await storage.api.request({ a: 'k', cr: [[folder.nodeId], mine.map((f) => f.nodeId), keys] });
            console.log(`Mega: sent keys of ${mine.length} files in "${folder.name}" to its owner.`);
        } catch (err) {
            console.error(`Mega: couldn't send file keys for "${folder.name}":`, err.message);
        }
    }
}

// After sign-in or resume: pick up share keys from the "^!keys" record and
// re-read anything that couldn't be opened without them.
async function openSharedKeys(storage) {
    const keys = await loadKeyRecord(storage);
    const fresh = Object.keys(keys).filter((h) => !storage.shareKeys[h] || !storage.shareKeys[h].equals(keys[h]));
    if (!fresh.length) return;
    addShareKeys(storage, keys);
    if (forgetUnreadable(storage)) await reload(storage);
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
    supportSharedFolders(storage);
    await storage.ready;
    relink(storage);
    storage.lastReload = Date.now();
    await openSharedKeys(storage);
    return storage;
}

// What's needed to pick the session up again later (no password).
// The RSA key opens folders shared with this account; pack it small enough
// for a cookie (each part is a list of 28-bit numbers).
function packRsa(rsa) {
    if (!Array.isArray(rsa)) return null;
    return rsa.map((part) => {
        const nums = Array.isArray(part) ? part : [part];
        const buf = Buffer.alloc(nums.length * 4);
        nums.forEach((n, i) => buf.writeUInt32LE(n, i * 4));
        return buf.toString('base64url');
    });
}

function unpackRsa(packed) {
    return packed.map((part) => {
        const buf = Buffer.from(part, 'base64url');
        const nums = [];
        for (let i = 0; i < buf.length; i += 4) nums.push(buf.readUInt32LE(i));
        return nums;
    });
}

function sessionData(storage) {
    const { key, sid, name, user } = storage.toJSON();
    return { key, sid, name, user, email: storage.email, rsa: packRsa(storage.RSAPrivateKey) };
}

// Picks a saved session up again; fails if Mega has ended it (signed out).
async function resume(data) {
    const storage = Storage.fromJSON({
        key: data.key, sid: data.sid, name: data.name, user: data.user,
        options: { email: data.email, keepalive: false, userAgent: 'PearwoodsCheckin/1.0' },
    });
    if (!data.rsa) throw new Error('Saved session is from an older version; sign in again.');
    storage.email = data.email;
    storage.RSAPrivateKey = unpackRsa(data.rsa);
    watchErrors(storage);
    supportSharedFolders(storage);
    await reload(storage);
    await openSharedKeys(storage);
    return storage;
}

async function logout(storage) {
    try { await storage.close(); } catch (err) { /* already closed */ }
}

// Pick up files added elsewhere (Mega app, other devices) now and then.
async function fresh(storage) {
    if (Date.now() - (storage.lastReload || 0) > RELOAD_MS) {
        storage.lastReload = Date.now();
        await reload(storage).catch((err) => console.error('Mega reload failed:', err.message));
    }
    return storage;
}

async function childFolder(parent, name, create) {
    const want = name.toLowerCase();
    const found = (parent.children || []).find((f) => f.directory && (f.name || '').trim().toLowerCase() === want);
    if (found || !create) return found || null;
    return parent.mkdir(name);
}

// The "pearwoods IDs" folder: in the account's own files, or shared with it.
function idsFolder(storage) {
    const wanted = IDS_FOLDER.trim().toLowerCase();
    const folders = Object.values(storage.files)
        .filter((f) => f.directory && (f.name || '').trim().toLowerCase() === wanted);
    const own = folders.find((f) => {
        for (let p = f.parent; p; p = p.parent) if (p === storage.root) return true;
        return false;
    });
    const found = own || folders[0];
    if (!found) throw new Error(`Couldn't find the "${IDS_FOLDER}" folder in Mega.`);
    return found;
}

// day = { year, month, day } (numbers)
async function monthFolder(storage, day, create) {
    await fresh(storage);
    const year = await childFolder(idsFolder(storage), String(day.year), create);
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

const PHOTO_NAME = /^(\d{2})-room(\d+(?:-\d+)*)-([A-Za-z]{1,4})(?:-(\d+))?\.[a-z]+$/i;

// Every check-in photo saved for this day, with the rooms and name letters
// read back from the file name (for walk-ins, who aren't in the sheet).
async function listDayUploads(storage, day) {
    const folder = await monthFolder(storage, day, false);
    if (!folder) return [];
    return (folder.children || [])
        .map((f) => ({ f, m: !f.directory && f.name && PHOTO_NAME.exec(f.name) }))
        .filter(({ m }) => m && Number(m[1]) === day.day)
        .sort((a, b) => (a.f.timestamp || 0) - (b.f.timestamp || 0))
        .map(({ f, m }) => ({ id: f.nodeId, name: f.name, roomKey: m[2], letters: m[3] }));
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

// A check-in photo (pearwoods IDs/year/month/day-room-name), or null for
// anything else in Mega, which the page must not show or touch.
function checkinPhoto(storage, nodeId) {
    const file = storage.files[nodeId];
    if (!file || file.directory) return null;
    // Only check-in photos (pearwoods IDs/year/month/day-room-name), not the rest of Mega.
    const month = file.parent;
    const year = month && month.parent;
    const isCheckinPhoto = /^\d{2}-room\d+(-\d+)*-[A-Za-z]{1,4}(-\d+)?\.[a-z]+$/i.test(file.name)
        && month && MONTHS.includes(month.name)
        && year && /^\d{4}$/.test(year.name) && year.parent === idsFolder(storage);
    return isCheckinPhoto ? file : null;
}

async function downloadPhoto(storage, nodeId) {
    const file = checkinPhoto(storage, nodeId);
    return file ? file.downloadBuffer() : null;
}

// Moves a file to the Rubbish Bin when Mega allows it (so it can be restored),
// otherwise (a folder shared from another account) deletes it from the folder.
async function binFile(storage, file) {
    try {
        if (!storage.trash) throw new Error('no rubbish bin');
        await file.moveTo(storage.trash);
    } catch (err) {
        await storage.api.request({ a: 'd', n: file.nodeId });
    }
    detach(storage, file);
}

// Removes a wrongly attached photo.
async function removePhoto(storage, nodeId) {
    const file = checkinPhoto(storage, nodeId);
    if (!file) return null;
    await binFile(storage, file);
    return { name: file.name };
}

const isInside = (file, folder) => {
    for (let p = file.parent; p; p = p.parent) if (p === folder) return true;
    return false;
};

// Where food bills are: { folder, older }. `folder` is the "foodbill" folder
// next to "pearwoods IDs", either the account's own or shared with it, or null
// if this account sees none. It is never made here: a new one would be private
// to this account and split the bills. `older` lists any "foodbill" folders
// inside "pearwoods IDs", where the page used to keep bills.
function billsFolders(storage) {
    const wanted = BILLS_FOLDER.trim().toLowerCase();
    let ids = null;
    try { ids = idsFolder(storage); } catch (err) { /* this account has no IDs folder */ }
    const found = Object.values(storage.files).filter((f) => f.directory && f !== storage.trash
        && (f.name || '').trim().toLowerCase() === wanted && !isInside(f, storage.trash));
    const older = found.filter((f) => ids && isInside(f, ids));
    const outside = found.filter((f) => !older.includes(f));
    const folder = outside.find((f) => ids && (f.parent || null) === (ids.parent || null))
        || outside.find((f) => !isInside(f, storage.root)) || outside[0] || null; // shared folders before own
    return { folder, older };
}

// Where the day's expense bills go: { folder, parent, shared, stray, locked }.
// `folder` is the "expenses" folder next to "pearwoods IDs", or shared with this
// account; null if it sees none. `parent` is where a new one would be made, only
// in the account that owns "pearwoods IDs": one made by any other account would be
// private to it, and nobody else would see the bills. `stray` is such a private
// folder, made before this rule. `locked` means that something shared with this
// account can't be opened yet, which may be the folder.
function expensesFolder(storage) {
    const wanted = EXPENSES_FOLDER.trim().toLowerCase();
    let ids = null;
    try { ids = idsFolder(storage); } catch (err) { /* this account has no IDs folder */ }
    const owner = !!ids && isInside(ids, storage.root);
    const found = Object.values(storage.files).filter((f) => f.directory && f !== storage.trash
        && (f.name || '').trim().toLowerCase() === wanted);
    const beside = ids && ids.parent && found.find((f) => f.parent === ids.parent);
    const incoming = found.find((f) => !f.parent); // shared with this account
    const atTop = found.find((f) => f.parent === storage.root);
    const folder = beside || incoming || (owner && atTop) || null;
    return {
        folder, parent: owner ? ids.parent : null, shared: !!folder && !isInside(folder, storage.root),
        stray: atTop && atTop !== folder ? atTop : null,
        locked: Object.values(storage.files).some((f) => f.directory && !f.name && !f.parent),
    };
}

// Saves one bill in the expenses folder as "Dec/EXP-20261226-01.jpg": its
// expense ID, from the bill's date and a number through the day. Makes either
// folder if it's missing.
async function uploadExpense(storage, date, buffer, extension) {
    await refresh(storage); // another phone may have added bills, or the folder
    await sendOwnKeys(storage);
    const { folder: existing, parent, stray } = expensesFolder(storage);
    if (!existing && !parent) throw new Error('No expenses folder is shared with this account.');
    const folder = await childFolder(existing || await parent.mkdir(EXPENSES_FOLDER), monthOf(date), true);
    const prefix = `EXP-${date.replace(/-/g, '')}-`;
    const used = [...photosIn(existing).keys(), ...photosIn(stray).keys()].filter((id) => id.startsWith(prefix))
        .map((id) => parseInt(id.slice(prefix.length), 10));
    const id = prefix + pad(Math.max(0, ...used) + 1);
    const name = `${id}.${extension}`;
    const file = await folder.upload({ name, size: buffer.length }, buffer).complete;
    return { id, name: file.name, folder: pathOf(storage, folder) };
}

const monthOf = (date) => MONTHS[Number(date.split('-')[1]) - 1];

// Bills in this account's private folder that aren't in the shared one: [{ id, file }]
function strayExpenses(storage) {
    const { folder, stray } = expensesFolder(storage);
    if (!folder || !stray) return [];
    const saved = photosIn(folder);
    return [...photosIn(stray)].filter(([id]) => !saved.has(id)).map(([id, { file }]) => ({ id, file }));
}

// Copies those bills to the shared folder under the same names. The originals stay.
async function copyStrayExpenses(storage) {
    await refresh(storage);
    const { folder } = expensesFolder(storage);
    const bills = strayExpenses(storage);
    for (const { id, file } of bills) {
        const month = await childFolder(folder, MONTHS[Number(id.slice(8, 10)) - 1], true);
        const buffer = await file.downloadBuffer();
        await month.upload({ name: file.name, size: buffer.length }, buffer).complete;
    }
    return bills.length;
}

// Every saved bill, oldest first: Map of expense ID -> { file, sheeted }.
const expensePhotos = (storage) => photosIn(expensesFolder(storage).folder);

function photosIn(folder) {
    const found = [];
    ((folder && folder.children) || []).filter((f) => f.directory
        && MONTHS.some((month) => month.toLowerCase() === (f.name || '').trim().toLowerCase()))
        .forEach((monthFolder) => (monthFolder.children || []).forEach((file) => {
            const match = !file.directory && (file.name || '').match(/^(EXP-\d{8}-\d{2,})(-sheeted)?\.(jpg|png|webp)$/);
            if (match) found.push([match[1], { file, sheeted: !!match[2] }]);
        }));
    return new Map(found.sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })));
}

// Renames a bill to "EXP-20261226-01-sheeted.jpg" once it is in the accounts sheet.
async function markSheeted(file) {
    const name = file.name;
    if (/-sheeted\.\w+$/.test(name)) return name;
    try {
        await file.rename(name.replace(/(\.\w+)$/, '-sheeted$1'));
    } catch (err) {
        file.attributes.n = name; // megajs changes the name even when Mega refuses
        file.name = name;
        throw err;
    }
    return file.name;
}

function pathOf(storage, file) {
    const names = [];
    for (let p = file; p && p.name && p !== storage.root; p = p.parent) names.unshift(p.name);
    return names.join('/');
}

// Removes a file for good (used for the previous version of a bill).
async function deleteFile(storage, file) {
    await storage.api.request({ a: 'd', n: file.nodeId });
    detach(storage, file);
}

// A one-line summary of where the page is looking, shown on the page so a
// missing folder or unreadable photos are easy to spot.
async function folderReport(storage, day) {
    await fresh(storage);
    const wanted = IDS_FOLDER.trim().toLowerCase();
    const candidates = Object.values(storage.files)
        .filter((f) => f.directory && (f.name || '').trim().toLowerCase() === wanted);
    const unnamed = Object.values(storage.files).filter((f) => !f.name).length;
    let path = IDS_FOLDER;
    try {
        const ids = idsFolder(storage);
        const shared = !candidates.some((f) => f === ids && (() => {
            for (let p = f.parent; p; p = p.parent) if (p === storage.root) return true;
            return false;
        })());
        const year = await childFolder(ids, String(day.year), false);
        const month = year && await childFolder(year, MONTHS[day.month - 1], false);
        path += year ? `/${year.name}` : ` (no ${day.year} folder)`;
        if (year) path += month ? `/${month.name}` : ` (no ${MONTHS[day.month - 1]} folder)`;
        const files = month ? (month.children || []).filter((f) => !f.directory) : [];
        const unreadable = files.filter((f) => !f.name).length;
        return {
            text: `Mega: ${path}${shared ? ' (shared with this account)' : ''} · ${files.length} file${files.length === 1 ? '' : 's'}`
                + (unreadable ? ` (${unreadable} unreadable)` : '')
                + (candidates.length > 1 ? ` · ${candidates.length} folders named "${IDS_FOLDER}"` : '')
                + (unnamed ? ` · ${unnamed} unreadable items in Mega` : '')
                + (unnamed ? ` · keys ${Object.keys(storage.shareKeys || {}).length}/${storage.keyRecordCount ?? '-'}` : ''),
        };
    } catch (err) {
        return { text: `Mega: ${err.message}` + (unnamed ? ` · ${unnamed} unreadable items` : '') };
    }
}

module.exports = { _shareKeysFromContainer: shareKeysFromContainer, folderReport, _supportSharedFolders: supportSharedFolders, friendlyError, login, resume, sessionData, logout, listUploads, listDayUploads, uploadPhoto, downloadPhoto, removePhoto, filePrefix, reload, billsFolders, BILLS_FOLDER, IDS_FOLDER, EXPENSES_FOLDER, expensesFolder, uploadExpense, strayExpenses, copyStrayExpenses, refresh, sendOwnKeys, expensePhotos, markSheeted, pathOf, deleteFile, binFile };
