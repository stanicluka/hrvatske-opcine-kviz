// Croatia Gen 4 Car Meta (carmeta.org/croatia) — Learn, Outline-Typing Quiz & Reverse Pinpoint Quiz

import {
  formatTime,
  normalizeCroatian,
  playSound,
} from './storage.js';

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pointInRing(pt, ring) {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInMultiPolygon(lonLat, polygons) {
  for (const poly of polygons) {
    if (!poly.length) continue;
    if (pointInRing(lonLat, poly[0])) {
      let inHole = false;
      for (let h = 1; h < poly.length; h++) {
        if (pointInRing(lonLat, poly[h])) {
          inHole = true;
          break;
        }
      }
      if (!inHole) return true;
    }
  }
  return false;
}

// Convert GeoJSON polygon rings to D3-geo safe winding order (prevent inverted globe fills!)
function makeD3SafeMultiPolygon(polygons) {
  const fixedPolys = [];
  for (const poly of polygons) {
    const fixedRings = [];
    for (let i = 0; i < poly.length; i++) {
      const ring = poly[i];
      const f = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } };
      const area = d3.geoArea(f);
      if (i === 0) {
        // Exterior ring must have small area (< 2*PI) in D3 spherical geometry
        fixedRings.push(area > 2 * Math.PI ? [...ring].reverse() : ring);
      } else {
        // Interior hole must have opposite winding (area > 2*PI as standalone ring)
        fixedRings.push(area < 2 * Math.PI ? [...ring].reverse() : ring);
      }
    }
    fixedPolys.push(fixedRings);
  }
  return {
    type: 'Feature',
    geometry: {
      type: 'MultiPolygon',
      coordinates: fixedPolys,
    },
  };
}

export class CarMetaApp {
  constructor(rootSelector, callbacks = {}) {
    this.rootEl = document.querySelector(rootSelector);
    this.cb = callbacks;

    this.initialized = false;
    this.data = null;
    this.metas = [];
    this.metaById = new Map();
    this.metaGeoById = new Map();

    // Base Croatia map references (reused from CroatiaMap)
    this.hrMap = null;
    this.svg = null;
    this.projection = null;
    this.path = null;
    this.zoom = null;
    this.currentK = 1;
    this.width = 1000;
    this.height = 760;

    // UI state
    this.mode = 'learn'; // 'learn' | 'quiz-outline' | 'quiz-pin'
    this.pool = 'all'; // 'all' | 'car' | 'cluster'
    this.compareMode = false;
    this.selectedLearnIds = new Set(['blue_no_antenna']);
    this.spotClickLonLat = null;
    this.showChoiceChips = false;

    // Quiz state
    this.queue = [];
    this.qIndex = 0;
    this.currentMeta = null;
    this.correctCount = 0;
    this.misses = 0;
    this.hintStep = 0;
    this.mistakes = [];
    this.awaitingNext = false;
    this.startTime = 0;
    this.elapsedSec = 0;
    this.timerHandle = null;
    this.toastTimer = null;
  }

  async init(hrClassicMap, dataUrl = 'data/croatia_carmeta.json') {
    if (this.initialized) {
      this._fitView(false);
      return;
    }

    this.hrMap = hrClassicMap;
    const resp = await fetch(dataUrl);
    if (!resp.ok) throw new Error(`Neuspjelo učitavanje Car Meta podataka (${resp.status})`);
    this.data = await resp.json();
    this.metas = this.data.metas;

    for (const m of this.metas) {
      this.metaById.set(m.id, m);
      this.metaGeoById.set(m.id, makeD3SafeMultiPolygon(m.polygons));
    }

    this._renderShell();
    this._setupSvg();
    this._bindEvents();
    this._renderSidebarList();
    this.setMode('learn');

    this.initialized = true;
  }

  _q(sel) {
    return this.rootEl.querySelector(sel);
  }

  _qa(sel) {
    return Array.from(this.rootEl.querySelectorAll(sel));
  }

  _renderShell() {
    this.rootEl.innerHTML = `
      <aside class="sidebar cm-sidebar" id="cm-sidebar">
        <div class="sidebar-header">
          <div class="dataset-switcher cm-mode-switch" role="tablist">
            <button class="ds-btn active" data-cm-mode="learn">🧭 Učenje</button>
            <button class="ds-btn" data-cm-mode="quiz-outline">⌨️ Pogodi metu</button>
            <button class="ds-btn" data-cm-mode="quiz-pin">📍 Klikni zonu</button>
          </div>

          <div class="dataset-switcher cm-pool-switch" role="tablist" aria-label="Odabir skupa meta">
            <button class="ds-btn active" data-cm-pool="all">Sve <span class="ds-cnt">16</span></button>
            <button class="ds-btn" data-cm-pool="car">Boje auta <span class="ds-cnt">6</span></button>
            <button class="ds-btn" data-cm-pool="cluster">Klasteri <span class="ds-cnt">10</span></button>
          </div>

          <label class="toggle-chip cm-compare-toggle" id="cm-compare-wrap">
            <input type="checkbox" id="cm-chk-compare" />
            <span>Usporedi više meta (preklapanje)</span>
          </label>
        </div>

        <div id="cm-list" class="county-list cm-list"></div>

        <div class="sidebar-footer">
          <div class="cm-credit">
            Izvor: <a href="https://carmeta.org/croatia/" target="_blank" rel="noopener">carmeta.org/croatia</a> (Gen 4 · @SillyMeowerCat)
          </div>
        </div>
      </aside>

      <main class="stage cm-stage">
        <!-- Top HUD -->
        <div class="hud-bar cm-hud">
          <div class="hud-scope">
            <div class="hud-scope-info">
              <div id="cm-hud-title" class="hud-scope-title">Croatia Gen 4 Car Meta — Učenje</div>
              <div id="cm-hud-sub" class="hud-scope-sub">Klikni metu lijevo ili klikni bilo gdje na kartu da vidiš koje mete postoje na tom mjestu</div>
            </div>
          </div>

          <div id="cm-prompt-box" class="hud-prompt-box hidden">
            <div class="prompt-label" id="cm-prompt-label">Koja je ovo meta?</div>
            <div class="prompt-target" id="cm-prompt-target">—</div>
          </div>

          <div class="hud-stats" id="cm-stats">
            <div class="stat-pill">
              <span class="stat-k">Napredak</span>
              <span class="stat-v" id="cm-stat-prog">0 / 16</span>
            </div>
            <div class="stat-pill">
              <span class="stat-k">Točno</span>
              <span class="stat-v" id="cm-stat-score">100%</span>
            </div>
            <div class="stat-pill">
              <span class="stat-k">Vrijeme</span>
              <span class="stat-v mono" id="cm-stat-timer">00:00</span>
            </div>
            <button id="cm-btn-restart" class="action-btn secondary">↻ Ispočetka</button>
          </div>
        </div>

        <!-- Outline Typing Quiz Bar -->
        <div id="cm-typing-bar" class="typing-bar hidden">
          <div class="typing-input-wrap">
            <input
              id="cm-typing-input"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="Upiši naziv mete (npr. White Car, Crni ljeto)..."
            />
            <span id="cm-hint-badge" class="typing-hint-badge hidden"></span>
          </div>
          <div class="typing-actions">
            <button id="cm-btn-hint" class="action-btn secondary">💡 Pomoć</button>
            <button id="cm-btn-choices" class="action-btn secondary" title="Prikaži gumbe za brzi odabir">🔘 Izbor</button>
            <button id="cm-btn-skip" class="action-btn secondary">Preskoči</button>
            <button id="cm-btn-next" class="action-btn primary hidden">Sljedeća →</button>
          </div>
          <div id="cm-choice-chips" class="cm-choice-chips hidden"></div>
        </div>

        <!-- Reverse Pinpoint Bar -->
        <div id="cm-pin-bar" class="learn-bar hidden">
          <div class="cm-pin-prompt">
            <img id="cm-pin-thumb" class="cm-pin-thumb" src="" alt="Car photo" />
            <div>
              <div class="cm-pin-lead">Klikni bilo gdje na karti Hrvatske unutar regije za:</div>
              <div id="cm-pin-name" class="cm-pin-name">—</div>
            </div>
          </div>
          <div class="learn-actions">
            <button id="cm-btn-pin-reveal" class="action-btn secondary">👁️ Otkrij granice</button>
            <button id="cm-btn-pin-next" class="action-btn primary hidden">Sljedeća →</button>
          </div>
        </div>

        <!-- Map Viewport -->
        <div id="cm-viewport" class="map-viewport cm-viewport">
          <svg id="cm-svg" class="map-svg" role="img" aria-label="Karta regija Croatia Car Meta"></svg>

          <div id="cm-toast" class="map-toast hidden" aria-live="polite"></div>

          <!-- Learn / Reveal Info Card -->
          <div id="cm-info-card" class="cm-info-card hidden">
            <button id="cm-info-close" class="icon-btn sm cm-card-close" title="Sakrij karticu">✕</button>
            <div class="cm-card-photo-wrap">
              <img id="cm-card-photo" class="cm-card-photo" src="" alt="Street View car reference" title="Klikni za povećanje" />
              <span id="cm-card-season" class="cm-season-badge hidden"></span>
            </div>
            <div class="cm-card-body">
              <div class="cm-card-title-row">
                <i id="cm-card-dot" class="cm-color-dot"></i>
                <div>
                  <div id="cm-card-name" class="cm-card-name">—</div>
                  <div id="cm-card-name-hr" class="cm-card-name-hr">—</div>
                </div>
              </div>
              <p id="cm-card-desc" class="cm-card-desc"></p>
              <div id="cm-card-tip" class="cm-card-tip"></div>
            </div>
          </div>

          <!-- Spot Inspector Card (Learn mode: click anywhere on Croatia to see which metas exist there!) -->
          <div id="cm-spot-card" class="cm-spot-card hidden">
            <div class="cm-spot-hdr">
              <strong id="cm-spot-title">Mete na ovoj lokaciji</strong>
              <button id="cm-spot-close" class="icon-btn sm">✕</button>
            </div>
            <div id="cm-spot-list" class="cm-spot-list"></div>
          </div>

          <!-- Map Controls -->
          <div class="map-controls">
            <button id="cm-zoom-in" class="map-ctrl-btn" title="Približi">+</button>
            <button id="cm-zoom-out" class="map-ctrl-btn" title="Udalji">−</button>
            <button id="cm-zoom-fit" class="map-ctrl-btn" title="Prikaži cijelu Hrvatsku">⌖</button>
          </div>
        </div>
      </main>

      <!-- Photo Lightbox -->
      <div id="cm-photo-modal" class="modal-backdrop hidden">
        <div class="cm-lightbox-inner">
          <img id="cm-lightbox-img" src="" alt="Car meta photo" />
          <div id="cm-lightbox-caption" class="cm-lightbox-caption"></div>
        </div>
      </div>
    `;
  }

  _setupSvg() {
    const vp = this._q('#cm-viewport');
    const rect = vp.getBoundingClientRect();
    this.width = Math.max(480, rect.width || 1000);
    this.height = Math.max(380, rect.height || 720);

    this.svg = d3.select(this._q('#cm-svg'));
    this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
    this.svg.selectAll('*').remove();

    const croatiaFC = { type: 'FeatureCollection', features: this.hrMap.jlsFeatures };
    this.projection = d3.geoMercator().fitExtent(
      [
        [36, 36],
        [this.width - 36, this.height - 36],
      ],
      croatiaFC
    );
    this.path = d3.geoPath(this.projection);

    this.gRoot = this.svg.append('g').attr('class', 'cm-map-root');
    this.gBaseLand = this.gRoot.append('g').attr('class', 'cm-base-land');
    this.gMetaFills = this.gRoot.append('g').attr('class', 'cm-meta-fills');
    this.gCountyBorders = this.gRoot.append('g').attr('class', 'cm-county-borders');
    this.gMetaStrokes = this.gRoot.append('g').attr('class', 'cm-meta-strokes');
    this.gCountyLabels = this.gRoot.append('g').attr('class', 'cm-county-labels');
    this.gPinLayer = this.gRoot.append('g').attr('class', 'cm-pin-layer');

    // Render Croatia county-level base landmass
    const countyFeats = Array.from(this.hrMap.countyMerged.values());
    this.gBaseLand
      .selectAll('path')
      .data(countyFeats)
      .join('path')
      .attr('class', 'cm-croatia-land')
      .attr('d', this.path);

    // Render crisp Croatia county borders ON TOP of meta fills so county references stay crystal clear!
    this.countyBordersPath = this.gCountyBorders
      .append('path')
      .datum(this.hrMap.countyBordersGeo)
      .attr('class', 'county-borders cm-county-line')
      .attr('d', this.path);

    // Render subtle county short names using this map's own projection/path
    const labelItems = [];
    for (const c of this.hrMap.counties) {
      const merged = this.hrMap.countyMerged.get(c.id);
      if (!merged) continue;
      let center = this.path.centroid(merged);
      if (merged.geometry.type === 'MultiPolygon') {
        let best = null, maxA = -1;
        for (const coords of merged.geometry.coordinates) {
          const sub = { type: 'Feature', geometry: { type: 'Polygon', coordinates: coords } };
          const a = this.path.area(sub);
          if (a > maxA) { maxA = a; best = sub; }
        }
        if (best) center = this.path.centroid(best);
      }
      const parts = c.shortName.includes('-')
        ? [c.shortName.split('-')[0] + '-', c.shortName.split('-').slice(1).join('-')]
        : [c.shortName];
      labelItems.push({ id: c.id, parts, x: center[0], y: center[1] });
    }
    const texts = this.gCountyLabels
      .selectAll('text')
      .data(labelItems)
      .join('text')
      .attr('class', 'map-label lbl-county cm-c-lbl')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y);

    texts.each(function (d) {
      const el = d3.select(this);
      if (d.parts.length === 1) {
        el.text(d.parts[0]);
      } else {
        el.append('tspan').attr('x', d.x).attr('dy', '-0.45em').text(d.parts[0]);
        el.append('tspan').attr('x', d.x).attr('dy', '1.05em').text(d.parts[1]);
      }
    });

    // Click handler on SVG for Learn spot-checker & Reverse Pinpoint Quiz
    this.svg.on('click', (event) => {
      if (event.defaultPrevented) return;
      const [mx, my] = d3.pointer(event, this.gRoot.node());
      const lonLat = this.projection.invert([mx, my]);
      if (!lonLat || !Number.isFinite(lonLat[0])) return;
      this._handleMapPointClick(lonLat, [mx, my]);
    });

    this.zoom = d3
      .zoom()
      .scaleExtent([0.85, 14])
      .on('zoom', (event) => {
        this.currentK = event.transform.k;
        this.gRoot.attr('transform', event.transform);
        this._updateZoomStyles();
      });

    this.svg.call(this.zoom);
    this.svg.on('dblclick.zoom', null);
    this._updateZoomStyles();

    const ro = new ResizeObserver(() => {
      if (this.rootEl.classList.contains('hidden')) return;
      const r = vp.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (Math.abs(r.width - this.width) < 4 && Math.abs(r.height - this.height) < 4) return;
      this.width = r.width;
      this.height = r.height;
      this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
    });
    ro.observe(vp);
  }

  _updateZoomStyles() {
    const k = this.currentK;
    const sp = Math.pow(k, 0.72);
    this.countyBordersPath?.style('stroke-width', `${Math.max(0.35, 1.3 / sp)}px`);
    this.gMetaStrokes?.selectAll('path').style('stroke-width', `${Math.max(0.55, 2.5 / sp)}px`);
    const font = Math.max(2.4, Math.min(7.5, 6.8 / Math.pow(k, 0.78)));
    this.gCountyLabels
      ?.selectAll('text')
      .style('font-size', `${font}px`)
      .style('stroke-width', `${font * 0.28}px`);
    this.gPinLayer?.selectAll('circle.cm-pin-dot').attr('r', Math.max(2, 6.5 / Math.pow(k, 0.8)));
    this.gPinLayer
      ?.selectAll('circle.cm-pin-ring')
      .attr('r', Math.max(4, 14 / Math.pow(k, 0.8)))
      .style('stroke-width', `${Math.max(0.5, 2.2 / Math.pow(k, 0.8))}px`);
  }

  _fitView(animate = true) {
    if (!this.zoom) return;
    if (animate) {
      this.svg.transition().duration(520).call(this.zoom.transform, d3.zoomIdentity);
    } else {
      this.svg.call(this.zoom.transform, d3.zoomIdentity);
    }
  }

  _getFilteredMetas() {
    if (this.pool === 'car') return this.metas.filter((m) => m.category === 'car');
    if (this.pool === 'cluster') return this.metas.filter((m) => m.category === 'cluster');
    return this.metas;
  }

  _renderSidebarList() {
    const container = this._q('#cm-list');
    const items = this._getFilteredMetas();
    const isLearn = this.mode === 'learn';

    container.innerHTML = '';

    const groups = [
      { key: 'car', title: 'Glavne boje auta (Gen 4 · 6)' },
      { key: 'cluster', title: 'Sezonski klasteri (Useful Clusters · 10)' },
    ];

    for (const g of groups) {
      const subset = items.filter((m) => m.category === g.key);
      if (!subset.length) continue;

      const hdr = document.createElement('div');
      hdr.className = 'cm-group-hdr';
      hdr.textContent = g.title;
      container.appendChild(hdr);

      for (const m of subset) {
        const active = isLearn && this.selectedLearnIds.has(m.id);
        const btn = document.createElement('button');
        btn.className = `county-item cm-item${active ? ' active' : ''}`;
        btn.dataset.metaId = m.id;
        btn.disabled = !isLearn;
        btn.innerHTML = `
          <span class="cm-swatch-dot" style="background:${m.color}"></span>
          <div class="county-meta">
            <div class="county-name">${m.name}</div>
            <div class="county-scores"><span>${m.nameHr}</span></div>
          </div>
          ${m.season ? `<span class="county-count-pill">${m.season.split(' ')[0]}</span>` : `<span class="county-count-pill">#${m.rank}</span>`}
        `;
        btn.addEventListener('click', () => {
          if (this.mode !== 'learn') return;
          if (this.compareMode) {
            if (this.selectedLearnIds.has(m.id) && this.selectedLearnIds.size > 1) {
              this.selectedLearnIds.delete(m.id);
            } else {
              this.selectedLearnIds.add(m.id);
            }
          } else {
            this.selectedLearnIds.clear();
            this.selectedLearnIds.add(m.id);
          }
          this._renderSidebarList();
          this._renderLearnOverlays(m.id);
        });
        container.appendChild(btn);
      }
    }
  }

  _drawOverlays(entries) {
    // entries: [{ meta, color, fillOpacity, dashed }]
    const data = entries.map((e) => ({
      id: e.meta.id,
      geo: this.metaGeoById.get(e.meta.id),
      color: e.color,
      fillOpacity: e.fillOpacity ?? 0.42,
      dashed: !!e.dashed,
    }));

    this.gMetaFills
      .selectAll('path')
      .data(data, (d) => d.id)
      .join('path')
      .attr('class', 'cm-region-fill')
      .attr('d', (d) => this.path(d.geo))
      .style('fill', (d) => d.color)
      .style('fill-opacity', (d) => d.fillOpacity);

    this.gMetaStrokes
      .selectAll('path')
      .data(data, (d) => d.id)
      .join('path')
      .attr('class', 'cm-region-stroke')
      .attr('d', (d) => this.path(d.geo))
      .style('stroke', (d) => d.color)
      .style('stroke-dasharray', (d) => (d.dashed ? '6 4' : null));

    this._updateZoomStyles();
  }

  _clearPin() {
    this.gPinLayer?.selectAll('*').remove();
  }

  _drawPin(projPt, color) {
    this._clearPin();
    this.gPinLayer
      .append('circle')
      .attr('class', 'cm-pin-ring')
      .attr('cx', projPt[0])
      .attr('cy', projPt[1])
      .style('stroke', color);
    this.gPinLayer
      .append('circle')
      .attr('class', 'cm-pin-dot')
      .attr('cx', projPt[0])
      .attr('cy', projPt[1])
      .style('fill', color);
    this._updateZoomStyles();
  }

  _renderLearnOverlays(focusId = null) {
    const comparePalette = ['#2563eb', '#db2777', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];
    const selected = Array.from(this.selectedLearnIds)
      .map((id) => this.metaById.get(id))
      .filter(Boolean);

    const entries = selected.map((m, idx) => ({
      meta: m,
      color: this.compareMode ? comparePalette[idx % comparePalette.length] : m.color,
      fillOpacity: this.compareMode ? 0.28 : 0.44,
      dashed: this.compareMode && idx > 0,
    }));

    this._drawOverlays(entries);

    const cardMeta = (focusId && this.metaById.get(focusId)) || selected[selected.length - 1];
    if (cardMeta) {
      this._showInfoCard(cardMeta);
    }
  }

  _showInfoCard(meta) {
    const card = this._q('#cm-info-card');
    this._q('#cm-card-photo').src = meta.photo;
    this._q('#cm-card-dot').style.background = meta.color;
    this._q('#cm-card-name').textContent = meta.name;
    this._q('#cm-card-name-hr').textContent = meta.nameHr;
    this._q('#cm-card-desc').textContent = meta.desc;
    this._q('#cm-card-tip').textContent = `💡 ${meta.tip}`;

    const seasonBadge = this._q('#cm-card-season');
    if (meta.season) {
      seasonBadge.textContent = `🗓️ ${meta.season}`;
      seasonBadge.classList.remove('hidden');
    } else {
      seasonBadge.classList.add('hidden');
    }

    card.classList.remove('hidden');
  }

  _hideInfoCard() {
    this._q('#cm-info-card').classList.add('hidden');
  }

  setMode(mode) {
    this._stopTimer();
    this.mode = mode;
    this.awaitingNext = false;
    this._clearPin();
    this._q('#cm-spot-card').classList.add('hidden');

    this._qa('.cm-mode-switch .ds-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.cmMode === mode);
    });

    const isLearn = mode === 'learn';
    this._q('#cm-compare-wrap').classList.toggle('hidden', !isLearn);
    this._q('#cm-stats').classList.toggle('hidden', isLearn);
    this._q('#cm-prompt-box').classList.toggle('hidden', mode !== 'quiz-outline');
    this._q('#cm-typing-bar').classList.toggle('hidden', mode !== 'quiz-outline');
    this._q('#cm-pin-bar').classList.toggle('hidden', mode !== 'quiz-pin');

    this._renderSidebarList();

    if (isLearn) {
      this._q('#cm-hud-title').textContent = 'Croatia Gen 4 Car Meta — Učenje';
      this._q('#cm-hud-sub').textContent =
        'Odaberi metu lijevo ili klikni bilo gdje na kartu da provjeriš koje se mete pojavljuju na toj lokaciji';
      this._renderLearnOverlays();
    } else {
      this._hideInfoCard();
      this._startQuiz();
    }
  }

  setPool(pool) {
    this.pool = pool;
    this._qa('.cm-pool-switch .ds-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.cmPool === pool);
    });
    const avail = this._getFilteredMetas();
    if (this.mode === 'learn') {
      if (!avail.some((m) => this.selectedLearnIds.has(m.id)) && avail.length) {
        this.selectedLearnIds = new Set([avail[0].id]);
      }
      this._renderSidebarList();
      this._renderLearnOverlays();
    } else {
      this._renderSidebarList();
      this._startQuiz();
    }
  }

  _startQuiz(customList = null) {
    this._stopTimer();
    const poolMetas = customList || this._getFilteredMetas();
    this.queue = shuffle(poolMetas);
    this.qIndex = 0;
    this.correctCount = 0;
    this.mistakes = [];
    this.awaitingNext = false;
    this.elapsedSec = 0;
    this._clearPin();
    this._hideInfoCard();

    if (this.mode === 'quiz-outline') {
      this._q('#cm-hud-title').textContent = 'Kviz — Pogodi metu po obrisu';
      this._q('#cm-hud-sub').textContent = 'Na karti je nacrtana neutralna granica regije — upiši naziv mete (EN ili HR)';
      this._renderChoiceChips(poolMetas);
    } else {
      this._q('#cm-hud-title').textContent = 'Kviz — Klikni unutar regije';
      this._q('#cm-hud-sub').textContent = 'Pogledaj auto i naziv mete, pa klikni bilo gdje na karti gdje se ta meta pojavljuje';
    }

    this.startTime = Date.now();
    this.timerHandle = setInterval(() => {
      this.elapsedSec = Math.floor((Date.now() - this.startTime) / 1000);
      this._q('#cm-stat-timer').textContent = formatTime(this.elapsedSec);
    }, 250);

    this._activateQuestion();
  }

  _renderChoiceChips(poolMetas) {
    const box = this._q('#cm-choice-chips');
    box.innerHTML = '';
    for (const m of poolMetas) {
      const b = document.createElement('button');
      b.className = 'cm-choice-btn';
      b.textContent = m.name;
      b.addEventListener('click', () => {
        if (this.mode !== 'quiz-outline' || this.awaitingNext || !this.currentMeta) return;
        this._checkOutlineAnswer(m.name, true);
      });
      box.appendChild(b);
    }
  }

  _activateQuestion() {
    this._clearPin();
    this._hideInfoCard();
    this.awaitingNext = false;
    this.misses = 0;
    this.hintStep = 0;

    if (this.qIndex >= this.queue.length) {
      this._finishQuiz();
      return;
    }

    this.currentMeta = this.queue[this.qIndex];
    this._updateStats();

    if (this.mode === 'quiz-outline') {
      // Draw outline in NEUTRAL indigo color so color never spoils the answer!
      this._drawOverlays([
        { meta: this.currentMeta, color: '#4f46e5', fillOpacity: 0.36, dashed: false },
      ]);
      this._q('#cm-prompt-label').textContent =
        this.currentMeta.category === 'car' ? 'Pogodi boju / tip auta:' : 'Pogodi sezonski klaster:';
      this._q('#cm-prompt-target').textContent =
        this.currentMeta.category === 'car' ? 'Glavna boja auta (Gen 4)' : 'Auto + Sezona / Mjesec';

      const inp = this._q('#cm-typing-input');
      inp.value = '';
      inp.disabled = false;
      this._q('#cm-hint-badge').classList.add('hidden');
      this._q('#cm-btn-next').classList.add('hidden');
      this._q('#cm-btn-skip').classList.remove('hidden');
      this._q('#cm-btn-hint').classList.remove('hidden');
      setTimeout(() => inp.focus(), 50);
    } else if (this.mode === 'quiz-pin') {
      // Clear region overlay until user clicks!
      this._drawOverlays([]);
      this._q('#cm-pin-thumb').src = this.currentMeta.photo;
      this._q('#cm-pin-name').textContent = `${this.currentMeta.name} (${this.currentMeta.nameHr})`;
      this._q('#cm-btn-pin-next').classList.add('hidden');
      this._q('#cm-btn-pin-reveal').classList.remove('hidden');
    }
  }

  _matchesMeta(rawInput, meta) {
    const norm = normalizeCroatian(rawInput, false);
    if (!norm) return false;
    const candidates = [meta.name, meta.nameHr, ...(meta.aliases || [])];
    for (const c of candidates) {
      if (normalizeCroatian(c, false) === norm) return true;
      // Also ignore '+' sign
      if (normalizeCroatian(c.replace(/\+/g, ' '), false) === normalizeCroatian(rawInput.replace(/\+/g, ' '), false)) {
        return true;
      }
    }
    return false;
  }

  _checkOutlineAnswer(rawVal, explicitSubmit = false) {
    if (!this.currentMeta || this.awaitingNext) return false;
    const ok = this._matchesMeta(rawVal, this.currentMeta);

    if (ok) {
      const firstTry = this.misses === 0;
      if (firstTry) this.correctCount++;
      else this.mistakes.push(this.currentMeta);

      playSound('ok', this.cb.isSoundEnabled?.() ?? true);
      this._revealCurrentMeta(true, `✓ Točno: ${this.currentMeta.name}!`);
      return true;
    }

    if (explicitSubmit && rawVal.trim()) {
      this.misses++;
      playSound('err', this.cb.isSoundEnabled?.() ?? true);
      const inp = this._q('#cm-typing-input');
      inp.classList.remove('flash-err');
      void inp.offsetWidth;
      inp.classList.add('flash-err');
      setTimeout(() => inp.classList.remove('flash-err'), 320);
      this._showToast('Nije točno — pokušaj ponovo ili klikni Pomoć', 'err', 1500);
    }
    return false;
  }

  _revealCurrentMeta(wasCorrect, toastMsg) {
    this.awaitingNext = true;
    // Switch from neutral indigo to authentic color!
    this._drawOverlays([
      {
        meta: this.currentMeta,
        color: wasCorrect ? '#16a34a' : '#dc2626',
        fillOpacity: 0.44,
        dashed: false,
      },
    ]);
    this._showInfoCard(this.currentMeta);
    this._showToast(toastMsg, wasCorrect ? 'ok' : 'err', 2200);
    this._updateStats(this.qIndex + 1);

    if (this.mode === 'quiz-outline') {
      this._q('#cm-typing-input').disabled = true;
      this._q('#cm-prompt-target').textContent = this.currentMeta.name;
      this._q('#cm-btn-skip').classList.add('hidden');
      this._q('#cm-btn-hint').classList.add('hidden');
      this._q('#cm-btn-next').classList.remove('hidden');
      this._q('#cm-btn-next').focus();
    } else if (this.mode === 'quiz-pin') {
      this._q('#cm-btn-pin-reveal').classList.add('hidden');
      this._q('#cm-btn-pin-next').classList.remove('hidden');
    }
  }

  _handleMapPointClick(lonLat, projPt) {
    // 1. Learn mode: Spot Inspector — show ALL metas that exist at this exact clicked location!
    if (this.mode === 'learn') {
      const hits = this.metas.filter((m) => pointInMultiPolygon(lonLat, m.polygons));
      this._drawPin(projPt, '#2563eb');
      const card = this._q('#cm-spot-card');
      const list = this._q('#cm-spot-list');
      list.innerHTML = '';

      if (!hits.length) {
        this._q('#cm-spot-title').textContent = 'Izvan kopna / bez Gen 4 mete';
        list.innerHTML = '<div class="cm-spot-empty">Klikni unutar kopna Hrvatske da vidiš koje se boje auta i klasteri tamo pojavljuju.</div>';
      } else {
        const n = hits.length;
        const word = n === 1 ? 'meta' : n >= 2 && n <= 4 ? 'mete' : 'meta';
        this._q('#cm-spot-title').textContent = `Ovdje se pojavljuje ${n} ${word}:`;
        for (const m of hits) {
          const row = document.createElement('button');
          row.className = 'cm-spot-row';
          row.innerHTML = `<i class="cm-color-dot" style="background:${m.color}"></i><span>${m.name}</span>`;
          row.addEventListener('click', () => {
            this.selectedLearnIds = new Set([m.id]);
            this._renderSidebarList();
            this._renderLearnOverlays(m.id);
          });
          list.appendChild(row);
        }
      }
      card.classList.remove('hidden');
      return;
    }

    // 2. Reverse Pinpoint Quiz: did the user click inside currentMeta's region?
    if (this.mode === 'quiz-pin' && this.currentMeta && !this.awaitingNext) {
      const inside = pointInMultiPolygon(lonLat, this.currentMeta.polygons);
      this._drawPin(projPt, inside ? '#16a34a' : '#dc2626');
      if (inside) {
        this.correctCount++;
        playSound('ok', this.cb.isSoundEnabled?.() ?? true);
        this._revealCurrentMeta(true, `✓ Bravo! Točan pogodak za ${this.currentMeta.name}`);
      } else {
        this.mistakes.push(this.currentMeta);
        playSound('err', this.cb.isSoundEnabled?.() ?? true);
        this._revealCurrentMeta(false, `✕ Izvan regije za ${this.currentMeta.name}`);
      }
    }
  }

  _updateStats(answeredOverride = null) {
    const total = this.queue.length || 1;
    const done = answeredOverride !== null ? answeredOverride : this.qIndex;
    const pct = done === 0 ? 100 : Math.round((this.correctCount / done) * 100);
    this._q('#cm-stat-prog').textContent = `${done} / ${total}`;
    this._q('#cm-stat-score').textContent = `${pct}%`;
    this._q('#cm-stat-timer').textContent = formatTime(this.elapsedSec);
  }

  _finishQuiz() {
    this._stopTimer();
    const total = this.queue.length || 1;
    const pct = Math.round((this.correctCount / total) * 100);
    playSound('win', this.cb.isSoundEnabled?.() ?? true);

    const msg =
      this.mistakes.length > 0
        ? `Kviz završen! Rezultat: ${this.correctCount}/${total} (${pct}%). Klikni "Ispočetka" za novu rundu.`
        : `Savršeno! ${total}/${total} (100%) za ${formatTime(this.elapsedSec)}! 🏆`;
    this._showToast(msg, 'ok', 4500);
    this._q('#cm-prompt-target').textContent = `Završeno — ${pct}% (${this.correctCount}/${total})`;
    this._q('#cm-btn-next').classList.add('hidden');
    this._q('#cm-btn-pin-next').classList.add('hidden');
  }

  _stopTimer() {
    if (this.timerHandle) {
      clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  _showToast(msg, kind = 'info', ms = 1800) {
    const el = this._q('#cm-toast');
    clearTimeout(this.toastTimer);
    el.textContent = msg;
    el.className = `map-toast ${kind}`;
    this.toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  _bindEvents() {
    this._qa('.cm-mode-switch .ds-btn').forEach((b) => {
      b.addEventListener('click', () => this.setMode(b.dataset.cmMode));
    });

    this._qa('.cm-pool-switch .ds-btn').forEach((b) => {
      b.addEventListener('click', () => this.setPool(b.dataset.cmPool));
    });

    this._q('#cm-chk-compare').addEventListener('change', (e) => {
      this.compareMode = e.target.checked;
      if (!this.compareMode && this.selectedLearnIds.size > 1) {
        const first = Array.from(this.selectedLearnIds)[0];
        this.selectedLearnIds = new Set([first]);
      }
      this._renderSidebarList();
      this._renderLearnOverlays();
    });

    this._q('#cm-btn-restart').addEventListener('click', () => this._startQuiz());

    // Outline typing input
    const inp = this._q('#cm-typing-input');
    inp.addEventListener('input', () => {
      if (this.mode !== 'quiz-outline' || this.awaitingNext) return;
      const matched = this._checkOutlineAnswer(inp.value, false);
      if (matched) {
        inp.value = '';
        this._q('#cm-hint-badge').classList.add('hidden');
      }
    });

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (this.awaitingNext) {
          this.qIndex++;
          this._activateQuestion();
        } else {
          this._checkOutlineAnswer(inp.value, true);
        }
      }
    });

    this._q('#cm-btn-hint').addEventListener('click', () => {
      if (!this.currentMeta || this.awaitingNext) return;
      this.hintStep++;
      this.misses++;
      const badge = this._q('#cm-hint-badge');
      if (this.hintStep === 1 && this.currentMeta.season) {
        badge.textContent = `Sezona: ${this.currentMeta.season}`;
      } else {
        const name = this.currentMeta.name;
        const showN = Math.min(name.length - 1, this.hintStep * 3);
        badge.textContent = name.slice(0, showN) + '•'.repeat(Math.max(2, name.length - showN));
      }
      badge.classList.remove('hidden');
      inp.focus();
    });

    this._q('#cm-btn-choices').addEventListener('click', () => {
      this.showChoiceChips = !this.showChoiceChips;
      this._q('#cm-choice-chips').classList.toggle('hidden', !this.showChoiceChips);
      this._q('#cm-btn-choices').classList.toggle('active', this.showChoiceChips);
    });

    this._q('#cm-btn-skip').addEventListener('click', () => {
      if (!this.currentMeta || this.awaitingNext) return;
      this.mistakes.push(this.currentMeta);
      playSound('err', this.cb.isSoundEnabled?.() ?? true);
      this._revealCurrentMeta(false, `Odgovor: ${this.currentMeta.name} (${this.currentMeta.nameHr})`);
    });

    this._q('#cm-btn-next').addEventListener('click', () => {
      this.qIndex++;
      this._activateQuestion();
    });

    this._q('#cm-btn-pin-reveal').addEventListener('click', () => {
      if (!this.currentMeta || this.awaitingNext) return;
      this.mistakes.push(this.currentMeta);
      this._revealCurrentMeta(false, `Regija za: ${this.currentMeta.name}`);
    });

    this._q('#cm-btn-pin-next').addEventListener('click', () => {
      this.qIndex++;
      this._activateQuestion();
    });

    this._q('#cm-info-close').addEventListener('click', () => this._hideInfoCard());
    this._q('#cm-spot-close').addEventListener('click', () => {
      this._q('#cm-spot-card').classList.add('hidden');
      this._clearPin();
    });

    // Zoom controls
    this._q('#cm-zoom-in').addEventListener('click', () =>
      this.svg.transition().duration(250).call(this.zoom.scaleBy, 1.55)
    );
    this._q('#cm-zoom-out').addEventListener('click', () =>
      this.svg.transition().duration(250).call(this.zoom.scaleBy, 1 / 1.55)
    );
    this._q('#cm-zoom-fit').addEventListener('click', () => this._fitView(true));

    // Enlarge car photo lightbox
    this._q('#cm-card-photo').addEventListener('click', () => {
      const src = this._q('#cm-card-photo').src;
      if (!src) return;
      this._q('#cm-lightbox-img').src = src;
      this._q('#cm-lightbox-caption').textContent = `${this._q('#cm-card-name').textContent} — ${this._q('#cm-card-name-hr').textContent}`;
      this._q('#cm-photo-modal').classList.remove('hidden');
    });
    this._q('#cm-photo-modal').addEventListener('click', () => {
      this._q('#cm-photo-modal').classList.add('hidden');
    });
  }
}
