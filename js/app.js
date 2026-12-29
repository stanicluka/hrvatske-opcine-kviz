// Main Application Controller for Hrvatska (428 općina, 128 gradova) & Zagreb ulice (Top 1000)

import { CroatiaMap } from './map.js';
import { CroatiaGlMap } from './croatiaGlMap.js';
import { ZagrebMap } from './zagrebMap.js';
import { CarMetaApp } from './carMeta.js';
import { QuizEngine } from './quiz.js';
import {
  clearAllProgress,
  formatTime,
  loadProgress,
  loadSettings,
  saveRunResult,
  saveSettings,
} from './storage.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  settings: loadSettings(),
  progress: loadProgress(),
  world: 'croatia', // 'croatia' | 'zagreb'
  dataset: 'opcine', // 'opcine' | 'gradovi' | 'all-jls'
  hrMapStyle: 'classic', // 'classic' | 'detailed' | 'satellite'
  zgMapStyle: 'detailed', // 'detailed' | 'satellite'
  zagrebTier: 150, // 50 | 150 | 500 | 1000
  mode: 'pinpoint', // 'pinpoint' | 'type-target' | 'type-free' | 'learn'
  scope: 'all', // 'all' | countyId (1..21) | districtId (1..17)
  allCounties: [],
  counties: [], // active region list (counties for HR, 17 districts for ZG)
  orderedCounties: [],
  zagrebDistricts: [],
  hrGlLoaded: false,
  zagrebLoaded: false,
  lastResult: null,
  toastTimer: null,
};

const DATASET_META = {
  opcine: {
    total: 428,
    pluralGen: 'općina',
    singularAcc: 'općinu',
    contextLbl: 'Grad (orijentir)',
    activeLbl: 'Općina (kviz)',
    countiesCountLabel: '20 županija',
  },
  gradovi: {
    total: 128,
    pluralGen: 'gradova',
    singularAcc: 'grad',
    contextLbl: 'Općina (orijentir)',
    activeLbl: 'Grad (kviz)',
    countiesCountLabel: '21 županija (s Gradom Zagrebom)',
  },
  'all-jls': {
    total: 556,
    pluralGen: 'općina i gradova',
    singularAcc: 'općinu ili grad',
    contextLbl: '',
    activeLbl: 'Općina i grad (kviz)',
    countiesCountLabel: '21 županija',
  },
  zagreb: {
    total: 150,
    pluralGen: 'ulica',
    singularAcc: 'ulicu',
    contextLbl: 'Sava / tramvaj / parkovi',
    activeLbl: 'Aktivna ulica (kviz)',
    countiesCountLabel: '17 gradskih četvrti',
  },
};

let hrMap = null;
let hrGlMap = null;
let zgMap = null;
let carMetaApp = null;
let activeMap = null;
let quiz = null;

function isZagreb() {
  return state.world === 'zagreb';
}

function getActiveCroatiaMap() {
  return state.hrMapStyle === 'classic' ? hrMap : hrGlMap;
}

function dsMeta() {
  if (isZagreb()) {
    return { ...DATASET_META.zagreb, total: state.zagrebTier };
  }
  return DATASET_META[state.dataset] || DATASET_META.opcine;
}

function getRegionItemCount(region) {
  if (isZagreb()) {
    return region.streets.filter((f) => f.properties.rank <= state.zagrebTier).length;
  }
  if (state.dataset === 'opcine') return region.opcineCount;
  if (state.dataset === 'gradovi') return region.gradoviCount;
  return region.opcineCount + region.gradoviCount;
}

function getRegionFeatures(region) {
  if (isZagreb()) {
    return region.streets.filter((f) => f.properties.rank <= state.zagrebTier);
  }
  if (state.dataset === 'opcine') return region.opcine;
  if (state.dataset === 'gradovi') return region.gradovi;
  return [...region.opcine, ...region.gradovi];
}

function getRegionsForCurrentView() {
  if (isZagreb()) {
    return state.zagrebDistricts;
  }
  return state.allCounties.filter((c) => getRegionItemCount(c) > 0);
}

async function bootstrap() {
  applyTheme(state.settings.theme);
  syncSettingsControls();

  const mapCallbacks = {
    onFeatureClick: (feature) => quiz.handleMapClick(feature),
    onFeatureHover: (feature, event) => handleHoverTooltip(feature, event),
    onFeatureLeave: () => hideTooltip(),
    getTargetId: () => quiz?.currentTarget?.properties?.id || null,
  };

  hrMap = new CroatiaMap('#map-svg', '#map-viewport', mapCallbacks);
  hrGlMap = new CroatiaGlMap('#map-croatia-gl', '#map-viewport', mapCallbacks);
  zgMap = new ZagrebMap('#map-zagreb', '#map-viewport', mapCallbacks);
  carMetaApp = new CarMetaApp('#carmeta-workspace', {
    isSoundEnabled: () => !!state.settings.sound,
  });
  activeMap = hrMap;

  quiz = new QuizEngine(hrMap, {
    onTick: (timeText) => {
      $('#stat-timer').textContent = timeText;
    },
    onToast: (msg, kind, ms) => showToast(msg, kind, ms),
    onTypingError: () => {
      const inp = $('#typing-input');
      inp.classList.remove('flash-err');
      void inp.offsetWidth;
      inp.classList.add('flash-err');
      setTimeout(() => inp.classList.remove('flash-err'), 320);
    },
    onUpdateUI: (snap) => renderHudAndDrawer(snap),
    onComplete: (res) => handleQuizComplete(res),
  });

  try {
    const info = await hrMap.init('data/croatia_jls.topo.json');
    state.allCounties = info.allCounties;
    state.dataset = state.settings.dataset || 'opcine';
    state.hrMapStyle = state.settings.hrMapStyle || 'classic';
    state.zgMapStyle = state.settings.zgMapStyle || 'detailed';
    state.zagrebTier = state.settings.zagrebTier || 150;
    hrMap.setDataset(state.dataset);

    bindEvents();

    // Check URL hash (#zagreb / #carmeta) or default to Croatia
    if (window.location.hash === '#zagreb') {
      await selectWorld('zagreb', false);
    } else if (window.location.hash === '#carmeta') {
      await selectWorld('carmeta', false);
    } else {
      state.world = 'croatia';
      state.counties = getRegionsForCurrentView();
      if (state.hrMapStyle !== 'classic') {
        await activateCroatiaMapStyle(state.hrMapStyle, false);
      } else {
        syncWorldAndDatasetUI();
        applyMapSettings();
        sortAndRenderCounties();
        updateMasterySummary();
        $('#map-loading').classList.add('hidden');
        selectScope('all', false);
      }
    }
  } catch (err) {
    $('#map-loading').innerHTML = `<div style="color:#fecaca">Greška pri učitavanju karte: ${err.message}</div>`;
    console.error(err);
  }
}

async function selectWorld(world, updateHash = true) {
  state.world = world;
  state.settings.world = world;
  saveSettings(state.settings);

  if (updateHash) {
    const targetHash = world === 'zagreb' ? '#zagreb' : world === 'carmeta' ? '#carmeta' : '';
    if (window.location.hash !== targetHash) {
      history.replaceState(null, '', targetHash || window.location.pathname);
    }
  }

  const isCarMeta = world === 'carmeta';
  $('#main-workspace').classList.toggle('hidden', isCarMeta);
  $('#carmeta-workspace').classList.toggle('hidden', !isCarMeta);
  $('.mode-switcher').classList.toggle('hidden', isCarMeta);

  if (isCarMeta) {
    quiz.stopTimer();
    $('#map-loading').classList.add('hidden');
    $$('.world-btn').forEach((btn) => {
      const active = btn.dataset.world === 'carmeta';
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#brand-title').textContent = 'Croatia — Car Meta';
    $('#brand-sub').textContent = 'Gen 4 · 6 boja auta · 10 sezonskih klastera';
    await carMetaApp.init(hrMap, 'data/croatia_carmeta.json');
    return;
  }

  // Toggle map viewports
  const useHrClassic = world === 'croatia' && state.hrMapStyle === 'classic';
  const useHrGl = world === 'croatia' && state.hrMapStyle !== 'classic';
  $('#map-svg').classList.toggle('hidden', !useHrClassic);
  $('#map-croatia-gl').classList.toggle('hidden', !useHrGl);
  $('#map-zagreb').classList.toggle('hidden', world !== 'zagreb');
  $('#map-viewport').classList.toggle('zagreb-mode', world === 'zagreb' || useHrGl);

  if (world === 'zagreb') {
    if (!state.zagrebLoaded) {
      $('#map-loading').classList.remove('hidden');
      $('#map-loading div:last-child').textContent = 'Učitavanje detaljne karte Zagreba (zgrade, ulice i 17 četvrti)...';
      const zgInfo = await zgMap.init('data/zagreb_streets.json', state.settings.theme, state.zgMapStyle);
      state.zagrebDistricts = zgInfo.districts;
      state.zagrebLoaded = true;
      $('#map-loading').classList.add('hidden');
    } else {
      zgMap.setTheme(state.settings.theme);
      zgMap.setMapStyle(state.zgMapStyle);
      zgMap.resize();
    }
    activeMap = zgMap;
  } else {
    if (useHrGl) {
      if (!state.hrGlLoaded) {
        $('#map-loading').classList.remove('hidden');
        $('#map-loading div:last-child').textContent = 'Učitavanje detaljne karte Hrvatske...';
        await hrGlMap.init(hrMap, state.hrMapStyle, state.settings.theme);
        state.hrGlLoaded = true;
      } else {
        hrGlMap.setTheme(state.settings.theme);
        hrGlMap.setMapStyle(state.hrMapStyle);
        hrGlMap.resize();
      }
      hrGlMap.setDataset(state.dataset);
      activeMap = hrGlMap;
    } else {
      activeMap = hrMap;
    }
    $('#map-loading').classList.add('hidden');
  }

  quiz.setMap(activeMap);
  state.scope = 'all';
  state.counties = getRegionsForCurrentView();

  syncWorldAndDatasetUI();
  applyMapSettings();
  sortAndRenderCounties();
  updateMasterySummary();
  selectScope('all', false);
}

/**
 * Seamlessly switch between Classic / Detailed / Satellite map styles
 * while preserving the active quiz progress, colors, and target!
 */
async function selectMapStyle(style) {
  if (isZagreb()) {
    if (style === 'classic' || state.zgMapStyle === style) return;
    state.zgMapStyle = style;
    state.settings.zgMapStyle = style;
    saveSettings(state.settings);
    syncMapStylePills();
    zgMap.setMapStyle(style);
    return;
  }

  if (state.hrMapStyle === style) return;
  await activateCroatiaMapStyle(style, true);
}

async function activateCroatiaMapStyle(style, preserveQuiz = true) {
  const prevSnap = preserveQuiz && quiz ? quiz.getSnapshot() : null;
  const prevBeaconId = activeMap?.beaconFeatureId || null;
  const prevBeaconColor = activeMap?.beaconColor || 'red';

  state.hrMapStyle = style;
  state.settings.hrMapStyle = style;
  saveSettings(state.settings);

  const useClassic = style === 'classic';
  $('#map-svg').classList.toggle('hidden', !useClassic);
  $('#map-croatia-gl').classList.toggle('hidden', useClassic);
  $('#map-viewport').classList.toggle('zagreb-mode', !useClassic);

  if (!useClassic) {
    if (!state.hrGlLoaded) {
      $('#map-loading').classList.remove('hidden');
      $('#map-loading div:last-child').textContent =
        style === 'satellite'
          ? 'Učitavanje satelitske karte Hrvatske...'
          : 'Učitavanje detaljne karte Hrvatske (bez naziva)...';
      await hrGlMap.init(hrMap, style, state.settings.theme);
      state.hrGlLoaded = true;
      $('#map-loading').classList.add('hidden');
    } else {
      hrGlMap.setTheme(state.settings.theme);
      hrGlMap.setMapStyle(style);
      hrGlMap.resize();
    }
    hrGlMap.setDataset(state.dataset);
    activeMap = hrGlMap;
  } else {
    hrMap.setDataset(state.dataset);
    activeMap = hrMap;
    $('#map-loading').classList.add('hidden');
  }

  quiz.setMap(activeMap);
  syncWorldAndDatasetUI();
  applyMapSettings();
  activeMap.setScope(state.scope, false);

  if (preserveQuiz && prevSnap && prevSnap.mode !== 'learn') {
    // Replay current quiz visual states onto the newly activated map without restarting timer!
    activeMap.resetAllStates();
    for (const [id, entry] of prevSnap.solvedMap) {
      activeMap.setFeatureState(id, entry.state);
    }
    if (prevSnap.currentTarget && prevSnap.mode === 'type-target') {
      activeMap.setFeatureState(prevSnap.currentTarget.properties.id, 'state-target');
    }
    if (prevBeaconId) {
      if (prevSnap.mode === 'pinpoint') {
        activeMap.setFeatureState(prevBeaconId, 'state-flash-target');
      }
      activeMap.setBeacon(prevBeaconId, prevBeaconColor);
    }
  } else if (!preserveQuiz) {
    sortAndRenderCounties();
    updateMasterySummary();
    selectScope('all', false);
  }
}

function syncMapStylePills() {
  const zg = isZagreb();
  const curStyle = zg ? state.zgMapStyle : state.hrMapStyle;
  $$('#map-style-switcher .style-pill').forEach((btn) => {
    const s = btn.dataset.mapStyle;
    if (s === 'classic') {
      btn.classList.toggle('hidden', zg);
    }
    btn.classList.toggle('active', s === curStyle);
  });
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const isDark = theme === 'dark';
  $('#ico-theme-moon').style.display = isDark ? 'none' : 'block';
  $('#ico-theme-sun').style.display = isDark ? 'block' : 'none';
}

function syncSettingsControls() {
  const s = state.settings;
  $('#opt-county-borders').checked = s.countyBorders;
  $('#opt-muni-borders').checked = s.muniBorders;
  $('#opt-city-landmarks').checked = s.cityLandmarks;
  $('#opt-county-labels').checked = s.countyLabels;
  $('#opt-strict-diacritics').checked = s.strictDiacritics;
  $('#opt-auto-zoom-target').checked = s.autoZoomTarget;
  $('#opt-sound').checked = s.sound;
  $('#county-sort').value = s.countySort;
  $('#btn-pin-labels').classList.toggle('active', !!s.showSolvedLabels);
}

function applyMapSettings() {
  const s = state.settings;
  const isLearn = state.mode === 'learn';
  activeMap.setLayerOptions({
    countyBorders: s.countyBorders,
    muniBorders: s.muniBorders,
    cityLandmarks: isLearn ? $('#chk-learn-cities').checked : isZagreb() ? true : s.cityLandmarks,
    countyLabels: s.countyLabels,
    showAllOpcineLabels: isLearn ? $('#chk-learn-labels').checked : false,
    showSolvedLabels: !!s.showSolvedLabels,
    learnMode: isLearn,
  });
}

function getOrderedCounties() {
  const list = [...state.counties];
  const sort = state.settings.countySort;
  if (sort === 'easiest') {
    list.sort((a, b) => getRegionItemCount(a) - getRegionItemCount(b) || a.id - b.id);
  } else if (sort === 'hardest') {
    list.sort((a, b) => getRegionItemCount(b) - getRegionItemCount(a) || a.id - b.id);
  } else if (sort === 'alpha') {
    list.sort((a, b) => a.name.localeCompare(b.name, 'hr'));
  } else {
    list.sort((a, b) => a.id - b.id);
  }
  return list;
}

function getScopeKey(scope) {
  if (isZagreb()) {
    const base = scope === 'all' ? 'all' : `dist_${scope}`;
    return `zagreb_t${state.zagrebTier}:${base}`;
  }
  const base = scope === 'all' ? 'all' : `county_${scope}`;
  // Preserve original unprefixed keys for opcine so existing user progress is kept
  return state.dataset === 'opcine' ? base : `${state.dataset}:${base}`;
}

function syncWorldAndDatasetUI() {
  const zg = isZagreb();
  const meta = dsMeta();

  $$('.world-btn').forEach((btn) => {
    const active = btn.dataset.world === state.world;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  $('#hr-dataset-switcher').classList.toggle('hidden', zg);
  $('#zg-tier-switcher').classList.toggle('hidden', !zg);

  if (zg) {
    $$('.tier-btn').forEach((btn) => {
      const active = Number(btn.dataset.tier) === state.zagrebTier;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#brand-title').textContent = 'Zagreb — Ulica Guesser';
    $('#brand-sub').textContent = `Top ${state.zagrebTier} ulica · 17 gradskih četvrti`;
    $('#scope-all-title').textContent = '🏙️ Cijeli Zagreb';
    $('#scope-all-count').textContent = `Top ${state.zagrebTier} ulica`;
    $('#county-section-title').textContent = 'Uči po četvrtima redom';
    $('#legend-border-lbl').textContent = 'Granica četvrti';
    $('#btn-zoom-croatia').textContent = '🏙️';
    $('#btn-zoom-croatia').title = 'Prikaži cijeli Zagreb';
    $('#learn-info-text').textContent =
      'Klikni ili prijeđi mišem preko ulice za rang, četvrt i duljinu. Klikni bilo koju četvrt lijevo za zumiranje.';
    $('#lbl-learn-primary').textContent = 'Imena ulica';
    $('#lbl-learn-secondary').textContent = 'Tramvaj mreža';
  } else {
    $$('.ds-btn').forEach((btn) => {
      const active = btn.dataset.dataset === state.dataset;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    $('#brand-title').textContent = 'Hrvatska — Kviz karte';
    $('#brand-sub').textContent = '428 općina · 128 gradova · 21 županija';
    $('#scope-all-title').textContent = '🇭🇷 Cijela Hrvatska';
    $('#scope-all-count').textContent = `${meta.total} ${meta.pluralGen}`;
    $('#county-section-title').textContent = 'Uči po županijama redom';
    $('#legend-border-lbl').textContent = 'Granica županije';
    $('#btn-zoom-croatia').textContent = '🇭🇷';
    $('#btn-zoom-croatia').title = 'Prikaži cijelu Hrvatsku';
    $('#learn-info-text').textContent =
      'Klikni ili prijeđi mišem preko općine/grada za detalje. Klikni bilo koju županiju lijevo za zumiranje.';
    $('#lbl-learn-primary').textContent = 'Imena općina';
    $('#lbl-learn-secondary').textContent = 'Imena gradova';
  }

  $('#legend-active-lbl').textContent = meta.activeLbl;
  if (meta.contextLbl) {
    $('#legend-context-wrap').classList.remove('hidden');
    $('#legend-context-lbl').textContent = meta.contextLbl;
  } else {
    $('#legend-context-wrap').classList.add('hidden');
  }

  const sortOfficialOpt = $('#county-sort option[value="official"]');
  if (sortOfficialOpt) {
    sortOfficialOpt.textContent = `Redom (1–${state.counties.length})`;
  }
  syncMapStylePills();
}

function selectDataset(dataset) {
  if (isZagreb() || state.dataset === dataset) return;
  state.dataset = dataset;
  state.settings.dataset = dataset;
  saveSettings(state.settings);

  state.counties = getRegionsForCurrentView();
  hrMap.setDataset(dataset);
  if (state.hrGlLoaded) hrGlMap.setDataset(dataset);
  syncWorldAndDatasetUI();

  if (state.scope !== 'all' && !state.counties.some((c) => c.id === state.scope)) {
    state.scope = 'all';
    getActiveCroatiaMap().setScope('all', true);
  }

  sortAndRenderCounties();
  updateMasterySummary();
  updateScopeHeader();
  startCurrentQuiz();
}

function selectZagrebTier(tier) {
  if (!isZagreb() || state.zagrebTier === tier) return;
  state.zagrebTier = tier;
  state.settings.zagrebTier = tier;
  saveSettings(state.settings);

  // If currently focused on a district that has 0 streets in the lower tier, bounce back to 'all'
  if (state.scope !== 'all') {
    const dist = state.zagrebDistricts.find((d) => d.id === state.scope);
    if (!dist || getRegionItemCount(dist) === 0) {
      state.scope = 'all';
    }
  }

  syncWorldAndDatasetUI();
  zgMap.setScopeAndTier(state.scope, state.zagrebTier, true);
  sortAndRenderCounties();
  updateMasterySummary();
  updateScopeHeader();
  startCurrentQuiz();
}

function getBestTypingScore(scopeProgress) {
  if (!scopeProgress) return null;
  const t1 = scopeProgress['type-target']?.bestScore ?? -1;
  const t2 = scopeProgress['type-free']?.bestScore ?? -1;
  const best = Math.max(t1, t2);
  return best >= 0 ? best : null;
}

function isRegionMastered(regionId) {
  const sp = state.progress[getScopeKey(regionId)];
  if (!sp) return false;
  const pin = sp.pinpoint?.bestScore ?? 0;
  const typ = getBestTypingScore(sp) ?? 0;
  return pin >= 90 || typ >= 90;
}

function sortAndRenderCounties() {
  state.orderedCounties = getOrderedCounties();
  const container = $('#county-list');
  container.innerHTML = '';

  state.orderedCounties.forEach((c, idx) => {
    const sp = state.progress[getScopeKey(c.id)] || {};
    const pinScore = sp.pinpoint?.bestScore;
    const typScore = getBestTypingScore(sp);
    const cnt = getRegionItemCount(c);
    const mastered = cnt > 0 && isRegionMastered(c.id);

    const btn = document.createElement('button');
    btn.className = `county-item${state.scope === c.id ? ' active' : ''}${mastered ? ' mastered' : ''}`;
    btn.dataset.countyId = c.id;
    btn.setAttribute('role', 'listitem');

    const pinClass = pinScore >= 90 ? 'good' : pinScore >= 60 ? 'mid' : '';
    const typClass = typScore >= 90 ? 'good' : typScore >= 60 ? 'mid' : '';

    btn.innerHTML = `
      <span class="county-num">${mastered ? '✓' : idx + 1}</span>
      <div class="county-meta">
        <div class="county-name" title="${c.name}">${c.shortName}</div>
        <div class="county-scores">
          <span class="score-chip ${pinClass}" title="Najbolji Pinpoint rezultat">📍 ${pinScore != null ? pinScore + '%' : '—'}</span>
          <span class="score-chip ${typClass}" title="Najbolji Typing rezultat">⌨️ ${typScore != null ? typScore + '%' : '—'}</span>
        </div>
      </div>
      <span class="county-count-pill">${cnt}</span>
    `;

    btn.addEventListener('click', () => {
      if (isZagreb() && cnt === 0) {
        // Automatically bump to the lowest tier that contains streets for this district
        for (const t of [150, 500, 1000]) {
          if (c.streets.some((f) => f.properties.rank <= t)) {
            state.zagrebTier = t;
            state.settings.zagrebTier = t;
            saveSettings(state.settings);
            syncWorldAndDatasetUI();
            showToast(`Prebačeno na Top ${t} za četvrt ${c.name}`, 'info', 2200);
            break;
          }
        }
      }
      selectScope(c.id, true);
    });

    container.appendChild(btn);
  });

  // Update "All" button summary
  const meta = dsMeta();
  const allProg = state.progress[getScopeKey('all')] || {};
  const allPin = allProg.pinpoint?.bestScore;
  const allTyp = getBestTypingScore(allProg);
  $('#scope-all-scores').textContent =
    allPin != null || allTyp != null
      ? `📍 ${allPin != null ? allPin + '%' : '—'}  ·  ⌨️ ${allTyp != null ? allTyp + '%' : '—'}`
      : isZagreb()
      ? `Najvažnijih ${state.zagrebTier} ulica u Zagrebu`
      : `Sve županije odjednom (${meta.total} ${meta.pluralGen})`;
  $('#btn-scope-all').classList.toggle('active', state.scope === 'all');
}

function updateMasterySummary() {
  const meta = dsMeta();
  const regionsWithItems = state.counties.filter((c) => getRegionItemCount(c) > 0);
  let masteredRegions = 0;
  let masteredItems = 0;
  for (const c of regionsWithItems) {
    if (isRegionMastered(c.id)) {
      masteredRegions++;
      masteredItems += getRegionItemCount(c);
    }
  }
  const regionWord = isZagreb() ? 'četvrti' : 'županija';
  const denom = isZagreb() ? regionsWithItems.length || 17 : meta.total;
  const pct = isZagreb()
    ? Math.round((masteredRegions / Math.max(1, regionsWithItems.length)) * 100)
    : Math.round((masteredItems / Math.max(1, denom)) * 100);

  $('#overall-mastery-text').textContent = `${masteredRegions} / ${regionsWithItems.length} ${regionWord}`;
  $('#overall-mastery-bar').style.width = `${pct}%`;
  $('#overall-opcine-text').textContent = isZagreb()
    ? `Razina Top ${state.zagrebTier} · savladano ≥90% po četvrti`
    : `${masteredItems} / ${meta.total} ${meta.pluralGen} savladano (≥90%)`;
}

function getActiveFeatures() {
  if (isZagreb()) {
    return zgMap.getStreetsForScopeAndTier(state.scope, state.zagrebTier);
  }
  if (state.scope === 'all') {
    if (state.dataset === 'opcine') return hrMap.opcineFeatures;
    if (state.dataset === 'gradovi') return hrMap.gradoviFeatures;
    return hrMap.jlsFeatures;
  }
  const county = state.counties.find((c) => c.id === state.scope);
  return county ? getRegionFeatures(county) : [];
}

function selectScope(scope, animate = true) {
  state.scope = scope;
  if (isZagreb()) {
    zgMap.setScopeAndTier(scope, state.zagrebTier, animate);
  } else {
    getActiveCroatiaMap().setScope(scope, animate);
  }
  sortAndRenderCounties();
  updateMasterySummary();
  updateScopeHeader();
  startCurrentQuiz();

  if (scope !== 'all') {
    const activeEl = $(`.county-item[data-county-id="${scope}"]`);
    activeEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function selectMode(mode) {
  state.mode = mode;
  $$('.mode-tab').forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  applyMapSettings();
  startCurrentQuiz();
}

function startCurrentQuiz(customFeatures = null) {
  const features = customFeatures || getActiveFeatures();
  const isRetry = Boolean(customFeatures);
  $('#result-modal').classList.add('hidden');
  $('#typing-hint-badge').classList.add('hidden');
  $('#typing-input').value = '';

  configureModeBars();
  applyMapSettings();

  quiz.start({
    mode: state.mode,
    dataset: isZagreb() ? 'zagreb' : state.dataset,
    scope: state.scope,
    features,
    settings: state.settings,
    customRetry: isRetry,
  });

  if (state.mode === 'type-target' || state.mode === 'type-free') {
    setTimeout(() => $('#typing-input').focus(), 60);
  }
}

function configureModeBars() {
  const m = state.mode;
  $('#typing-bar').classList.toggle('hidden', m !== 'type-target' && m !== 'type-free');
  $('#learn-bar').classList.toggle('hidden', m !== 'learn');
  $('#pinpoint-helpers').classList.toggle('hidden', m !== 'pinpoint');
  $('#hud-prompt-box').classList.toggle('hidden', m === 'learn');

  $('#btn-type-hint').classList.toggle('hidden', m !== 'type-target');
  $('#btn-type-skip').classList.toggle('hidden', m !== 'type-target');
  $('#btn-type-giveup').classList.toggle('hidden', m !== 'type-free');
  $('#btn-toggle-checklist').classList.toggle('hidden', m !== 'type-free');

  if (m !== 'type-free') {
    $('#checklist-drawer').classList.add('hidden');
  }

  const inp = $('#typing-input');
  const meta = dsMeta();
  if (m === 'type-target') {
    inp.placeholder = isZagreb()
      ? 'Upiši naziv plavo označene ulice (npr. Vukovarska, Ilica, Tkalčićeva)...'
      : `Upiši naziv plavo označenog (${meta.singularAcc})...`;
  } else if (m === 'type-free') {
    if (isZagreb()) {
      inp.placeholder =
        state.scope === 'all'
          ? `Upiši bilo koju ulicu iz Top ${state.zagrebTier} (npr. Ilica, Savska, Vukovarska)...`
          : 'Upiši ulice u ovoj gradskoj četvrti...';
    } else if (state.dataset === 'opcine') {
      inp.placeholder =
        state.scope === 'all'
          ? 'Upiši bilo koju od 428 hrvatskih općina...'
          : 'Upiši bilo koju općinu u ovoj županiji...';
    } else if (state.dataset === 'gradovi') {
      inp.placeholder =
        state.scope === 'all'
          ? 'Upiši bilo koji od 128 hrvatskih gradova...'
          : 'Upiši bilo koji grad u ovoj županiji...';
    } else {
      inp.placeholder =
        state.scope === 'all'
          ? 'Upiši bilo koju od 556 općina i gradova...'
          : 'Upiši bilo koju općinu ili grad u ovoj županiji...';
    }
  }
}

function updateScopeHeader() {
  const meta = dsMeta();
  const idx = state.orderedCounties.findIndex((c) => c.id === state.scope);
  if (state.scope === 'all') {
    $('#hud-scope-title').textContent = isZagreb() ? 'Grad Zagreb' : 'Cijela Hrvatska';
    $('#hud-scope-sub').textContent = isZagreb()
      ? `Top ${state.zagrebTier} najvažnijih ulica · 17 gradskih četvrti`
      : `${meta.total} ${meta.pluralGen} · ${meta.countiesCountLabel}`;
    $('#btn-prev-county').disabled = true;
    $('#btn-next-county').disabled = false;
    $('#btn-next-county').title = isZagreb()
      ? `Kreni od 1. četvrti (${state.orderedCounties[0]?.shortName || ''})`
      : `Kreni od 1. županije (${state.orderedCounties[0]?.shortName || ''})`;
  } else {
    const c = state.orderedCounties[idx];
    const cnt = getRegionItemCount(c);
    let subDetail = '';
    if (isZagreb()) {
      subDetail = `${cnt} ulica iz Top ${state.zagrebTier}`;
    } else if (state.dataset === 'opcine') {
      subDetail = `${c.opcineCount} općina (${c.gradoviCount} gradova kao orijentir)`;
    } else if (state.dataset === 'gradovi') {
      subDetail = `${c.gradoviCount} gradova${c.opcineCount ? ` (${c.opcineCount} općina kao orijentir)` : ''}`;
    } else {
      subDetail = `${cnt} JLS (${c.opcineCount} općina + ${c.gradoviCount} gradova)`;
    }
    const unitLabel = isZagreb() ? 'Četvrt' : 'Županija';
    $('#hud-scope-title').textContent = c.name;
    $('#hud-scope-sub').textContent = `${unitLabel} ${idx + 1} / ${state.orderedCounties.length} · ${subDetail}`;
    $('#btn-prev-county').disabled = idx <= 0;
    $('#btn-next-county').disabled = idx >= state.orderedCounties.length - 1;
    $('#btn-prev-county').title = idx > 0 ? `Prethodna: ${state.orderedCounties[idx - 1].shortName}` : '';
    $('#btn-next-county').title =
      idx < state.orderedCounties.length - 1 ? `Sljedeća: ${state.orderedCounties[idx + 1].shortName}` : '';
  }
}

function stepCounty(delta) {
  if (state.scope === 'all') {
    if (delta > 0 && state.orderedCounties.length > 0) {
      const firstValid = state.orderedCounties.find((c) => getRegionItemCount(c) > 0) || state.orderedCounties[0];
      selectScope(firstValid.id, true);
    }
    return;
  }
  const idx = state.orderedCounties.findIndex((c) => c.id === state.scope);
  let nextIdx = idx + delta;
  // In Zagreb mode, skip empty districts in the current tier
  while (
    isZagreb() &&
    nextIdx >= 0 &&
    nextIdx < state.orderedCounties.length &&
    getRegionItemCount(state.orderedCounties[nextIdx]) === 0
  ) {
    nextIdx += delta;
  }
  if (nextIdx >= 0 && nextIdx < state.orderedCounties.length) {
    selectScope(state.orderedCounties[nextIdx].id, true);
  }
}

function renderHudAndDrawer(snap) {
  const meta = dsMeta();
  $('#stat-progress').textContent = `${snap.solved} / ${snap.total}`;
  $('#stat-score').textContent = `${snap.scorePct}%`;
  $('#stat-score').previousElementSibling.textContent =
    snap.mode === 'type-free' ? 'Dovršeno' : 'Točnost';
  $('#stat-timer').textContent = snap.timeText;

  if (snap.mode === 'pinpoint') {
    $('#prompt-label').textContent = snap.isCustomRetry ? 'Ponovi:' : `Pronađi ${meta.singularAcc}:`;
    $('#prompt-target').textContent = snap.finished ? 'Završeno!' : snap.promptText || '—';
  } else if (snap.mode === 'type-target') {
    $('#prompt-label').textContent = `Upiši ${meta.singularAcc}:`;
    const regionInfo =
      snap.currentTarget && state.scope === 'all'
        ? `(${snap.currentTarget.properties.countyShort})`
        : 'Pogledaj plavo na karti';
    $('#prompt-target').textContent = snap.finished ? 'Završeno!' : regionInfo;
  } else if (snap.mode === 'type-free') {
    $('#prompt-label').textContent = 'Slobodni upis:';
    const rem = snap.total - snap.solved;
    $('#prompt-target').textContent = snap.finished ? 'Završeno!' : `Ostalo još ${rem}`;
    renderChecklist(snap);
  }
}

function renderChecklist(snap) {
  const list = $('#checklist-items');
  const hdrTitle = $('#checklist-drawer .checklist-header strong');
  if (hdrTitle) {
    hdrTitle.textContent = isZagreb()
      ? 'Popis ulica'
      : state.dataset === 'opcine'
      ? 'Popis općina'
      : state.dataset === 'gradovi'
      ? 'Popis gradova'
      : 'Popis općina i gradova';
  }
  $('#checklist-counter').textContent = `${snap.solved} / ${snap.total}`;

  // For Zagreb sort by rank (#1, #2...), for Croatia sort alphabetically
  const sorted = [...snap.allTargets].sort((a, b) =>
    isZagreb()
      ? a.properties.rank - b.properties.rank
      : a.properties.name.localeCompare(b.properties.name, 'hr')
  );

  list.innerHTML = '';
  for (const f of sorted) {
    const p = f.properties;
    const entry = snap.solvedMap.get(p.id);
    const row = document.createElement('div');
    const prefix = isZagreb() ? `#${p.rank} ` : '';
    const suffix =
      !isZagreb() && snap.duplicateNames?.has(p.name)
        ? state.dataset === 'all-jls'
          ? ` (${p.type === 'grad' ? 'Grad' : 'Općina'}, ${p.countyShort})`
          : ` (${p.countyShort})`
        : '';
    if (entry && entry.state !== 'state-fail') {
      row.className = 'chk-row solved';
      row.innerHTML = `<span>✓ ${prefix}${p.name}${suffix}</span>`;
    } else if (entry && entry.state === 'state-fail') {
      row.className = 'chk-row missed';
      row.innerHTML = `<span>✕ ${prefix}${p.name}${suffix}</span>`;
    } else {
      row.className = 'chk-row pending';
      const hint = isZagreb()
        ? `#${p.rank} · ${p.countyShort}`
        : state.scope === 'all'
        ? p.countyShort
        : '••••••••';
      row.innerHTML = `<span>${hint}</span>`;
    }
    row.addEventListener('click', () => {
      if (entry) activeMap.zoomToFeature(p.id, true, isZagreb() ? 13 : 7);
    });
    list.appendChild(row);
  }
}

function handleQuizComplete(res) {
  state.lastResult = res;

  if (!res.isCustomRetry) {
    state.progress = saveRunResult(getScopeKey(res.scope), res.mode, res.scorePct, res.timeSec);
    sortAndRenderCounties();
    updateMasterySummary();
  }

  const meta = dsMeta();
  const scopeTitle =
    res.scope === 'all'
      ? isZagreb()
        ? `Grad Zagreb (Top ${state.zagrebTier} ulica)`
        : `Cijela Hrvatska (${meta.total} ${meta.pluralGen})`
      : state.counties.find((c) => c.id === res.scope)?.name || '';

  const modeLabel =
    res.mode === 'pinpoint'
      ? 'Pinpoint kviz'
      : res.mode === 'type-target'
      ? 'Typing (označeno na karti)'
      : 'Slobodni upis';

  $('#result-badge').textContent =
    res.scorePct === 100 ? '🏆' : res.scorePct >= 90 ? '🌟' : res.scorePct >= 70 ? '👏' : '🧭';
  $('#result-title').textContent = res.scorePct >= 90 ? 'Odličan rezultat!' : 'Kviz završen!';
  $('#result-subtitle').textContent = `${scopeTitle} · ${modeLabel}`;
  $('#res-score').textContent = `${res.scorePct}%`;
  $('#res-time').textContent = formatTime(res.timeSec);
  $('#res-first-try').textContent = `${res.firstTryCount} / ${res.total}`;

  const mWrap = $('#res-mistakes-wrap');
  const mList = $('#res-mistakes-list');
  const retryBtn = $('#btn-res-retry-mistakes');

  if (res.mistakes.length > 0) {
    mWrap.classList.remove('hidden');
    retryBtn.classList.remove('hidden');
    mList.innerHTML = res.mistakes
      .map((f) => `<span class="mistake-chip">${f.properties.name}</span>`)
      .join('');
  } else {
    mWrap.classList.add('hidden');
    retryBtn.classList.add('hidden');
  }

  const switchBtn = $('#btn-res-switch-mode');
  if (res.mode === 'pinpoint') {
    switchBtn.textContent = '🎯 Probaj Upiši označenu';
    switchBtn.dataset.targetMode = 'type-target';
  } else {
    switchBtn.textContent = '📍 Probaj Pinpoint';
    switchBtn.dataset.targetMode = 'pinpoint';
  }

  const nextBtn = $('#btn-res-next-county');
  if (res.scope === 'all') {
    nextBtn.textContent = isZagreb() ? 'Uči od 1. četvrti →' : 'Uči od 1. županije →';
    nextBtn.classList.remove('hidden');
  } else {
    const idx = state.orderedCounties.findIndex((c) => c.id === res.scope);
    let nextIdx = idx + 1;
    while (
      isZagreb() &&
      nextIdx < state.orderedCounties.length &&
      getRegionItemCount(state.orderedCounties[nextIdx]) === 0
    ) {
      nextIdx++;
    }
    if (idx >= 0 && nextIdx < state.orderedCounties.length) {
      const nextRegion = state.orderedCounties[nextIdx];
      nextBtn.textContent = `Sljedeća: ${nextRegion.shortName} →`;
      nextBtn.classList.remove('hidden');
    } else {
      nextBtn.textContent = isZagreb()
        ? `🏙️ Testiraj cijeli Zagreb (Top ${state.zagrebTier})`
        : `🇭🇷 Testiraj cijelu Hrvatsku (${meta.total})`;
      nextBtn.classList.remove('hidden');
    }
  }

  $('#result-modal').classList.remove('hidden');
}

function handleHoverTooltip(feature, event) {
  const p = feature.properties;
  const isLearn = state.mode === 'learn';
  const isSolved = quiz.solvedMap.has(p.id);
  const showCityHint =
    !isZagreb() && state.dataset === 'opcine' && p.type === 'grad' && state.settings.cityLandmarks;

  if (!isLearn && !isSolved && !showCityHint) {
    hideTooltip();
    return;
  }

  if (state.scope !== 'all' && !isLearn) {
    if (isZagreb()) {
      if (!p.districts.includes(state.scope)) {
        hideTooltip();
        return;
      }
    } else if (p.countyId !== state.scope) {
      hideTooltip();
      return;
    }
  }

  const tt = $('#map-tooltip');
  if (p.type === 'ulica') {
    const lenStr = p.len >= 1000 ? `${(p.len / 1000).toFixed(1)} km` : `${p.len} m`;
    const tramBadge = p.tram ? '<span class="tt-badge opc">🚋 Tramvaj</span>' : '';
    tt.innerHTML = `
      <div class="tt-title">${p.name}<span class="tt-badge grad">#${p.rank}</span>${tramBadge}</div>
      <div class="tt-county">${p.county}</div>
      <div class="tt-stats">
        <span>🛣️ ${p.hwLabel}</span>
        <span>📏 ${lenStr}</span>
      </div>
    `;
  } else {
    const badge =
      p.type === 'opcina'
        ? '<span class="tt-badge opc">Općina</span>'
        : '<span class="tt-badge grad">Grad</span>';
    tt.innerHTML = `
      <div class="tt-title">${p.name}${badge}</div>
      <div class="tt-county">${p.county}</div>
      <div class="tt-stats">
        <span>👥 ${p.pop.toLocaleString('hr-HR')}</span>
        <span>📐 ${p.area} km²</span>
      </div>
    `;
  }

  const rect = $('#map-viewport').getBoundingClientRect();
  const x = event.clientX - rect.left + 14;
  const y = event.clientY - rect.top - 12;
  tt.style.left = `${Math.min(rect.width - 245, Math.max(8, x))}px`;
  tt.style.top = `${Math.min(rect.height - 92, Math.max(8, y))}px`;
  tt.classList.remove('hidden');
}

function hideTooltip() {
  $('#map-tooltip').classList.add('hidden');
}

function showToast(message, kind = 'info', duration = 1800) {
  const el = $('#map-toast');
  clearTimeout(state.toastTimer);
  el.textContent = message;
  el.className = `map-toast ${kind}`;
  state.toastTimer = setTimeout(() => {
    el.classList.add('hidden');
  }, duration);
}

function bindEvents() {
  $('#btn-toggle-sidebar').addEventListener('click', () => {
    if (state.world === 'carmeta') {
      $('#cm-sidebar')?.classList.toggle('collapsed');
      return;
    }
    $('#sidebar').classList.toggle('collapsed');
    if (isZagreb()) setTimeout(() => zgMap.resize(), 250);
    else if (state.hrGlLoaded && state.hrMapStyle !== 'classic') setTimeout(() => hrGlMap.resize(), 250);
  });

  $('#btn-theme').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme(state.settings.theme);
    saveSettings(state.settings);
    if (state.zagrebLoaded) zgMap.setTheme(state.settings.theme);
    if (state.hrGlLoaded) hrGlMap.setTheme(state.settings.theme);
  });

  // Map style switcher (Klasična / Detaljna / Satelitska)
  $$('#map-style-switcher .style-pill').forEach((btn) => {
    btn.addEventListener('click', () => selectMapStyle(btn.dataset.mapStyle));
  });

  // World switcher (Hrvatska vs Zagreb ulice)
  $$('.world-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.world !== state.world) {
        selectWorld(btn.dataset.world, true);
      }
    });
  });

  // Croatia dataset switcher
  $$('.ds-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectDataset(btn.dataset.dataset));
  });

  // Zagreb tier switcher (Top 50 / 150 / 500 / 1000)
  $$('.tier-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectZagrebTier(Number(btn.dataset.tier)));
  });

  // Mode tabs
  $$('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => selectMode(btn.dataset.mode));
  });

  // Scope: All
  $('#btn-scope-all').addEventListener('click', () => selectScope('all', true));

  // Region sort order
  $('#county-sort').addEventListener('change', (e) => {
    state.settings.countySort = e.target.value;
    saveSettings(state.settings);
    sortAndRenderCounties();
    updateScopeHeader();
  });

  // Prev / Next region stepper
  $('#btn-prev-county').addEventListener('click', () => stepCounty(-1));
  $('#btn-next-county').addEventListener('click', () => stepCounty(1));

  // Restart quiz
  $('#btn-restart').addEventListener('click', () => startCurrentQuiz());

  // Map zoom buttons
  $('#btn-zoom-in').addEventListener('click', () => activeMap.zoomBy(1.6));
  $('#btn-zoom-out').addEventListener('click', () => activeMap.zoomBy(1 / 1.6));
  $('#btn-zoom-fit').addEventListener('click', () => activeMap.fitActiveScope(true));
  $('#btn-zoom-croatia').addEventListener('click', () => selectScope('all', true));

  // Pinpoint helpers
  $('#btn-pin-locate').addEventListener('click', () => quiz.usePinpointHint());
  $('#btn-pin-labels').addEventListener('click', () => {
    state.settings.showSolvedLabels = !state.settings.showSolvedLabels;
    saveSettings(state.settings);
    $('#btn-pin-labels').classList.toggle('active', state.settings.showSolvedLabels);
    applyMapSettings();
  });

  // Typing input
  const inp = $('#typing-input');
  inp.addEventListener('input', () => {
    const res = quiz.handleTypingInput(inp.value);
    if (res.clear) {
      inp.value = '';
      $('#typing-hint-badge').classList.add('hidden');
      inp.classList.add('flash-ok');
      setTimeout(() => inp.classList.remove('flash-ok'), 260);
    }
  });

  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const res = quiz.handleTypingSubmit(inp.value);
      if (res?.clear) {
        inp.value = '';
        $('#typing-hint-badge').classList.add('hidden');
      }
    }
  });

  $('#btn-type-hint').addEventListener('click', () => {
    const masked = quiz.useTypeHint();
    if (masked) {
      const badge = $('#typing-hint-badge');
      badge.textContent = masked;
      badge.classList.remove('hidden');
      inp.focus();
    }
  });

  $('#btn-type-skip').addEventListener('click', () => {
    quiz.skipTypeTarget();
    inp.value = '';
    $('#typing-hint-badge').classList.add('hidden');
    inp.focus();
  });

  $('#btn-type-giveup').addEventListener('click', () => {
    quiz.giveUpFreeTyping();
    $('#checklist-drawer').classList.remove('hidden');
  });

  $('#btn-toggle-checklist').addEventListener('click', () => {
    $('#checklist-drawer').classList.toggle('hidden');
  });
  $('#btn-close-checklist').addEventListener('click', () => {
    $('#checklist-drawer').classList.add('hidden');
  });

  // Learn mode controls
  $('#chk-learn-labels').addEventListener('change', () => applyMapSettings());
  $('#chk-learn-cities').addEventListener('change', () => applyMapSettings());
  $('#btn-learn-start-pinpoint').addEventListener('click', () => selectMode('pinpoint'));
  $('#btn-learn-start-typing').addEventListener('click', () => selectMode('type-target'));

  // Settings Modal
  $('#btn-settings').addEventListener('click', () => $('#settings-modal').classList.remove('hidden'));
  $('#btn-close-settings').addEventListener('click', () => $('#settings-modal').classList.add('hidden'));
  $('#settings-modal').addEventListener('click', (e) => {
    if (e.target === $('#settings-modal')) $('#settings-modal').classList.add('hidden');
  });

  const bindSettingToggle = (id, key, onChange) => {
    $(id).addEventListener('change', (e) => {
      state.settings[key] = e.target.checked;
      saveSettings(state.settings);
      onChange?.();
    });
  };
  bindSettingToggle('#opt-county-borders', 'countyBorders', () => applyMapSettings());
  bindSettingToggle('#opt-muni-borders', 'muniBorders', () => applyMapSettings());
  bindSettingToggle('#opt-city-landmarks', 'cityLandmarks', () => applyMapSettings());
  bindSettingToggle('#opt-county-labels', 'countyLabels', () => applyMapSettings());
  bindSettingToggle('#opt-strict-diacritics', 'strictDiacritics', () => quiz.updateSettings(state.settings));
  bindSettingToggle('#opt-auto-zoom-target', 'autoZoomTarget', () => quiz.updateSettings(state.settings));
  bindSettingToggle('#opt-sound', 'sound', () => quiz.updateSettings(state.settings));

  $('#btn-reset-progress').addEventListener('click', () => {
    if (confirm('Sigurno želiš obrisati sav spremljeni napredak?')) {
      clearAllProgress();
      state.progress = {};
      sortAndRenderCounties();
      updateMasterySummary();
      showToast('Napredak je resetiran.', 'info');
    }
  });

  // Results Modal buttons
  $('#result-modal').addEventListener('click', (e) => {
    if (e.target === $('#result-modal')) $('#result-modal').classList.add('hidden');
  });
  $('#btn-res-replay').addEventListener('click', () => startCurrentQuiz());
  $('#btn-res-retry-mistakes').addEventListener('click', () => {
    if (state.lastResult?.mistakes?.length) {
      startCurrentQuiz(state.lastResult.mistakes);
    }
  });
  $('#btn-res-switch-mode').addEventListener('click', (e) => {
    const targetMode = e.currentTarget.dataset.targetMode || 'type-target';
    $('#result-modal').classList.add('hidden');
    selectMode(targetMode);
  });
  $('#btn-res-next-county').addEventListener('click', () => {
    $('#result-modal').classList.add('hidden');
    if (state.scope === 'all') {
      stepCounty(1);
    } else {
      const idx = state.orderedCounties.findIndex((c) => c.id === state.scope);
      let nextIdx = idx + 1;
      while (
        isZagreb() &&
        nextIdx < state.orderedCounties.length &&
        getRegionItemCount(state.orderedCounties[nextIdx]) === 0
      ) {
        nextIdx++;
      }
      if (idx >= 0 && nextIdx < state.orderedCounties.length) {
        selectScope(state.orderedCounties[nextIdx].id, true);
      } else {
        selectScope('all', true);
      }
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') {
      if (e.key === 'Escape') document.activeElement.blur();
      return;
    }
    if (e.key === 'Escape') {
      $('#settings-modal').classList.add('hidden');
      $('#result-modal').classList.add('hidden');
    } else if (e.key === '+' || e.key === '=') {
      activeMap.zoomBy(1.45);
    } else if (e.key === '-') {
      activeMap.zoomBy(1 / 1.45);
    } else if (e.key.toLowerCase() === 'r') {
      startCurrentQuiz();
    }
  });
}

bootstrap();
