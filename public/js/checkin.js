// Check-in page: compress the chosen photo in the browser (same settings as
// the browser-image-compression tool used for Mega uploads), send it to the
// server, and show a thumbnail once Mega has it.
(function () {
    var list = document.querySelector('.checkin-list');
    if (!list) return;

    var COMPRESSION = {
        maxSizeMB: 100 / 1024, // about 100 KB, plus the photo details kept below
        maxWidthOrHeight: 1600, // big phone photos otherwise stay around 300 KB
        preserveExif: true,
        useWebWorker: true,
        libURL: '/vendor/browser-image-compression/browser-image-compression.js'
    };

    function setStatus(card, text, isError) {
        var status = card.querySelector('.checkin-status');
        status.textContent = text;
        status.className = 'checkin-status' + (isError ? ' error' : '');
    }

    function addThumb(card, src, name, id) {
        var figure = document.createElement('figure');
        var img = document.createElement('img');
        var remove = document.createElement('button');
        var caption = document.createElement('figcaption');
        figure.dataset.id = id;
        img.src = src;
        img.alt = img.title = name;
        remove.type = 'button';
        remove.className = 'checkin-remove';
        remove.title = 'Remove';
        remove.setAttribute('aria-label', 'Remove ' + name);
        remove.innerHTML = '&times;';
        caption.textContent = name;
        figure.appendChild(img);
        figure.appendChild(remove);
        figure.appendChild(caption);
        card.querySelector('.checkin-thumbs').appendChild(figure);
    }

    function postJson(url, data) {
        return fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (body) {
                if (!res.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
                return body;
            });
        });
    }

    // Remove a wrongly attached photo.
    list.addEventListener('click', function (event) {
        var button = event.target.closest('.checkin-remove');
        if (!button) return;
        var figure = button.closest('figure');
        var card = button.closest('.checkin-card');
        var name = figure.querySelector('img').alt;
        if (!window.confirm('Remove ' + name + ' from Mega?')) return;
        button.disabled = true;
        figure.classList.add('removing');
        setStatus(card, 'Removing ' + name + '…');
        postJson(list.dataset.removeUrl, { id: figure.dataset.id })
            .then(function () {
                figure.remove();
                setStatus(card, 'Removed ' + name + '.');
            })
            .catch(function (err) {
                button.disabled = false;
                figure.classList.remove('removing');
                setStatus(card, err.message, true);
            });
    });

    // Compress the photo, save it to Mega for this card's guest, show the thumbnail.
    function sendPhoto(card, file, button, form) {
        if (!file) return setStatus(card, 'Choose a photo first.', true);
        if (!/^image\//.test(file.type)) return setStatus(card, 'Please choose a photo.', true);

        button.disabled = true;
        setStatus(card, 'Compressing…');
        var options = Object.assign({}, COMPRESSION, {
            onProgress: function (p) { setStatus(card, 'Compressing… ' + p + '%'); }
        });

        return imageCompression(file, options)
            .then(function (small) {
                setStatus(card, 'Uploading ' + Math.round(small.size / 1024) + ' KB…');
                var data = new FormData();
                data.append('date', list.dataset.date);
                data.append('room', card.dataset.room);
                data.append('guest', card.dataset.guest);
                if (card.dataset.walkin) data.append('walkin', '1');
                data.append('photo', small, small.name || file.name);
                return fetch(list.dataset.uploadUrl, { method: 'POST', body: data });
            })
            .then(function (res) {
                return res.json().catch(function () { return {}; }).then(function (body) {
                    if (!res.ok) throw new Error(body.error || 'Upload failed. Please try again.');
                    return body;
                });
            })
            .then(function (saved) {
                addThumb(card, saved.thumbData || saved.thumb, saved.name, saved.id);
                setStatus(card, 'Saved to Mega as ' + saved.name);
                form.reset();
                return saved;
            })
            .catch(function (err) {
                setStatus(card, err.message || 'Upload failed. Please try again.', true);
                throw err;
            })
            .finally(function () { button.disabled = false; });
    }

    // A card for a walk-in, from the template, with the same uploader.
    function walkinCard(name, rooms) {
        var template = document.getElementById('checkin-card-template');
        var card = template.content.firstElementChild.cloneNode(true);
        card.dataset.guest = name;
        card.dataset.room = rooms.join('-');
        card.querySelector('.checkin-room span').textContent = rooms.length > 1 ? 'Rooms' : 'Room';
        card.querySelector('.checkin-room strong').textContent = rooms.join(', ');
        card.querySelector('h2').textContent = name;
        return card;
    }

    list.addEventListener('submit', function (event) {
        var form = event.target;
        if (form.classList.contains('checkin-walkin')) {
            event.preventDefault();
            var name = form.elements.guest.value.trim();
            var rooms = Array.prototype.filter.call(form.querySelectorAll('input[name=room]'), function (box) { return box.checked; })
                .map(function (box) { return box.value; })
                .sort(function (a, b) { return a - b; });
            if (!/[A-Za-z]/.test(name)) return setStatus(form, 'Enter the guest\'s name in English letters.', true);
            if (!rooms.length) return setStatus(form, 'Pick the guest\'s room.', true);
            var file = form.querySelector('input[type=file]').files[0];
            if (!file) return setStatus(form, 'Choose a photo of their ID.', true);
            if (!/^image\//.test(file.type)) return setStatus(form, 'Please choose a photo.', true);
            // Show the guest's card straight away, with progress on it.
            var card = walkinCard(name, rooms);
            list.insertBefore(card, form);
            setStatus(form, '');
            sendPhoto(card, file, form.querySelector('button[type=submit]'), form).then(function () {
                setStatus(card, 'Saved. Upload more IDs for this guest here.');
            }, function (err) {
                card.remove();
                setStatus(form, err.message || 'Upload failed. Please try again.', true);
            });
            return;
        }
        if (!form.classList.contains('checkin-upload')) return;
        event.preventDefault();

        var card = form.closest('.checkin-card');
        var sent = sendPhoto(card, form.querySelector('input[type=file]').files[0], form.querySelector('button'), form);
        if (sent) sent.catch(function () { /* shown on the card */ });
    });
})();
