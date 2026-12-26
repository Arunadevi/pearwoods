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

    // Nothing typed (the date is always filled in).
    function empty(el) {
        return ['amount', 'purpose', 'billNumber', 'remarks'].every(function (name) { return !value(el, name); });
    }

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

    return { complete: complete, empty: empty, addToSheet: addToSheet, where: where };
})();
