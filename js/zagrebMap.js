// Interactive MapLibre GL + OpenFreeMap Detailed Street Map Engine for Zagreb
// Shows real building/house footprints, parks, Sava, Jarun, railways & streets with ZERO spoiler labels in quiz modes

const HW_LABEL_HR = {
  trunk: 'Brza cesta / Avenija',
  primary: 'Glavna prometnica',
  secondary: 'Glavna gradska ulica',
  tertiary: 'Sabirna ulica',
  pedestrian: 'Pješačka zona',
  square: 'Trg',
  living_street: 'Zona smirenog prometa',
  unclassified: 'Gradska ulica',
  residential: 'Kvartovska ulica',
};

const STYLE_URLS = {
  light: 'https://tiles.openfreemap.org/styles/bright',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const SATELLITE_STYLE = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    'esri-satellite': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 18,
      attribution: 'Tiles &copy; Esri &mdash; Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [
    {
      id: 'esri-satellite-layer',
      type: 'raster',
      source: 'esri-satellite',
      minzoom: 0,
      maxzoom: 22,
    },
  ],
};

export class ZagrebMap {
  constructor(containerSelector, viewportSelector, callbacks = {}) {
    this.containerEl = document.querySelector(containerSelector);
    this.viewportEl = document.querySelector(viewportSelector);
    this.callbacks = callbacks;

    this.map = null;
    this.styleReady = false;
    this.initialized = false;
    this.theme = 'light';
    this.mapStyle = 'detailed'; // 'detailed' | 'satellite'

    this.activeScope = 'all'; // 'all' | districtId (1..17)
    this.activeTier = 150; // 50 | 150 | 500 | 1000
    this.activeStreetIds = new Set();

    this.raw = null;
    this.districts = [];
    this.districtById = new Map();
    this.districtFeatures = [];
    this.districtBoundsById = new Map();

    this.streetFeatures = [];
    this.featureById = new Map();
    this.featureByNumId = new Map();
    this.featureBoundsById = new Map();

    this.layerOptions = {
      countyBorders: true,
      muniBorders: true,
      cityLandmarks: true,
      countyLabels: true,
      showAllOpcineLabels: false,
      showSolvedLabels: false,
      learnMode: false,
    };

    this.quizStates = new Map(); // stringId -> stateClass ('state-try1' | ... )
    this.solvedIds = new Set();
    this.revealedIds = new Set();
    this.hoveredNumId = null;

    this.beaconMarker = null;
    this.beaconFeatureId = null;
    this.beaconColor = 'red';
    this.flashTimer = null;
    this.flashOn = true;
  }

  async init(dataUrl = 'data/zagreb_streets.json', initialTheme = 'light', initialStyle = 'detailed') {
    this.theme = initialTheme;
    this.mapStyle = initialStyle;
    if (this.initialized) {
      this.setMapStyle(initialStyle);
      this.resize();
      return {
        totalStreets: this.streetFeatures.length,
        districts: this.districts,
      };
    }

    const resp = await fetch(dataUrl);
    if (!resp.ok) throw new Error(`Neuspjelo učitavanje karte Zagreba (${resp.status})`);
    this.raw = await resp.json();

    // 1. Build 17 Gradskih cetvrti GeoJSON features & lon/lat bounding boxes
    this.districts = [];
    this.districtFeatures = [];
    this.districtBoundsById.clear();

    for (const d of this.raw.districts) {
      const feat = {
        type: 'Feature',
        id: d.id,
        properties: { id: d.id, name: d.name },
        geometry: {
          type: 'MultiPolygon',
          coordinates: d.rings.map((ring) => [ring]),
        },
      };

      let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      for (const ring of d.rings) {
        for (const [lon, lat] of ring) {
          if (lon < minLon) minLon = lon;
          if (lat < minLat) minLat = lat;
          if (lon > maxLon) maxLon = lon;
          if (lat > maxLat) maxLat = lat;
        }
      }
      this.districtBoundsById.set(d.id, [[minLon, minLat], [maxLon, maxLat]]);

      const distObj = {
        id: d.id,
        name: d.name,
        shortName: d.name,
        centerGeo: d.c,
        feature: feat,
        streets: [],
      };
      this.districts.push(distObj);
      this.districtById.set(d.id, distObj);
      this.districtFeatures.push(feat);
    }

    // 2. Build 1000 ranked street GeoJSON features with numeric IDs for MapLibre feature-state
    this.streetFeatures = [];
    this.featureById.clear();
    this.featureByNumId.clear();
    this.featureBoundsById.clear();

    for (const s of this.raw.streets) {
      const primaryDist = this.districtById.get(s.pd);
      const allDistNames = s.ds
        .map((id) => this.districtById.get(id)?.name)
        .filter(Boolean);

      const feat = {
        type: 'Feature',
        id: s.rank, // numeric ID required by MapLibre setFeatureState
        properties: {
          id: s.id,
          numId: s.rank,
          rank: s.rank,
          name: s.name,
          aliases: s.a || [],
          type: 'ulica',
          hw: s.hw,
          hwLabel: HW_LABEL_HR[s.hw] || 'Gradska ulica',
          tram: !!s.tram,
          len: s.len,
          countyId: s.pd,
          districts: s.ds,
          county: allDistNames.join(', '),
          countyShort: primaryDist ? primaryDist.name : 'Zagreb',
          centerGeo: s.c,
        },
        geometry: {
          type: 'MultiLineString',
          coordinates: s.l,
        },
      };

      let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      for (const line of s.l) {
        for (const [lon, lat] of line) {
          if (lon < minLon) minLon = lon;
          if (lat < minLat) minLat = lat;
          if (lon > maxLon) maxLon = lon;
          if (lat > maxLat) maxLat = lat;
        }
      }
      this.featureBoundsById.set(s.id, [[minLon, minLat], [maxLon, maxLat]]);

      this.streetFeatures.push(feat);
      this.featureById.set(s.id, feat);
      this.featureByNumId.set(s.rank, feat);

      for (const did of s.ds) {
        const dObj = this.districtById.get(did);
        if (dObj) dObj.streets.push(feat);
      }
    }

    // 3. Initialize MapLibre GL map
    await this._initMapLibre();
    this.initialized = true;

    return {
      totalStreets: this.streetFeatures.length,
      districts: this.districts,
    };
  }

  _resolveStyle() {
    if (this.mapStyle === 'satellite') return SATELLITE_STYLE;
    return STYLE_URLS[this.theme] || STYLE_URLS.light;
  }

  _initMapLibre() {
    return new Promise((resolve) => {
      this.map = new maplibregl.Map({
        container: this.containerEl,
        style: this._resolveStyle(),
        center: [15.9775, 45.805],
        zoom: 12.2,
        minZoom: 10,
        maxZoom: 19,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
      });

      this.map.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        'bottom-left'
      );

      // Disable double-click zoom so rapid Seterra clicking feels crisp
      this.map.doubleClickZoom.disable();

      this.map.once('load', () => {
        this._onStyleLoaded();
        this._bindMapEvents();
        this._startFlashLoop();
        resolve();
      });
    });
  }

  _onStyleLoaded() {
    this.styleReady = true;
    this._configureBasemapLayers();
    this._addQuizSourcesAndLayers();
    this._syncAllFeatureStates();
    this.refreshLayers();
  }

  setMapStyle(mapStyle) {
    if (this.mapStyle === mapStyle) return;
    this.mapStyle = mapStyle;
    if (!this.map || !this.initialized) return;
    this.styleReady = false;
    this.map.once('style.load', () => this._onStyleLoaded());
    this.map.setStyle(this._resolveStyle(), { diff: false });
  }

  setTheme(theme) {
    if (this.theme === theme) return;
    this.theme = theme;
    if (!this.map || !this.initialized) return;
    if (this.mapStyle === 'detailed') {
      this.styleReady = false;
      this.map.once('style.load', () => this._onStyleLoaded());
      this.map.setStyle(this._resolveStyle(), { diff: false });
    }
  }

  resize() {
    if (this.map) {
      setTimeout(() => this.map.resize(), 30);
    }
  }

  _configureBasemapLayers() {
    if (!this.map || this.mapStyle === 'satellite') return;
    const style = this.map.getStyle();
    if (!style || !style.layers) return;

    const showNativeStreetNames =
      this.layerOptions.learnMode && this.layerOptions.showAllOpcineLabels;

    for (const layer of style.layers) {
      // Skip our own layers
      if (layer.id.startsWith('zg-')) continue;

      // Make buildings/houses visible even earlier when zooming into neighborhoods
      if (layer.id === 'building' || layer.id === 'building-top' || layer.id === 'building-3d') {
        try {
          this.map.setLayerZoomRange(layer.id, 12.2, 24);
        } catch {
          // ignore
        }
      }

      if (layer.type === 'symbol') {
        const id = layer.id.toLowerCase();
        // Keep tiny oneway arrows & river line labels (Sava), hide water point POIs (fountains/Manduševac)
        if (id.includes('oneway') || id.includes('one_way') || id === 'waterway_line_label' || id === 'water_name_line_label') {
          this.map.setLayoutProperty(layer.id, 'visibility', 'visible');
          continue;
        }
        // In Learn mode with "Imena ulica" enabled, show native basemap road names (never highway shields!)
        if (showNativeStreetNames && (id.includes('highway-name') || id.includes('highway_name'))) {
          this.map.setLayoutProperty(layer.id, 'visibility', 'visible');
          continue;
        }
        // Hide ALL other symbol layers (road names, shields, POIs, tram stops, squares, fountains, places) -> ZERO SPOILERS!
        this.map.setLayoutProperty(layer.id, 'visibility', 'none');
      }
    }
  }

  _addQuizSourcesAndLayers() {
    const map = this.map;
    const isSat = this.mapStyle === 'satellite';
    const isDark = this.theme === 'dark' || isSat;

    // 1. Districts GeoJSON source
    map.addSource('zg-districts', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: this.districtFeatures },
    });

    // District labels point source
    map.addSource('zg-district-centers', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: this.districts.map((d) => ({
          type: 'Feature',
          properties: { id: d.id, name: d.name },
          geometry: { type: 'Point', coordinates: d.centerGeo },
        })),
      },
    });

    // 2. ZET Tram overlay source
    map.addSource('zg-tram', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: this.raw.landmarks.tram.map((line) => ({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: line },
        })),
      },
    });

    // 3. Top 1000 Zagreb Streets source (reverse draw order so Rank #1 draws on top)
    map.addSource('zg-streets', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [...this.streetFeatures].reverse(),
      },
    });

    // 4. Solved / revealed street labels source
    map.addSource('zg-street-labels', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    // --- LAYERS ---
    // Dim inactive districts when zoomed into a single Gradska četvrt
    map.addLayer({
      id: 'zg-districts-dim',
      type: 'fill',
      source: 'zg-districts',
      paint: {
        'fill-color': isDark ? '#020617' : '#0f172a',
        'fill-opacity': 0.28,
      },
      filter: ['==', ['get', 'id'], -1],
    });

    // 17 Gradskih četvrti borders
    map.addLayer({
      id: 'zg-districts-border',
      type: 'line',
      source: 'zg-districts',
      paint: {
        'line-color': isDark ? '#93c5fd' : '#1e3a5f',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 14, 2.0, 17, 2.4],
        'line-opacity': 0.55,
        'line-dasharray': [3, 2],
      },
    });

    // Active zoomed Gradska četvrt bright outline
    map.addLayer({
      id: 'zg-active-district-border',
      type: 'line',
      source: 'zg-districts',
      paint: {
        'line-color': isDark ? '#60a5fa' : '#1d4ed8',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.6, 15, 3.8],
        'line-opacity': 0.92,
      },
      filter: ['==', ['get', 'id'], -1],
    });

    // Subtle ZET tram network highlight
    map.addLayer({
      id: 'zg-tram-layer',
      type: 'line',
      source: 'zg-tram',
      paint: {
        'line-color': isDark ? '#60a5fa' : '#2563eb',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 14, 2.2, 17, 3.2],
        'line-opacity': 0.26,
      },
    });

    // Active quiz streets — Casing / Glow
    map.addLayer({
      id: 'zg-streets-casing',
      type: 'line',
      source: 'zg-streets',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': [
          'case',
          ['==', ['feature-state', 'state'], 'state-target'],
          'rgba(37, 99, 235, 0.45)',
          ['==', ['feature-state', 'state'], 'state-flash-target'],
          'rgba(239, 68, 68, 0.55)',
          ['boolean', ['feature-state', 'hover'], false],
          'rgba(2, 132, 199, 0.42)',
          isDark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.9)',
        ],
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10, ['case', ['in', ['feature-state', 'state'], ['literal', ['state-target', 'state-flash-target']]], 8, 4.5],
          14, ['case', ['in', ['feature-state', 'state'], ['literal', ['state-target', 'state-flash-target']]], 13, 7.5],
          18, ['case', ['in', ['feature-state', 'state'], ['literal', ['state-target', 'state-flash-target']]], 20, 13],
        ],
        'line-opacity': [
          'case',
          ['boolean', ['feature-state', 'active'], false],
          1,
          0,
        ],
      },
    });

    // Active quiz streets — Main Visible Interactive Stroke
    map.addLayer({
      id: 'zg-streets-vis',
      type: 'line',
      source: 'zg-streets',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': [
          'case',
          ['boolean', ['feature-state', 'wrongFlash'], false], '#f43f5e',
          ['==', ['feature-state', 'state'], 'state-try1'], '#16a34a',
          ['==', ['feature-state', 'state'], 'state-try2'], '#eab308',
          ['==', ['feature-state', 'state'], 'state-try3'], '#f97316',
          ['==', ['feature-state', 'state'], 'state-fail'], '#dc2626',
          ['==', ['feature-state', 'state'], 'state-target'], '#2563eb',
          ['==', ['feature-state', 'state'], 'state-flash-target'],
          ['case', ['boolean', ['feature-state', 'flashAlt'], false], '#fca5a5', '#ef4444'],
          ['boolean', ['feature-state', 'hover'], false], '#0284c7',
          isDark ? '#60a5fa' : '#4338ca',
        ],
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10, ['case', ['in', ['feature-state', 'state'], ['literal', ['state-target', 'state-flash-target']]], 4.2, 2.2],
          14, ['case', ['in', ['feature-state', 'state'], ['literal', ['state-target', 'state-flash-target']]], 7.2, 4.2],
          18, ['case', ['in', ['feature-state', 'state'], ['literal', ['state-target', 'state-flash-target']]], 12.5, 7.8],
        ],
        'line-opacity': [
          'case',
          ['boolean', ['feature-state', 'active'], false],
          [
            'case',
            ['!=', ['coalesce', ['feature-state', 'state'], ''], ''], 0.96,
            ['boolean', ['feature-state', 'hover'], false], 0.96,
            0.56,
          ],
          0,
        ],
      },
    });

    const labelFont = this.theme === 'dark' && !isSat ? ['Noto Sans Regular'] : ['Noto Sans Bold'];

    // 17 District labels (shown in Whole Zagreb overview)
    map.addLayer({
      id: 'zg-district-labels',
      type: 'symbol',
      source: 'zg-district-centers',
      layout: {
        'text-field': ['get', 'name'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 12.5, 12.5, 15, 14],
        'text-font': labelFont,
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.05,
        'text-max-width': 9,
      },
      paint: {
        'text-color': isDark ? '#bfdbfe' : '#0f2942',
        'text-halo-color': isDark ? 'rgba(11,17,32,0.9)' : 'rgba(255,255,255,0.92)',
        'text-halo-width': 1.8,
        'text-opacity': 0.78,
      },
    });

    // Solved / revealed / learn street name labels (along the line!)
    map.addLayer({
      id: 'zg-street-labels',
      type: 'symbol',
      source: 'zg-street-labels',
      layout: {
        'symbol-placement': 'line',
        'text-field': ['get', 'name'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 15, 12.5, 18, 14.5],
        'text-font': labelFont,
        'text-max-angle': 35,
        'symbol-spacing': 260,
      },
      paint: {
        'text-color': isDark ? '#f8fafc' : '#0f172a',
        'text-halo-color': isDark ? 'rgba(11,17,32,0.95)' : 'rgba(255,255,255,0.95)',
        'text-halo-width': 2.0,
      },
    });
  }

  _bindMapEvents() {
    const map = this.map;

    map.on('mousemove', (e) => {
      if (!this.styleReady) return;
      const feat = this._pickStreetAtPoint(e.point, false);
      if (feat) {
        map.getCanvas().style.cursor = 'pointer';
        const numId = feat.properties.numId;
        if (this.hoveredNumId !== numId) {
          this._clearHover();
          this.hoveredNumId = numId;
          map.setFeatureState({ source: 'zg-streets', id: numId }, { hover: true });
        }
        this.callbacks.onFeatureHover?.(feat, e.originalEvent);
      } else {
        map.getCanvas().style.cursor = '';
        this._clearHover();
        this.callbacks.onFeatureLeave?.();
      }
    });

    map.on('mouseleave', () => {
      this._clearHover();
      this.callbacks.onFeatureLeave?.();
    });

    map.on('click', (e) => {
      if (!this.styleReady) return;
      const feat = this._pickStreetAtPoint(e.point, true);
      if (feat) {
        this.callbacks.onFeatureClick?.(feat, e.originalEvent);
      }
    });
  }

  _clearHover() {
    if (this.hoveredNumId != null && this.styleReady && this.map) {
      this.map.setFeatureState(
        { source: 'zg-streets', id: this.hoveredNumId },
        { hover: false }
      );
      this.hoveredNumId = null;
    }
  }

  /**
   * Smart intersection-friendly street picker:
   * Searches a ±10px box around cursor, filters to active streets,
   * rewards clicking the exact target at an intersection, and prefers unsolved streets.
   */
  _pickStreetAtPoint(point, forClick = false) {
    const pad = forClick ? 11 : 8;
    const bbox = [
      [point.x - pad, point.y - pad],
      [point.x + pad, point.y + pad],
    ];
    const hits = this.map.queryRenderedFeatures(bbox, { layers: ['zg-streets-vis'] });
    if (!hits.length) return null;

    const seen = new Set();
    const candidates = [];
    for (const h of hits) {
      const f = this.featureByNumId.get(h.id);
      if (!f || !this.activeStreetIds.has(f.properties.id) || seen.has(f.properties.id)) continue;
      seen.add(f.properties.id);
      candidates.push(f);
    }
    if (!candidates.length) return null;

    // On click: if the current quiz target is among the streets right under the click (e.g. intersection!), pick it!
    if (forClick && this.callbacks.getTargetId) {
      const targetId = this.callbacks.getTargetId();
      if (targetId) {
        const directTarget = candidates.find((c) => c.properties.id === targetId);
        if (directTarget) return directTarget;
      }
    }

    // Prefer unsolved streets over already-solved crossing streets
    const unsolved = candidates.filter((c) => !this.solvedIds.has(c.properties.id));
    if (unsolved.length) return unsolved[0];
    return candidates[0];
  }

  _startFlashLoop() {
    if (this.flashTimer) clearInterval(this.flashTimer);
    this.flashTimer = setInterval(() => {
      if (!this.styleReady || !this.map) return;
      this.flashOn = !this.flashOn;
      for (const [id, st] of this.quizStates) {
        if (st === 'state-flash-target') {
          const f = this.featureById.get(id);
          if (f) {
            this.map.setFeatureState(
              { source: 'zg-streets', id: f.properties.numId },
              { flashAlt: this.flashOn }
            );
          }
        }
      }
    }, 480);
  }

  _syncAllFeatureStates() {
    if (!this.styleReady || !this.map) return;
    for (const f of this.streetFeatures) {
      const id = f.properties.id;
      const isActive = this.activeStreetIds.has(id);
      const st = this.quizStates.get(id) || '';
      this.map.setFeatureState(
        { source: 'zg-streets', id: f.properties.numId },
        { active: isActive, state: st, hover: false, wrongFlash: false }
      );
    }
    this._syncDistrictFilters();
    this._syncStreetLabelSource();
  }

  _syncDistrictFilters() {
    if (!this.styleReady || !this.map) return;
    if (this.activeScope === 'all') {
      this.map.setFilter('zg-districts-dim', ['==', ['get', 'id'], -1]);
      this.map.setFilter('zg-active-district-border', ['==', ['get', 'id'], -1]);
    } else {
      this.map.setFilter('zg-districts-dim', ['!=', ['get', 'id'], this.activeScope]);
      this.map.setFilter('zg-active-district-border', ['==', ['get', 'id'], this.activeScope]);
    }
  }

  _syncStreetLabelSource() {
    if (!this.styleReady || !this.map) return;
    const src = this.map.getSource('zg-street-labels');
    if (!src) return;

    const feats = [];
    if (this.layerOptions.learnMode && this.layerOptions.showAllOpcineLabels) {
      for (const f of this.streetFeatures) {
        if (this.activeStreetIds.has(f.properties.id)) feats.push(f);
      }
    } else {
      const ids = new Set();
      if (this.layerOptions.showSolvedLabels) {
        for (const id of this.solvedIds) ids.add(id);
      }
      for (const id of this.revealedIds) ids.add(id);
      for (const id of ids) {
        const f = this.featureById.get(id);
        if (f && this.activeStreetIds.has(id)) feats.push(f);
      }
    }
    src.setData({ type: 'FeatureCollection', features: feats });
  }

  getStreetsForScopeAndTier(scope, tier) {
    return this.streetFeatures.filter((f) => {
      if (f.properties.rank > tier) return false;
      if (scope === 'all') return true;
      return f.properties.districts.includes(scope);
    });
  }

  setScopeAndTier(scope, tier, animate = true) {
    this.activeScope = scope;
    this.activeTier = tier;

    const activeList = this.getStreetsForScopeAndTier(scope, tier);
    this.activeStreetIds = new Set(activeList.map((f) => f.properties.id));

    this._syncAllFeatureStates();
    this.refreshLayers();
    this.fitActiveScope(animate);
  }

  setLayerOptions(partial) {
    Object.assign(this.layerOptions, partial);
    this.refreshLayers();
  }

  refreshLayers() {
    if (!this.styleReady || !this.map) return;
    const o = this.layerOptions;

    this._configureBasemapLayers();

    this.map.setLayoutProperty(
      'zg-districts-border',
      'visibility',
      o.countyBorders ? 'visible' : 'none'
    );
    this.map.setLayoutProperty(
      'zg-tram-layer',
      'visibility',
      o.cityLandmarks ? 'visible' : 'none'
    );
    this.map.setLayoutProperty(
      'zg-district-labels',
      'visibility',
      o.countyLabels && this.activeScope === 'all' ? 'visible' : 'none'
    );

    this._syncStreetLabelSource();
  }

  fitActiveScope(animate = true) {
    if (!this.map) return;
    if (this.activeScope !== 'all') {
      const b = this.districtBoundsById.get(this.activeScope);
      if (b) {
        this.map.fitBounds(b, {
          padding: 48,
          duration: animate ? 720 : 0,
          maxZoom: 16.5,
        });
      }
      return;
    }

    // Frame urban Zagreb nicely (districts 1..13 for Top 50/150, wider for Top 500/1000)
    const refIds =
      this.activeTier <= 150
        ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]
        : this.districts.map((d) => d.id);
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const id of refIds) {
      const b = this.districtBoundsById.get(id);
      if (!b) continue;
      if (b[0][0] < minLon) minLon = b[0][0];
      if (b[0][1] < minLat) minLat = b[0][1];
      if (b[1][0] > maxLon) maxLon = b[1][0];
      if (b[1][1] > maxLat) maxLat = b[1][1];
    }
    this.map.fitBounds([[minLon, minLat], [maxLon, maxLat]], {
      padding: 36,
      duration: animate ? 720 : 0,
      maxZoom: 13.5,
    });
  }

  zoomToFeature(featureId, animate = true) {
    if (!this.map) return;
    const b = this.featureBoundsById.get(featureId);
    if (!b) return;
    this.map.fitBounds(b, {
      padding: 90,
      duration: animate ? 650 : 0,
      maxZoom: 16.5,
    });
  }

  panToFeatureIfOffscreen(featureId) {
    if (!this.map) return;
    const f = this.featureById.get(featureId);
    if (!f) return;
    const [lon, lat] = f.properties.centerGeo;
    const bounds = this.map.getBounds();
    if (!bounds.contains([lon, lat])) {
      this.map.easeTo({ center: [lon, lat], duration: 480 });
    }
  }

  zoomBy(factor) {
    if (!this.map) return;
    const delta = Math.log2(factor);
    this.map.easeTo({ zoom: this.map.getZoom() + delta, duration: 260 });
  }

  resetAllStates() {
    this.quizStates.clear();
    this.solvedIds.clear();
    this.revealedIds.clear();
    this.clearBeacon();
    this._syncAllFeatureStates();
  }

  setFeatureState(featureId, stateClass) {
    const f = this.featureById.get(featureId);
    if (!f) return;

    if (stateClass) {
      this.quizStates.set(featureId, stateClass);
    } else {
      this.quizStates.delete(featureId);
    }

    if (stateClass === 'state-try1' || stateClass === 'state-try2' || stateClass === 'state-try3') {
      this.solvedIds.add(featureId);
    } else if (stateClass === 'state-fail') {
      this.solvedIds.add(featureId);
      this.revealedIds.add(featureId);
    }

    if (this.styleReady && this.map) {
      this.map.setFeatureState(
        { source: 'zg-streets', id: f.properties.numId },
        { state: stateClass || '' }
      );
    }
    this._syncStreetLabelSource();
  }

  revealLabel(featureId) {
    this.revealedIds.add(featureId);
    this._syncStreetLabelSource();
  }

  flashWrong(featureId) {
    const f = this.featureById.get(featureId);
    if (!f || !this.styleReady || !this.map) return;
    const numId = f.properties.numId;
    this.map.setFeatureState({ source: 'zg-streets', id: numId }, { wrongFlash: true });
    setTimeout(() => {
      if (this.styleReady && this.map) {
        this.map.setFeatureState({ source: 'zg-streets', id: numId }, { wrongFlash: false });
      }
    }, 450);
  }

  setBeacon(featureId, color = 'red') {
    this.clearBeacon();
    this.beaconFeatureId = featureId;
    this.beaconColor = color;
    const f = this.featureById.get(featureId);
    if (!f || !this.map) return;

    const el = document.createElement('div');
    el.className = `zg-beacon-marker ${color}`;
    this.beaconMarker = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat(f.properties.centerGeo)
      .addTo(this.map);
  }

  clearBeacon() {
    this.beaconFeatureId = null;
    if (this.beaconMarker) {
      this.beaconMarker.remove();
      this.beaconMarker = null;
    }
  }
}
