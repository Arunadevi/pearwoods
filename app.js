var express = require('express');
const path = require('path');
const { loadGallery, thumbnailHandler } = require('./lib/gallery');
const dinnerMenu = require('./data/dinner-menu.json');

var app = express();
const port = process.env.PORT || 3001;
app.set('port', (port));
app.use(express.static(path.join(__dirname, './public')));
app.use('/thumbs', thumbnailHandler());
// views is directory for all template files
app.set('views', __dirname + '/views');
app.set('view engine', 'ejs');
app.get('/', (req, res) => res.render('pages/index', { gallery: loadGallery() }));
app.get('/menu', (req, res) => res.render('pages/dinner-menu', { menu: dinnerMenu }));
app.get('/dinner-menu', (req, res) => res.redirect(301, '/menu'));

app.listen(port, () => console.log(`Listening on port ${port}`))
