// LocalStorage persistence, Croatian text normalization, and lightweight Web Audio feedback

const PROGRESS_KEY = 'hr_opcine_progress_v1';
const SETTINGS_KEY = 'hr_opcine_settings_v1';

export const DEFAULT_SETTINGS = {
  theme: 'light',
  world: 'croatia', // 'croatia' | 'zagreb'
  dataset: 'opcine', // 'opcine' | 'gradovi' | 'all-jls'
  hrMapStyle: 'classic', // 'classic' | 'detailed' | 'satellite'
  zgMapStyle: 'detailed', // 'detailed' | 'satellite'
  zagrebTier: 150, // 50 | 150 | 500 | 1000
  countyBorders: true,
  muniBorders: true,
  cityLandmarks: false,
  countyLabels: true,
  strictDiacritics: false,
  autoZoomTarget: true,
  sound: true,
  countySort: 'official',
  showSolvedLabels: false,
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadProgress() {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveRunResult(scopeKey, mode, scorePct, timeSec) {
  const progress = loadProgress();
  if (!progress[scopeKey]) progress[scopeKey] = {};
  const prev = progress[scopeKey][mode];
  const isBetter =
    !prev ||
    scorePct > prev.bestScore ||
    (scorePct === prev.bestScore && timeSec < prev.bestTimeSec);

  progress[scopeKey][mode] = {
    bestScore: isBetter ? scorePct : prev.bestScore,
    bestTimeSec: isBetter ? timeSec : prev.bestTimeSec,
    attempts: (prev?.attempts || 0) + 1,
    lastPlayed: Date.now(),
  };

  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    // Ignore storage errors
  }
  return progress;
}

export function clearAllProgress() {
  try {
    localStorage.removeItem(PROGRESS_KEY);
  } catch {
    // Ignore
  }
}

export function formatTime(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Normalize Croatian municipality name for flexible or strict typing matching.
 */
export function normalizeCroatian(str, strictDiacritics = false) {
  if (!str) return '';
  let s = str
    .trim()
    .toLowerCase()
    .replace(/[–—-]/g, ' ')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!strictDiacritics) {
    s = s
      .replace(/đ/g, 'd')
      .replace(/dj/g, 'd')
      .replace(/č/g, 'c')
      .replace(/ć/g, 'c')
      .replace(/š/g, 's')
      .replace(/ž/g, 'z');
  }
  return s;
}

/**
 * Build all accepted normalized strings for a municipality feature.
 */
export function getAcceptedNames(props, strictDiacritics = false) {
  const candidates = [props.name];
  if (Array.isArray(props.aliases)) {
    candidates.push(...props.aliases);
  }
  // Allow "Sv. ..." shorthand for "Sveti ..." / "Sveta ..." and optional "dr."
  if (/^Svet[ia]\s+/i.test(props.name)) {
    candidates.push(props.name.replace(/^Svet[ia]\s+/i, 'Sv. '));
    candidates.push(props.name.replace(/^Svet[ia]\s+/i, 'Sv '));
  }
  if (/\bdr\.\s*/i.test(props.name)) {
    candidates.push(props.name.replace(/\bdr\.\s*/gi, ''));
  }
  if (/\bsvetog\s+/i.test(props.name)) {
    candidates.push(props.name.replace(/\bsvetog\s+/gi, 'sv. '));
    candidates.push(props.name.replace(/\bsvetog\s+/gi, 'sv '));
  }
  // Allow omitting hyphen vs space, already handled by normalizeCroatian
  const set = new Set();
  for (const c of candidates) {
    const n = normalizeCroatian(c, strictDiacritics);
    if (n) set.add(n);
  }
  return set;
}

// Lightweight Web Audio API chimes (no external sound files needed)
let audioCtx = null;
function getAudioCtx() {
  if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  return audioCtx;
}

export function playSound(type, enabled = true) {
  if (!enabled) return;
  try {
    const ctx = getAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();

    const now = ctx.currentTime;
    if (type === 'ok') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now); // D5
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09); // A5
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);
    } else if (type === 'err') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(155, now + 0.14);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.19);
    } else if (type === 'win') {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        const t = now + i * 0.09;
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.09, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.26);
      });
    }
  } catch {
    // Ignore audio context errors
  }
}
