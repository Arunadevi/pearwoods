// Reads the amount and bill number off a photo of a bill, in the browser, with
// Tesseract (free; the photo isn't sent to anyone). Meant for printed bills:
// what it can't read clearly is left out, and staff check what it found.
window.billReader = (function () {
    var VENDOR = '/vendor/tesseract/';
    var SURE = 65; // Tesseract's confidence in a word, out of 100
    var MAX_SIDE = 2200;

    var AMOUNT_LINES = [ // best first
        /\b(grand|net|final|bill|invoice)\s*(total|amount|amt|value|payable)\b|\b(amount|amt|total)\s*(payable|due|to pay)\b|\bnet\s*(rs|pay)/i,
        /\btotal\b/i,
        /^\W*(amount|amt)\b/i
    ];
    var NOT_THE_TOTAL = /\bsub\W*total|\btotal\W*(no|items?|qty|quantity|pcs|discount|savings?|saved|gst|cgst|sgst|tax|taxable|weight|points?)\b|\b(items?|qty|tax|gst|discount)\W*total|\bin words\b/i;
    var MONEY = /^(?:rs\.?|inr|₹)?[:=.]*(\d{1,3}(?:,\d{2,3})+|\d{1,7})(\.\d{1,2})?(?:\/-|\/=|-)?$/i;
    var NUMBER_LABEL = /\b(?:bill|invoice|inv|receipt|rcpt|memo|voucher|slip|txn|transaction)\W{0,3}(?:no|n0|num|number|id)\b(?:\W{0,3}(?:date|dt)\b)?\W*|\b(?:bill|invoice|receipt)\s*[#:]\W*/i;
    var BARE_LABEL = /^\W{0,2}(?:no|s\.?\s?no)\b\s*[.:]+\s*/i; // "No. 1187" on a small shop's bill
    var DATE = /^\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4}$/;

    // A line is { text, words: [{ text, sure }] }. The total is the last clear number on its line.
    function moneyOn(line) {
        for (var i = line.words.length - 1; i >= 0; i--) {
            var match = line.words[i].text.match(MONEY);
            if (match) {
                var value = Number(match[1].replace(/,/g, '') + (match[2] || ''));
                return line.words[i].sure && value > 0 ? String(value) : null;
            }
        }
        return null;
    }

    function findAmount(lines) {
        for (var i = 0; i < AMOUNT_LINES.length; i++) {
            var found = lines.filter(function (line) { return AMOUNT_LINES[i].test(line.text) && !NOT_THE_TOTAL.test(line.text); })
                .map(moneyOn).filter(Boolean);
            if (found.length) return found[found.length - 1]; // totals come last
        }
        return '';
    }

    function numberAfter(line, label) {
        var match = line.text.match(label);
        if (!match) return null;
        var rest = line.text.slice(match.index + match[0].length).replace(/\s*([\/-])\s*(?=\d)/g, '$1')
            .replace(/^([A-Z]{1,5}) (?=\d)/i, '$1-'); // "MSM 54697/26-27"
        var number = (rest.match(/^[A-Z0-9][A-Z0-9\/-]*/i) || [''])[0].replace(/[\/-]+$/, '');
        if (!/\d/.test(number) || DATE.test(number) || number.length > 30) return null;
        var unsure = line.words.some(function (word) { return !word.sure && /\d/.test(word.text) && number.includes(word.text.replace(/^\W+|\W+$/g, '')); });
        return unsure ? null : number;
    }

    function findNumber(lines) {
        var labels = [NUMBER_LABEL, BARE_LABEL];
        for (var i = 0; i < labels.length; i++) {
            for (var j = 0; j < lines.length; j++) {
                var number = numberAfter(lines[j], labels[i]);
                if (number) return number;
            }
        }
        return '';
    }

    function parse(lines) {
        return { amount: findAmount(lines), billNumber: findNumber(lines) };
    }

    // Tesseract can put a line's label and its amount in separate blocks: join words by height again.
    function linesOf(blocks) {
        var words = [];
        (blocks || []).forEach(function (block) {
            block.paragraphs.forEach(function (paragraph) {
                paragraph.lines.forEach(function (line) {
                    var from = line.baseline;
                    var slope = from.x1 > from.x0 ? (from.y1 - from.y0) / (from.x1 - from.x0) : 0;
                    line.words.forEach(function (word) {
                        var box = word.bbox;
                        words.push({ text: word.text, sure: word.confidence >= SURE, x: box.x0, y: (box.y0 + box.y1) / 2, h: box.y1 - box.y0, slope: slope });
                    });
                });
            });
        });
        if (!words.length) return [];
        var middle = function (list) { return list.sort(function (a, b) { return a - b; })[Math.floor(list.length / 2)]; };
        var slope = middle(words.map(function (word) { return word.slope; }));
        var height = middle(words.map(function (word) { return word.h; }));
        words.forEach(function (word) { word.y -= slope * word.x; });
        words.sort(function (a, b) { return a.y - b.y; });
        var lines = [];
        words.forEach(function (word) {
            var line = lines[lines.length - 1];
            if (!line || word.y - line.y > height * 0.6) lines.push({ y: word.y, words: [word] });
            else line.words.push(word);
        });
        return lines.map(function (line) {
            line.words.sort(function (a, b) { return a.x - b.x; });
            var words = [];
            line.words.forEach(function (word) {
                var last = words[words.length - 1];
                if (last && /\d\.$/.test(last.text) && /^\d\d$/.test(word.text)) { // "210. 00"
                    last.text += word.text;
                    last.sure = last.sure && word.sure;
                } else words.push(word);
            });
            return { words: words, text: words.map(function (word) { return word.text; }).join(' ') };
        });
    }

    var starting = null; // the reader is about 7 MB, so it's fetched only when there's a bill to read
    function start() {
        if (starting) return starting;
        starting = new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            script.src = VENDOR + 'tesseract.min.js';
            script.onload = resolve;
            script.onerror = function () { reject(new Error('The bill reader didn\'t load.')); };
            document.head.appendChild(script);
        }).then(function () {
            var here = location.origin + VENDOR;
            return window.Tesseract.createWorker('eng', 1, {
                workerPath: here + 'worker.min.js', workerBlobURL: false, corePath: here + 'core', langPath: here + 'eng'
            });
        }).then(function (worker) {
            return worker.setParameters({ thresholding_method: '2' }) // copes with shadows across the bill
                .then(function () { return worker; });
        });
        starting.catch(function () { starting = null; }); // try again with the next bill
        return starting;
    }

    function toCanvas(image) {
        var scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
        var canvas = document.createElement('canvas');
        canvas.width = Math.round(image.naturalWidth * scale);
        canvas.height = Math.round(image.naturalHeight * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas;
    }

    // Ways to look for text (Tesseract's page segmentation modes): one column, scattered
    // words, one block. Each finds bills that the others miss, so the next one
    // is tried for what is still missing.
    var MODES = ['4', '11', '6'];

    function readOnce(worker, canvas, mode) {
        return worker.setParameters({ tessedit_pageseg_mode: mode })
            .then(function () { return worker.recognize(canvas, { rotateAuto: true }, { blocks: true }); })
            .then(function (result) { return parse(linesOf(result.data.blocks)); });
    }

    // image: an <img> that has loaded. Resolves to { amount, billNumber }, '' for what wasn't clear.
    var queue = Promise.resolve(); // one bill at a time: they share the mode
    function read(image) {
        var reading = queue.then(start).then(function (worker) {
            var canvas = toCanvas(image);
            return MODES.reduce(function (before, mode) {
                return before.then(function (found) {
                    if (found.amount && found.billNumber) return found;
                    return readOnce(worker, canvas, mode).then(function (more) {
                        return { amount: found.amount || more.amount, billNumber: found.billNumber || more.billNumber };
                    });
                });
            }, Promise.resolve({ amount: '', billNumber: '' }));
        });
        queue = reading.catch(function () {});
        return reading;
    }

    return { read: read, parse: parse };
})();
