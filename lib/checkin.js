// The secret check-in page: /checkin/<CHECKIN_KEY>.
//
// Staff sign in with the Mega email and password. Once signed in, the page
// lists today's check-ins from the bookings sheet with a photo uploader for
// each guest's ID. Photos are compressed in the browser, then saved to Mega by
// the server. Without CHECKIN_KEY set, the page doesn't exist.
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const bookings = require('./bookings');
const mega = require('./mega');

const COOKIE = 'pw_checkin';
const SESSION_DAYS = 30; // how long a phone stays signed in
const MEMORY_IDLE_MS = 12 * 60 * 60 * 1000; // after this, re-open the session from the cookie
const LOGIN_LIMIT = 5; // failed sign-ins per address per 15 minutes
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const thumbCache = new Map(); // nodeId -> jpeg buffer
const sessions = new Map(); // cookie hash -> { storage, email, lastUsed }
const failedLogins = new Map(); // ip -> [timestamps]

function keyMatches(given) {
    const key = process.env.CHECKIN_KEY;
    if (!key || !given) return false;
    const a = Buffer.from(String(given));
    const b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readCookie(req, name) {
    const match = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`));
    return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

// The cookie holds the Mega session (never the password), encrypted with a
// key derived from CHECKIN_KEY, so it survives website restarts.
function cookieKey() {
    return crypto.createHash('sha256').update(`pearwoods-checkin-session:${process.env.CHECKIN_KEY}`).digest();
}

function sealSession(data) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', cookieKey(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify({ ...data, at: Date.now() })), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function openSession(value) {
    try {
        const raw = Buffer.from(value, 'base64url');
        const decipher = crypto.createDecipheriv('aes-256-gcm', cookieKey(), raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        const data = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
        if (Date.now() - data.at > SESSION_DAYS * 24 * 60 * 60 * 1000) return null;
        return data;
    } catch (err) {
        return null; // tampered, or CHECKIN_KEY changed
    }
}

const cookieId = (value) => crypto.createHash('sha256').update(value).digest('hex');

async function getSession(req) {
    const value = readCookie(req, COOKIE);
    if (!value) return null;
    const id = cookieId(value);
    let session = sessions.get(id);
    if (session && Date.now() - session.lastUsed > MEMORY_IDLE_MS) {
        sessions.delete(id); // re-check with Mega below
        session = null;
    }
    if (!session) {
        const data = openSession(value);
        if (!data) return null;
        try {
            session = { storage: await mega.resume(data), email: data.email };
        } catch (err) {
            console.error('Mega session could not be resumed:', err.message);
            return null;
        }
        sessions.set(id, session);
    }
    session.lastUsed = Date.now();
    return session;
}

function cookieOptions(req) {
    return {
        httpOnly: true, sameSite: 'strict', secure: req.secure, path: req.baseUrl,
        maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    };
}

function tooManyFailures(ip) {
    const recent = (failedLogins.get(ip) || []).filter((t) => Date.now() - t < LOGIN_WINDOW_MS);
    failedLogins.set(ip, recent);
    return recent.length >= LOGIN_LIMIT;
}

async function thumbnail(buffer) {
    return sharp(buffer).rotate().resize(240, 240, { fit: 'cover' }).jpeg({ quality: 70 }).toBuffer();
}

function remember(id, thumb) {
    thumbCache.set(id, thumb);
    if (thumbCache.size > 300) thumbCache.delete(thumbCache.keys().next().value);
}

function dayFromIso(iso) {
    const [year, month, day] = iso.split('-').map(Number);
    return { year, month, day };
}

function dateLabel(iso) {
    return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IN', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    });
}

function renderLogin(req, res, error, email, showCode) {
    const date = bookings.isoDate(bookings.todayInIndia());
    res.status(error ? 401 : 200).render('pages/checkin', {
        view: 'login', label: dateLabel(date), error, email: email || '', showCode: !!showCode, base: req.baseUrl,
    });
}

function checkinRouter() {
    const router = express.Router({ mergeParams: true });

    router.use((req, res, next) => {
        if (!keyMatches(req.params.key)) return res.status(404).send('Not found');
        res.set('X-Robots-Tag', 'noindex, nofollow');
        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');
        next();
    });

    router.post('/login', express.urlencoded({ extended: false }), async (req, res) => {
        const email = String(req.body.email || '').trim();
        const password = String(req.body.password || '');
        const code = String(req.body.code || '').replace(/\s+/g, '');
        if (tooManyFailures(req.ip)) {
            return renderLogin(req, res, 'Too many wrong tries. Please wait 15 minutes.', email);
        }
        if (!email || !password) return renderLogin(req, res, 'Enter the Mega email and password.', email);
        try {
            const storage = await mega.login(email, password, code);
            const value = sealSession(mega.sessionData(storage));
            sessions.set(cookieId(value), { storage, email, lastUsed: Date.now() });
            res.cookie(COOKIE, value, cookieOptions(req));
            res.redirect(303, `${req.baseUrl}/`);
        } catch (err) {
            console.error('Mega sign-in failed:', err && err.stack ? err.stack : err);
            const problem = mega.friendlyError(err);
            failedLogins.get(req.ip).push(Date.now());
            renderLogin(req, res, problem.message, email, problem.needsCode || !!code);
        }
    });

    router.post('/logout', async (req, res) => {
        const value = readCookie(req, COOKIE);
        const session = value && await getSession(req);
        if (session) { sessions.delete(cookieId(value)); mega.logout(session.storage); } // ends it at Mega too
        const { maxAge, ...clear } = cookieOptions(req);
        res.clearCookie(COOKIE, clear);
        res.redirect(303, `${req.baseUrl}/`);
    });

    router.get('/', async (req, res) => {
        const session = await getSession(req);
        if (!session) return renderLogin(req, res);

        let date = bookings.isoDate(bookings.todayInIndia());
        let checkins = [];
        let error = null;
        try {
            ({ date, checkins } = await bookings.todaysCheckins());
            const day = dayFromIso(date);
            await Promise.all(checkins.map(async (c) => {
                try {
                    c.uploads = await mega.listUploads(session.storage, day, c.roomKey, c.name);
                } catch (err) {
                    c.uploads = [];
                    c.uploadsError = /Couldn't find/.test(err.message) ? err.message : 'Couldn\'t check Mega for earlier uploads.';
                    console.error('Mega list failed:', err.message);
                }
            }));
        } catch (err) {
            console.error('Check-in page:', err.message);
            error = err.message;
        }
        let megaReport = null;
        try {
            megaReport = (await mega.folderReport(session.storage, dayFromIso(date))).text;
        } catch (err) {
            megaReport = `Mega: ${err.message}`;
        }
        res.render('pages/checkin', {
            view: 'bookings', megaReport, date, label: dateLabel(date), checkins, error, email: session.email, base: req.baseUrl,
        });
    });

    // Everything below needs a signed-in session.
    router.use(async (req, res, next) => {
        req.session = await getSession(req);
        if (!req.session) return res.status(401).json({ error: 'Signed out. Reload the page and sign in again.' });
        next();
    });

    router.post('/upload', upload.single('photo'), async (req, res) => {
        try {
            const { room, guest, date } = req.body;
            const extension = req.file && EXTENSIONS[req.file.mimetype];
            if (!extension) return res.status(400).json({ error: 'Please choose a photo (JPG, PNG or WebP).' });
            if (!/^\d+(-\d+)*$/.test(room || '') || !guest || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
                return res.status(400).json({ error: 'Missing guest details. Reload the page and try again.' });
            }
            // Only allow uploads for a guest who checks in today.
            const today = await bookings.todaysCheckins();
            const known = today.date === date
                && today.checkins.some((c) => c.name === guest && c.roomKey === room);
            if (!known) return res.status(400).json({ error: 'This guest is not in today\'s check-ins. Reload the page.' });

            const thumb = await thumbnail(req.file.buffer); // also checks it really is an image
            const saved = await mega.uploadPhoto(req.session.storage, dayFromIso(date), room, guest, req.file.buffer, extension);
            remember(saved.id, thumb);
            res.json({
                id: saved.id,
                name: saved.name,
                thumb: `${req.baseUrl}/thumb/${encodeURIComponent(saved.id)}`,
                thumbData: `data:image/jpeg;base64,${thumb.toString('base64')}`,
            });
        } catch (err) {
            console.error('Check-in upload failed:', err.message);
            const reason = /Couldn't find/.test(err.message) ? err.message
                : /EACCESS/.test(err.message) ? 'This Mega account can only view the "pearwoods IDs" folder, not add to it.'
                    : 'Upload failed. Please try again.';
            res.status(500).json({ error: reason });
        }
    });

    router.get('/thumb/:id', async (req, res) => {
        try {
            let thumb = thumbCache.get(req.params.id);
            if (!thumb) {
                const original = await mega.downloadPhoto(req.session.storage, req.params.id);
                if (!original) return res.status(404).send('Not found');
                thumb = await thumbnail(original);
                remember(req.params.id, thumb);
            }
            res.type('jpeg').send(thumb);
        } catch (err) {
            console.error('Thumbnail failed:', err.message);
            res.status(500).send('Thumbnail failed');
        }
    });

    router.post('/remove', express.json(), async (req, res) => {
        try {
            const id = String((req.body && req.body.id) || '');
            const removed = id && await mega.removePhoto(req.session.storage, id);
            if (!removed) return res.status(404).json({ error: 'That photo is no longer in Mega. Reload the page.' });
            thumbCache.delete(id);
            res.json(removed);
        } catch (err) {
            console.error('Check-in remove failed:', err.message);
            const reason = /EACCESS/.test(err.message) ? 'This Mega account isn\'t allowed to remove photos from "pearwoods IDs".'
                : 'Couldn\'t remove the photo. Please try again.';
            res.status(500).json({ error: reason });
        }
    });

    router.use((err, req, res, next) => { // multer errors such as too-large files
        if (err instanceof multer.MulterError) return res.status(400).json({ error: 'That file is too large.' });
        next(err);
    });

    return router;
}

module.exports = { checkinRouter };
