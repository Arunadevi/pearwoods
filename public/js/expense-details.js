// The bill details form, shared by the expenses page and its "Add bills to the sheet" page.
window.expenseDetails = (function () {
    function value(el, name) {
        return el.querySelector('[name=' + name + ']').value.trim();
    }

    // Enough to add a row to the sheet?
    function complete(el) {
        var amount = value(el, 'amount').replace(/[₹,\s]/g, '');
        return /^\d{1,7}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && !!value(el, 'purpose') && !!value(el, 'date');
    }

    // Nothing typed. The date is always filled in, and what was read off the photo doesn't count.
    function empty(el) {
        return ['amount', 'purpose', 'billNumber', 'remarks'].every(function (name) {
            return !value(el, name) || isRead(el.querySelector('[name=' + name + ']'));
        });
    }

    function isRead(input) { return input.classList.contains('exp-read'); }

    // Fills in the amount and bill number from the photo (bill-reader.js), for staff
    // to check. Leaves anything they typed alone. image: the bill's loaded <img>.
    function readPhoto(el, image) {
        var note = el.querySelector('.exp-read-note');
        if (!note) return Promise.resolve(); // no details to fill in
        var reading = {}; // a newer trim's reading replaces an older one
        el.reading = reading;
        note.textContent = 'Reading the bill…';
        return window.billReader.read(image).catch(function (err) {
            console.error('Bill reader:', err);
            return { amount: '', billNumber: '' };
        }).then(function (found) {
            if (el.reading !== reading) return;
            var filled = ['amount', 'billNumber'].filter(function (name) {
                var input = el.querySelector('[name=' + name + ']');
                if (input.disabled || (input.value.trim() && !isRead(input))) return false;
                input.value = found[name];
                input.classList.toggle('exp-read', !!found[name]);
                return !!found[name];
            });
            note.textContent = filled.length === 2 ? 'Amount and bill number read from the photo. Please check them.'
                : filled.length ? (filled[0] === 'amount' ? 'Amount' : 'Bill number') + ' read from the photo. Please check it.'
                    : found.amount || found.billNumber ? '' : 'Couldn\'t read the amount or bill number. Please type them.';
            el.dispatchEvent(new Event('input')); // so the page rechecks its buttons
        });
    }

    // Once staff change a value, it's theirs.
    document.addEventListener('input', function (event) {
        if (event.target.classList.contains('exp-read')) event.target.classList.remove('exp-read');
    });

    // Adds a bill that is already in Mega to the sheet. Resolves to { photo, row }.
    function addToSheet(url, expenseId, el) {
        var data = new URLSearchParams({ expenseId: expenseId });
        el.querySelectorAll('.exp-details [name]').forEach(function (input) { data.append(input.name, input.value); });
        return fetch(url, { method: 'POST', body: data })
            .catch(function () { throw new Error('No connection. Please try again.'); })
            .then(function (res) {
                return res.json().catch(function () { return {}; }).then(function (body) {
                    if (!res.ok) throw new Error(body.error || 'Couldn\'t add this bill to the sheet. Please try again.');
                    return body;
                });
            });
    }

    function where(row) {
        if (!row) return 'already in the sheet';
        return (row.already ? 'already in "' : 'entered in "') + row.tab + '", row ' + row.row;
    }

    return { readPhoto: readPhoto, complete: complete, empty: empty, addToSheet: addToSheet, where: where };
})();
