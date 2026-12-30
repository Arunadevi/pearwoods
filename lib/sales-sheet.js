// Enters each closed food bill in the "Accounts YY-YY" Zoho Sheet, the same
// sheet the expenses go in (data/expenses-sheet.json), as the person signed in
// to Zoho. Each month has a sales tab ("Dec S") with Date, Amount, Item, Guest
// name, Booking, Payment and Remarks in columns A-G; the totals beside them
// follow by themselves. A note on the row's date names the bill, so that
// closing it again after a failure doesn't add a second row.
const zoho = require('./axis/zoho');
const { readNotes } = require('./axis/calendar');
const { downloadSheet } = require('./expense-month');
const { sheetFor } = require('./expense-sheet');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COLUMNS = ['date', 'amount', 'item', 'guest name', 'booking', 'payment'];
const LAST_ROW = 1000;
const REMEMBER = 200;
// The sheet's dropdowns. Booking is left empty for other sources, which it doesn't have.
const BOOKING = { mmt: 'MMT', 'make my trip': 'MMT', makemytrip: 'MMT', 'booking.com': 'Booking.com', direct: 'Direct', 'walk in': 'Walk-in' };
const PAYMENT = { cash: 'Cash', upi: 'Online', card: 'Online' };

const tried = new Map(); // bill -> { worksheetId, row, values }: rows sent to Zoho, whether or not it answered

const cleanText = (value) => String(value || '').replace(/\s+/g, ' ').trim().replace(/^[=+@\-\s]+/, '');

// Columns A-F of the filled rows: Map of row number -> { 1: '1/12/2026', 2: '1660', ... }
async function readRows(tab) {
    const body = await zoho.sheet(tab.resourceId, {
        method: 'worksheet.content.get', worksheet_id: tab.worksheetId,
        start_row: '1', end_row: String(LAST_ROW), start_column: '1', end_column: String(COLUMNS.length),
    }, tab.as);
    if (!Array.isArray(body.range_details)) throw new Error('Zoho Sheet sent an answer this page doesn\'t understand.');
    return new Map(body.range_details.map((row) => [Number(row.row_index), Object.fromEntries(
        (row.row_details || []).map((cell) => [cell.column_index, String(cell.content ?? '').trim()]))]));
}

// Finds the month's tab and checks it. Done before the payment is recorded
// anywhere, so a wrong account or a changed sheet stops the bill from closing.
async function openTab(date, as) {
    const name = `${MONTHS[Number(date.slice(5, 7)) - 1]} S`;
    const resourceId = sheetFor(date);
    if (!resourceId) throw new Error('There is no accounts sheet set up for this year.');
    const worksheetId = (await zoho.worksheetIds(resourceId, as))[name.toLowerCase()];
    if (!worksheetId) throw new Error(`The accounts sheet has no "${name}" tab.`);
    const tab = { resourceId, worksheetId, name, date, as };
    const header = (await readRows(tab)).get(1) || {};
    if (COLUMNS.some((title, i) => (header[i + 1] || '').toLowerCase() !== title)) {
        throw new Error(`The columns of "${name}" have changed, so nothing was entered.`);
    }
    return tab;
}

const sameSale = (cells, values) => !!cells && cells[3] === values[2] && cells[4] === values[3]
    && Number((cells[2] || '').replace(/[^\d.]/g, '')) === Number(values[1]);

// Only logs a failure, because the sale itself is in.
async function addNote(tab, row, ref, invoice) {
    await zoho.sheet(tab.resourceId, {
        method: 'cell.note.set', worksheet_id: tab.worksheetId, row: String(row), column: '1',
        note: `Food bill: ${ref}${invoice ? `\nInvoice: ${invoice}` : ''}`,
    }, tab.as).catch((err) => console.error(`Sales sheet, note on "${tab.name}" row ${row}:`, err.message));
}

// Adds the bill under the last sale. `ref` is this bill's own, also in the note.
async function addSale(tab, { ref, amount, name, source, paidBy, invoice }) {
    const before = tried.get(ref);
    if (before) {
        const rows = before.worksheetId === tab.worksheetId ? await readRows(tab) : new Map();
        if (sameSale(rows.get(before.row), before.values)) return addNote(tab, before.row, ref, invoice);
    }
    const notes = await readNotes(await downloadSheet(tab.resourceId, tab.as));
    if (Object.values(notes).some((cells) => Object.values(cells).some((note) => note.includes(ref)))) return;

    let last = 1;
    (await readRows(tab)).forEach((cells, row) => {
        if (row > last && Object.values(cells).some(Boolean)) last = row;
    });
    const row = last + 1;
    if (row > LAST_ROW) throw new Error(`"${tab.name}" is full.`);
    const [year, month, day] = tab.date.split('-').map(Number);
    const values = [
        `${day}-${MONTHS[month - 1]}-${year}`, String(amount), 'Food', cleanText(name).toUpperCase(),
        BOOKING[String(source || '').toLowerCase()] || '', PAYMENT[paidBy],
    ];
    tried.set(ref, { worksheetId: tab.worksheetId, row, values });
    if (tried.size > REMEMBER) tried.delete(tried.keys().next().value);
    // One call for the whole row, so a failure can't leave half of it.
    await zoho.sheet(tab.resourceId, {
        method: 'cells.content.set',
        data: values.map((content, i) => ({ worksheet_id: tab.worksheetId, row, column: i + 1, content })).filter((cell) => cell.content),
    }, tab.as);
    await addNote(tab, row, ref, invoice);
}

module.exports = { openTab, addSale };
