// The secret check-in page: /checkin/<CHECKIN_KEY>.
//
// Staff sign in with the Mega email and password. Once signed in, the page
// lists today's check-ins from the bookings sheet with a photo uploader for
// each guest's ID. Photos are compressed in the browser, then saved to Mega by
// the server. Without CHECKIN_KEY set, the page doesn't exist.
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const bookings = require('./bookings');
const mega = require('./mega');
const { ALL_ROOMS } = require('./axis/calendar');
const { addSignIn, requireSession, getSession } = require('./staff-session');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const thumbCache = new Map(); // nodeId -> jpeg buffer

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

    addSignIn(router, renderLogin);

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
        // Photos saved today that belong to no sheet guest: walk-ins added on this page.
        let walkins = [];
        try {
            const day = dayFromIso(date);
            const claimed = new Set(checkins.flatMap((c) => (c.uploads || []).map((u) => u.id)));
            const byGuest = new Map();
            (await mega.listDayUploads(session.storage, day)).filter((u) => !claimed.has(u.id)).forEach((u) => {
                const key = `${u.roomKey}|${u.letters.toLowerCase()}`;
                if (!byGuest.has(key)) {
                    byGuest.set(key, {
                        name: u.letters, rooms: u.roomKey.split('-'), roomKey: u.roomKey, source: 'Walk-in', walkin: true, uploads: [],
                    });
                }
                byGuest.get(key).uploads.push({ id: u.id, name: u.name });
            });
            walkins = [...byGuest.values()];
        } catch (err) {
            console.error('Mega walk-in list failed:', err.message);
        }
        let megaReport = null;
        try {
            megaReport = (await mega.folderReport(session.storage, dayFromIso(date))).text;
        } catch (err) {
            megaReport = `Mega: ${err.message}`;
        }
        res.render('pages/checkin', {
            view: 'bookings', megaReport, walkins, rooms: ALL_ROOMS.slice().sort((a, b) => a - b),
            walkinExample: `${mega.filePrefix(dayFromIso(date), '13', 'Kris')}.jpg`, date, label: dateLabel(date), checkins, error, email: session.email, base: req.baseUrl,
        });
    });

    // Everything below needs a signed-in session.
    router.use(requireSession);

    router.post('/upload', upload.single('photo'), async (req, res) => {
        try {
            const { room, guest, date } = req.body;
            const extension = req.file && EXTENSIONS[req.file.mimetype];
            if (!extension) return res.status(400).json({ error: 'Please choose a photo (JPG, PNG or WebP).' });
            if (!/^\d+(-\d+)*$/.test(room || '') || !guest || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
                return res.status(400).json({ error: 'Missing guest details. Reload the page and try again.' });
            }
            if (req.body.walkin === '1') {
                // A walk-in added on the page: any of our rooms, today only.
                const rooms = room.split('-');
                const ok = date === bookings.isoDate(bookings.todayInIndia())
                    && rooms.every((r) => ALL_ROOMS.includes(r)) && new Set(rooms).size === rooms.length
                    && /[A-Za-z]/.test(guest) && guest.length <= 60;
                if (!ok) return res.status(400).json({ error: 'Enter the guest\'s name (in English letters) and pick their room.' });
            } else {
                // Only allow uploads for a guest who checks in today.
                const today = await bookings.todaysCheckins();
                const known = today.date === date
                    && today.checkins.some((c) => c.name === guest && c.roomKey === room);
                if (!known) return res.status(400).json({ error: 'This guest is not in today\'s check-ins. Reload the page.' });
            }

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
