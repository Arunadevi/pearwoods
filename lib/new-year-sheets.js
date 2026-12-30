// The March reminder on the Axis bookings page: before each April-March year
// starts, Aruna makes a new bookings sheet and a new accounts sheet. Shown all
// through March (India time) until both are in place.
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
    if (month !== 3) return null;
    const next = workbookName({ year, month: 4 }); // "booking27-28"
    const accountsDone = Boolean(sheets[year]);
    const bookingsDone = await bookingsSheetExists(next);
    if (accountsDone && bookingsDone) return null;
    const yy = (n) => String(n % 100).padStart(2, '0');
    const current = sheets[year - 1];
    return {
        year,
        bookings: {
            done: bookingsDone, name: next, copyFrom: workbookName({ year, month: 3 }),
            firstTab: `apr${yy(year)}`, lastTab: `mar${yy(year + 1)}`,
            folderUrl: `https://workdrive.zoho.com/folder/${BOOKINGS_FOLDER_ID}`,
        },
        accounts: {
            done: accountsDone, name: `Accounts ${yy(year)}-${yy(year + 1)}`, copyFrom: `Accounts ${yy(year - 1)}-${yy(year)}`,
            copyUrl: current ? `https://sheet.zoho.com/sheet/open/${current}` : null,
        },
    };
}

module.exports = { newYearSheets };
