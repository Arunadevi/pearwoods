// The secret check-in page: /checkin/<CHECKIN_KEY>.
//
// Lists today's check-ins from the bookings sheet, and lets staff upload a
// photo of each guest's ID. Photos are compressed in the browser, then saved
// to Mega by the server. Without CHECKIN_KEY set, the page doesn't exist.
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const bookings = require('./bookings');
const mega = require('./mega');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const thumbCache = new Map(); // nodeId -> jpeg buffer

function keyMatches(given) {
    const key = process.env.CHECKIN_KEY;
    if (!key || !given) return false;
    const a = Buffer.from(String(given));
    const b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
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

function checkinRouter() {
    const router = express.Router({ mergeParams: true });

    router.use((req, res, next) => {
        if (!keyMatches(req.params.key)) return res.status(404).send('Not found');
        res.set('X-Robots-Tag', 'noindex, nofollow');
        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');
        next();
    });

    router.get('/', async (req, res) => {
        let date = bookings.isoDate(bookings.todayInIndia());
        let checkins = [];
        let error = null;
        try {
            ({ date, checkins } = await bookings.todaysCheckins());
            const day = dayFromIso(date);
            await Promise.all(checkins.map(async (c) => {
                try {
                    c.uploads = await mega.listUploads(day, c.rooms[0], c.name);
                } catch (err) {
                    c.uploads = [];
                    c.uploadsError = true;
                    console.error('Mega list failed:', err.message);
                }
            }));
        } catch (err) {
            console.error('Check-in page:', err.message);
            error = err.message;
        }
        const label = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', {
            weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
        });
        res.render('pages/checkin', { date, label, checkins, error, base: req.baseUrl });
    });

    router.post('/upload', upload.single('photo'), async (req, res) => {
        try {
            const { room, guest, date } = req.body;
            const extension = req.file && EXTENSIONS[req.file.mimetype];
            if (!extension) return res.status(400).json({ error: 'Please choose a photo (JPG, PNG or WebP).' });
            if (!/^\d+$/.test(room || '') || !guest || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
                return res.status(400).json({ error: 'Missing guest details. Reload the page and try again.' });
            }
            // Only allow uploads for a guest who checks in today.
            const today = await bookings.todaysCheckins();
            const known = today.date === date
                && today.checkins.some((c) => c.name === guest && c.rooms[0] === room);
            if (!known) return res.status(400).json({ error: 'This guest is not in today\'s check-ins. Reload the page.' });

            const thumb = await thumbnail(req.file.buffer); // also checks it really is an image
            const saved = await mega.uploadPhoto(dayFromIso(date), room, guest, req.file.buffer, extension);
            remember(saved.id, thumb);
            res.json({
                name: saved.name,
                thumb: `${req.baseUrl}/thumb/${encodeURIComponent(saved.id)}`,
                thumbData: `data:image/jpeg;base64,${thumb.toString('base64')}`,
            });
        } catch (err) {
            console.error('Check-in upload failed:', err.message);
            res.status(500).json({ error: 'Upload failed. Please try again.' });
        }
    });

    router.get('/thumb/:id', async (req, res) => {
        try {
            let thumb = thumbCache.get(req.params.id);
            if (!thumb) {
                const original = await mega.downloadPhoto(req.params.id);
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

    router.use((err, req, res, next) => { // multer errors such as too-large files
        if (err instanceof multer.MulterError) return res.status(400).json({ error: 'That file is too large.' });
        next(err);
    });

    return router;
}

module.exports = { checkinRouter };
