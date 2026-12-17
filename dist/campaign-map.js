/* Ming Dynasty historical campaign map powered by Jiangshan Atlas (GPL-3.0) data & terrain relief. */
const CAMPAIGN_COLORS = {
  '平稳': '#c4aa6e',
  '富庶': '#6f9c70',
  '繁荣': '#3f845e',
  '旱灾': '#d18e44',
  '凋敝': '#968772',
  '边警': '#c66840',
  '兵弱': '#8f7fa3',
  '民变': '#b5392b'
};

const ATLAS_RAD_TO_DEG = 180 / Math.PI;
const ATLAS_DEG_TO_RAD = Math.PI / 180;
const ATLAS_BOUNDS = { west: 66, east: 142, south: 14, north: 55 };
const ATLAS_DEFAULT_CAM = { x: 255, y: 120, w: 670, h: 525 };

const atlasLatToMerc = lat => Math.log(Math.tan(Math.PI * 0.25 + Math.max(-85, Math.min(85, lat)) * ATLAS_DEG_TO_RAD * 0.5));
const ATLAS_NORTH_MERC = atlasLatToMerc(ATLAS_BOUNDS.north);
const ATLAS_SPAN_LNG = ATLAS_BOUNDS.east - ATLAS_BOUNDS.west;
const ATLAS_SPAN_LAT = (ATLAS_NORTH_MERC - atlasLatToMerc(ATLAS_BOUNDS.south)) * ATLAS_RAD_TO_DEG;
const ATLAS_SCALE = Math.min(1000 / ATLAS_SPAN_LNG, 700 / ATLAS_SPAN_LAT);
const ATLAS_PAD_X = (1000 - ATLAS_SPAN_LNG * ATLAS_SCALE) * 0.5;
const ATLAS_PAD_Y = (700 - ATLAS_SPAN_LAT * ATLAS_SCALE) * 0.5;

function atlasToScreen(lng, lat) {
  return [
    (lng - ATLAS_BOUNDS.west) * ATLAS_SCALE + ATLAS_PAD_X,
    (ATLAS_NORTH_MERC - atlasLatToMerc(lat)) * ATLAS_RAD_TO_DEG * ATLAS_SCALE + ATLAS_PAD_Y
  ];
}

function atlasToGeo(x, y) {
  const lng = (x - ATLAS_PAD_X) / ATLAS_SCALE + ATLAS_BOUNDS.west;
  const merc = ATLAS_NORTH_MERC - (y - ATLAS_PAD_Y) / (ATLAS_SCALE * ATLAS_RAD_TO_DEG);
  const lat = (2 * Math.atan(Math.exp(merc)) - Math.PI * 0.5) * ATLAS_RAD_TO_DEG;
  return [lng, lat];
}

let atlasDataPromise = null;
let atlasTileIndexPromise = null;
let atlasDataCache = null;
let atlasTileSet = null;
let atlasCam = { ...ATLAS_DEFAULT_CAM };
let atlasDrag = null;
let atlasDragMoved = false;
let atlasRaf = 0;
let atlasTileTimer = 0;
let atlasLoadedTiles = new Map();
let atlasLastParams = null;

function loadAtlasData() {
  if (!atlasDataPromise) {
    atlasDataPromise = fetch('/map/ming-atlas.json')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { atlasDataCache = d; return d; })
      .catch(() => null);
  }
  return atlasDataPromise;
}

function loadTileIndex() {
  if (!atlasTileIndexPromise) {
    atlasTileIndexPromise = fetch('/map/tiles/index.json')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        atlasTileSet = new Set((d && d.levels && d.levels['6']) || []);
        return atlasTileSet;
      })
      .catch(() => { atlasTileSet = new Set(); return atlasTileSet; });
  }
  return atlasTileIndexPromise;
}

function clampCam(c) {
  const minW = 190, maxW = 940;
  const w = Math.max(minW, Math.min(maxW, c.w));
  const h = w * (ATLAS_DEFAULT_CAM.h / ATLAS_DEFAULT_CAM.w);
  const x = Math.max(-40, Math.min(1040 - w, c.x));
  const y = Math.max(-10, Math.min(730 - h, c.y));
  return { x, y, w, h };
}

function renderCampaignMap(params) {
  atlasLastParams = params;
  if (!atlasDataCache) {
    loadAtlasData().then(d => { if (d && atlasLastParams) renderCampaignMap(atlasLastParams); });
    return;
  }

  const { svg, provinces, status, open, year = 1628, frontier = null, lastProvinces = [], doneProvinceIds = [] } = params;
  const diffById = new Map((lastProvinces || []).map(x => [x.id, x]));
  const doneSet = new Set(doneProvinceIds || []);
  const atlas = atlasDataCache;
  const ns = 'http://www.w3.org/2000/svg';
  const n = (tag, attrs = {}, text) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };

  svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');

  let tileLayer = svg.querySelector('#atlas-tiles');
  let politiesLayer = svg.querySelector('#atlas-polities');
  let landLayer = svg.querySelector('#atlas-land');
  let labelsLayer = svg.querySelector('#atlas-labels');
  let polityLabelsLayer = svg.querySelector('#atlas-polity-labels');

  const updateZoomTiles = () => {
    if (!tileLayer) return;
    // Load high-res zoom-6 terrain tiles when zoomed in beyond ~1.35x
    if (atlasCam.w > ATLAS_DEFAULT_CAM.w * 0.74) {
      if (atlasLoadedTiles.size) {
        tileLayer.replaceChildren();
        atlasLoadedTiles.clear();
      }
      return;
    }
    if (!atlasTileSet) {
      loadTileIndex().then(() => updateZoomTiles());
      return;
    }
    const [lonW, latN] = atlasToGeo(atlasCam.x, atlasCam.y);
    const [lonE, latS] = atlasToGeo(atlasCam.x + atlasCam.w, atlasCam.y + atlasCam.h);
    const z = 6;
    const m = 2 ** z;
    const lon2x = lon => Math.floor(((lon + 180) / 360) * m);
    const lat2y = lat => {
      const r = Math.max(-85, Math.min(85, lat)) * ATLAS_DEG_TO_RAD;
      return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * m);
    };
    const x0 = Math.max(47, lon2x(lonW) - 1);
    const x1 = Math.min(56, lon2x(lonE) + 1);
    const y0 = Math.max(21, lat2y(latN) - 1);
    const y1 = Math.min(28, lat2y(latS) + 1);
    const want = new Set();
    for (let tx = x0; tx <= x1; tx++) {
      for (let ty = y0; ty <= y1; ty++) {
        const key = `${tx}_${ty}`;
        if (atlasTileSet.has(key)) want.add(key);
      }
    }
    for (const [key, el] of atlasLoadedTiles.entries()) {
      if (!want.has(key)) {
        el.remove();
        atlasLoadedTiles.delete(key);
      }
    }
    for (const key of want) {
      if (atlasLoadedTiles.has(key)) continue;
      const [tx, ty] = key.split('_').map(Number);
      const tLonW = (tx / m) * 360 - 180;
      const tLonE = ((tx + 1) / m) * 360 - 180;
      const tLatN = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / m))) * ATLAS_RAD_TO_DEG;
      const tLatS = Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + 1)) / m))) * ATLAS_RAD_TO_DEG;
      const [px0, py0] = atlasToScreen(tLonW, tLatN);
      const [px1, py1] = atlasToScreen(tLonE, tLatS);
      const img = n('image', {
        class: 'terrain-tile',
        x: (px0 - 0.08).toFixed(2),
        y: (py0 - 0.08).toFixed(2),
        width: (px1 - px0 + 0.16).toFixed(2),
        height: (py1 - py0 + 0.16).toFixed(2),
        preserveAspectRatio: 'none',
        decoding: 'async',
        href: `/map/tiles/6/${tx}/${ty}.webp`
      });
      img.onload = () => img.classList.add('is-loaded');
      tileLayer.append(img);
      atlasLoadedTiles.set(key, img);
    }
  };

  const applyCamera = () => {
    atlasRaf = 0;
    svg.setAttribute('viewBox', `${atlasCam.x.toFixed(1)} ${atlasCam.y.toFixed(1)} ${atlasCam.w.toFixed(1)} ${atlasCam.h.toFixed(1)}`);
    const zScale = Math.max(0.55, Math.min(1.25, atlasCam.w / ATLAS_DEFAULT_CAM.w));
    svg.style.setProperty('--map-label-scale', zScale.toFixed(3));
    clearTimeout(atlasTileTimer);
    atlasTileTimer = setTimeout(updateZoomTiles, 55);
  };

  const scheduleCamera = () => {
    if (!atlasRaf) atlasRaf = requestAnimationFrame(applyCamera);
  };

  if (!landLayer) {
    svg.replaceChildren();
    const defs = n('defs');
    defs.innerHTML =
      '<linearGradient id="ocean-grad" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#c9d7d4"/><stop offset="55%" stop-color="#b7c9ca"/><stop offset="100%" stop-color="#9cb4ba"/>' +
      '</linearGradient>' +
      '<linearGradient id="fade-h" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0%" stop-color="#c3d2d0" stop-opacity="1"/><stop offset="6%" stop-color="#c3d2d0" stop-opacity="0"/>' +
      '<stop offset="94%" stop-color="#b2c5c7" stop-opacity="0"/><stop offset="100%" stop-color="#b2c5c7" stop-opacity="1"/>' +
      '</linearGradient>' +
      '<linearGradient id="fade-v" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#c6d5d2" stop-opacity="1"/><stop offset="6%" stop-color="#c6d5d2" stop-opacity="0"/>' +
      '<stop offset="94%" stop-color="#a8bec3" stop-opacity="0"/><stop offset="100%" stop-color="#a8bec3" stop-opacity="1"/>' +
      '</linearGradient>';
    svg.append(defs);
    svg.append(n('rect', { x: -400, y: -400, width: 1800, height: 1500, fill: 'url(#ocean-grad)' }));

    const terrainGroup = n('g', { id: 'atlas-terrain' });
    const useMobile = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerWidth <= 900;
    terrainGroup.append(
      n('image', {
        id: 'atlas-relief-base',
        x: atlas.relief.x,
        y: atlas.relief.y,
        width: atlas.relief.width,
        height: atlas.relief.height,
        preserveAspectRatio: 'none',
        decoding: 'async',
        href: useMobile ? atlas.relief.mobile : atlas.relief.desktop
      })
    );
    tileLayer = n('g', { id: 'atlas-tiles' });
    terrainGroup.append(tileLayer);
    terrainGroup.append(
      n('rect', { x: atlas.relief.x, y: atlas.relief.y, width: atlas.relief.width, height: atlas.relief.height, fill: 'url(#fade-h)', 'pointer-events': 'none' }),
      n('rect', { x: atlas.relief.x, y: atlas.relief.y, width: atlas.relief.width, height: atlas.relief.height, fill: 'url(#fade-v)', 'pointer-events': 'none' })
    );
    svg.append(terrainGroup);

    politiesLayer = n('g', { id: 'atlas-polities', 'pointer-events': 'none' });
    svg.append(politiesLayer);

    landLayer = n('g', { id: 'atlas-land' });
    svg.append(landLayer);

    // Ming empire outer border highlight
    if (atlas.mingOutline) {
      svg.append(n('path', {
        d: atlas.mingOutline,
        fill: 'none',
        stroke: '#6c3424',
        'stroke-width': 1.6,
        'stroke-linejoin': 'round',
        opacity: 0.72,
        'pointer-events': 'none'
      }));
    }

    // Historical hydrography: lakes & rivers
    const hydro = n('g', { id: 'atlas-hydro', 'pointer-events': 'none' });
    for (const lake of atlas.lakes || []) {
      hydro.append(n('path', { d: lake.d, fill: '#9ebcc0', stroke: '#6c8f96', 'stroke-width': 0.55, opacity: 0.82 }));
    }
    for (const river of atlas.rivers || []) {
      const rank = river.rank || 2;
      hydro.append(n('path', {
        d: river.d,
        fill: 'none',
        stroke: rank <= 1 ? '#5e8892' : '#739aa3',
        'stroke-width': rank <= 1 ? 1.25 : 0.7,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        opacity: rank <= 1 ? 0.85 : 0.65
      }));
    }
    svg.append(hydro);

    // Great Wall, Liaodong Wall & Grand Canal
    const corridors = n('g', { id: 'atlas-corridors', 'pointer-events': 'none' });
    for (const c of atlas.corridors || []) {
      if (c.kind === 'wall') {
        corridors.append(n('path', {
          d: c.d,
          fill: 'none',
          stroke: '#7e3727',
          'stroke-width': 1.85,
          'stroke-dasharray': '3.5 1.8',
          'stroke-linecap': 'round',
          opacity: 0.88
        }));
      } else {
        corridors.append(n('path', {
          d: c.d,
          fill: 'none',
          stroke: '#3c6e85',
          'stroke-width': 1.35,
          'stroke-dasharray': '4 2.5',
          opacity: 0.82
        }));
      }
    }
    svg.append(corridors);

    // Key capitals & frontier passes
    const placesGroup = n('g', { id: 'atlas-places', 'pointer-events': 'none' });
    for (const pl of atlas.places || []) {
      const [px, py] = pl.pos;
      if (pl.kind === 'capital') {
        const isNanjing = pl.name === '南京';
        placesGroup.append(
          n('circle', { cx: px, cy: py, r: 3.4, fill: '#a93727', stroke: '#f6eedc', 'stroke-width': 1.1 }),
          n('circle', { cx: px, cy: py, r: 1.4, fill: '#f6eedc' }),
          n('text', { x: isNanjing ? px + 5.5 : px + 5.5, y: isNanjing ? py + 9.5 : py + 3, class: 'capital' }, pl.name)
        );
      } else if (pl.kind === 'rival') {
        placesGroup.append(
          n('path', { d: `M${px} ${py - 3.2}L${px + 3} ${py + 2.4}H${px - 3}Z`, fill: '#7d3043', stroke: '#f3e8d4', 'stroke-width': 0.8 }),
          n('text', { x: px + 5, y: py + 2.5, class: 'rival-city' }, pl.name)
        );
      } else {
        placesGroup.append(
          n('rect', { x: px - 2, y: py - 2, width: 4, height: 4, fill: '#6b4226', stroke: '#f5ebd6', 'stroke-width': 0.8 }),
          n('text', { x: px, y: py - 4.5, 'text-anchor': 'middle', class: 'pass-label' }, pl.name)
        );
      }
    }
    svg.append(placesGroup);

    polityLabelsLayer = n('g', { id: 'atlas-polity-labels', 'pointer-events': 'none' });
    labelsLayer = n('g', { id: 'atlas-labels', 'pointer-events': 'none' });
    svg.append(polityLabelsLayer, labelsLayer);

    const zoomBy = (factor, clientX, clientY) => {
      const rect = svg.getBoundingClientRect();
      const fx = clientX !== undefined && rect.width ? (clientX - rect.left) / rect.width : 0.5;
      const fy = clientY !== undefined && rect.height ? (clientY - rect.top) / rect.height : 0.5;
      const prev = atlasCam;
      const nextW = prev.w * factor;
      const next = clampCam({
        x: prev.x + (prev.w - nextW) * fx,
        y: prev.y + (prev.h - nextW * (ATLAS_DEFAULT_CAM.h / ATLAS_DEFAULT_CAM.w)) * fy,
        w: nextW,
        h: nextW * (ATLAS_DEFAULT_CAM.h / ATLAS_DEFAULT_CAM.w)
      });
      atlasCam = next;
      scheduleCamera();
    };

    const btnIn = document.getElementById('map-in');
    const btnOut = document.getElementById('map-out');
    const btnHome = document.getElementById('map-home');
    if (btnIn) btnIn.onclick = () => zoomBy(0.8);
    if (btnOut) btnOut.onclick = () => zoomBy(1.25);
    if (btnHome) btnHome.onclick = () => { atlasCam = { ...ATLAS_DEFAULT_CAM }; scheduleCamera(); };

    svg.onwheel = e => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 0.88 : 1.14, e.clientX, e.clientY);
    };
    svg.onpointerdown = e => {
      if (e.button !== 0) return;
      atlasDrag = { sx: e.clientX, sy: e.clientY, camX: atlasCam.x, camY: atlasCam.y };
      atlasDragMoved = false;
    };
    svg.onpointermove = e => {
      if (!atlasDrag) return;
      const dx = e.clientX - atlasDrag.sx;
      const dy = e.clientY - atlasDrag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 5) {
        atlasDragMoved = true;
        svg.classList.add('dragging');
        try { svg.setPointerCapture(e.pointerId); } catch {}
      }
      const rect = svg.getBoundingClientRect();
      const scaleX = atlasCam.w / Math.max(1, rect.width);
      const scaleY = atlasCam.h / Math.max(1, rect.height);
      const ratio = Math.min(scaleX, scaleY);
      atlasCam = clampCam({
        ...atlasCam,
        x: atlasDrag.camX - dx * ratio,
        y: atlasDrag.camY - dy * ratio
      });
      scheduleCamera();
    };
    svg.onpointerup = svg.onpointercancel = () => {
      atlasDrag = null;
      svg.classList.remove('dragging');
    };

    applyCamera();
  }

  // Update surrounding polities (dynamic 后金 -> 清 after 1636 & threat tint)
  politiesLayer.replaceChildren();
  polityLabelsLayer.replaceChildren();
  const manchuThreat = frontier?.manchu ?? 40;
  for (const pol of atlas.polities || []) {
    const isManchu = pol.id === 'manchu';
    const label = isManchu ? (year >= 1636 ? '大清' : '后金') : pol.title;
    const fill = isManchu
      ? (manchuThreat >= 80 ? '#9c2c2c' : '#8a4a55')
      : '#b9ac92';
    const fillOpacity = isManchu
      ? (0.24 + Math.min(0.32, (manchuThreat / 100) * 0.28)).toFixed(2)
      : '0.16';
    politiesLayer.append(n('path', {
      d: pol.d,
      fill,
      'fill-opacity': fillOpacity,
      stroke: isManchu ? '#7c2f3a' : '#8a7e67',
      'stroke-width': isManchu ? 1.15 : 0.7,
      'stroke-dasharray': isManchu ? 'none' : '3 2',
      'stroke-linejoin': 'round'
    }));
    if (pol.anchor) {
      polityLabelsLayer.append(n('text', {
        x: pol.anchor[0],
        y: pol.anchor[1],
        'text-anchor': 'middle',
        class: isManchu ? 'polity-label manchu' : 'polity-label'
      }, label));
    }
  }

  // Rebuild interactive 16 Ming provinces layer with crisis & turn delta feedback
  landLayer.replaceChildren();
  labelsLayer.replaceChildren();
  const CRISIS_BADGE = { '民变': ['变', '#a8281c'], '旱灾': ['旱', '#c4711d'], '边警': ['警', '#b04825'] };
  for (const p of provinces) {
    const geo = atlas.provinces[p.id];
    if (!geo || !geo.d) continue;
    const st = status(p);
    const fill = CAMPAIGN_COLORS[st] || '#c4aa6e';
    const diff = diffById.get(p.id);
    const netDelta = diff ? (diff.dPopular || 0) + (diff.dGarrison || 0) + (diff.dDevelop || 0) : 0;
    const deltaCls = netDelta > 0 ? ' delta-pos' : netDelta < 0 ? ' delta-neg' : '';
    const crisisCls = CRISIS_BADGE[st] ? ' is-crisis' : '';
    const g = n('g', {
      class: 'prov' + deltaCls + crisisCls,
      role: 'button',
      tabindex: 0,
      'aria-label': `${p.name}（${st}），民心${p.popular}，军备${p.garrison}`
    });
    g.append(n('title', {}, `${p.name} · ${st} · 民心${p.popular} · 军备${p.garrison} · 税赋${p.tax} · 发展${p.develop} · 点击经略此省`));
    g.append(n('path', {
      id: 'province-' + p.id,
      'data-name': p.name,
      d: geo.d,
      fill,
      'fill-opacity': '0.48',
      stroke: netDelta < 0 ? '#a8281c' : netDelta > 0 ? '#2f7a44' : '#6c5a3e',
      'stroke-width': netDelta !== 0 ? 1.4 : 0.95,
      'stroke-linejoin': 'round'
    }));
    g.onclick = () => { if (!atlasDragMoved) open(p); };
    g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(p); } };
    landLayer.append(g);

    if (geo.anchor) {
      const [ax, ay] = geo.anchor;
      labelsLayer.append(
        n('text', { x: ax, y: ay - 1, 'text-anchor': 'middle', class: 'pname' }, p.name),
        n('text', { x: ax, y: ay + 9.2, 'text-anchor': 'middle', class: 'pstat' }, `民${p.popular} 军${p.garrison}`)
      );
      if (diff) {
        const parts = [];
        if (diff.dPopular) parts.push(`民${diff.dPopular > 0 ? '+' : ''}${diff.dPopular}`);
        if (diff.dGarrison) parts.push(`军${diff.dGarrison > 0 ? '+' : ''}${diff.dGarrison}`);
        if (!parts.length && diff.dTax) parts.push(`税${diff.dTax > 0 ? '+' : ''}${diff.dTax}`);
        if (!parts.length && diff.dDevelop) parts.push(`展${diff.dDevelop > 0 ? '+' : ''}${diff.dDevelop}`);
        if (parts.length) {
          labelsLayer.append(
            n('text', {
              x: ax,
              y: ay + 17.5,
              'text-anchor': 'middle',
              class: 'pdelta ' + (netDelta >= 0 ? 'up' : 'down')
            }, parts.slice(0, 2).join(' '))
          );
        }
      }
      const badge = CRISIS_BADGE[st];
      if (badge) {
        labelsLayer.append(
          n('circle', { cx: ax + 18, cy: ay - 5.5, r: 5.2, fill: badge[1], stroke: '#faf3e4', 'stroke-width': 0.9, class: 'crisis-dot' }),
          n('text', { x: ax + 18, y: ay - 3, 'text-anchor': 'middle', class: 'crisis-txt' }, badge[0])
        );
      } else if (doneSet.has(p.id)) {
        labelsLayer.append(
          n('circle', { cx: ax + 17, cy: ay - 5.5, r: 4.4, fill: '#367145', stroke: '#faf3e4', 'stroke-width': 0.85 }),
          n('text', { x: ax + 17, y: ay - 3.2, 'text-anchor': 'middle', class: 'crisis-txt' }, '治')
        );
      }
    }
  }
}
