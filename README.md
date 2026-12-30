# Pearwoods

Website for **Pearwoods**, a homestay in Kodaikanal, Tamil Nadu.

Live site: https://pearwoods-ws.onrender.com/

## What's on the site

The home page has these sections:

- **Header** with a "Book now" button that opens the AxisRooms booking engine
- **Rooms and amenities**
- **Gallery** of the rooms, house, views and dining, filterable by section
- **Dinner** call-out linking to the menu page
- **Birds at Pearwoods**
- **Map** (Google Maps embed)
- **Contact** details in the footer

A separate **menu** page (breakfast and dinner) lives at `/menu`; the old `/dinner-menu` address redirects there.

## How it's built

- [Express 4](https://expressjs.com) serves the page and the static files
- [EJS](https://ejs.co) templates: `views/pages/index.ejs` is assembled from the partials in `views/partials/`
- Bootstrap 3, jQuery and the slick carousel on the front end

```
app.js              Express server: GET /, GET /menu (/dinner-menu redirects), gallery thumbnails at /thumbs/...
lib/gallery.js      reads the gallery folders and makes thumbnails
data/               dinner-menu.json (the menu items and prices)
views/pages/        index.ejs (home page), dinner-menu.ejs
views/partials/     header, sidebar, services (rooms), portfolio (gallery), birds, footer, ...
public/             static files served at the site root: img/, js/, stylesheets/, fonts
```

## Run it locally

Needs Node.js 18.17 or newer.

```sh
npm install
npm start
```

Then open http://localhost:3001 (or set `PORT` to use another port).

## Editing content

- Room descriptions: `views/partials/services.ejs`
- Gallery photos: see "Adding gallery photos" below
- Menu: edit `data/dinner-menu.json` (name, price in rupees, `type` is `veg`, `egg` or `non-veg`, optional `description`)
- Birds: `views/partials/birds.ejs`
- Booking link and hero text: `views/partials/header.ejs`
- Contact details: `views/partials/footer.ejs`

## Adding gallery photos

Each folder in `public/img/gallery/` is one section of the gallery, and every photo in it is shown. No code changes are needed.

- **Add photos to a section:** copy `.jpg`, `.png` or `.webp` files into its folder. They're shown in filename order (`01.jpg`, `02.jpg`, ...).
- **Add a new section** (breakfast, campfire, parking, mists...): create a folder such as `07-breakfast`. The number sets the order and the rest becomes the title ("Breakfast"). Use dashes between words: `08-campfire-nights` shows as "Campfire nights".
- **Remove a photo or section:** delete the file or folder.

Keep photos to about 1600 pixels on the long side so the page stays quick; thumbnails are made automatically.

The current photos (Dec 2026) are the property photos from the Pearwoods MakeMyTrip listing.

## Check-in page (staff only)

A hidden page at `/checkin/<CHECKIN_KEY>` asks staff to sign in with the Mega
email and password. Once signed in, it lists today's check-ins from the
bookings Zoho Sheet (guest, booking source, room) with a photo uploader for
each guest's ID. Photos are compressed in the browser (about 100 KB, 1600 px,
photo details kept), saved to Mega in the shared `pearwoods IDs` folder under `<year>/<month>`
(e.g. `pearwoods IDs/2026/Dec`; set `MEGA_IDS_FOLDER` to use another folder name) and
named `day-room-name` (e.g. `19-room13-Kris.jpg`; a second photo becomes
`19-room13-Kris-2.jpg`). A guest with several rooms shows once, with the rooms
clubbed together: `19-room13-14-Kris.jpg`. A thumbnail shows once the upload succeeds.

The page reads the sheet named `bookingYY-YY` for the current April-March year
(`booking26-27`), the tab for this month (`dec26`) and today's column (India
time). A check-in is a filled cell that starts its stay; a cell merged across
two room rows lists both rooms. The code is in `lib/checkin.js`,
`lib/bookings.js` and `lib/mega.js`.

The Mega password is only used to sign in and is never stored. Each phone
then stays signed in for 30 days, also across website restarts: the Mega
session (not the password) is kept in a cookie, encrypted with a key derived
from `CHECKIN_KEY`. "Sign out" ends the session at Mega too. Changing
`CHECKIN_KEY` signs everyone out. After 5 wrong passwords from one address,
sign-in pauses for 15 minutes.

It needs these environment variables on Render (Environment tab):

| Variable | What it is |
| --- | --- |
| `CHECKIN_KEY` | The secret part of the page address. Use a long random string. Without it the page doesn't exist. |
| `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN` | Read access to the bookings sheet in WorkDrive (see below). |
| `BOOKINGS_FOLDER_ID` | Optional. WorkDrive folder holding the booking sheets, if it moves. |

**Getting the Zoho keys (once):**

1. Go to [api-console.zoho.com](https://api-console.zoho.com), signed in as admin@pearwoods.com, and choose **Add Client → Self Client → Create**.
2. Copy the **Client ID** and **Client Secret** (Client Secret tab).
3. On the **Generate Code** tab, enter the scope `WorkDrive.files.READ,ZohoFiles.files.READ`, pick 10 minutes, any description, and press **Create**. Copy the code.
4. Within 10 minutes, swap the code for a refresh token (Terminal on Mac, or Command Prompt on Windows):

   ```
   curl -X POST "https://accounts.zoho.com/oauth/v2/token" -d grant_type=authorization_code -d client_id=CLIENT_ID -d client_secret=CLIENT_SECRET -d code=CODE
   ```

   Copy the `refresh_token` from the answer. It doesn't expire.

To try the page locally without Zoho, download the sheet as .xlsx and set
`BOOKINGS_XLSX_FILE=/path/to/booking26-27.xlsx`.

## Food bill page (staff only)

A hidden page at `/foodbill/<CHECKIN_KEY>`, with the same Mega sign-in as the
check-in page (signing in on either covers both). It lists every occupied room
from the bookings sheet, plus guests checking out today, and staff add items
from the menu for each day of the stay. A guest with several rooms gets one bill.

- **Where bills are kept:** the `foodbill` folder in Mega next to
  `pearwoods IDs`, own or shared (set `MEGA_BILLS_FOLDER` for another name). The
  page never makes this folder: share it, with full access, with every Mega
  account staff use. Without it the page shows a message and saves nothing.
  Bills still in an older `pearwoods IDs/foodbill` are shown too, and move when
  they are next saved. Each bill is `checkin date-room-name.json` with its
  latest PDF beside it.
- **Prices** come from `data/dinner-menu.json` and are fixed on the bill when
  the item is added.
- **Prepare bill / Prepare GST bill** makes the PDF: items under each date and
  the total. The GST number and rates are in `data/gst.json`; GST is added on
  top of menu prices.
- **Share PDF** opens the phone's or computer's own share menu with the PDF
  attached; pick WhatsApp and then the guest. It's hidden in browsers that can't
  share files. **Download PDF** always works.
- **Close bill** deletes the bill and its PDF from Mega (to the Rubbish Bin when
  Mega allows it). Until then a bill stays listed, even after the guest is gone
  from the sheet. A link already sent to the guest keeps working.

**GST bills in Zoho Books (optional).** With `ZOHO_BOOKS_ORG_ID` set on Render,
"Prepare GST bill" makes a draft invoice in Zoho Books and puts its invoice
number on the PDF. "Close bill" asks how the guest paid (cash, UPI, card), marks
the invoice sent and records the payment, and only then deletes the bill from
Mega. If Zoho Books refuses, the reason is shown and the bill stays. Bills
without GST never go to Books; preparing one deletes that guest's draft invoice.
All invoices are under one customer, "Food bill guests" (`ZOHO_BOOKS_CUSTOMER`
for another name), with the guest and room in the notes. UPI is recorded as a
bank transfer.

- `ZOHO_BOOKS_ORG_ID`: the Organization ID, in Zoho Books under your
  organization's name at the top right.
- `ZOHO_BOOKS_ACCOUNT_ID`: the bank account that payments are deposited to. In
  Zoho Books, open the account under Banking and copy the long number after
  `/banking/` in the address. Without it, payments go to Undeposited Funds.
- The Zoho key needs the Books scopes. Make a new code and refresh token as in
  "Getting the Zoho keys" above, with every scope the staff pages use:
  `WorkDrive.files.READ,ZohoFiles.files.READ,ZohoMail.accounts.READ,ZohoMail.messages.ALL,ZohoSheet.dataAPI.READ,ZohoSheet.dataAPI.UPDATE,ZohoBooks.settings.READ,ZohoBooks.contacts.READ,ZohoBooks.contacts.CREATE,ZohoBooks.invoices.READ,ZohoBooks.invoices.CREATE,ZohoBooks.invoices.UPDATE,ZohoBooks.invoices.DELETE,ZohoBooks.customerpayments.CREATE`
- Zoho Books must have GST turned on, with a tax at the rate in `data/gst.json`.

**Closed bills in the sales sheet.** With the Zoho sign-in below set up, "Close
bill" also asks how the guest paid for bills without GST, and adds every closed bill
under the last row of the month's sales tab ("Dec S") in the accounts sheet: closing
date, bill total, Food, guest, booking source, and Cash or Online (UPI and card). A
note on the date names the bill and any invoice. If the sheet can't be reached the bill
stays open; closing it again doesn't add a second row. The sheet for each April-March
year is in `data/expenses-sheet.json`, shared with the expenses page.

**Entries under each person's name (optional).** Entries are normally made as the
user whose Zoho key is on Render. To have staff sign in to Zoho themselves on the
food bill page, so Zoho Books shows who made each invoice and payment:

1. In [api-console.zoho.com](https://api-console.zoho.com), choose **Add Client →
   Server-based Applications**. Homepage: `https://pearwoods-ws.onrender.com`.
   Authorized redirect URI: `https://pearwoods-ws.onrender.com/zoho-login/callback`.
2. On Render, set `ZOHO_LOGIN_CLIENT_ID` and `ZOHO_LOGIN_CLIENT_SECRET` to that
   client's ID and secret. Keep the other Zoho keys: the bookings sheet uses them.
3. In Zoho Books, under **Settings → Users & Roles**, add each person with a role
   that can view, create, edit and delete invoices, record customer payments and
   view contacts and taxes.

Each phone stays signed in for 30 days, in an encrypted cookie. GST bills, and
closing any bill, then need this sign-in. Everyone who closes bills needs edit access
to the accounts sheet.

The PDF's address (`/bill/....pdf`) holds the bill itself, encrypted, so it opens
without signing in. Changing `CHECKIN_KEY` ends old links. The code is in
`lib/foodbill.js`, `lib/food-bills.js`, `lib/stays.js`, `lib/bill-pdf.js`, `lib/bill-link.js`,
`lib/books.js`, `lib/books-login.js` and `lib/sales-sheet.js`.

## Expenses page (staff only)

A hidden page at `/expenses/<CHECKIN_KEY>`, with the same Mega sign-in as the
other two, for uploading the day's bills. Each photo is trimmed to the edges of
the bill and compressed (about 200 KB, 2000 px) in the browser, then shown as a
preview; **Adjust trim** changes the edges by hand. A photo of several bills is
split, and each bill gets its own preview, details, file and sheet row. **Another
bill in this photo** adds one that wasn't found, such as bills that touch. The
upload button works once every preview is ready.

Bills are saved as `Dec/EXP-20261226-01.jpg`, numbered through the day
(India time), in the `expenses` folder in Mega next to `pearwoods IDs`, own or
shared. A new month's folder is made with its first bill
(set `MEGA_EXPENSES_FOLDER` for another name). Only the account that owns
`pearwoods IDs` makes the folder if it's missing; share it, with full access, with
every Mega account staff use. An account that can't see it can't upload, because a
folder of its own would be private to it. Bills already in such a private folder can
be copied to the shared one with a button on the page.

**Accounts sheet.** Photos can be uploaded without any details, and without signing
in to Zoho. "Add to sheet" (`/expenses/<CHECKIN_KEY>/to-sheet`) then lists every bill
that isn't in the sheet yet, from any day, to fill in its amount, purpose, bill
number, date and remarks. They can also be typed while uploading. The amount and bill
number are read off the photo and shown in yellow for staff to check; what isn't clear is
left empty. This runs in the browser with Tesseract (free, about 7 MB fetched once; the
photo isn't sent anywhere for it) and suits printed bills, not handwriting. The rows go into the next free row of the
month's purchases tab (`Dec P`) of the "Accounts YY-YY" Zoho Sheet, as the person
signed in to Zoho on the page. A note on the row's date holds the expense ID,
which is the photo's file name in Mega (`EXP-20261226-01`). Once the row is added,
the photo is renamed `EXP-20261226-01-sheeted.jpg`, which takes it off the list;
an account without full access to the folder can't rename it, so the page also looks
for expense IDs in the sheet, and marks those photos when an account that can opens
the page. Trying again after a failure
doesn't add a second photo or row.

**By month.** "See expenses by month" (`/expenses/<CHECKIN_KEY>/month`) shows a
month's tab grouped by purpose, with a total for each purpose and the month, and a
link to each photo. Rows typed straight into the sheet are included, without a photo.

- Zoho sign-in needs `ZOHO_LOGIN_CLIENT_ID` and `ZOHO_LOGIN_CLIENT_SECRET`, as under
  "Entries under each person's name" above. One sign-in covers this page and the
  food bill page. Without them, bills are only saved in Mega.
- Share the sheet, with edit access, with each person's Zoho account.
- `data/expenses-sheet.json` holds the purposes (keep them the same as the sheet's
  dropdown) and the sheet's ID for each April-March year. Add the new sheet there
  every April: the ID is the part of its address after `/open/`.
  The Axis bookings page (`/bookings/<CHECKIN_KEY>`) shows a reminder to create
  next year's sheets: `bookingYY-YY` from 1 February until it is in the WorkDrive
  folder, and the accounts sheet from 1 March until its ID is in this file. Both
  stop on 1 April.

The code is in `lib/expenses.js`, `lib/expense-sheet.js`, `lib/expense-month.js`,
`lib/books-login.js`, `public/js/expenses.js`, `public/js/expense-details.js`,
`public/js/expenses-to-sheet.js`, `public/js/bill-edges.js` (finds the bill in the photo)
and `public/js/bill-reader.js` (reads it).

## Deployment

The site runs as a web service on [Render](https://render.com):

- Build command: `npm install`
- Start command: `npm start`

Render redeploys when changes are pushed to the connected branch.

### Guest pages on Cloudflare Pages

The home page and menu don't need a server, so they can be hosted on Cloudflare
Pages, where nothing goes to sleep. `npm run build:static` writes them to `dist/`
with ready-made thumbnails. Cloudflare Pages settings:

- Build command: `npm run build:static`
- Build output directory: `dist`

The staff pages (`/checkin/...`, `/bookings/...`, `/foodbill/...` and `/expenses/...`) and
guests' bill links (`/bill/...`) need the server and stay on
Render. On Cloudflare, those addresses forward to
`https://pearwoods-ws.onrender.com`, so keep the Render service running. If its
address changes, set `STAFF_ORIGIN` in the Cloudflare Pages build variables.

Both hosts redeploy when changes are pushed, so content edits work the same way.
