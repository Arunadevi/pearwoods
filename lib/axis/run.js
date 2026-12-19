// Check (preview) and apply runs of the Axis bookings script.
const crypto = require('crypto');
const zoho = require('./zoho');
const { parseMail } = require('./parse-mail');
const { loadCalendar } = require('./calendar');
const { makePlan, nightsOf } = require('./plan');
const { applySteps } = require('./apply');
const bookings = require('../bookings');

// Zoho Mail folder "Inbox/Axis bookings".
const FOLDER_ID = process.env.AXIS_MAIL_FOLDER_ID || '2309312000001581002';
const PLAN_TTL_MS = 30 * 60 * 1000;

const plans = new Map(); // id -> plan
let busy = false;

function workbookFor(iso) {
    return bookings.workbookName({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });
}

async function readMails() {
    const list = await zoho.unreadMails(FOLDER_ID);
    const mails = [];
    const others = [];
    for (const m of list) {
        const html = await zoho.mailHtml(m.folderId, m.messageId);
        const parsed = parseMail({ subject: m.subject, html, receivedTime: m.receivedTime });
        if (parsed) mails.push({ ...parsed, messageId: m.messageId });
        else others.push({ messageId: m.messageId, subject: m.subject });
    }
    // Oldest first, so bookings are placed in the order they came in.
    mails.sort((a, b) => String(a.received).localeCompare(String(b.received)));
    return { mails, others, ids: list.map((m) => m.messageId) };
}

function signature(groups) {
    const plain = groups.map((g) => ({
        workbook: g.workbook,
        steps: g.steps.map(({ color, done, ...rest }) => rest),
    }));
    return crypto.createHash('sha256').update(JSON.stringify(plain)).digest('hex');
}

async function buildPlan() {
    const { mails, others, ids } = await readMails();
    // Reading a mail can mark it read; keep them unread until they are done.
    await zoho.markUnread(ids).catch((err) => console.error('Axis: could not keep mails unread:', err.message));

    const results = [];
    const byWorkbook = {};
    mails.forEach((mail) => {
        const nights = mail.rooms.flatMap((r) => (r.checkIn && r.checkOut && r.checkOut > r.checkIn ? nightsOf(r.checkIn, r.checkOut) : []));
        const books = [...new Set(nights.map(workbookFor))];
        if (books.length > 1) {
            results.push({
                messageId: mail.messageId, kind: mail.kind, channel: mail.channel, reference: mail.reference, guest: mail.guest,
                stays: [], outcome: 'skip', notes: [], markRead: false,
                summary: `Skipped: the stay runs into the next year's sheet (${books.join(' and ')}). Please enter it by hand.`,
            });
            return;
        }
        const name = books[0] || workbookFor(bookings.isoDate(bookings.todayInIndia()));
        (byWorkbook[name] = byWorkbook[name] || []).push(mail);
    });

    const groups = [];
    for (const [workbook, group] of Object.entries(byWorkbook)) {
        const [resourceId, buffer] = await Promise.all([
            bookings.findWorkbookId(workbook).catch((e) => { if (process.env.BOOKINGS_XLSX_FILE) return 'local-test'; throw e; }),
            bookings.downloadWorkbook(workbook),
        ]);
        const calendar = await loadCalendar(buffer);
        const plan = makePlan(calendar, group);
        results.push(...plan.results);
        groups.push({ workbook, resourceId, steps: plan.steps });
    }
    const plan = {
        id: crypto.randomBytes(12).toString('hex'),
        created: Date.now(),
        results,
        others,
        groups,
        signature: signature(groups),
        toMarkRead: results.filter((r) => r.markRead).map((r) => r.messageId),
    };
    plans.set(plan.id, plan);
    for (const [id, p] of plans) if (Date.now() - p.created > PLAN_TTL_MS) plans.delete(id);
    return plan;
}

async function exclusive(fn) {
    if (busy) throw new Error('Another check is running right now. Wait a minute and try again.');
    busy = true;
    try { return await fn(); } finally { busy = false; }
}

function preview() {
    return exclusive(buildPlan);
}

// Applies a previewed plan, but only if a fresh check gives the same steps
// (no new mails and no calendar changes since the preview).
function apply(planId) {
    return exclusive(async () => {
        const previous = plans.get(planId);
        if (!previous) return { expired: true, plan: await buildPlan() };
        const fresh = await buildPlan();
        if (fresh.signature !== previous.signature || fresh.toMarkRead.join() !== previous.toMarkRead.join()) {
            return { changed: true, plan: fresh };
        }
        plans.delete(planId);
        const failed = {};
        for (const group of previous.groups) {
            if (!group.steps.length) continue;
            Object.assign(failed, (await applySteps(group.resourceId, group.steps)).failed);
        }
        const readIds = previous.toMarkRead.filter((id) => !failed[id]);
        let markError = null;
        try { await zoho.markRead(readIds); } catch (err) { markError = err.message; }

        // Check the writes by reading the calendar again.
        const unverified = [];
        try {
            for (const group of previous.groups) {
                const written = group.steps.filter((s) => s.done);
                if (!written.length) continue;
                const calendar = await loadCalendar(await bookings.downloadWorkbook(group.workbook));
                written.forEach((s) => {
                    const tab = calendar.tabs[s.tab];
                    if (s.action === 'write') {
                        const cell = tab && tab.cells[`${s.room}|${s.nights[0]}`];
                        if (!cell || cell.text !== s.text) unverified.push(`${s.text} in room ${s.room} (${s.tab})`);
                    } else {
                        const left = tab && Object.values(tab.cells).find((c) => c.row >= s.block.top && c.row <= s.block.bottom
                            && c.col >= s.block.left && c.col <= s.block.right && !c.free);
                        if (left) unverified.push(`removal of ${s.text} in room ${s.room} (${s.tab})`);
                    }
                });
            }
        } catch (err) {
            unverified.push(`could not re-read the calendar (${err.message})`);
        }
        const report = {
            at: new Date(),
            results: previous.results.map((r) => ({ ...r, failed: failed[r.messageId] || null })),
            others: previous.others,
            markError,
            unverified,
        };
        lastReport = report;
        return { report };
    });
}

let lastReport = null;
function latestReport() { return lastReport; }

module.exports = { preview, apply, latestReport, FOLDER_ID };
