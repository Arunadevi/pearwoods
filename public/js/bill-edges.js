// Finds the bill in a photo: the largest solid patch of light paper on a
// darker background. findBill(canvas) answers with { x, y, w, h } as fractions
// of the photo, or null when no edges stand out (e.g. paper on a white table,
// or the bill fills the photo), in which case the photo is best left whole.
(function () {
    var SIZE = 240; // long side of the small copy that is examined
    var MARGIN = 0.012; // kept around the bill, so no print is cut off
    var MIN_CONTRAST = 40; // paper must be this much lighter than the background (0-255)

    // Lightness of the least bright colour: white paper is high, coloured
    // or wooden tables are low even when brightly lit.
    function paperLevels(canvas, w, h) {
        var small = document.createElement('canvas');
        small.width = w;
        small.height = h;
        var ctx = small.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(canvas, 0, 0, w, h);
        var data = ctx.getImageData(0, 0, w, h).data;
        var levels = new Uint8Array(w * h);
        for (var i = 0; i < levels.length; i++) levels[i] = Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
        return levels;
    }

    // Otsu's method: splits the levels into the two groups that differ most.
    function split(levels) {
        var counts = new Array(256).fill(0);
        var sum = 0;
        levels.forEach(function (v) { counts[v]++; sum += v; });
        var best = { score: -1 };
        var n = 0;
        var s = 0;
        for (var t = 0; t < 255; t++) {
            n += counts[t];
            s += t * counts[t];
            if (!n || n === levels.length) continue;
            var dark = s / n;
            var light = (sum - s) / (levels.length - n);
            var score = n * (levels.length - n) * (light - dark) * (light - dark);
            if (score > best.score) best = { score: score, dark: dark, light: light };
        }
        return best;
    }

    // True where every (erode) or any (dilate) neighbour is set.
    function morph(mask, w, h, erode) {
        var out = new Uint8Array(mask.length);
        for (var y = 0; y < h; y++) {
            for (var x = 0; x < w; x++) {
                var hits = 0;
                var total = 0;
                for (var dy = -1; dy <= 1; dy++) {
                    for (var dx = -1; dx <= 1; dx++) {
                        if (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
                        total++;
                        hits += mask[(y + dy) * w + x + dx];
                    }
                }
                out[y * w + x] = (erode ? hits === total : hits > 0) ? 1 : 0;
            }
        }
        return out;
    }

    function largestPatch(mask, w, h) {
        var seen = new Uint8Array(mask.length);
        var best = null;
        for (var start = 0; start < mask.length; start++) {
            if (!mask[start] || seen[start]) continue;
            var patch = { area: 0, left: w, right: 0, top: h, bottom: 0 };
            var stack = [start];
            seen[start] = 1;
            while (stack.length) {
                var i = stack.pop();
                var x = i % w;
                var y = (i - x) / w;
                patch.area++;
                patch.left = Math.min(patch.left, x);
                patch.right = Math.max(patch.right, x);
                patch.top = Math.min(patch.top, y);
                patch.bottom = Math.max(patch.bottom, y);
                [x > 0 && i - 1, x < w - 1 && i + 1, y > 0 && i - w, y < h - 1 && i + w].forEach(function (j) {
                    if (j === false || !mask[j] || seen[j]) return;
                    seen[j] = 1;
                    stack.push(j);
                });
            }
            if (!best || patch.area > best.area) best = patch;
        }
        return best;
    }

    window.findBill = function (canvas) {
        var scale = Math.min(1, SIZE / Math.max(canvas.width, canvas.height));
        var w = Math.max(1, Math.round(canvas.width * scale));
        var h = Math.max(1, Math.round(canvas.height * scale));
        var levels = paperLevels(canvas, w, h);
        var groups = split(levels);
        if (groups.score < 0 || groups.light - groups.dark < MIN_CONTRAST) return null;

        // Nearer the background than the paper, so a shaded part of the bill still counts.
        var threshold = groups.dark + (groups.light - groups.dark) * 0.4;
        var mask = new Uint8Array(levels.length);
        levels.forEach(function (v, i) { mask[i] = v > threshold ? 1 : 0; });
        // Close gaps left by lines of print, then drop thin glare joined to the bill.
        [false, false, true, true, true, true, false, false].forEach(function (erode) { mask = morph(mask, w, h, erode); });

        var patch = largestPatch(mask, w, h);
        if (!patch) return null;
        var pw = patch.right - patch.left + 1;
        var ph = patch.bottom - patch.top + 1;
        if (patch.area < 0.06 * w * h || patch.area < 0.45 * pw * ph) return null; // too small, or not bill-shaped
        if (pw * ph > 0.96 * w * h) return null; // already fills the photo

        var left = Math.max(0, patch.left / w - MARGIN);
        var top = Math.max(0, patch.top / h - MARGIN);
        return {
            x: left,
            y: top,
            w: Math.min(1, (patch.right + 1) / w + MARGIN) - left,
            h: Math.min(1, (patch.bottom + 1) / h + MARGIN) - top
        };
    };
})();
