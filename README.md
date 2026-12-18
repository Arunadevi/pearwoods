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

## Deployment

The site runs as a web service on [Render](https://render.com):

- Build command: `npm install`
- Start command: `npm start`

Render redeploys when changes are pushed to the connected branch.
