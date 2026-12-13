/* =========================================================
   MotoGPS — rotas rápidas para motoboy
   Locais salvos no próprio navegador (localStorage)
   Mapa: OpenStreetMap / Esri · Busca: Nominatim
   Rotas: Valhalla (fallback OSRM)
   ========================================================= */
(() => {
  'use strict';

  const CFG = {
    nominatim: 'https://nominatim.openstreetmap.org',
    valhalla: 'https://valhalla1.openstreetmap.de/route',
    osrm: 'https://router.project-osrm.org/route/v1/driving',
    storeKey: 'motogps.places.v2',
    tileLight: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    tileDarkBase: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    tileDarkRefs: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
  };

  const MODES = {
    bike: { label: 'Bike', icon: '🚲', costings: ['bicycle'], speed: 16 },
    moto: { label: 'Moto', icon: '🏍️', costings: ['motorcycle', 'motor_scooter', 'auto'], speed: 32 },
    car: { label: 'Carro', icon: '🚗', costings: ['auto'], speed: 30 },
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const uid = () => Math.random().toString(36).slice(2, 9);
  const digits = (s) => String(s || '').replace(/\D/g, '');

  function fmtPhone(value) {
    const d = digits(value);
    if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return value || '';
  }

  const state = {
    places: [],
    myPos: null,
    myMarker: null,
    myAccuracy: null,
    dest: null,
    origin: { type: 'me' },
    mode: 'moto',
    route: null,
    nav: { active: false, index: 0, sound: true, arrived: false },
    watchId: null,
    pickOnMap: false,
    editingId: null,
    formCoords: null,
    coordsDirty: false,
    tileStyle: 'dark',
    geoCache: new Map(),
    searchHits: [],
    geoTimer: null,
    lastGeo: 0,
    wakeLock: null,
    startMarker: null,
    savingDest: false,
  };

  /* =========================================================
     Utilidades
     ========================================================= */
  function toast(message, ms = 3600) {
    const box = $('toasts');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .25s ease, transform .25s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(() => el.remove(), 260);
    }, ms);
  }

  function fetchJson(url, opts = {}, ms = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { ...opts, signal: ctrl.signal })
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .finally(() => clearTimeout(timer));
  }

  function haversine(a, b) {
    const R = 6371000;
    const rad = (d) => (d * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat);
    const dLon = rad(b.lon - a.lon);
    const s = Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function fmtDistance(m) {
    if (!isFinite(m) || m <= 0) return '0 m';
    if (m < 950) return Math.round(m / 10) * 10 + ' m';
    return (m / 1000).toFixed(1).replace('.', ',') + ' km';
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    if (s < 45) return 'menos de 1 min';
    const min = Math.round(s / 60);
    if (min < 60) return min + ' min';
    const h = Math.floor(min / 60);
    const mm = min % 60;
    return mm ? `${h} h ${mm} min` : `${h} h`;
  }

  function etaText(route) {
    if (!route || !route.duration) return '—';
    const when = new Date(Date.now() + route.duration * 1000);
    return when.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  function decodePolyline(str, precision = 6) {
    let index = 0, lat = 0, lng = 0;
    const out = [];
    const factor = Math.pow(10, precision);
    while (index < str.length) {
      let shift = 0, result = 0, byte;
      do {
        byte = str.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      lat += result & 1 ? ~(result >> 1) : result >> 1;

      shift = 0; result = 0;
      do {
        byte = str.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      lng += result & 1 ? ~(result >> 1) : result >> 1;

      out.push([lat / factor, lng / factor]);
    }
    return out;
  }

  function stepIcon(text = '') {
    const t = String(text).toLowerCase();
    if (/chegou|chegar|destino final|final da rota/.test(t)) return '🏁';
    if (/rotat|rotary|redonda/.test(t)) return '🔄';
    if (/retorne|retornar|inverta|meia volta|uturn/.test(t)) return '↩️';
    if (/direita/.test(t)) return '↪️';
    if (/esquerda/.test(t)) return '↩️';
    if (/rampa|túnel|ponte|suba/.test(t)) return '↗️';
    if (/continue|siga|em frente|mantenha/.test(t)) return '⬆️';
    return '➡️';
  }

  function placeIcon(p) {
    const n = `${p.name || ''} ${p.notes || ''}`.toLowerCase();
    if (/(casa|apart|resid|lar\b|minha)/.test(n)) return '🏠';
    if (/(restaur|lanch|pizz|hamb|padar|sushi|aça[ií]|acai|comida)/.test(n)) return '🍔';
    if (/(merc|farm|super|hortifr|atacad)/.test(n)) return '🛒';
    if (/(bar|caf[eé]|conveni|padoca)/.test(n)) return '☕';
    if (/(trab|empresa|loja|escrit|oficina|galp|dep[oó]sito)/.test(n)) return '🏢';
    if (/(hospital|cl[ií]nic|posto|upa|farm[aá]cia)/.test(n)) return '🏥';
    if (/(escola|facul|curso|creche)/.test(n)) return '🎓';
    if (/(hotel|pousada|motel)/.test(n)) return '🏨';
    return '📍';
  }

  function placeAddress(p) {
    let line = [p.address, p.number].filter(Boolean).join(', ');
    if (p.district) line += (line ? ' — ' : '') + p.district;
    if (p.city) line += (line ? ', ' : '') + p.city;
    return line || 'Sem endereço';
  }

  function geoQuery(p) {
    return [p.address, p.number, p.district, p.city].filter(Boolean).join(', ');
  }

  function pinIcon(emoji, kind = '') {
    return L.divIcon({
      className: '',
      html: `<div class="pin ${kind}">${emoji}</div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
    });
  }

  /* =========================================================
     Armazenamento
     ========================================================= */
  function persist() {
    try {
      localStorage.setItem(CFG.storeKey, JSON.stringify(state.places));
    } catch (e) {
      console.warn('Não foi possível salvar', e);
    }
  }

  function loadPlaces() {
    try {
      const raw = JSON.parse(localStorage.getItem(CFG.storeKey) || '[]');
      state.places = Array.isArray(raw) ? raw.filter((p) => p && p.id && p.name) : [];
    } catch {
      state.places = [];
    }
  }

  /* =========================================================
     Mapa
     ========================================================= */
  if (!window.L) {
    document.body.insertAdjacentHTML('beforeend',
      '<div style="position:fixed;inset:0;display:grid;place-items:center;padding:24px;text-align:center;background:#0a0e13;z-index:9999">' +
      '<div><h2>Não foi possível carregar o mapa 😕</h2><p style="margin-top:8px;color:#8ea1b8">Verifique sua internet e recarregue a página.</p></div></div>');
    return;
  }

  const map = L.map('map', {
    zoomControl: false,
    center: [-23.5505, -46.6333],
    zoom: 12,
    zoomSnap: 0.5,
    attributionControl: true,
  });
  map.attributionControl.setPrefix(false);

  let tileLayers = [];
  function setTileStyle(style) {
    state.tileStyle = style;
    tileLayers.forEach((layer) => map.removeLayer(layer));
    tileLayers = [];
    const dark = style === 'dark';

    if (dark) {
      const opts = { maxZoom: 20, maxNativeZoom: 16, subdomains: 'abc' };
      tileLayers.push(L.tileLayer(CFG.tileDarkBase, {
        ...opts,
        attribution: 'Tiles &copy; <a href="https://www.esri.com/">Esri</a> — Esri, HERE, Garmin, &copy; OpenStreetMap',
      }).addTo(map));
      tileLayers.push(L.tileLayer(CFG.tileDarkRefs, opts).addTo(map));
    } else {
      tileLayers.push(L.tileLayer(CFG.tileLight, {
        maxZoom: 19,
        subdomains: 'abc',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map));
    }

    const btn = $('styleBtn');
    if (btn) btn.textContent = dark ? '🌙' : '☀️';
  }
  setTileStyle('dark');

  const routeLayer = L.layerGroup().addTo(map);
  const placeLayer = L.layerGroup().addTo(map);
  const destLayer = L.layerGroup().addTo(map);

  /* =========================================================
     Localização do usuário
     ========================================================= */
  function setMyPos(lat, lon, accuracy) {
    state.myPos = { lat, lon, accuracy: accuracy || 0 };
    const latlng = [lat, lon];
    if (!state.myMarker) {
      state.myMarker = L.marker(latlng, {
        icon: L.divIcon({
          className: '',
          html: '<div class="dot-me"></div>',
          iconSize: [18, 18],
          iconAnchor: [9, 9],
        }),
        interactive: false,
        zIndexOffset: 1200,
      }).addTo(map);
      state.myAccuracy = L.circle(latlng, {
        radius: Math.max(25, accuracy || 40),
        color: '#2f9bff',
        weight: 1,
        fillColor: '#2f9bff',
        fillOpacity: 0.1,
        interactive: false,
      }).addTo(map);
    } else {
      state.myMarker.setLatLng(latlng);
      state.myAccuracy.setLatLng(latlng).setRadius(Math.max(25, accuracy || 40));
    }
    if (state.nav.active) updateNav();
  }

  function locateUser({ fly = true, silent = false } = {}) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        if (!silent) toast('Este navegador não tem geolocalização');
        reject(new Error('Geolocalização indisponível'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude, accuracy } = pos.coords;
          setMyPos(latitude, longitude, accuracy);
          if (fly) map.flyTo([latitude, longitude], Math.max(map.getZoom(), 16), { duration: 0.8 });
          resolve({ lat: latitude, lon: longitude });
        },
        (err) => {
          if (!silent) {
            toast(err && err.code === 1
              ? 'Permita o acesso à localização no navegador para traçar rotas'
              : 'Não consegui pegar sua localização agora. Tente de novo.');
          }
          reject(new Error('Não foi possível obter sua localização'));
        },
        { enableHighAccuracy: true, timeout: 13000, maximumAge: 30000 }
      );
    });
  }

  function startWatch() {
    if (!navigator.geolocation || state.watchId != null) return;
    state.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setMyPos(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      },
      () => {},
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 4000 }
    );
  }

  function stopWatch() {
    if (state.watchId != null) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
  }

  /* =========================================================
     Nominatim — busca e geocodificação
     ========================================================= */
  async function geoFetch(url) {
    const wait = 1100 - (Date.now() - state.lastGeo);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    state.lastGeo = Date.now();
    return fetchJson(url, {}, 13000);
  }

  async function geocode(text) {
    const q = String(text || '').trim();
    if (!q) return [];
    const key = 'q:' + q.toLowerCase();
    if (state.geoCache.has(key)) return state.geoCache.get(key);

    const params = new URLSearchParams({
      format: 'jsonv2',
      addressdetails: '1',
      limit: '6',
      'accept-language': 'pt-BR',
      countrycodes: 'br',
      q,
    });
    if (state.myPos) {
      const d = 0.9;
      params.set('viewbox', [
        state.myPos.lon - d,
        state.myPos.lat + d,
        state.myPos.lon + d,
        state.myPos.lat - d,
      ].join(','));
    }
    const data = await geoFetch(`${CFG.nominatim}/search?${params}`);
    state.geoCache.set(key, data);
    return data;
  }

  async function reverseGeocode(lat, lon) {
    const params = new URLSearchParams({
      format: 'jsonv2',
      addressdetails: '1',
      zoom: '18',
      'accept-language': 'pt-BR',
      lat,
      lon,
    });
    return geoFetch(`${CFG.nominatim}/reverse?${params}`);
  }

  function parseHit(h) {
    const a = h.address || {};
    const road = a.road || a.pedestrian || a.footway || a.residential || a.path || h.name || '';
    const city = a.city || a.town || a.village || a.municipality || '';
    return {
      name: h.name || road || String(h.display_name || '').split(',')[0],
      address: road || String(h.display_name || '').split(',')[0],
      number: a.house_number || '',
      district: a.suburb || a.neighbourhood || a.city_district || '',
      city,
      lat: Number(h.lat),
      lon: Number(h.lon),
      display: h.display_name || road,
    };
  }

  /* =========================================================
     Resultados da busca
     ========================================================= */
  function hideResults() {
    $('searchResults').classList.add('hidden');
    $('searchResults').innerHTML = '';
  }

  function showResultsLoading() {
    const box = $('searchResults');
    box.innerHTML = '<div class="result-loading">Buscando endereços…</div>';
    box.classList.remove('hidden');
  }

  function renderResults(local, hits) {
    const rows = [];

    local.forEach((p) => {
      rows.push(
        `<button class="result" type="button" data-local="${esc(p.id)}">` +
        `<span class="result-ico">${placeIcon(p)}</span>` +
        `<span class="result-body"><strong>${esc(p.name)}</strong><small>${esc(placeAddress(p))}</small></span>` +
        `<span class="result-tag">salvo</span></button>`
      );
    });

    hits.forEach((h, i) => {
      const parsed = parseHit(h);
      rows.push(
        `<button class="result" type="button" data-hit="${i}">` +
        `<span class="result-ico">📌</span>` +
        `<span class="result-body"><strong>${esc(parsed.name)}</strong><small>${esc(parsed.display)}</small></span>` +
        `</button>`
      );
    });

    if (!rows.length) {
      rows.push('<div class="result-empty">Nada encontrado. Tente incluir o bairro ou a cidade.</div>');
    }

    const box = $('searchResults');
    box.innerHTML = rows.join('');
    box.classList.remove('hidden');
    state.searchHits = hits;

    box.querySelectorAll('.result').forEach((el) => {
      el.addEventListener('click', () => {
        if (el.dataset.local) {
          const place = state.places.find((p) => p.id === el.dataset.local);
          hideResults();
          if (place) routeToPlace(place);
          return;
        }
        const hit = hits[Number(el.dataset.hit)];
        if (!hit) return;
        hideResults();
        chooseSearchHit(hit);
      });
    });
  }

  function chooseSearchHit(hit) {
    const parsed = parseHit(hit);
    state.dest = {
      name: parsed.name,
      address: parsed.display,
      lat: parsed.lat,
      lon: parsed.lon,
      fields: {
        address: parsed.address,
        number: parsed.number,
        district: parsed.district,
        city: parsed.city,
      },
    };
    resetRouteView();
    showTab('rota');
    openModeSheet();
  }

  async function runSearch(text) {
    const q = String(text || '').trim();
    if (q.length < 2) {
      toast('Digite pelo menos 2 letras para buscar');
      return;
    }

    const needle = q.toLowerCase();
    const local = state.places
      .filter((p) => [p.name, p.address, p.number, p.district, p.city, p.ref, p.notes]
        .filter(Boolean).join(' ').toLowerCase().includes(needle))
      .slice(0, 4);

    showResultsLoading();
    try {
      const hits = await geocode(q);
      renderResults(local, Array.isArray(hits) ? hits : []);
    } catch (err) {
      console.warn(err);
      renderResults(local, []);
      toast('A busca está indisponível agora. Tente novamente em instantes.');
    }
  }

  /* =========================================================
     Rotas
     ========================================================= */
  async function valhallaRoute(origin, dest, costing) {
    const body = {
      locations: [
        { lat: origin.lat, lon: origin.lon },
        { lat: dest.lat, lon: dest.lon },
      ],
      costing,
      units: 'kilometers',
      directions_options: { units: 'kilometers', language: 'pt-BR' },
    };
    const url = `${CFG.valhalla}?json=${encodeURIComponent(JSON.stringify(body))}`;
    const data = await fetchJson(url, {}, 12000);
    const trip = data && data.trip;
    if (!trip || !trip.legs || !trip.legs.length) throw new Error('Rota não encontrada');

    const leg = trip.legs[0];
    const coords = decodePolyline(leg.shape || '', 6);
    if (coords.length < 2) throw new Error('Rota vazia');

    const steps = (leg.maneuvers || []).map((m) => {
      const idx = m.begin_shape_index;
      const point = coords[idx] ? { lat: coords[idx][0], lon: coords[idx][1] } : null;
      return {
        instruction: String(m.instruction || 'Siga em frente').replace(/<[^>]+>/g, ''),
        distance: Math.max(0, (m.length || 0) * 1000),
        time: m.time || 0,
        location: point,
      };
    });

    return {
      provider: 'valhalla',
      distance: ((trip.summary && trip.summary.length) || 0) * 1000,
      duration: (trip.summary && trip.summary.time) || 0,
      coords,
      steps,
    };
  }

  function osrmText(step) {
    const m = step.maneuver || {};
    const name = step.name || step.ref || '';
    const on = name ? ` — ${name}` : '';
    const dir = {
      uturn: 'Retorne',
      'sharp right': 'Curva acentuada à direita',
      right: 'Vire à direita',
      'slight right': 'Mantenha-se à direita',
      straight: 'Siga em frente',
      'slight left': 'Mantenha-se à esquerda',
      left: 'Vire à esquerda',
      'sharp left': 'Curva acentuada à esquerda',
    }[m.modifier] || 'Siga em frente';

    switch (m.type) {
      case 'depart':
        return 'Siga' + on;
      case 'arrive':
        return 'Você chegou ao destino';
      case 'roundabout':
      case 'rotary':
        return `Na rotatória, pegue a ${m.exit || 1}ª saída` + on;
      case 'merge':
        return 'Entre' + on;
      case 'end of road':
        return `No fim da via, ${dir.toLowerCase()}` + on;
      case 'use lane':
        return 'Mantenha-se na faixa correta' + on;
      case 'continue':
      case 'new name':
        return 'Continue' + on;
      default:
        return dir + on;
    }
  }

  async function osrmRoute(origin, dest) {
    const url = `${CFG.osrm}/${origin.lon},${origin.lat};${dest.lon},${dest.lat}` +
      '?overview=full&geometries=geojson&steps=true&alternatives=false';
    const data = await fetchJson(url, {}, 12000);
    const route = data && data.routes && data.routes[0];
    if (!route) throw new Error('Rota não encontrada');

    const coords = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    const steps = (route.legs && route.legs[0] && route.legs[0].steps ? route.legs[0].steps : [])
      .map((s) => ({
        instruction: osrmText(s),
        distance: s.distance || 0,
        time: s.duration || 0,
        location: s.maneuver && s.maneuver.location
          ? { lat: s.maneuver.location[1], lon: s.maneuver.location[0] }
          : null,
      }));

    return {
      provider: 'osrm',
      distance: route.distance || 0,
      duration: route.duration || 0,
      coords,
      steps,
    };
  }

  function approxRoute(origin, dest, mode) {
    const straight = haversine(origin, dest);
    const distance = straight * 1.3;
    const time = distance / ((mode.speed * 1000) / 3600);
    return {
      provider: 'approx',
      approx: true,
      distance,
      duration: time,
      coords: [[origin.lat, origin.lon], [dest.lat, dest.lon]],
      steps: [
        {
          instruction: `Siga em direção a ${state.dest && state.dest.name ? state.dest.name : 'destino'}`,
          distance,
          time,
          location: null,
        },
        {
          instruction: 'Você chegou ao destino',
          distance: 0,
          time: 0,
          location: { lat: dest.lat, lon: dest.lon },
        },
      ],
    };
  }

  async function fetchRoute(origin, dest) {
    const mode = MODES[state.mode] || MODES.moto;
    for (const costing of mode.costings) {
      try {
        const r = await valhallaRoute(origin, dest, costing);
        r.mode = state.mode;
        return r;
      } catch (err) {
        console.warn('Valhalla falhou (' + costing + '):', err.message);
        // Sem resposta HTTP (rede, timeout) não adianta tentar outro perfil
        if (!/^HTTP /.test(err.message)) break;
      }
    }
    try {
      const r = await osrmRoute(origin, dest);
      r.mode = state.mode;
      return r;
    } catch (err) {
      console.warn('OSRM falhou:', err.message);
    }
    const r = approxRoute(origin, dest, mode);
    r.mode = state.mode;
    return r;
  }

  async function getOrigin() {
    if (state.origin.type === 'coord') {
      return {
        lat: state.origin.lat,
        lon: state.origin.lon,
        label: state.origin.label || 'Centro do mapa',
      };
    }
    if (state.origin.type === 'place') {
      const p = state.places.find((x) => x.id === state.origin.id);
      if (!p) throw new Error('Local de saída não encontrado');
      if (p.lat != null && p.lon != null) {
        return { lat: Number(p.lat), lon: Number(p.lon), label: p.name };
      }
      const hits = await geocode(geoQuery(p));
      const hit = Array.isArray(hits) ? hits[0] : null;
      if (!hit) throw new Error(`Não achei o endereço de saída "${p.name}"`);
      p.lat = Number(hit.lat);
      p.lon = Number(hit.lon);
      persist();
      renderPlaceMarkers();
      return { lat: p.lat, lon: p.lon, label: p.name };
    }
    if (state.myPos) {
      return { lat: state.myPos.lat, lon: state.myPos.lon, label: 'Minha localização' };
    }
    try {
      const pos = await locateUser({ fly: true, silent: true });
      return { lat: pos.lat, lon: pos.lon, label: 'Minha localização' };
    } catch (e) {
      setTimeout(openOriginSheet, 250);
      const err = new Error('Escolha de onde você está saindo');
      err.hintShown = true;
      throw err;
    }
  }

  function beginLoading() {
    $('routeIdle').classList.add('hidden');
    $('routeResult').classList.add('hidden');
    $('routeLoading').classList.remove('hidden');
    clearRouteLayers();
  }

  function endLoading() {
    $('routeLoading').classList.add('hidden');
  }

  function clearRouteLayers() {
    routeLayer.clearLayers();
    destLayer.clearLayers();
    state.startMarker = null;
  }

  async function buildRoute() {
    if (!state.dest) return;
    showTab('rota');
    beginLoading();

    try {
      const dest = state.dest;
      if (dest.lat == null || dest.lon == null) {
        const f = dest.fields || {};
        const q = [f.address || dest.address, f.number, f.district, f.city]
          .filter(Boolean).join(', ');
        const hits = await geocode(q);
        const hit = Array.isArray(hits) ? hits[0] : null;
        if (!hit) {
          throw new Error('Não achei o endereço do destino. Edite o local e marque o ponto no mapa.');
        }
        dest.lat = Number(hit.lat);
        dest.lon = Number(hit.lon);
        const saved = state.places.find((p) => p.id === dest.id);
        if (saved) {
          saved.lat = dest.lat;
          saved.lon = dest.lon;
          persist();
          renderPlaceMarkers();
        }
      }

      const origin = await getOrigin();
      const route = await fetchRoute(origin, dest);
      route.originLabel = origin.label;
      state.route = route;
      renderRoute();
    } catch (err) {
      console.warn(err);
      if (!err.hintShown) toast(err.message || 'Não foi possível calcular a rota');
      state.route = null;
      clearRouteLayers();
      $('routeResult').classList.add('hidden');
      $('routeIdle').classList.remove('hidden');
    } finally {
      endLoading();
    }
  }

  function clearRoute() {
    state.route = null;
    state.dest = null;
    clearRouteLayers();
    $('routeResult').classList.add('hidden');
    $('routeIdle').classList.remove('hidden');
  }

  function resetRouteView() {
    state.route = null;
    clearRouteLayers();
    $('routeResult').classList.add('hidden');
    $('routeLoading').classList.add('hidden');
    $('routeIdle').classList.remove('hidden');
  }

  function renderRoute() {
    const r = state.route;
    if (!r) return;

    $('routeIdle').classList.add('hidden');
    $('routeResult').classList.remove('hidden');

    $('routeDestName').textContent = (state.dest && state.dest.name) || 'Destino';
    $('routeDestAddr').textContent = (state.dest && state.dest.address) || '';
    $('routeOriginLabel').textContent = r.originLabel || 'Minha localização';

    $('routeDistance').textContent = fmtDistance(r.distance);
    $('routeDuration').textContent = fmtTime(r.duration);
    $('routeEta').textContent = etaText(r);

    document.querySelectorAll('#routeModes button').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === state.mode);
    });

    const steps = r.steps || [];
    $('stepsList').innerHTML = steps.map((s) => (
      `<li><span class="st-icon">${stepIcon(s.instruction)}</span>` +
      `<span class="st-text">${esc(s.instruction)}</span>` +
      `<span class="st-dist">${fmtDistance(s.distance)}</span></li>`
    )).join('');
    $('stepsCount').textContent = `${steps.length} passo${steps.length === 1 ? '' : 's'}`;

    const note = $('routeNote');
    if (r.approx) {
      note.textContent = 'Rota aproximada em linha reta: o serviço de rotas não respondeu agora. Navegação indisponível.';
      note.classList.remove('hidden');
    } else if (state.origin.type === 'place') {
      note.textContent = `Saindo de ${r.originLabel}. Toque em "trocar" para mudar o ponto de saída.`;
      note.classList.remove('hidden');
    } else {
      note.classList.add('hidden');
    }

    const navBtn = $('navStartBtn');
    navBtn.disabled = !!r.approx;
    navBtn.textContent = r.approx ? 'Rota aproximada' : '▶ Iniciar navegação';

    $('saveDestBtn').classList.toggle('hidden', !!(state.dest && state.dest.id));

    drawRoute(r);
  }

  function drawRoute(r) {
    clearRouteLayers();
    const coords = r.coords || [];
    if (coords.length < 2) return;

    if (r.approx) {
      L.polyline(coords, { color: '#ff6a1a', weight: 4, dashArray: '8 10', opacity: 0.9 }).addTo(routeLayer);
    } else {
      L.polyline(coords, { color: '#000', weight: 10, opacity: 0.32 }).addTo(routeLayer);
      L.polyline(coords, { color: '#ff6a1a', weight: 5, opacity: 1 }).addTo(routeLayer);
    }

    L.marker(coords[coords.length - 1], { icon: pinIcon('🏁', 'dest'), zIndexOffset: 800 }).addTo(destLayer)
      .bindTooltip((state.dest && state.dest.name) || 'Destino', { direction: 'top', offset: [0, -14], className: 'map-tip' });

    const startPoint = { lat: coords[0][0], lon: coords[0][1] };
    const nearMe = state.myPos && haversine(startPoint, state.myPos) < 40;
    if (!nearMe) {
      state.startMarker = L.marker(coords[0], { icon: pinIcon('🚩', 'start'), zIndexOffset: 600 }).addTo(routeLayer)
        .bindTooltip('Saída', { direction: 'top', offset: [0, -14], className: 'map-tip' });
    }

    fitRoute(coords);
  }

  function fitRoute(coords) {
    const wide = window.innerWidth >= 900;
    const panelH = $('panel') ? $('panel').offsetHeight : 0;
    const vh = window.innerHeight;
    const topPad = wide ? 100 : Math.min(108, Math.round(vh * 0.22));
    const bottomPad = wide
      ? 60
      : Math.min(Math.round(vh * 0.55), Math.max(120, panelH));
    const bounds = L.latLngBounds(coords);
    map.fitBounds(bounds, {
      paddingTopLeft: wide ? [440, 100] : [26, topPad],
      paddingBottomRight: wide ? [60, 60] : [26, bottomPad],
      maxZoom: 17,
    });
  }

  /* =========================================================
     Navegação
     ========================================================= */
  function speak(text) {
    if (!state.nav.sound || !('speechSynthesis' in window) || !text) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(String(text).replace(/<[^>]+>/g, ''));
      utter.lang = 'pt-BR';
      utter.rate = 1;
      utter.pitch = 1;
      window.speechSynthesis.speak(utter);
    } catch (e) {
      /* silencioso */
    }
  }

  async function requestWakeLock() {
    try {
      if (navigator.wakeLock) state.wakeLock = await navigator.wakeLock.request('screen');
    } catch (e) {
      /* sem suporte */
    }
  }

  function releaseWakeLock() {
    try {
      if (state.wakeLock) state.wakeLock.release();
    } catch (e) {
      /* ignora */
    }
    state.wakeLock = null;
  }

  async function startNavigation() {
    if (!state.route) return;
    if (state.route.approx) {
      toast('Rota aproximada: navegação indisponível');
      return;
    }
    if (!state.myPos) {
      try {
        await locateUser({ fly: true, silent: true });
      } catch (e) {
        toast('Preciso da sua localização para navegar');
        return;
      }
    }

    state.nav.active = true;
    state.nav.index = 0;
    state.nav.arrived = false;
    if (state.startMarker) state.startMarker.setOpacity(0);
    if (map.hasLayer(placeLayer)) map.removeLayer(placeLayer);
    document.body.classList.add('navigating');
    $('navPanel').classList.remove('hidden');
    $('saveDestBtn').classList.add('hidden');
    startWatch();
    updateNav(true);
    requestWakeLock();
  }

  function stopNavigation() {
    state.nav.active = false;
    state.nav.arrived = false;
    if (state.startMarker) state.startMarker.setOpacity(1);
    if (!map.hasLayer(placeLayer)) map.addLayer(placeLayer);
    document.body.classList.remove('navigating');
    $('navPanel').classList.add('hidden');
    $('navProgress').style.width = '0%';
    stopWatch();
    releaseWakeLock();
    try {
      if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    } catch (e) {
      /* ignora */
    }
    $('saveDestBtn').classList.toggle('hidden', !!(state.dest && state.dest.id));
  }

  function updateNav(force = false) {
    if (!state.nav.active || !state.route) return;
    const steps = state.route.steps || [];
    if (!steps.length) return;

    const pos = state.myPos ? { lat: state.myPos.lat, lon: state.myPos.lon } : null;
    if (!pos) return;

    let advanced = false;
    let guard = 0;
    while (state.nav.index < steps.length - 1 && guard++ < 100) {
      const loc = steps[state.nav.index].location;
      if (loc && haversine(pos, loc) < 25) {
        state.nav.index += 1;
        advanced = true;
      } else {
        break;
      }
    }

    const step = steps[state.nav.index] || { instruction: 'Siga em frente', distance: 0, time: 0 };
    const nextDist = step.location ? haversine(pos, step.location) : (step.distance || 0);

    let remaining = nextDist;
    for (let i = state.nav.index + 1; i < steps.length; i += 1) {
      remaining += steps[i].distance || 0;
    }
    let remainingTime = 0;
    for (let i = state.nav.index; i < steps.length; i += 1) {
      remainingTime += steps[i].time || 0;
    }

    $('navText').textContent = step.instruction || 'Siga em frente';
    $('navArrow').textContent = stepIcon(step.instruction);
    $('navNext').innerHTML = nextDist < 30 ? 'Agora' : `Em <b>${fmtDistance(nextDist)}</b>`;
    $('navRemaining').innerHTML = `${fmtDistance(remaining)} · ${fmtTime(remainingTime)}`;
    $('navDest').textContent = state.dest && state.dest.name ? '→ ' + state.dest.name : '';
    $('navProgress').style.width =
      Math.min(100, Math.max(0, (1 - remaining / Math.max(1, state.route.distance)) * 100)) + '%';

    if (advanced || force) speak(step.instruction);

    const last = state.nav.index === steps.length - 1;
    if (last && nextDist < 45 && !state.nav.arrived) {
      state.nav.arrived = true;
      $('navText').textContent = 'Você chegou ao destino 🎉';
      $('navArrow').textContent = '🏁';
      $('navNext').innerHTML = 'Destino';
      speak('Você chegou ao destino');
      toast('Chegou! 🎉');
    }

    if (map.getZoom() < 16) map.setZoom(16);
    centerOnPosition(pos, force);
  }

  function centerOnPosition(pos, force = false) {
    const navH = $('navPanel').offsetHeight || 0;
    const size = map.getSize();
    const desired = L.point(size.x / 2, (size.y - navH) / 2);
    const current = map.latLngToContainerPoint([pos.lat, pos.lon]);

    if (!force && current.distanceTo(desired) < 60) return;

    const zoom = map.getZoom();
    const targetPoint = map
      .project([pos.lat, pos.lon], zoom)
      .add(size.divideBy(2))
      .subtract(desired);
    const target = map.unproject(targetPoint, zoom);
    map.setView(target, zoom, { animate: true, duration: 0.6 });
  }

  /* =========================================================
     Locais salvos
     ========================================================= */
  function renderPlaces() {
    const items = [...state.places].sort((a, b) =>
      String(a.name).localeCompare(String(b.name), 'pt-BR'));

    $('placesCount').textContent = items.length === 1
      ? '1 local salvo'
      : `${items.length} locais salvos`;
    $('placesEmpty').classList.toggle('hidden', items.length > 0);

    $('placesList').innerHTML = items.map((p) => {
      const note = [fmtPhone(p.phone), p.ref].filter(Boolean).join(' · ');
      return `<article class="place" data-id="${esc(p.id)}">
        <button class="place-main" type="button">
          <span class="place-icon" aria-hidden="true">${placeIcon(p)}</span>
          <span class="place-text">
            <strong>${esc(p.name)}</strong>
            <span class="place-addr">${esc(placeAddress(p))}</span>
            ${note ? `<span class="place-note">${esc(note)}</span>` : ''}
          </span>
        </button>
        <button class="place-menu" type="button" data-act="menu" aria-label="Opções de ${esc(p.name)}">⋯</button>
      </article>`;
    }).join('');
  }

  function renderPlaceMarkers() {
    placeLayer.clearLayers();
    state.places.forEach((p) => {
      if (p.lat == null || p.lon == null) return;
      const marker = L.marker([Number(p.lat), Number(p.lon)], {
        icon: pinIcon(placeIcon(p), 'saved'),
        title: p.name,
      }).addTo(placeLayer);
      marker.on('click', () => routeToPlace(p));
      marker.bindTooltip(p.name, {
        direction: 'top',
        offset: [0, -15],
        className: 'map-tip',
      });
    });
  }

  function routeToPlace(place) {
    state.dest = {
      id: place.id,
      name: place.name,
      address: placeAddress(place),
      lat: place.lat != null ? Number(place.lat) : null,
      lon: place.lon != null ? Number(place.lon) : null,
      fields: {
        address: place.address,
        number: place.number,
        district: place.district,
        city: place.city,
      },
    };
    resetRouteView();
    showTab('rota');
    openModeSheet();
  }

  /* =========================================================
     Abas e folhas
     ========================================================= */
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === name);
    });
    $('pane-locais').classList.toggle('active', name === 'locais');
    $('pane-rota').classList.toggle('active', name === 'rota');
    if (window.innerWidth < 900) $('panel').classList.remove('expanded');
  }

  function openSheet(html) {
    const content = $('sheetContent');
    content.innerHTML = html;
    content.scrollTop = 0;
    $('sheetOverlay').classList.remove('hidden');
    content.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', closeSheet);
    });
    return content;
  }

  function closeSheet() {
    $('sheetOverlay').classList.add('hidden');
    $('sheetContent').innerHTML = '';
  }

  function openModeSheet() {
    $('modeSheetDest').textContent = state.dest
      ? 'Destino: ' + state.dest.name
      : 'Escolha o veículo para calcular a rota';
    $('modeSheet').classList.remove('hidden');
  }

  function closeModeSheet() {
    $('modeSheet').classList.add('hidden');
  }

  function cancelModeSheet() {
    closeModeSheet();
    state.dest = null;
    resetRouteView();
  }

  function updateOriginLabel() {
    let label = 'Minha localização';
    if (state.origin.type === 'place') {
      const p = state.places.find((x) => x.id === state.origin.id);
      label = p ? p.name : 'Local salvo';
    } else if (state.origin.type === 'coord') {
      label = state.origin.label || 'Centro do mapa';
    }
    $('routeOriginLabel').textContent = label;
  }

  function chooseMode(mode) {
    if (!MODES[mode]) return;
    state.mode = mode;
    closeModeSheet();
    buildRoute();
  }

  /* =========================================================
     Ações de um local
     ========================================================= */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {
      /* ignora */
    }
    ta.remove();
    return Promise.resolve();
  }

  function openPlaceActions(place) {
    const phone = digits(place.phone);
    const tel = phone ? (phone.length >= 12 ? phone : '55' + phone) : '';
    const content = openSheet(`
      <div class="sheet-head">
        <div>
          <h2>${esc(place.name)}</h2>
          <p class="muted">${esc(placeAddress(place))}</p>
        </div>
        <button class="icon-btn sm" type="button" data-close aria-label="Fechar">✕</button>
      </div>
      <div class="sheet-list">
        <button type="button" data-act="route"><span>🧭</span><div>Gerar rota até aqui<small>Escolher bike, moto ou carro</small></div></button>
        <button type="button" data-act="edit"><span>✏️</span><div>Editar local<small>Nome, número, endereço, observações</small></div></button>
        ${phone ? `<button type="button" data-act="call"><span>📞</span><div>Ligar<small>${esc(fmtPhone(place.phone))}</small></div></button>` : ''}
        ${phone ? `<button type="button" data-act="wa"><span>💬</span><div>WhatsApp<small>Avisar que está chegando</small></div></button>` : ''}
        <button type="button" data-act="copy"><span>📋</span><div>Copiar endereço</div></button>
        <button type="button" data-act="map"><span>🗺️</span><div>Ver no mapa</div></button>
        <button type="button" data-act="delete" class="danger"><span>🗑️</span><div>Excluir local</div></button>
      </div>
    `);

    content.querySelector('[data-act="route"]').onclick = () => {
      closeSheet();
      routeToPlace(place);
    };
    content.querySelector('[data-act="edit"]').onclick = () => {
      closeSheet();
      openPlaceModal(place);
    };
    content.querySelector('[data-act="copy"]').onclick = () => {
      const text = `${place.name}\n${placeAddress(place)}`;
      copyText(text).then(() => toast('Endereço copiado 📋'));
      closeSheet();
    };
    content.querySelector('[data-act="map"]').onclick = () => {
      closeSheet();
      focusPlaceOnMap(place);
    };
    content.querySelector('[data-act="delete"]').onclick = () => {
      if (!confirm(`Excluir "${place.name}"?`)) return;
      state.places = state.places.filter((p) => p.id !== place.id);
      if (state.dest && state.dest.id === place.id) clearRoute();
      if (state.origin.type === 'place' && state.origin.id === place.id) {
        state.origin = { type: 'me' };
        updateOriginLabel();
      }
      persist();
      renderPlaces();
      renderPlaceMarkers();
      closeSheet();
      toast('Local excluído');
    };

    const callBtn = content.querySelector('[data-act="call"]');
    if (callBtn) {
      callBtn.onclick = () => {
        closeSheet();
        window.location.href = 'tel:+' + tel;
      };
    }
    const waBtn = content.querySelector('[data-act="wa"]');
    if (waBtn) {
      waBtn.onclick = () => {
        closeSheet();
        const msg = encodeURIComponent('Olá! Estou a caminho do local.');
        window.open(`https://wa.me/${tel}?text=${msg}`, '_blank', 'noopener');
      };
    }
  }

  async function focusPlaceOnMap(place) {
    let lat = place.lat != null ? Number(place.lat) : null;
    let lon = place.lon != null ? Number(place.lon) : null;

    if (lat == null || lon == null) {
      try {
        const hits = await geocode(geoQuery(place));
        const hit = Array.isArray(hits) ? hits[0] : null;
        if (!hit) {
          toast('Não achei esse endereço no mapa');
          return;
        }
        lat = Number(hit.lat);
        lon = Number(hit.lon);
        place.lat = lat;
        place.lon = lon;
        persist();
        renderPlaceMarkers();
      } catch (e) {
        toast('Não foi possível localizar esse endereço agora');
        return;
      }
    }

    map.flyTo([lat, lon], 17, { duration: 0.8 });
    L.popup()
      .setLatLng([lat, lon])
      .setContent(`<strong>${esc(place.name)}</strong><br><span style="font-size:12px;color:#8ea1b8">${esc(placeAddress(place))}</span>`)
      .openOn(map);
  }

  /* =========================================================
     Folha de origem
     ========================================================= */
  function openOriginSheet() {
    const items = state.places.map((p) => (
      `<button type="button" data-id="${esc(p.id)}"><span>${placeIcon(p)}</span>` +
      `<div>${esc(p.name)}<small>${esc(placeAddress(p))}</small></div></button>`
    )).join('');

    const content = openSheet(`
      <div class="sheet-head">
        <div>
          <h2>Saindo de onde?</h2>
          <p class="muted">Use sua localização atual ou um local salvo</p>
        </div>
        <button class="icon-btn sm" type="button" data-close aria-label="Fechar">✕</button>
      </div>
      <div class="sheet-list">
        <button type="button" data-origin="me"><span>📍</span><div>Minha localização<small>Usar o GPS do celular</small></div></button>
        <button type="button" data-origin="map"><span>🗺️</span><div>Usar o centro do mapa<small>Mova o mapa até o ponto de saída</small></div></button>
        ${items || '<button type="button" disabled><span>🏠</span><div>Nenhum local salvo ainda</div></button>'}
      </div>
    `);

    content.querySelector('[data-origin="me"]').onclick = () => {
      state.origin = { type: 'me' };
      updateOriginLabel();
      closeSheet();
      if (state.dest) buildRoute();
      else toast('Saída: minha localização');
    };

    const mapBtn = content.querySelector('[data-origin="map"]');
    if (mapBtn) {
      mapBtn.onclick = () => {
        const c = map.getCenter();
        state.origin = { type: 'coord', lat: c.lat, lon: c.lng, label: 'Centro do mapa' };
        updateOriginLabel();
        closeSheet();
        if (state.dest) buildRoute();
        else toast('Saída: centro do mapa');
      };
    }

    content.querySelectorAll('[data-id]').forEach((btn) => {
      btn.onclick = () => {
        state.origin = { type: 'place', id: btn.dataset.id };
        updateOriginLabel();
        closeSheet();
        if (state.dest) buildRoute();
        else toast('Saída atualizada');
      };
    });
  }

  /* =========================================================
     Formulário de local
     ========================================================= */
  function updateCoordsInfo() {
    const info = $('coordsInfo');
    if (state.formCoords && state.formCoords.lat != null) {
      info.textContent = `📌 ${Number(state.formCoords.lat).toFixed(5)}, ${Number(state.formCoords.lon).toFixed(5)}`;
      $('clearCoordsBtn').classList.remove('hidden');
    } else {
      info.textContent = 'Sem ponto marcado no mapa';
      $('clearCoordsBtn').classList.add('hidden');
    }
  }

  function showPlaceModal() {
    $('placeModal').classList.remove('hidden');
  }

  function hidePlaceModal() {
    $('placeModal').classList.add('hidden');
  }

  function startPick() {
    state.pickOnMap = true;
    hidePlaceModal();
    document.body.classList.add('picking');
    $('pickBar').classList.remove('hidden');
    map.getContainer().style.cursor = 'crosshair';
    const center = state.formCoords || state.myPos;
    if (center) {
      map.flyTo([center.lat, center.lon], Math.max(map.getZoom(), 16), { duration: 0.6 });
    }
  }

  function stopPick() {
    state.pickOnMap = false;
    document.body.classList.remove('picking');
    $('pickBar').classList.add('hidden');
    map.getContainer().style.cursor = '';
  }

  function openPlaceModal(place = null, prefill = null) {
    state.editingId = place ? place.id : null;
    state.formCoords = place && place.lat != null && place.lon != null
      ? { lat: Number(place.lat), lon: Number(place.lon) }
      : null;
    state.coordsDirty = false;
    state.savingDest = false;

    const src = place || prefill || {};
    $('placeModalTitle').textContent = place ? 'Editar local' : 'Novo local';
    $('placeSave').textContent = place ? 'Salvar alterações' : 'Salvar local';
    $('fName').value = src.name || '';
    $('fAddress').value = src.address || '';
    $('fNumber').value = src.number || '';
    $('fDistrict').value = src.district || '';
    $('fCity').value = src.city || '';
    $('fRef').value = src.ref || '';
    $('fPhone').value = src.phone || '';
    $('fNotes').value = src.notes || '';

    if (!state.formCoords && prefill && prefill.lat != null && prefill.lon != null) {
      state.formCoords = { lat: Number(prefill.lat), lon: Number(prefill.lon) };
    }

    updateCoordsInfo();
    showPlaceModal();
    setTimeout(() => {
      if (!place && !src.name) $('fName').focus();
    }, 130);
  }

  function savePlaceFromForm() {
    const name = $('fName').value.trim();
    const address = $('fAddress').value.trim();

    if (!name) {
      toast('Dê um nome ao local (ex.: Casa da Maria)');
      $('fName').focus();
      return;
    }
    if (!address) {
      toast('Informe o endereço do local');
      $('fAddress').focus();
      return;
    }

    const data = {
      name,
      address,
      number: $('fNumber').value.trim(),
      district: $('fDistrict').value.trim(),
      city: $('fCity').value.trim(),
      ref: $('fRef').value.trim(),
      phone: $('fPhone').value.trim(),
      notes: $('fNotes').value.trim(),
    };
    const coords = state.formCoords
      ? { lat: Number(state.formCoords.lat), lon: Number(state.formCoords.lon) }
      : { lat: null, lon: null };

    if (state.editingId) {
      const p = state.places.find((x) => x.id === state.editingId);
      if (p) {
        Object.assign(p, data);
        if (state.coordsDirty) {
          p.lat = coords.lat;
          p.lon = coords.lon;
        }
        if (state.dest && state.dest.id === p.id) {
          state.dest.name = data.name;
          state.dest.address = placeAddress(data);
          $('routeDestName').textContent = data.name;
          $('routeDestAddr').textContent = state.dest.address;
        }
        toast('Local atualizado ✔');
      }
    } else {
      const created = { id: uid(), ...data, ...coords, createdAt: Date.now() };
      state.places.push(created);
      if (state.savingDest && state.dest) {
        state.dest.id = created.id;
        state.dest.name = created.name;
        state.dest.address = placeAddress(created);
        state.dest.lat = created.lat;
        state.dest.lon = created.lon;
        $('saveDestBtn').classList.add('hidden');
        $('routeDestName').textContent = created.name;
        $('routeDestAddr').textContent = placeAddress(created);
      }
      toast('Local salvo 📌');
    }

    persist();
    hidePlaceModal();
    renderPlaces();
    renderPlaceMarkers();
    updateOriginLabel();
  }

  /* =========================================================
     Eventos
     ========================================================= */
  function bindEvents() {
    $('searchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      hideResults();
      runSearch($('searchInput').value);
      $('searchInput').blur();
    });

    $('searchInput').addEventListener('input', (e) => {
      const value = e.target.value.trim();
      clearTimeout(state.geoTimer);
      if (value.length < 3) {
        hideResults();
        return;
      }
      state.geoTimer = setTimeout(() => runSearch(value), 850);
    });

    $('locateBtn').addEventListener('click', () => {
      locateUser({ fly: true }).catch(() => {});
    });

    $('styleBtn').addEventListener('click', () => {
      setTileStyle(state.tileStyle === 'dark' ? 'light' : 'dark');
    });

    $('grabber').addEventListener('click', () => {
      $('panel').classList.toggle('expanded');
    });

    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => showTab(tab.dataset.tab));
    });

    $('newPlaceBtn').addEventListener('click', () => openPlaceModal());
    $('emptyAddBtn').addEventListener('click', () => openPlaceModal());
    $('idleAddBtn').addEventListener('click', () => openPlaceModal());
    $('idleLocateBtn').addEventListener('click', () => {
      locateUser({ fly: true }).catch(() => {});
    });

    $('placesList').addEventListener('click', (ev) => {
      const card = ev.target.closest('.place');
      if (!card) return;
      const place = state.places.find((p) => p.id === card.dataset.id);
      if (!place) return;
      if (ev.target.closest('[data-act="menu"]')) openPlaceActions(place);
      else routeToPlace(place);
    });

    $('modeSheet').addEventListener('click', (e) => {
      if (e.target === $('modeSheet')) cancelModeSheet();
    });
    $('modeCancel').addEventListener('click', cancelModeSheet);
    document.querySelectorAll('#modeSheet .mode-card').forEach((btn) => {
      btn.addEventListener('click', () => chooseMode(btn.dataset.mode));
    });

    $('routeModes').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn || !state.dest) return;
      if (btn.dataset.mode === state.mode && state.route) return;
      state.mode = btn.dataset.mode;
      buildRoute();
    });

    $('clearRouteBtn').addEventListener('click', () => {
      clearRoute();
      showTab('locais');
    });

    $('changeOriginBtn').addEventListener('click', openOriginSheet);

    $('saveDestBtn').addEventListener('click', () => {
      if (!state.dest) return;
      const f = state.dest.fields || {};
      openPlaceModal(null, {
        name: state.dest.name,
        address: f.address || state.dest.address,
        number: f.number || '',
        district: f.district || '',
        city: f.city || '',
        lat: state.dest.lat,
        lon: state.dest.lon,
      });
      state.savingDest = true;
    });

    $('navStartBtn').addEventListener('click', startNavigation);
    $('navStop').addEventListener('click', stopNavigation);
    $('navSoundBtn').addEventListener('click', () => {
      state.nav.sound = !state.nav.sound;
      $('navSoundBtn').textContent = state.nav.sound ? '🔊' : '🔇';
      if (!state.nav.sound) {
        try {
          window.speechSynthesis.cancel();
        } catch (e) {
          /* ignora */
        }
      }
    });

    $('placeCancel').addEventListener('click', hidePlaceModal);
    $('placeModal').addEventListener('click', (e) => {
      if (e.target === $('placeModal')) hidePlaceModal();
    });
    $('placeForm').addEventListener('submit', (e) => {
      e.preventDefault();
      savePlaceFromForm();
    });

    $('pickMapBtn').addEventListener('click', () => {
      startPick();
      toast('Toque no mapa para marcar o ponto do local');
    });

    $('pickCancel').addEventListener('click', () => {
      stopPick();
      showPlaceModal();
      updateCoordsInfo();
    });

    $('clearCoordsBtn').addEventListener('click', () => {
      state.formCoords = null;
      state.coordsDirty = true;
      updateCoordsInfo();
    });

    $('sheetOverlay').addEventListener('click', (e) => {
      if (e.target === $('sheetOverlay')) closeSheet();
    });

    map.on('click', async (e) => {
      if (!state.pickOnMap) return;
      stopPick();
      const lat = e.latlng.lat;
      const lon = e.latlng.lng;

      state.formCoords = { lat, lon };
      state.coordsDirty = true;
      showPlaceModal();
      updateCoordsInfo();

      try {
        const rev = await reverseGeocode(lat, lon);
        const p = parseHit(rev);
        if (!p.address) return;
        if (!$('fAddress').value.trim()) $('fAddress').value = p.address;
        if (!$('fNumber').value.trim() && p.number) $('fNumber').value = p.number;
        if (!$('fDistrict').value.trim() && p.district) $('fDistrict').value = p.district;
        if (!$('fCity').value.trim() && p.city) $('fCity').value = p.city;
      } catch (err) {
        console.warn('Reverse geocode falhou', err);
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.topbar') && !e.target.closest('#searchResults')) hideResults();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (state.pickOnMap) {
        stopPick();
        showPlaceModal();
        updateCoordsInfo();
        return;
      }
      hideResults();
      closeSheet();
      if (!$('modeSheet').classList.contains('hidden')) {
        cancelModeSheet();
        return;
      }
      hidePlaceModal();
    });

    window.addEventListener('beforeunload', () => {
      stopWatch();
      releaseWakeLock();
    });
  }

  /* =========================================================
     Inicialização
     ========================================================= */
  function init() {
    loadPlaces();
    renderPlaces();
    renderPlaceMarkers();
    bindEvents();
    updateOriginLabel();

    // Se a permissão de GPS já foi dada, pega a posição sem incomodar
    try {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'geolocation' })
          .then((res) => {
            if (res.state === 'granted') {
              locateUser({ fly: false, silent: true }).catch(() => {});
            }
          })
          .catch(() => {});
      }
    } catch (e) {
      /* ignora */
    }

    if (location.protocol === 'file:') {
      setTimeout(() => {
        toast('Dica: abra o site pelo iniciar.bat (servidor local) para a busca e as rotas funcionarem melhor.', 9000);
      }, 800);
    }

    if ('serviceWorker' in navigator &&
        (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  init();

})();
