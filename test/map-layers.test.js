'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

test('Kartenansicht bietet einen mobilen Karte/Satellit-Umschalter', () => {
  assert.match(html, /data-map-layer="street"/);
  assert.match(html, /data-map-layer="satellite"/);
  assert.match(html, /aria-label="Kartenansicht wählen"/);
  assert.match(app, /tile\.openstreetmap\.org/);
  assert.match(app, /World_Imagery\/MapServer\/tile\/\{z\}\/\{y\}\/\{x\}/);
  assert.match(app, /Source: Esri, Maxar, Earthstar Geographics/);
  assert.match(app, /reviertatzen-map-layer/);
  assert.match(app, /function setBaseLayer/);
  assert.match(app, /activeBaseLayer\?\.redraw\(\)/);
  assert.match(html, /app\.js\?v=1\.4\.0-map-pick-all/);
});

test('Kartenposition kann beim Registrieren von allen angemeldeten Spielern gewählt werden', () => {
  assert.match(html, /id="mapPickBtn"/);
  assert.match(html, /id="mapPickWrap"/);
  assert.match(app, /if \(!mapPickMode \|\| !state\?\.me\) return;/);
  assert.match(app, /\$\('#mapPickWrap'\)\.classList\.toggle\('hidden', Boolean\(cat\)\)/);
  assert.doesNotMatch(app, /mapPickMode \|\| state\?\.me\?\.role !== 'admin'/);
  assert.doesNotMatch(app, /nur beim Hinzufügen.*Administrator/);
});
