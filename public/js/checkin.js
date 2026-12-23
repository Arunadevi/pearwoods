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

    list.addEventListener('submit', function (event) {
        var form = event.target;
        if (!form.classList.contains('checkin-upload')) return;
        event.preventDefault();

        var card = form.closest('.checkin-card');
        var input = form.querySelector('input[type=file]');
        var button = form.querySelector('button');
        var file = input.files[0];
        if (!file) return setStatus(card, 'Choose a photo first.', true);
        if (!/^image\//.test(file.type)) return setStatus(card, 'Please choose a photo.', true);

        button.disabled = true;
        setStatus(card, 'Compressing…');
        var options = Object.assign({}, COMPRESSION, {
            onProgress: function (p) { setStatus(card, 'Compressing… ' + p + '%'); }
        });

        imageCompression(file, options)
            .then(function (small) {
                setStatus(card, 'Uploading ' + Math.round(small.size / 1024) + ' KB…');
                var data = new FormData();
                data.append('date', list.dataset.date);
                data.append('room', card.dataset.room);
                data.append('guest', card.dataset.guest);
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
            })
            .catch(function (err) {
                setStatus(card, err.message || 'Upload failed. Please try again.', true);
            })
            .then(function () { button.disabled = false; });
    });
})();
