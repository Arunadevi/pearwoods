// Builds the photo gallery from folders on disk.
//
// Every folder inside public/img/gallery becomes one gallery section, and every
// photo inside it is shown. To add photos, drop .jpg/.jpeg/.png/.webp files into
// a folder; to add a section (e.g. breakfast, campfire), create a new folder.
//
// Folder names set the order and the title: "03-views-and-mists" is shown third,
// titled "Views and mists". Photos are shown in filename order.
const fs = require('fs');
const path = require('path');

const GALLERY_DIR = path.join(__dirname, '..', 'public', 'img', 'gallery');
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;

function titleFromFolder(name) {
    const words = name.replace(/^\d+[-_ ]*/, '').replace(/[-_]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function slugFromFolder(name) {
    return name.replace(/^\d+[-_ ]*/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function loadGallery() {
    if (!fs.existsSync(GALLERY_DIR)) return [];
    return fs.readdirSync(GALLERY_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map((folder) => {
            const title = titleFromFolder(folder);
            const photos = fs.readdirSync(path.join(GALLERY_DIR, folder))
                .filter((file) => IMAGE_EXT.test(file))
                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
                .map((file) => {
                    const rel = `${encodeURIComponent(folder)}/${encodeURIComponent(file)}`;
                    return {
                        src: `/img/gallery/${rel}`,
                        thumb: `/thumbs/${rel}`,
                        alt: `${title} at Pearwoods, Kodaikanal`,
                    };
                });
            return { title, slug: slugFromFolder(folder), photos };
        })
        .filter((section) => section.photos.length > 0);
}

// Serves small versions of gallery photos at /thumbs/<folder>/<file>, made on
// first request and kept in memory. Falls back to the full photo if the image
// library is unavailable.
function thumbnailHandler() {
    let sharp = null;
    try {
        sharp = require('sharp');
    } catch (err) {
        console.warn('sharp not available; gallery thumbnails will use full-size photos');
    }
    const cache = new Map();

    return async (req, res, next) => {
        const rel = decodeURIComponent(req.path).replace(/^\/+/, '');
        const file = path.join(GALLERY_DIR, rel);
        if (!file.startsWith(GALLERY_DIR + path.sep) || !IMAGE_EXT.test(file) || !fs.existsSync(file)) {
            return next();
        }
        if (!sharp) return res.sendFile(file);
        try {
            const mtime = fs.statSync(file).mtimeMs;
            let entry = cache.get(file);
            if (!entry || entry.mtime !== mtime) {
                const data = await sharp(file).rotate()
                    .resize({ width: 640, height: 480, fit: 'cover' })
                    .jpeg({ quality: 78, mozjpeg: true })
                    .toBuffer();
                entry = { mtime, data };
                cache.set(file, entry);
            }
            res.set('Cache-Control', 'public, max-age=86400');
            res.type('jpeg').send(entry.data);
        } catch (err) {
            next(err);
        }
    };
}

module.exports = { loadGallery, thumbnailHandler };
