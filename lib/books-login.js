// Lets each staff member sign in to Zoho with their own account on the food
// bill and expenses pages, so Zoho Books shows who made each invoice and
// payment, and Zoho Sheet who entered each expense. One sign-in covers both
// pages. On only when ZOHO_LOGIN_CLIENT_ID and ZOHO_LOGIN_CLIENT_SECRET are set (a
// "Server-based Application" in Zoho's API console, see README); without them
// Books entries are made with the site's own Zoho key, and expenses aren't entered.
const crypto = require('crypto');
const books = require('./books');
const { seal, unseal, readCookie, SESSION_DAYS } = require('./staff-session');

const ACCOUNTS_URL = process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
const CALLBACK = '/zoho-login/callback';
const COOKIE = 'pw_books'; // { refresh, name }, encrypted
const STATE_COOKIE = 'pw_zoho_state';
const STATE_MINUTES = 10;
const PAGES = { foodbill: 'food bills', expenses: 'expenses' };
// The last two are for downloading the accounts sheet (lib/expense-month.js).
const SHEET_SCOPES = ['ZohoSheet.dataAPI.READ', 'ZohoSheet.dataAPI.UPDATE', 'WorkDrive.files.READ', 'ZohoFiles.files.READ'];
const BOOKS_SCOPES = [
    'ZohoBooks.settings.READ', 'ZohoBooks.contacts.READ', 'ZohoBooks.contacts.CREATE',
    'ZohoBooks.invoices.READ', 'ZohoBooks.invoices.CREATE', 'ZohoBooks.invoices.UPDATE', 'ZohoBooks.invoices.DELETE',
    'ZohoBooks.customerpayments.CREATE',
];

const tokens = new Map(); // refresh token -> { value, expires }

const configured = () => !!process.env.ZOHO_LOGIN_CLIENT_ID && !!process.env.ZOHO_LOGIN_CLIENT_SECRET;
const enabled = () => books.enabled() && configured(); // for Zoho Books
const callbackUrl = (req) => `${req.protocol}://${req.get('host')}${CALLBACK}`;
const pagePath = (page) => `/${page}/${process.env.CHECKIN_KEY}`;
const cookieOptions = (req, page) => ({ httpOnly: true, sameSite: 'strict', secure: req.secure, path: pagePath(page) });

async function askForToken(params) {
    const res = await fetch(`${ACCOUNTS_URL}/oauth/v2/token`, {
        method: 'POST',
        body: new URLSearchParams({
            client_id: process.env.ZOHO_LOGIN_CLIENT_ID,
            client_secret: process.env.ZOHO_LOGIN_CLIENT_SECRET,
            ...params,
        }),
        signal: AbortSignal.timeout(30000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
        const error = new Error(`Zoho sign-in failed: ${data.error || res.status}`);
        error.ended = /^invalid_(code|token)$/.test(data.error); // revoked, or replaced by newer sign-ins
        throw error;
    }
    return data;
}

function keep(refresh, data) {
    const token = { value: data.access_token, expires: Date.now() + (data.expires_in || 3600) * 1000 };
    tokens.set(refresh, token);
    return token.value;
}

async function tokenFor(refresh) {
    const known = tokens.get(refresh);
    if (known && known.expires > Date.now() + 60 * 1000) return known.value;
    try {
        return keep(refresh, await askForToken({ grant_type: 'refresh_token', refresh_token: refresh }));
    } catch (err) {
        if (err.ended) throw new Error('Your Zoho sign-in has ended. Sign out of Zoho on this page, then sign in again.');
        throw err;
    }
}

// Who is signed in to Zoho on this phone: { name, token() }, or null.
function signedIn(req) {
    const value = configured() && readCookie(req, COOKIE);
    const data = value && unseal(value);
    if (!data || !data.refresh) return null;
    return { name: data.name, token: () => tokenFor(data.refresh) };
}

// Sends the person to Zoho's own sign-in page.
function start(req, res) {
    if (!configured()) return res.status(404).send('Not found');
    // Ends with the page to go back to.
    const state = `${crypto.randomBytes(24).toString('base64url')}.${req.baseUrl.split('/')[1]}`;
    // "lax", because the person comes back here from Zoho's site.
    res.cookie(STATE_COOKIE, state, {
        httpOnly: true, sameSite: 'lax', secure: req.secure, path: CALLBACK, maxAge: STATE_MINUTES * 60 * 1000,
    });
    res.redirect(303, `${ACCOUNTS_URL}/oauth/v2/auth?${new URLSearchParams({
        response_type: 'code', client_id: process.env.ZOHO_LOGIN_CLIENT_ID,
        scope: [...SHEET_SCOPES, ...(books.enabled() ? BOOKS_SCOPES : [])].join(','),
        redirect_uri: callbackUrl(req), access_type: 'offline', prompt: 'consent', state,
    })}`);
}

// Zoho sends the person back here. The staff pages' cookies are not sent on
// a visit that started on another site, so this is a page that moves on by
// itself instead of a redirect.
async function finish(req, res) {
    res.set({ 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const state = readCookie(req, STATE_COOKIE);
    const page = state && state.split('.')[1];
    if (!configured() || !Object.hasOwn(PAGES, page || '') || req.query.state !== state) {
        return res.status(400).send('This Zoho sign-in has expired. Open the page again and sign in.');
    }
    res.clearCookie(STATE_COOKIE, { path: CALLBACK });
    let error = null;
    try {
        if (req.query.error || !req.query.code) throw new Error('Zoho sign-in was cancelled.');
        const data = await askForToken({
            grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: callbackUrl(req),
        });
        if (!data.refresh_token) throw new Error('Zoho didn\'t keep the sign-in. Please try again.');
        const refresh = data.refresh_token;
        keep(refresh, data);
        let name = null;
        let pages = Object.keys(PAGES);
        try {
            if (books.enabled()) name = await books.userName(() => tokenFor(refresh));
        } catch (err) {
            if (page === 'foodbill') throw err;
            pages = [page]; // not a Zoho Books user: fine for expenses
        }
        pages.forEach((p) => res.cookie(COOKIE, seal({ refresh, name }),
            { ...cookieOptions(req, p), maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 }));
    } catch (err) {
        console.error('Zoho sign-in:', err.message);
        error = err.message;
    }
    res.status(error ? 400 : 200).render('pages/zoho-login', { error, back: `${pagePath(page)}/`, pageName: PAGES[page] });
}

// Signs out here, and ends the sign-in at Zoho too.
function signOut(req, res) {
    const value = readCookie(req, COOKIE);
    const data = value && unseal(value);
    if (data && data.refresh) {
        tokens.delete(data.refresh);
        fetch(`${ACCOUNTS_URL}/oauth/v2/token/revoke`, { method: 'POST', body: new URLSearchParams({ token: data.refresh }) })
            .catch((err) => console.error('Zoho sign-out:', err.message));
    }
    Object.keys(PAGES).forEach((page) => res.clearCookie(COOKIE, cookieOptions(req, page)));
    res.redirect(303, `${req.baseUrl}/`);
}

module.exports = { configured, enabled, signedIn, start, finish, signOut, CALLBACK };
