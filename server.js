'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const AdmZip = require('adm-zip');

const app = express();
const PORT = Number(process.env.PORT || 31200);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SECRET_FILE = path.join(DATA_DIR, '.session-secret');
const COOKIE_NAME = 'rt_session';
const GAME_SPEED = 10;
const TERRITORY_RADIUS = 20;
const ROAM_RADIUS = 200;
const FEED_DISTANCE = 50;
const ATTACK_DISTANCE = 60;
const ITEM_RESPAWN_MS = 15 * 60 * 1000;
const MAX_INVENTORY = 12;
const STARTING_CREDITS = 100;
const WIN_REWARD = 50;
const MAIN_SQUARE = { lat: 47.23286, lng: 7.65469, name: 'Hauptplatz' };
const LEGACY_ADDRESS = ['Unterholz 7', '3380 Wangen an der Aare'].join(', ');
const CURRENT_ADDRESS = 'Elzweg 16, 4900 Langenthal';
const CURRENT_ADDRESS_POSITION = { lat: 47.2155896, lng: 7.7983701 };
const ABILITY_FILE = path.join(__dirname, 'abilitys.json');
const ABILITY_POOL = JSON.parse(fs.readFileSync(ABILITY_FILE, 'utf8')).abilities;
const fightLocks = new Set();
const GEOCODER_BASE_URL = process.env.GEOCODER_BASE_URL || 'https://nominatim.openstreetmap.org';
const GEOCODER_USER_AGENT = process.env.GEOCODER_USER_AGENT || 'RevierTatzen/1.2 (self-hosted cat territory game)';
const GEOCODE_CACHE_MS = 30 * 24 * 60 * 60 * 1000;
const FOOD_CATALOG = Object.freeze([
  { id: 'knusperhappen', name: 'Knusperhappen', icon: '🐟', price: 10, energy: 20, description: 'Kleiner Snack für zwischendurch.' },
  { id: 'huehnchen_menu', name: 'Hühnchen-Menü', icon: '🍗', price: 22, energy: 42, description: 'Eine kräftige Mahlzeit für aktive Revierkatzen.' },
  { id: 'lachs_power', name: 'Lachs-Power', icon: '🐠', price: 38, energy: 70, description: 'Hochwertiges Futter für den nächsten großen Kampf.' },
  { id: 'champion_festmahl', name: 'Champion-Festmahl', icon: '👑', price: 58, energy: 100, description: 'Füllt die Energie vollständig auf.' }
]);
const FIGHT_TACTICS = Object.freeze({
  balanced: { id: 'balanced', label: 'Ausgewogen', icon: '⚖️', description: 'Keine Schwäche, kein Risiko.', weights: {} },
  ambush: { id: 'ambush', label: 'Schattenangriff', icon: '🌑', description: 'Stark beim Anschleichen und ersten Sprung.', weights: { agility: 1.18, instinct: 1.14, attack: 1.08, defense: .88 } },
  power: { id: 'power', label: 'Krallensturm', icon: '⚡', description: 'Maximaler Angriff, aber weniger Verteidigung.', weights: { attack: 1.22, territory: 1.1, defense: .82, healing: .9 } },
  guard: { id: 'guard', label: 'Fellbollwerk', icon: '🛡️', description: 'Hält lange durch und kontert spät.', weights: { defense: 1.2, healing: 1.16, instinct: 1.06, attack: .88 } }
});
let geocodeQueue = Promise.resolve();
let lastGeocodeRequestAt = 0;

if (!Array.isArray(ABILITY_POOL) || ABILITY_POOL.length < 4 || new Set(ABILITY_POOL.map(a => a.id)).size !== ABILITY_POOL.length) {
  throw new Error('abilitys.json muss mindestens vier eindeutige Abilitys enthalten.');
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function sessionSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (fs.existsSync(SECRET_FILE)) return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600, flag: 'wx' });
  return secret;
}

const JWT_SECRET = sessionSecret();

const nowIso = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const randomInt = (min, max) => crypto.randomInt(min, max + 1);
const cleanText = (value, max = 120) => String(value || '').trim().replace(/[<>\u0000-\u001f]/g, '').slice(0, max);
const validCoordinate = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

function distanceMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const lat1 = a.lat * rad;
  const lat2 = b.lat * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function baseDatabase() {
  const createdAt = nowIso();
  return {
    version: 1,
    settings: {
      gameEpochReal: Date.now(),
      gameEpochWorld: new Date('2026-07-10T08:00:00.000Z').getTime(),
      gameSpeed: GAME_SPEED,
      mainSquare: MAIN_SQUARE
    },
    users: [{
      id: id(),
      username: 'admin',
      displayName: 'Administrator',
      passwordHash: bcrypt.hashSync('dd', 12),
      role: 'admin',
      credits: 1000,
      catFood: 10,
      foodInventory: { knusperhappen: 10 },
      createdAt
    }],
    cats: [],
    territories: [],
    foodStations: [{
      id: id(),
      name: 'Futterstelle Hauptplatz',
      lat: MAIN_SQUARE.lat,
      lng: MAIN_SQUARE.lng,
      territoryId: null,
      infinite: true
    }],
    fights: [],
    powerItems: []
  };
}

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = baseDatabase();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!Array.isArray(parsed.users) || !Array.isArray(parsed.cats) || !Array.isArray(parsed.territories)) throw new Error('Invalid database');
    return parsed;
  } catch (error) {
    const backup = `${DB_FILE}.broken-${Date.now()}`;
    fs.copyFileSync(DB_FILE, backup);
    const initial = baseDatabase();
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
}

let db = loadDb();
let writeQueue = Promise.resolve();

function abilityFromPool(abilityId) {
  return ABILITY_POOL.find(ability => ability.id === abilityId);
}

function randomAbilities() {
  const pool = [...ABILITY_POOL];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, 4).map(ability => ({
    id: ability.id, name: ability.name, type: ability.type,
    description: ability.description, power: ability.power, value: 0
  }));
}

function migrateDatabase() {
  let changed = false;
  const movedTerritories = new Map();
  db.powerItems = Array.isArray(db.powerItems) ? db.powerItems : [];
  if (!db.geocodeCache || typeof db.geocodeCache !== 'object' || Array.isArray(db.geocodeCache)) {
    db.geocodeCache = {};
    changed = true;
  }
  for (const user of db.users) {
    user.credits = Number.isFinite(Number(user.credits)) ? Math.max(0, Math.floor(Number(user.credits))) : STARTING_CREDITS;
    if (!user.foodInventory || typeof user.foodInventory !== 'object' || Array.isArray(user.foodInventory)) {
      const legacyFood = Math.max(0, Math.floor(Number(user.catFood || 0)));
      user.foodInventory = legacyFood ? { knusperhappen: legacyFood } : {};
      changed = true;
    }
    for (const food of FOOD_CATALOG) user.foodInventory[food.id] = Math.max(0, Math.floor(Number(user.foodInventory[food.id] || 0)));
    user.catFood = Object.values(user.foodInventory).reduce((sum, amount) => sum + Number(amount || 0), 0);
  }
  for (const cat of db.cats) {
    if (cat.address === LEGACY_ADDRESS) {
      const oldHome = validCoordinate(Number(cat.registeredPosition?.lat), Number(cat.registeredPosition?.lng))
        ? { lat: Number(cat.registeredPosition.lat), lng: Number(cat.registeredPosition.lng) }
        : null;
      const current = validCoordinate(Number(cat.position?.lat), Number(cat.position?.lng))
        ? { lat: Number(cat.position.lat), lng: Number(cat.position.lng) }
        : null;
      cat.address = CURRENT_ADDRESS;
      cat.registeredPosition = { ...CURRENT_ADDRESS_POSITION };
      if (oldHome && current && distanceMeters(oldHome, current) <= ROAM_RADIUS + 25) {
        cat.position = {
          lat: CURRENT_ADDRESS_POSITION.lat + (current.lat - oldHome.lat),
          lng: CURRENT_ADDRESS_POSITION.lng + (current.lng - oldHome.lng)
        };
      }
      changed = true;
    }
    cat.inventory = Array.isArray(cat.inventory) ? cat.inventory : [];
    cat.captures = Number(cat.captures || 0);
    cat.roamPausedUntil = cat.roamPausedUntil || null;
    if (!Array.isArray(cat.abilities)) {
      const old = cat.abilities || {};
      const mappings = [
        ['krallenhieb', old.strength], ['doppelsprung', old.agility],
        ['scharfer_instinkt', old.instinct], ['fellpanzer', old.toughness]
      ];
      cat.abilities = mappings.map(([abilityId, value]) => {
        const ability = abilityFromPool(abilityId);
        return { ...ability, value: clamp(Number(value || 0), 0, 100) };
      });
      changed = true;
    } else {
      cat.abilities = cat.abilities.slice(0, 4).map(entry => {
        const ability = abilityFromPool(entry.id) || entry;
        return { ...ability, value: clamp(Number(entry.value || 0), 0, 100) };
      });
    }
  }
  for (const territory of db.territories) {
    if (territory.address !== LEGACY_ADDRESS) continue;
    const oldCenter = validCoordinate(Number(territory.center?.lat), Number(territory.center?.lng))
      ? { lat: Number(territory.center.lat), lng: Number(territory.center.lng) }
      : null;
    territory.address = CURRENT_ADDRESS;
    territory.center = { ...CURRENT_ADDRESS_POSITION };
    movedTerritories.set(territory.id, oldCenter);
    changed = true;
  }
  for (const station of db.foodStations) {
    if (station.name === `Futterstelle ${LEGACY_ADDRESS}`) {
      station.name = `Futterstelle ${CURRENT_ADDRESS}`;
      changed = true;
    }
    const oldCenter = movedTerritories.get(station.territoryId);
    if (oldCenter && validCoordinate(Number(station.lat), Number(station.lng))) {
      station.lat = CURRENT_ADDRESS_POSITION.lat + (Number(station.lat) - oldCenter.lat);
      station.lng = CURRENT_ADDRESS_POSITION.lng + (Number(station.lng) - oldCenter.lng);
      changed = true;
    }
  }
  for (const key of Object.keys(db.geocodeCache)) {
    if (!key.includes('unterholz 7')) continue;
    delete db.geocodeCache[key];
    changed = true;
  }
  return changed;
}

function pointAround(center, minMeters = 45, maxMeters = 180) {
  const distance = randomInt(minMeters, maxMeters);
  const angle = randomInt(0, 359) * Math.PI / 180;
  return {
    lat: center.lat + (distance / 111320) * Math.cos(angle),
    lng: center.lng + (distance / (111320 * Math.cos(center.lat * Math.PI / 180))) * Math.sin(angle)
  };
}

function createPowerItem(ability, center, territoryId = null) {
  const point = pointAround(center);
  return {
    id: id(), abilityId: ability.id, name: `${ability.name}-Boost`, type: ability.type,
    lat: point.lat, lng: point.lng, territoryId, boost: randomInt(5, 15),
    collectedByCatId: null, respawnAt: null, createdAt: nowIso()
  };
}

function ensureWorldItems() {
  if (db.powerItems.length) return false;
  for (const ability of ABILITY_POOL.slice(0, 12)) db.powerItems.push(createPowerItem(ability, MAIN_SQUARE));
  return true;
}

const migrated = migrateDatabase();
const seededItems = ensureWorldItems();

function saveDb() {
  const snapshot = JSON.stringify(db, null, 2);
  const temp = `${DB_FILE}.tmp`;
  writeQueue = writeQueue.then(async () => {
    await fs.promises.writeFile(temp, snapshot);
    await fs.promises.rename(temp, DB_FILE);
  });
  return writeQueue;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

function geocodeLocation(query) {
  const normalized = cleanText(query, 120).replace(/\s+/g, ' ');
  const cacheKey = normalized.toLocaleLowerCase('de-CH');
  const cached = db.geocodeCache?.[cacheKey];
  if (cached && Date.now() - Number(cached.createdAt || 0) < GEOCODE_CACHE_MS && Array.isArray(cached.results)) {
    return Promise.resolve(cached.results);
  }

  const operation = geocodeQueue.then(async () => {
    const queuedCache = db.geocodeCache?.[cacheKey];
    if (queuedCache && Date.now() - Number(queuedCache.createdAt || 0) < GEOCODE_CACHE_MS && Array.isArray(queuedCache.results)) return queuedCache.results;

    await wait(1100 - (Date.now() - lastGeocodeRequestAt));
    lastGeocodeRequestAt = Date.now();

    const endpoint = new URL('/search', GEOCODER_BASE_URL);
    endpoint.searchParams.set('q', normalized);
    endpoint.searchParams.set('format', 'jsonv2');
    endpoint.searchParams.set('limit', '6');
    endpoint.searchParams.set('addressdetails', '1');
    endpoint.searchParams.set('accept-language', 'de');

    const response = await fetch(endpoint, {
      headers: { 'User-Agent': GEOCODER_USER_AGENT, Accept: 'application/json', 'Accept-Language': 'de-CH,de;q=0.9' },
      signal: AbortSignal.timeout(9000)
    });
    if (!response.ok) throw Object.assign(new Error(`Kartensuche ist vorübergehend nicht erreichbar (${response.status}).`), { status: 502 });
    const payload = await response.json();
    if (!Array.isArray(payload)) throw Object.assign(new Error('Die Kartensuche lieferte eine ungültige Antwort.'), { status: 502 });

    const results = payload.slice(0, 6).map(item => ({
      id: String(item.place_id || ''),
      displayName: cleanText(item.display_name, 220),
      lat: Number(item.lat),
      lng: Number(item.lon),
      type: cleanText(item.type || item.addresstype || '', 40)
    })).filter(item => item.displayName && validCoordinate(item.lat, item.lng));

    db.geocodeCache[cacheKey] = { createdAt: Date.now(), results };
    const cacheEntries = Object.entries(db.geocodeCache);
    if (cacheEntries.length > 200) {
      cacheEntries.sort((a, b) => Number(a[1].createdAt || 0) - Number(b[1].createdAt || 0));
      for (const [key] of cacheEntries.slice(0, cacheEntries.length - 200)) delete db.geocodeCache[key];
    }
    await saveDb();
    return results;
  });
  geocodeQueue = operation.catch(() => undefined);
  return operation;
}

if (migrated || seededItems) saveDb().catch(console.error);

function publicUser(user) {
  const foodInventory = Object.fromEntries(FOOD_CATALOG.map(food => [food.id, Math.max(0, Math.floor(Number(user.foodInventory?.[food.id] || 0)))]));
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    credits: Math.max(0, Math.floor(Number(user.credits || 0))),
    catFood: Object.values(foodInventory).reduce((sum, amount) => sum + amount, 0),
    foodInventory,
    createdAt: user.createdAt
  };
}

function normalizeWorld() {
  const current = Date.now();
  let changed = false;
  for (const cat of db.cats) {
    const last = new Date(cat.lastHungerAt || cat.createdAt).getTime();
    const elapsedMinutes = Math.max(0, (current - last) / 60000);
    if (elapsedMinutes >= 1) {
      const decrease = Math.floor(elapsedMinutes) * 0.35;
      cat.hunger = clamp(Number(cat.hunger || 0) + decrease, 0, 100);
      cat.lastHungerAt = new Date(last + Math.floor(elapsedMinutes) * 60000).toISOString();
      changed = true;
    }
    if (cat.eatingReadyAt && current >= new Date(cat.eatingReadyAt).getTime()) {
      const station = db.foodStations.find(item => item.id === cat.eatingStationId);
      if (station && distanceMeters(cat.position, station) <= FEED_DISTANCE) {
        cat.hunger = clamp(cat.hunger - 55, 0, 100);
        cat.lastFedAt = nowIso();
        cat.status = 'satt';
      } else {
        cat.status = 'unterwegs';
      }
      cat.eatingReadyAt = null;
      cat.eatingStationId = null;
      changed = true;
    }
  }
  for (const item of db.powerItems) {
    if (item.respawnAt && current >= new Date(item.respawnAt).getTime()) {
      item.collectedByCatId = null;
      item.respawnAt = null;
      changed = true;
    }
  }
  if (changed) saveDb().catch(console.error);
}

function gameTime() {
  const realElapsed = Date.now() - db.settings.gameEpochReal;
  return new Date(db.settings.gameEpochWorld + realElapsed * (db.settings.gameSpeed || GAME_SPEED)).toISOString();
}

function imageKind(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { ext: 'png', mime: 'image/png' };
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

function storeImage(file) {
  if (!file) return null;
  const kind = imageKind(file.buffer);
  if (!kind) throw Object.assign(new Error('Nur JPG-, PNG- oder WEBP-Bilder sind erlaubt.'), { status: 400 });
  const filename = `${id()}.${kind.ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), file.buffer, { flag: 'wx' });
  return `/uploads/${filename}`;
}

function removeImage(photoUrl) {
  if (!photoUrl || !photoUrl.startsWith('/uploads/')) return;
  const filename = path.basename(photoUrl);
  fs.promises.unlink(path.join(UPLOAD_DIR, filename)).catch(() => {});
}

function scoreCat(cat) {
  const territoryCount = db.territories.filter(t => t.ownerCatId === cat.id).length;
  const abilityScore = cat.abilities.reduce((sum, ability) => sum + ability.value, 0);
  return cat.wins * 100 + territoryCount * 250 + Number(cat.captures || 0) * 125 - cat.losses * 15 + abilityScore;
}

function sanitizeCat(cat) {
  const owner = db.users.find(user => user.id === cat.ownerId);
  return {
    ...cat,
    owner: owner ? { id: owner.id, username: owner.username, displayName: owner.displayName } : { id: null, username: 'gelöscht', displayName: 'Gelöscht' },
    territoryCount: db.territories.filter(item => item.ownerCatId === cat.id).length,
    score: scoreCat(cat)
  };
}

function userScore(user) {
  const cats = db.cats.filter(cat => cat.ownerId === user.id);
  return cats.reduce((sum, cat) => sum + scoreCat(cat), 0);
}

function createToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d', issuer: 'reviertatzen' });
}

function setSession(res, user) {
  res.cookie(COOKIE_NAME, createToken(user), {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/'
  });
}

function auth(req, res, next) {
  try {
    const token = req.cookies[COOKIE_NAME];
    if (!token) return res.status(401).json({ error: 'Bitte zuerst anmelden.' });
    const payload = jwt.verify(token, JWT_SECRET, { issuer: 'reviertatzen' });
    const user = db.users.find(item => item.id === payload.sub);
    if (!user) return res.status(401).json({ error: 'Sitzung ist nicht mehr gültig.' });
    req.user = user;
    next();
  } catch {
    res.clearCookie(COOKIE_NAME);
    res.status(401).json({ error: 'Sitzung ist abgelaufen.' });
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Nur Administratoren dürfen das.' });
  next();
}

function ownCat(req, res, next) {
  const cat = db.cats.find(item => item.id === req.params.id);
  if (!cat) return res.status(404).json({ error: 'Katze nicht gefunden.' });
  if (cat.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Diese Katze gehört dir nicht.' });
  req.cat = cat;
  next();
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const zipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024, files: 1 } });

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  // OpenStreetMap verlangt für öffentliche Kartenkacheln einen gültigen Referer.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
    try {
      const origin = new URL(req.headers.origin);
      if (origin.host !== req.headers.host) return res.status(403).json({ error: 'Ungültige Anfragequelle.' });
    } catch {
      return res.status(403).json({ error: 'Ungültige Anfragequelle.' });
    }
  }
  next();
});

const authLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 50, standardHeaders: true, legacyHeaders: false });
const actionLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });

app.use('/api/auth', authLimiter);
app.use('/api', actionLimiter);
app.use('/uploads', express.static(UPLOAD_DIR, { fallthrough: false, maxAge: '1d', immutable: false, dotfiles: 'deny' }));
app.use('/vendor/leaflet', express.static(path.join(__dirname, 'node_modules', 'leaflet', 'dist')));

app.post('/api/auth/register', async (req, res, next) => {
  try {
    const username = cleanText(req.body.username, 24).toLowerCase();
    const displayName = cleanText(req.body.displayName || username, 40);
    const password = String(req.body.password || '');
    if (!/^[a-z0-9_.-]{3,24}$/.test(username)) return res.status(400).json({ error: 'Benutzername: 3–24 Zeichen, nur Buchstaben, Zahlen, Punkt, _ oder -.' });
    if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Das Passwort muss mindestens 8 Zeichen lang sein.' });
    if (db.users.some(user => user.username.toLowerCase() === username)) return res.status(409).json({ error: 'Dieser Benutzername ist bereits vergeben.' });
    const user = {
      id: id(), username, displayName, passwordHash: await bcrypt.hash(password, 12), role: 'user',
      credits: STARTING_CREDITS, catFood: 0, foodInventory: {}, createdAt: nowIso()
    };
    db.users.push(user);
    await saveDb();
    setSession(res, user);
    res.status(201).json({ user: publicUser(user) });
  } catch (error) { next(error); }
});

app.post('/api/auth/login', async (req, res, next) => {
  try {
    const username = cleanText(req.body.username, 24).toLowerCase();
    const user = db.users.find(item => item.username.toLowerCase() === username);
    if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.passwordHash))) {
      return res.status(401).json({ error: 'Benutzername oder Passwort ist falsch.' });
    }
    setSession(res, user);
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie(COOKIE_NAME, { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

app.get('/api/geocode', auth, async (req, res, next) => {
  try {
    const query = cleanText(req.query.q, 120).replace(/\s+/g, ' ');
    if (query.length < 3) return res.status(400).json({ error: 'Bitte mindestens drei Zeichen für Straße oder Ort eingeben.' });
    const results = await geocodeLocation(query);
    res.json({ query, results, provider: 'OpenStreetMap Nominatim' });
  } catch (error) { next(error); }
});

app.get('/api/state', auth, (req, res) => {
  normalizeWorld();
  const scoreboardCats = db.cats.map(sanitizeCat).sort((a, b) => b.score - a.score);
  const scoreboardUsers = db.users.map(user => ({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    score: userScore(user),
    cats: db.cats.filter(cat => cat.ownerId === user.id).length,
    territories: db.territories.filter(t => db.cats.find(c => c.id === t.ownerCatId)?.ownerId === user.id).length
  })).sort((a, b) => b.score - a.score);
  res.json({
    me: publicUser(req.user),
    cats: db.cats.map(sanitizeCat),
    territories: db.territories,
    foodStations: db.foodStations,
    powerItems: db.powerItems.filter(item => !item.collectedByCatId),
    abilityPool: ABILITY_POOL,
    foodCatalog: FOOD_CATALOG,
    fightTactics: Object.values(FIGHT_TACTICS).map(({ weights, ...tactic }) => tactic),
    recentFights: db.fights.slice(-20).reverse(),
    scoreboard: { cats: scoreboardCats, users: scoreboardUsers },
    settings: {
      gameTime: gameTime(), gameSpeed: db.settings.gameSpeed, territoryRadius: TERRITORY_RADIUS,
      roamRadius: ROAM_RADIUS, feedDistance: FEED_DISTANCE, mainSquare: db.settings.mainSquare
    }
  });
});

app.post('/api/cats', auth, upload.single('photo'), async (req, res, next) => {
  let photoUrl;
  try {
    const name = cleanText(req.body.name, 40);
    const address = cleanText(req.body.address, 140);
    const lat = Number(req.body.lat);
    const lng = Number(req.body.lng);
    if (name.length < 2) return res.status(400).json({ error: 'Bitte einen Katzennamen eingeben.' });
    if (address.length < 5) return res.status(400).json({ error: 'Bitte die Strasse und Hausadresse eingeben.' });
    if (!validCoordinate(lat, lng)) return res.status(400).json({ error: 'Eine gültige GPS-Position wird benötigt.' });
    if (!req.file) return res.status(400).json({ error: 'Bitte ein Katzenfoto aufnehmen oder auswählen.' });
    photoUrl = storeImage(req.file);
    const catId = id();
    const territoryId = id();
    const createdAt = nowIso();
    const cat = {
      id: catId, ownerId: req.user.id, name, address, photoUrl,
      registeredPosition: { lat, lng }, position: { lat, lng },
      abilities: randomAbilities(), inventory: [], captures: 0,
      hunger: 12, lastHungerAt: createdAt, lastFedAt: createdAt,
      wins: 0, losses: 0, streak: 0, status: 'streift umher',
      homeTerritoryId: territoryId, eatingReadyAt: null, eatingStationId: null, roamPausedUntil: null,
      fightCooldownUntil: null, createdAt, updatedAt: createdAt
    };
    const territory = {
      id: territoryId, originalCatId: catId, ownerCatId: catId, name: `${name}s Revier`, address,
      center: { lat, lng }, radius: TERRITORY_RADIUS, capturedAt: createdAt, captureCount: 0
    };
    const angle = randomInt(0, 359) * Math.PI / 180;
    const stationDistance = 12;
    const station = {
      id: id(), name: `Futterstelle ${address}`, territoryId,
      lat: lat + (stationDistance / 111320) * Math.cos(angle),
      lng: lng + (stationDistance / (111320 * Math.cos(lat * Math.PI / 180))) * Math.sin(angle),
      infinite: true
    };
    db.cats.push(cat);
    db.territories.push(territory);
    db.foodStations.push(station);
    for (const ability of cat.abilities) db.powerItems.push(createPowerItem(ability, territory.center, territory.id));
    await saveDb();
    res.status(201).json({ cat: sanitizeCat(cat), territory, station });
  } catch (error) {
    if (photoUrl) removeImage(photoUrl);
    next(error);
  }
});

app.patch('/api/cats/:id', auth, ownCat, upload.single('photo'), async (req, res, next) => {
  let newPhoto;
  try {
    const cat = req.cat;
    const name = cleanText(req.body.name ?? cat.name, 40);
    const address = cleanText(req.body.address ?? cat.address, 140);
    const lat = req.body.lat === undefined ? cat.registeredPosition.lat : Number(req.body.lat);
    const lng = req.body.lng === undefined ? cat.registeredPosition.lng : Number(req.body.lng);
    if (name.length < 2 || address.length < 5 || !validCoordinate(lat, lng)) return res.status(400).json({ error: 'Name, Adresse oder GPS-Position ist ungültig.' });
    if (req.file) newPhoto = storeImage(req.file);
    const oldPhoto = cat.photoUrl;
    cat.name = name;
    cat.address = address;
    cat.registeredPosition = { lat, lng };
    if (req.body.moveCurrent === 'true' || req.body.moveCurrent === true) cat.position = { lat, lng };
    if (newPhoto) cat.photoUrl = newPhoto;
    cat.updatedAt = nowIso();
    const territory = db.territories.find(t => t.id === cat.homeTerritoryId);
    if (territory) {
      territory.name = `${name}s Revier`;
      territory.address = address;
      territory.center = { lat, lng };
    }
    await saveDb();
    if (newPhoto) removeImage(oldPhoto);
    res.json({ cat: sanitizeCat(cat) });
  } catch (error) {
    if (newPhoto) removeImage(newPhoto);
    next(error);
  }
});

app.delete('/api/cats/:id', auth, ownCat, async (req, res, next) => {
  try {
    const cat = req.cat;
    const ownedTerritories = db.territories.filter(t => t.ownerCatId === cat.id);
    for (const territory of ownedTerritories) {
      const original = db.cats.find(c => c.id === territory.originalCatId && c.id !== cat.id);
      territory.ownerCatId = original ? original.id : null;
    }
    const removedTerritoryIds = new Set(db.territories.filter(t => t.originalCatId === cat.id).map(t => t.id));
    db.territories = db.territories.filter(t => t.originalCatId !== cat.id);
    db.foodStations = db.foodStations.filter(station => !removedTerritoryIds.has(station.territoryId));
    db.cats = db.cats.filter(item => item.id !== cat.id);
    removeImage(cat.photoUrl);
    await saveDb();
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.post('/api/cats/:id/spawn-food', auth, ownCat, async (req, res, next) => {
  try {
    const cat = req.cat;
    const station = db.foodStations.reduce((best, item) => !best || distanceMeters(cat.position, item) < distanceMeters(cat.position, best) ? item : best, null);
    if (!station) return res.status(404).json({ error: 'Keine Futterstelle gefunden.' });
    cat.position = { lat: station.lat, lng: station.lng };
    cat.status = 'frisst in 10 Sekunden';
    cat.roamPausedUntil = null;
    cat.eatingStationId = station.id;
    cat.eatingReadyAt = new Date(Date.now() + 10000).toISOString();
    cat.updatedAt = nowIso();
    await saveDb();
    res.json({ cat: sanitizeCat(cat), station, waitSeconds: 10 });
  } catch (error) { next(error); }
});

app.post('/api/cats/:id/spawn-territory', auth, ownCat, async (req, res, next) => {
  try {
    const cat = req.cat;
    let candidates = db.territories.filter(t => t.ownerCatId === cat.id);
    if (!candidates.length) candidates = db.territories;
    const requested = cleanText(req.body.territoryId, 50);
    let territory = requested ? candidates.find(item => item.id === requested) : null;
    if (!territory) territory = candidates.reduce((best, item) => !best || distanceMeters(cat.position, item.center) < distanceMeters(cat.position, best.center) ? item : best, null);
    if (!territory) {
      cat.position = { lat: MAIN_SQUARE.lat, lng: MAIN_SQUARE.lng };
      cat.status = 'am Hauptplatz';
    } else {
      cat.position = { ...territory.center };
      cat.status = `in ${territory.name}`;
    }
    cat.eatingReadyAt = null;
    cat.eatingStationId = null;
    cat.roamPausedUntil = null;
    cat.updatedAt = nowIso();
    await saveDb();
    res.json({ cat: sanitizeCat(cat), territory });
  } catch (error) { next(error); }
});

app.post('/api/cats/:id/feed', auth, ownCat, async (req, res, next) => {
  try {
    const cat = req.cat;
    const availableFood = FOOD_CATALOG.find(food => food.id === cleanText(req.body.foodId, 40))
      || FOOD_CATALOG.find(food => Number(req.user.foodInventory?.[food.id] || 0) > 0);
    if (!availableFood || Number(req.user.foodInventory?.[availableFood.id] || 0) < 1) {
      return res.status(400).json({ error: 'Von dieser Futtersorte ist nichts im Inventar. Kaufe zuerst Futter im Shop.' });
    }
    req.user.foodInventory[availableFood.id] -= 1;
    req.user.catFood = Object.values(req.user.foodInventory).reduce((sum, amount) => sum + Number(amount || 0), 0);
    const hungerBefore = Number(cat.hunger || 0);
    cat.hunger = clamp(hungerBefore - availableFood.energy, 0, 100);
    cat.lastFedAt = nowIso();
    cat.status = `frisch gefüttert: ${availableFood.name}`;
    await saveDb();
    res.json({
      cat: sanitizeCat(cat), user: publicUser(req.user), food: availableFood,
      energyRestored: Math.round(hungerBefore - cat.hunger)
    });
  } catch (error) { next(error); }
});

app.post('/api/store/buy-food', auth, async (req, res, next) => {
  try {
    const food = FOOD_CATALOG.find(entry => entry.id === cleanText(req.body.foodId, 40));
    if (!food) return res.status(400).json({ error: 'Diese Futtersorte gibt es nicht.' });
    const requestedQuantity = Number(req.body.quantity || 1);
    if (!Number.isFinite(requestedQuantity)) return res.status(400).json({ error: 'Ungültige Menge.' });
    const quantity = clamp(Math.floor(requestedQuantity), 1, 20);
    const cost = quantity * food.price;
    if (req.user.credits < cost) return res.status(400).json({ error: `Nicht genug Coins. Benötigt: ${cost}.` });
    req.user.credits -= cost;
    req.user.foodInventory[food.id] = Number(req.user.foodInventory[food.id] || 0) + quantity;
    req.user.catFood = Object.values(req.user.foodInventory).reduce((sum, amount) => sum + Number(amount || 0), 0);
    await saveDb();
    res.json({ user: publicUser(req.user), food, bought: quantity, cost });
  } catch (error) { next(error); }
});

app.post('/api/power-items/:id/teleport-collect', auth, async (req, res, next) => {
  try {
    normalizeWorld();
    const item = db.powerItems.find(entry => entry.id === req.params.id);
    const cat = db.cats.find(entry => entry.id === req.body.catId);
    if (!item || item.collectedByCatId) return res.status(404).json({ error: 'Dieses Power-Item ist nicht mehr verfügbar.' });
    if (!cat) return res.status(404).json({ error: 'Katze nicht gefunden.' });
    if (cat.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Diese Katze gehört dir nicht.' });
    if (cat.inventory.length >= MAX_INVENTORY) return res.status(400).json({ error: `Das Inventar ist voll (maximal ${MAX_INVENTORY} Items).` });
    cat.position = { lat: item.lat, lng: item.lng };
    cat.status = `bei Power-Item: ${item.name}`;
    cat.roamPausedUntil = new Date(Date.now() + 30000).toISOString();
    if (distanceMeters(cat.position, item) > 5) return res.status(400).json({ error: 'Das Item konnte nicht erreicht werden.' });
    const inventoryItem = {
      id: id(), sourceItemId: item.id, abilityId: item.abilityId,
      name: item.name, boost: item.boost, collectedAt: nowIso()
    };
    cat.inventory.push(inventoryItem);
    item.collectedByCatId = cat.id;
    item.respawnAt = new Date(Date.now() + ITEM_RESPAWN_MS).toISOString();
    await saveDb();
    res.json({ cat: sanitizeCat(cat), item: inventoryItem, respawnAt: item.respawnAt });
  } catch (error) { next(error); }
});

const PHASES = [
  { label: 'Anschleichen', icon: '🌒', weights: { agility: 1, instinct: .9, debuff: .6, attack: .3, legendary: .75 } },
  { label: 'Erster Sprung', icon: '💨', weights: { attack: 1, agility: .75, instinct: .4, boost: .55, legendary: .85 } },
  { label: 'Pfotenwirbel', icon: '🐾', weights: { attack: .9, agility: .85, defense: .45, debuff: .4, legendary: .85 } },
  { label: 'Revierduell', icon: '⚔️', weights: { attack: .8, defense: .85, territory: 1, healing: .45, legendary: 1 } },
  { label: 'Nervenprobe', icon: '🔥', weights: { instinct: 1, defense: .8, debuff: .75, healing: .6, territory: .5, legendary: 1 } }
];

function consumeInventoryBoosts(cat) {
  const boosts = {};
  const applied = [];
  const remaining = [];
  const consumedAbilities = new Set();
  const assigned = new Set(cat.abilities.map(ability => ability.id));
  for (const item of cat.inventory) {
    if (assigned.has(item.abilityId) && !consumedAbilities.has(item.abilityId)) {
      boosts[item.abilityId] = clamp(Number(item.boost || 0), 0, 25);
      consumedAbilities.add(item.abilityId);
      applied.push(item);
    } else {
      remaining.push(item);
    }
  }
  cat.inventory = remaining;
  return { boosts, applied };
}

function phasePower(cat, phase, boosts, tactic) {
  return cat.abilities.reduce((sum, ability) => {
    const value = clamp(Number(ability.value || 0) + Number(boosts[ability.id] || 0), 0, 125);
    const weight = phase.weights[ability.type] ?? .25;
    const tacticFactor = tactic.weights[ability.type] ?? 1;
    const rarityFactor = .85 + clamp(Number(ability.power || 70), 0, 100) / 500;
    return sum + value * weight * tacticFactor * rarityFactor;
  }, 0);
}

function topMove(cat, phase, boosts, tactic) {
  let best = null;
  let bestScore = -Infinity;
  for (const ability of cat.abilities) {
    const value = clamp(Number(ability.value || 0) + Number(boosts[ability.id] || 0), 0, 125);
    const weight = phase.weights[ability.type] ?? .25;
    const tacticFactor = tactic.weights[ability.type] ?? 1;
    const score = value * weight * tacticFactor;
    if (score > bestScore) { bestScore = score; best = ability; }
  }
  return best ? { id: best.id, name: best.name, type: best.type } : null;
}

const CRIT_WIN_TEMPLATES = [
  (actor, foe, move) => `${actor} setzt mit ${move} einen Volltreffer und lässt ${foe} taumeln!`,
  (actor, foe, move) => `${move}! ${actor} durchbricht die Deckung von ${foe} spektakulär!`,
  (actor, foe, move) => `Ein perfekt getimter ${move} von ${actor} erschüttert ${foe} bis auf die Krallenspitzen!`,
  (actor, foe, move) => `${actor} kontert blitzschnell mit ${move} — ${foe} hat dem nichts entgegenzusetzen!`
];
const NORMAL_WIN_TEMPLATES = [
  (actor, foe, move) => `${actor} setzt ${move} ein und gewinnt die Phase knapp gegen ${foe}.`,
  (actor, foe, move) => `Mit ${move} behält ${actor} knapp die Oberhand über ${foe}.`,
  (actor, foe, move) => `${actor} nutzt ${move}, um sich gegen ${foe} durchzusetzen.`,
  (actor, foe, move) => `${foe} kann ${move} von ${actor} nur schwer kontern.`
];
const CLASH_TEMPLATES = [
  (actor, foe) => `${actor} und ${foe} liefern sich einen erbitterten Schlagabtausch — hauchdünne Entscheidung!`,
  (actor, foe) => `Beide Katzen treffen fast gleichzeitig, doch ${actor} hat die Nase knapp vorn.`
];

function pick(list) { return list[randomInt(0, list.length - 1)]; }

function fightRound(phase, attacker, defender, attackerBoosts, defenderBoosts, attackerTactic, defenderTactic, attackerMomentum, defenderMomentum, isFinal) {
  const attackBase = phasePower(attacker, phase, attackerBoosts, attackerTactic);
  const defendBase = phasePower(defender, phase, defenderBoosts, defenderTactic);
  const attackRoll = attackBase + randomInt(-8, 8) + attackerMomentum * 4 - attacker.hunger * 0.1;
  const defendRoll = defendBase + randomInt(-8, 8) + defenderMomentum * 4 - defender.hunger * 0.1;
  const winner = attackRoll >= defendRoll ? 'attacker' : 'defender';
  const margin = Math.abs(attackRoll - defendRoll);
  const critical = margin >= Math.max(18, Math.min(34, (attackBase + defendBase) * .08));
  const close = !critical && margin <= 4;
  const attackerMove = topMove(attacker, phase, attackerBoosts, attackerTactic);
  const defenderMove = topMove(defender, phase, defenderBoosts, defenderTactic);
  const winnerName = winner === 'attacker' ? attacker.name : defender.name;
  const loserName = winner === 'attacker' ? defender.name : attacker.name;
  const winnerMove = (winner === 'attacker' ? attackerMove : defenderMove)?.name || 'einem Angriff';
  let event;
  if (close) event = pick(CLASH_TEMPLATES)(winnerName, loserName);
  else if (critical) event = pick(CRIT_WIN_TEMPLATES)(winnerName, loserName, winnerMove);
  else event = pick(NORMAL_WIN_TEMPLATES)(winnerName, loserName, winnerMove);
  const damage = clamp(Math.round(9 + margin * 0.55 + (critical ? 14 : 0) + (isFinal ? 6 : 0)), 7, 42);
  return {
    label: phase.label,
    icon: phase.icon,
    attacker: Math.round(attackRoll),
    defender: Math.round(defendRoll),
    winner,
    critical,
    close,
    points: critical ? 2 : 1,
    margin: Math.round(margin),
    event,
    attackerMove,
    defenderMove,
    damage,
    finisher: Boolean(isFinal)
  };
}

app.post('/api/fights', auth, async (req, res, next) => {
  const acquiredLocks = [];
  try {
    normalizeWorld();
    const attacker = db.cats.find(cat => cat.id === req.body.attackerCatId);
    const defender = db.cats.find(cat => cat.id === req.body.defenderCatId);
    if (!attacker || !defender || attacker.id === defender.id) return res.status(400).json({ error: 'Ungültige Kampfauswahl.' });
    if (attacker.ownerId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Die angreifende Katze gehört dir nicht.' });
    if (defender.ownerId === attacker.ownerId) return res.status(400).json({ error: 'Eigene Katzen kämpfen nicht um ihre Reviere.' });
    if (attacker.hunger >= 90) return res.status(400).json({ error: `${attacker.name} ist zu hungrig und muss zuerst fressen.` });
    if (attacker.fightCooldownUntil && Date.now() < new Date(attacker.fightCooldownUntil).getTime()) {
      const seconds = Math.ceil((new Date(attacker.fightCooldownUntil).getTime() - Date.now()) / 1000);
      return res.status(429).json({ error: `${attacker.name} erholt sich noch ${seconds} Sekunden.` });
    }

    const defenderTerritories = db.territories.filter(t => t.ownerCatId === defender.id);
    const requestedTerritoryId = cleanText(req.body.targetTerritoryId, 60);
    const targetTerritory = defenderTerritories.find(t => t.id === requestedTerritoryId)
      || defenderTerritories.reduce((best, territory) => !best || distanceMeters(attacker.position, territory.center) < distanceMeters(attacker.position, best.center) ? territory : best, null);
    const lockKeys = [`cat:${attacker.id}`, `cat:${defender.id}`, targetTerritory ? `territory:${targetTerritory.id}` : null].filter(Boolean);
    if (lockKeys.some(key => fightLocks.has(key))) return res.status(409).json({ error: 'Eine beteiligte Katze oder das Revier befindet sich bereits in einem Kampf.' });
    for (const key of lockKeys) { fightLocks.add(key); acquiredLocks.push(key); }

    const traveled = Boolean(targetTerritory && req.body.travelToTerritory !== false);
    if (traveled) {
      attacker.position = { ...targetTerritory.center };
      attacker.roamPausedUntil = null;
      attacker.status = `ist serverseitig nach ${targetTerritory.name} gereist`;
    }
    const nearby = targetTerritory ? distanceMeters(attacker.position, targetTerritory.center) <= ATTACK_DISTANCE : false;
    const attackerItems = consumeInventoryBoosts(attacker);
    const defenderItems = consumeInventoryBoosts(defender);
    const attackerTactic = FIGHT_TACTICS[cleanText(req.body.tacticId, 30)] || FIGHT_TACTICS.balanced;
    const tacticValues = Object.values(FIGHT_TACTICS);
    const defenderTactic = tacticValues[randomInt(0, tacticValues.length - 1)];
    let attackerMomentum = 0;
    let defenderMomentum = 0;
    let attackerHp = 100;
    let defenderHp = 100;
    const rounds = PHASES.map((phase, phaseIndex) => {
      const isFinal = phaseIndex === PHASES.length - 1;
      const round = fightRound(phase, attacker, defender, attackerItems.boosts, defenderItems.boosts, attackerTactic, defenderTactic, attackerMomentum, defenderMomentum, isFinal);
      if (round.winner === 'attacker') {
        attackerMomentum = clamp(attackerMomentum + 1, 0, 3);
        defenderMomentum = 0;
        defenderHp = clamp(defenderHp - round.damage, isFinal ? 0 : 10, 100);
      } else {
        defenderMomentum = clamp(defenderMomentum + 1, 0, 3);
        attackerMomentum = 0;
        attackerHp = clamp(attackerHp - round.damage, isFinal ? 0 : 10, 100);
      }
      round.momentum = { attacker: attackerMomentum, defender: defenderMomentum };
      round.hp = { attacker: Math.round(attackerHp), defender: Math.round(defenderHp) };
      return round;
    });
    const attackerPoints = rounds.filter(round => round.winner === 'attacker').reduce((sum, round) => sum + round.points, 0);
    const defenderPoints = rounds.filter(round => round.winner === 'defender').reduce((sum, round) => sum + round.points, 0);
    const attackerPower = attacker.abilities.reduce((sum, ability) => sum + ability.value + (attackerItems.boosts[ability.id] || 0), 0);
    const defenderPower = defender.abilities.reduce((sum, ability) => sum + ability.value + (defenderItems.boosts[ability.id] || 0), 0);
    const tieBias = attackerPower - attacker.hunger * .45 + randomInt(-10, 10) >= defenderPower - defender.hunger * .45;
    const attackerWon = attackerPoints > defenderPoints || (attackerPoints === defenderPoints && tieBias);
    const winner = attackerWon ? attacker : defender;
    const loser = attackerWon ? defender : attacker;
    const abilityChanges = [];
    for (let index = 0; index < 4; index += 1) {
      const winnerAbility = winner.abilities[index];
      const loserAbility = loser.abilities[index];
      const up = randomInt(2, 6);
      const down = randomInt(0, 3);
      const winnerBefore = winnerAbility.value;
      const loserBefore = loserAbility.value;
      winnerAbility.value = clamp(winnerBefore + up, 0, 100);
      loserAbility.value = clamp(loserBefore - down, 0, 100);
      abilityChanges.push({
        winnerAbilityId: winnerAbility.id, winnerName: winnerAbility.name,
        winnerChange: winnerAbility.value - winnerBefore,
        loserAbilityId: loserAbility.id, loserName: loserAbility.name,
        loserChange: loserAbility.value - loserBefore
      });
    }
    winner.wins += 1;
    winner.streak = Math.max(1, winner.streak + 1);
    loser.losses += 1;
    loser.streak = Math.min(-1, loser.streak - 1);
    attacker.hunger = clamp(attacker.hunger + 12, 0, 100);
    defender.hunger = clamp(defender.hunger + 8, 0, 100);
    attacker.fightCooldownUntil = new Date(Date.now() + 5000).toISOString();
    defender.fightCooldownUntil = new Date(Date.now() + 5000).toISOString();

    let captured = null;
    if (attackerWon && nearby && targetTerritory) {
      const previousOwnerCatId = targetTerritory.ownerCatId;
      targetTerritory.ownerCatId = attacker.id;
      targetTerritory.capturedAt = nowIso();
      targetTerritory.captureCount = Number(targetTerritory.captureCount || 0) + 1;
      attacker.captures = Number(attacker.captures || 0) + 1;
      captured = { ...targetTerritory, previousOwnerCatId };
      const defenderTerritories = db.territories.filter(t => t.ownerCatId === defender.id);
      if (!defenderTerritories.length) {
        defender.position = { lat: MAIN_SQUARE.lat, lng: MAIN_SQUARE.lng };
        defender.status = 'ohne Revier am Hauptplatz';
      } else {
        defender.position = { ...defenderTerritories[0].center };
        defender.status = `zurückgedrängt in ${defenderTerritories[0].name}`;
      }
    }
    const winnerOwner = db.users.find(user => user.id === winner.ownerId);
    if (winnerOwner) winnerOwner.credits = Math.max(0, Math.floor(Number(winnerOwner.credits || 0))) + WIN_REWARD;
    winner.status = attackerWon ? 'Reviersieger' : 'Duellsieger';
    loser.status = loser.id === defender.id && captured ? loser.status : 'erholt sich';
    const fight = {
      id: id(), attackerCatId: attacker.id, defenderCatId: defender.id,
      attackerName: attacker.name, defenderName: defender.name,
      winnerCatId: winner.id, winnerName: winner.name, loserCatId: loser.id,
      rounds, abilityChanges, traveled, conquestEligible: nearby,
      points: { attacker: attackerPoints, defender: defenderPoints },
      tactics: {
        attacker: { id: attackerTactic.id, label: attackerTactic.label, icon: attackerTactic.icon },
        defender: { id: defenderTactic.id, label: defenderTactic.label, icon: defenderTactic.icon }
      },
      coinReward: WIN_REWARD,
      rewardedOwnerId: winnerOwner?.id || null,
      appliedItems: { attacker: attackerItems.applied, defender: defenderItems.applied },
      capturedTerritoryId: captured?.id || null, createdAt: nowIso()
    };
    db.fights.push(fight);
    if (db.fights.length > 500) db.fights = db.fights.slice(-500);
    await saveDb();
    res.json({
      fight, winner: sanitizeCat(winner), loser: sanitizeCat(loser), captured,
      winnerOwner: winnerOwner ? publicUser(winnerOwner) : null,
      defenderTerritoriesRemaining: db.territories.filter(t => t.ownerCatId === defender.id).length
    });
  } catch (error) { next(error); }
  finally { for (const key of acquiredLocks) fightLocks.delete(key); }
});

app.get('/api/admin/users', auth, adminOnly, (req, res) => {
  res.json({ users: db.users.map(user => ({ ...publicUser(user), cats: db.cats.filter(cat => cat.ownerId === user.id).length })) });
});

app.patch('/api/admin/users/:id', auth, adminOnly, async (req, res, next) => {
  try {
    const user = db.users.find(item => item.id === req.params.id);
    if (!user) return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
    if (req.body.role !== undefined) {
      if (!['user', 'admin'].includes(req.body.role)) return res.status(400).json({ error: 'Ungültige Rolle.' });
      if (user.id === req.user.id && req.body.role !== 'admin') return res.status(400).json({ error: 'Du kannst dir die eigene Adminrolle nicht entziehen.' });
      user.role = req.body.role;
    }
    if (req.body.password !== undefined) {
      const password = String(req.body.password);
      if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Passwort muss mindestens 8 Zeichen haben.' });
      user.passwordHash = await bcrypt.hash(password, 12);
    }
    await saveDb();
    res.json({ user: publicUser(user) });
  } catch (error) { next(error); }
});

app.delete('/api/admin/users/:id', auth, adminOnly, async (req, res, next) => {
  try {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'Das eigene Adminkonto kann nicht gelöscht werden.' });
    const user = db.users.find(item => item.id === req.params.id);
    if (!user) return res.status(404).json({ error: 'Benutzer nicht gefunden.' });
    const userCats = db.cats.filter(cat => cat.ownerId === user.id);
    for (const cat of userCats) {
      removeImage(cat.photoUrl);
      const removedIds = new Set(db.territories.filter(t => t.originalCatId === cat.id).map(t => t.id));
      db.territories = db.territories.filter(t => t.originalCatId !== cat.id && t.ownerCatId !== cat.id);
      db.foodStations = db.foodStations.filter(station => !removedIds.has(station.territoryId));
    }
    db.cats = db.cats.filter(cat => cat.ownerId !== user.id);
    db.users = db.users.filter(item => item.id !== user.id);
    await saveDb();
    res.json({ ok: true });
  } catch (error) { next(error); }
});

app.get('/api/admin/export', auth, adminOnly, async (req, res, next) => {
  try {
    await writeQueue;
    const zip = new AdmZip();
    zip.addFile('db.json', Buffer.from(JSON.stringify(db, null, 2)));
    for (const filename of fs.readdirSync(UPLOAD_DIR)) {
      if (filename === '.gitkeep') continue;
      const full = path.join(UPLOAD_DIR, filename);
      if (fs.statSync(full).isFile()) zip.addLocalFile(full, 'uploads');
    }
    zip.addFile('README.txt', Buffer.from('RevierTatzen Komplett-Export. Import ausschliesslich über das Adminpanel.'));
    const buffer = zip.toBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="reviertatzen-backup-${new Date().toISOString().slice(0, 10)}.zip"`);
    res.send(buffer);
  } catch (error) { next(error); }
});

function validateImportedDb(candidate) {
  if (!candidate || candidate.version !== 1) throw new Error('Nicht unterstützte Backup-Version.');
  for (const key of ['users', 'cats', 'territories', 'foodStations', 'fights']) {
    if (!Array.isArray(candidate[key])) throw new Error(`Backup-Feld ${key} fehlt.`);
  }
  if (!candidate.users.some(user => user.role === 'admin' && typeof user.passwordHash === 'string')) throw new Error('Backup enthält kein gültiges Adminkonto.');
  if (candidate.users.length > 10000 || candidate.cats.length > 50000) throw new Error('Backup ist zu gross.');
  if (!candidate.settings || !validCoordinate(Number(candidate.settings.mainSquare?.lat), Number(candidate.settings.mainSquare?.lng))) throw new Error('Backup-Einstellungen sind ungültig.');
  for (const cat of candidate.cats) {
    if (!cat.id || !cat.ownerId || !cat.abilities || !validCoordinate(Number(cat.position?.lat), Number(cat.position?.lng))) throw new Error('Backup enthält eine ungültige Katze.');
  }
  if (candidate.powerItems !== undefined && !Array.isArray(candidate.powerItems)) throw new Error('Power-Items im Backup sind ungültig.');
}

app.post('/api/admin/import', auth, adminOnly, zipUpload.single('backup'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Bitte eine ZIP-Backupdatei auswählen.' });
    const zip = new AdmZip(req.file.buffer);
    const entries = zip.getEntries();
    if (entries.length > 60000) return res.status(400).json({ error: 'ZIP enthält zu viele Dateien.' });
    const dbEntry = entries.find(entry => entry.entryName === 'db.json');
    if (!dbEntry || dbEntry.header.size > 20 * 1024 * 1024) return res.status(400).json({ error: 'db.json fehlt oder ist zu gross.' });
    const candidate = JSON.parse(dbEntry.getData().toString('utf8'));
    validateImportedDb(candidate);
    const allowedImages = new Map();
    for (const entry of entries) {
      if (entry.isDirectory || !entry.entryName.startsWith('uploads/')) continue;
      const filename = path.basename(entry.entryName);
      if (!/^[a-f0-9-]+\.(jpg|png|webp)$/i.test(filename)) continue;
      const data = entry.getData();
      if (data.length > 8 * 1024 * 1024 || !imageKind(data)) throw new Error(`Ungültiges Bild im Backup: ${filename}`);
      allowedImages.set(filename, data);
    }
    for (const cat of candidate.cats) {
      const filename = cat.photoUrl ? path.basename(cat.photoUrl) : null;
      cat.photoUrl = filename && allowedImages.has(filename) ? `/uploads/${filename}` : null;
    }
    const backupFile = `${DB_FILE}.before-import-${Date.now()}`;
    await writeQueue;
    fs.copyFileSync(DB_FILE, backupFile);
    for (const filename of fs.readdirSync(UPLOAD_DIR)) if (filename !== '.gitkeep') fs.unlinkSync(path.join(UPLOAD_DIR, filename));
    for (const [filename, data] of allowedImages) fs.writeFileSync(path.join(UPLOAD_DIR, filename), data, { flag: 'wx' });
    db = candidate;
    migrateDatabase();
    ensureWorldItems();
    await saveDb();
    res.clearCookie(COOKIE_NAME, { path: '/' });
    res.json({ ok: true, message: 'Backup importiert. Bitte neu anmelden.' });
  } catch (error) { next(error); }
});

app.get('/api/health', (req, res) => res.json({ ok: true, version: '1.4.0' }));

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));
app.get('/{*splat}', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((error, req, res, next) => {
  console.error(error);
  if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Datei ist zu gross.' : 'Datei konnte nicht verarbeitet werden.' });
  const status = error.status || (error instanceof SyntaxError ? 400 : 500);
  res.status(status).json({ error: status >= 500 ? 'Auf dem Server ist ein Fehler aufgetreten.' : error.message });
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`RevierTatzen läuft auf http://localhost:${PORT}`);
    if (!process.env.JWT_SECRET) console.log('Hinweis: Für Produktion JWT_SECRET als Umgebungsvariable setzen.');
  });
}

module.exports = { app, db: () => db, distanceMeters, constants: { TERRITORY_RADIUS, ROAM_RADIUS, FEED_DISTANCE } };
