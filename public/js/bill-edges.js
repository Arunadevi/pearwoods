// Finds the bills in a photo: solid patches of light paper on a darker
// background. findBills(canvas) answers with a list of { x, y, w, h }, as
// fractions of the photo, in reading order. The list is empty when no edges
// stand out (e.g. paper on a white table, or one bill fills the photo), in
// which case the photo is best left whole. Bills that touch count as one.
(function () {
    var SIZE = 320; // long side of the small copy that is examined
    var MARGIN = 0.012; // kept around each bill, so no print is cut off
    var MIN_AREA = 0.02; // of the photo
    var MIN_OF_LARGEST = 0.08; // a petrol slip next to a full-page bill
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

    // Print inside a bill leaves gaps in the paper: fill every gap that
    // can't be reached from the edge of the photo.
    function fillHoles(mask, w, h) {
        var outside = new Uint8Array(mask.length);
        var stack = [];
        function visit(i) {
            if (mask[i] || outside[i]) return;
            outside[i] = 1;
            stack.push(i);
        }
        for (var x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
        for (var y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
        while (stack.length) {
            var i = stack.pop();
            if (i % w > 0) visit(i - 1);
            if (i % w < w - 1) visit(i + 1);
            if (i >= w) visit(i - w);
            if (i < mask.length - w) visit(i + w);
        }
        return outside.map(function (v) { return v ? 0 : 1; });
    }

    function findPatches(mask, w, h) {
        var seen = new Uint8Array(mask.length);
        var patches = [];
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
            patches.push(patch);
        }
        return patches;
    }

    function inside(a, b) {
        return a !== b && a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
    }

    // Row by row, left to right: bills whose middles are level with the first one share its row.
    function readingOrder(patches) {
        var left = patches.slice().sort(function (a, b) { return a.top - b.top; });
        var ordered = [];
        while (left.length) {
            var first = left[0];
            var row = left.filter(function (p) { return p === first || (p.top + p.bottom) / 2 < first.bottom; });
            row.sort(function (a, b) { return a.left - b.left; });
            ordered = ordered.concat(row);
            left = left.filter(function (p) { return !row.includes(p); });
        }
        return ordered;
    }

    window.findBills = function (canvas) {
        var scale = Math.min(1, SIZE / Math.max(canvas.width, canvas.height));
        var w = Math.max(1, Math.round(canvas.width * scale));
        var h = Math.max(1, Math.round(canvas.height * scale));
        var levels = paperLevels(canvas, w, h);
        var groups = split(levels);
        if (groups.score < 0 || groups.light - groups.dark < MIN_CONTRAST) return [];

        // Nearer the background than the paper, so a shaded part of a bill still counts.
        var threshold = groups.dark + (groups.light - groups.dark) * 0.4;
        var mask = new Uint8Array(levels.length);
        levels.forEach(function (v, i) { mask[i] = v > threshold ? 1 : 0; });
        mask = fillHoles(mask, w, h);
        // Drop specks, and thin glare joined to a bill.
        [true, true, false, false].forEach(function (erode) { mask = morph(mask, w, h, erode); });

        var patches = findPatches(mask, w, h);
        var largest = Math.max.apply(null, patches.map(function (p) { return p.area; }).concat(0));
        patches = patches.filter(function (p) {
            var box = (p.right - p.left + 1) * (p.bottom - p.top + 1);
            return p.area >= MIN_AREA * w * h && p.area >= MIN_OF_LARGEST * largest
                && p.area >= 0.45 * box // else not bill-shaped
                && box <= 0.96 * w * h; // already fills the photo
        });
        patches = patches.filter(function (p) { return !patches.some(function (other) { return inside(p, other); }); });

        return readingOrder(patches).map(function (p) {
            var x = Math.max(0, p.left / w - MARGIN);
            var y = Math.max(0, p.top / h - MARGIN);
            return {
                x: x,
                y: y,
                w: Math.min(1, (p.right + 1) / w + MARGIN) - x,
                h: Math.min(1, (p.bottom + 1) / h + MARGIN) - y
            };
        });
    };
})();
