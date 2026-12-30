// The secret Axis bookings page: /bookings/<CHECKIN_KEY>.
//
// Does the work of the "Enter Axis bookings in room calendar" task: reads the
// unread AxisRooms mails in Zoho Mail, works out the changes to the room
// calendar (lib/axis/plan.js), shows them, and writes them to the Zoho Sheet
// when staff tap Apply. Uses the Zoho keys saved in Render. Without
// CHECKIN_KEY set, the page doesn't exist.
const crypto = require('crypto');
const express = require('express');
const run = require('./axis/run');
const { newYearSheets } = require('./new-year-sheets');

function keyMatches(given) {
    const key = process.env.CHECKIN_KEY;
    if (!key || !given) return false;
    const a = Buffer.from(String(given));
    const b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function timeLabel(date) {
    return new Date(date).toLocaleString('en-IN', {
        weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata',
    });
}

function render(req, res, extra) {
    const report = run.latestReport();
    res.status((extra && extra.status) || 200).render('pages/axis-bookings', {
        base: req.baseUrl, view: 'home', plan: null, report: null, error: null, notice: null, newSheets: null,
        lastRun: report ? timeLabel(report.at) : null, timeLabel, ...extra,
    });
}

function axisBookingsRouter() {
    const router = express.Router({ mergeParams: true });

    router.use((req, res, next) => {
        if (!keyMatches(req.params.key)) return res.status(404).send('Not found');
        res.set('X-Robots-Tag', 'noindex, nofollow');
        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');
        next();
    });

    router.get('/', async (req, res) => {
        const newSheets = await newYearSheets().catch((err) => {
            console.error('New year sheets reminder:', err.message);
            return null;
        });
        render(req, res, { newSheets });
    });

    router.get('/report', (req, res) => {
        const report = run.latestReport();
        if (!report) return res.redirect(303, `${req.baseUrl}/`);
        render(req, res, { view: 'report', report });
    });

    router.post('/check', async (req, res) => {
        try {
            render(req, res, { view: 'plan', plan: await run.preview() });
        } catch (err) {
            console.error('Axis check failed:', err.stack || err);
            render(req, res, { status: 502, error: err.message });
        }
    });

    router.post('/apply', express.urlencoded({ extended: false }), async (req, res) => {
        try {
            const out = await run.apply(String(req.body.plan || ''));
            if (out.report) return res.redirect(303, `${req.baseUrl}/report`); // a reload won't apply twice
            render(req, res, {
                view: 'plan', plan: out.plan,
                notice: out.expired
                    ? 'That check was too old, so here is a fresh one. Look it over and tap Apply again.'
                    : 'Something changed since the check (a new mail or an edit to the calendar). Here is the new plan. Look it over and tap Apply again.',
            });
        } catch (err) {
            console.error('Axis apply failed:', err.stack || err);
            render(req, res, { status: 502, error: err.message });
        }
    });

    return router;
}

module.exports = { axisBookingsRouter };
