// The secret expenses page: /expenses/<CHECKIN_KEY>.
//
// Staff photograph the day's bills. The page trims and compresses each photo
// in the browser (public/js/expenses.js) and shows a preview; the server then
// saves it in Mega's "expenses" folder (lib/mega.js) and enters the details
// staff typed in the accounts sheet, as whoever is signed in to Zoho
// (lib/expense-sheet.js).
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const bookings = require('./bookings');
const mega = require('./mega');
const booksLogin = require('./books-login');
const expenseSheet = require('./expense-sheet');
const { addSignIn, requireSession, getSession } = require('./staff-session');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const EXTENSIONS = { jpeg: 'jpg', png: 'png', webp: 'webp' }; // by what the file really is
const RECENT_MS = 5000; // just reloaded (e.g. at sign-in): no need to ask Mega again
const REMEMBER_SAVES = 200;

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
const rows = new Map(); // id -> promise of the sheet row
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

function expensesRouter() {
    const router = express.Router({ mergeParams: true });
    addSignIn(router, renderLogin);

    router.get('/', async (req, res) => {
        const session = await getSession(req);
        if (!session) return renderLogin(req, res);
        const { storage } = session;
        let place = null;
        try {
            if (Date.now() - (storage.lastReload || 0) > RECENT_MS) await mega.reload(storage);
            const { folder, shared } = mega.expensesFolder(storage);
            place = { path: folder && mega.pathOf(storage, folder), shared };
        } catch (err) {
            console.error('Expenses page:', err.stack || err);
        }
        res.render('pages/expenses', {
            view: 'upload', label: dateLabel(today()), place, folderName: mega.EXPENSES_FOLDER,
            email: session.email, base: req.baseUrl,
            today: today(), purposes: expenseSheet.purposes,
            sheetOn: booksLogin.configured(), zohoUser: booksLogin.signedIn(req),
        });
    });

    router.post('/zoho/logout', booksLogin.signOut);
    router.use(requireSession);
    router.post('/zoho/login', booksLogin.start);

    // Saves the photo in Mega, then the bill's details in the accounts sheet.
    // With `saved` set to its expense ID, the
    // photo is already in Mega and only the sheet is left.
    router.post('/upload', upload.single('photo'), async (req, res) => {
        const id = `${req.session.email} ${req.body.id}`;
        const sheetOn = booksLogin.configured();
        try {
            if (!/^[\w-]{8,64}$/.test(String(req.body.id || ''))) throw new UserError('Reload the page and try again.');
            let details = null;
            let tab = null;
            if (sheetOn) {
                details = expenseSheet.readDetails(req.body, today());
                const user = booksLogin.signedIn(req);
                if (!user) throw new UserError('Your Zoho sign-in has ended. Reload the page and sign in to Zoho again.');
                // Before saving anything, so a wrong account or tab doesn't leave a photo without its row.
                tab = await expenseSheet.openTab(details.date, user.token).catch((err) => {
                    console.error('Expense sheet:', err.message);
                    throw new UserError(`Couldn't open the accounts sheet: ${err.message}`);
                });
            }
            let photo = null;
            if (!req.body.saved) {
                const extension = req.file && await imageExtension(req.file.buffer);
                if (!extension) throw new UserError('Please choose a photo (JPG, PNG or WebP).');
                photo = await once(photos, id, () => mega.uploadExpense(
                    req.session.storage, details ? details.date : today(), req.file.buffer, extension));
            }
            if (!sheetOn) return res.json({ photo });
            const expenseId = photo ? photo.id : String(req.body.saved);
            if (!/^EXP-\d{8}-\d{2,}$/.test(expenseId)) throw new UserError('Reload the page and try again.');
            try {
                res.json({ photo, row: await once(rows, id, () => expenseSheet.addRow(id, details, tab, expenseId)) });
            } catch (err) {
                console.error('Expense row failed:', err.stack || err);
                res.json({ photo, sheetError: err.message });
            }
        } catch (err) {
            if (err instanceof UserError || err instanceof expenseSheet.DetailsError) {
                return res.status(400).json({ error: err.message });
            }
            console.error('Expense upload failed:', err.stack || err);
            res.status(500).json({
                error: /EACCESS/.test(err.message)
                    ? `This Mega account can only view the "${mega.EXPENSES_FOLDER}" folder, not add to it.`
                    : 'Upload failed. Please try again.',
            });
        }
    });

    router.use((err, req, res, next) => { // multer errors such as too-large files
        if (err instanceof multer.MulterError) return res.status(400).json({ error: 'That file is too large.' });
        next(err);
    });

    return router;
}

module.exports = { expensesRouter };
