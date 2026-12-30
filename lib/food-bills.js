// Food bills, saved in the Mega "foodbill" folder until checkout.
//
// Each bill is one small file named after the stay, "2026-12-24-room13-Kris.json",
// with its latest PDF beside it. Mega can't change a file in place, so a save
// uploads the new version, then deletes the old one; if both are there, the
// higher "rev" counts. Closing a bill removes its files.
//
// Bills still in an older folder (see billsFolders in lib/mega.js) are shown
// too, and move to the right one the next time they are saved.
const mega = require('./mega');
const { addDays } = require('./stays');

const REMEMBERED_SAVES = 20;
const BILL_FILE = /^(\d{4}-\d{2}-\d{2}-room.+?)(-closed)?\.json$/; // closed bills used to be kept as "-closed"; they show as open

const contents = new Map(); // Mega file id -> bill (a file never changes under the same id)
let queue = Promise.resolve();

// Runs saves one after the other, so two phones can't overwrite each other.
function oneAtATime(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
}

function newId(stay) {
    const letters = stay.name.replace(/[^A-Za-z ]/g, '').trim().replace(/ +/g, '-').slice(0, 24).replace(/-$/, '');
    return `${stay.from}-room${stay.rooms.join('-')}-${letters || 'Guest'}`;
}

function billFiles(storage) {
    const { folder, older } = mega.billsFolders(storage);
    const files = [folder, ...older].filter(Boolean).flatMap((f) => f.children || []).filter((f) => !f.directory);
    return { folder, files };
}

async function readBill(file) {
    if (!contents.has(file.nodeId)) {
        const bill = JSON.parse((await file.downloadBuffer()).toString());
        if (!Array.isArray(bill.lines) || !bill.id) throw new Error('not a food bill');
        contents.set(file.nodeId, bill);
        if (contents.size > 500) contents.delete(contents.keys().next().value);
    }
    return structuredClone(contents.get(file.nodeId));
}

// Every saved bill. `unreadable` lists files that
// should be bills but couldn't be opened.
async function loadBills(storage) {
    const { folder, files } = billFiles(storage);
    const unreadable = files.filter((f) => !f.name).map(() => 'a file without a name');
    const found = files.map((file) => ({ file, match: BILL_FILE.exec(file.name || '') })).filter((f) => f.match);
    const bills = new Map();
    await Promise.all(found.map(async ({ file }) => {
        try {
            const bill = await readBill(file);
            const seen = bills.get(bill.id);
            if (!seen || bill.rev > seen.rev) bills.set(bill.id, bill);
        } catch (err) {
            console.error(`Food bill ${file.name} could not be read:`, err.message);
            unreadable.push(file.name);
        }
    }));
    return {
        bills: [...bills.values()],
        unreadable,
        takenIds: new Set(found.map((f) => f.match[1])),
        where: folder ? mega.pathOf(storage, folder) : null,
    };
}

// The bill for a stay in the sheet. The sheet may have changed since the bill
// was started (another room, extra nights), so go by guest and dates.
function findBill(bills, stay) {
    const candidates = bills.filter((b) => b.name.toLowerCase() === stay.name.toLowerCase()
        && b.from <= stay.checkOut && stay.from <= b.checkOut
        && (b.source === stay.source || b.rooms.some((r) => stay.rooms.includes(r))));
    return candidates.find((b) => b.rooms.some((r) => stay.rooms.includes(r))) || candidates[0] || null;
}

// One card per stay, then bills whose guest is no longer in the sheet.
function makeCards(stays, loaded, today) {
    const left = [...loaded.bills];
    const cards = stays.map((stay) => {
        const bill = findBill(left, stay);
        if (bill) left.splice(left.indexOf(bill), 1);
        let id = bill ? bill.id : newId(stay);
        if (!bill) for (let n = 2; loaded.takenIds.has(id); n++) id = `${newId(stay)}-${n}`;
        return {
            ...(bill || { id, rev: 0, lines: [] }), ...stay, status: stay.checkOut <= today ? 'leaving' : 'staying',
        };
    });
    left.filter((b) => b.lines.length).forEach((b) => cards.push({ ...b, status: 'gone' }));
    return cards;
}

// The days items can be added to: check-in day up to today or checkout day.
function billDays(card, today) {
    const last = card.checkOut < today ? card.checkOut : today;
    const days = [];
    for (let day = card.from; day <= last; day = addDays(day, 1)) days.push(day);
    return days;
}

// Adds `delta` of an item to a day (or takes away, when negative). The price
// is kept on the bill, so later menu changes don't alter what was ordered.
function changeItem(bill, date, name, delta, menuPrice) {
    if (delta > 0) {
        const line = bill.lines.find((l) => l.date === date && l.name === name && l.price === menuPrice);
        if (line) line.qty += delta;
        else bill.lines.push({ date, name, price: menuPrice, qty: delta });
        return;
    }
    let remove = -delta;
    for (let i = bill.lines.length - 1; i >= 0 && remove > 0; i--) {
        const line = bill.lines[i];
        if (line.date !== date || line.name !== name) continue;
        const taken = Math.min(line.qty, remove);
        line.qty -= taken;
        remove -= taken;
        if (!line.qty) bill.lines.splice(i, 1);
    }
}

async function removeOld(storage, files) {
    for (const file of files) {
        try {
            await mega.deleteFile(storage, file);
        } catch (err) { // e.g. a shared folder without delete rights; the newest version still counts
            console.error(`Old version ${file.name} not removed:`, err.message);
        }
    }
}

const upload = (folder, name, buffer) => folder.upload({ name, size: buffer.length }, buffer).complete;

async function saveBill(storage, card, opId) {
    const { status, ...bill } = card;
    bill.rev += 1;
    bill.updatedAt = new Date().toISOString();
    bill.key = bill.key || bill.updatedAt; // tells this bill from a later one for the same stay
    bill.saves = [...(bill.saves || []), opId].filter(Boolean).slice(-REMEMBERED_SAVES);
    const { folder, files } = billFiles(storage);
    const old = files.filter((f) => (BILL_FILE.exec(f.name || '') || [])[1] === bill.id);
    const file = await upload(folder, `${bill.id}.json`, Buffer.from(JSON.stringify(bill, null, 1)));
    contents.set(file.nodeId, structuredClone(bill));
    await removeOld(storage, old.filter((f) => f.nodeId !== file.nodeId));
    return { ...bill, status };
}

const pdfNames = (bill) => [`${bill.id}.pdf`, `${bill.id}-GST.pdf`];

// Removes a bill and its PDF from Mega. The bill goes last, so if Mega stops
// halfway it is still listed and can be closed again. Returns the guest's card
// with an empty bill, or null if the guest is no longer in the sheet.
async function deleteBill(storage, card) {
    const { files } = billFiles(storage);
    const own = [
        ...files.filter((f) => pdfNames(card).includes(f.name)),
        ...files.filter((f) => (BILL_FILE.exec(f.name || '') || [])[1] === card.id),
    ];
    for (const file of own) await mega.binFile(storage, file);
    if (card.status === 'gone') return null;
    const { name, source, rooms, from, checkOut, status } = card;
    return { id: newId(card), rev: 0, lines: [], name, source, rooms, from, checkOut, status };
}

// Keeps only the latest PDF of a bill.
async function savePdf(storage, bill, buffer) {
    const { folder, files } = billFiles(storage);
    const names = pdfNames(bill);
    const old = files.filter((f) => names.includes(f.name));
    const name = names[bill.prepared.gst ? 1 : 0];
    const file = await upload(folder, name, buffer);
    await removeOld(storage, old.filter((f) => f.nodeId !== file.nodeId));
    return name;
}

module.exports = { oneAtATime, loadBills, makeCards, billDays, changeItem, saveBill, deleteBill, savePdf };
