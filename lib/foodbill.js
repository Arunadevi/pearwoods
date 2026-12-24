// The secret food bill page: /foodbill/<CHECKIN_KEY>.
//
// For each occupied room, staff add items from the menu (data/dinner-menu.json)
// day by day. Bills are saved in Mega (lib/food-bills.js). "Prepare bill"
// makes the PDF, with or without GST (data/gst.json), and "Send bill" opens
// WhatsApp at the guest's number with the total and a link to the PDF. GST bills
// are also entered in Zoho Books, if set up (lib/books.js).
const express = require('express');
const bookings = require('./bookings');
const mega = require('./mega');
const books = require('./books');
const menu = require('../data/dinner-menu.json');
const gst = require('../data/gst.json');
const store = require('./food-bills');
const { currentStays } = require('./stays');
const { sealBill, openBill } = require('./bill-link');
const { billPdf, billTotals, byDate, rupees, dateText } = require('./bill-pdf');
const { addSignIn, requireSession, getSession } = require('./staff-session');

const RECENT_MS = 5000; // just reloaded (e.g. at sign-in): no need to ask Mega again
const MAX_QTY = 99;
const prices = new Map(menu.sections.flatMap((s) => s.items.map((i) => [i.name, i.price])));

class UserError extends Error {} // a message staff can act on

const today = () => bookings.isoDate(bookings.todayInIndia());

const helpers = { byDate, rupees, dateText, billTotals, gst };

function sendDetails(req, card) {
    if (!card.prepared) return null;
    const link = `${req.protocol}://${req.get('host')}/bill/${card.prepared.token}.pdf`;
    const rooms = `room${card.rooms.length > 1 ? 's' : ''} ${card.rooms.join(', ')}`;
    return {
        link,
        text: `Hello ${card.name}, here is your food bill from Pearwoods for ${rooms}.\n`
            + `Total: ${rupees(card.prepared.total)}${card.prepared.gst ? ' (including GST)' : ''}\n`
            + `Bill: ${link}\n`
            + 'Thank you for staying with us!',
    };
}

const cardData = (req, card) => ({
    card, days: store.billDays(card, today()), today: today(), send: sendDetails(req, card), ...helpers,
});

async function loadCards(storage) {
    const [stays, loaded] = await Promise.all([
        currentStays().then((list) => ({ list }), (err) => {
            console.error('Food bills, bookings sheet:', err.message);
            return { list: [], error: err.message };
        }),
        store.loadBills(storage),
    ]);
    return { cards: store.makeCards(stays.list, loaded, today()), sheetError: stays.error, loaded };
}

function renderLogin(req, res, error, email, showCode) {
    res.status(error ? 401 : 200).render('pages/foodbill', {
        view: 'login', label: dateText(today(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
        error, email: email || '', showCode: !!showCode, base: req.baseUrl,
    });
}

// A route that changes one bill, saves it (or, for close, deletes it) and
// answers with its card redrawn, or no card if nothing is left to show.
function changesBill(change, finish = store.saveBill) {
    return async (req, res) => {
        try {
            const body = req.body || {};
            const { storage } = req.session;
            const card = await store.oneAtATime(async () => {
                await mega.reload(storage); // another phone may have saved since
                const { cards, loaded, sheetError } = await loadCards(storage);
                const found = cards.find((c) => c.id === body.bill);
                if (!found) {
                    throw new UserError(sheetError ? `Couldn't read the bookings sheet: ${sheetError}`
                        : 'This bill has changed or moved. Reload the page and try again.');
                }
                if (loaded.unreadable.some((name) => name.startsWith(found.id))) {
                    throw new UserError('The saved bill could not be opened in Mega, so nothing was changed. Reload the page and try again.');
                }
                const opId = String(body.save || '').slice(0, 40);
                if (opId && (found.saves || []).includes(opId)) return found; // a repeat of a save that went through
                await change(found, body, storage);
                return finish(storage, found, opId);
            });
            if (!card) return res.json({ html: '' });
            req.app.render('partials/food-bill-card', cardData(req, card), (err, html) => {
                if (err) throw err;
                res.json({ html });
            });
        } catch (err) {
            if (!(err instanceof UserError)) console.error('Food bill change failed:', err.stack || err);
            const reason = err instanceof UserError ? err.message
                : /EACCESS/.test(err.message) ? 'This Mega account can only view the food bill folder, not add to it.'
                    : 'Couldn\'t save to Mega. Please try again.';
            res.status(err instanceof UserError ? 400 : 500).json({ error: reason });
        }
    };
}

// body.changes = [{ date, name, delta }]
function changeItems(card, body) {
    const days = store.billDays(card, today());
    const changes = Array.isArray(body.changes) ? body.changes : [];
    if (!changes.length) throw new UserError('No items were changed.');
    changes.forEach(({ date, name, delta }) => {
        if (!days.includes(date) || !Number.isInteger(delta) || !delta || Math.abs(delta) > MAX_QTY) {
            throw new UserError('Those items don\'t fit this stay. Reload the page and try again.');
        }
        if (delta > 0 && !prices.has(name)) throw new UserError(`"${name}" is no longer on the menu. Reload the page.`);
        store.changeItem(card, date, name, delta, prices.get(name));
    });
    delete card.prepared; // the PDF no longer matches
}

// Staff see Zoho Books' own reason when it refuses something.
const inBooks = (work) => work.catch((err) => { throw new UserError(err.message); });

async function prepare(card, body, storage) {
    if (!card.lines.length) throw new UserError('Add some items first.');
    const bill = {
        name: card.name, rooms: card.rooms, from: card.from, checkOut: card.checkOut,
        issued: today(), gst: body.gst ? gst : null, lines: card.lines,
    };
    let { total } = billTotals(bill.lines, bill.gst);
    if (books.enabled() && body.gst) {
        card.books = await inBooks(books.saveDraft(card, gst, bill.issued, total));
        bill.number = card.books.number;
        bill.roundOff = Math.round((card.books.total - total) * 100) / 100;
        total = card.books.total;
    } else if (card.books) {
        await inBooks(books.removeDraft(card));
        delete card.books;
    }
    card.prepared = { gst: !!body.gst, total, token: sealBill(bill) };
    card.prepared.pdf = await store.savePdf(storage, card, await billPdf(bill));
}

function setPhone(card, body) {
    const phone = String(body.phone || '').trim();
    if (!/^\+?\d{8,15}$/.test(phone)) throw new UserError('That phone number doesn\'t look right.');
    card.phone = phone;
}

// The sale goes into Zoho Books before the bill is deleted from Mega.
async function settle(card, body) {
    if (!card.lines.length) throw new UserError('There is nothing on this bill to close.');
    if (!card.books) return;
    if (!card.prepared) throw new UserError('Items changed since the GST bill was prepared. Prepare the bill again, then close it.');
    if (!Object.hasOwn(books.PAID_BY, body.paidBy)) throw new UserError('Choose how the guest paid.');
    await inBooks(books.recordPaid(card, body.paidBy, today()));
}

function foodbillRouter() {
    const router = express.Router({ mergeParams: true });
    addSignIn(router, renderLogin);

    router.get('/', async (req, res) => {
        const session = await getSession(req);
        if (!session) return renderLogin(req, res);
        const { storage } = session;
        let cards = [];
        let error = null;
        let sheetError = null;
        let where = null;
        let unreadable = [];
        try {
            await store.oneAtATime(async () => {
                if (Date.now() - (storage.lastReload || 0) > RECENT_MS) await mega.reload(storage);
                const result = await loadCards(storage);
                ({ cards, sheetError } = result);
                ({ where, unreadable } = result.loaded);
            });
        } catch (err) {
            console.error('Food bill page:', err.stack || err);
            error = 'Couldn\'t read the food bills in Mega. Reload the page to try again.';
        }
        res.render('pages/foodbill', {
            view: 'bills', label: dateText(today(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
            cards: cards.map((card) => cardData(req, card)), error, sheetError, where, unreadable,
            menu, email: session.email, base: req.baseUrl,
        });
    });

    // Everything below needs a signed-in session.
    router.use(requireSession, express.json());
    router.post('/items', changesBill(changeItems));
    router.post('/prepare', changesBill(prepare));
    router.post('/phone', changesBill(setPhone));
    router.post('/close', changesBill(settle, store.deleteBill));
    return router;
}

// The link guests get: /bill/<token>.pdf (no sign-in; see lib/bill-link.js).
async function guestBill(req, res) {
    const bill = openBill(req.params.token);
    if (!bill) return res.status(404).send('This bill link is not valid.');
    try {
        const pdf = await billPdf(bill);
        res.set('X-Robots-Tag', 'noindex, nofollow');
        res.set('Cache-Control', 'private, no-store');
        res.set('Content-Disposition', 'inline; filename="Pearwoods-food-bill.pdf"');
        res.type('pdf').send(pdf);
    } catch (err) {
        console.error('Guest bill failed:', err.stack || err);
        res.status(500).send('The bill could not be opened. Please try again.');
    }
}

module.exports = { foodbillRouter, guestBill };
