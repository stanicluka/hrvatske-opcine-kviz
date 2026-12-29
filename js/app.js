// Main Application Controller for Hrvatske općine (428 općina) Quiz

import { CroatiaMap } from './map.js';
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
  dataset: 'opcine', // 'opcine' | 'gradovi' | 'all-jls'
  mode: 'pinpoint', // 'pinpoint' | 'type-target' | 'type-free' | 'learn'
  scope: 'all', // 'all' | countyId (1..21)
  allCounties: [],
  counties: [],
  orderedCounties: [],
  lastResult: null,
  toastTimer: null,
};

const DATASET_META = {
  opcine: {
    total: 428,
    pluralGen: 'općina',
    singularAcc: 'općinu',
    nounCap: 'Općina',
    contextLbl: 'Grad (orijentir)',
    activeLbl: 'Općina (kviz)',
    countiesCountLabel: '20 županija',
  },
  gradovi: {
    total: 128,
    pluralGen: 'gradova',
    singularAcc: 'grad',
    nounCap: 'Grad',
    contextLbl: 'Općina (orijentir)',
    activeLbl: 'Grad (kviz)',
    countiesCountLabel: '21 županija (s Gradom Zagrebom)',
  },
  'all-jls': {
    total: 556,
    pluralGen: 'općina i gradova',
    singularAcc: 'općinu ili grad',
    nounCap: 'Općina / grad',
    contextLbl: '',
    activeLbl: 'Općina i grad (kviz)',
    countiesCountLabel: '21 županija',
  },
};

function dsMeta() {
  return DATASET_META[state.dataset] || DATASET_META.opcine;
}

function getCountyItemCount(county) {
  if (state.dataset === 'opcine') return county.opcineCount;
  if (state.dataset === 'gradovi') return county.gradoviCount;
  return county.opcineCount + county.gradoviCount;
}

function getCountyFeatures(county) {
  if (state.dataset === 'opcine') return county.opcine;
  if (state.dataset === 'gradovi') return county.gradovi;
  return [...county.opcine, ...county.gradovi];
}

function getCountiesForDataset() {
  return state.allCounties.filter((c) => getCountyItemCount(c) > 0);
}

let map = null;
let quiz = null;

async function bootstrap() {
  applyTheme(state.settings.theme);
  syncSettingsControls();

  map = new CroatiaMap('#map-svg', '#map-viewport', {
    onFeatureClick: (feature) => {
      quiz.handleMapClick(feature);
    },
    onFeatureHover: (feature, event) => {
      handleHoverTooltip(feature, event);
    },
    onFeatureLeave: () => {
      hideTooltip();
    },
  });

  quiz = new QuizEngine(map, {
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
    const info = await map.init('data/croatia_jls.topo.json');
    state.allCounties = info.allCounties;
    state.dataset = state.settings.dataset || 'opcine';
    state.counties = getCountiesForDataset();
    map.setDataset(state.dataset);
    syncDatasetUI();
    applyMapSettings();
    sortAndRenderCounties();
    updateMasterySummary();
    bindEvents();

    $('#map-loading').classList.add('hidden');

    // Start in Whole Croatia Pinpoint mode ready to play immediately
    selectScope('all', false);
  } catch (err) {
    $('#map-loading').innerHTML = `<div style="color:#fecaca">Greška pri učitavanju karte: ${err.message}</div>`;
    console.error(err);
  }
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
  map.setLayerOptions({
    countyBorders: s.countyBorders,
    muniBorders: s.muniBorders,
    cityLandmarks: isLearn ? $('#chk-learn-cities').checked : s.cityLandmarks,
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
    list.sort((a, b) => getCountyItemCount(a) - getCountyItemCount(b) || a.id - b.id);
  } else if (sort === 'hardest') {
    list.sort((a, b) => getCountyItemCount(b) - getCountyItemCount(a) || a.id - b.id);
  } else if (sort === 'alpha') {
    list.sort((a, b) => a.name.localeCompare(b.name, 'hr'));
  } else {
    list.sort((a, b) => a.id - b.id);
  }
  return list;
}

function getScopeKey(scope) {
  const base = scope === 'all' ? 'all' : `county_${scope}`;
  // Preserve original unprefixed keys for opcine so existing progress is kept
  return state.dataset === 'opcine' ? base : `${state.dataset}:${base}`;
}

function syncDatasetUI() {
  const meta = dsMeta();
  $$('.ds-btn').forEach((btn) => {
    const active = btn.dataset.dataset === state.dataset;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('#scope-all-count').textContent = `${meta.total} ${meta.pluralGen}`;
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
}

function selectDataset(dataset) {
  if (state.dataset === dataset) return;
  state.dataset = dataset;
  state.settings.dataset = dataset;
  saveSettings(state.settings);

  state.counties = getCountiesForDataset();
  map.setDataset(dataset);
  syncDatasetUI();

  // If current scope doesn't exist in new dataset (e.g. Grad Zagreb when switching to Općine), fall back to 'all'
  if (state.scope !== 'all' && !state.counties.some((c) => c.id === state.scope)) {
    state.scope = 'all';
    map.setScope('all', true);
  }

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

function isCountyMastered(countyId) {
  const sp = state.progress[getScopeKey(countyId)];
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
    const mastered = isCountyMastered(c.id);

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
      <span class="county-count-pill">${getCountyItemCount(c)}</span>
    `;

    btn.addEventListener('click', () => {
      selectScope(c.id, true);
    });

    container.appendChild(btn);
  });

  // Update Whole Croatia scores subtitle
  const meta = dsMeta();
  const allProg = state.progress[getScopeKey('all')] || {};
  const allPin = allProg.pinpoint?.bestScore;
  const allTyp = getBestTypingScore(allProg);
  $('#scope-all-scores').textContent =
    allPin != null || allTyp != null
      ? `📍 ${allPin != null ? allPin + '%' : '—'}  ·  ⌨️ ${allTyp != null ? allTyp + '%' : '—'}`
      : `Sve županije odjednom (${meta.total} ${meta.pluralGen})`;
  $('#btn-scope-all').classList.toggle('active', state.scope === 'all');
}

function updateMasterySummary() {
  const meta = dsMeta();
  let masteredCounties = 0;
  let masteredItems = 0;
  for (const c of state.counties) {
    if (isCountyMastered(c.id)) {
      masteredCounties++;
      masteredItems += getCountyItemCount(c);
    }
  }
  const pct = Math.round((masteredItems / meta.total) * 100);
  $('#overall-mastery-text').textContent = `${masteredCounties} / ${state.counties.length} županija`;
  $('#overall-mastery-bar').style.width = `${pct}%`;
  $('#overall-opcine-text').textContent = `${masteredItems} / ${meta.total} ${meta.pluralGen} savladano (≥90%)`;
}

function getActiveFeatures() {
  if (state.scope === 'all') {
    if (state.dataset === 'opcine') return map.opcineFeatures;
    if (state.dataset === 'gradovi') return map.gradoviFeatures;
    return map.jlsFeatures;
  }
  const county = state.counties.find((c) => c.id === state.scope);
  return county ? getCountyFeatures(county) : [];
}

function selectScope(scope, animate = true) {
  state.scope = scope;
  map.setScope(scope, animate);
  sortAndRenderCounties();
  updateScopeHeader();
  startCurrentQuiz();

  // Scroll active county into view in sidebar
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
    dataset: state.dataset,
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

  // Typing bar mode-specific buttons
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
    inp.placeholder = `Upiši naziv plavo označenog (${meta.singularAcc})...`;
  } else if (m === 'type-free') {
    if (state.dataset === 'opcine') {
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
    $('#hud-scope-title').textContent = 'Cijela Hrvatska';
    $('#hud-scope-sub').textContent = `${meta.total} ${meta.pluralGen} · ${meta.countiesCountLabel}`;
    $('#btn-prev-county').disabled = true;
    $('#btn-next-county').disabled = false;
    $('#btn-next-county').title = `Kreni od 1. županije (${state.orderedCounties[0]?.shortName || ''})`;
  } else {
    const c = state.orderedCounties[idx];
    const cnt = getCountyItemCount(c);
    let subDetail = '';
    if (state.dataset === 'opcine') {
      subDetail = `${c.opcineCount} općina (${c.gradoviCount} gradova kao orijentir)`;
    } else if (state.dataset === 'gradovi') {
      subDetail = `${c.gradoviCount} gradova${c.opcineCount ? ` (${c.opcineCount} općina kao orijentir)` : ''}`;
    } else {
      subDetail = `${cnt} JLS (${c.opcineCount} općina + ${c.gradoviCount} gradova)`;
    }
    $('#hud-scope-title').textContent = c.name;
    $('#hud-scope-sub').textContent = `Županija ${idx + 1} / ${state.orderedCounties.length} · ${subDetail}`;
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
      selectScope(state.orderedCounties[0].id, true);
    }
    return;
  }
  const idx = state.orderedCounties.findIndex((c) => c.id === state.scope);
  const nextIdx = idx + delta;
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
    const countyInfo =
      snap.currentTarget && state.scope === 'all'
        ? `(${snap.currentTarget.properties.countyShort})`
        : 'Pogledaj plavo na karti';
    $('#prompt-target').textContent = snap.finished ? 'Završeno!' : countyInfo;
  } else if (snap.mode === 'type-free') {
    $('#prompt-label').textContent = 'Slobodni upis:';
    const rem = snap.total - snap.solved;
    $('#prompt-target').textContent = snap.finished
      ? 'Završeno!'
      : `Ostalo još ${rem}`;
    renderChecklist(snap);
  }
}

function renderChecklist(snap) {
  const list = $('#checklist-items');
  const meta = dsMeta();
  const hdrTitle = $('#checklist-drawer .checklist-header strong');
  if (hdrTitle) {
    hdrTitle.textContent =
      state.dataset === 'opcine'
        ? 'Popis općina'
        : state.dataset === 'gradovi'
        ? 'Popis gradova'
        : 'Popis općina i gradova';
  }
  $('#checklist-counter').textContent = `${snap.solved} / ${snap.total}`;

  // Sort alphabetically by Croatian name
  const sorted = [...snap.allTargets].sort((a, b) =>
    a.properties.name.localeCompare(b.properties.name, 'hr')
  );

  list.innerHTML = '';
  for (const f of sorted) {
    const p = f.properties;
    const entry = snap.solvedMap.get(p.id);
    const row = document.createElement('div');
    const suffix =
      snap.duplicateNames?.has(p.name)
        ? state.dataset === 'all-jls'
          ? ` (${p.type === 'grad' ? 'Grad' : 'Općina'}, ${p.countyShort})`
          : ` (${p.countyShort})`
        : '';
    if (entry && entry.state !== 'state-fail') {
      row.className = 'chk-row solved';
      row.innerHTML = `<span>✓ ${p.name}${suffix}</span>`;
    } else if (entry && entry.state === 'state-fail') {
      row.className = 'chk-row missed';
      row.innerHTML = `<span>✕ ${p.name}${suffix}</span>`;
    } else {
      row.className = 'chk-row pending';
      const hint = state.scope === 'all' ? p.countyShort : '••••••••';
      row.innerHTML = `<span>${hint}</span>`;
    }
    row.addEventListener('click', () => {
      if (entry) map.zoomToFeature(p.id, true, 7);
    });
    list.appendChild(row);
  }
}

function handleQuizComplete(res) {
  state.lastResult = res;

  // Save best score only for full runs (not partial mistake-retry runs)
  if (!res.isCustomRetry) {
    state.progress = saveRunResult(getScopeKey(res.scope), res.mode, res.scorePct, res.timeSec);
    sortAndRenderCounties();
    updateMasterySummary();
  }

  const meta = dsMeta();
  const scopeTitle =
    res.scope === 'all'
      ? `Cijela Hrvatska (${meta.total} ${meta.pluralGen})`
      : state.counties.find((c) => c.id === res.scope)?.name || '';

  const modeLabel =
    res.mode === 'pinpoint'
      ? 'Pinpoint kviz'
      : res.mode === 'type-target'
      ? 'Typing (označena općina)'
      : 'Slobodni upis';

  $('#result-badge').textContent = res.scorePct === 100 ? '🏆' : res.scorePct >= 90 ? '🌟' : res.scorePct >= 70 ? '👏' : '🧭';
  $('#result-title').textContent = res.scorePct >= 90 ? 'Odličan rezultat!' : 'Kviz završen!';
  $('#result-subtitle').textContent = `${scopeTitle} · ${modeLabel}`;
  $('#res-score').textContent = `${res.scorePct}%`;
  $('#res-time').textContent = formatTime(res.timeSec);
  $('#res-first-try').textContent = `${res.firstTryCount} / ${res.total}`;

  // Mistakes list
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

  // Switch mode CTA
  const switchBtn = $('#btn-res-switch-mode');
  if (res.mode === 'pinpoint') {
    switchBtn.textContent = '🎯 Probaj Upiši označenu';
    switchBtn.dataset.targetMode = 'type-target';
  } else {
    switchBtn.textContent = '📍 Probaj Pinpoint';
    switchBtn.dataset.targetMode = 'pinpoint';
  }

  // Next County CTA
  const nextBtn = $('#btn-res-next-county');
  if (res.scope === 'all') {
    nextBtn.textContent = `Uči od 1. županije →`;
    nextBtn.classList.remove('hidden');
  } else {
    const idx = state.orderedCounties.findIndex((c) => c.id === res.scope);
    if (idx >= 0 && idx < state.orderedCounties.length - 1) {
      const nextCounty = state.orderedCounties[idx + 1];
      nextBtn.textContent = `Sljedeća: ${nextCounty.shortName} →`;
      nextBtn.classList.remove('hidden');
    } else {
      nextBtn.textContent = `🇭🇷 Testiraj cijelu Hrvatsku (${meta.total})`;
      nextBtn.classList.remove('hidden');
    }
  }

  $('#result-modal').classList.remove('hidden');
}

// Tooltip handling (Learn mode + hover over already solved or cities when landmarks enabled)
function handleHoverTooltip(feature, event) {
  const p = feature.properties;
  const isLearn = state.mode === 'learn';
  const isSolved = quiz.solvedMap.has(p.id);
  const showCityHint = state.dataset === 'opcine' && p.type === 'grad' && state.settings.cityLandmarks;

  if (!isLearn && !isSolved && !showCityHint) {
    hideTooltip();
    return;
  }

  if (state.scope !== 'all' && p.countyId !== state.scope && !isLearn) {
    hideTooltip();
    return;
  }

  const tt = $('#map-tooltip');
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

  const rect = $('#map-viewport').getBoundingClientRect();
  const x = event.clientX - rect.left + 14;
  const y = event.clientY - rect.top - 12;
  tt.style.left = `${Math.min(rect.width - 230, Math.max(8, x))}px`;
  tt.style.top = `${Math.min(rect.height - 86, Math.max(8, y))}px`;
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
  // Sidebar toggle
  $('#btn-toggle-sidebar').addEventListener('click', () => {
    $('#sidebar').classList.toggle('collapsed');
  });

  // Theme toggle
  $('#btn-theme').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    applyTheme(state.settings.theme);
    saveSettings(state.settings);
  });

  // Dataset switcher (Općine / Gradovi / Sve)
  $$('.ds-btn').forEach((btn) => {
    btn.addEventListener('click', () => selectDataset(btn.dataset.dataset));
  });

  // Mode tabs
  $$('.mode-tab').forEach((btn) => {
    btn.addEventListener('click', () => selectMode(btn.dataset.mode));
  });

  // Scope: All Croatia
  $('#btn-scope-all').addEventListener('click', () => selectScope('all', true));

  // County sort order
  $('#county-sort').addEventListener('change', (e) => {
    state.settings.countySort = e.target.value;
    saveSettings(state.settings);
    sortAndRenderCounties();
    updateScopeHeader();
  });

  // Prev / Next County stepper
  $('#btn-prev-county').addEventListener('click', () => stepCounty(-1));
  $('#btn-next-county').addEventListener('click', () => stepCounty(1));

  // Restart quiz
  $('#btn-restart').addEventListener('click', () => startCurrentQuiz());

  // Map zoom buttons
  $('#btn-zoom-in').addEventListener('click', () => map.zoomBy(1.55));
  $('#btn-zoom-out').addEventListener('click', () => map.zoomBy(1 / 1.55));
  $('#btn-zoom-fit').addEventListener('click', () => map.fitActiveScope(true));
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
    if (confirm('Sigurno želiš obrisati sav spremljeni napredak za sve županije?')) {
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
      selectScope(state.orderedCounties[0].id, true);
    } else {
      const idx = state.orderedCounties.findIndex((c) => c.id === state.scope);
      if (idx >= 0 && idx < state.orderedCounties.length - 1) {
        selectScope(state.orderedCounties[idx + 1].id, true);
      } else {
        selectScope('all', true);
      }
    }
  });

  // Keyboard shortcuts (when not typing in an input)
  window.addEventListener('keydown', (e) => {
    if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') {
      if (e.key === 'Escape') document.activeElement.blur();
      return;
    }
    if (e.key === 'Escape') {
      $('#settings-modal').classList.add('hidden');
      $('#result-modal').classList.add('hidden');
    } else if (e.key === '+' || e.key === '=') {
      map.zoomBy(1.4);
    } else if (e.key === '-') {
      map.zoomBy(1 / 1.4);
    } else if (e.key.toLowerCase() === 'r') {
      startCurrentQuiz();
    }
  });
}

bootstrap();
