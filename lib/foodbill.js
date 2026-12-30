// The secret food bill page: /foodbill/<CHECKIN_KEY>.
//
// For each occupied room, staff add items from the menu (data/dinner-menu.json)
// day by day. Bills are saved in Mega (lib/food-bills.js). "Prepare bill"
// makes the PDF, with or without GST (data/gst.json), which staff share to
// WhatsApp or any other app from their phone or computer. GST bills
// are also entered in Zoho Books, if set up (lib/books.js), and every closed
// bill in the accounts sheet (lib/sales-sheet.js).
const express = require('express');
const bookings = require('./bookings');
const mega = require('./mega');
const books = require('./books');
const booksLogin = require('./books-login');
const salesSheet = require('./sales-sheet');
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

const NO_FOLDER = `This Mega account can't see the "${mega.BILLS_FOLDER}" folder, so bills can't be saved. `
    + `Ask the owner of "${mega.IDS_FOLDER}" to share "${mega.BILLS_FOLDER}" with this account in Mega with full access, then reload this page.`;

const today = () => bookings.isoDate(bookings.todayInIndia());

const helpers = { byDate, rupees, dateText, billTotals, gst };

const cardData = (card) => ({
    askPaidBy: !!card.books || booksLogin.configured(), card, days: store.billDays(card, today()), today: today(), link: card.prepared ? `/bill/${card.prepared.token}.pdf` : null, ...helpers,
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
                if (finish === store.saveBill && !loaded.where) throw new UserError(NO_FOLDER);
                const opId = String(body.save || '').slice(0, 40);
                if (opId && (found.saves || []).includes(opId)) return found; // a repeat of a save that went through
                await change(found, body, storage, req);
                return finish(storage, found, opId);
            });
            if (!card) return res.json({ html: '' });
            req.app.render('partials/food-bill-card', cardData(card), (err, html) => {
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

// Entries are made as the person signed in to Zoho, or with the site's own key if that sign-in isn't set up.
function booksUser(req) {
    if (!booksLogin.configured()) return bookings.accessToken;
    const user = booksLogin.signedIn(req);
    if (!user) throw new UserError('Sign in to Zoho at the top of this page first.');
    return user.token;
}

async function prepare(card, body, storage, req) {
    if (!card.lines.length) throw new UserError('Add some items first.');
    const bill = {
        name: card.name, rooms: card.rooms, from: card.from, checkOut: card.checkOut,
        issued: today(), gst: body.gst ? gst : null, lines: card.lines,
    };
    let { total } = billTotals(bill.lines, bill.gst);
    if (books.enabled() && body.gst) {
        card.books = await inBooks(books.saveDraft(booksUser(req), card, gst, bill.issued, total));
        bill.number = card.books.number;
        bill.roundOff = Math.round((card.books.total - total) * 100) / 100;
        total = card.books.total;
    } else if (card.books) {
        await inBooks(books.removeDraft(booksUser(req), card));
        delete card.books;
    }
    card.prepared = { gst: !!body.gst, total, token: sealBill(bill) };
    card.prepared.pdf = await store.savePdf(storage, card, await billPdf(bill));
}

// The sale goes into Zoho Books (GST bills) and the accounts sheet before the
// bill is deleted from Mega. If one of them fails the bill stays, and closing
// it again picks up where it stopped.
async function settle(card, body, storage, req) {
    if (!card.lines.length) throw new UserError('There is nothing on this bill to close.');
    if (card.books && !card.prepared) throw new UserError('Items changed since the GST bill was prepared. Prepare the bill again, then close it.');
    const toSheet = booksLogin.configured();
    if (!card.books && !toSheet) return;
    if (!Object.hasOwn(books.PAID_BY, body.paidBy)) throw new UserError('Choose how the guest paid.');
    const as = booksUser(req);
    const inSheet = (work) => work.catch((err) => {
        console.error('Sales sheet:', err.stack || err);
        throw new UserError(`The sale couldn't be entered in the sales sheet, so the bill is still open. ${err.message}`);
    });
    const tab = toSheet && await inSheet(salesSheet.openTab(today(), as));
    if (card.books) await inBooks(books.recordPaid(as, card, body.paidBy, today()));
    if (tab) {
        await inSheet(salesSheet.addSale(tab, {
            ref: `${card.id} ${card.key || card.updatedAt}`, name: card.name, source: card.source, paidBy: body.paidBy,
            amount: card.prepared ? card.prepared.total : billTotals(card.lines, null).total,
            invoice: card.books && card.books.number,
        }));
    }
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
            cards: cards.map((card) => cardData(card)), error, sheetError, where, noFolder: where ? null : NO_FOLDER, unreadable,
            menu, email: session.email, base: req.baseUrl,
            zohoLogin: booksLogin.configured(), zohoUser: booksLogin.signedIn(req),
        });
    });

    // Everything below needs a signed-in session.
    router.post('/zoho/logout', booksLogin.signOut);
    router.use(requireSession, express.json());
    router.post('/zoho/login', booksLogin.start);
    router.post('/items', changesBill(changeItems));
    router.post('/prepare', changesBill(prepare));
    router.post('/close', changesBill(settle, store.deleteBill));
    return router;
}

// The PDF: /bill/<token>.pdf (no sign-in, and links sent to guests earlier keep working; see lib/bill-link.js).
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
