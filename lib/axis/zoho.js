// Zoho Mail and Zoho Sheet calls for the Axis bookings script. Uses the same
// Zoho self-client keys as the check-in page (ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET,
// ZOHO_REFRESH_TOKEN); the refresh token needs the Mail and Sheet scopes too.
const { accessToken } = require('../bookings');

const MAIL_URL = process.env.ZOHO_MAIL_URL || 'https://mail.zoho.com';
const SHEET_URL = process.env.ZOHO_SHEET_URL || 'https://sheet.zoho.com';

// Zoho mail ids are bigger than JavaScript numbers can hold exactly, so keep
// every long number in the reply as a string.
function parseBigJson(text) {
    return JSON.parse(text.replace(/([:\[,]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"'));
}

// `as` gives the access token: the site's own key unless told otherwise.
async function call(url, options = {}, what = 'Zoho', as = accessToken) {
    const res = await fetch(url, {
        ...options,
        headers: { Authorization: `Zoho-oauthtoken ${await as()}`, ...(options.headers || {}) },
        signal: AbortSignal.timeout(30000),
    }).catch((err) => { throw new Error(`Couldn't reach ${what} (${err.message}).`); });
    const text = await res.text();
    let body = {};
    try { body = parseBigJson(text); } catch (e) { /* not JSON */ }
    if (!res.ok || body.status === 'failure' || (body.status && body.status.code && body.status.code >= 400)) {
        const detail = body.error_message || (body.data && body.data.moreInfo) || (body.status && body.status.description) || text.slice(0, 200);
        if (/scope|INVALID_OAUTHSCOPE|OAUTH_SCOPE_MISMATCH/i.test(text)) {
            throw new Error(`${what}: the Zoho key doesn't allow this yet (missing scope). See the setup steps.`);
        }
        throw new Error(`${what} answered ${res.status}: ${detail}`);
    }
    return body;
}

// ---- Mail ----

let accountId = null;
async function mailAccountId() {
    if (process.env.ZOHO_MAIL_ACCOUNT_ID) return process.env.ZOHO_MAIL_ACCOUNT_ID;
    if (accountId) return accountId;
    const body = await call(`${MAIL_URL}/api/accounts`, {}, 'Zoho Mail');
    const accounts = body.data || [];
    const wanted = (process.env.ZOHO_MAIL_ADDRESS || 'admin@pearwoods.com').toLowerCase();
    const match = accounts.find((a) => String(a.primaryEmailAddress || a.mailboxAddress || '').toLowerCase() === wanted)
        || accounts[0];
    if (!match) throw new Error('Zoho Mail: no mail account found for this key.');
    accountId = String(match.accountId);
    return accountId;
}

async function unreadMails(folderId) {
    const id = await mailAccountId();
    const url = `${MAIL_URL}/api/accounts/${id}/messages/view?folderId=${folderId}&status=unread&limit=200&sortorder=true`;
    const body = await call(url, {}, 'Zoho Mail');
    return (body.data || []).map((m) => ({
        messageId: String(m.messageId), folderId: String(m.folderId || folderId),
        subject: m.subject || '', receivedTime: m.receivedTime,
    }));
}

async function mailHtml(folderId, messageId) {
    const id = await mailAccountId();
    const body = await call(`${MAIL_URL}/api/accounts/${id}/folders/${folderId}/messages/${messageId}/content`, {}, 'Zoho Mail');
    return (body.data && body.data.content) || '';
}

async function updateMessages(mode, messageIds) {
    const ids = messageIds.filter((m) => /^\d+$/.test(m));
    if (!ids.length) return;
    const id = await mailAccountId();
    // Ids go out as bare numbers, written by hand so they keep every digit.
    await call(`${MAIL_URL}/api/accounts/${id}/updatemessage`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: `{"mode":"${mode}","messageId":[${ids.join(',')}]}`,
    }, 'Zoho Mail');
}

const markRead = (ids) => updateMessages('markAsRead', ids);
const markUnread = (ids) => updateMessages('markAsUnread', ids);

// ---- Sheet ----

async function sheet(resourceId, params, as) {
    const form = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => form.set(k, typeof v === 'string' ? v : JSON.stringify(v)));
    return call(`${SHEET_URL}/api/v2/${resourceId}`, { method: 'POST', body: form }, 'Zoho Sheet', as);
}

async function worksheetIds(resourceId, as) {
    const body = await sheet(resourceId, { method: 'worksheet.list' }, as);
    const list = body.worksheet_names || body.worksheetNames || body.worksheets || [];
    const ids = {};
    list.forEach((w) => {
        const name = w.worksheet_name || w.worksheetName || w.name;
        const wid = w.worksheet_id || w.worksheetId || w.id;
        if (name && wid) ids[String(name).trim().toLowerCase()] = String(wid);
    });
    return ids;
}

module.exports = { unreadMails, mailHtml, markRead, markUnread, sheet, worksheetIds, parseBigJson };
