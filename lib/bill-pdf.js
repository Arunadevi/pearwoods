// Makes the food bill PDF: items under each date, then the total (with CGST
// and SGST added on top for a GST bill).
const path = require('path');
const PDFDocument = require('pdfkit');

const LOGO = path.join(__dirname, '../public/img/logo.png');
const FONT = path.join(__dirname, 'fonts/NotoSans-Regular.ttf'); // the built-in PDF fonts have no rupee sign
const BOLD = path.join(__dirname, 'fonts/NotoSans-Bold.ttf');
const GREEN = '#5f7d0e';
const INK = '#2f3430';
const GREY = '#6b706b';

const LEFT = 50;
const RIGHT = 545; // A4 is 595 points wide
const BOTTOM = 770;
const COLUMNS = { rate: 330, qty: 400, amount: 455 }; // left edges; numbers are right-aligned in them
const WIDTHS = { rate: 60, qty: 45, amount: RIGHT - 455 };

const roundPaise = (n) => Math.round(n * 100 + 1e-6) / 100;

// gst = { gstin, cgst, sgst } (percentages) or null for a bill without GST.
function billTotals(lines, gst) {
    const items = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
    const cgst = gst ? roundPaise(items * gst.cgst / 100) : 0;
    const sgst = gst ? roundPaise(items * gst.sgst / 100) : 0;
    return { items, cgst, sgst, total: roundPaise(items + cgst + sgst) };
}

// 1234.5 -> "₹1,234.50", 1234 -> "₹1,234"
function rupees(n, paise = !Number.isInteger(n)) {
    return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: paise ? 2 : 0, maximumFractionDigits: 2 })}`;
}

function dateText(iso, options = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) {
    return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-IN', { ...options, timeZone: 'UTC' });
}

// [{ date, lines, total }], oldest day first.
function byDate(lines) {
    return [...new Set(lines.map((l) => l.date))].sort().map((date) => {
        const own = lines.filter((l) => l.date === date);
        return { date, lines: own, total: own.reduce((sum, l) => sum + l.price * l.qty, 0) };
    });
}

// bill = { name, rooms, from, checkOut, issued, gst, lines } and, for a bill
// entered in Zoho Books, its invoice number and roundOff (Books' total less ours).
function billPdf(bill) {
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: LEFT, info: { Title: 'Pearwoods food bill', Author: 'Pearwoods' } });
        const chunks = [];
        doc.on('data', (chunk) => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);

        const money = (n) => rupees(n, !!bill.gst);
        let y = 0;
        const text = (value, x, options = {}) => {
            doc.font(options.bold ? BOLD : FONT).fontSize(options.size || 10).fillColor(options.color || INK)
                .text(value, x, options.y || y, { lineBreak: false, ...options.box });
        };
        const right = (value, column, options = {}) => text(value, COLUMNS[column], {
            ...options, box: { width: WIDTHS[column], align: 'right' },
        });
        const rule = (color, at = y) => doc.moveTo(LEFT, at).lineTo(RIGHT, at).lineWidth(0.7).strokeColor(color).stroke();
        const tableHead = () => {
            text('Item', LEFT, { color: GREY, size: 9 });
            right('Rate', 'rate', { color: GREY, size: 9 });
            right('Qty', 'qty', { color: GREY, size: 9 });
            right('Amount', 'amount', { color: GREY, size: 9 });
            y += 17;
            rule('#cfd4c4');
            y += 9;
        };
        const room = (height) => { // start a new page when the next block won't fit
            if (y + height <= BOTTOM) return;
            doc.addPage();
            y = LEFT;
            tableHead();
        };

        // Heading
        doc.image(LOGO, LEFT, 42, { height: 58 });
        text('Pearwoods', 112, { y: 40, size: 20, bold: true, color: GREEN });
        text('Off MM Street, Building Society, Opp. Fathima Church,', 112, { y: 68, size: 9, color: GREY });
        text('Kodaikanal, Tamil Nadu 624 101', 112, { y: 81, size: 9, color: GREY });
        text('Front desk: +91 75500 22172  ·  admin@pearwoods.com', 112, { y: 94, size: 9, color: GREY });
        if (bill.gst) text(`GSTIN: ${bill.gst.gstin}`, 112, { y: 107, size: 9, bold: true });
        text(bill.gst ? 'Food bill (GST)' : 'Food bill', 345, { y: 42, size: 16, bold: true, box: { width: 200, align: 'right' } });
        y = 130;
        rule(GREEN);

        // Guest
        y = 143;
        const detail = (label, value, x, width) => {
            text(label, x, { size: 9, color: GREY });
            text(value, x, { y: y + 13, size: 11, bold: true, box: { width, height: 16, ellipsis: true } });
        };
        detail('Guest', bill.name, LEFT, 180);
        detail(bill.rooms.length > 1 ? 'Rooms' : 'Room', bill.rooms.join(', '), 240, 75);
        const short = { day: 'numeric', month: 'short', year: 'numeric' };
        detail('Stay', `${dateText(bill.from, short)} to ${dateText(bill.checkOut, short)}`, 320, 160);
        y += 38;
        text(`Bill date: ${dateText(bill.issued, short)}`, LEFT, { size: 9, color: GREY });
        text(bill.number ? `Invoice no: ${bill.number}` : `Bill no: ${bill.from.replace(/-/g, '')}-${bill.rooms.join('-')}`, 320, { size: 9, color: GREY });
        y += 28;
        tableHead();

        // Items under each date
        byDate(bill.lines).forEach((day) => {
            room(60);
            text(dateText(day.date), LEFT, { bold: true, color: GREEN });
            y += 19;
            day.lines.forEach((line) => {
                room(17);
                text(line.name, LEFT + 10, { box: { width: 260, height: 14, ellipsis: true } });
                right(money(line.price), 'rate');
                right(String(line.qty), 'qty');
                right(money(line.price * line.qty), 'amount');
                y += 17;
            });
            room(24);
            text('Day total', COLUMNS.rate, { size: 9, color: GREY, y: y + 1 });
            right(money(day.total), 'amount', { bold: true });
            y += 19;
            rule('#e7e9e0');
            y += 9;
        });

        // Totals
        const totals = billTotals(bill.lines, bill.gst);
        room(bill.gst ? 120 : 60);
        y += 4;
        if (bill.gst) {
            [['Food total', totals.items], [`CGST ${bill.gst.cgst}%`, totals.cgst], [`SGST ${bill.gst.sgst}%`, totals.sgst],
                ...(bill.roundOff ? [['Round off', bill.roundOff]] : [])]
                .forEach(([label, value]) => {
                    text(label, COLUMNS.rate);
                    right(money(value), 'amount');
                    y += 17;
                });
            y += 4;
        }
        doc.rect(COLUMNS.rate - 10, y - 4, RIGHT - COLUMNS.rate + 10, 28).fill('#eef3e0');
        text('Total', COLUMNS.rate, { size: 13, bold: true });
        right(money(roundPaise(totals.total + (bill.roundOff || 0))), 'amount', { size: 13, bold: true });
        y += 42;
        text('Thank you for staying with us!', LEFT, { color: GREY });
        doc.end();
    });
}

module.exports = { billPdf, billTotals, byDate, rupees, dateText };
