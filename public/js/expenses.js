// Expenses page: trim each photo to the bills in it (bill-edges.js finds
// them, staff can adjust or add one), compress each, show a preview, and only then allow uploading.
(function () {
    var page = document.getElementById('expenses');
    if (!page) return; // signed out

    var list = document.getElementById('exp-bills');
    var uploadButton = document.getElementById('exp-upload');
    var pageStatus = document.getElementById('exp-status');
    var editor = document.getElementById('exp-editor');
    var stage = editor.querySelector('.exp-stage');
    var cropBox = editor.querySelector('.exp-crop');
    var editorTitle = editor.querySelector('p');

    var details = window.expenseDetails;

    var WHOLE = { x: 0, y: 0, w: 1, h: 1 };
    var MIN_CROP = 0.05;
    var MAX_PHOTO = 4096; // px; iPhones refuse to draw much bigger photos
    var COMPRESSION = {
        maxSizeMB: 200 / 1024, // about 200 KB: small print on bills has to stay readable
        maxWidthOrHeight: 2000,
        fileType: 'image/jpeg',
        useWebWorker: true,
        libURL: new URL('/vendor/browser-image-compression/browser-image-compression.js', location.href).href
    };

    var bills = []; // waiting to be uploaded: { id, file, crop, small, el, url, photo (once it's in Mega) }
    var uploading = false;
    var failed = false; // the last upload left some bills behind

    function setStatus(el, text, isError) {
        el.textContent = text;
        el.classList.toggle('error', !!isError);
    }

    function newId() {
        return Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) {
            return b.toString(16).padStart(2, '0');
        }).join('');
    }

    // Signed out of Zoho, there are no details to fill in.
    function hasDetails(bill) {
        return !!bill.el.querySelector('.exp-details') && !details.empty(bill.el);
    }

    // Either nothing typed (the photo is saved, for the sheet later) or enough for a row.
    // A bill whose photo is saved only stays here to try the sheet again.
    function filledIn(bill) {
        return bill.photo || hasDetails(bill) ? details.complete(bill.el) : true;
    }

    function refresh() {
        var previewed = bills.every(function (b) { return b.small; });
        var ready = bills.length > 0 && previewed && bills.every(filledIn);
        if (!uploading && bills.length && !failed) {
            setStatus(pageStatus, !previewed ? 'Getting the previews ready…'
                : ready ? 'Check each preview, then upload.' : 'Enter both the amount and purpose of a bill, or leave its details empty for later.');
        }
        uploadButton.disabled = uploading || !ready;
        if (!uploading) {
            uploadButton.textContent = bills.length ? 'Upload ' + bills.length + (bills.length === 1 ? ' bill' : ' bills') : 'Upload';
        }
        list.querySelectorAll('.exp-bill:not(.saved)').forEach(function (el) {
            var bill = bills.find(function (b) { return b.el === el; });
            var locked = uploading || !bill;
            el.querySelector('.exp-adjust').disabled = locked || !bill.small || !!bill.photo;
            el.querySelector('.exp-another').disabled = locked || !bill.small;
            el.querySelector('.exp-remove').disabled = uploading;
            el.querySelectorAll('.exp-details [name]').forEach(function (input) {
                input.disabled = locked;
            });
        });
    }

    // The photo the right way up, on a canvas.
    function openPhoto(file) {
        return new Promise(function (resolve, reject) {
            var url = URL.createObjectURL(file);
            var img = new Image();
            img.onload = function () {
                var scale = Math.min(1, MAX_PHOTO / Math.max(img.naturalWidth, img.naturalHeight));
                var canvas = document.createElement('canvas');
                canvas.width = Math.round(img.naturalWidth * scale);
                canvas.height = Math.round(img.naturalHeight * scale);
                var ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff'; // behind see-through PNGs
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                URL.revokeObjectURL(url);
                resolve(canvas);
            };
            img.onerror = function () {
                URL.revokeObjectURL(url);
                reject(new Error('This photo can\'t be opened here. Try a JPG or PNG.'));
            };
            img.src = url;
        });
    }

    function trim(canvas, crop) {
        var out = document.createElement('canvas');
        var x = Math.round(crop.x * canvas.width);
        var y = Math.round(crop.y * canvas.height);
        out.width = Math.max(1, Math.min(canvas.width - x, Math.round(crop.w * canvas.width)));
        out.height = Math.max(1, Math.min(canvas.height - y, Math.round(crop.h * canvas.height)));
        out.getContext('2d').drawImage(canvas, x, y, out.width, out.height, 0, 0, out.width, out.height);
        return new Promise(function (resolve, reject) {
            out.toBlob(function (blob) {
                if (blob) resolve(new File([blob], 'bill.jpg', { type: 'image/jpeg' }));
                else reject(new Error('Couldn\'t trim this photo. Try again.'));
            }, 'image/jpeg', 0.95);
        });
    }

    function showPreview(bill) {
        var holder = bill.el.querySelector('.exp-preview');
        var link = document.createElement('a');
        var img = document.createElement('img');
        if (bill.url) URL.revokeObjectURL(bill.url);
        bill.url = URL.createObjectURL(bill.small);
        link.href = bill.url; // tap to see it full size
        link.target = '_blank';
        img.src = bill.url;
        img.alt = 'Preview of the trimmed bill';
        img.addEventListener('load', function () { details.readPhoto(bill.el, img); });
        link.appendChild(img);
        holder.replaceChildren(link);
    }

    // Trims, compresses and previews one bill. canvas is its photo, if already open.
    function prepare(bill, crop, note, canvas) {
        var status = bill.el.querySelector('.checkin-status');
        bill.small = null;
        bill.crop = crop;
        bill.el.classList.add('working');
        setStatus(status, 'Trimming…');
        refresh();
        return (canvas ? Promise.resolve(canvas) : openPhoto(bill.file))
            .then(function (photo) { return trim(photo, crop); })
            .then(function (trimmed) {
                setStatus(status, 'Compressing…');
                return imageCompression(trimmed, COMPRESSION);
            })
            .then(function (small) {
                bill.small = small;
                showPreview(bill);
                setStatus(status, note + ' · ' + Math.max(1, Math.round(small.size / 1024)) + ' KB');
            })
            .catch(function (err) { giveUp(bill, err); })
            .then(function () {
                bill.el.classList.remove('working');
                refresh();
            });
    }

    // Can't be used, so it mustn't hold back the others.
    function giveUp(bill, err) {
        bills = bills.filter(function (b) { return b !== bill; });
        setStatus(bill.el.querySelector('.checkin-status'), err.message || 'Couldn\'t open this photo.', true);
        refresh();
    }

    var queue = Promise.resolve(); // one photo at a time: phones run out of memory otherwise

    // Adds a card for one bill, after the given one or at the end.
    function addBill(file, after) {
        var el = document.getElementById('exp-bill').content.firstElementChild.cloneNode(true);
        var bill = { id: newId(), file: file, el: el };
        bills.splice(after ? bills.indexOf(after) + 1 : bills.length, 0, bill);
        list.insertBefore(el, after ? after.el.nextSibling : null);
        el.addEventListener('input', refresh);
        setStatus(el.querySelector('.checkin-status'), 'Waiting…');
        el.querySelector('.exp-adjust').addEventListener('click', function () { openEditor(bill); });
        el.querySelector('.exp-another').addEventListener('click', function () { openEditor(bill, true); });
        el.querySelector('.exp-remove').addEventListener('click', function () {
            bills = bills.filter(function (b) { return b !== bill; });
            if (bill.url) URL.revokeObjectURL(bill.url);
            el.remove();
            refresh();
        });
        return bill;
    }

    // One photo can hold several bills: each gets its own card.
    function splitPhoto(first) {
        setStatus(first.el.querySelector('.checkin-status'), 'Looking for bills…');
        return openPhoto(first.file).then(function (canvas) {
            if (!bills.includes(first)) return; // removed meanwhile
            var crops = window.findBills(canvas);
            var found = crops.map(function () { return first; });
            for (var i = 1; i < crops.length; i++) found[i] = addBill(first.file, found[i - 1]);
            if (!crops.length) return prepare(first, WHOLE, 'Edges not found, so not trimmed', canvas);
            return crops.reduce(function (before, crop, n) {
                return before.then(function () {
                    var note = crops.length > 1 ? 'Bill ' + (n + 1) + ' of ' + crops.length + ' in this photo' : 'Trimmed to the bill';
                    return bills.includes(found[n]) && prepare(found[n], crop, note, canvas);
                });
            }, Promise.resolve());
        }).catch(function (err) { giveUp(first, err); });
    }

    function addPhotos(files) {
        Array.from(files).forEach(function (file) {
            var bill = addBill(file);
            queue = queue.then(function () { return bills.includes(bill) && splitPhoto(bill); });
        });
        failed = false;
        refresh();
    }

    page.querySelectorAll('.exp-pick input').forEach(function (input) {
        input.addEventListener('change', function () {
            addPhotos(input.files);
            input.value = ''; // so the same photo can be picked again
        });
    });

    // ---- Upload ----

    function upload(bill) {
        var data = new FormData();
        data.append('id', bill.id);
        if (hasDetails(bill)) { // otherwise only the photo is saved, whatever was read off it
            bill.el.querySelectorAll('.exp-details [name]').forEach(function (input) { data.append(input.name, input.value); });
        }
        data.append('photo', bill.small, 'bill.jpg');
        return fetch(page.dataset.uploadUrl, { method: 'POST', body: data })
            .catch(function () { throw new Error('No connection. Please try again.'); })
            .then(function (res) {
                return res.json().catch(function () { return {}; }).then(function (body) {
                    if (!res.ok) throw new Error(body.error || 'Upload failed. Please try again.');
                    bill.photo = body.photo;
                    if (!body.sheeted) addWaiting(1);
                    var notice = page.querySelector('.exp-no-folder'); // "no folder yet": there is one now
                    if (notice) notice.remove();
                    if (body.sheetError) throw new Error(body.sheetError);
                    return body.sheeted ? 'Saved as ' + place(bill) + ' and ' + details.where(body.row)
                        : 'Saved as ' + place(bill) + (waiting ? '. Not in the sheet yet.' : '');
                });
            });
    }

    // The photo was saved earlier, but the sheet wasn't finished.
    function finishSheet(bill) {
        return details.addToSheet(page.dataset.sheetUrl, bill.photo.id, bill.el).then(function (body) {
            bill.photo.name = body.photo;
            addWaiting(-1);
            return 'Saved as ' + place(bill) + ' and ' + details.where(body.row);
        });
    }

    function place(bill) { return bill.photo.folder + '/' + bill.photo.name; }

    var waiting = page.querySelector('.exp-waiting'); // "2 bills are not in the sheet yet"
    function addWaiting(change) {
        if (!waiting) return;
        var count = Math.max(0, Number(waiting.dataset.count) + change);
        waiting.dataset.count = count;
        waiting.hidden = !count;
        page.querySelector('.exp-next').hidden = !count; // the same step again, below Upload
        waiting.querySelector('span').textContent = (count === 1 ? '1 bill is' : count + ' bills are') + ' not in the sheet yet.';
    }

    function send(bill) {
        var status = bill.el.querySelector('.checkin-status');
        var work = bill.photo ? finishSheet(bill) : upload(bill);
        setStatus(status, bill.photo ? 'Adding to the sheet…' : 'Uploading…');
        return work.then(function (text) {
            bills = bills.filter(function (b) { return b !== bill; });
            bill.el.classList.add('saved');
            bill.el.querySelector('.exp-actions').remove();
            bill.el.querySelectorAll('.exp-details [name]').forEach(function (input) { input.disabled = true; });
            setStatus(status, text);
            return true;
        }).catch(function (err) {
            setStatus(status, (bill.photo ? 'Photo saved as ' + place(bill) + ', but the sheet isn\'t finished: ' : '') + err.message, true);
            return false;
        });
    }

    uploadButton.addEventListener('click', function () {
        var batch = bills.slice();
        var saved = 0;
        uploading = true;
        failed = false;
        refresh();
        batch.reduce(function (before, bill, i) {
            return before.then(function () {
                uploadButton.textContent = 'Uploading ' + (i + 1) + ' of ' + batch.length + '…';
                return send(bill);
            }).then(function (ok) { if (ok) saved++; });
        }, Promise.resolve()).then(function () {
            uploading = false;
            failed = saved < batch.length;
            if (failed) setStatus(pageStatus, saved + ' of ' + batch.length + ' saved. Tap Upload to try the rest again.', true);
            else setStatus(pageStatus, (saved === 1 ? 'The bill is' : 'All ' + saved + ' bills are') + ' saved.');
            refresh();
            var next = page.querySelector('.exp-next');
            if (next && !next.hidden) next.scrollIntoView({ block: 'end', behavior: 'smooth' });
        });
    });

    window.addEventListener('beforeunload', function (event) {
        if (bills.some(function (b) { return !b.photo; })) event.preventDefault(); // not uploaded yet
    });

    // ---- Adjust trim ----

    var editing = null; // { bill, crop, another }

    function drawCrop() {
        var c = editing.crop;
        cropBox.style.left = c.x * 100 + '%';
        cropBox.style.top = c.y * 100 + '%';
        cropBox.style.width = c.w * 100 + '%';
        cropBox.style.height = c.h * 100 + '%';
    }

    // another: marks out one more bill in the same photo, instead of changing this one.
    function openEditor(bill, another) {
        openPhoto(bill.file).then(function (canvas) {
            var old = stage.querySelector('canvas');
            if (old) old.remove();
            stage.prepend(canvas);
            editing = { bill: bill, crop: Object.assign({}, another ? WHOLE : bill.crop), another: another };
            editorTitle.textContent = another ? 'Drag the edges to fit the other bill.' : 'Drag the edges to fit the bill.';
            drawCrop();
            editor.showModal();
        }).catch(function (err) {
            setStatus(bill.el.querySelector('.checkin-status'), err.message, true);
        });
    }

    // Moves the named edges ("n", "se"...) or, with none, the whole box.
    function move(from, edges, dx, dy) {
        var clamp = function (v, lo, hi) { return Math.min(hi, Math.max(lo, v)); };
        var left = from.x;
        var top = from.y;
        var right = from.x + from.w;
        var bottom = from.y + from.h;
        if (!edges) {
            left = clamp(left + dx, 0, 1 - from.w);
            top = clamp(top + dy, 0, 1 - from.h);
            return { x: left, y: top, w: from.w, h: from.h };
        }
        if (edges.includes('w')) left = clamp(left + dx, 0, right - MIN_CROP);
        if (edges.includes('e')) right = clamp(right + dx, left + MIN_CROP, 1);
        if (edges.includes('n')) top = clamp(top + dy, 0, bottom - MIN_CROP);
        if (edges.includes('s')) bottom = clamp(bottom + dy, top + MIN_CROP, 1);
        return { x: left, y: top, w: right - left, h: bottom - top };
    }

    cropBox.addEventListener('pointerdown', function (event) {
        var drag = { edges: event.target.dataset.edges, x: event.clientX, y: event.clientY, crop: editing.crop };
        var box = stage.getBoundingClientRect();
        event.preventDefault();
        cropBox.setPointerCapture(event.pointerId);
        cropBox.onpointermove = function (e) {
            if (e.pointerId !== event.pointerId) return;
            editing.crop = move(drag.crop, drag.edges, (e.clientX - drag.x) / box.width, (e.clientY - drag.y) / box.height);
            drawCrop();
        };
        cropBox.onpointerup = cropBox.onpointercancel = function (e) {
            if (e.pointerId === event.pointerId) cropBox.onpointermove = null;
        };
    });

    cropBox.addEventListener('keydown', function (event) {
        var step = { ArrowLeft: [-0.01, 0], ArrowRight: [0.01, 0], ArrowUp: [0, -0.01], ArrowDown: [0, 0.01] }[event.key];
        if (!step) return;
        event.preventDefault();
        editing.crop = move(editing.crop, event.target.dataset.edges, step[0], step[1]);
        drawCrop();
    });

    document.getElementById('exp-whole').addEventListener('click', function () {
        editing.crop = Object.assign({}, WHOLE);
        drawCrop();
    });
    document.getElementById('exp-cancel').addEventListener('click', function () { editor.close(); });
    document.getElementById('exp-done').addEventListener('click', function () {
        var bill = editing.another ? addBill(editing.bill.file, editing.bill) : editing.bill;
        var crop = editing.crop;
        editor.close();
        bill.small = null; // no uploading until the new preview is ready
        refresh();
        queue = queue.then(function () { return bills.includes(bill) && prepare(bill, crop, crop.w === 1 && crop.h === 1 ? 'Whole photo' : 'Trimmed by hand'); });
    });
})();
