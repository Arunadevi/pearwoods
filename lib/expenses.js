// The secret expenses page: /expenses/<CHECKIN_KEY>.
//
// Staff photograph the day's bills. The page trims and compresses each photo
// in the browser (public/js/expenses.js) and shows a preview; the server then
// saves it in Mega's "expenses" folder (lib/mega.js).
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const bookings = require('./bookings');
const mega = require('./mega');
const { addSignIn, requireSession, getSession } = require('./staff-session');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const EXTENSIONS = { jpeg: 'jpg', png: 'png', webp: 'webp' }; // by what the file really is
const RECENT_MS = 5000; // just reloaded (e.g. at sign-in): no need to ask Mega again
const REMEMBER_SAVES = 200;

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
const saves = new Map(); // id -> promise of the saved file
function saveOnce(id, work) {
    if (saves.has(id)) return saves.get(id);
    const saving = oneAtATime(work);
    saves.set(id, saving);
    saving.catch(() => saves.delete(id)); // failed: let them try again
    if (saves.size > REMEMBER_SAVES) saves.delete(saves.keys().next().value);
    return saving;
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
        });
    });

    router.post('/upload', requireSession, upload.single('photo'), async (req, res) => {
        try {
            const extension = req.file && await imageExtension(req.file.buffer);
            const id = String(req.body.id || '');
            if (!extension) return res.status(400).json({ error: 'Please choose a photo (JPG, PNG or WebP).' });
            if (!/^[\w-]{8,64}$/.test(id)) return res.status(400).json({ error: 'Reload the page and try again.' });
            res.json(await saveOnce(`${req.session.email} ${id}`,
                () => mega.uploadExpense(req.session.storage, today(), req.file.buffer, extension)));
        } catch (err) {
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
