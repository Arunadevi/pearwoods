// Food bill page: pick menu items for a day, prepare the PDF, and open
// WhatsApp at the guest's number. Every save answers with the card redrawn.
(function () {
    var list = document.querySelector('.fb-list');
    if (!list) return;
    var menu = document.getElementById('fb-menu');
    var canPickContact = 'contacts' in navigator && 'ContactsManager' in window;
    var canShareFiles = !!navigator.canShare && navigator.canShare({
        files: [new File([''], 'bill.pdf', { type: 'application/pdf' })]
    });

    function setStatus(card, text, isError) {
        var status = card.querySelector('.checkin-status');
        status.textContent = text;
        status.className = 'checkin-status' + (isError ? ' error' : '');
    }

    function rupees(n) { return '₹' + n.toLocaleString('en-IN'); }

    // Shows the buttons this phone supports.
    function setUp(card) {
        var contacts = card.querySelector('[data-do=contacts]');
        var share = card.querySelector('[data-do=share]');
        if (contacts) contacts.hidden = !canPickContact;
        if (share) share.hidden = !canShareFiles;
    }

    function setBusy(card, busy) {
        card.classList.toggle('fb-busy', busy);
        card.querySelectorAll('button, select, input').forEach(function (el) {
            if (busy) {
                el.dataset.was = el.disabled ? '1' : '';
                el.disabled = true;
            } else if ('was' in el.dataset) {
                el.disabled = el.dataset.was === '1';
                delete el.dataset.was;
            }
        });
    }

    function request(card, action, data) {
        return fetch(list.dataset.base + '/' + action, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({ bill: card.dataset.bill }, data))
        }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (body) {
                if (!res.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
                return body;
            });
        }, function () {
            throw new Error('No connection. Please try again.');
        });
    }

    // Saves a change and swaps in the redrawn card.
    function save(card, action, data, busyText, doneText) {
        setBusy(card, true);
        setStatus(card, busyText);
        return request(card, action, data).then(function (body) {
            if (!body.html) return card.remove(); // closed, and the guest has left
            var holder = document.createElement('div');
            holder.innerHTML = body.html;
            var fresh = holder.firstElementChild;
            card.replaceWith(fresh);
            setUp(fresh);
            setStatus(fresh, doneText);
            return fresh;
        }).catch(function (err) {
            setBusy(card, false);
            setStatus(card, err.message, true);
        });
    }

    // ---- Picking items ----

    function savedQty(card, date, name) {
        return JSON.parse(card.dataset.lines).reduce(function (sum, line) {
            return line.date === date && line.name === name ? sum + line.qty : sum;
        }, 0);
    }

    // card.changes: { date: { item name: how many more (or fewer) } }
    function showDay(card) {
        var date = card.querySelector('.fb-picker select').value;
        var changes = card.changes[date] || {};
        card.querySelectorAll('.fb-pick').forEach(function (row) {
            var qty = savedQty(card, date, row.dataset.name) + (changes[row.dataset.name] || 0);
            row.querySelector('output').textContent = qty;
            row.classList.toggle('chosen', qty > 0);
            row.querySelector('[data-step="-1"]').disabled = qty <= 0;
            row.querySelector('[data-step="1"]').disabled = qty >= 99 || row.dataset.price === '';
        });
        var changed = changeList(card);
        var amount = changed.reduce(function (sum, c) { return sum + c.delta * priceOf(card, c); }, 0);
        var button = card.querySelector('.fb-save [type=submit]');
        button.disabled = !changed.length;
        button.textContent = !changed.length ? 'Save items'
            : 'Save items (' + (amount < 0 ? '−' : '+') + rupees(Math.abs(amount)) + ')';
    }

    function priceOf(card, change) {
        var line = JSON.parse(card.dataset.lines).filter(function (l) {
            return l.date === change.date && l.name === change.name;
        }).pop();
        var row = Array.from(card.querySelectorAll('.fb-pick')).find(function (r) { return r.dataset.name === change.name; });
        if (change.delta < 0 && line) return line.price;
        return Number(row.dataset.price);
    }

    function changeList(card) {
        var out = [];
        Object.keys(card.changes).forEach(function (date) {
            Object.keys(card.changes[date]).forEach(function (name) {
                var delta = card.changes[date][name];
                if (delta) out.push({ date: date, name: name, delta: delta });
            });
        });
        return out;
    }

    function openPicker(card) {
        var picker = card.querySelector('.fb-picker');
        var holder = picker.querySelector('.fb-menu');
        holder.textContent = '';
        holder.appendChild(menu.content.cloneNode(true));
        // Items on the bill that have since left the menu can still be taken off.
        var known = Array.from(holder.querySelectorAll('.fb-pick')).map(function (r) { return r.dataset.name; });
        var first = holder.querySelector('.fb-pick');
        JSON.parse(card.dataset.lines).forEach(function (line) {
            if (!first || known.indexOf(line.name) >= 0) return;
            known.push(line.name);
            var row = first.cloneNode(true);
            row.dataset.name = line.name;
            row.dataset.price = '';
            row.querySelector('.fb-pick-name').textContent = line.name + ' (no longer on the menu)';
            holder.appendChild(row);
        });
        card.changes = {};
        card.saveId = Date.now().toString(36) + Math.random().toString(36).slice(2);
        picker.hidden = false;
        card.classList.add('picking');
        showDay(card);
    }

    function closePicker(card) {
        card.querySelector('.fb-picker').hidden = true;
        card.classList.remove('picking');
        setStatus(card, '');
    }

    // ---- Sending ----

    // Digits for wa.me; a plain 10-digit number is taken as Indian.
    function whatsappNumber(text) {
        var plus = /^\s*(\+|00)/.test(text);
        var digits = text.replace(/\D/g, '');
        if (plus) digits = digits.replace(/^00/, '');
        else {
            digits = digits.replace(/^0+/, '');
            if (digits.length === 10) digits = '91' + digits;
        }
        return digits.length >= (plus ? 8 : 11) && digits.length <= 15 ? digits : null;
    }

    function send(card, event) {
        var input = card.querySelector('.fb-phone input');
        var number = whatsappNumber(input.value);
        if (!number) {
            event.preventDefault();
            input.focus();
            return setStatus(card, 'Enter the guest\'s WhatsApp number (with country code if it isn\'t Indian).', true);
        }
        // The link opens WhatsApp itself, so phones don't block it as a pop-up.
        event.target.href = 'https://wa.me/' + number + '?text='
            + encodeURIComponent(card.querySelector('.fb-send').dataset.text);
        setStatus(card, 'Press Send in WhatsApp to send the bill.');
        if (input.defaultValue !== '+' + number) {
            request(card, 'phone', { phone: '+' + number }).then(function () {
                input.value = input.defaultValue = '+' + number;
            }, function () { /* only means the number isn't remembered */ });
        }
    }

    function pickContact(card) {
        navigator.contacts.select(['name', 'tel']).then(function (people) {
            var tel = people[0] && people[0].tel && people[0].tel[0];
            if (tel) card.querySelector('.fb-phone input').value = tel;
            else if (people.length) setStatus(card, 'That contact has no phone number.', true);
        }).catch(function () { setStatus(card, 'Couldn\'t open your contacts. Type the number instead.', true); });
    }

    function sharePdf(card) {
        var box = card.querySelector('.fb-send');
        setStatus(card, 'Getting the PDF…');
        var ready = box.pdf ? Promise.resolve(box.pdf) : fetch(box.dataset.link).then(function (res) {
            if (!res.ok) throw new Error('Couldn\'t get the PDF. Please try again.');
            return res.blob();
        }).then(function (blob) {
            box.pdf = new File([blob], 'Pearwoods-food-bill.pdf', { type: 'application/pdf' });
            return box.pdf;
        });
        ready.then(function (file) {
            return navigator.share({ files: [file] });
        }).then(function () { setStatus(card, ''); }).catch(function (err) {
            if (err.name === 'AbortError') return setStatus(card, '');
            setStatus(card, err.name === 'NotAllowedError' ? 'The PDF is ready. Tap "Share PDF file" once more.' : err.message, true);
        });
    }

    // A GST bill in Zoho Books also needs how it was paid.
    function closeBill(card) {
        var paidBy = card.querySelector('.fb-closing select');
        if (paidBy && !paidBy.value) {
            paidBy.focus();
            return setStatus(card, 'Choose how the guest paid.', true);
        }
        var question = paidBy ? 'Record invoice ' + paidBy.dataset.invoice + ' as paid in Zoho Books and delete the bill from Mega?'
            : 'Close this bill and delete it from Mega?';
        if (!window.confirm(question)) return;
        save(card, 'close', { paidBy: paidBy ? paidBy.value : undefined }, 'Closing…',
            paidBy ? 'Paid in Zoho Books. Bill deleted from Mega.' : 'Bill closed and deleted from Mega.');
    }

    // ---- Events ----

    list.addEventListener('click', function (event) {
        var card = event.target.closest('.fb-card');
        if (!card || card.classList.contains('fb-busy')) return;

        var step = event.target.closest('.fb-step');
        if (step) {
            var date = card.querySelector('.fb-picker select').value;
            var name = step.closest('.fb-pick').dataset.name;
            var day = card.changes[date] = card.changes[date] || {};
            day[name] = (day[name] || 0) + Number(step.dataset.step);
            return showDay(card);
        }

        var target = event.target.closest('[data-do]');
        switch (target && target.dataset.do) {
        case 'pick': return openPicker(card);
        case 'cancel': return closePicker(card);
        case 'prepare': return save(card, 'prepare', {}, 'Preparing the bill…', 'Bill saved in Mega.');
        case 'prepare-gst': return save(card, 'prepare', { gst: true }, 'Preparing the GST bill…', 'GST bill saved in Mega.');
        case 'contacts': return pickContact(card);
        case 'send': return send(card, event);
        case 'share': return sharePdf(card);
        case 'close':
            return closeBill(card);
        }
    });

    list.addEventListener('change', function (event) {
        if (event.target.matches('.fb-picker select')) showDay(event.target.closest('.fb-card'));
    });

    list.addEventListener('submit', function (event) {
        if (!event.target.matches('.fb-picker')) return;
        event.preventDefault();
        var card = event.target.closest('.fb-card');
        if (card.classList.contains('fb-busy')) return;
        save(card, 'items', { changes: changeList(card), save: card.saveId }, 'Saving…', 'Saved in Mega.');
    });

    // Don't lose items picked but not saved.
    window.addEventListener('beforeunload', function (event) {
        var unsaved = Array.from(document.querySelectorAll('.fb-card.picking')).some(function (card) {
            return changeList(card).length;
        });
        if (unsaved) event.preventDefault();
    });

    list.querySelectorAll('.fb-card').forEach(setUp);
})();
