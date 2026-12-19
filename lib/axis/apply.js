// Writes a plan's steps to the Zoho Sheet room calendar.
const zoho = require('./zoho');
const { address } = require('./calendar');

function rangeOf(top, left, bottom, right) {
    const a = address(top, left);
    const b = address(bottom, right);
    return a === b ? a : `${a}:${b}`;
}

async function clearBlock(resourceId, worksheetId, step) {
    const { top, left, bottom, right } = step.block;
    const range = rangeOf(top, left, bottom, right);
    const format = [];
    if (range.includes(':')) format.push({ worksheet_id: worksheetId, range, merge_cell: 'unmerge' });
    format.push({ worksheet_id: worksheetId, range, fill_color: '#ffffff' });
    await zoho.sheet(resourceId, { method: 'ranges.format.set', format_json: format });
    const cells = [];
    for (let r = top; r <= bottom; r++) for (let c = left; c <= right; c++) cells.push({ worksheet_id: worksheetId, row: r, column: c, content: '-' });
    for (let i = 0; i < cells.length; i += 50) {
        await zoho.sheet(resourceId, { method: 'cells.content.set', data: cells.slice(i, i + 50) });
    }
    // Always with a range: without one Zoho clears every note on the tab.
    await zoho.sheet(resourceId, {
        method: 'range.note.clear', worksheet_id: worksheetId,
        start_row: String(top), start_column: String(left), end_row: String(bottom), end_column: String(right),
    });
}

async function writeBooking(resourceId, worksheetId, step) {
    const range = rangeOf(step.row, step.startCol, step.row, step.endCol);
    const format = [];
    if (range.includes(':')) format.push({ worksheet_id: worksheetId, range, merge_cell: 'merge_range' });
    format.push({ worksheet_id: worksheetId, range, fill_color: step.color });
    await zoho.sheet(resourceId, { method: 'ranges.format.set', format_json: format });
    await zoho.sheet(resourceId, {
        method: 'cells.content.set',
        data: [{ worksheet_id: worksheetId, row: step.row, column: step.startCol, content: step.text }],
    });
    await zoho.sheet(resourceId, {
        method: 'cell.note.set', worksheet_id: worksheetId,
        row: String(step.row), column: String(step.startCol), note: step.note,
    });
}

// Runs every step. Returns { done: [messageId...], failed: { messageId: error } }.
// A mail whose steps fail is left unread so it comes up again next time.
async function applySteps(resourceId, steps) {
    const ids = await zoho.worksheetIds(resourceId);
    const failed = {};
    for (const step of steps) {
        if (failed[step.messageId]) continue; // don't half-finish a mail further
        const worksheetId = ids[step.tab];
        try {
            if (!worksheetId) throw new Error(`no "${step.tab}" tab`);
            if (step.action === 'clear') await clearBlock(resourceId, worksheetId, step);
            else await writeBooking(resourceId, worksheetId, step);
            step.done = true;
        } catch (err) {
            failed[step.messageId] = err.message;
        }
    }
    return { failed };
}

module.exports = { applySteps, rangeOf };
