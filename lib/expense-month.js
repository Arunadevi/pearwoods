// The expenses page's monthly view: reads a month's purchases tab from the
// accounts sheet (see lib/expense-sheet.js), as the person signed in to Zoho,
// and groups the bills by purpose. The whole sheet is downloaded as xlsx,
// because the expense IDs are in cell notes.
const ExcelJS = require('exceljs');
const { withoutSheetExtras, cellText } = require('./bookings');
const { readNotes } = require('./axis/calendar');
const { tabName, sheetFor } = require('./expense-sheet');
const { sheets } = require('../data/expenses-sheet.json');

const DOWNLOAD_URL = process.env.ZOHO_DOWNLOAD_URL || 'https://download.zoho.com';
const NO_PURPOSE = 'No purpose';
const EXPENSE_ID = /EXP-\d{8}-\d{2,}/;

// "2026-12" for every month from April of the first sheet up to this one, newest first.
function monthsUpTo(today) {
    const months = [];
    Object.keys(sheets).forEach((start) => {
        for (let i = 0; i < 12; i++) {
            const month = `${Number(start) + (i > 8 ? 1 : 0)}-${String(((i + 3) % 12) + 1).padStart(2, '0')}`;
            if (month <= today.slice(0, 7)) months.push(month);
        }
    });
    return months.sort().reverse();
}

async function downloadSheet(resourceId, as) {
    let res;
    try {
        res = await fetch(`${DOWNLOAD_URL}/v1/workdrive/download/${resourceId}`, {
            headers: { Authorization: `Zoho-oauthtoken ${await as()}` }, signal: AbortSignal.timeout(30000),
        });
    } catch (err) {
        throw new Error(`Couldn't reach Zoho (${err.message}).`);
    }
    if (res.status === 401 || res.status === 403) {
        throw new Error('This Zoho account can\'t open the accounts sheet. Check that it is shared with this account, or sign out of Zoho and sign in again.');
    }
    if (!res.ok) throw new Error(`Zoho answered ${res.status}.`);
    return Buffer.from(await res.arrayBuffer());
}

const valueOf = (cell) => (cell.value && typeof cell.value === 'object' && 'result' in cell.value ? cell.value.result : cell.value);

// Dates come back as midnight UTC. Anything typed as text is shown as it is.
function dateText(cell) {
    const value = valueOf(cell);
    if (!(value instanceof Date)) return cellText(cell.value).trim();
    return value.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

function amountOf(cell) {
    const value = valueOf(cell);
    return typeof value === 'number' ? value : Number(cellText(cell.value).replace(/[₹,\s]/g, '')) || 0;
}

const paise = (list) => Math.round(list.reduce((sum, bill) => sum + bill.amount, 0) * 100) / 100;

// Groups a tab's bills: { total, count, groups: [{ purpose, total, bills }] }, biggest purpose first.
async function readMonth(buffer, month) {
    const name = tabName(`${month}-01`);
    const notes = (await readNotes(buffer))[name.toLowerCase()] || {};
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await withoutSheetExtras(buffer));
    const tab = workbook.worksheets.find((ws) => ws.name.trim().toLowerCase() === name.toLowerCase());
    if (!tab) throw new Error(`The accounts sheet has no "${name}" tab.`);

    const bills = [];
    tab.eachRow((row, number) => {
        const text = (column) => cellText(row.getCell(column).value).trim();
        // Notes further down in Remarks aren't bills.
        if (number === 1 || ![1, 2, 3, 4].some((column) => text(column) || valueOf(row.getCell(column)) instanceof Date)) return;
        const id = (notes[`A${number}`] || '').match(EXPENSE_ID);
        bills.push({
            row: number, date: dateText(row.getCell(1)), amount: amountOf(row.getCell(2)),
            billNumber: text(3) === '-' ? '' : text(3), purpose: text(4) || NO_PURPOSE, remarks: text(5), id: id && id[0],
        });
    });
    const byPurpose = new Map();
    bills.forEach((bill) => {
        if (!byPurpose.has(bill.purpose)) byPurpose.set(bill.purpose, []);
        byPurpose.get(bill.purpose).push(bill);
    });
    const groups = [...byPurpose].map(([purpose, list]) => ({ purpose, total: paise(list), bills: list }))
        .sort((a, b) => b.total - a.total);
    return { total: paise(bills), count: bills.length, groups, tab: name };
}

async function loadMonth(month, as) {
    return readMonth(await downloadSheet(sheetFor(`${month}-01`), as), month);
}

// Every bill in the sheet that has an expense ID in its note: Map of ID ->
// { tab, row }. date picks the year's sheet.
async function enteredRows(date, as) {
    const notes = await readNotes(await downloadSheet(sheetFor(date), as));
    const rows = new Map();
    Object.entries(notes).forEach(([tab, cells]) => Object.entries(cells).forEach(([ref, note]) => {
        const id = (note.match(EXPENSE_ID) || [])[0];
        if (id && !rows.has(id)) {
            rows.set(id, { tab: tab.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()), row: Number(ref.replace(/\D/g, '')) });
        }
    }));
    return rows;
}

module.exports = { downloadSheet, monthsUpTo, loadMonth, readMonth, enteredRows };
