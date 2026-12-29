// Interactive D3 Vector Street Map Engine for Zagreb (Top 1000 Streets + 17 Gradskih četvrti)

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

export class ZagrebMap {
  constructor(svgSelector, viewportSelector, callbacks = {}) {
    this.svgEl = document.querySelector(svgSelector);
    this.viewportEl = document.querySelector(viewportSelector);
    this.callbacks = callbacks;

    this.svg = d3.select(this.svgEl);
    this.width = 1000;
    this.height = 800;
    this.currentK = 1;
    this.initialized = false;

    this.activeScope = 'all'; // 'all' | districtId (1..17)
    this.activeTier = 150; // 50 | 150 | 500 | 1000
    this.activeStreetIds = new Set();

    this.raw = null;
    this.districts = [];
    this.districtById = new Map();
    this.districtFeatures = [];
    this.streetFeatures = []; // All 1000 ranked streets wrapped as GeoJSON MultiLineString features
    this.featureById = new Map();
    this.visualCenterById = new Map();
    this.featureBoundsById = new Map();
    this.districtBoundsById = new Map();

    this.projection = null;
    this.path = null;
    this.zoom = null;

    this.layerOptions = {
      countyBorders: true, // 17 district borders
      muniBorders: true, // background street network
      cityLandmarks: true, // tram / parks / water landmarks
      countyLabels: true, // 17 district labels
      showAllOpcineLabels: false,
      showSolvedLabels: false,
      learnMode: false,
    };

    this.solvedIds = new Set();
    this.revealedIds = new Set();
    this.beaconFeatureId = null;
    this.beaconColor = 'red';
  }

  async init(dataUrl = 'data/zagreb_streets.json') {
    if (this.initialized) {
      this._setupSvg();
      return {
        totalStreets: this.streetFeatures.length,
        districts: this.districts,
      };
    }

    const resp = await fetch(dataUrl);
    if (!resp.ok) throw new Error(`Neuspjelo učitavanje karte Zagreba (${resp.status})`);
    this.raw = await resp.json();

    // Helper: guarantee D3-geo exterior winding order (prevent inverted world-covering polygons!)
    const fixRingWinding = (ring) => {
      const f = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] } };
      if (d3.geoArea(f) > 2 * Math.PI) {
        return [...ring].reverse();
      }
      return ring;
    };

    // Build 17 Gradskih cetvrti GeoJSON features with D3-safe winding order
    this.districts = [];
    this.districtFeatures = [];
    for (const d of this.raw.districts) {
      const fixedRings = d.rings.map((ring) => [fixRingWinding(ring)]);
      const feat = {
        type: 'Feature',
        properties: { id: d.id, name: d.name },
        geometry: {
          type: 'MultiPolygon',
          coordinates: fixedRings,
        },
      };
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

    // Fix winding order on parks and water polygons too
    this.parkFeats = this.raw.landmarks.parks.map((ring) => ({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [fixRingWinding(ring)] },
    }));
    this.waterPolyFeats = this.raw.landmarks.waterPolys.map((ring) => ({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [fixRingWinding(ring)] },
    }));

    // Build 1000 ranked street GeoJSON features
    this.streetFeatures = [];
    for (const s of this.raw.streets) {
      const primaryDist = this.districtById.get(s.pd);
      const allDistNames = s.ds
        .map((id) => this.districtById.get(id)?.name)
        .filter(Boolean);

      const feat = {
        type: 'Feature',
        properties: {
          id: s.id,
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
      this.streetFeatures.push(feat);
      this.featureById.set(s.id, feat);

      for (const did of s.ds) {
        const dObj = this.districtById.get(did);
        if (dObj) dObj.streets.push(feat);
      }
    }

    this.initialized = true;
    this._setupSvg();
    this._setupResizeObserver();
    return {
      totalStreets: this.streetFeatures.length,
      districts: this.districts,
    };
  }

  _setupResizeObserver() {
    let resizeTimer = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (this.svgEl.classList.contains('hidden')) return;
        const rect = this.viewportEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        if (Math.abs(rect.width - this.width) < 4 && Math.abs(rect.height - this.height) < 4) return;
        this.width = rect.width;
        this.height = rect.height;
        this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
        this.fitActiveScope(false);
      }, 150);
    });
    ro.observe(this.viewportEl);
  }

  _setupSvg() {
    const rect = this.viewportEl.getBoundingClientRect();
    this.width = Math.max(400, rect.width || 1000);
    this.height = Math.max(360, rect.height || 720);

    this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
    this.svg.selectAll('*').remove();

    const districtsFC = { type: 'FeatureCollection', features: this.districtFeatures };
    this.projection = d3.geoMercator().fitExtent(
      [
        [30, 30],
        [this.width - 30, this.height - 30],
      ],
      districtsFC
    );
    this.path = d3.geoPath(this.projection);

    // Precompute projected visual centers & bounds
    this.visualCenterById.clear();
    this.featureBoundsById.clear();
    for (const f of this.streetFeatures) {
      const c = this.projection(f.properties.centerGeo);
      this.visualCenterById.set(f.properties.id, c);
      this.featureBoundsById.set(f.properties.id, this.path.bounds(f));
    }

    this.districtBoundsById.clear();
    for (const d of this.districts) {
      this.districtBoundsById.set(d.id, this.path.bounds(d.feature));
    }

    // Build SVG cartographic layers in exact Z-order
    this.gRoot = this.svg.append('g').attr('class', 'map-root zg-map-root');
    this.gDistricts = this.gRoot.append('g').attr('class', 'layer-zg-districts');
    this.gParks = this.gRoot.append('g').attr('class', 'layer-zg-parks');
    this.gWater = this.gRoot.append('g').attr('class', 'layer-zg-water');
    this.gRail = this.gRoot.append('g').attr('class', 'layer-zg-rail');
    this.gDistrictBorders = this.gRoot.append('g').attr('class', 'layer-zg-district-borders');
    this.gActiveDistrict = this.gRoot.append('g').attr('class', 'layer-zg-active-district');
    this.gTram = this.gRoot.append('g').attr('class', 'layer-zg-tram');
    this.gStreetsBg = this.gRoot.append('g').attr('class', 'layer-zg-streets-bg');
    this.gStreetsCasing = this.gRoot.append('g').attr('class', 'layer-zg-streets-casing');
    this.gStreetsVis = this.gRoot.append('g').attr('class', 'layer-zg-streets-vis');
    this.gStreetsHit = this.gRoot.append('g').attr('class', 'layer-zg-streets-hit');
    this.gBeacon = this.gRoot.append('g').attr('class', 'layer-beacon');
    this.gLabels = this.gRoot.append('g').attr('class', 'layer-labels');

    // 1. Render 17 district fills
    this.districtPolySel = this.gDistricts
      .selectAll('path')
      .data(this.districtFeatures, (d) => d.properties.id)
      .join('path')
      .attr('class', 'zg-district-poly')
      .attr('d', this.path);

    // 2. Render parks
    this.gParks
      .selectAll('path')
      .data(this.parkFeats)
      .join('path')
      .attr('class', 'zg-park')
      .attr('d', this.path);

    // 3. Render water (Sava river + Jarun + Bundek + Savica)
    this.gWater
      .selectAll('path.zg-water-poly')
      .data(this.waterPolyFeats)
      .join('path')
      .attr('class', 'zg-water-poly')
      .attr('d', this.path);

    const waterLineFeats = this.raw.landmarks.waterLines.map((line) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: line },
    }));
    this.waterLineSel = this.gWater
      .selectAll('path.zg-water-line')
      .data(waterLineFeats)
      .join('path')
      .attr('class', 'zg-water-line')
      .attr('d', this.path);

    // 4. Render railways
    const railFeats = this.raw.landmarks.rail.map((line) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: line },
    }));
    this.railSel = this.gRail
      .selectAll('path')
      .data(railFeats)
      .join('path')
      .attr('class', 'zg-rail')
      .attr('d', this.path);

    // 5. Render 17 district borders
    this.districtBorderSel = this.gDistrictBorders
      .selectAll('path')
      .data(this.districtFeatures, (d) => d.properties.id)
      .join('path')
      .attr('class', 'zg-district-border')
      .attr('d', this.path);

    // Active district outline
    this.activeDistrictPath = this.gActiveDistrict
      .append('path')
      .attr('class', 'county-active-outline');

    // 6. Render ZET tram tracks undertone
    const tramFeats = this.raw.landmarks.tram.map((line) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: line },
    }));
    this.tramSel = this.gTram
      .selectAll('path')
      .data(tramFeats)
      .join('path')
      .attr('class', 'zg-tram')
      .attr('d', this.path);

    // 7. Render subtle background street grid (all 1000 streets so city structure is always visible)
    this.bgStreetsSel = this.gStreetsBg
      .selectAll('path')
      .data(this.streetFeatures, (d) => d.properties.id)
      .join('path')
      .attr('class', 'zg-street-bg')
      .attr('d', this.path);

    // 8. Active interactive streets (casing + visible stroke + wide invisible hitbox)
    // Drawn in reverse rank order so Rank #1 (Vukovarska, Ilica...) renders cleanly on top!
    const drawOrder = [...this.streetFeatures].reverse();

    this.casingSel = this.gStreetsCasing
      .selectAll('path')
      .data(drawOrder, (d) => d.properties.id)
      .join('path')
      .attr('class', 'zg-street-casing')
      .attr('data-id', (d) => d.properties.id)
      .attr('d', this.path);

    this.visSel = this.gStreetsVis
      .selectAll('path')
      .data(drawOrder, (d) => d.properties.id)
      .join('path')
      .attr('class', (d) => `zg-street-vis hw-${d.properties.hw}`)
      .attr('data-id', (d) => d.properties.id)
      .attr('d', this.path);

    this.hitSel = this.gStreetsHit
      .selectAll('path')
      .data(drawOrder, (d) => d.properties.id)
      .join('path')
      .attr('class', 'zg-street-hit')
      .attr('data-id', (d) => d.properties.id)
      .attr('d', this.path)
      .on('click', (event, d) => {
        if (event.defaultPrevented) return;
        if (!this.activeStreetIds.has(d.properties.id)) return;
        this.callbacks.onFeatureClick?.(d, event);
      })
      .on('mouseenter', (event, d) => {
        if (!this.activeStreetIds.has(d.properties.id)) return;
        this._setHoveredStreet(d.properties.id, true);
      })
      .on('mousemove', (event, d) => {
        if (!this.activeStreetIds.has(d.properties.id)) return;
        this.callbacks.onFeatureHover?.(d, event);
      })
      .on('mouseleave', (event, d) => {
        this._setHoveredStreet(d.properties.id, false);
        this.callbacks.onFeatureLeave?.();
      });

    // Label sub-layers
    this.gDistrictLabels = this.gLabels.append('g').attr('class', 'labels-zg-districts');
    this.gStreetLabels = this.gLabels.append('g').attr('class', 'labels-zg-streets');

    this._renderDistrictLabels();

    // Setup D3 zoom (up to 42x for short central Zagreb streets!)
    this.zoom = d3
      .zoom()
      .scaleExtent([0.85, 42])
      .on('zoom', (event) => {
        this.currentK = event.transform.k;
        this.gRoot.attr('transform', event.transform);
        this._updateZoomDependentStyles();
      });

    this.svg.call(this.zoom);
    this.svg.on('dblclick.zoom', null);

    this._updateZoomDependentStyles();
    this.refreshLayers();
  }

  _setHoveredStreet(id, hovered) {
    this.gStreetsVis.select(`path[data-id="${id}"]`).classed('is-hover', hovered);
    this.gStreetsCasing.select(`path[data-id="${id}"]`).classed('is-hover', hovered);
  }

  _renderDistrictLabels() {
    const items = this.districts.map((d) => {
      const c = this.projection(d.centerGeo);
      const parts = d.name.includes(' - ') ? d.name.split(' - ') : [d.name];
      return { id: d.id, name: d.name, parts, x: c[0], y: c[1] };
    });

    const texts = this.gDistrictLabels
      .selectAll('text')
      .data(items, (d) => d.id)
      .join('text')
      .attr('class', 'map-label lbl-county')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y);

    texts.each(function (d) {
      const el = d3.select(this);
      el.selectAll('tspan').remove();
      if (d.parts.length === 1) {
        el.text(d.parts[0]);
      } else {
        el.text(null);
        el.append('tspan').attr('x', d.x).attr('dy', '-0.45em').text(d.parts[0]);
        el.append('tspan').attr('x', d.x).attr('dy', '1.05em').text(d.parts[1]);
      }
    });
  }

  _updateZoomDependentStyles() {
    const k = this.currentK;
    const scalePow = Math.pow(k, 0.78);

    // Borders & landmarks
    const distW = Math.max(0.18, 1.35 / scalePow);
    const activeW = Math.max(0.35, 2.5 / scalePow);
    const riverW = Math.max(0.8, 4.5 / Math.pow(k, 0.65));
    const railW = Math.max(0.25, 1.3 / scalePow);
    const tramW = Math.max(0.25, 1.5 / scalePow);

    this.districtBorderSel?.style('stroke-width', `${distW}px`);
    this.activeDistrictPath?.style('stroke-width', `${activeW}px`);
    this.waterLineSel?.style('stroke-width', `${riverW}px`);
    this.railSel
      ?.style('stroke-width', `${railW}px`)
      .style('stroke-dasharray', `${3.5 / scalePow} ${3 / scalePow}`);
    this.tramSel?.style('stroke-width', `${tramW}px`);

    // Streets: crisp width hierarchy + generous clickable hit-width
    const bgW = Math.max(0.16, 0.9 / scalePow);
    const visBase = Math.max(0.38, 2.35 / scalePow);
    const casingBase = Math.max(0.65, 3.9 / scalePow);
    const hitW = Math.max(1.8, 13.5 / scalePow);

    this.bgStreetsSel?.style('stroke-width', `${bgW}px`);
    this.visSel?.style('stroke-width', (d) => {
      const mul = d.properties.rank <= 50 ? 1.25 : d.properties.rank <= 150 ? 1.05 : 0.85;
      return `${visBase * mul}px`;
    });
    this.casingSel?.style('stroke-width', (d) => {
      const mul = d.properties.rank <= 50 ? 1.25 : d.properties.rank <= 150 ? 1.05 : 0.85;
      return `${casingBase * mul}px`;
    });
    this.hitSel?.style('stroke-width', `${hitW}px`);

    // Labels
    const streetFont = Math.max(1.2, Math.min(10.5, 9.8 / Math.pow(k, 0.88)));
    const distFont = Math.max(2.0, Math.min(8.5, 7.6 / Math.pow(k, 0.78)));

    this.gStreetLabels
      ?.selectAll('text')
      .style('font-size', `${streetFont}px`)
      .style('stroke-width', `${streetFont * 0.28}px`);

    this.gDistrictLabels
      ?.selectAll('text')
      .style('font-size', `${distFont}px`)
      .style('stroke-width', `${distFont * 0.28}px`);

    // Dynamically declutter street labels as zoom level changes
    if (this.layerOptions.showAllOpcineLabels) {
      this._applyLabelDeclutter(streetFont);
    }

    this._renderBeacon();
  }

  _applyLabelDeclutter(fontSizeSvg) {
    if (!this.gStreetLabels) return;
    const k = this.currentK;
    const placed = [];
    const padX = 6;
    const padY = 4;
    const fontPx = fontSizeSvg * k;

    this.gStreetLabels.selectAll('text').style('display', (d) => {
      const sx = d.x * k;
      const sy = d.y * k;
      const halfW = (d.name.length * fontPx * 0.56) / 2 + padX;
      const halfH = fontPx * 0.65 + padY;
      const box = [sx - halfW, sy - halfH, sx + halfW, sy + halfH];
      for (const b of placed) {
        if (box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]) {
          return 'none';
        }
      }
      placed.push(box);
      return null;
    });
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

    // Dim inactive districts when focused on a single Gradska četvrt
    this.districtPolySel?.classed('dimmed', (d) => scope !== 'all' && d.properties.id !== scope);

    // Show/hide active streets cleanly
    const isAct = (d) => this.activeStreetIds.has(d.properties.id);
    this.visSel?.style('display', (d) => (isAct(d) ? null : 'none'));
    this.casingSel?.style('display', (d) => (isAct(d) ? null : 'none'));
    this.hitSel?.style('display', (d) => (isAct(d) ? null : 'none'));

    // Highlight active district border
    if (scope === 'all') {
      this.activeDistrictPath?.attr('d', null);
    } else {
      const dObj = this.districtById.get(scope);
      this.activeDistrictPath?.attr('d', dObj ? this.path(dObj.feature) : null);
    }

    this.refreshLayers();
    this.fitActiveScope(animate);
  }

  setLayerOptions(partial) {
    Object.assign(this.layerOptions, partial);
    this.refreshLayers();
  }

  refreshLayers() {
    if (!this.districtBorderSel) return;
    const o = this.layerOptions;
    this.districtBorderSel.style('display', o.countyBorders ? null : 'none');
    this.bgStreetsSel.style('display', o.muniBorders ? null : 'none');
    this.gTram.style('display', o.cityLandmarks ? null : 'none');

    const showDistLabels = o.countyLabels && this.activeScope === 'all';
    this.gDistrictLabels.style('display', showDistLabels ? null : 'none');

    this.refreshStreetLabels();
  }

  refreshStreetLabels() {
    if (!this.gStreetLabels) return;
    const o = this.layerOptions;
    let toShow = [];

    if (o.showAllOpcineLabels) {
      // In Learn mode: pass active streets sorted by importance rank; declutter hides overlapping ones at current zoom
      const active = this.getStreetsForScopeAndTier(this.activeScope, this.activeTier);
      toShow = active.slice(0, 150);
    } else {
      const ids = new Set();
      if (o.showSolvedLabels) {
        for (const id of this.solvedIds) ids.add(id);
      }
      for (const id of this.revealedIds) ids.add(id);
      for (const id of ids) {
        const f = this.featureById.get(id);
        if (f && this.activeStreetIds.has(id)) toShow.push(f);
      }
    }

    const data = toShow.map((f) => {
      const c = this.visualCenterById.get(f.properties.id);
      return { id: f.properties.id, name: f.properties.name, x: c[0], y: c[1] };
    });

    this.gStreetLabels
      .selectAll('text')
      .data(data, (d) => d.id)
      .join('text')
      .attr('class', 'map-label lbl-opc')
      .style('display', null)
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y)
      .text((d) => d.name);

    this._updateZoomDependentStyles();
  }

  fitActiveScope(animate = true) {
    if (!this.zoom) return;
    if (this.activeScope !== 'all') {
      const b = this.districtBoundsById.get(this.activeScope);
      if (b) this.zoomToBounds(b, animate, 0.84, 24);
      return;
    }

    // In "Cijeli Zagreb", fit smoothly to the urban core (active streets' bbox, trimmed of extreme outer outliers for Top 50/150)
    const active = this.getStreetsForScopeAndTier('all', this.activeTier);
    if (!active.length) {
      this._applyTransform(d3.zoomIdentity, animate);
      return;
    }

    // Use urban Zagreb districts (1..14) as comfortable initial framing for Whole Zagreb
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const refDistricts = this.activeTier <= 150 ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] : this.districts.map((d) => d.id);
    for (const did of refDistricts) {
      const b = this.districtBoundsById.get(did);
      if (!b) continue;
      if (b[0][0] < minX) minX = b[0][0];
      if (b[0][1] < minY) minY = b[0][1];
      if (b[1][0] > maxX) maxX = b[1][0];
      if (b[1][1] > maxY) maxY = b[1][1];
    }
    this.zoomToBounds([[minX, minY], [maxX, maxY]], animate, 0.88, 18);
  }

  zoomToFeature(featureId, animate = true, maxScale = 14) {
    const b = this.featureBoundsById.get(featureId);
    if (!b) return;
    this.zoomToBounds(b, animate, 0.35, maxScale);
  }

  panToFeatureIfOffscreen(featureId) {
    const center = this.visualCenterById.get(featureId);
    if (!center) return;
    const t = d3.zoomTransform(this.svgEl);
    const [sx, sy] = t.apply(center);
    const margin = 55;
    if (sx < margin || sx > this.width - margin || sy < margin || sy > this.height - margin) {
      const tx = this.width / 2 - center[0] * t.k;
      const ty = this.height / 2 - center[1] * t.k;
      this._applyTransform(d3.zoomIdentity.translate(tx, ty).scale(t.k), true, 450);
    }
  }

  zoomToBounds(bounds, animate = true, fillRatio = 0.84, maxScale = 24) {
    const [[x0, y0], [x1, y1]] = bounds;
    const dx = Math.max(4, x1 - x0);
    const dy = Math.max(4, y1 - y0);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const scale = Math.max(1, Math.min(maxScale, fillRatio / Math.max(dx / this.width, dy / this.height)));
    const tx = this.width / 2 - scale * cx;
    const ty = this.height / 2 - scale * cy;
    this._applyTransform(d3.zoomIdentity.translate(tx, ty).scale(scale), animate);
  }

  zoomBy(factor) {
    this.svg.transition().duration(260).call(this.zoom.scaleBy, factor);
  }

  _applyTransform(transform, animate = true, duration = 680) {
    if (animate) {
      this.svg
        .transition()
        .duration(duration)
        .ease(d3.easeCubicInOut)
        .call(this.zoom.transform, transform);
    } else {
      this.svg.call(this.zoom.transform, transform);
    }
  }

  resetAllStates() {
    this.solvedIds.clear();
    this.revealedIds.clear();
    this.clearBeacon();
    this.visSel
      ?.classed('state-try1', false)
      .classed('state-try2', false)
      .classed('state-try3', false)
      .classed('state-fail', false)
      .classed('state-target', false)
      .classed('state-flash-target', false)
      .classed('state-wrong-flash', false);
    this.casingSel
      ?.classed('state-target', false)
      .classed('state-flash-target', false);
    this.refreshStreetLabels();
  }

  setFeatureState(featureId, stateClass) {
    const sel = this.gStreetsVis.select(`path[data-id="${featureId}"]`);
    const cas = this.gStreetsCasing.select(`path[data-id="${featureId}"]`);
    sel
      .classed('state-try1', false)
      .classed('state-try2', false)
      .classed('state-try3', false)
      .classed('state-fail', false)
      .classed('state-target', false)
      .classed('state-flash-target', false);
    cas.classed('state-target', false).classed('state-flash-target', false);

    if (stateClass) {
      sel.classed(stateClass, true);
      if (stateClass === 'state-target' || stateClass === 'state-flash-target') {
        cas.classed(stateClass, true);
        // Raise target street to top so it is NEVER buried under crossing avenues!
        sel.raise();
        cas.raise();
        this.gStreetsHit.select(`path[data-id="${featureId}"]`).raise();
      }
    }

    if (stateClass === 'state-try1' || stateClass === 'state-try2' || stateClass === 'state-try3') {
      this.solvedIds.add(featureId);
    } else if (stateClass === 'state-fail') {
      this.solvedIds.add(featureId);
      this.revealedIds.add(featureId);
    }
    this.refreshStreetLabels();
  }

  revealLabel(featureId) {
    this.revealedIds.add(featureId);
    this.refreshStreetLabels();
  }

  flashWrong(featureId) {
    const sel = this.gStreetsVis.select(`path[data-id="${featureId}"]`);
    sel.classed('state-wrong-flash', true);
    setTimeout(() => sel.classed('state-wrong-flash', false), 450);
  }

  setBeacon(featureId, color = 'red') {
    this.beaconFeatureId = featureId;
    this.beaconColor = color;
    this._renderBeacon();
  }

  clearBeacon() {
    this.beaconFeatureId = null;
    if (this.gBeacon) this.gBeacon.selectAll('*').remove();
  }

  _renderBeacon() {
    if (!this.gBeacon) return;
    this.gBeacon.selectAll('*').remove();
    if (!this.beaconFeatureId) return;
    const center = this.visualCenterById.get(this.beaconFeatureId);
    if (!center) return;

    const r = Math.max(2.5, 22 / this.currentK);
    const sw = Math.max(0.3, 2.6 / this.currentK);
    this.gBeacon
      .append('circle')
      .attr('class', `target-beacon ${this.beaconColor}`)
      .attr('cx', center[0])
      .attr('cy', center[1])
      .attr('r', r)
      .style('stroke-width', `${sw}px`);
  }
}
