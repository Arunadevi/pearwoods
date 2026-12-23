$(document).ready(function(){
    // The static pages are only rebuilt on a push, so keep the year current here.
    $('.copyright-year').text(new Date().getFullYear());

    if ($.fn.slick) {
        $('.slider-for.birds').slick({
            slidesToShow: 1,
            slidesToScroll: 1,
            arrows: false,
            fade: true,
            asNavFor: '.gallery.birds'
        });
        $('.gallery.birds').slick({
            adaptiveHeight: true,
            respondTo: 'slider',
            slidesToScroll: 1,
            slidesToShow: 5,
            asNavFor: '.slider-for.birds',
            dots: true,
            centerMode: true,
            focusOnSelect: true,
            responsive: [{ breakpoint: 768, settings: { slidesToShow: 3 } }]
        });

    }

    $("#menu-close").click(function(e) {
        e.preventDefault();
        $("#sidebar-wrapper").toggleClass("active");
    });
    $("#menu-toggle").click(function(e) {
        e.preventDefault();
        $("#sidebar-wrapper").toggleClass("active");
    });
    $("#sidebar-wrapper .sidebar-nav li a").click(function() {
        $("#sidebar-wrapper").removeClass("active");
    });
    $('a[href*=#]:not([href=#])').click(function() {
        if (location.pathname.replace(/^\//, '') == this.pathname.replace(/^\//, '') || location.hostname == this.hostname) {

            var target = $(this.hash);
            target = target.length ? target : $('[name=' + this.hash.slice(1) + ']');
            if (target.length) {
                $('html,body').animate({
                    scrollTop: target.offset().top
                }, 1000);
                return false;
            }
        }
    });
});
