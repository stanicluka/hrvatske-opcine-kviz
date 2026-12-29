// Quiz Engine supporting Pinpoint (Seterra), Targeted Typing, Free Typing, and Learn modes

import {
  formatTime,
  getAcceptedNames,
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

export class QuizEngine {
  constructor(map, callbacks = {}) {
    this.map = map;
    this.cb = callbacks;

    this.mode = 'pinpoint'; // 'pinpoint' | 'type-target' | 'type-free' | 'learn'
    this.dataset = 'opcine'; // 'opcine' | 'gradovi' | 'all-jls'
    this.scope = 'all'; // 'all' | countyId
    this.settings = {};
    this.isCustomRetry = false;
    this.duplicateNames = new Set();

    this.allTargets = [];
    this.queue = [];
    this.currentIndex = 0;
    this.currentTarget = null;
    this.currentMisses = 0;
    this.hintChars = 0;

    this.solvedMap = new Map(); // id -> { state, points, misses }
    this.mistakes = []; // array of features with misses > 0 or skipped
    this.earnedPoints = 0;
    this.firstTryCount = 0;

    this.active = false;
    this.finished = false;
    this.startTime = 0;
    this.elapsedSec = 0;
    this.timerHandle = null;

    // Lookup index for type-free mode
    this.freeLookup = new Map(); // normalizedName -> array of features
  }

  setMap(map) {
    this.map = map;
  }

  updateSettings(settings) {
    this.settings = settings;
    if (this.mode === 'type-free' && this.active) {
      this._rebuildFreeLookup();
    }
  }

  start({ mode, dataset = 'opcine', scope, features, settings, customRetry = false }) {
    this.stopTimer();
    this.mode = mode;
    this.dataset = dataset;
    this.scope = scope;
    this.settings = settings;
    this.isCustomRetry = customRetry;

    // Detect duplicate names within the active target set (e.g. Privlaka, or Otok/Novigrad/Sveta Nedelja in all-jls)
    const nameCounts = new Map();
    for (const f of features) {
      const n = f.properties.name;
      nameCounts.set(n, (nameCounts.get(n) || 0) + 1);
    }
    this.duplicateNames = new Set(
      Array.from(nameCounts.entries())
        .filter(([, cnt]) => cnt > 1)
        .map(([n]) => n)
    );

    this.allTargets = [...features];
    this.queue = shuffle(features);
    this.currentIndex = 0;
    this.currentTarget = null;
    this.currentMisses = 0;
    this.hintChars = 0;

    this.solvedMap.clear();
    this.mistakes = [];
    this.earnedPoints = 0;
    this.firstTryCount = 0;
    this.elapsedSec = 0;
    this.finished = false;
    this.active = mode !== 'learn';

    this.map.resetAllStates();

    if (mode === 'learn') {
      this.cb.onUpdateUI?.(this.getSnapshot());
      return;
    }

    if (mode === 'type-free') {
      this._rebuildFreeLookup();
    } else {
      this._activateCurrentTarget();
    }

    this.startTime = Date.now();
    this.timerHandle = setInterval(() => {
      this.elapsedSec = Math.floor((Date.now() - this.startTime) / 1000);
      this.cb.onTick?.(formatTime(this.elapsedSec));
    }, 250);

    this.cb.onUpdateUI?.(this.getSnapshot());
  }

  stopTimer() {
    if (this.timerHandle) {
      clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  _rebuildFreeLookup() {
    this.freeLookup.clear();
    const strict = !!this.settings.strictDiacritics;
    for (const f of this.allTargets) {
      const names = getAcceptedNames(f.properties, strict);
      for (const n of names) {
        if (!this.freeLookup.has(n)) this.freeLookup.set(n, []);
        this.freeLookup.get(n).push(f);
      }
    }
  }

  _activateCurrentTarget() {
    if (this.currentIndex >= this.queue.length) {
      this._finishQuiz();
      return;
    }
    this.currentTarget = this.queue[this.currentIndex];
    this.currentMisses = 0;
    this.hintChars = 0;
    this.map.clearBeacon();

    if (this.mode === 'type-target') {
      const id = this.currentTarget.properties.id;
      this.map.setFeatureState(id, 'state-target');
      this.map.setBeacon(id, 'blue');
      if (this.scope === 'all' && this.settings.autoZoomTarget) {
        const maxScale = this.dataset === 'zagreb' ? 11 : 5.5;
        this.map.zoomToFeature(id, true, maxScale);
      } else {
        this.map.panToFeatureIfOffscreen(id);
      }
    }
  }

  formatTargetPrompt(feature) {
    if (!feature) return '';
    const p = feature.properties;
    if (this.duplicateNames.has(p.name)) {
      if (this.dataset === 'all-jls') {
        const kind = p.type === 'grad' ? 'Grad' : 'Općina';
        return `${p.name} (${kind}, ${p.countyShort})`;
      }
      return `${p.name} (${p.countyShort})`;
    }
    return p.name;
  }

  _isActiveType(type) {
    if (this.dataset === 'zagreb') return type === 'ulica';
    if (this.dataset === 'opcine') return type === 'opcina';
    if (this.dataset === 'gradovi') return type === 'grad';
    return true;
  }

  // Handle clicking a polygon or street on the map
  handleMapClick(feature) {
    const p = feature.properties;

    // Learn mode: inspect & show toast
    if (this.mode === 'learn') {
      if (p.type === 'ulica') {
        const lenStr = p.len >= 1000 ? `${(p.len / 1000).toFixed(1)} km` : `${p.len} m`;
        this.cb.onToast?.(
          `#${p.rank} ${p.name} · ${p.county} (${lenStr}${p.tram ? ', tramvaj' : ''})`,
          'info',
          3400
        );
      } else {
        this.cb.onToast?.(
          `${p.type === 'opcina' ? 'Općina' : 'Grad'} ${p.name} · ${p.county} (${p.pop.toLocaleString('hr-HR')} st., ${p.area} km²)`,
          'info',
          3200
        );
      }
      return;
    }

    if (!this.active || this.finished) return;

    // Only pinpoint uses map clicks to answer
    if (this.mode !== 'pinpoint' || !this.currentTarget) return;

    // Ignore clicks outside active county/district
    if (this.scope !== 'all') {
      if (p.type === 'ulica') {
        if (!Array.isArray(p.districts) || !p.districts.includes(this.scope)) return;
      } else if (p.countyId !== this.scope) {
        return;
      }
    }

    // Ignore clicks on non-active territory type with helpful non-penalizing toast
    if (!this._isActiveType(p.type)) {
      if (p.type === 'grad') {
        this.cb.onToast?.(`Grad ${p.name} (u ovom kvizu pogađaš samo općine)`, 'info', 1600);
      } else {
        this.cb.onToast?.(`Općina ${p.name} (u ovom kvizu pogađaš samo gradove)`, 'info', 1600);
      }
      return;
    }

    // Ignore already solved municipalities
    if (this.solvedMap.has(p.id)) {
      this.cb.onToast?.(`Već pogođeno: ${p.name}`, 'info', 1200);
      return;
    }

    // Check if correct!
    const targetId = this.currentTarget.properties.id;
    if (p.id === targetId) {
      this._markCurrentSolved(this.currentMisses);
    } else {
      this.currentMisses++;
      this.map.flashWrong(p.id);
      playSound('err', this.settings.sound);

      const where = this.scope === 'all' ? ` (${p.countyShort})` : '';
      this.cb.onToast?.(`To je ${p.name}${where}`, 'err', 1700);

      // Classic Seterra rule: after 3 misses, flash & beacon the target so you learn it!
      if (this.currentMisses >= 3) {
        this.map.setFeatureState(targetId, 'state-flash-target');
        this.map.setBeacon(targetId, 'red');
        this.map.panToFeatureIfOffscreen(targetId);
      }

      this.cb.onUpdateUI?.(this.getSnapshot());
    }
  }

  // Pinpoint Hint button
  usePinpointHint() {
    if (!this.active || this.finished || this.mode !== 'pinpoint' || !this.currentTarget) return;
    const p = this.currentTarget.properties;
    if (this.scope === 'all' && this.currentMisses === 0) {
      this.currentMisses = 1;
      const whereMsg =
        this.dataset === 'zagreb'
          ? `Pomoć: ${p.name} — četvrt: ${p.county}`
          : `Pomoć: ${p.name} je u županiji ${p.county}`;
      this.cb.onToast?.(whereMsg, 'info', 2800);
    } else {
      this.currentMisses = Math.max(this.currentMisses, 3);
      this.map.setFeatureState(p.id, 'state-flash-target');
      this.map.setBeacon(p.id, 'red');
      this.map.zoomToFeature(p.id, true, this.dataset === 'zagreb' ? 12 : 6.5);
      this.cb.onToast?.(`Označeno: ${p.name}`, 'info', 2200);
    }
    this.cb.onUpdateUI?.(this.getSnapshot());
  }

  // Handle typing input (live auto-match)
  handleTypingInput(rawValue) {
    if (!this.active || this.finished) return { matched: false };
    const strict = !!this.settings.strictDiacritics;
    const norm = normalizeCroatian(rawValue, strict);
    if (!norm) return { matched: false };

    if (this.mode === 'type-target' && this.currentTarget) {
      const accepted = getAcceptedNames(this.currentTarget.properties, strict);
      if (accepted.has(norm)) {
        const name = this.currentTarget.properties.name;
        this._markCurrentSolved(this.currentMisses);
        this.cb.onToast?.(`✓ ${name}`, 'ok', 1100);
        return { matched: true, clear: true };
      }
      return { matched: false };
    }

    if (this.mode === 'type-free') {
      const matches = this.freeLookup.get(norm);
      if (!matches) return { matched: false };
      const newlySolved = matches.filter((f) => !this.solvedMap.has(f.properties.id));
      if (newlySolved.length === 0) return { matched: false };

      for (const f of newlySolved) {
        this.solvedMap.set(f.properties.id, { state: 'state-try1', points: 1, misses: 0 });
        this.earnedPoints += 1;
        this.firstTryCount += 1;
        this.map.setFeatureState(f.properties.id, 'state-try1');
      }

      playSound('ok', this.settings.sound);
      const label =
        newlySolved.length > 1
          ? `✓ ${newlySolved[0].properties.name} (sve ${newlySolved.length} jedinice!)`
          : `✓ ${newlySolved[0].properties.name}`;
      this.cb.onToast?.(label, 'ok', 1300);

      if (this.solvedMap.size >= this.allTargets.length) {
        this._finishQuiz();
      } else {
        this.cb.onUpdateUI?.(this.getSnapshot());
      }
      return { matched: true, clear: true };
    }

    return { matched: false };
  }

  // Handle Enter press in typing input
  handleTypingSubmit(rawValue) {
    if (!this.active || this.finished) return;
    const res = this.handleTypingInput(rawValue);
    if (res.matched) return res;

    if (this.mode === 'type-target' && rawValue.trim()) {
      this.currentMisses++;
      playSound('err', this.settings.sound);
      this.cb.onTypingError?.();
      this.cb.onUpdateUI?.(this.getSnapshot());
    }
    return { matched: false };
  }

  // Progressive letter hint for Targeted Typing
  useTypeHint() {
    if (!this.active || this.finished || this.mode !== 'type-target' || !this.currentTarget) {
      return '';
    }
    const name = this.currentTarget.properties.name;
    this.hintChars = Math.min(name.length - 1, this.hintChars + 1);
    if (this.currentMisses < 2) this.currentMisses++;
    const masked = name.slice(0, this.hintChars) + '•'.repeat(Math.max(1, name.length - this.hintChars));
    this.cb.onUpdateUI?.(this.getSnapshot());
    return masked;
  }

  // Skip current target in Targeted Typing
  skipTypeTarget() {
    if (!this.active || this.finished || this.mode !== 'type-target' || !this.currentTarget) return;
    const f = this.currentTarget;
    const id = f.properties.id;

    this.solvedMap.set(id, { state: 'state-fail', points: 0, misses: 3 });
    this.mistakes.push(f);
    this.map.setFeatureState(id, 'state-fail');
    this.map.revealLabel(id);
    playSound('err', this.settings.sound);
    this.cb.onToast?.(`Odgovor: ${f.properties.name}`, 'err', 2200);

    this.currentIndex++;
    this._activateCurrentTarget();
    this.cb.onUpdateUI?.(this.getSnapshot());
  }

  // Give up in Free Typing: reveal all missed municipalities in red
  giveUpFreeTyping() {
    if (!this.active || this.finished || this.mode !== 'type-free') return;
    for (const f of this.allTargets) {
      const id = f.properties.id;
      if (!this.solvedMap.has(id)) {
        this.solvedMap.set(id, { state: 'state-fail', points: 0, misses: 3 });
        this.mistakes.push(f);
        this.map.setFeatureState(id, 'state-fail');
        this.map.revealLabel(id);
      }
    }
    this._finishQuiz();
  }

  _markCurrentSolved(misses) {
    const f = this.currentTarget;
    const id = f.properties.id;
    let state = 'state-try1';
    let pts = 1.0;

    if (misses === 0) {
      state = 'state-try1';
      pts = 1.0;
      this.firstTryCount++;
    } else if (misses === 1) {
      state = 'state-try2';
      pts = 0.67;
      this.mistakes.push(f);
    } else if (misses === 2) {
      state = 'state-try3';
      pts = 0.33;
      this.mistakes.push(f);
    } else {
      state = 'state-fail';
      pts = 0.0;
      this.mistakes.push(f);
    }

    this.solvedMap.set(id, { state, points: pts, misses });
    this.earnedPoints += pts;
    this.map.setFeatureState(id, state);
    playSound('ok', this.settings.sound);

    this.currentIndex++;
    this._activateCurrentTarget();
    this.cb.onUpdateUI?.(this.getSnapshot());
  }

  _finishQuiz() {
    this.stopTimer();
    this.active = false;
    this.finished = true;
    this.currentTarget = null;
    this.map.clearBeacon();

    this.elapsedSec = Math.max(1, Math.floor((Date.now() - this.startTime) / 1000));
    const total = this.allTargets.length || 1;
    const scorePct = Math.round((this.earnedPoints / total) * 100);

    playSound('win', this.settings.sound);
    const snap = this.getSnapshot();
    this.cb.onUpdateUI?.(snap);
    this.cb.onComplete?.({
      mode: this.mode,
      dataset: this.dataset,
      scope: this.scope,
      scorePct,
      timeSec: this.elapsedSec,
      firstTryCount: this.firstTryCount,
      total: this.allTargets.length,
      mistakes: this.mistakes,
      isCustomRetry: this.isCustomRetry,
    });
  }

  getScorePct() {
    const answered = this.solvedMap.size;
    if (this.mode === 'type-free' && !this.finished) {
      return Math.round((answered / Math.max(1, this.allTargets.length)) * 100);
    }
    if (answered === 0) return 100;
    return Math.round((this.earnedPoints / answered) * 100);
  }

  getSnapshot() {
    return {
      mode: this.mode,
      dataset: this.dataset,
      scope: this.scope,
      active: this.active,
      finished: this.finished,
      total: this.allTargets.length,
      solved: this.solvedMap.size,
      scorePct: this.getScorePct(),
      timeText: formatTime(this.elapsedSec),
      currentTarget: this.currentTarget,
      promptText: this.formatTargetPrompt(this.currentTarget),
      solvedMap: this.solvedMap,
      allTargets: this.allTargets,
      mistakes: this.mistakes,
      duplicateNames: this.duplicateNames,
      isCustomRetry: this.isCustomRetry,
    };
  }
}
