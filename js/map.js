// Interactive D3 + TopoJSON Vector Map Engine for Croatia's 428 Municipalities & 21 Counties

export class CroatiaMap {
  constructor(svgSelector, viewportSelector, callbacks = {}) {
    this.svgEl = document.querySelector(svgSelector);
    this.viewportEl = document.querySelector(viewportSelector);
    this.callbacks = callbacks;

    this.svg = d3.select(this.svgEl);
    this.width = 1000;
    this.height = 800;
    this.currentK = 1;
    this.activeScope = 'all'; // 'all' or countyId (1..21)
    this.activeDataset = 'opcine'; // 'opcine' | 'gradovi' | 'all-jls'

    this.topo = null;
    this.jlsFeatures = [];
    this.opcineFeatures = [];
    this.gradoviFeatures = [];
    this.allCounties = []; // all 21 county-level units (incl. Grad Zagreb)
    this.counties = []; // 20 counties with opcine (backwards-compat default)
    this.countyMerged = new Map(); // countyId -> GeoJSON feature
    this.featureById = new Map();
    this.visualCenterById = new Map();
    this.featureBoundsById = new Map();

    this.projection = null;
    this.path = null;
    this.zoom = null;

    this.layerOptions = {
      countyBorders: true,
      muniBorders: true,
      cityLandmarks: false,
      countyLabels: true,
      showAllOpcineLabels: false,
      showSolvedLabels: false,
      learnMode: false,
    };

    this.solvedIds = new Set();
    this.revealedIds = new Set();
    this.beaconFeatureId = null;
    this.beaconColor = 'red';
  }

  async init(topoUrl = 'data/croatia_jls.topo.json') {
    const resp = await fetch(topoUrl);
    if (!resp.ok) throw new Error(`Neuspjelo učitavanje karte (${resp.status})`);
    this.topo = await resp.json();

    const jlsObj = this.topo.objects.jls;
    const fc = topojson.feature(this.topo, jlsObj);
    this.jlsFeatures = fc.features;

    // Separate opcine (428) and gradovi (128)
    this.opcineFeatures = [];
    this.gradoviFeatures = [];
    const countyMap = new Map();

    for (const f of this.jlsFeatures) {
      const p = f.properties;
      this.featureById.set(p.id, f);
      if (p.type === 'opcina') {
        this.opcineFeatures.push(f);
      } else {
        this.gradoviFeatures.push(f);
      }

      if (!countyMap.has(p.countyId)) {
        countyMap.set(p.countyId, {
          id: p.countyId,
          name: p.county,
          shortName: p.countyShort,
          opcineCount: 0,
          gradoviCount: 0,
          opcine: [],
          gradovi: [],
        });
      }
      const c = countyMap.get(p.countyId);
      if (p.type === 'opcina') {
        c.opcineCount++;
        c.opcine.push(f);
      } else {
        c.gradoviCount++;
        c.gradovi.push(f);
      }
    }

    // Build merged county geometries for exact zooming, outlines & labels
    for (const [cid] of countyMap) {
      const geoms = jlsObj.geometries.filter((g) => g.properties.countyId === cid);
      const merged = topojson.merge(this.topo, geoms);
      this.countyMerged.set(cid, { type: 'Feature', properties: { countyId: cid }, geometry: merged });
    }

    // Store all 21 counties (including Grad Zagreb) and the 20 counties with opcine
    this.allCounties = Array.from(countyMap.values()).sort((a, b) => a.id - b.id);
    this.counties = this.allCounties.filter((c) => c.opcineCount > 0);

    // Precompute exact topological meshes
    // 1. All internal JLS borders (municipality & city borders)
    this.muniBordersGeo = topojson.mesh(this.topo, jlsObj, (a, b) => a !== b);
    // 2. County borders + outer border of Croatia
    this.countyBordersGeo = topojson.mesh(
      this.topo,
      jlsObj,
      (a, b) => a === b || a.properties.countyId !== b.properties.countyId
    );

    this._setupSvg();
    this._setupResizeObserver();

    return {
      totalOpcine: this.opcineFeatures.length,
      totalGradovi: this.gradoviFeatures.length,
      allCounties: this.allCounties,
      counties: this.counties,
    };
  }

  _setupSvg() {
    const rect = this.viewportEl.getBoundingClientRect();
    this.width = Math.max(400, rect.width || 1000);
    this.height = Math.max(360, rect.height || 720);

    this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
    this.svg.selectAll('*').remove();

    const croatiaFC = { type: 'FeatureCollection', features: this.jlsFeatures };
    this.projection = d3.geoMercator().fitExtent(
      [
        [36, 36],
        [this.width - 36, this.height - 36],
      ],
      croatiaFC
    );
    this.path = d3.geoPath(this.projection);

    // Precompute visual centers (centroid of largest polygon) & bounds for every feature
    this.visualCenterById.clear();
    this.featureBoundsById.clear();
    for (const f of this.jlsFeatures) {
      this.visualCenterById.set(f.properties.id, this._computeBestCentroid(f));
      this.featureBoundsById.set(f.properties.id, this.path.bounds(f));
    }

    // Build SVG layers in exact cartographic Z-order
    this.gRoot = this.svg.append('g').attr('class', 'map-root');
    this.gPolys = this.gRoot.append('g').attr('class', 'layer-polys');
    this.gMuniBorders = this.gRoot.append('g').attr('class', 'layer-muni-borders');
    this.gCountyBorders = this.gRoot.append('g').attr('class', 'layer-county-borders');
    this.gActiveCounty = this.gRoot.append('g').attr('class', 'layer-active-county');
    this.gBeacon = this.gRoot.append('g').attr('class', 'layer-beacon');
    this.gLabels = this.gRoot.append('g').attr('class', 'layer-labels');

    // Render all 556 JLS polygons
    const ordered = [...this.gradoviFeatures, ...this.opcineFeatures];
    this.polySelection = this.gPolys
      .selectAll('path')
      .data(ordered, (d) => d.properties.id)
      .join('path')
      .attr('class', (d) => `jls-poly type-${d.properties.type}`)
      .attr('data-id', (d) => d.properties.id)
      .attr('d', this.path)
      .on('click', (event, d) => {
        if (event.defaultPrevented) return;
        this.callbacks.onFeatureClick?.(d, event);
      })
      .on('mousemove', (event, d) => {
        this.callbacks.onFeatureHover?.(d, event);
      })
      .on('mouseleave', () => {
        this.callbacks.onFeatureLeave?.();
      });
    this._applyDatasetClasses();

    // Render internal municipality borders
    this.muniBorderPath = this.gMuniBorders
      .append('path')
      .datum(this.muniBordersGeo)
      .attr('class', 'muni-borders')
      .attr('d', this.path);

    // Render county borders
    this.countyBorderPath = this.gCountyBorders
      .append('path')
      .datum(this.countyBordersGeo)
      .attr('class', 'county-borders')
      .attr('d', this.path);

    // Active county highlight outline
    this.activeCountyPath = this.gActiveCounty
      .append('path')
      .attr('class', 'county-active-outline');

    // Label sub-layers
    this.gCountyLabels = this.gLabels.append('g').attr('class', 'labels-counties');
    this.gCityLabels = this.gLabels.append('g').attr('class', 'labels-cities');
    this.gOpcLabels = this.gLabels.append('g').attr('class', 'labels-opcine');

    this._renderStaticCountyLabels();
    this._renderStaticCityLabels();

    // Setup D3 zoom (up to 26x for tiniest Croatian municipalities & islands)
    this.zoom = d3
      .zoom()
      .scaleExtent([0.85, 26])
      .on('zoom', (event) => {
        this.currentK = event.transform.k;
        this.gRoot.attr('transform', event.transform);
        this._updateZoomDependentStyles();
      });

    this.svg.call(this.zoom);
    // Prevent double-click zoom from interfering with rapid Seterra clicking
    this.svg.on('dblclick.zoom', null);

    this._updateZoomDependentStyles();
    this.refreshLayers();
  }

  _computeBestCentroid(feature) {
    const geom = feature.geometry;
    if (geom.type === 'Polygon') {
      const c = this.path.centroid(feature);
      if (Number.isFinite(c[0]) && Number.isFinite(c[1])) return c;
    } else if (geom.type === 'MultiPolygon') {
      let bestPoly = null;
      let maxArea = -1;
      for (const coords of geom.coordinates) {
        const sub = { type: 'Feature', geometry: { type: 'Polygon', coordinates: coords } };
        const a = this.path.area(sub);
        if (a > maxArea) {
          maxArea = a;
          bestPoly = sub;
        }
      }
      if (bestPoly) {
        const c = this.path.centroid(bestPoly);
        if (Number.isFinite(c[0]) && Number.isFinite(c[1])) return c;
      }
    }
    const b = this.path.bounds(feature);
    return [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2];
  }

  _renderStaticCountyLabels() {
    const items = [];
    for (const c of this.counties) {
      const feat = this.countyMerged.get(c.id);
      if (!feat) continue;
      const center = this._computeBestCentroid(feat);
      const parts = c.shortName.includes('-')
        ? [c.shortName.split('-')[0] + '-', c.shortName.split('-').slice(1).join('-')]
        : [c.shortName];
      items.push({ id: c.id, name: c.shortName, parts, x: center[0], y: center[1] });
    }
    const texts = this.gCountyLabels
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
        el.append('tspan')
          .attr('x', d.x)
          .attr('dy', '-0.45em')
          .text(d.parts[0]);
        el.append('tspan')
          .attr('x', d.x)
          .attr('dy', '1.05em')
          .text(d.parts[1]);
      }
    });
  }

  _renderStaticCityLabels() {
    const items = this.gradoviFeatures.map((f) => {
      const c = this.visualCenterById.get(f.properties.id);
      return {
        id: f.properties.id,
        name: f.properties.name,
        countyId: f.properties.countyId,
        pop: f.properties.pop,
        x: c[0],
        y: c[1],
      };
    });
    this.gCityLabels
      .selectAll('text')
      .data(items, (d) => d.id)
      .join('text')
      .attr('class', 'map-label lbl-grad')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y)
      .text((d) => d.name);
  }

  _setupResizeObserver() {
    let resizeTimer = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const rect = this.viewportEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const dw = Math.abs(rect.width - this.width);
        const dh = Math.abs(rect.height - this.height);
        if (dw < 4 && dh < 4) return;
        // Adjust viewBox smoothly without resetting user state
        this.width = rect.width;
        this.height = rect.height;
        this.svg.attr('viewBox', `0 0 ${this.width} ${this.height}`);
        this.fitActiveScope(false);
      }, 150);
    });
    ro.observe(this.viewportEl);
  }

  _updateZoomDependentStyles() {
    const k = this.currentK;
    const muniW = Math.max(0.14, 0.72 / Math.pow(k, 0.72));
    const countyW = Math.max(0.45, 2.0 / Math.pow(k, 0.72));
    const activeW = Math.max(0.65, 2.8 / Math.pow(k, 0.72));

    this.muniBorderPath.style('stroke-width', `${muniW}px`);
    this.countyBorderPath.style('stroke-width', `${countyW}px`);
    this.activeCountyPath.style('stroke-width', `${activeW}px`);

    // Scale labels cleanly so they never become huge blobs when zoomed 12x
    const opcFont = Math.max(1.8, Math.min(11, 10.5 / Math.pow(k, 0.88)));
    const gradFont = Math.max(1.7, Math.min(10, 9.5 / Math.pow(k, 0.88)));
    const countyFont = Math.max(2.6, Math.min(7.8, 7.2 / Math.pow(k, 0.78)));

    this.gOpcLabels
      .selectAll('text')
      .style('font-size', `${opcFont}px`)
      .style('stroke-width', `${opcFont * 0.28}px`);

    this.gCityLabels
      .selectAll('text')
      .style('font-size', `${gradFont}px`)
      .style('stroke-width', `${gradFont * 0.28}px`);

    this.gCountyLabels
      .selectAll('text')
      .style('font-size', `${countyFont}px`)
      .style('stroke-width', `${countyFont * 0.28}px`);

    // Keep beacon ring visually consistent in screen pixels
    this._renderBeacon();
  }

  setLayerOptions(partial) {
    Object.assign(this.layerOptions, partial);
    this.refreshLayers();
  }

  isFeatureActiveType(feature) {
    const t = feature.properties.type;
    if (this.activeDataset === 'opcine') return t === 'opcina';
    if (this.activeDataset === 'gradovi') return t === 'grad';
    return true;
  }

  _applyDatasetClasses() {
    if (!this.polySelection) return;
    this.polySelection
      .classed('quiz-active', (d) => this.isFeatureActiveType(d))
      .classed('quiz-context', (d) => !this.isFeatureActiveType(d));
  }

  setDataset(dataset) {
    this.activeDataset = dataset;
    this._applyDatasetClasses();
    this.refreshLayers();
  }

  refreshLayers() {
    if (!this.muniBorderPath) return;
    const o = this.layerOptions;
    this.muniBorderPath.style('display', o.muniBorders ? null : 'none');
    this.countyBorderPath.style('display', o.countyBorders ? null : 'none');

    // Show county labels only when viewing whole Croatia (clean & uncluttered when zoomed into 1 county)
    const showCounties = o.countyLabels && this.activeScope === 'all';
    this.gCountyLabels.style('display', showCounties ? null : 'none');

    // Show city landmark labels ONLY when cities are context (opcine mode) or in Learn mode!
    const allowCityLandmarks = o.cityLandmarks && (o.learnMode || this.activeDataset === 'opcine');
    this.gCityLabels.style('display', allowCityLandmarks ? null : 'none');
    if (allowCityLandmarks) {
      this.gCityLabels.selectAll('text').style('display', (d) => {
        if (this.activeScope !== 'all') {
          return d.countyId === this.activeScope ? null : 'none';
        }
        // In whole-Croatia view, show larger cities (>= 15,000 pop) so map stays readable
        return d.pop >= 15000 ? null : 'none';
      });
    }

    // Hover highlight on context polygons only in learn mode
    this.polySelection.classed('learn-hover', o.learnMode);

    this.refreshOpcineLabels();
  }

  refreshOpcineLabels() {
    if (!this.gOpcLabels) return;
    const o = this.layerOptions;
    let toShow = [];

    if (o.showAllOpcineLabels) {
      if (this.activeScope !== 'all') {
        // In Learn mode on a zoomed county: show opcine labels (cities are handled by gCityLabels)
        toShow = this.opcineFeatures.filter((f) => f.properties.countyId === this.activeScope);
      }
    } else {
      const ids = new Set();
      if (o.showSolvedLabels) {
        for (const id of this.solvedIds) ids.add(id);
      }
      for (const id of this.revealedIds) ids.add(id);
      for (const id of ids) {
        const f = this.featureById.get(id);
        if (f) toShow.push(f);
      }
    }

    const data = toShow.map((f) => {
      const c = this.visualCenterById.get(f.properties.id);
      return { id: f.properties.id, name: f.properties.name, x: c[0], y: c[1] };
    });

    this.gOpcLabels
      .selectAll('text')
      .data(data, (d) => d.id)
      .join('text')
      .attr('class', 'map-label lbl-opc')
      .attr('x', (d) => d.x)
      .attr('y', (d) => d.y)
      .text((d) => d.name);

    this._updateZoomDependentStyles();
  }

  setScope(scope, animate = true) {
    this.activeScope = scope;

    // Dim non-active counties when focused on a single county
    this.polySelection.classed('dimmed', (d) => {
      if (scope === 'all') return false;
      return d.properties.countyId !== scope;
    });

    // Update active county highlight outline
    if (scope === 'all') {
      this.activeCountyPath.attr('d', null);
    } else {
      const merged = this.countyMerged.get(scope);
      this.activeCountyPath.attr('d', merged ? this.path(merged) : null);
    }

    this.refreshLayers();
    this.fitActiveScope(animate);
  }

  fitActiveScope(animate = true) {
    if (!this.zoom) return;
    if (this.activeScope === 'all') {
      this._applyTransform(d3.zoomIdentity, animate);
      return;
    }
    const merged = this.countyMerged.get(this.activeScope);
    if (!merged) return;
    this.zoomToBounds(this.path.bounds(merged), animate, 0.84, 14);
  }

  zoomToFeature(featureId, animate = true, maxScale = 6.5) {
    const bounds = this.featureBoundsById.get(featureId);
    if (!bounds) return;
    this.zoomToBounds(bounds, animate, 0.28, maxScale);
  }

  panToFeatureIfOffscreen(featureId) {
    const center = this.visualCenterById.get(featureId);
    if (!center) return;
    const t = d3.zoomTransform(this.svgEl);
    const [sx, sy] = t.apply(center);
    const margin = 50;
    if (sx < margin || sx > this.width - margin || sy < margin || sy > this.height - margin) {
      const tx = this.width / 2 - center[0] * t.k;
      const ty = this.height / 2 - center[1] * t.k;
      this._applyTransform(d3.zoomIdentity.translate(tx, ty).scale(t.k), true, 450);
    }
  }

  zoomToBounds(bounds, animate = true, fillRatio = 0.84, maxScale = 14) {
    const [[x0, y0], [x1, y1]] = bounds;
    const dx = Math.max(1, x1 - x0);
    const dy = Math.max(1, y1 - y0);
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

  // Quiz Visual States
  resetAllStates() {
    this.solvedIds.clear();
    this.revealedIds.clear();
    this.clearBeacon();
    this.polySelection
      .classed('state-try1', false)
      .classed('state-try2', false)
      .classed('state-try3', false)
      .classed('state-fail', false)
      .classed('state-target', false)
      .classed('state-flash-target', false)
      .classed('state-wrong-flash', false);
    this.refreshOpcineLabels();
  }

  setFeatureState(featureId, stateClass) {
    const sel = this.gPolys.select(`path[data-id="${featureId}"]`);
    sel
      .classed('state-try1', false)
      .classed('state-try2', false)
      .classed('state-try3', false)
      .classed('state-fail', false)
      .classed('state-target', false)
      .classed('state-flash-target', false);

    if (stateClass) {
      sel.classed(stateClass, true);
    }

    if (stateClass === 'state-try1' || stateClass === 'state-try2' || stateClass === 'state-try3') {
      this.solvedIds.add(featureId);
    } else if (stateClass === 'state-fail') {
      this.solvedIds.add(featureId);
      this.revealedIds.add(featureId);
    }
    this.refreshOpcineLabels();
  }

  revealLabel(featureId) {
    this.revealedIds.add(featureId);
    this.refreshOpcineLabels();
  }

  flashWrong(featureId) {
    const sel = this.gPolys.select(`path[data-id="${featureId}"]`);
    sel.classed('state-wrong-flash', true);
    setTimeout(() => sel.classed('state-wrong-flash', false), 420);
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

    const r = Math.max(4, 22 / this.currentK);
    const sw = Math.max(0.4, 2.6 / this.currentK);
    this.gBeacon
      .append('circle')
      .attr('class', `target-beacon ${this.beaconColor}`)
      .attr('cx', center[0])
      .attr('cy', center[1])
      .attr('r', r)
      .style('stroke-width', `${sw}px`);
  }
}
