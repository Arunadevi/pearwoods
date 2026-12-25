// Enters GST food bills as sales in Zoho Books. On only when ZOHO_BOOKS_ORG_ID
// is set. See lib/books-login.js for who the entries are made as.
//
// "Prepare GST bill" makes a draft invoice, so the guest's PDF carries Books'
// own running invoice number. Closing the bill as paid finalises the invoice
// and records the payment. All of these can be repeated safely after a failure.
//
// `as` is whose Zoho account makes the entry: a function that gives an access token.
const { parseBigJson } = require('./axis/zoho');

const API_URL = `${process.env.ZOHO_API_URL || 'https://www.zohoapis.com'}/books/v3`;
const CUSTOMER = process.env.ZOHO_BOOKS_CUSTOMER || 'Food bill guests'; // one customer for all guests
// Bank account that payments go into. Without it, Books uses its own default (Undeposited Funds).
const DEPOSIT_TO = (process.env.ZOHO_BOOKS_ACCOUNT_ID || '').trim();
const STATE = 'TN';
const PAID_BY = { cash: 'cash', upi: 'banktransfer', card: 'creditcard' }; // Books has no UPI mode in its API
const NOT_AUTHORISED = 57;
const MISSING = 1002;

const enabled = () => !!process.env.ZOHO_BOOKS_ORG_ID;

async function call(as, method, path, { query = {}, body } = {}) {
    const params = new URLSearchParams({ organization_id: process.env.ZOHO_BOOKS_ORG_ID, ...query });
    let res;
    let text;
    try {
        res = await fetch(`${API_URL}${path}?${params}`, {
            method,
            headers: {
                Authorization: `Zoho-oauthtoken ${await as()}`,
                ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(30000),
        });
        text = await res.text();
    } catch (err) {
        throw new Error(`Couldn't reach Zoho Books (${err.message}). Please try again.`);
    }
    let answer = {};
    try { answer = parseBigJson(text); } catch (err) { /* not JSON */ }
    if (!res.ok || answer.code) {
        console.error(`Zoho Books ${method} ${path} answered ${res.status}:`, text.slice(0, 500));
        const error = new Error(answer.code === NOT_AUTHORISED
            ? 'This Zoho account isn\'t allowed to do this in Zoho Books. Check its role there, or the Zoho key\'s scopes (see the README).'
            : `Zoho Books refused: ${answer.message || `error ${res.status}`}`);
        error.missing = answer.code === MISSING || res.status === 404;
        throw error;
    }
    return answer;
}

// The signed-in person's name in Zoho Books; fails if they aren't one of its users.
async function userName(as) {
    const { user } = await call(as, 'GET', '/users/me');
    return user.name || 'signed in';
}

let customerId = null;
async function customer(as) {
    if (customerId) return customerId;
    const { contacts = [] } = await call(as, 'GET', '/contacts', { query: { contact_name: CUSTOMER } });
    let found = contacts.find((c) => c.contact_name.toLowerCase() === CUSTOMER.toLowerCase());
    if (!found) {
        ({ contact: found } = await call(as, 'POST', '/contacts', {
            body: { contact_name: CUSTOMER, contact_type: 'customer', gst_treatment: 'consumer', place_of_contact: STATE },
        }));
    }
    customerId = String(found.contact_id);
    return customerId;
}

// The combined within-state tax (CGST + SGST) at this rate, e.g. "GST5".
let tax = null; // { rate, id }
async function taxId(as, rate) {
    if (tax && tax.rate === rate) return tax.id;
    const { taxes = [] } = await call(as, 'GET', '/settings/taxes', { query: { per_page: 200 } });
    const fits = taxes.filter((t) => Number(t.tax_percentage) === rate
        && !t.tax_specific_type && t.tax_specification !== 'inter' && !/igst/i.test(t.tax_name));
    const found = fits.find((t) => t.tax_type === 'tax_group') || fits.find((t) => /gst/i.test(t.tax_name));
    if (!found) throw new Error(`Zoho Books has no ${rate}% GST tax (CGST + SGST). Turn on GST in its tax settings first.`);
    tax = { rate, id: String(found.tax_id) };
    return tax.id;
}

async function getInvoice(as, id) {
    try {
        return (await call(as, 'GET', `/invoices/${id}`)).invoice;
    } catch (err) {
        if (err.missing) return null;
        throw err;
    }
}

// This bill's unpaid invoice: the one noted on the bill, or one made just before a
// failure that kept it from being noted.
async function findUnpaid(as, bill) {
    if (bill.books) {
        const invoice = await getInvoice(as, bill.books.id);
        if (invoice && invoice.status !== 'void') {
            // Sent but unpaid (a payment that failed) can still be changed.
            if (Number(invoice.balance) === Number(invoice.total)) return invoice;
            throw new Error(`Invoice ${invoice.invoice_number} is already paid in Zoho Books, so it can't be changed here. Change it in Zoho Books.`);
        }
    }
    const { invoices = [] } = await call(as, 'GET', '/invoices', { query: { reference_number: bill.id, status: 'draft' } });
    return invoices.find((i) => i.reference_number === bill.id && i.status === 'draft') || null;
}

// Makes or updates the draft invoice. Returns { id, number, total }.
async function saveDraft(as, bill, gst, issued, expectedTotal) {
    const draft = await findUnpaid(as, bill);
    const tax_id = await taxId(as, gst.cgst + gst.sgst);
    const body = {
        customer_id: await customer(as),
        reference_number: bill.id,
        date: issued,
        due_date: issued,
        gst_treatment: 'consumer',
        place_of_supply: STATE,
        is_inclusive_tax: false,
        notes: `Guest: ${bill.name}, room ${bill.rooms.join(', ')}`,
        line_items: [...bill.lines].sort((a, b) => a.date.localeCompare(b.date)).map((line) => ({
            name: line.name, description: `Food, ${line.date}`, rate: line.price, quantity: line.qty, tax_id,
        })),
    };
    const { invoice } = draft
        ? await call(as, 'PUT', `/invoices/${draft.invoice_id}`, { body })
        : await call(as, 'POST', '/invoices', { body });
    const total = Number(invoice.total);
    // Books may round tax a little differently, or to the rupee; more than that means a wrong tax setting.
    if (!(Math.abs(total - expectedTotal) <= 1)) {
        await call(as, 'DELETE', `/invoices/${invoice.invoice_id}`);
        throw new Error(`Zoho Books worked out ₹${invoice.total} instead of ₹${expectedTotal}. Check its GST settings.`);
    }
    return { id: String(invoice.invoice_id), number: invoice.invoice_number, total };
}

// For a bill that turns out not to need GST after all.
async function removeDraft(as, bill) {
    const draft = await findUnpaid(as, bill);
    if (draft) await call(as, 'DELETE', `/invoices/${draft.invoice_id}`);
}

// Finalises the invoice and records that it was paid.
async function recordPaid(as, bill, paidBy, date) {
    const invoice = await getInvoice(as, bill.books.id);
    if (!invoice || invoice.status === 'void') {
        throw new Error(`Invoice ${bill.books.number} is no longer in Zoho Books. Prepare the GST bill again.`);
    }
    if (invoice.status === 'draft') await call(as, 'POST', `/invoices/${invoice.invoice_id}/status/sent`);
    const due = Number(invoice.balance);
    if (invoice.status === 'paid' || due === 0) return; // an earlier try got this far
    await call(as, 'POST', '/customerpayments', {
        body: {
            customer_id: String(invoice.customer_id),
            payment_mode: PAID_BY[paidBy],
            ...(DEPOSIT_TO ? { account_id: DEPOSIT_TO } : {}),
            amount: due,
            date,
            reference_number: bill.id,
            description: paidBy === 'upi' ? 'UPI' : '',
            invoices: [{ invoice_id: String(invoice.invoice_id), amount_applied: due }],
        },
    });
}

module.exports = { enabled, userName, saveDraft, removeDraft, recordPaid, PAID_BY };
