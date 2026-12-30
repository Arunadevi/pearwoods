// The secret expenses page: /expenses/<CHECKIN_KEY>.
//
// Staff photograph the day's bills. The page trims and compresses each photo
// in the browser (public/js/expenses.js) and shows a preview; the server then
// saves it in Mega's "expenses" folder (lib/mega.js). The bill's details go in
// the accounts sheet, as whoever is signed in to Zoho (lib/expense-sheet.js):
// typed at upload, or later on /to-sheet, which lists the bills not entered
// yet. A bill's file is renamed "...-sheeted" once it is entered; a Mega account
// without full access to the folder can't do that, so the sheet is checked too. /month shows a month's bills by purpose
// (lib/expense-month.js).
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const bookings = require('./bookings');
const mega = require('./mega');
const booksLogin = require('./books-login');
const expenseSheet = require('./expense-sheet');
const expenseMonth = require('./expense-month');
const { addSignIn, requireSession, getSession } = require('./staff-session');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const EXTENSIONS = { jpeg: 'jpg', png: 'png', webp: 'webp' }; // by what the file really is
const RECENT_MS = 5000; // just reloaded (e.g. at sign-in): no need to ask Mega again
const REMEMBER_SAVES = 200;
const SHEET_CHECK_MS = 10 * 60 * 1000; // reading the whole sheet takes a few seconds

class UserError extends Error {} // a message staff can act on

const today = () => bookings.isoDate(bookings.todayInIndia());

function dateLabel(iso) {
    return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IN', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    });
}

function renderLogin(req, res, error, email, showCode) {
    res.status(error ? 401 : 200).render('pages/expenses', {
        view: 'login', label: dateLabel(today()), error, email: email || '', showCode: !!showCode, base: req.baseUrl,
    });
}

const monthText = (month) => new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const rupees = (amount) => `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;

// Pick up photos added elsewhere, unless we only just looked.
async function freshList(storage) {
    if (Date.now() - (storage.lastReload || 0) > RECENT_MS) await mega.refresh(storage);
    await mega.sendOwnKeys(storage);
}

// One upload at a time, so two phones don't take the same number or both make the folder.
let queue = Promise.resolve();
function oneAtATime(work) {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
}

// If a phone loses its connection after sending a bill, it sends it again with
// the same id. Answer with the first save rather than keeping the bill twice.
const photos = new Map(); // id -> promise of the saved photo
const rows = new Map(); // Mega file -> promise of the sheet row
function once(done, id, work) {
    if (done.has(id)) return done.get(id);
    const doing = oneAtATime(work);
    done.set(id, doing);
    doing.catch(() => done.delete(id)); // failed: let them try again
    if (done.size > REMEMBER_SAVES) done.delete(done.keys().next().value);
    return doing;
}

async function imageExtension(buffer) {
    try {
        return EXTENSIONS[(await sharp(buffer).metadata()).format];
    } catch (err) {
        return undefined; // not an image
    }
}

// Bills that are in the sheet though their files couldn't be marked.
const entered = new Set(); // Mega files

const billDate = (id) => id.replace(/^EXP-(\d{4})(\d{2})(\d{2}).*/, '$1-$2-$3');
const unmarked = (storage) => [...mega.expensePhotos(storage)].filter(([, bill]) => !bill.sheeted)
    .map(([id, { file }]) => ({ id, file, date: billDate(id) }));

// Bills saved in Mega but not entered in the accounts sheet: [{ id, file, date }]
const notInSheet = (storage) => unmarked(storage).filter((bill) => !entered.has(bill.file.nodeId));

// Marks a bill's file as sheeted. False if Mega refuses; that must not stop
// staff, as the bill is in the sheet, and catchUp() tries again later.
async function mark(storage, file) {
    entered.add(file.nodeId);
    try {
        await oneAtATime(() => mega.markSheeted(file));
        storage.cannotMark = false;
        return true;
    } catch (err) {
        console.error('Expense not marked as sheeted:', err.message);
        storage.cannotMark = /EACCESS/.test(err.message);
        return false;
    }
}

// Finds bills that are in the sheet but not marked, and marks them if this
// account can. user: who is signed in to Zoho, or null to skip reading the sheet.
let sheetReadAt = 0;
async function catchUp(storage, user, maxAge) {
    const waiting = notInSheet(storage);
    if (user && waiting.length && Date.now() - sheetReadAt > maxAge) {
        const years = new Map(waiting.map((bill) => [expenseSheet.sheetFor(bill.date), bill.date]));
        years.delete(undefined); // no sheet for that year
        for (const date of years.values()) {
            const rowsById = await expenseMonth.enteredRows(date, user.token);
            waiting.forEach((bill) => { if (rowsById.has(bill.id)) entered.add(bill.file.nodeId); });
        }
        sheetReadAt = Date.now();
    }
    for (const { file } of unmarked(storage).filter((bill) => entered.has(bill.file.nodeId))) {
        if (!await mark(storage, file)) break; // the others would be refused too
    }
}

function expensesRouter() {
    const router = express.Router({ mergeParams: true });
    addSignIn(router, renderLogin);

    router.get('/', async (req, res) => {
        const session = await getSession(req);
        if (!session) return renderLogin(req, res);
        const { storage } = session;
        let place = null;
        let waiting = 0;
        try {
            await freshList(storage);
            const { folder, parent, shared, locked } = mega.expensesFolder(storage);
            place = { path: folder && mega.pathOf(storage, folder), shared, locked, canMake: !!parent, stray: mega.strayExpenses(storage).length };
            await catchUp(storage, booksLogin.signedIn(req), SHEET_CHECK_MS)
                .catch((err) => console.error('Checking the sheet for bills:', err.message));
            waiting = notInSheet(storage).length;
        } catch (err) {
            console.error('Expenses page:', err.stack || err);
        }
        res.render('pages/expenses', {
            view: 'upload', label: dateLabel(today()), place, folderName: mega.EXPENSES_FOLDER,
            email: session.email, base: req.baseUrl,
            today: today(), purposes: expenseSheet.purposes, waiting, cannotMark: !!storage.cannotMark,
            sheetOn: booksLogin.configured(), zohoUser: booksLogin.signedIn(req),
        });
    });

    router.get('/to-sheet', async (req, res) => {
        const session = await getSession(req);
        if (!session || !booksLogin.signedIn(req)) return res.redirect(303, `${req.baseUrl}/`); // sign in there first
        const page = { bills: [], error: null };
        try {
            await freshList(session.storage);
            await catchUp(session.storage, booksLogin.signedIn(req), 0)
                .catch((err) => console.error('Checking the sheet for bills:', err.message));
            page.bills = notInSheet(session.storage);
        } catch (err) {
            console.error('Expenses to enter:', err.stack || err);
            page.error = 'Couldn\'t read the bills in Mega. Reload the page to try again.';
        }
        res.render('pages/expenses-to-sheet', {
            ...page, dateLabel, today: today(), purposes: expenseSheet.purposes, base: req.baseUrl,
        });
    });

    router.get('/month', async (req, res) => {
        const session = await getSession(req);
        const user = booksLogin.signedIn(req);
        if (!session || !user) return res.redirect(303, `${req.baseUrl}/`); // sign in there first
        const months = expenseMonth.monthsUpTo(today());
        const month = months.includes(req.query.month) ? req.query.month : months[0];
        const page = { report: null, error: null, photos: new Map(), photosError: null };
        await Promise.all([
            expenseMonth.loadMonth(month, user.token).then((report) => { page.report = report; }, (err) => {
                console.error('Expenses by month:', err.stack || err);
                page.error = `Couldn't read the accounts sheet: ${err.message}`;
            }),
            freshList(session.storage).then(() => { page.photos = mega.expensePhotos(session.storage); }).catch((err) => {
                console.error('Expense photos:', err.stack || err);
                page.photosError = 'Couldn\'t check Mega for the bills\' photos. Reload the page to try again.';
            }),
        ]);
        res.render('pages/expenses-month', { ...page, month, months, monthText, rupees, base: req.baseUrl });
    });

    router.post('/zoho/logout', booksLogin.signOut);
    router.use(requireSession);
    router.post('/zoho/login', booksLogin.start);

    router.get('/photo/:id', async (req, res) => {
        try {
            const bill = mega.expensePhotos(req.session.storage).get(req.params.id);
            if (!bill) return res.status(404).send('This photo is not in Mega.');
            const { file } = bill;
            res.type(file.name.split('.').pop()).send(await file.downloadBuffer());
        } catch (err) {
            console.error('Expense photo failed:', err.stack || err);
            res.status(500).send('The photo could not be opened. Please try again.');
        }
    });

    // Copies bills saved in this account's private folder to the shared one.
    router.post('/collect', async (req, res) => {
        try {
            await oneAtATime(() => mega.copyStrayExpenses(req.session.storage));
            res.redirect(303, `${req.baseUrl}/`);
        } catch (err) {
            console.error('Copying bills failed:', err.stack || err);
            res.status(500).send('Not every bill could be copied. The originals are safe. Go back and try again.');
        }
    });

    // Checks the typed details and opens the sheet. Done before anything is
    // saved, so a wrong account or tab doesn't leave a bill half done.
    async function prepareRow(req) {
        const details = expenseSheet.readDetails(req.body, today());
        const user = booksLogin.signedIn(req);
        if (!user) throw new UserError('Your Zoho sign-in has ended. Reload the page and sign in to Zoho again.');
        const tab = await expenseSheet.openTab(details.date, user.token).catch((err) => {
            console.error('Expense sheet:', err.message);
            throw new UserError(`Couldn't open the accounts sheet: ${err.message}`);
        });
        return { details, tab };
    }

    // Enters a saved bill in the sheet, then marks its file as sheeted. Safe to
    // repeat: it looks for the bill's row before adding one.
    async function enterInSheet(storage, expenseId, { details, tab }, justSaved) {
        const bill = mega.expensePhotos(storage).get(expenseId);
        if (!bill) throw new UserError('This bill\'s photo is no longer in Mega. Reload the page.');
        // By file, because two accounts with separate folders can use the same expense ID.
        const { nodeId } = bill.file;
        if (bill.sheeted || entered.has(nodeId)) return { photo: bill.file.name, row: null, marked: bill.sheeted };
        const row = await once(rows, nodeId, async () => {
            const found = justSaved ? null : (await expenseMonth.enteredRows(details.date, tab.as)).get(expenseId);
            return found ? { ...found, already: true } : expenseSheet.addRow(nodeId, details, tab, expenseId);
        });
        const marked = await mark(storage, bill.file);
        rows.delete(nodeId); // remembered in "entered", and by the file's name, from here
        return { photo: bill.file.name, row, marked };
    }

    function sendError(res, err) {
        if (err instanceof UserError || err instanceof expenseSheet.DetailsError) {
            return res.status(400).json({ error: err.message });
        }
        console.error('Expense upload failed:', err.stack || err);
        return res.status(500).json({
            error: /EACCESS/.test(err.message)
                ? `This Mega account can only view the "${mega.EXPENSES_FOLDER}" folder, not add to it.`
                : 'Upload failed. Please try again.',
        });
    }

    // Saves the photo in Mega. If details were typed too, also enters them in the sheet.
    router.post('/upload', upload.single('photo'), async (req, res) => {
        const { storage, email } = req.session;
        try {
            if (!/^[\w-]{8,64}$/.test(String(req.body.id || ''))) throw new UserError('Reload the page and try again.');
            const extension = req.file && await imageExtension(req.file.buffer);
            if (!extension) throw new UserError('Please choose a photo (JPG, PNG or WebP).');
            const typed = ['amount', 'purpose', 'billNumber', 'remarks'].some((name) => String(req.body[name] || '').trim());
            const entry = booksLogin.configured() && typed ? await prepareRow(req) : null;
            const { folder, parent } = mega.expensesFolder(storage);
            if (!folder && !parent) throw new UserError(`The "${mega.EXPENSES_FOLDER}" folder isn't shared with this Mega account. Reload the page.`);
            const photo = await once(photos, `${email} ${req.body.id}`, () => mega.uploadExpense(
                storage, entry ? entry.details.date : today(), req.file.buffer, extension));
            if (!entry) return res.json({ photo });
            try {
                const { photo: name, row } = await enterInSheet(storage, photo.id, entry, true);
                res.json({ photo: { ...photo, name }, row, sheeted: true });
            } catch (err) {
                console.error('Expense row failed:', err.stack || err);
                res.json({ photo, sheetError: err.message });
            }
        } catch (err) {
            sendError(res, err);
        }
    });

    // Enters a bill saved earlier in the sheet.
    router.post('/sheet', express.urlencoded({ extended: false }), async (req, res) => {
        const { storage } = req.session;
        try {
            const entry = await prepareRow(req);
            await freshList(storage);
            res.json(await enterInSheet(storage, String(req.body.expenseId || ''), entry, false));
        } catch (err) {
            if (err instanceof UserError || err instanceof expenseSheet.DetailsError) return sendError(res, err);
            console.error('Expense row failed:', err.stack || err);
            res.status(500).json({ error: err.message });
        }
    });

    router.use((err, req, res, next) => { // multer errors such as too-large files
        if (err instanceof multer.MulterError) return res.status(400).json({ error: 'That file is too large.' });
        next(err);
    });

    return router;
}

module.exports = { expensesRouter };
