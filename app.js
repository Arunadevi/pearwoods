var express = require('express');
const path = require('path');
const { loadGallery, thumbnailHandler } = require('./lib/gallery');
const { checkinRouter } = require('./lib/checkin');
const { axisBookingsRouter } = require('./lib/axis-bookings');
const { foodbillRouter, guestBill } = require('./lib/foodbill');
const { expensesRouter } = require('./lib/expenses');
const booksLogin = require('./lib/books-login');
const dinnerMenu = require('./data/dinner-menu.json');

var app = express();
const port = process.env.PORT || 3001;
app.set('port', (port));
app.set('trust proxy', 1); // Render's proxy: lets the check-in page see https and the visitor's address
app.use(express.static(path.join(__dirname, './public')));
app.use('/thumbs', thumbnailHandler());
// Browser-side photo compression for the check-in and expenses pages.
app.use('/vendor/browser-image-compression', express.static(
    path.join(__dirname, 'node_modules/browser-image-compression/dist')));
// Reads the amount and bill number off expense bills in the browser; see public/js/bill-reader.js.
const READER_FILES = { maxAge: '7d' };
app.use('/vendor/tesseract/core', express.static(path.join(__dirname, 'node_modules/tesseract.js-core'), READER_FILES));
app.use('/vendor/tesseract/eng', express.static(path.join(__dirname, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int'), READER_FILES));
app.use('/vendor/tesseract', express.static(path.join(__dirname, 'node_modules/tesseract.js/dist'), READER_FILES));
// views is directory for all template files
app.set('views', __dirname + '/views');
app.set('view engine', 'ejs');
app.get('/', (req, res) => res.render('pages/index', { gallery: loadGallery() }));
app.get('/menu', (req, res) => res.render('pages/dinner-menu', { menu: dinnerMenu }));
app.get('/dinner-menu', (req, res) => res.redirect(301, '/menu'));
// Secret staff page; see lib/checkin.js.
app.use('/checkin/:key', checkinRouter());
// Secret staff page that starts the Axis bookings task; see lib/axis-bookings.js.
app.use('/bookings/:key', axisBookingsRouter());
// Secret staff page for guests' food bills, and the bill link guests get; see lib/foodbill.js.
app.use('/foodbill/:key', foodbillRouter());
app.get('/bill/:token.pdf', guestBill);
// Secret staff page for uploading the day's bills; see lib/expenses.js.
app.use('/expenses/:key', expensesRouter());
app.get(booksLogin.CALLBACK, booksLogin.finish); // where Zoho sends staff back after signing in

app.listen(port, () => console.log(`Listening on port ${port}`))
