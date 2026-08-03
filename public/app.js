(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const esc = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
  const defaultCenter = [47.23286, 7.65469];
  const ui = {
    authScreen: $('#authScreen'), app: $('#app'), loading: $('#loading'), loginForm: $('#loginForm'), registerForm: $('#registerForm'),
    catDialog: $('#catDialog'), catForm: $('#catForm'), fightDialog: $('#fightDialog'), resultDialog: $('#resultDialog'),
    itemDialog: $('#itemDialog'), feedDialog: $('#feedDialog'), passwordDialog: $('#passwordDialog')
  };

  let state = null;
  let map = null;
  let mapLayers = L.layerGroup();
  let baseLayers = null;
  let activeBaseLayer = null;
  let catMarkers = new Map();
  let selectedDefenderId = null;
  let selectedAttackerId = null;
  let selectedTerritoryId = null;
  let selectedTacticId = 'balanced';
  let selectedItemId = null;
  let selectedItemCatId = null;
  let selectedFeedCatId = null;
  let currentView = 'map';
  let rankType = 'cats';
  let localGameAnchor = null;
  let loadInFlight = false;
  let mapPickMode = false;
  let mapPickMarker = null;
  let searchMarker = null;
  let mapSearchResults = [];
  let catSearchResults = [];

  async function api(url, options = {}) {
    const init = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
    if (options.body && !(options.body instanceof FormData) && typeof options.body !== 'string') {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const response = await fetch(url, init);
    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json') ? await response.json() : await response.text();
    if (!response.ok) throw new Error(payload?.error || 'Die Anfrage konnte nicht abgeschlossen werden.');
    return payload;
  }

  function toast(message, type = 'success') {
    const element = document.createElement('div');
    element.className = `toast ${type}`;
    element.textContent = message;
    $('#toastWrap').append(element);
    setTimeout(() => element.remove(), 4200);
  }

  function loading(show) {
    ui.loading.classList.toggle('hidden', !show);
  }

  function formatDate(value) {
    return new Intl.DateTimeFormat('de-CH', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
  }

  function formatDistance(lat, lng) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return '–';
    return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  }

  function photo(cat, className = '') {
    return cat.photoUrl ? `<img class="${className}" src="${esc(cat.photoUrl)}" alt="Foto von ${esc(cat.name)}">` : `<div class="no-photo">🐈</div>`;
  }

  function abilityCards(cat) {
    return (cat.abilities || []).map(ability => `<div class="ability" title="${esc(ability.description)}"><div class="ability-head"><span>${esc(ability.name)}</span><strong>${ability.value}</strong></div><div class="ability-line"><span style="width:${ability.value}%"></span></div></div>`).join('');
  }

  function inventoryBadges(cat) {
    if (!cat.inventory?.length) return '<span class="hint">Inventar leer</span>';
    return cat.inventory.map(item => `<span class="inventory-item" title="Boost für ${esc(item.abilityId)}">⚡ ${esc(item.name)} +${item.boost}</span>`).join('');
  }

  function showAuth() {
    ui.authScreen.classList.remove('hidden');
    ui.app.classList.add('hidden');
    state = null;
  }

  async function showApp() {
    ui.authScreen.classList.add('hidden');
    ui.app.classList.remove('hidden');
    await loadState();
    initMap();
    requestAnimationFrame(() => map?.invalidateSize());
  }

  async function loadState({ silent = false } = {}) {
    if (loadInFlight) return;
    loadInFlight = true;
    if (!silent) loading(true);
    try {
      state = await api('/api/state');
      localGameAnchor = { real: Date.now(), world: new Date(state.settings.gameTime).getTime(), speed: state.settings.gameSpeed };
      renderAll();
    } catch (error) {
      if (/anmelden|Sitzung/.test(error.message)) showAuth();
      else if (!silent) toast(error.message, 'error');
    } finally {
      loadInFlight = false;
      if (!silent) loading(false);
    }
  }

  function renderAll() {
    if (!state) return;
    $('#credits').textContent = state.me.credits;
    $('#mapCredits').textContent = state.me.credits;
    $('#foodCount').textContent = state.me.catFood;
    $('#displayName').textContent = state.me.displayName;
    $('#userRole').textContent = state.me.role === 'admin' ? 'Administrator' : `@${state.me.username}`;
    $('#userAvatar').textContent = state.me.displayName.slice(0, 1).toUpperCase();
    $('#adminNav').classList.toggle('hidden', state.me.role !== 'admin');
    renderMyCats();
    renderAllCats();
    renderRanking();
    renderShop();
    renderMap();
    if (state.me.role === 'admin') renderAdmin();
  }

  function catCard(cat, own) {
    const territories = state.territories.filter(territory => territory.ownerCatId === cat.id);
    const territoryList = territories.length
      ? `<div class="territory-list">${territories.map(territory => `<span class="territory-tag">🏠 ${esc(territory.name)}</span>`).join('')}</div>`
      : '<div class="territory-list"><span class="hint">📍 Ohne Revier – am Hauptplatz</span></div>';
    const action = own
      ? `<button class="btn btn-secondary btn-sm" data-action="feed" data-id="${cat.id}">🥫 Füttern</button><button class="btn btn-secondary btn-sm" data-action="spawn-food" data-id="${cat.id}">🍽️ Futterstelle</button><button class="btn btn-secondary btn-sm" data-action="spawn-territory" data-id="${cat.id}">🏠 Revier</button><button class="btn btn-secondary btn-sm" data-action="edit-cat" data-id="${cat.id}">✏️</button><button class="btn btn-danger btn-sm" data-action="delete-cat" data-id="${cat.id}">🗑️</button>`
      : `<button class="btn btn-purple btn-sm" data-action="fight" data-id="${cat.id}">⚔️ Angreifen</button><button class="btn btn-secondary btn-sm" data-action="show-map" data-id="${cat.id}">🗺️ Karte</button>`;
    return `<article class="cat-card"><div class="cat-cover">${photo(cat)}<div class="cat-badges">${own ? '<span class="badge badge-own">★ Meine Katze</span>' : `<span class="badge">@${esc(cat.owner.username)}</span>`}<span class="badge">🏠 ${cat.territoryCount}</span></div></div><div class="cat-body"><div class="cat-title-row"><div><div class="cat-title">${esc(cat.name)}</div><div class="cat-address">📍 ${esc(cat.address)}</div></div><div class="score">${cat.score} P</div></div>${territoryList}<div style="margin-top:12px"><div class="ability-head"><span>Hunger</span><strong>${Math.round(cat.hunger)}%</strong></div><div class="hunger-bar"><div class="hunger-fill" style="width:${cat.hunger}%"></div></div></div><div class="abilities">${abilityCards(cat)}</div>${own ? `<div class="hint">Inventar ${cat.inventory.length}/12</div><div class="inventory">${inventoryBadges(cat)}</div>` : ''}<div class="hint" style="margin-bottom:11px">⚔️ ${cat.wins} Siege · ${cat.losses} Niederlagen · Serie ${cat.streak} · ${cat.captures || 0} Eroberungen</div><div class="card-actions">${action}</div></div></article>`;
  }

  function renderMyCats() {
    const cats = state.cats.filter(cat => cat.ownerId === state.me.id);
    const wins = cats.reduce((sum, cat) => sum + cat.wins, 0);
    const losses = cats.reduce((sum, cat) => sum + cat.losses, 0);
    const territories = cats.reduce((sum, cat) => sum + cat.territoryCount, 0);
    $('#myStats').innerHTML = `<div class="stat-card"><div class="stat-label">Katzen</div><div class="stat-value">${cats.length}</div></div><div class="stat-card"><div class="stat-label">Siege</div><div class="stat-value">${wins}</div></div><div class="stat-card"><div class="stat-label">Niederlagen</div><div class="stat-value">${losses}</div></div><div class="stat-card"><div class="stat-label">Reviere</div><div class="stat-value">${territories}</div></div>`;
    $('#myCatsGrid').innerHTML = cats.length ? cats.map(cat => catCard(cat, true)).join('') : `<div class="empty"><div class="empty-icon">📷</div><strong>Noch keine Katze registriert</strong><p>Fotografiere deine erste Katze und sichere ihr ein GPS-Revier.</p><button class="btn btn-primary" data-open-cat>Katze registrieren</button></div>`;
  }

  function renderAllCats() {
    const cats = state.cats.filter(cat => cat.ownerId !== state.me.id);
    $('#allCatsGrid').innerHTML = cats.length ? cats.map(cat => catCard(cat, false)).join('') : `<div class="empty"><div class="empty-icon">🐾</div><strong>Noch keine gegnerischen Katzen</strong><p>Sobald andere Benutzer Katzen registrieren, erscheinen sie hier.</p></div>`;
  }

  function renderRanking() {
    $$('.pill[data-rank]').forEach(button => button.classList.toggle('active', button.dataset.rank === rankType));
    if (rankType === 'cats') {
      $('#rankingTable').innerHTML = `<table><thead><tr><th>Rang</th><th>Katze</th><th>Besitzer</th><th>Siege</th><th>Reviere</th><th>Punkte</th></tr></thead><tbody>${state.scoreboard.cats.map((cat, index) => `<tr><td><span class="rank rank-${index + 1}">#${index + 1}</span></td><td><div class="table-cat">${cat.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="">` : '<span>🐈</span>'}<strong>${esc(cat.name)}</strong></div></td><td>${esc(cat.owner.displayName)}</td><td>${cat.wins}</td><td>${cat.territoryCount}</td><td><strong>${cat.score}</strong></td></tr>`).join('') || '<tr><td colspan="6">Noch keine Katzen registriert.</td></tr>'}</tbody></table>`;
    } else {
      $('#rankingTable').innerHTML = `<table><thead><tr><th>Rang</th><th>Besitzer</th><th>Katzen</th><th>Reviere</th><th>Punkte</th></tr></thead><tbody>${state.scoreboard.users.map((user, index) => `<tr><td><span class="rank rank-${index + 1}">#${index + 1}</span></td><td><strong>${esc(user.displayName)}</strong><div class="hint">@${esc(user.username)}</div></td><td>${user.cats}</td><td>${user.territories}</td><td><strong>${user.score}</strong></td></tr>`).join('')}</tbody></table>`;
    }
  }

  function renderShop() {
    const inventory = state.me.foodInventory || {};
    $('#shopGrid').innerHTML = state.foodCatalog.map(food => `
      <article class="shop-card">
        <div class="shop-card-icon">${esc(food.icon)}</div>
        <div><h3>${esc(food.name)}</h3><p class="hint">${esc(food.description)}</p></div>
        <div><div class="ability-head"><span>Energie</span><strong>+${food.energy}</strong></div><div class="food-energy"><span style="width:${food.energy}%"></span></div></div>
        <div class="ability-head"><span>Im Inventar</span><strong>${Number(inventory[food.id] || 0)}</strong></div>
        <div class="quantity"><input data-food-quantity="${food.id}" type="number" min="1" max="20" value="1" aria-label="Menge ${esc(food.name)}"><button class="btn btn-primary" data-buy-food="${food.id}">${food.price} 🪙 kaufen</button></div>
      </article>`).join('');
  }

  function renderAdmin() {
    const users = [...state.scoreboard.users].map(score => {
      const full = score.id === state.me.id ? state.me : null;
      return full || { ...score, role: 'user' };
    });
    api('/api/admin/users').then(({ users: adminUsers }) => {
      if (!state || state.me.role !== 'admin') return;
      $('#adminUsers').innerHTML = adminUsers.map(user => `<div class="user-row"><div class="avatar">${esc(user.displayName.slice(0, 1).toUpperCase())}</div><div class="user-row-main"><strong>${esc(user.displayName)}</strong><small>@${esc(user.username)} · ${user.cats} Katzen · ${user.role}</small></div><button class="btn btn-secondary btn-sm" data-action="toggle-role" data-id="${user.id}" data-role="${user.role}">${user.role === 'admin' ? 'Admin ✓' : 'Zum Admin'}</button><button class="btn btn-secondary btn-sm" data-action="reset-password" data-id="${user.id}">🔑</button>${user.id !== state.me.id ? `<button class="btn btn-danger btn-sm" data-action="delete-user" data-id="${user.id}">🗑️</button>` : ''}</div>`).join('');
    }).catch(error => toast(error.message, 'error'));
    $('#adminCats').innerHTML = `<table><thead><tr><th>Katze</th><th>Besitzer</th><th>Adresse</th><th>GPS</th><th>Aktion</th></tr></thead><tbody>${state.cats.map(cat => `<tr><td><div class="table-cat">${cat.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="">` : '<span>🐈</span>'}<strong>${esc(cat.name)}</strong></div></td><td>${esc(cat.owner.displayName)}</td><td>${esc(cat.address)}</td><td>${formatDistance(cat.registeredPosition.lat, cat.registeredPosition.lng)}</td><td><button class="btn btn-secondary btn-sm" data-action="edit-cat" data-id="${cat.id}">✏️</button> <button class="btn btn-danger btn-sm" data-action="delete-cat" data-id="${cat.id}">🗑️</button></td></tr>`).join('') || '<tr><td colspan="5">Keine Katzen</td></tr>'}</tbody></table>`;
  }

  function initMap() {
    if (map) return;
    map = L.map('map', { zoomControl: true, closePopupOnClick: false }).setView(defaultCenter, 16);
    baseLayers = {
      street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png?reviertatzen=3', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap-Mitwirkende',
        crossOrigin: true
      }),
      satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 20,
        maxNativeZoom: 19,
        attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
        crossOrigin: true
      })
    };
    setBaseLayer(readStoredMapLayer());
    mapLayers.addTo(map);
    map.on('click', event => {
      if (!mapPickMode || !state?.me) return;
      const { lat, lng } = event.latlng;
      $('#catLat').value = lat.toFixed(7);
      $('#catLng').value = lng.toFixed(7);
      if (mapPickMarker) map.removeLayer(mapPickMarker);
      mapPickMarker = L.circleMarker([lat, lng], {
        radius: 11, color: '#fff', fillColor: '#b9f75b', fillOpacity: 1, weight: 4
      }).addTo(map).bindTooltip('Gewählte Katzenposition', { permanent: true, direction: 'top' });
      finishMapPick(true);
      toast(`Kartenposition übernommen: ${lat.toFixed(5)}, ${lng.toFixed(5)}`);
    });
    renderMap();
  }

  function readStoredMapLayer() {
    try { return localStorage.getItem('reviertatzen-map-layer') || 'satellite'; }
    catch { return 'satellite'; }
  }

  function setBaseLayer(mode) {
    if (!map || !baseLayers) return;
    const selectedMode = mode === 'street' ? 'street' : 'satellite';
    if (activeBaseLayer) map.removeLayer(activeBaseLayer);
    activeBaseLayer = baseLayers[selectedMode];
    activeBaseLayer.addTo(map);
    try { localStorage.setItem('reviertatzen-map-layer', selectedMode); } catch { /* Ansicht funktioniert auch ohne Gerätespeicher. */ }
    $$('[data-map-layer]').forEach(button => {
      const active = button.dataset.mapLayer === selectedMode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function territoryColor(territory) {
    const owner = state.cats.find(cat => cat.id === territory.ownerCatId);
    if (!owner) return '#7b8495';
    return owner.ownerId === state.me.id ? '#b9f75b' : '#9d7bff';
  }

  function markerIcon(cat) {
    const own = cat.ownerId === state.me.id;
    const inner = cat.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="">` : '<div class="fallback">🐈</div>';
    const hunger = Math.max(0, Math.min(100, Math.round(Number(cat.hunger || 0))));
    const hungerColor = hunger >= 70 ? '#ff627d' : hunger >= 35 ? '#ff9f43' : '#b9f75b';
    const html = `<div class="cat-marker-wrap"><div class="cat-pin ${own ? 'own' : ''}">${inner}</div><div class="cat-marker-hunger" title="Hunger ${hunger}%"><span style="width:${hunger}%;background:${hungerColor}"></span><b class="cat-marker-hunger-label">${hunger}%</b></div></div>`;
    return L.divIcon({ className: '', html, iconSize: [58, 69], iconAnchor: [29, 27], popupAnchor: [0, -28] });
  }

  function catPopup(cat) {
    const own = cat.ownerId === state.me.id;
    const buttons = own ? `<button class="btn btn-secondary btn-sm" data-action="feed" data-id="${cat.id}">🥫 Füttern</button><button class="btn btn-secondary btn-sm" data-action="spawn-food" data-id="${cat.id}">🍽️ Futter</button>` : `<button class="btn btn-purple btn-sm" data-action="fight" data-id="${cat.id}">⚔️ Angreifen</button>`;
    return `<div class="popup-head">${cat.photoUrl ? `<img class="popup-photo" src="${esc(cat.photoUrl)}" alt="">` : '<div class="popup-photo">🐈</div>'}<div><div class="popup-name">${esc(cat.name)}</div><div class="popup-owner">${own ? '★ Deine Katze' : `von ${esc(cat.owner.displayName)}`}</div></div></div><div class="hint">📍 ${esc(cat.address)}</div><div class="popup-stats">${(cat.abilities || []).map(ability => `<div class="popup-stat" title="${esc(ability.description)}">${esc(ability.name)} <strong>${ability.value}</strong></div>`).join('')}</div>${own ? `<div class="inventory">${inventoryBadges(cat)}</div>` : ''}<div class="ability-head"><span>Hunger</span><strong>${Math.round(cat.hunger)}%</strong></div><div class="hunger-bar" style="margin:4px 0 10px"><div class="hunger-fill" style="width:${cat.hunger}%"></div></div><div class="popup-actions">${buttons}</div>`;
  }

  function renderMap() {
    if (!map || !state) return;
    mapLayers.clearLayers();
    catMarkers = new Map();
    for (const territory of state.territories) {
      const owner = state.cats.find(cat => cat.id === territory.ownerCatId);
      const color = territoryColor(territory);
      const circle = L.circle([territory.center.lat, territory.center.lng], { radius: territory.radius, color, fillColor: color, fillOpacity: owner?.ownerId === state.me.id ? .30 : .18, weight: owner?.ownerId === state.me.id ? 4 : 2 }).addTo(mapLayers);
      circle.bindPopup(`<strong>${esc(territory.name)}</strong><div class="hint">${esc(territory.address)}</div><div style="margin-top:7px">Besitzer: <strong>${owner ? esc(owner.name) : 'Unbesetzt'}</strong></div><div class="hint">Eroberungen: ${territory.captureCount || 0}</div>`, { autoClose: false, closeOnClick: false });
      circle.bindTooltip(owner ? owner.name : 'Unbesetzt', { sticky: true, direction: 'top' });
    }
    for (const station of state.foodStations) {
      const icon = L.divIcon({ className: '', html: '<div class="food-pin">🥣</div>', iconSize: [35, 35], iconAnchor: [17, 17] });
      L.marker([station.lat, station.lng], { icon, zIndexOffset: 200 }).addTo(mapLayers).bindPopup(`<strong>${esc(station.name)}</strong><div class="hint">Katzen fressen im Umkreis von ${state.settings.feedDistance} m.</div>`, { autoClose: false, closeOnClick: false });
    }
    for (const item of state.powerItems || []) {
      const icon = L.divIcon({ className: '', html: '<div class="power-pin">⚡</div>', iconSize: [38, 38], iconAnchor: [19, 19] });
      L.marker([item.lat, item.lng], { icon, zIndexOffset: 250 }).addTo(mapLayers).bindPopup(`<strong>⚡ ${esc(item.name)}</strong><div class="hint">+${item.boost} für die passende Ability</div><div style="margin-top:9px"><button class="btn btn-primary btn-sm" data-action="collect-item" data-id="${item.id}">Teleportieren & sammeln</button></div>`, { autoClose: false, closeOnClick: false });
    }
    const main = state.settings.mainSquare;
    const mainIcon = L.divIcon({ className: '', html: '<div class="main-pin">🏛️</div>', iconSize: [42, 42], iconAnchor: [21, 21] });
    L.marker([main.lat, main.lng], { icon: mainIcon }).addTo(mapLayers).bindPopup('<strong>Hauptplatz</strong><div class="hint">Zuflucht für Katzen ohne Revier. Hier gibt es immer Futter.</div>', { autoClose: false, closeOnClick: false });
    for (const cat of state.cats) {
      const marker = L.marker([cat.position.lat, cat.position.lng], { icon: markerIcon(cat), title: cat.name, zIndexOffset: cat.ownerId === state.me.id ? 500 : 300 }).addTo(mapLayers);
      marker.bindPopup(catPopup(cat), { autoClose: false, closeOnClick: false, closeButton: true, maxWidth: 260 });
      catMarkers.set(cat.id, marker);
    }
  }

  function hashNumber(text) {
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    return Math.abs(hash);
  }

  function animateRoaming() {
    if (state && map) {
      const t = Date.now() / 1000;
      for (const cat of state.cats) {
        if (cat.eatingReadyAt && Date.now() < new Date(cat.eatingReadyAt).getTime()) continue;
        const marker = catMarkers.get(cat.id);
        if (cat.roamPausedUntil && Date.now() < new Date(cat.roamPausedUntil).getTime()) {
          if (marker) marker.setLatLng([cat.position.lat, cat.position.lng]);
          continue;
        }
        const territory = state.territories.find(item => item.ownerCatId === cat.id);
        if (!marker) continue;
        const center = territory?.center || state.settings.mainSquare;
        const seed = hashNumber(cat.id);
        const maxRadius = territory ? state.settings.roamRadius : 32;
        const radius = territory ? 28 + (seed % Math.max(1, maxRadius - 28)) : 8 + (seed % 24);
        const angle = t * (0.035 + (seed % 12) / 700) + seed;
        const wobble = .55 + .45 * Math.sin(t * .017 + seed);
        const lat = center.lat + (radius * wobble / 111320) * Math.cos(angle);
        const lng = center.lng + (radius * wobble / (111320 * Math.cos(center.lat * Math.PI / 180))) * Math.sin(angle);
        marker.setLatLng([lat, lng]);
      }
    }
    requestAnimationFrame(animateRoaming);
  }

  function updateClock() {
    if (!localGameAnchor) return;
    const value = new Date(localGameAnchor.world + (Date.now() - localGameAnchor.real) * localGameAnchor.speed);
    const hour = value.getUTCHours();
    let phase = 'Nacht'; let icon = '🌙';
    if (hour >= 6 && hour < 11) { phase = 'Vormittag'; icon = '🌤️'; }
    else if (hour >= 11 && hour < 15) { phase = 'Mittag'; icon = '☀️'; }
    else if (hour >= 15 && hour < 21) { phase = 'Abend'; icon = '🌇'; }
    $('#clockIcon').textContent = icon;
    $('#clockPhase').textContent = `${phase} · ${localGameAnchor.speed}×`;
    $('#clockTime').textContent = value.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  }

  function navigate(view) {
    currentView = view;
    $$('.view').forEach(element => element.classList.toggle('active', element.id === `view-${view}`));
    $$('.nav-btn[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    if (view === 'map') setTimeout(() => {
      map?.invalidateSize();
      activeBaseLayer?.redraw();
    }, 50);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function locate({ forForm = false } = {}) {
    if (!navigator.geolocation) return toast('GPS wird von diesem Gerät nicht unterstützt.', 'error');
    toast('GPS-Position wird ermittelt …');
    navigator.geolocation.getCurrentPosition(position => {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;
      if (forForm) {
        $('#catLat').value = lat.toFixed(7);
        $('#catLng').value = lng.toFixed(7);
      } else {
        map?.setView([lat, lng], 18);
        L.circleMarker([lat, lng], { radius: 9, color: '#fff', fillColor: '#56d7e5', fillOpacity: 1, weight: 3 }).addTo(mapLayers).bindPopup('Dein aktueller Standort').openPopup();
      }
      toast('GPS-Position übernommen.');
    }, error => toast(error.code === 1 ? 'Standortfreigabe wurde nicht erteilt.' : 'GPS-Position konnte nicht ermittelt werden.', 'error'), { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 });
  }

  function showSearchMessage(container, message, type = 'info') {
    container.classList.remove('hidden');
    container.innerHTML = `<div class="search-result ${type === 'error' ? 'search-error' : ''}" role="status"><strong>${esc(message)}</strong></div>`;
  }

  function renderLocationResults(results, container, mode) {
    if (mode === 'map') mapSearchResults = results;
    else catSearchResults = results;
    container.classList.remove('hidden');
    if (!results.length) {
      container.innerHTML = '<div class="search-result" role="status"><strong>Kein passender Ort gefunden.</strong><small>Versuche Straße, Hausnummer, PLZ und Ort gemeinsam.</small></div>';
      return;
    }
    container.innerHTML = results.map((result, index) => `<button class="search-result" type="button" data-search-result="${mode}" data-search-index="${index}"><strong>📍 ${esc(result.displayName)}</strong><small>${Number(result.lat).toFixed(5)}, ${Number(result.lng).toFixed(5)}</small></button>`).join('');
  }

  async function searchLocations(mode) {
    const input = mode === 'map' ? $('#mapLocationSearch') : $('#catLocationSearch');
    const container = mode === 'map' ? $('#mapLocationResults') : $('#catLocationResults');
    const query = input.value.trim();
    if (query.length < 3) {
      showSearchMessage(container, 'Bitte mindestens 3 Zeichen eingeben.', 'error');
      input.focus();
      return;
    }
    showSearchMessage(container, 'Ort wird gesucht …');
    try {
      const payload = await api(`/api/geocode?q=${encodeURIComponent(query)}`);
      renderLocationResults(payload.results || [], container, mode);
    } catch (error) {
      showSearchMessage(container, error.message, 'error');
    }
  }

  function selectLocation(mode, index) {
    const result = (mode === 'map' ? mapSearchResults : catSearchResults)[index];
    if (!result) return;
    const lat = Number(result.lat);
    const lng = Number(result.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return toast('Der Suchtreffer enthält keine gültige Position.', 'error');
    if (!map) initMap();
    map.setView([lat, lng], 18);
    requestAnimationFrame(() => {
      map.invalidateSize();
      activeBaseLayer?.redraw();
    });
    if (searchMarker) map.removeLayer(searchMarker);
    searchMarker = L.circleMarker([lat, lng], {
      radius: 10, color: '#fff', fillColor: '#56d7e5', fillOpacity: 1, weight: 4
    }).addTo(map).bindPopup(`<strong>📍 Suchtreffer</strong><div class="hint">${esc(result.displayName)}</div>`, { autoClose: false, closeOnClick: false });

    if (mode === 'cat') {
      $('#catAddress').value = result.displayName.slice(0, 140);
      $('#catLat').value = lat.toFixed(7);
      $('#catLng').value = lng.toFixed(7);
      $('#catLocationSearch').value = result.displayName;
      $('#catLocationResults').classList.add('hidden');
      toast('Adresse und GPS-Position wurden übernommen.');
    } else {
      $('#mapLocationSearch').value = result.displayName;
      $('#mapLocationResults').classList.add('hidden');
      searchMarker.openPopup();
    }
  }

  function openCatDialog(cat = null) {
    ui.catForm.reset();
    $('#catId').value = cat?.id || '';
    $('#catDialogTitle').textContent = cat ? `${cat.name} bearbeiten` : 'Katze registrieren';
    $('#saveCatBtn').textContent = cat ? 'Änderungen speichern' : 'Katze registrieren';
    $('#catName').value = cat?.name || '';
    $('#catAddress').value = cat?.address || '';
    $('#catLat').value = cat?.registeredPosition?.lat || '';
    $('#catLng').value = cat?.registeredPosition?.lng || '';
    $('#catLocationSearch').value = cat?.address || '';
    $('#catLocationResults').classList.add('hidden');
    $('#catLocationResults').innerHTML = '';
    catSearchResults = [];
    $('#catPhoto').required = !cat;
    $('#mapPickWrap').classList.toggle('hidden', Boolean(cat));
    $('#photoPreview').innerHTML = cat?.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="Vorschau">` : '📷 Foto aufnehmen oder auswählen';
    ui.catDialog.showModal();
    if (!cat) locate({ forForm: true });
  }

  function startMapPick() {
    if (!state?.me) return toast('Bitte zuerst anmelden.', 'error');
    if ($('#catId').value) return toast('Die Kartenposition kann beim Registrieren einer neuen Katze gewählt werden.', 'error');
    if (!map) initMap();
    clearMapPickMarker();
    mapPickMode = true;
    ui.catDialog.close();
    navigate('map');
    $('#map').classList.add('map-pick-active');
    $('#mapPickHint').classList.remove('hidden');
    setTimeout(() => map?.invalidateSize(), 50);
    toast('Klicke jetzt die gewünschte Katzenposition auf der Karte an.');
  }

  function finishMapPick(reopenForm = false) {
    mapPickMode = false;
    $('#map').classList.remove('map-pick-active');
    $('#mapPickHint').classList.add('hidden');
    if (reopenForm && !ui.catDialog.open) setTimeout(() => ui.catDialog.showModal(), 120);
  }

  function clearMapPickMarker() {
    if (map && mapPickMarker) map.removeLayer(mapPickMarker);
    mapPickMarker = null;
  }

  function openFight(defenderId) {
    const defender = state.cats.find(cat => cat.id === defenderId);
    const ownCats = state.cats.filter(cat => cat.ownerId === state.me.id);
    const defenderTerritories = state.territories.filter(territory => territory.ownerCatId === defenderId);
    if (!defender) return;
    if (!ownCats.length) return toast('Registriere zuerst eine eigene Katze.', 'error');
    selectedDefenderId = defenderId;
    selectedAttackerId = null;
    selectedTerritoryId = defenderTerritories[0]?.id || null;
    selectedTacticId = 'balanced';
    $('#startFightBtn').disabled = true;
    $('#fightOpponent').innerHTML = `${defender.photoUrl ? `<img src="${esc(defender.photoUrl)}" alt="">` : '<div class="popup-photo">🐈</div>'}<div><div class="hint">Gegner</div><strong style="font-size:20px">${esc(defender.name)}</strong><div class="hint">${esc(defender.address)} · ${defender.territoryCount} Reviere</div></div>`;
    $('#territoryChoices').innerHTML = defenderTerritories.length
      ? defenderTerritories.map((territory, index) => `<button class="territory-choice${index === 0 ? ' selected' : ''}" data-territory-choice="${territory.id}"><span>🏠</span><div><strong>${esc(territory.name)}</strong><div class="hint">${esc(territory.address)} · ${territory.captureCount || 0} bisherige Eroberungen</div></div></button>`).join('')
      : '<div class="empty"><strong>Kein Revier mehr vorhanden</strong><p>Das Duell ist möglich, aber es kann kein Gebiet erobert werden.</p></div>';
    $('#tacticChoices').innerHTML = state.fightTactics.map(tactic => `<button class="strategy-choice${tactic.id === selectedTacticId ? ' selected' : ''}" data-tactic="${tactic.id}"><span>${esc(tactic.icon)}</span><div><strong>${esc(tactic.label)}</strong><div class="hint">${esc(tactic.description)}</div></div></button>`).join('');
    $('#fighterList').innerHTML = ownCats.map(cat => `<button class="fighter-choice" data-fighter="${cat.id}">${cat.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="">` : '<span>🐈</span>'}<div><strong>${esc(cat.name)}</strong><div class="hint">⚔️ ${cat.wins}/${cat.losses} · Hunger ${Math.round(cat.hunger)}% · ${cat.inventory.length} Items</div><div class="hint">${cat.abilities.map(a => `${esc(a.name)} ${a.value}`).join(' · ')}</div></div><span>${Math.round(cat.abilities.reduce((sum, a) => sum + a.value, 0) / 4)}</span></button>`).join('');
    ui.fightDialog.showModal();
  }

  function openFeed(catId) {
    const cat = state.cats.find(entry => entry.id === catId && entry.ownerId === state.me.id);
    if (!cat) return;
    selectedFeedCatId = catId;
    $('#feedCatInfo').innerHTML = `${cat.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="">` : '<div class="popup-photo">🐈</div>'}<div><strong style="font-size:20px">${esc(cat.name)}</strong><div class="hint">Aktueller Hunger: ${Math.round(cat.hunger)}%</div></div>`;
    $('#feedOptions').innerHTML = state.foodCatalog.map(food => {
      const count = Number(state.me.foodInventory?.[food.id] || 0);
      return `<button class="feed-choice" data-feed-food="${food.id}" ${count < 1 ? 'disabled' : ''}><span style="font-size:28px">${esc(food.icon)}</span><div><strong>${esc(food.name)}</strong><div class="hint">+${food.energy} Energie · ${esc(food.description)}</div></div><span class="feed-count">× ${count}</span></button>`;
    }).join('');
    ui.feedDialog.showModal();
  }

  async function feedCat(foodId) {
    if (!selectedFeedCatId) return;
    loading(true);
    try {
      const result = await api(`/api/cats/${selectedFeedCatId}/feed`, { method: 'POST', body: { foodId } });
      ui.feedDialog.close();
      toast(`${result.cat.name} erhält ${result.energyRestored} Energie durch ${result.food.name}.`);
      await loadState({ silent: true });
    } catch (error) { toast(error.message, 'error'); }
    finally { loading(false); }
  }

  function openItem(itemId) {
    const item = state.powerItems.find(entry => entry.id === itemId);
    const ownCats = state.cats.filter(cat => cat.ownerId === state.me.id);
    if (!item) return toast('Dieses Item ist nicht mehr verfügbar.', 'error');
    if (!ownCats.length) return toast('Registriere zuerst eine eigene Katze.', 'error');
    selectedItemId = itemId;
    selectedItemCatId = null;
    $('#collectItemBtn').disabled = true;
    $('#itemInfo').innerHTML = `<strong style="font-size:19px">⚡ ${esc(item.name)}</strong><div class="hint">Boost +${item.boost} für Ability-ID „${esc(item.abilityId)}“</div>`;
    $('#itemCatList').innerHTML = ownCats.map(cat => {
      const matching = cat.abilities.some(ability => ability.id === item.abilityId);
      return `<button class="fighter-choice" data-item-cat="${cat.id}">${cat.photoUrl ? `<img src="${esc(cat.photoUrl)}" alt="">` : '<span>🐈</span>'}<div><strong>${esc(cat.name)}</strong><div class="hint">Inventar ${cat.inventory.length}/12 · ${matching ? '✓ passende Ability' : 'Item kann später aufbewahrt werden'}</div></div></button>`;
    }).join('');
    ui.itemDialog.showModal();
  }

  async function collectPowerItem() {
    if (!selectedItemId || !selectedItemCatId) return;
    ui.itemDialog.close();
    loading(true);
    try {
      const result = await api(`/api/power-items/${selectedItemId}/teleport-collect`, { method: 'POST', body: { catId: selectedItemCatId } });
      toast(`${result.cat.name} steht jetzt 30 Sekunden am Item und hat ${result.item.name} eingesammelt.`);
      await loadState({ silent: true });
      navigate('map');
      catMarkers.get(selectedItemCatId)?.openPopup();
    } catch (error) { toast(error.message, 'error'); }
    finally { loading(false); }
  }

  let battleSequence = null;

  function hpClass(value) {
    if (value <= 25) return 'critical-low';
    if (value <= 55) return 'low';
    return '';
  }

  function hitSound(critical) {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContext();
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = critical ? 'sawtooth' : 'square';
      oscillator.frequency.value = critical ? 180 : 260;
      oscillator.frequency.exponentialRampToValueAtTime(critical ? 70 : 130, ctx.currentTime + .18);
      gain.gain.setValueAtTime(critical ? .22 : .12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(.0001, ctx.currentTime + (critical ? .3 : .18));
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start();
      oscillator.stop(ctx.currentTime + .32);
    } catch { /* Sound ist optional. */ }
  }

  function momentumDots(count) {
    return [0, 1, 2].map(index => `<span class="${index < count ? 'lit' : ''}">🔥</span>`).join('');
  }

  function renderArena(attackerCat, defenderCat, fight) {
    return `
      <div id="battleArena" class="battle-arena">
        <div class="crit-flash" id="critFlash"></div>
        <div class="battle-fighter left" id="arenaAttacker">
          <div class="battle-photo-wrap">${attackerCat?.photoUrl ? `<img class="battle-photo" src="${esc(attackerCat.photoUrl)}" alt="">` : '<div class="battle-photo">🐈</div>'}</div>
          <div class="battle-name">${esc(fight.attackerName)}</div>
          <div class="hp-track"><div class="hp-fill" id="hpAttacker" style="width:100%"></div></div>
          <div class="battle-tactic">${esc(fight.tactics.attacker.icon)} ${esc(fight.tactics.attacker.label)}</div>
          <div class="battle-momentum" id="momentumAttacker">${momentumDots(0)}</div>
        </div>
        <div class="battle-vs">VS</div>
        <div class="battle-fighter right" id="arenaDefender">
          <div class="battle-photo-wrap">${defenderCat?.photoUrl ? `<img class="battle-photo" src="${esc(defenderCat.photoUrl)}" alt="">` : '<div class="battle-photo">🐈</div>'}</div>
          <div class="battle-name">${esc(fight.defenderName)}</div>
          <div class="hp-track"><div class="hp-fill" id="hpDefender" style="width:100%"></div></div>
          <div class="battle-tactic">${esc(fight.tactics.defender.icon)} ${esc(fight.tactics.defender.label)}</div>
          <div class="battle-momentum" id="momentumDefender">${momentumDots(0)}</div>
        </div>
      </div>
      <div id="battleRounds" class="battle-rounds"></div>
      <div id="battleSummary"></div>`;
  }

  function renderRoundCard(round, fight) {
    const move = round.winner === 'attacker' ? round.attackerMove : round.defenderMove;
    const cls = round.finisher ? 'finisher' : (round.critical ? 'critical' : '');
    const tag = round.finisher ? '· FINISHER!' : (round.critical ? '· KRITISCH!' : '');
    return `<div class="round-card ${cls}"><div><strong>${esc(round.icon)} ${esc(round.label)} ${tag}</strong><div class="hint">${esc(round.event)}</div>${move ? `<span class="move-tag">${esc(move.name)}</span>` : ''}<div class="battle-momentum">${momentumDots(round.momentum.attacker)}${momentumDots(round.momentum.defender)}</div></div><div class="round-score"><strong>${round.attacker} : ${round.defender}</strong><div class="hint">+${round.points} ${round.winner === 'attacker' ? esc(fight.attackerName) : esc(fight.defenderName)}</div></div></div>`;
  }

  function renderSummary(fight, result) {
    const usedItems = [...fight.appliedItems.attacker, ...fight.appliedItems.defender];
    return `
      <div class="battle-summary">
        <div class="winner-banner"><div class="trophy">🏆</div><h3>${esc(fight.winnerName)} gewinnt!</h3><div>${esc(fight.attackerName)} gegen ${esc(fight.defenderName)}</div></div>
        <div class="reward">🪙 +${fight.coinReward} Coins für ${esc(result.winnerOwner?.displayName || 'den Sieger')}</div>
        ${result.captured ? `<div class="capture">✨ ${esc(result.captured.name)} gehört jetzt ${esc(fight.winnerName)}!<br><small>${result.defenderTerritoriesRemaining ? `${result.defenderTerritoriesRemaining} gegnerische Reviere verbleiben.` : 'Der Gegner hat kein Revier mehr und wurde zum Hauptplatz versetzt.'}</small></div>` : ''}
        <div class="battle-total"><span>${esc(fight.attackerName)} ${fight.points.attacker}</span><span>:</span><span>${fight.points.defender} ${esc(fight.defenderName)}</span></div>
        <div class="hint" style="text-align:center;margin:10px 0">${usedItems.length ? `⚡ ${usedItems.length} Item(s) eingesetzt` : ''}</div>
        <h3>Ability-Entwicklung</h3>${fight.abilityChanges.map(change => `<div class="hint">▲ ${esc(change.winnerName)} +${change.winnerChange} · ▼ ${esc(change.loserName)} ${change.loserChange}</div>`).join('')}
        <p class="hint">Ability-Werte und Coin-Prämie wurden vollständig serverseitig berechnet.</p>`;
  }

  async function playBattleSequence(fight, result) {
    const rounds = fight.rounds;
    const roundsHost = $('#battleRounds');
    let index = 0;
    let cancelled = false;
    battleSequence = {
      cancel() { cancelled = true; },
      skipToEnd() {
        cancelled = true;
        roundsHost.innerHTML = rounds.map(round => renderRoundCard(round, fight)).join('');
        const lastRound = rounds[rounds.length - 1];
        $('#hpAttacker').style.width = `${lastRound.hp.attacker}%`;
        $('#hpAttacker').className = `hp-fill ${hpClass(lastRound.hp.attacker)}`;
        $('#hpDefender').style.width = `${lastRound.hp.defender}%`;
        $('#hpDefender').className = `hp-fill ${hpClass(lastRound.hp.defender)}`;
        $('#battleSummary').innerHTML = renderSummary(fight, result);
        celebrate();
      }
    };
    const step = async () => {
      if (cancelled || index >= rounds.length) {
        if (!cancelled) { $('#battleSummary').innerHTML = renderSummary(fight, result); celebrate(); }
        battleSequence = null;
        return;
      }
      const round = rounds[index];
      index += 1;
      const card = document.createElement('div');
      card.innerHTML = renderRoundCard(round, fight);
      roundsHost.append(card.firstElementChild);
      roundsHost.scrollTop = roundsHost.scrollHeight;
      $('#hpAttacker').style.width = `${round.hp.attacker}%`;
      $('#hpAttacker').className = `hp-fill ${hpClass(round.hp.attacker)}`;
      $('#hpDefender').style.width = `${round.hp.defender}%`;
      $('#hpDefender').className = `hp-fill ${hpClass(round.hp.defender)}`;
      $('#momentumAttacker').innerHTML = momentumDots(round.momentum.attacker);
      $('#momentumDefender').innerHTML = momentumDots(round.momentum.defender);
      const hitTarget = round.winner === 'attacker' ? $('#arenaDefender') : $('#arenaAttacker');
      hitTarget?.classList.add('hit');
      setTimeout(() => hitTarget?.classList.remove('hit'), 400);
      hitSound(round.critical);
      if (round.critical || round.finisher) {
        $('#battleArena')?.classList.add('arena-shake');
        $('#critFlash')?.style.setProperty('animation', 'none');
        void $('#critFlash')?.offsetWidth;
        $('#critFlash')?.style.setProperty('animation', 'crit-flash .4s ease');
        setTimeout(() => $('#battleArena')?.classList.remove('arena-shake'), 350);
      }
      if (round.hp.attacker <= 0) $('#arenaAttacker')?.classList.add('knockout');
      if (round.hp.defender <= 0) $('#arenaDefender')?.classList.add('knockout');
      await new Promise(resolve => setTimeout(resolve, round.critical || round.finisher ? 1500 : 1050));
      if (!cancelled) step();
    };
    step();
  }

  async function startFight() {
    if (!selectedAttackerId || !selectedDefenderId) return;
    const attackerCat = state.cats.find(cat => cat.id === selectedAttackerId);
    const defenderCat = state.cats.find(cat => cat.id === selectedDefenderId);
    ui.fightDialog.close();
    loading(true);
    try {
      const result = await api('/api/fights', { method: 'POST', body: {
        attackerCatId: selectedAttackerId,
        defenderCatId: selectedDefenderId,
        targetTerritoryId: selectedTerritoryId,
        tacticId: selectedTacticId,
        travelToTerritory: true
      } });
      const fight = result.fight;
      $('#fightResult').innerHTML = renderArena(attackerCat, defenderCat, fight);
      ui.resultDialog.showModal();
      playBattleSequence(fight, result);
      await loadState({ silent: true });
    } catch (error) { toast(error.message, 'error'); }
    finally { loading(false); }
  }

  function celebrate() {
    const colors = ['#b9f75b', '#9d7bff', '#ff9f43', '#56d7e5', '#ff627d'];
    const host = $('#particles');
    for (let i = 0; i < 90; i += 1) {
      const particle = document.createElement('i');
      particle.className = 'particle';
      particle.style.left = `${Math.random() * 100}%`;
      particle.style.background = colors[i % colors.length];
      particle.style.setProperty('--drift', `${(Math.random() - .5) * 350}px`);
      particle.style.animationDelay = `${Math.random() * .45}s`;
      host.append(particle);
      setTimeout(() => particle.remove(), 2500);
    }
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioContext();
      [523, 659, 784, 1047].forEach((frequency, index) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.frequency.value = frequency;
        oscillator.type = 'triangle';
        gain.gain.setValueAtTime(.0001, ctx.currentTime + index * .11);
        gain.gain.exponentialRampToValueAtTime(.16, ctx.currentTime + index * .11 + .02);
        gain.gain.exponentialRampToValueAtTime(.0001, ctx.currentTime + index * .11 + .28);
        oscillator.connect(gain).connect(ctx.destination);
        oscillator.start(ctx.currentTime + index * .11);
        oscillator.stop(ctx.currentTime + index * .11 + .3);
      });
    } catch { /* Sound ist optional. */ }
  }

  async function catAction(action, catId) {
    const cat = state.cats.find(item => item.id === catId);
    if (!cat) return;
    if (action === 'fight') return openFight(catId);
    if (action === 'feed') return openFeed(catId);
    if (action === 'edit-cat') return openCatDialog(cat);
    if (action === 'show-map') {
      navigate('map');
      map?.setView([cat.registeredPosition.lat, cat.registeredPosition.lng], 18);
      catMarkers.get(catId)?.openPopup();
      return;
    }
    if (action === 'delete-cat') {
      if (!confirm(`${cat.name} wirklich löschen? Foto, ursprüngliches Revier und Statistik werden entfernt.`)) return;
      loading(true);
      try { await api(`/api/cats/${catId}`, { method: 'DELETE' }); toast(`${cat.name} wurde gelöscht.`); await loadState({ silent: true }); }
      catch (error) { toast(error.message, 'error'); } finally { loading(false); }
      return;
    }
    const endpoint = action === 'spawn-food' ? 'spawn-food' : 'spawn-territory';
    loading(true);
    try {
      const result = await api(`/api/cats/${catId}/${endpoint}`, { method: 'POST', body: {} });
      if (action === 'spawn-food') toast(`${cat.name} wartet jetzt 10 Sekunden und frisst danach.`);
      else if (action === 'spawn-territory') toast(`${cat.name} wurde ins nächstgelegene Revier gesetzt.`);
      await loadState({ silent: true });
      if (action.startsWith('spawn')) { navigate('map'); catMarkers.get(catId)?.openPopup(); }
    } catch (error) { toast(error.message, 'error'); } finally { loading(false); }
  }

  async function adminAction(action, userId, target) {
    if (action === 'toggle-role') {
      const newRole = target.dataset.role === 'admin' ? 'user' : 'admin';
      if (!confirm(`Rolle wirklich auf „${newRole}“ ändern?`)) return;
      try { await api(`/api/admin/users/${userId}`, { method: 'PATCH', body: { role: newRole } }); toast('Rolle aktualisiert.'); await loadState({ silent: true }); }
      catch (error) { toast(error.message, 'error'); }
    } else if (action === 'reset-password') {
      $('#passwordUserId').value = userId;
      $('#newPassword').value = '';
      ui.passwordDialog.showModal();
    } else if (action === 'delete-user') {
      if (!confirm('Benutzer samt allen Katzen und Revieren endgültig löschen?')) return;
      try { await api(`/api/admin/users/${userId}`, { method: 'DELETE' }); toast('Benutzer gelöscht.'); await loadState({ silent: true }); }
      catch (error) { toast(error.message, 'error'); }
    }
  }

  document.addEventListener('click', event => {
    const close = event.target.closest('[data-close]');
    if (close) {
      close.closest('dialog')?.close();
      if (close.dataset.view) navigate(close.dataset.view);
      return;
    }
    const nav = event.target.closest('[data-view]');
    if (nav) return navigate(nav.dataset.view);
    const open = event.target.closest('[data-open-cat]');
    if (open) return openCatDialog();
    const searchResult = event.target.closest('[data-search-result]');
    if (searchResult) return selectLocation(searchResult.dataset.searchResult, Number(searchResult.dataset.searchIndex));
    const fighter = event.target.closest('[data-fighter]');
    if (fighter) {
      selectedAttackerId = fighter.dataset.fighter;
      $$('[data-fighter]').forEach(choice => choice.classList.toggle('selected', choice === fighter));
      $('#startFightBtn').disabled = false;
      return;
    }
    const territoryChoice = event.target.closest('[data-territory-choice]');
    if (territoryChoice) {
      selectedTerritoryId = territoryChoice.dataset.territoryChoice;
      $$('[data-territory-choice]').forEach(choice => choice.classList.toggle('selected', choice === territoryChoice));
      return;
    }
    const tacticChoice = event.target.closest('[data-tactic]');
    if (tacticChoice) {
      selectedTacticId = tacticChoice.dataset.tactic;
      $$('[data-tactic]').forEach(choice => choice.classList.toggle('selected', choice === tacticChoice));
      return;
    }
    const feedChoice = event.target.closest('[data-feed-food]');
    if (feedChoice) return feedCat(feedChoice.dataset.feedFood);
    const buyFood = event.target.closest('[data-buy-food]');
    if (buyFood) {
      const foodId = buyFood.dataset.buyFood;
      const quantity = Math.max(1, Math.min(20, Number($(`[data-food-quantity="${foodId}"]`)?.value || 1)));
      loading(true);
      api('/api/store/buy-food', { method: 'POST', body: { foodId, quantity } })
        .then(async result => { toast(`${result.bought} × ${result.food.name} für ${result.cost} Coins gekauft.`); await loadState({ silent: true }); })
        .catch(error => toast(error.message, 'error'))
        .finally(() => loading(false));
      return;
    }
    const itemCat = event.target.closest('[data-item-cat]');
    if (itemCat) {
      selectedItemCatId = itemCat.dataset.itemCat;
      $$('[data-item-cat]').forEach(choice => choice.classList.toggle('selected', choice === itemCat));
      $('#collectItemBtn').disabled = false;
      return;
    }
    const actionButton = event.target.closest('[data-action]');
    if (actionButton) {
      const { action, id } = actionButton.dataset;
      if (action === 'collect-item') openItem(id);
      else if (['toggle-role', 'reset-password', 'delete-user'].includes(action)) adminAction(action, id, actionButton);
      else catAction(action, id);
    }
  });

  $$('[data-auth-switch]').forEach(button => button.addEventListener('click', () => {
    ui.loginForm.classList.toggle('hidden', button.dataset.authSwitch === 'register');
    ui.registerForm.classList.toggle('hidden', button.dataset.authSwitch !== 'register');
  }));

  ui.loginForm.addEventListener('submit', async event => {
    event.preventDefault(); loading(true);
    try { await api('/api/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(ui.loginForm)) }); await showApp(); }
    catch (error) { toast(error.message, 'error'); } finally { loading(false); }
  });

  ui.registerForm.addEventListener('submit', async event => {
    event.preventDefault(); loading(true);
    try { await api('/api/auth/register', { method: 'POST', body: Object.fromEntries(new FormData(ui.registerForm)) }); await showApp(); }
    catch (error) { toast(error.message, 'error'); } finally { loading(false); }
  });

  $('#logoutBtn').addEventListener('click', async () => { try { await api('/api/auth/logout', { method: 'POST' }); } finally { showAuth(); } });
  $('#quickAddCat').addEventListener('click', () => openCatDialog());
  $('#mapAddCat').addEventListener('click', () => openCatDialog());
  $('#locateBtn').addEventListener('click', () => locate());
  $('#formLocateBtn').addEventListener('click', () => locate({ forForm: true }));
  $$('[data-map-layer]').forEach(button => button.addEventListener('click', () => setBaseLayer(button.dataset.mapLayer)));
  $('#mapLocationSearchBtn').addEventListener('click', () => searchLocations('map'));
  $('#catLocationSearchBtn').addEventListener('click', () => searchLocations('cat'));
  $('#mapLocationSearch').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchLocations('map'); }
  });
  $('#catLocationSearch').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchLocations('cat'); }
  });
  $('#mapPickBtn').addEventListener('click', startMapPick);
  $('#cancelMapPickBtn').addEventListener('click', () => finishMapPick(true));
  $('#startFightBtn').addEventListener('click', startFight);
  $('#skipBattleBtn').addEventListener('click', () => battleSequence?.skipToEnd());
  ui.resultDialog.addEventListener('close', () => battleSequence?.cancel());
  $('#collectItemBtn').addEventListener('click', collectPowerItem);

  $('#catPhoto').addEventListener('change', event => {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { $('#photoPreview').innerHTML = `<img src="${reader.result}" alt="Vorschau">`; };
    reader.readAsDataURL(file);
  });

  ui.catForm.addEventListener('submit', async event => {
    event.preventDefault();
    const catId = $('#catId').value;
    const data = new FormData(ui.catForm);
    data.delete('catId');
    loading(true);
    try {
      await api(catId ? `/api/cats/${catId}` : '/api/cats', { method: catId ? 'PATCH' : 'POST', body: data });
      ui.catDialog.close(); finishMapPick(false); clearMapPickMarker(); toast(catId ? 'Katze wurde aktualisiert.' : 'Katze und Revier wurden registriert.');
      await loadState({ silent: true }); navigate('my-cats');
    } catch (error) { toast(error.message, 'error'); } finally { loading(false); }
  });

  $$('.pill[data-rank]').forEach(button => button.addEventListener('click', () => { rankType = button.dataset.rank; renderRanking(); }));
  $('#exportBtn').addEventListener('click', () => { window.location.href = '/api/admin/export'; });
  $('#importInput').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file || !confirm('Achtung: Der aktuelle Datenstand wird vollständig durch dieses Backup ersetzt. Fortfahren?')) return;
    const data = new FormData(); data.append('backup', file); loading(true);
    try { const result = await api('/api/admin/import', { method: 'POST', body: data }); toast(result.message); setTimeout(showAuth, 900); }
    catch (error) { toast(error.message, 'error'); } finally { loading(false); event.target.value = ''; }
  });

  $('#passwordForm').addEventListener('submit', async event => {
    event.preventDefault();
    try { await api(`/api/admin/users/${$('#passwordUserId').value}`, { method: 'PATCH', body: { password: $('#newPassword').value } }); ui.passwordDialog.close(); toast('Passwort wurde geändert.'); }
    catch (error) { toast(error.message, 'error'); }
  });

  setInterval(updateClock, 500);
  setInterval(() => { if (state && !document.hidden) loadState({ silent: true }); }, 10000);
  requestAnimationFrame(animateRoaming);

  api('/api/me').then(showApp).catch(showAuth);
})();
