// MapLibre GL Engine for Croatia (428 općina + 128 gradova + 21 županija)
// Supports:
//  - 'detailed': OpenFreeMap Bright / Dark vector map with houses/roads/terrain and ZERO city/place spoilers
//  - 'satellite': Esri World Imagery high-res satellite tiles with crisp county & municipality borders

const DETAILED_STYLES = {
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

function computeFeatureGeoCenter(feature) {
  const geom = feature.geometry;
  let bestRing = null;
  let maxBboxArea = -1;

  const inspectPoly = (coords) => {
    const ring = coords[0];
    if (!ring || !ring.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const a = (maxX - minX) * (maxY - minY);
    if (a > maxBboxArea) {
      maxBboxArea = a;
      bestRing = ring;
    }
  };

  if (geom.type === 'Polygon') {
    inspectPoly(geom.coordinates);
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) inspectPoly(poly);
  }

  if (!bestRing || !bestRing.length) return [16.0, 45.2];
  let area = 0, cx = 0, cy = 0;
  for (let i = 0; i < bestRing.length - 1; i++) {
    const [x0, y0] = bestRing[i];
    const [x1, y1] = bestRing[i + 1];
    const cross = x0 * y1 - x1 * y0;
    area += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area) < 1e-10) {
    const sx = bestRing.reduce((s, p) => s + p[0], 0) / bestRing.length;
    const sy = bestRing.reduce((s, p) => s + p[1], 0) / bestRing.length;
    return [sx, sy];
  }
  area *= 0.5;
  return [cx / (6 * area), cy / (6 * area)];
}

function computeGeoBounds(feature) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const scan = (coords) => {
    if (typeof coords[0] === 'number') {
      if (coords[0] < minX) minX = coords[0];
      if (coords[1] < minY) minY = coords[1];
      if (coords[0] > maxX) maxX = coords[0];
      if (coords[1] > maxY) maxY = coords[1];
    } else {
      for (const c of coords) scan(c);
    }
  };
  scan(feature.geometry.coordinates);
  return [[minX, minY], [maxX, maxY]];
}

export class CroatiaGlMap {
  constructor(containerSelector, viewportSelector, callbacks = {}) {
    this.containerEl = document.querySelector(containerSelector);
    this.viewportEl = document.querySelector(viewportSelector);
    this.callbacks = callbacks;

    this.map = null;
    this.initialized = false;
    this.styleReady = false;
    this.theme = 'light';
    this.mapStyle = 'detailed'; // 'detailed' | 'satellite'

    this.activeScope = 'all';
    this.activeDataset = 'opcine';

    this.jlsFeatures = [];
    this.featureById = new Map();
    this.featureByNumId = new Map();
    this.centerById = new Map();
    this.boundsById = new Map();
    this.countyMerged = new Map();
    this.countyBounds = new Map();
    this.countyCenters = [];
    this.muniBordersGeo = null;
    this.countyBordersGeo = null;

    this.layerOptions = {
      countyBorders: true,
      muniBorders: true,
      cityLandmarks: false,
      countyLabels: true,
      showAllOpcineLabels: false,
      showSolvedLabels: false,
      learnMode: false,
    };

    this.quizStates = new Map();
    this.solvedIds = new Set();
    this.revealedIds = new Set();
    this.hoveredNumId = null;

    this.beaconMarker = null;
    this.beaconFeatureId = null;
    this.beaconColor = 'red';
    this.flashTimer = null;
    this.flashOn = true;
  }

  async init(hrClassicMap, initialStyle = 'detailed', initialTheme = 'light') {
    this.mapStyle = initialStyle;
    this.theme = initialTheme;

    if (this.initialized) {
      this.setMapStyle(initialStyle);
      this.resize();
      return;
    }

    // Reuse already-loaded & parsed Croatia TopoJSON data from CroatiaMap
    this.muniBordersGeo = hrClassicMap.muniBordersGeo;
    this.countyBordersGeo = hrClassicMap.countyBordersGeo;
    this.countyMerged = hrClassicMap.countyMerged;

    this.jlsFeatures = hrClassicMap.jlsFeatures.map((f, idx) => {
      const numId = idx + 1;
      const wrapped = {
        type: 'Feature',
        id: numId,
        properties: { ...f.properties, numId },
        geometry: f.geometry,
      };
      this.featureById.set(f.properties.id, wrapped);
      this.featureByNumId.set(numId, wrapped);
      this.centerById.set(f.properties.id, computeFeatureGeoCenter(f));
      this.boundsById.set(f.properties.id, computeGeoBounds(f));
      return wrapped;
    });

    this.countyBounds.clear();
    this.countyCenters = [];
    for (const c of hrClassicMap.allCounties) {
      const merged = this.countyMerged.get(c.id);
      if (!merged) continue;
      this.countyBounds.set(c.id, computeGeoBounds(merged));
      if (c.opcineCount > 0) {
        this.countyCenters.push({
          type: 'Feature',
          properties: { id: c.id, name: c.shortName },
          geometry: { type: 'Point', coordinates: computeFeatureGeoCenter(merged) },
        });
      }
    }

    await this._initMapLibre();
    this.initialized = true;
  }

  _resolveStyle() {
    if (this.mapStyle === 'satellite') return SATELLITE_STYLE;
    return DETAILED_STYLES[this.theme] || DETAILED_STYLES.light;
  }

  _initMapLibre() {
    return new Promise((resolve) => {
      this.map = new maplibregl.Map({
        container: this.containerEl,
        style: this._resolveStyle(),
        center: [16.4, 44.65],
        zoom: 6.5,
        minZoom: 5.2,
        maxZoom: 18.5,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
      });

      this.map.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        'bottom-left'
      );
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

    for (const layer of style.layers) {
      if (layer.id.startsWith('hr-')) continue;

      if (layer.id === 'building' || layer.id === 'building-top' || layer.id === 'building-3d') {
        try {
          this.map.setLayerZoomRange(layer.id, 12.2, 24);
        } catch {
          // ignore
        }
      }

      if (layer.type === 'symbol') {
        const id = layer.id.toLowerCase();
        // Keep ONLY tiny oneway arrows & major river labels (Sava/Drava/Dunav) — HIDE ALL cities, towns, villages, roads, POIs!
        if (id.includes('oneway') || id.includes('one_way') || id === 'waterway_line_label') {
          this.map.setLayoutProperty(layer.id, 'visibility', 'visible');
        } else {
          this.map.setLayoutProperty(layer.id, 'visibility', 'none');
        }
      }
    }
  }

  _addQuizSourcesAndLayers() {
    const map = this.map;
    const isSat = this.mapStyle === 'satellite';
    const isDark = this.theme === 'dark';
    const labelFont = isDark && !isSat ? ['Noto Sans Regular'] : ['Noto Sans Bold'];

    map.addSource('hr-jls', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: this.jlsFeatures },
    });

    map.addSource('hr-muni-borders', {
      type: 'geojson',
      data: this.muniBordersGeo,
    });

    map.addSource('hr-county-borders', {
      type: 'geojson',
      data: this.countyBordersGeo,
    });

    map.addSource('hr-active-county', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    map.addSource('hr-county-labels', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: this.countyCenters },
    });

    map.addSource('hr-city-labels', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    map.addSource('hr-opc-labels', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] },
    });

    // 1. Interactive JLS polygon fills (translucent so houses/terrain/satellite show cleanly underneath!)
    map.addLayer({
      id: 'hr-jls-fill',
      type: 'fill',
      source: 'hr-jls',
      paint: {
        'fill-color': [
          'case',
          ['boolean', ['feature-state', 'wrongFlash'], false], '#f43f5e',
          ['==', ['feature-state', 'state'], 'state-try1'], '#22c55e',
          ['==', ['feature-state', 'state'], 'state-try2'], '#facc15',
          ['==', ['feature-state', 'state'], 'state-try3'], '#fb923c',
          ['==', ['feature-state', 'state'], 'state-fail'], '#ef4444',
          ['==', ['feature-state', 'state'], 'state-target'], '#2563eb',
          ['==', ['feature-state', 'state'], 'state-flash-target'],
          ['case', ['boolean', ['feature-state', 'flashAlt'], false], '#fca5a5', '#ef4444'],
          ['boolean', ['feature-state', 'dimmed'], false],
          isSat ? '#020617' : isDark ? '#020617' : '#334155',
          ['boolean', ['feature-state', 'hover'], false],
          isSat ? '#38bdf8' : '#22c55e',
          ['boolean', ['feature-state', 'activeType'], false],
          isSat ? '#22c55e' : '#16a34a',
          // Non-active context (e.g. gradovi during opcine quiz)
          isSat ? '#0f172a' : isDark ? '#0f172a' : '#475569',
        ],
        'fill-opacity': [
          'case',
          ['boolean', ['feature-state', 'wrongFlash'], false], 0.62,
          ['!=', ['coalesce', ['feature-state', 'state'], ''], ''], isSat ? 0.48 : 0.5,
          ['boolean', ['feature-state', 'dimmed'], false], isSat ? 0.48 : 0.36,
          ['boolean', ['feature-state', 'hover'], false], isSat ? 0.32 : 0.28,
          ['boolean', ['feature-state', 'activeType'], false], isSat ? 0.05 : 0.08,
          // Context polygons slightly shaded so you know they're not in the active quiz
          isSat ? 0.34 : 0.24,
        ],
      },
    });

    // 2. Municipality borders (granice općina)
    map.addLayer({
      id: 'hr-muni-borders-line',
      type: 'line',
      source: 'hr-muni-borders',
      paint: {
        'line-color': isSat ? '#ffffff' : isDark ? '#94a3b8' : '#334155',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.7, 9, 1.2, 13, 1.8],
        'line-opacity': isSat ? 0.78 : 0.65,
      },
    });

    // 3. County borders (granice županija)
    map.addLayer({
      id: 'hr-county-borders-line',
      type: 'line',
      source: 'hr-county-borders',
      paint: {
        'line-color': isSat ? '#fde047' : isDark ? '#93c5fd' : '#0f2942',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 1.8, 9, 2.6, 13, 3.4],
        'line-opacity': isSat ? 0.94 : 0.9,
      },
    });

    // 4. Active zoomed county bright highlight outline
    map.addLayer({
      id: 'hr-active-county-line',
      type: 'line',
      source: 'hr-active-county',
      paint: {
        'line-color': isSat ? '#38bdf8' : isDark ? '#60a5fa' : '#1d4ed8',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 2.8, 10, 4.0],
        'line-opacity': 0.95,
      },
    });

    // 5. County labels (Whole Croatia overview)
    map.addLayer({
      id: 'hr-county-labels-layer',
      type: 'symbol',
      source: 'hr-county-labels',
      layout: {
        'text-field': ['get', 'name'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6, 9.5, 8.5, 12],
        'text-font': labelFont,
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.04,
        'text-max-width': 9,
      },
      paint: {
        'text-color': isSat ? '#fef08a' : isDark ? '#bfdbfe' : '#0f2942',
        'text-halo-color': isSat || isDark ? 'rgba(2, 6, 23, 0.9)' : 'rgba(255, 255, 255, 0.92)',
        'text-halo-width': 1.8,
        'text-opacity': 0.88,
      },
    });

    // 6. City landmark labels (only when user enables landmarks or Learn mode)
    map.addLayer({
      id: 'hr-city-labels-layer',
      type: 'symbol',
      source: 'hr-city-labels',
      layout: {
        'text-field': ['get', 'name'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6, 9.5, 10, 12],
        'text-font': labelFont,
      },
      paint: {
        'text-color': isSat ? '#e2e8f0' : isDark ? '#cbd5e1' : '#334155',
        'text-halo-color': isSat || isDark ? 'rgba(2, 6, 23, 0.92)' : 'rgba(255, 255, 255, 0.92)',
        'text-halo-width': 1.6,
      },
    });

    // 7. Solved / revealed / Learn municipality labels
    map.addLayer({
      id: 'hr-opc-labels-layer',
      type: 'symbol',
      source: 'hr-opc-labels',
      layout: {
        'text-field': ['get', 'name'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 6, 10, 10, 12.5, 13, 14],
        'text-font': labelFont,
      },
      paint: {
        'text-color': isSat || isDark ? '#ffffff' : '#0f172a',
        'text-halo-color': isSat || isDark ? 'rgba(2, 6, 23, 0.95)' : 'rgba(255, 255, 255, 0.95)',
        'text-halo-width': 1.9,
      },
    });
  }

  _bindMapEvents() {
    const map = this.map;

    map.on('mousemove', 'hr-jls-fill', (e) => {
      if (!this.styleReady || !e.features || !e.features.length) return;
      const feat = this.featureByNumId.get(e.features[0].id);
      if (!feat) return;

      const isDimmed = this.activeScope !== 'all' && feat.properties.countyId !== this.activeScope;
      const isAct = this._isActiveType(feat);
      map.getCanvas().style.cursor = !isDimmed && isAct ? 'pointer' : '';

      if (this.hoveredNumId !== feat.properties.numId) {
        this._clearHover();
        if (!isDimmed && (isAct || this.layerOptions.learnMode)) {
          this.hoveredNumId = feat.properties.numId;
          map.setFeatureState({ source: 'hr-jls', id: this.hoveredNumId }, { hover: true });
        }
      }
      this.callbacks.onFeatureHover?.(feat, e.originalEvent);
    });

    map.on('mouseleave', 'hr-jls-fill', () => {
      map.getCanvas().style.cursor = '';
      this._clearHover();
      this.callbacks.onFeatureLeave?.();
    });

    map.on('click', 'hr-jls-fill', (e) => {
      if (!this.styleReady || !e.features || !e.features.length) return;
      const feat = this.featureByNumId.get(e.features[0].id);
      if (feat) {
        this.callbacks.onFeatureClick?.(feat, e.originalEvent);
      }
    });
  }

  _clearHover() {
    if (this.hoveredNumId != null && this.styleReady && this.map) {
      this.map.setFeatureState({ source: 'hr-jls', id: this.hoveredNumId }, { hover: false });
      this.hoveredNumId = null;
    }
  }

  _isActiveType(feature) {
    const t = feature.properties.type;
    if (this.activeDataset === 'opcine') return t === 'opcina';
    if (this.activeDataset === 'gradovi') return t === 'grad';
    return true;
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
              { source: 'hr-jls', id: f.properties.numId },
              { flashAlt: this.flashOn }
            );
          }
        }
      }
    }, 480);
  }

  _syncAllFeatureStates() {
    if (!this.styleReady || !this.map) return;
    for (const f of this.jlsFeatures) {
      const p = f.properties;
      const dimmed = this.activeScope !== 'all' && p.countyId !== this.activeScope;
      const activeType = this._isActiveType(f);
      const st = this.quizStates.get(p.id) || '';
      this.map.setFeatureState(
        { source: 'hr-jls', id: p.numId },
        { dimmed, activeType, state: st, hover: false, wrongFlash: false }
      );
    }

    const activeSrc = this.map.getSource('hr-active-county');
    if (activeSrc) {
      if (this.activeScope === 'all') {
        activeSrc.setData({ type: 'FeatureCollection', features: [] });
      } else {
        const merged = this.countyMerged.get(this.activeScope);
        activeSrc.setData(merged || { type: 'FeatureCollection', features: [] });
      }
    }

    this._syncLabelSources();
  }

  _syncLabelSources() {
    if (!this.styleReady || !this.map) return;
    const o = this.layerOptions;

    // 1. City landmark labels
    const citySrc = this.map.getSource('hr-city-labels');
    if (citySrc) {
      const allowCities = o.cityLandmarks && (o.learnMode || this.activeDataset === 'opcine');
      const cityFeats = [];
      if (allowCities) {
        for (const f of this.jlsFeatures) {
          const p = f.properties;
          if (p.type !== 'grad') continue;
          if (this.activeScope !== 'all' ? p.countyId === this.activeScope : p.pop >= 15000) {
            cityFeats.push({
              type: 'Feature',
              properties: { name: p.name },
              geometry: { type: 'Point', coordinates: this.centerById.get(p.id) },
            });
          }
        }
      }
      citySrc.setData({ type: 'FeatureCollection', features: cityFeats });
    }

    // 2. Municipality / solved / revealed labels
    const opcSrc = this.map.getSource('hr-opc-labels');
    if (opcSrc) {
      const feats = [];
      if (o.showAllOpcineLabels && this.activeScope !== 'all') {
        for (const f of this.jlsFeatures) {
          const p = f.properties;
          if (p.type === 'opcina' && p.countyId === this.activeScope) {
            feats.push({
              type: 'Feature',
              properties: { name: p.name },
              geometry: { type: 'Point', coordinates: this.centerById.get(p.id) },
            });
          }
        }
      } else {
        const ids = new Set();
        if (o.showSolvedLabels) {
          for (const id of this.solvedIds) ids.add(id);
        }
        for (const id of this.revealedIds) ids.add(id);
        for (const id of ids) {
          const f = this.featureById.get(id);
          if (f) {
            feats.push({
              type: 'Feature',
              properties: { name: f.properties.name },
              geometry: { type: 'Point', coordinates: this.centerById.get(id) },
            });
          }
        }
      }
      opcSrc.setData({ type: 'FeatureCollection', features: feats });
    }
  }

  setDataset(dataset) {
    this.activeDataset = dataset;
    this._syncAllFeatureStates();
    this.refreshLayers();
  }

  setScope(scope, animate = true) {
    this.activeScope = scope;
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
    this.map.setLayoutProperty(
      'hr-muni-borders-line',
      'visibility',
      o.muniBorders ? 'visible' : 'none'
    );
    this.map.setLayoutProperty(
      'hr-county-borders-line',
      'visibility',
      o.countyBorders ? 'visible' : 'none'
    );
    this.map.setLayoutProperty(
      'hr-county-labels-layer',
      'visibility',
      o.countyLabels && this.activeScope === 'all' ? 'visible' : 'none'
    );
    this._syncLabelSources();
  }

  fitActiveScope(animate = true) {
    if (!this.map) return;
    if (this.activeScope === 'all') {
      this.map.fitBounds(
        [
          [13.45, 42.38],
          [19.45, 46.56],
        ],
        { padding: 34, duration: animate ? 720 : 0 }
      );
      return;
    }
    const b = this.countyBounds.get(this.activeScope);
    if (b) {
      this.map.fitBounds(b, {
        padding: 46,
        duration: animate ? 720 : 0,
        maxZoom: 12.5,
      });
    }
  }

  zoomToFeature(featureId, animate = true) {
    if (!this.map) return;
    const b = this.boundsById.get(featureId);
    if (!b) return;
    this.map.fitBounds(b, {
      padding: 85,
      duration: animate ? 650 : 0,
      maxZoom: 12.8,
    });
  }

  panToFeatureIfOffscreen(featureId) {
    if (!this.map) return;
    const c = this.centerById.get(featureId);
    if (!c) return;
    if (!this.map.getBounds().contains(c)) {
      this.map.easeTo({ center: c, duration: 480 });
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
        { source: 'hr-jls', id: f.properties.numId },
        { state: stateClass || '' }
      );
    }
    this._syncLabelSources();
  }

  revealLabel(featureId) {
    this.revealedIds.add(featureId);
    this._syncLabelSources();
  }

  flashWrong(featureId) {
    const f = this.featureById.get(featureId);
    if (!f || !this.styleReady || !this.map) return;
    const numId = f.properties.numId;
    this.map.setFeatureState({ source: 'hr-jls', id: numId }, { wrongFlash: true });
    setTimeout(() => {
      if (this.styleReady && this.map) {
        this.map.setFeatureState({ source: 'hr-jls', id: numId }, { wrongFlash: false });
      }
    }, 450);
  }

  setBeacon(featureId, color = 'red') {
    this.clearBeacon();
    this.beaconFeatureId = featureId;
    this.beaconColor = color;
    const c = this.centerById.get(featureId);
    if (!c || !this.map) return;

    const el = document.createElement('div');
    el.className = `zg-beacon-marker ${color}`;
    this.beaconMarker = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat(c)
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
