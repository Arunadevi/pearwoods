# Pearwoods

Website for **Pearwoods**, a homestay in Kodaikanal, Tamil Nadu.

Live site: https://pearwoods-ws.onrender.com/

## What's on the site

It is a single page with these sections:

- **Header** with a "Book now" button that opens the AxisRooms booking engine
- **Rooms and amenities**
- **Gallery** of the house and grounds
- **Birds at Pearwoods**
- **Map** (Google Maps embed)
- **Cab fare** table from towns and airports near Kodaikanal
- **Contact** details in the footer

## How it's built

- [Express 4](https://expressjs.com) serves the page and the static files
- [EJS](https://ejs.co) templates: `views/pages/index.ejs` is assembled from the partials in `views/partials/`
- Bootstrap 3, jQuery and the slick carousel on the front end

```
app.js              Express server, one route: GET /
views/pages/        index.ejs (the page)
views/partials/     header, services (rooms), portfolio (gallery), birds, cab, footer, ...
public/             static files served at the site root: img/, js/, stylesheets/, fonts
```

## Run it locally

Needs Node.js 14 or newer.

```sh
npm install
npm start
```

Then open http://localhost:3001 (or set `PORT` to use another port).

## Editing content

- Room descriptions: `views/partials/services.ejs`
- Gallery photos: `views/partials/portfolio.ejs`, images in `public/img/thumbnails/` and `public/img/resized-h-600/`
- Birds: `views/partials/birds.ejs`
- Cab fares: `views/partials/cab.ejs`
- Booking link and hero text: `views/partials/header.ejs`
- Contact details: `views/partials/footer.ejs`

## Deployment

The site runs as a web service on [Render](https://render.com):

- Build command: `npm install`
- Start command: `npm start`

Render redeploys when changes are pushed to the connected branch.
