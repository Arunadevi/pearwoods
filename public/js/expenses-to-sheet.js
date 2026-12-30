// "Add bills to the sheet": each uploaded bill that isn't in the accounts sheet yet has its own form.
(function () {
    var details = window.expenseDetails;
    var page = document.getElementById('to-sheet');

    page.querySelectorAll('form.exp-bill').forEach(function (form) {
        var button = form.querySelector('button');
        var status = form.querySelector('.checkin-status');
        var inputs = form.querySelectorAll('.exp-details [name]');

        function setStatus(text, isError) {
            status.textContent = text;
            status.classList.toggle('error', !!isError);
        }
        function refresh() { button.disabled = !details.complete(form); }
        function lock(locked) { inputs.forEach(function (input) { input.disabled = locked; }); }

        form.addEventListener('input', refresh);
        refresh(); // the browser may have kept what was typed before a reload
        var photo = form.querySelector('img');
        function read() { details.readPhoto(form, photo); }
        if (photo.complete && photo.naturalWidth) read();
        else photo.addEventListener('load', read);

        form.addEventListener('submit', function (event) {
            event.preventDefault();
            if (button.disabled) return;
            button.disabled = true;
            setStatus('Adding to the sheet…');
            var sending = details.addToSheet(page.dataset.sheetUrl, form.dataset.id, form);
            lock(true);
            sending.then(function (body) {
                form.classList.add('saved');
                button.remove();
                setStatus('Bill ' + details.where(body.row) + '.' + (body.marked ? ' Marked as ' + body.photo + '.' : ''));
            }).catch(function (err) {
                lock(false);
                refresh();
                setStatus(err.message, true);
            });
        });
    });
})();
