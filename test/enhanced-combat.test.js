'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const nativeFetch = global.fetch;

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviertatzen-abilities-'));
process.env.DATA_DIR = tempDir;
process.env.JWT_SECRET = 'test-secret-only-for-the-automated-reviertatzen-suite';
const serverModule = require('../server');
const { app } = serverModule;
let server;
let base;

async function request(url, { cookie, body, method = 'GET', form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await nativeFetch(`${base}${url}`, { method, headers, body: form || (body ? JSON.stringify(body) : undefined) });
  const payload = await response.json();
  return { response, payload, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function register(name) {
  return request('/api/auth/register', { method: 'POST', body: {
    displayName: name, username: `${name.toLowerCase()}_${Date.now()}_${Math.floor(Math.random()*1000)}`, password: 'sicheres-test-passwort'
  }});
}

async function createCat(cookie, name, lat, lng) {
  const form = new FormData();
  form.append('name', name);
  form.append('address', `${name}weg 7, 3380 Wangen an der Aare`);
  form.append('lat', String(lat));
  form.append('lng', String(lng));
  form.append('photo', new Blob([Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0])], { type: 'image/png' }), `${name}.png`);
  return request('/api/cats', { method: 'POST', cookie, form });
}

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Ability-Auswahl, Power-Item, Inventar und Revierkampf laufen serverseitig', async () => {
  const alice = await register('Alice');
  const bob = await register('Bob');
  assert.equal(alice.payload.user.credits, 100);
  const aliceCatResult = await createCat(alice.cookie, 'Minka', 47.23290, 7.65470);
  const bobCatResult = await createCat(bob.cookie, 'Tiger', 47.23295, 7.65475);
  assert.equal(aliceCatResult.response.status, 201);
  assert.equal(bobCatResult.response.status, 201);

  const aliceCat = aliceCatResult.payload.cat;
  const bobCat = bobCatResult.payload.cat;
  assert.equal(aliceCat.abilities.length, 4);
  assert.equal(new Set(aliceCat.abilities.map(a => a.id)).size, 4);
  assert.ok(aliceCat.abilities.every(a => a.value === 0));

  const stateBefore = await request('/api/state', { cookie: alice.cookie });
  const matchingItem = stateBefore.payload.powerItems.find(item => aliceCat.abilities.some(ability => ability.id === item.abilityId));
  assert.ok(matchingItem, 'passendes Power-Item muss auf der Karte liegen');
  const collected = await request(`/api/power-items/${matchingItem.id}/teleport-collect`, {
    method: 'POST', cookie: alice.cookie, body: { catId: aliceCat.id }
  });
  assert.equal(collected.response.status, 200);
  assert.equal(collected.payload.cat.inventory.length, 1);
  assert.equal(collected.payload.item.abilityId, matchingItem.abilityId);
  assert.equal(collected.payload.cat.position.lat, matchingItem.lat);
  assert.equal(collected.payload.cat.position.lng, matchingItem.lng);
  assert.ok(new Date(collected.payload.cat.roamPausedUntil).getTime() > Date.now());

  const internalAlice = serverModule.db().cats.find(cat => cat.id === aliceCat.id);
  const internalBob = serverModule.db().cats.find(cat => cat.id === bobCat.id);
  internalAlice.abilities.forEach(ability => { ability.value = 100; });
  internalBob.abilities.forEach(ability => { ability.value = 0; });
  internalAlice.hunger = 0;
  internalBob.hunger = 50;

  const fight = await request('/api/fights', { method: 'POST', cookie: alice.cookie, body: {
    attackerCatId: aliceCat.id, defenderCatId: bobCat.id, travelToTerritory: true
  }});
  assert.equal(fight.response.status, 200);
  assert.equal(fight.payload.fight.rounds.length, 5);
  assert.equal(fight.payload.fight.traveled, true);
  assert.equal(fight.payload.fight.conquestEligible, true);
  assert.equal(fight.payload.fight.appliedItems.attacker.length, 1);
  assert.equal(fight.payload.fight.coinReward, 50);
  assert.equal(fight.payload.winnerOwner.credits, 150);
  assert.ok(fight.payload.fight.rounds.every(round => round.points >= 1 && round.points <= 2));
  assert.ok(fight.payload.fight.tactics.attacker.label);
  assert.ok(fight.payload.captured, 'überlegener Angreifer muss das Zielrevier erobern');
  assert.equal(fight.payload.captured.ownerCatId, aliceCat.id);
  assert.ok(fight.payload.winner.abilities.every(a => a.value >= 0 && a.value <= 100));
  assert.equal(fight.payload.winner.captures, 1);
  assert.equal(fight.payload.winner.territoryCount, 2, 'Siegerkatze behält ihr altes Revier und erhält das eroberte dazu');
  assert.equal(fight.payload.defenderTerritoriesRemaining, 0);
  const defeatedPosition = serverModule.db().cats.find(cat => cat.id === bobCat.id).position;
  assert.equal(defeatedPosition.lat, serverModule.db().settings.mainSquare.lat);
  assert.equal(defeatedPosition.lng, serverModule.db().settings.mainSquare.lng);
});

test('Futtershop kauft verschiedene Sorten atomar und verfüttert deren Energie', async () => {
  const user = await register('Shopper');
  assert.equal(user.payload.user.credits, 100);
  assert.equal(user.payload.user.catFood, 0);

  const bought = await request('/api/store/buy-food', { method: 'POST', cookie: user.cookie, body: {
    foodId: 'huehnchen_menu', quantity: 2
  }});
  assert.equal(bought.response.status, 200);
  assert.equal(bought.payload.cost, 44);
  assert.equal(bought.payload.user.credits, 56);
  assert.equal(bought.payload.user.foodInventory.huehnchen_menu, 2);

  const catResult = await createCat(user.cookie, 'Hungrig', 47.23310, 7.65490);
  const internalCat = serverModule.db().cats.find(cat => cat.id === catResult.payload.cat.id);
  internalCat.hunger = 70;
  const fed = await request(`/api/cats/${internalCat.id}/feed`, { method: 'POST', cookie: user.cookie, body: {
    foodId: 'huehnchen_menu'
  }});
  assert.equal(fed.response.status, 200);
  assert.equal(fed.payload.food.energy, 42);
  assert.equal(fed.payload.cat.hunger, 28);
  assert.equal(fed.payload.user.foodInventory.huehnchen_menu, 1);
});

test('Straßen- und Ortssuche läuft authentifiziert über den Server und nutzt den Cache', async () => {
  const user = await register('Geo');
  const query = 'Elzweg 16, Langenthal';
  let geocoderCalls = 0;
  global.fetch = async url => {
    geocoderCalls += 1;
    assert.match(String(url), /nominatim\.openstreetmap\.org\/search/);
    return new Response(JSON.stringify([{
      place_id: 123,
      display_name: 'Elzweg 16, 4900 Langenthal, Schweiz',
      lat: '47.2155896',
      lon: '7.7983701',
      type: 'house'
    }]), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const first = await request(`/api/geocode?q=${encodeURIComponent(query)}`, { cookie: user.cookie });
    assert.equal(first.response.status, 200);
    assert.equal(first.payload.results.length, 1);
    assert.equal(first.payload.results[0].lat, 47.2155896);
    assert.equal(first.payload.results[0].lng, 7.7983701);

    const second = await request(`/api/geocode?q=${encodeURIComponent(query)}`, { cookie: user.cookie });
    assert.equal(second.response.status, 200);
    assert.equal(geocoderCalls, 1, 'zweite identische Suche muss aus dem Cache kommen');

    const unauthorized = await request(`/api/geocode?q=${encodeURIComponent(query)}`);
    assert.equal(unauthorized.response.status, 401);
  } finally {
    global.fetch = nativeFetch;
  }
});
