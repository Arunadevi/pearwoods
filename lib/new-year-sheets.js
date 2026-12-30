// The reminder on the Axis bookings page to make next year's sheets, before
// each April-March year starts. The bookings sheet is asked for from 1 February,
// because mails for stays from April can't be entered without it; the accounts
// sheet from 1 March. Each one is left out once it is in place (India time).
const { todayInIndia, workbookName, findWorkbookId, BOOKINGS_FOLDER_ID } = require('./bookings');
const { sheets } = require('../data/expenses-sheet.json');

const WAIT_MS = 4000; // the page shouldn't hang on a slow Zoho
const found = new Set(); // bookings sheets already seen in WorkDrive

// True once the sheet is in the WorkDrive folder. If Zoho can't say, it counts
// as missing, so the reminder stays.
async function bookingsSheetExists(name) {
    if (found.has(name)) return true;
    let timer;
    const tooSlow = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Zoho WorkDrive took too long.')), WAIT_MS);
    });
    try {
        await Promise.race([findWorkbookId(name), tooSlow]);
        found.add(name);
        return true;
    } catch (err) {
        console.error('New year sheets reminder:', err.message);
        return false;
    } finally {
        clearTimeout(timer);
    }
}

// What the reminder says, or null when there is nothing to remind about.
async function newYearSheets(now = new Date()) {
    const { year, month } = todayInIndia(now);
    if (month !== 2 && month !== 3) return null;
    const yy = (n) => String(n % 100).padStart(2, '0');
    const name = workbookName({ year, month: 4 }); // "booking27-28"
    const current = sheets[year - 1];

    const bookings = await bookingsSheetExists(name) ? null : {
        name, copyFrom: workbookName({ year, month: 3 }),
        firstTab: `apr${yy(year)}`, lastTab: `mar${yy(year + 1)}`,
        folderUrl: `https://workdrive.zoho.com/folder/${BOOKINGS_FOLDER_ID}`,
    };
    const accounts = month !== 3 || sheets[year] ? null : {
        name: `Accounts ${yy(year)}-${yy(year + 1)}`, copyFrom: `Accounts ${yy(year - 1)}-${yy(year)}`,
        copyUrl: current ? `https://sheet.zoho.com/sheet/open/${current}` : null,
    };
    return bookings || accounts ? { year, bookings, accounts } : null;
}

module.exports = { newYearSheets };
