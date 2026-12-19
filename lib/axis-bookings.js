// The secret Axis bookings page: /bookings/<CHECKIN_KEY>.
//
// Starts the "Enter Axis bookings in room calendar" scheduled task on demand,
// through Claude Code's routine fire API. Staff sign in with the task's API
// token (sk-ant-oat01-..., made at claude.ai/code/routines). The token is kept
// only in a cookie on that phone, never on the server, so nothing has to be
// stored on Render. Without CHECKIN_KEY set, the page doesn't exist.
const crypto = require('crypto');
const express = require('express');

const COOKIE = 'pw_axis_token';
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
// Not a secret: the token is what lets someone start the task.
const ROUTINE_ID = process.env.AXIS_ROUTINE_ID || 'trig_01VSxaQtkbSB4YWL3ns79nNP';
const FIRE_URL = `https://api.anthropic.com/v1/claude_code/routines/${ROUTINE_ID}/fire`;
const TOKEN_PATTERN = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

let lastRun = null; // { at, url } of the latest run started from this page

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

function cookieOptions(req) {
    return { httpOnly: true, sameSite: 'strict', secure: req.secure, path: req.baseUrl };
}

function timeLabel(date) {
    return date.toLocaleString('en-IN', {
        weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
        timeZone: 'Asia/Kolkata',
    });
}

// Starts the task. Returns { url } or throws an Error with a friendly message
// and `signedOut` set when the token was refused.
async function fireRoutine(token, note) {
    let response;
    try {
        response = await fetch(FIRE_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'anthropic-version': '2023-06-01',
                'anthropic-beta': 'experimental-cc-routine-2026-04-01',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(note ? { text: `Started from the website. Note from staff: ${note}` } : { text: 'Started from the website.' }),
            signal: AbortSignal.timeout(30000),
        });
    } catch (err) {
        throw new Error('Couldn\'t reach Claude. Check the connection and try again.');
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) return { url: body.claude_code_session_url };

    const detail = body.error && body.error.message ? ` (${body.error.message})` : '';
    console.error('Axis bookings task did not start:', response.status, detail);
    const error = new Error({
        400: `Claude refused the request. The task may be paused${detail}.`,
        401: 'That token was not accepted. Sign in again with the task\'s current API token.',
        403: `This account can't start tasks this way${detail}.`,
        404: 'The scheduled task was not found. It may have been deleted.',
        429: 'The task was started too many times this hour. Try again later.',
    }[response.status] || `Claude had a problem (${response.status}). Try again in a minute.`);
    error.signedOut = response.status === 401;
    throw error;
}

function render(req, res, view, extra) {
    res.status(extra && extra.status || 200).render('pages/axis-bookings', {
        view, base: req.baseUrl, error: null, started: null, lastRun: lastRun && {
            at: timeLabel(lastRun.at), url: lastRun.url,
        }, ...extra,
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

    router.get('/', (req, res) => {
        if (!readCookie(req, COOKIE)) return render(req, res, 'login');
        render(req, res, 'run', { started: req.query.started === '1' });
    });

    router.post('/login', express.urlencoded({ extended: false }), (req, res) => {
        const token = String(req.body.token || '').trim();
        if (!TOKEN_PATTERN.test(token)) {
            return render(req, res, 'login', {
                status: 401, error: 'That doesn\'t look like a task token. It starts with sk-ant-.',
            });
        }
        const options = cookieOptions(req);
        if (req.body.remember) options.maxAge = REMEMBER_MS;
        res.cookie(COOKIE, token, options);
        res.redirect(303, `${req.baseUrl}/`);
    });

    router.post('/logout', (req, res) => {
        res.clearCookie(COOKIE, cookieOptions(req));
        res.redirect(303, `${req.baseUrl}/`);
    });

    router.post('/run', express.urlencoded({ extended: false }), async (req, res) => {
        const token = readCookie(req, COOKIE);
        if (!token) return res.redirect(303, `${req.baseUrl}/`);
        const note = String(req.body.note || '').trim().slice(0, 500);
        try {
            const { url } = await fireRoutine(token, note);
            lastRun = { at: new Date(), url };
            res.redirect(303, `${req.baseUrl}/?started=1`); // a reload won't start it twice
        } catch (err) {
            if (err.signedOut) {
                res.clearCookie(COOKIE, cookieOptions(req));
                return render(req, res, 'login', { status: 401, error: err.message });
            }
            render(req, res, 'run', { status: 502, error: err.message });
        }
    });

    return router;
}

module.exports = { axisBookingsRouter };
