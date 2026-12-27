// Writes the guest pages (home and menu) as plain files to dist/, for hosting
// on Cloudflare Pages. The staff pages need the server in app.js, so their
// addresses forward to it. See "Deployment" in README.md.
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const { loadGallery } = require('../lib/gallery');
const { galleryThumbnail } = require('../lib/thumbnail');
const menu = require('../data/dinner-menu.json');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DIST = path.join(ROOT, 'dist');
const STAFF_ORIGIN = (process.env.STAFF_ORIGIN || 'https://pearwoods-ws.onrender.com').replace(/\/+$/, '');

async function writePage(file, template, data) {
    const html = await ejs.renderFile(path.join(ROOT, 'views', 'pages', template), data);
    fs.writeFileSync(path.join(DIST, file), html);
}

async function writeThumbnails(gallery) {
    for (const photo of gallery.flatMap((section) => section.photos)) {
        const target = path.join(DIST, decodeURIComponent(photo.thumb));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, await galleryThumbnail(path.join(PUBLIC, decodeURIComponent(photo.src))));
    }
}

async function build() {
    fs.rmSync(DIST, { recursive: true, force: true });
    fs.cpSync(PUBLIC, DIST, { recursive: true });

    const gallery = loadGallery();
    await writePage('index.html', 'index.ejs', { gallery });
    await writePage('menu.html', 'dinner-menu.ejs', { menu });
    await writePage('404.html', 'not-found.ejs', {});
    await writeThumbnails(gallery);

    fs.writeFileSync(path.join(DIST, '_redirects'), [
        '/dinner-menu /menu 301',
        `/checkin/* ${STAFF_ORIGIN}/checkin/:splat 302`,
        `/bookings/* ${STAFF_ORIGIN}/bookings/:splat 302`,
        `/foodbill/* ${STAFF_ORIGIN}/foodbill/:splat 302`,
        `/expenses/* ${STAFF_ORIGIN}/expenses/:splat 302`,
        `/bill/* ${STAFF_ORIGIN}/bill/:splat 302`, // bill links guests already have
        `/zoho-login/* ${STAFF_ORIGIN}/zoho-login/:splat 302`,
        '',
    ].join('\n'));
    console.log(`Built ${path.relative(ROOT, DIST)}/`);
}

build().catch((err) => {
    console.error(err);
    process.exit(1);
});
