// What the secret staff pages that use Mega (check-in, food bills, expenses) share: the
// secret address, the Mega sign-in form, and keeping a phone signed in.
const crypto = require('crypto');
const express = require('express');
const mega = require('./mega');

const STAFF_PAGES = ['checkin', 'foodbill', 'expenses']; // /<page>/<CHECKIN_KEY>
const COOKIE = 'pw_checkin';
const SESSION_DAYS = 30; // how long a phone stays signed in
const MEMORY_IDLE_MS = 12 * 60 * 60 * 1000; // after this, re-open the session from the cookie
const LOGIN_LIMIT = 5; // failed sign-ins per address per 15 minutes
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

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

function seal(data) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', cookieKey(), iv);
    const body = Buffer.concat([cipher.update(JSON.stringify({ ...data, at: Date.now() })), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(value) {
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
        const data = unseal(value);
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

// One cookie per staff page, so signing in (or out) on one covers them all
// without sending the cookie to the rest of the site.
function cookieOptions(req) {
    const key = req.baseUrl.split('/')[2];
    return STAFF_PAGES.map((page) => ({
        httpOnly: true, sameSite: 'strict', secure: req.secure, path: `/${page}/${key}`,
        maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    }));
}

function tooManyFailures(ip) {
    const recent = (failedLogins.get(ip) || []).filter((t) => Date.now() - t < LOGIN_WINDOW_MS);
    failedLogins.set(ip, recent);
    return recent.length >= LOGIN_LIMIT;
}

// Adds the secret-key check and sign-in / sign-out to a page's router.
// renderLogin(req, res, error, email, showCode) shows the page's sign-in form.
function addSignIn(router, renderLogin) {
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
            const value = seal(mega.sessionData(storage));
            sessions.set(cookieId(value), { storage, email, lastUsed: Date.now() });
            cookieOptions(req).forEach((options) => res.cookie(COOKIE, value, options));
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
        cookieOptions(req).forEach(({ maxAge, ...clear }) => res.clearCookie(COOKIE, clear));
        res.redirect(303, `${req.baseUrl}/`);
    });
}

// For routes that need a signed-in session (kept on req.session).
async function requireSession(req, res, next) {
    req.session = await getSession(req);
    if (!req.session) return res.status(401).json({ error: 'Signed out. Reload the page and sign in again.' });
    next();
}

module.exports = { addSignIn, requireSession, getSession, seal, unseal, readCookie, SESSION_DAYS };
