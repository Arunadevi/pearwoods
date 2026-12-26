// Enters each uploaded bill in the "Accounts YY-YY" Zoho Sheet, as the person
// signed in to Zoho (lib/books-login.js). Each month has a purchases tab
// ("Dec P") with Date, Amount, Bill number, Purpose and Remarks in columns A-E.
// A note on the row's date holds the expense ID, which is also the photo's file
// name in Mega ("EXP-20261226-01"). The sheet for each April-March year and the purposes are in
// data/expenses-sheet.json; the purposes match the sheet's own dropdown.
const zoho = require('./axis/zoho');
const { sheets, purposes } = require('../data/expenses-sheet.json');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FIRST_ROW = 2;
const LAST_ROW = 1000;
const REMEMBER = 200;

class DetailsError extends Error {} // something staff typed

const tabName = (date) => `${MONTHS[Number(date.slice(5, 7)) - 1]} P`;

function sheetFor(date) {
    const [year, month] = date.split('-').map(Number);
    return sheets[month >= 4 ? year : year - 1];
}

// A leading "=", "+" or "@" would make the sheet treat the text as a formula.
const plainText = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().replace(/^[=+@\s]+/, '').slice(0, max);

// Checks what staff typed. today = "2026-12-26"
function readDetails(body, today) {
    const date = String(body.date || '');
    const amount = String(body.amount || '').replace(/[₹,\s]/g, '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))
        || new Date(date).toISOString().slice(0, 10) !== date) throw new DetailsError('Enter the date on the bill.');
    if (date > today) throw new DetailsError('The bill\'s date is in the future.');
    if (!sheetFor(date)) throw new DetailsError('There is no accounts sheet set up for that date\'s year.');
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount) || !Number(amount)) throw new DetailsError('Enter the bill amount.');
    if (!purposes.includes(body.purpose)) throw new DetailsError('Choose the purpose.');
    return {
        date, amount, purpose: body.purpose,
        billNumber: plainText(body.billNumber, 60) || '-', // as staff write it when there's none
        remarks: plainText(body.remarks, 200),
    };
}

// Finds the month's tab, which also shows that this person can open the sheet.
async function openTab(date, as) {
    const resourceId = sheetFor(date);
    const ids = await zoho.worksheetIds(resourceId, as);
    const worksheetId = ids[tabName(date).toLowerCase()];
    if (!worksheetId) throw new Error(`The accounts sheet has no "${tabName(date)}" tab.`);
    return { resourceId, worksheetId, name: tabName(date), as };
}

// Columns A-E of the filled rows: Map of row number -> { 1: '1-Dec', 2: '₹148.00', ... }
async function readRows(tab) {
    const body = await zoho.sheet(tab.resourceId, {
        method: 'worksheet.content.get', worksheet_id: tab.worksheetId,
        start_row: '1', end_row: String(LAST_ROW), start_column: '1', end_column: '5',
    }, tab.as);
    if (!Array.isArray(body.range_details)) throw new Error('Zoho Sheet sent an answer this page doesn\'t understand.');
    return new Map(body.range_details.map((row) => [Number(row.row_index), Object.fromEntries(
        (row.row_details || []).map((cell) => [cell.column_index, String(cell.content ?? '').trim()]))]));
}

// Notes far down in Remarks don't count: only Date, Amount, Bill number and Purpose do.
const isEntry = (cells) => !!cells && [1, 2, 3, 4].some((column) => cells[column]);

const sameEntry = (cells, details) => !!cells && cells[4] === details.purpose
    && Number((cells[2] || '').replace(/[^\d.]/g, '')) === Number(details.amount);

const attempts = new Map(); // bill -> the row and details being written when something failed

async function addNote(tab, row, expenseId) {
    try {
        await zoho.sheet(tab.resourceId, {
            method: 'cell.note.set', worksheet_id: tab.worksheetId, row: String(row), column: '1', note: `Expense ID: ${expenseId}`,
        }, tab.as);
    } catch (err) {
        throw new Error(`Row ${row} of "${tab.name}" is filled in, but the expense ID note isn't: ${err.message}`);
    }
}

// Writes the bill under the last entry. Safe to repeat with the same id after a
// failure, also with corrected details.
async function addRow(id, details, tab, expenseId) {
    const rows = await readRows(tab);
    const header = rows.get(1) || {};
    if (!/^date/i.test(header[1] || '') || !/^amount/i.test(header[2] || '') || !/^purpose/i.test(header[4] || '')) {
        throw new Error(`The columns of "${tab.name}" have changed, so nothing was entered.`);
    }
    const tried = attempts.get(id);
    // The earlier try did go through, but maybe not its note.
    const written = tried && tried.worksheetId === tab.worksheetId && sameEntry(rows.get(tried.row), tried.details);
    if (written && JSON.stringify(tried.details) === JSON.stringify(details)) {
        await addNote(tab, tried.row, expenseId);
        attempts.delete(id);
        return { tab: tab.name, row: tried.row };
    }
    let last = FIRST_ROW - 1;
    rows.forEach((cells, row) => { if (row > last && isEntry(cells)) last = row; });
    const row = written ? tried.row : last + 1;
    if (row > LAST_ROW) throw new Error(`"${tab.name}" is full.`);

    attempts.set(id, { worksheetId: tab.worksheetId, row, details });
    if (attempts.size > REMEMBER) attempts.delete(attempts.keys().next().value);
    const [year, month, day] = details.date.split('-').map(Number);
    const values = [`${day}-${MONTHS[month - 1]}-${year}`, details.amount, details.billNumber, details.purpose, details.remarks];
    // One call for the whole row, so a failure can't leave half of it.
    await zoho.sheet(tab.resourceId, {
        method: 'cells.content.set',
        data: values.map((content, i) => ({ worksheet_id: tab.worksheetId, row, column: i + 1, content }))
            .filter((cell) => cell.content || written),
    }, tab.as);
    await addNote(tab, row, expenseId);
    attempts.delete(id);
    return { tab: tab.name, row };
}

module.exports = { DetailsError, readDetails, openTab, addRow, purposes, tabName, sheetFor };
