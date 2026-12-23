// The small gallery photo, used by the server (lib/gallery.js) and the static
// build (scripts/build-static.js).
const sharp = require('sharp');

function galleryThumbnail(file) {
    return sharp(file).rotate()
        .resize({ width: 640, height: 480, fit: 'cover' })
        .jpeg({ quality: 78, mozjpeg: true })
        .toBuffer();
}

module.exports = { galleryThumbnail };
