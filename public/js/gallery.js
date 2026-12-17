// Gallery: section filters and a simple full-screen photo viewer.
(function () {
    var grid = document.querySelector('.gallery-grid');
    if (!grid) return;
    var tiles = Array.prototype.slice.call(grid.querySelectorAll('.gallery-tile'));
    var filters = Array.prototype.slice.call(document.querySelectorAll('.gallery-filter'));

    // On phones only the first few photos show until "Show all" is tapped
    // (CSS hides .over-limit tiles on small screens only).
    var PREVIEW_COUNT = 8;
    var expanded = false;
    var moreBox = document.querySelector('.gallery-more');
    var moreBtn = moreBox && moreBox.querySelector('.gallery-more-btn');

    function applyFilter(filter) {
        var shown = 0;
        tiles.forEach(function (tile) {
            var show = filter === 'all' || tile.getAttribute('data-section') === filter;
            tile.classList.toggle('hidden-tile', !show);
            tile.classList.toggle('over-limit', show && !expanded && shown >= PREVIEW_COUNT);
            if (show) shown++;
        });
        if (moreBox) {
            moreBox.classList.toggle('needed', !expanded && shown > PREVIEW_COUNT);
            moreBtn.textContent = 'Show all ' + shown + ' photos';
        }
    }
    var currentFilter = 'all';
    filters.forEach(function (button) {
        button.addEventListener('click', function () {
            currentFilter = button.getAttribute('data-filter');
            filters.forEach(function (b) { b.classList.toggle('active', b === button); });
            applyFilter(currentFilter);
        });
    });
    if (moreBtn) {
        moreBtn.addEventListener('click', function () {
            expanded = true;
            applyFilter(currentFilter);
        });
    }
    applyFilter(currentFilter);

    var box = document.getElementById('lightbox');
    var img = box.querySelector('img');
    var caption = box.querySelector('figcaption');
    var current = -1;

    function visibleTiles() {
        return tiles.filter(function (t) { return !t.classList.contains('hidden-tile'); });
    }
    function show(index) {
        var list = visibleTiles();
        if (!list.length) return;
        current = (index + list.length) % list.length;
        var tile = list[current];
        img.src = tile.getAttribute('href');
        img.alt = tile.querySelector('img').alt;
        caption.textContent = tile.getAttribute('data-caption') + '  ·  ' + (current + 1) + ' / ' + list.length;
        box.classList.add('open');
        box.setAttribute('aria-hidden', 'false');
    }
    function close() {
        box.classList.remove('open');
        box.setAttribute('aria-hidden', 'true');
        img.removeAttribute('src');
    }

    tiles.forEach(function (tile) {
        tile.addEventListener('click', function (e) {
            e.preventDefault();
            show(visibleTiles().indexOf(tile));
        });
    });
    box.querySelector('.lightbox-close').addEventListener('click', close);
    box.querySelector('.lightbox-prev').addEventListener('click', function () { show(current - 1); });
    box.querySelector('.lightbox-next').addEventListener('click', function () { show(current + 1); });
    box.addEventListener('click', function (e) { if (e.target === box) close(); });
    document.addEventListener('keydown', function (e) {
        if (!box.classList.contains('open')) return;
        if (e.key === 'Escape') close();
        if (e.key === 'ArrowLeft') show(current - 1);
        if (e.key === 'ArrowRight') show(current + 1);
    });

    var startX = null;
    box.addEventListener('touchstart', function (e) { startX = e.touches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', function (e) {
        if (startX === null) return;
        var dx = e.changedTouches[0].clientX - startX;
        if (Math.abs(dx) > 40) show(current + (dx < 0 ? 1 : -1));
        startX = null;
    });
})();
