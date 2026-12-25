// The address of a guest's bill: /bill/<token>.pdf.
//
// The token is the bill itself, compressed and encrypted, so the guest's link
// opens without signing in and keeps working after website restarts, with
// nothing to look up. The key comes from CHECKIN_KEY; changing that ends old links.
const crypto = require('crypto');
const zlib = require('zlib');

// Phrases that bills are full of, so links stay short. Never edit this text:
// links already sent to guests need exactly the same one to open.
const PHRASES = Buffer.from('Idli Dosa Gobi 65 Chicken 65 Chicken Varuval Chicken Sukka Plain Rice Ghee Rice '
    + 'Jeera Rice Chappathi Curd Rice Dal Tadka Mix Veg Kuruma Paneer Butter Masala Chicken Curry '
    + 'Kaadai Curry (quail) Egg Curry Karuvaatu Kuzhambu Boiled Egg Omelette Sunny Side Up Egg Bhurji '
    + 'Tea Coffee Masala Tea Boost Milk ","33AHTPA2460L1ZA",2.5,2.5],"2026-12-2027-01-",1],[0,",2],[1,"');

function key() {
    return crypto.createHash('sha256').update(`pearwoods-bill-link:${process.env.CHECKIN_KEY}`).digest();
}

function sealBill(bill) {
    const plain = zlib.deflateRawSync(JSON.stringify([
        1, bill.name, bill.rooms.join('-'), bill.from, bill.checkOut, bill.issued,
        bill.gst ? [bill.gst.gstin, bill.gst.cgst, bill.gst.sgst] : 0,
        bill.lines.map((l) => [l.date, l.name, l.price, l.qty]),
        ...(bill.number ? [bill.number, bill.roundOff] : []),
    ]), { level: 9, dictionary: PHRASES });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

// The bill in a token, or null if it isn't one of ours.
function openBill(token) {
    if (!process.env.CHECKIN_KEY) return null;
    try {
        const raw = Buffer.from(token, 'base64url');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12), { authTagLength: 16 });
        decipher.setAuthTag(raw.subarray(12, 28));
        const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
        const [, name, rooms, from, checkOut, issued, gst, lines, number, roundOff] = JSON.parse(
            zlib.inflateRawSync(plain, { dictionary: PHRASES }).toString());
        return {
            name, rooms: rooms.split('-'), from, checkOut, issued,
            gst: gst ? { gstin: gst[0], cgst: gst[1], sgst: gst[2] } : null,
            lines: lines.map(([date, item, price, qty]) => ({ date, name: item, price, qty })),
            number, roundOff,
        };
    } catch (err) {
        return null;
    }
}

module.exports = { sealBill, openBill };
