/* KAB STAR dashboard — application script (split out of index.html; see sw.js LOCAL_SHELL) */
/* ═══════════════════════════════════════════════════
   CONFIGURATION
═══════════════════════════════════════════════════ */
const GAS_API_URL = "https://script.google.com/macros/s/AKfycbw3sLNBleij3DFtf_uylJHa6sCmmiebRlrW77K0UTe0OWtrPwkEh06lYsg0HpasSav9Qg/exec";
const CHART_FONT = '"Barlow", "Segoe UI", Roboto, Arial, sans-serif';   // Chart.js has no CSS-variable access
const DASHBOARD_READ_LIMIT = 5000;
// The first read asks for about 6 hours of rows (at the 15 s cadence) so the page
// paints quickly; the full DASHBOARD_READ_LIMIT window, about 21 hours, follows in
// the background (loadFullHistory). Older windows use the 10-minute means.
const DASHBOARD_FIRST_N = 1500;
let g_readN = DASHBOARD_FIRST_N;   // rows a full (non-incremental) read asks for
const DASHBOARD_NORMAL_REFRESH_MS = 15 * 1000;
const DASHBOARD_SURVEY_REFRESH_MS = 15 * 1000;
// Back off when the real station isn't delivering — re-downloading the whole
// window every minute while it's dead burns Apps Script quota for nothing.
const DASHBOARD_STALE_REFRESH_MS   =  5 * 60 * 1000;   // status 'warning'
const DASHBOARD_OFFLINE_REFRESH_MS = 10 * 60 * 1000;   // status 'offline'
// Incremental polls only need the rows appended since the last cursor; the
// backend still reads a tail window this deep and flags `partial` if the
// cursor falls outside it (→ full refetch).
const DASHBOARD_INCR_N = 300;

// Tide-analytics guards (#2). A tide is a metre-scale, hours-long signal;
// anything smaller is sensor noise, a handling artefact, or a bench test.
const TIDE_MIN_RANGE_M   = 0.10;            // window range below this → no "high/low" state
const TIDE_EVENT_PROM_M  = 0.10;            // a turning point must reverse by ≥ this to count
const TIDE_EVENT_SEP_MS  = 3 * 3600 * 1000; // consecutive events closer than this are noise

// Malaysia is UTC+8. Used to render simulated data on the same MYT wall-clock
// as the real station (whose timestamps already carry +08:00) and the clock,
// so all 10 stations share one time base regardless of the viewer's timezone.
const MYT_OFFSET_MS = 8 * 3600 * 1000;

/* ═══════════════════════════════════════════════════
   STATION METADATA
═══════════════════════════════════════════════════ */
const STATIONS = [
  { id: "MY-STN-001", name: "Stesen 1: Pelabuhan",       location: "Pelabuhan Klang, Selangor",     lat: 3.0508, lng: 101.3561, type: "IoT (Real-Time)", isIoT: true,  phase: 0.0,  amp: 1.15, mean: 1.80, sysStatus: "loading", errorCode: null        },
  { id: "MY-STN-002", name: "Stesen 2: Lumut",           location: "Lumut, Perak",                  lat: 4.2352, lng: 100.6125, type: "Simulasi",        isIoT: false, phase: 0.4,  amp: 1.05, mean: 1.75, sysStatus: "active",  errorCode: null        },
  { id: "MY-STN-003", name: "Stesen 3: P. Tioman",       location: "Pulau Tioman, Pahang",          lat: 2.8072, lng: 104.1383, type: "Simulasi",        isIoT: false, phase: 0.8,  amp: 1.20, mean: 1.82, sysStatus: "warning", errorCode: "ERR-0x14"  },
  { id: "MY-STN-004", name: "Stesen 4: Tg. Pengelih",    location: "Tanjung Pengelih, Johor",       lat: 1.3786, lng: 104.0901, type: "Simulasi",        isIoT: false, phase: 1.2,  amp: 0.95, mean: 1.65, sysStatus: "active",  errorCode: null        },
  { id: "MY-STN-005", name: "Stesen 5: P. Pinang",       location: "Fort Cornwallis, Pulau Pinang", lat: 5.4214, lng: 100.3450, type: "Simulasi",        isIoT: false, phase: 1.6,  amp: 0.80, mean: 1.50, sysStatus: "offline", errorCode: null        },
  { id: "MY-STN-006", name: "Stesen 6: Kukup",           location: "Kukup, Johor",                  lat: 1.3250, lng: 103.4408, type: "Simulasi",        isIoT: false, phase: 2.0,  amp: 1.10, mean: 1.70, sysStatus: "active",  errorCode: null        },
  { id: "MY-STN-007", name: "Stesen 7: Kota Kinabalu",   location: "Kota Kinabalu, Sabah",          lat: 5.9956, lng: 116.0806, type: "Simulasi",        isIoT: false, phase: 2.4,  amp: 0.70, mean: 1.40, sysStatus: "warning", errorCode: "ERR-0x2B"  },
  { id: "MY-STN-008", name: "Stesen 8: Sandakan",        location: "Sandakan, Sabah",               lat: 5.8089, lng: 118.0811, type: "Simulasi",        isIoT: false, phase: 2.8,  amp: 0.85, mean: 1.55, sysStatus: "active",  errorCode: null        },
  { id: "MY-STN-009", name: "Stesen 9: Santubong",       location: "Santubong, Sarawak",            lat: 1.7164, lng: 110.3283, type: "Simulasi",        isIoT: false, phase: 3.2,  amp: 1.30, mean: 1.90, sysStatus: "offline", errorCode: null        },
  { id: "MY-STN-010", name: "Stesen 10: Miri",           location: "Miri, Sarawak",                 lat: 4.4006, lng: 113.9769, type: "Simulasi",        isIoT: false, phase: 3.6,  amp: 1.00, mean: 1.68, sysStatus: "active",  errorCode: null        },
];

/* ═══════════════════════════════════════════════════
   STATE
═══════════════════════════════════════════════════ */
let activeStation = 0;
let allData = null;       // fetched or generated — full dataset
// Incremental API state (#9): the last FULL raw payload we assembled, and the
// server_time cursor to ask for "everything appended after this".
let g_rawApi = null;
let g_cursor = null;
let g_firstLoadDone = false;
let g_lang = 'ms';
let mainChartInstance = null;
// Anomaly flags for the CURRENTLY rendered main-chart data. Module-level (not
// a render-time closure) because the chart's tooltip callbacks are created
// once and must see fresh flags after every in-place data update.
let g_anomalyFlags = [];
let g_anomalyCount = 0;

// Station metadata from the backend (Config tab): current datum, vertical
// datum offsets (gauge zero above CD / MSL, in cm) and survey-mode state.
// Drives the export datum selector, chart datum lines and survey polling.
let g_stationMeta = {
  datum_cm: null, cd_off: 0, msl_off: 0, survey_mode: 0,
  benchmark_id: '', levelling_date: '',
  max_sd_cm: 0, max_skew_s: 0   // Config QC limits (0 = no limit), same gates as ?action=tide
};
let tempChartInstance = null;
let humidChartInstance = null;
let radarChartInstance = null;   // per-sensor distance charts (below the map)
let usChartInstance    = null;

// Chart filter state — applied before rendering
let chartFilter = {
  preset: '24h',  // active time preset, or null for a custom range / point cap (see TIME WINDOW)
  maxPts: 144,    // newest-N-points cap — only used when no dtFrom/dtTo
  dtFrom: null,   // "YYYY-MM-DDTHH:mm" string | null — start of range
  dtTo:   null,   // "YYYY-MM-DDTHH:mm" string | null — end of range
};

/* ═══════════════════════════════════════════════════
   SIMULATE TIDAL DATA (sine-wave + noise)
═══════════════════════════════════════════════════ */
/**
 * generateTidalData — time-anchored simulation
 * ──────────────────────────────────────────────
 * Uses the actual epoch time for every sample point so that as real wall-clock
 * time advances the tidal curve moves accordingly.  Each call snapshots "now"
 * and builds a 24-hour window ending at that moment.  Because the tidal formula
 * is a pure function of absolute time (no random phase offset per call), the
 * curve is deterministic and continuous: calling the function 10 min later
 * produces a window shifted 10 min to the right — no jumps.
 *
 * Noise is seeded from the epoch-minute so it is stable within the same minute
 * but varies across minutes (good for "live" feel without jarring resets).
 */
function generateTidalData(stationIndex, points = 144) {
  const s = STATIONS[stationIndex];
  const now = Date.now();
  // Snap "now" to the nearest 10-min boundary for label stability
  const snapNow = Math.floor(now / (10 * 60 * 1000)) * (10 * 60 * 1000);

  const interval  = 10 * 60 * 1000;  // fixed 10-min step
  const startTime = snapNow - (points - 1) * interval;

  // ── Tidal constituents (angular frequencies in rad/ms) ──────────────────────
  // Based on standard harmonic constituents used in Malaysian coastal waters.
  // Periods sourced from IHO tidal constituent tables.
  const TWO_PI = 2 * Math.PI;
  const HOUR_MS = 3600 * 1000;

  const constituents = [
    // Semi-diurnal (two highs/lows per day) — dominant on west coast Malaysia
    { name: 'M2', period: 12.4206,  ampFactor: 1.000, phaseFactor: 0.00 },  // Principal lunar
    { name: 'S2', period: 12.0000,  ampFactor: 0.350, phaseFactor: 0.80 },  // Principal solar
    { name: 'N2', period: 12.6584,  ampFactor: 0.193, phaseFactor: 0.35 },  // Larger lunar elliptic
    { name: 'K2', period: 11.9672,  ampFactor: 0.095, phaseFactor: 1.20 },  // Lunisolar semi-diurnal

    // Diurnal (one high/low per day) — notable inequality effect
    { name: 'K1', period: 23.9345,  ampFactor: 0.420, phaseFactor: 2.10 },  // Lunisolar diurnal
    { name: 'O1', period: 25.8194,  ampFactor: 0.280, phaseFactor: 1.80 },  // Principal lunar diurnal
    { name: 'P1', period: 24.0659,  ampFactor: 0.140, phaseFactor: 2.50 },  // Principal solar diurnal
    { name: 'Q1', period: 26.8684,  ampFactor: 0.070, phaseFactor: 3.00 },  // Larger lunar elliptic diurnal

    // Long period — spring/neap modulation (~14-day cycle)
    { name: 'Mf', period: 327.86 * 24, ampFactor: 0.042, phaseFactor: 0.50 }, // Lunar fortnightly
    { name: 'Mm', period: 661.30 * 24, ampFactor: 0.022, phaseFactor: 1.10 }, // Lunar monthly

    // Shallow-water overtides — create flood/ebb asymmetry (faster rise than fall)
    { name: 'M4',  period: 6.2103,  ampFactor: 0.028, phaseFactor: 0.60 },  // First overtide of M2
    { name: 'MS4', period: 6.1033,  ampFactor: 0.018, phaseFactor: 1.40 },  // Compound M2+S2
    { name: 'M6',  period: 4.1402,  ampFactor: 0.010, phaseFactor: 0.90 },  // Second overtide
  ];

  // Per-station amplitude scaling — each station has its own tidal regime
  // West coast (Strait of Malacca) is semi-diurnal dominant; east coast & Borneo differ
  const stationProfiles = [
    // S1: Pelabuhan Klang — west coast, strong semi-diurnal, high range
    { semiAmp: 1.00, diurnalAmp: 0.38, shallowAmp: 1.10 },
    // S2: Lumut — west coast, similar to Klang
    { semiAmp: 0.92, diurnalAmp: 0.35, shallowAmp: 1.05 },
    // S3: Klang — west coast
    { semiAmp: 0.98, diurnalAmp: 0.37, shallowAmp: 1.08 },
    // S4: Tg. Pelepas — southern tip, mixed regime
    { semiAmp: 0.82, diurnalAmp: 0.55, shallowAmp: 0.90 },
    // S5: Kuantan — east coast, diurnal dominant, lower range
    { semiAmp: 0.55, diurnalAmp: 0.78, shallowAmp: 0.60 },
    // S6: Kukup — southern Johor, mixed semi-diurnal
    { semiAmp: 0.85, diurnalAmp: 0.52, shallowAmp: 0.95 },
    // S7: Kota Kinabalu — Sabah, mixed diurnal dominant
    { semiAmp: 0.48, diurnalAmp: 0.82, shallowAmp: 0.55 },
    // S8: Sandakan — Sabah east coast, mixed
    { semiAmp: 0.52, diurnalAmp: 0.75, shallowAmp: 0.60 },
    // S9: Kuching — Sarawak, semi-diurnal
    { semiAmp: 0.88, diurnalAmp: 0.42, shallowAmp: 0.80 },
    // S10: Miri — Sarawak, semi-diurnal with diurnal influence
    { semiAmp: 0.78, diurnalAmp: 0.55, shallowAmp: 0.72 },
  ];

  const profile = stationProfiles[stationIndex] || stationProfiles[0];

  // Map constituent type to profile amplitude multiplier
  function getAmpMult(name) {
    if (['M4','MS4','M6'].includes(name))           return profile.shallowAmp * 0.10;
    if (['Mf','Mm'].includes(name))                 return profile.semiAmp * 0.04;
    if (['K1','O1','P1','Q1'].includes(name))       return profile.diurnalAmp;
    return profile.semiAmp;  // semi-diurnal
  }

  const labels     = [];
  const values     = [];
  const timestamps = [];

  for (let i = 0; i < points; i++) {
    const t    = startTime + i * interval;
    // Shift the epoch by +8 h and read UTC parts so the wall-clock is MYT,
    // matching the real station and the dashboard clock on any browser.
    const date = new Date(t + MYT_OFFSET_MS);
    const hhmm = date.getUTCHours().toString().padStart(2, '0') + ':' +
                 date.getUTCMinutes().toString().padStart(2, '0');
    labels.push(hhmm);
    timestamps.push(
      date.getUTCFullYear() + '-' +
      String(date.getUTCMonth()+1).padStart(2,'0') + '-' +
      String(date.getUTCDate()).padStart(2,'0') + 'T' + hhmm
    );

    // Sum all harmonic constituents
    let tide = s.mean;
    for (const c of constituents) {
      const omega = TWO_PI / (c.period * HOUR_MS);
      const amp   = s.amp * c.ampFactor * getAmpMult(c.name);
      tide += amp * Math.cos(omega * t - (s.phase + c.phaseFactor));
    }

    // Small deterministic sensor noise (±0.008 m — realistic for ultrasonic)
    const seed      = Math.floor(t / 60000) * 31 + stationIndex * 7919;
    const noiseSeed = (Math.sin(seed) * 43758.5453) % 1;
    const noise     = (noiseSeed - 0.5) * 0.016;

    values.push(Math.round(Math.max(0.05, tide + noise) * 1000) / 1000);
  }

  // Simulate temperature (°C): diurnal cycle 28–36°C + noise
  const tempValues = [];
  const humidValues = [];
  for (let i = 0; i < points; i++) {
    const t = startTime + i * interval;
    const dM = new Date(t + MYT_OFFSET_MS);  // MYT wall-clock for the diurnal cycle
    const hr = dM.getUTCHours() + dM.getUTCMinutes() / 60;
    // Peak ~14:00, trough ~05:00
    const tempBase = 32 + 4 * Math.sin((hr - 5) * Math.PI / 12);
    const tSeed    = Math.floor(t / 60000) * 17 + stationIndex * 3571;
    const tNoise   = ((Math.sin(tSeed) * 43758.5453) % 1) * 0.8;
    tempValues.push(Math.round((tempBase + tNoise) * 10) / 10);

    // Humidity (%) inverse of temp: higher at night/morning
    const humidBase = 75 - 18 * Math.sin((hr - 5) * Math.PI / 12);
    const hSeed     = Math.floor(t / 60000) * 23 + stationIndex * 6173;
    const hNoise    = ((Math.sin(hSeed) * 43758.5453) % 1) * 3;
    humidValues.push(Math.round((humidBase + hNoise) * 10) / 10);
  }

  const latestTemp  = tempValues[tempValues.length - 1];
  const latestHumid = humidValues[humidValues.length - 1];

  return { labels, values, timestamps, tempValues, humidValues, latestTemp, latestHumid };
}

function buildAllSimData() {
  const data = {};
  STATIONS.forEach((_, i) => {
    data[i] = generateTidalData(i);
  });
  return data;
}

/* ═══════════════════════════════════════════════════
   ERROR BANNER HELPERS
═══════════════════════════════════════════════════ */
function showErrorBanner(msg) {
  const banner = document.getElementById('error-banner');
  const msgEl  = document.getElementById('error-banner-msg');
  if (!banner) return;
  if (msg) msgEl.textContent = msg;
  banner.classList.add('visible');
}

function hideErrorBanner() {
  const banner = document.getElementById('error-banner');
  if (banner) banner.classList.remove('visible');
}

/* ═══════════════════════════════════════════════════
   API FETCH
═══════════════════════════════════════════════════ */
/**
 * Merge an incremental (`since=`) response into the last full payload.
 * Rows already held are skipped by `srv` (the append instant), so overlapping
 * polls never double-count. Rows of one batch upload can share the same `srv`,
 * so the rows inside one response are never compared with each other. The per-sensor window is capped at
 * DASHBOARD_READ_LIMIT by dropping the oldest (parseApiData keeps the array
 * chronological, so the front IS the oldest).
 */
function mergeIncremental(delta) {
  const base = g_rawApi;
  Object.keys(delta).forEach(k => {
    if (k !== 'sensors' && k !== 'cursor' && k !== 'partial') base[k] = delta[k];   // fresh station meta
  });
  const dsensors = delta.sensors || {};
  Object.keys(dsensors).forEach(id => {
    const inc = dsensors[id];
    if (!base.sensors[id]) { base.sensors[id] = inc; return; }
    const tgt  = base.sensors[id];
    tgt.readings = tgt.readings || [];
    const seen = new Set(tgt.readings.map(r => r.srv).filter(Boolean));
    (inc.readings || []).forEach(r => {
      if (r.srv && seen.has(r.srv)) return;
      tgt.readings.push(r);
    });
    if (tgt.readings.length > DASHBOARD_READ_LIMIT) {
      tgt.readings.splice(0, tgt.readings.length - DASHBOARD_READ_LIMIT);
    }
  });
  if (delta.cursor) g_cursor = delta.cursor;
  return base;
}

async function fetchData() {
  if (!GAS_API_URL || GAS_API_URL === "YOUR_WEB_APP_URL_HERE") {
    return null;
  }
  // Ask the Apps Script for the recent readings (read endpoint), not the
  // bare write endpoint (which would just return {ok:true,msg:'alive'}).
  // After the first full read, poll incrementally: only rows appended since
  // the cursor, from a small tail window.
  const canIncr = !!(g_rawApi && g_cursor);
  const url = GAS_API_URL + (GAS_API_URL.indexOf('?') >= 0 ? '&' : '?') +
              'read=1&n=' + encodeURIComponent(canIncr ? DASHBOARD_INCR_N : g_readN) +
              (canIncr ? '&since=' + encodeURIComponent(g_cursor) : '');
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      // GAS returns HTTP 200 even for backend failures — the body carries
      // {ok:false,error:...}. Treating that as success would also CLEAR the
      // error banner while silently falling back to stale/sim data.
      if (data && data.ok === false) {
        throw new Error(data.error ? String(data.error) : T('errBackend'));
      }
      hideErrorBanner();
      if (canIncr) {
        // The cursor fell outside the backend's tail window (long outage on
        // this client) — a merge would leave a hole, so do one full read.
        if (data.partial) { g_rawApi = null; g_cursor = null; return fetchData(); }
        return mergeIncremental(data);
      }
      g_rawApi = data;
      g_cursor = data.cursor || null;
      return data;
    } catch (e) {
      console.error(`API fetch failed (attempt ${attempt}/2):`, e);
      if (attempt < 2) { await new Promise(r => setTimeout(r, 2000)); continue; }
      showErrorBanner(T('errFetch', { msg: e.message }));
      return null;
    }
  }
  return null;
}

/**
 * Normalise any timestamp the GAS/Arduino may send into "YYYY-MM-DDTHH:mm:ss".
 * Seconds are KEPT: at the 60 s cadence a live reading and a flushed
 * backlog reading can land in the same minute, and minute-truncation made
 * them indistinguishable (identical keys, zero elapsed time).
 * Handles:
 *   "2026-06-06 5:33:15"  → "2026-06-06T05:33:15"  (space sep + single-digit hour)
 *   "2026-06-06 05:33:15" → "2026-06-06T05:33:15"  (space sep, zero-padded)
 *   "2026-06-06T05:33:15" → "2026-06-06T05:33:15"  (already T-sep)
 *   "2026-06-06T05:33"    → "2026-06-06T05:33:00"  (no seconds → :00)
 *   ""  / null / garbage  → ""
 */
function normaliseTs(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const t     = raw.trim().replace(' ', 'T');
  const tIdx  = t.indexOf('T');
  if (tIdx === -1) return t.substring(0, 10);
  const date  = t.substring(0, tIdx);
  const parts = t.substring(tIdx + 1).split(':');
  const hh    = (parts[0] || '00').padStart(2, '0');
  const mm    = (parts[1] || '00').padStart(2, '0');
  // Strip a trailing zone/offset ("15+08:00" → "15") and keep two digits.
  const ss    = String(parts[2] || '00').substring(0, 2).padStart(2, '0');
  return `${date}T${hh}:${mm}:${ss}`;
}

// The node's "no reading" placeholders (−999 °C, −1 %) are never data — even
// from an older backend or a cached payload that still passes them through.
function cleanTemp(v)  { const n = (v === null || v === undefined || v === '') ? NaN : Number(v); return (isNaN(n) || n <= -100) ? null : n; }
function cleanHumid(v) { const n = (v === null || v === undefined || v === '') ? NaN : Number(v); return (isNaN(n) || n < 0)      ? null : n; }

/**
 * One station's chart series from its (chronological) readings — the arrays
 * every chart, card and export works from. Pure: no DOM, no globals, so the
 * raw read and the long-window (bucket-mean) read build identical shapes.
 */
function buildSeries(readings, opts) {
  opts = opts || {};
  // Full "YYYY-MM-DDTHH:mm:ss" — preserves the date for multi-day filtering
  const timestamps = readings.map(r => normaliseTs(r.timestamp));

  // Chart labels: "HH:MM", but "DD/MM HH:MM" on the first point and at every
  // day change — a window spanning several days is otherwise ambiguous. A
  // multi-week series (opts.dateLabels) dates every point: the axis only shows
  // a dozen ticks, and they rarely land on a day change.
  const labels = timestamps.map((ts, i) => {
    if (ts.length < 16) return ts;
    const hhmm = ts.substring(11, 16);
    const day  = ts.substring(0, 10);
    const prev = i > 0 ? timestamps[i - 1].substring(0, 10) : null;
    return (opts.dateLabels || day !== prev) ? `${ts.substring(8, 10)}/${ts.substring(5, 7)} ${hhmm}` : hhmm;
  });

  // Untouched source timestamps ("YYYY-MM-DDTHH:mm:ss+08:00", full seconds +
  // explicit offset). normaliseTs above drops the offset for chart labels —
  // fine for display, but the CSV export must NOT use that lossy form: a
  // zone-less string makes `new Date()` browser-timezone-dependent.
  const rawTimestamps = readings.map(r => String(r.timestamp || ''));

  const values = readings.map(r => {
    const v = r.finalReading ?? r.waterLevel ?? r.emaDist ?? null;
    // Treat the -1 sentinel (and any invalid negative) as a gap, not a dip.
    return (v === null || v < -0.5) ? null : v;
  });

  // Latest temperature and humidity (KPI cards)
  const latestReading = readings.length ? readings[readings.length - 1] : null;
  const latestTemp    = latestReading ? cleanTemp(latestReading.temp ?? latestReading.temperature ?? null) : null;
  const latestHumid   = latestReading ? cleanHumid(latestReading.humidity ?? latestReading.hum ?? null) : null;

  // Full time-series for the env charts
  const tempValues  = readings.map(r => cleanTemp(r.temp ?? r.temperature ?? null));
  const humidValues = readings.map(r => cleanHumid(r.humidity ?? r.hum ?? null));

  // Per-reading QC (survey-grade export/badge): RTC-valid flag, burst
  // std-dev (cm) and survey-mode tag. Absent on sim data → nulls.
  const rvFlags  = readings.map(r => (r.rv === undefined || r.rv === null) ? null : Number(r.rv));
  // Optional extras (node >= 1.2.9): tilt from vertical (deg), station pressure (hPa).
  const tiltValues = readings.map(r => (r.tilt === undefined || r.tilt === null) ? null : Number(r.tilt));
  const presValues = readings.map(r => (r.pres === undefined || r.pres === null) ? null : Number(r.pres));
  const sdValues = readings.map(r => (r.sd === undefined) ? null : r.sd);
  const smFlags  = readings.map(r => (r.sm === undefined) ? null : Number(r.sm));
  // Dual-sensor build (node >= 1.2.10): the ultrasonic's level on the same
  // datum (m) and which sensor fed the primary level. Absent on older rows.
  const usValues    = readings.map(r => (r.usl === undefined || r.usl === null) ? null : Number(r.usl));
  const sensorNames = readings.map(r => r.sn || null);

  return { labels, values, timestamps, rawTimestamps, latestTemp, latestHumid,
           tempValues, humidValues, rvFlags, sdValues, smFlags, tiltValues, presValues,
           usValues, sensorNames };
}

/* ═══════════════════════════════════════════════════
   LONG WINDOWS (7H / 15H / 30H / Semua)
   The raw read is capped at DASHBOARD_READ_LIMIT rows (≈21 hours at one
   reading per 15 s), so windows longer than that come from the backend's
   bucket-mean read (?read=1&days=31&bucket=600 → 10-minute means). Real
   station (index 0) only; fetched on demand, refreshed at most every
   LONG_REFRESH_MS, and never mixed into the raw series (cards, exports and
   the live poll keep working from the raw readings).
═══════════════════════════════════════════════════ */
const LONG_DAYS       = 31;
const LONG_BUCKET_S   = 600;
const LONG_REFRESH_MS = 10 * 60 * 1000;
const g_long = { series: null, fetchedAt: 0, loading: null, unsupported: false, failed: false };

/** Fetch (or refresh) the long-window series. Resolves true when one is available. */
function ensureLongData(force) {
  const usingApi = GAS_API_URL && GAS_API_URL !== "YOUR_WEB_APP_URL_HERE";
  if (!usingApi || !(STATIONS[0] && STATIONS[0].isIoT) || g_long.unsupported) return Promise.resolve(false);
  if (!force && g_long.series && Date.now() - g_long.fetchedAt < LONG_REFRESH_MS) return Promise.resolve(true);
  if (g_long.loading) return g_long.loading;
  g_long.loading = (async () => {
    try {
      const url = GAS_API_URL + (GAS_API_URL.indexOf('?') >= 0 ? '&' : '?') +
                  'read=1&days=' + LONG_DAYS + '&bucket=' + LONG_BUCKET_S;
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && data.ok === false) throw new Error(data.error ? String(data.error) : 'backend');
      // An older backend ignores days= and answers with raw rows (no `agg`):
      // don't mistake those for 10-minute means — just stay on the raw data.
      if (!data || data.agg === undefined) { g_long.unsupported = true; return false; }
      const sensors = data.sensors || {};
      const s1 = sensors['1'] || Object.values(sensors).find(x => Number(x.id) === 1) || null;
      const readings = (s1 && s1.readings) ? s1.readings.slice() : [];
      readings.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
      g_long.series = readings.length ? Object.assign(buildSeries(readings, { dateLabels: true }), { aggS: Number(data.agg) || LONG_BUCKET_S }) : null;
      g_long.fetchedAt = Date.now();
      g_long.failed = false;
      return !!g_long.series;
    } catch (e) {
      console.error('Long-window fetch failed:', e);
      g_long.failed = true;
      return false;
    } finally {
      g_long.loading = null;
    }
  })();
  return g_long.loading;
}

/** The long-window series for a station, when one is loaded. */
function longSeriesFor(idx) {
  return (idx === 0 && STATIONS[0].isIoT && g_long.series && g_long.series.values.length) ? g_long.series : null;
}

/** Does the current window need data older than the raw read holds? */
function windowNeedsLong(idx) {
  const d = allData && allData[idx];
  if (idx !== 0 || !d || !STATIONS[0].isIoT) return false;
  const rawFirst = (d.timestamps && d.timestamps.length) ? d.timestamps[0].substring(0, 16) : null;
  if (chartFilter.dtFrom) return !!rawFirst && chartFilter.dtFrom < rawFirst;
  return chartFilter.preset === 'all';
}

/**
 * The series the CHARTS draw for a station: the raw readings, or — when the
 * window reaches back before the first raw reading and the long-window read
 * has more history — its 10-minute means. Cards, the connectivity panel and
 * the CSV export always use the raw series.
 */
function chartSeriesFor(idx) {
  const d = allData[idx];
  const L = longSeriesFor(idx);
  if (!L || !windowNeedsLong(idx)) return d;
  const rawFirst  = (d.timestamps && d.timestamps.length) ? d.timestamps[0] : null;
  const longFirst = L.timestamps.length ? L.timestamps[0] : null;
  return (rawFirst && longFirst && longFirst < rawFirst) ? L : d;
}

/** Kick off the long-window read if the window needs it; re-render when it lands. */
function maybeLoadLong() {
  if (!windowNeedsLong(activeStation)) return;
  if (longSeriesFor(activeStation) && Date.now() - g_long.fetchedAt < LONG_REFRESH_MS) return;
  const wasLoading = !!g_long.loading;
  ensureLongData().then(ok => {
    if (ok && allData) {
      if (CAL.open) { calendarSetData(calendarTimestamps()); calRender(); }
      if (windowNeedsLong(activeStation)) updateDashboard(activeStation);
    } else if (g_lastSpan) {
      updateWindowSpan(g_lastSpan.ts, g_lastSpan.n, g_lastSpan.aggS);   // show "older script" / failure note
    }
  });
  if (!wasLoading && g_lastSpan) updateWindowSpan(g_lastSpan.ts, g_lastSpan.n, g_lastSpan.aggS);   // "loading…"
}

/** Calendar days: the raw readings plus, when loaded, the long window's. */
function calendarTimestamps() {
  const d = activeSeries();
  const raw = (d && d.timestamps) ? d.timestamps : [];
  const L = longSeriesFor(activeStation);
  return L ? L.timestamps.concat(raw) : raw;
}

function parseApiData(raw) {
  // GAS response format:
  // { sensors: { "1": { id, name, type, location, readings: [...] }, "2": {...}, ... } }
  // Each reading: { timestamp, finalReading, waterLevel, temp, humidity, status, ... }
  // We map sensor id (1-based) → dashboard index (0-based).
  if (!raw || !raw.sensors) return null;

  // Station metadata (datum + offsets + survey mode) rides along with reads.
  if (raw.datum_cm !== undefined) {
    g_stationMeta = {
      datum_cm:       (raw.datum_cm === null) ? null : Number(raw.datum_cm),
      cd_off:         Number(raw.chart_datum_offset_cm) || 0,
      msl_off:        Number(raw.msl_offset_cm) || 0,
      survey_mode:    Number(raw.survey_mode) ? 1 : 0,
      benchmark_id:   String(raw.benchmark_id || ''),
      levelling_date: String(raw.levelling_date || ''),
      max_sd_cm:      Number(raw.survey_max_sd_cm) || 0,
      max_skew_s:     Number(raw.max_clock_skew_s) || 0
    };
  }

  const data = {};
  const keys = Object.keys(raw.sensors);
  if (keys.length === 0) return null;

  // The sheet is APPEND-ordered, not time-ordered: the node's SD queue and the
  // gateway's flash buffer both backfill late after an outage. Sort every
  // sensor's readings chronologically so the chart x-axis is monotonic and
  // "latest reading" is truly the newest — the connectivity panel and KPI
  // cards all read from these arrays too. The backend emits every timestamp
  // as "YYYY-MM-DDTHH:MM:SS+08:00"; with one shared format+zone the
  // fixed-width strings compare lexicographically = chronologically.
  keys.forEach(key => {
    const s = raw.sensors[key];
    if (s && Array.isArray(s.readings)) {
      s.readings.sort((a, b) =>
        String(a.timestamp || '').localeCompare(String(b.timestamp || '')));
    }
  });

  keys.forEach(key => {
    const sensor   = raw.sensors[key];
    // Convert 1-based sensor id → 0-based dashboard index. Fall back to the
    // (numeric) object key if `id` is missing/non-numeric, so a malformed row
    // can't write to data[NaN] and vanish from the dashboard.
    const rawId    = Number(sensor.id);
    const idx      = (Number.isFinite(rawId) ? rawId : Number(key)) - 1;
    if (!Number.isFinite(idx) || idx < 0) return;  // unusable id — skip
    data[idx] = buildSeries(sensor.readings || []);
  });

  // ── Update connectivity panel for the real station (sensor id 1) ──────────
  const s1 = Object.values(raw.sensors).find(s => s.id === 1 || s.type === 'real');
  updateConnectivityPanel(s1 ? (s1.readings || []) : []);

  // Return null if we got an empty dataset (all sensors had 0 readings)
  const hasData = Object.values(data).some(d => d.values.length > 0);
  return hasData ? data : null;
}

/* ═══════════════════════════════════════════════════
   FILTER HELPER — applies chartFilter to raw data
═══════════════════════════════════════════════════ */
/**
 * Returns { labels, values, timestamps } after applying:
 *   1. Datetime range (dtFrom / dtTo)  — filters by timestamp string
 *   2. Point count cap (maxPts)        — keeps the N most-recent remaining points
 *
 * Each label is "HH:mm" and each timestamps[i] is a Date object built from
 * today's date combined with the label (good enough for 24 h windows).
 * When the API is live, labels come from the server; for sim data labels are
 * already "HH:mm" strings generated relative to now.
 */
// capPts: the newest-N cap for the no-range case (default chartFilter.maxPts,
// which counts RAW readings — a long-window series passes its own length).
function getFilteredData(rawLabels, rawValues, rawTimestamps, capPts) {
  let labels     = rawLabels.slice();
  let values     = rawValues.slice();
  let timestamps = rawTimestamps ? rawTimestamps.slice() : rawLabels.slice();

  const hasFilter = !!(chartFilter.dtFrom || chartFilter.dtTo);

  // ── Step 1: timestamp range filter ────────────────────────────────────────
  // Uses the stored "YYYY-MM-DDTHH:mm" strings — lexicographic = chronological.
  if (hasFilter) {
    const fromStr = chartFilter.dtFrom || null;  // "YYYY-MM-DDTHH:mm" or null
    const toStr   = chartFilter.dtTo   || null;
    const filtered = timestamps.reduce((acc, ts, i) => {
      const tsMin  = ts.substring(0, 16);            // "YYYY-MM-DDTHH:mm" — same resolution as the pickers
      const inFrom = !fromStr || tsMin >= fromStr;
      const inTo   = !toStr   || tsMin <= toStr;
      if (inFrom && inTo) acc.push({ lbl: labels[i], val: values[i], ts });
      return acc;
    }, []);
    labels     = filtered.map(f => f.lbl);
    values     = filtered.map(f => f.val);
    timestamps = filtered.map(f => f.ts);
  }

  // ── Step 2: point count cap ────────────────────────────────────────────────
  // Skip when a filter is active — the range defines the window.
  if (!hasFilter) {
    const n = Math.max(1, Math.min(capPts || chartFilter.maxPts, labels.length));
    labels     = labels.slice(-n);
    values     = values.slice(-n);
    timestamps = timestamps.slice(-n);
  }

  return { labels, values, timestamps };
}

// Apply the SAME window rule as getFilteredData() to a parallel per-reading
// series (temperature, humidity, ultrasonic level…): the date range when one
// is set, otherwise the newest-N cap. Returns [] when the series doesn't line
// up with the readings (caller falls back to the unfiltered array).
function alignToFilter(arr, rawLabels, rawTs, capPts) {
  if (!arr || arr.length !== rawLabels.length) return [];
  const hasFilter = !!(chartFilter.dtFrom || chartFilter.dtTo);
  if (!hasFilter) {
    const n = Math.max(1, Math.min(capPts || chartFilter.maxPts, arr.length));
    return arr.slice(-n);
  }
  const fromStr = chartFilter.dtFrom || null;
  const toStr   = chartFilter.dtTo   || null;
  const out = [];
  rawTs.forEach((ts, i) => {
    const tsMin = ts.substring(0, 16);
    if ((!fromStr || tsMin >= fromStr) && (!toStr || tsMin <= toStr)) out.push(arr[i]);
  });
  return out;
}

/* ═══════════════════════════════════════════════════
   CHART RENDERING
═══════════════════════════════════════════════════ */
/**
 * Detect anomalies in a value series using the IQR method.
 * Returns an array of booleans (true = anomaly) the same length as values.
 * A value is anomalous if it jumps more than MAX_JUMP_M metres in one step
 * OR falls outside [Q1 - 3*IQR, Q3 + 3*IQR].
 */
function detectAnomalies(values, timestamps) {
  // Rate threshold (m/min) instead of a per-step jump — correct whatever the
  // spacing (60 s normal, 30 s survey, plus gaps and backlog catch-up).
  // 0.05 m/min ≈ 0.5 m per 10 min.
  const MAX_RATE_M_PER_MIN = 0.05;
  const flags = new Array(values.length).fill(false);
  if (values.length < 4) return flags;

  // IQR bounds (distribution-based — independent of sampling interval)
  const sorted = [...values].filter(v => v !== null && !isNaN(v)).sort((a, b) => a - b);
  if (sorted.length < 4) return flags;
  const q1  = sorted[Math.floor(sorted.length * 0.25)];
  const q3  = sorted[Math.floor(sorted.length * 0.75)];
  const iqr = q3 - q1;
  const lo  = q1 - 3 * iqr;
  const hi  = q3 + 3 * iqr;

  let prevIdx = -1;   // last VALID index (skips gaps)
  values.forEach((v, i) => {
    if (v === null || isNaN(v)) return;
    if (v < lo || v > hi) { flags[i] = true; prevIdx = i; return; }   // IQR outlier
    if (prevIdx >= 0) {
      let mins = 10;   // fallback when timestamps are unavailable
      if (timestamps && timestamps[i] && timestamps[prevIdx]) {
        const dt = (new Date(timestamps[i]).getTime() -
                    new Date(timestamps[prevIdx]).getTime()) / 60000;
        if (dt > 0.1) mins = dt;
      }
      if (Math.abs(v - values[prevIdx]) / mins > MAX_RATE_M_PER_MIN) flags[i] = true;
    }
    prevIdx = i;
  });
  return flags;
}

/* ═══════════════════════════════════════════════════
   HARMONIC TIDE FIT (least-squares) — measured vs predicted
   Fits mean + M2/S2/K1/O1 to the timestamped data and returns a
   predicted series + RMS residual (≈ storm-surge / model error).
═══════════════════════════════════════════════════ */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.slice().concat(b[i]));   // augmented
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++)
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;          // singular
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
    }
  }
  return M.map(row => row[n]);
}

function harmonicFit(values, timestamps) {
  if (!timestamps || timestamps.length !== values.length) return null;
  const HOUR = 3600 * 1000;

  const ts = [], ys = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i], t = new Date(timestamps[i]).getTime();
    if (v !== null && !isNaN(v) && !isNaN(t)) { ts.push(t); ys.push(v); }
  }
  if (ys.length < 12) return null;
  const spanH = (ts[ts.length - 1] - ts[0]) / HOUR;
  if (spanH < 6) return null;   // too short to fit tides

  // Fit only constituents the window can tell apart (Rayleigh criterion: two
  // frequencies separate after 1/|f1 − f2| of record — M2/S2 ≈ 14.8 days,
  // K1/O1 ≈ 13.7 days, M2/K1 ≈ 1.1 days). Unresolvable pairs make the normal
  // equations near-singular: huge, cancelling amplitudes and a meaningless fit.
  const periods = spanH >= 15 * 24 ? [12.4206, 12.0, 23.9345, 25.8194]   // M2 S2 K1 O1
                : spanH >= 26      ? [12.4206, 23.9345]                  // M2 K1
                :                    [12.4206];                          // M2
  const omegas = periods.map(h => 2 * Math.PI / (h * HOUR));

  const ncol = 1 + 2 * omegas.length;
  const t0 = ts[0];
  const designRow = (t) => {
    const r = [1];
    for (const w of omegas) { r.push(Math.cos(w * (t - t0))); r.push(Math.sin(w * (t - t0))); }
    return r;
  };

  const XtX = Array.from({ length: ncol }, () => new Array(ncol).fill(0));
  const Xty = new Array(ncol).fill(0);
  for (let k = 0; k < ts.length; k++) {
    const r = designRow(ts[k]);
    for (let a = 0; a < ncol; a++) {
      Xty[a] += r[a] * ys[k];
      for (let b = 0; b < ncol; b++) XtX[a][b] += r[a] * r[b];
    }
  }
  const c = solveLinear(XtX, Xty);
  if (!c) return null;

  const pred = timestamps.map(tsStr => {
    const t = new Date(tsStr).getTime();
    if (isNaN(t)) return null;
    const r = designRow(t);
    let y = 0; for (let a = 0; a < ncol; a++) y += r[a] * c[a];
    return Math.round(y * 1000) / 1000;
  });

  let sse = 0, n = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== null && !isNaN(values[i]) && pred[i] !== null) {
      const e = values[i] - pred[i]; sse += e * e; n++;
    }
  }
  return { pred, rms: n ? Math.sqrt(sse / n) : null };
}

// Build the annotation set for the main chart: vertical-datum planes (CD/MSL,
// drawn only when a non-zero offset is configured in the Config tab — they sit
// at gauge height = −offset, since the offsets are "gauge zero above datum")
// and High/Low-water markers for the displayed window. Requires the
// chartjs-plugin-annotation script loaded in <head>.
function buildMainChartAnnotations(values, labels, xs, yRange) {
  const ann = {}, th = chartTheme();

  const mkDatumLine = (offCm, name) => ({
    type: 'line',
    yMin: -offCm / 100, yMax: -offCm / 100,
    borderColor: th.us,
    borderWidth: 1.2,
    borderDash: [8, 5],
    label: {
      display: true, content: name, position: 'start',
      font: { size: 12, family: CHART_FONT, weight: '700' },
      backgroundColor: th.surface, color: th.tick,
      padding: { x: 4, y: 2 },
    },
  });
  if (g_stationMeta.cd_off)  ann.cdLine  = mkDatumLine(g_stationMeta.cd_off,  'CD');
  if (g_stationMeta.msl_off) ann.mslLine = mkDatumLine(g_stationMeta.msl_off, 'MSL');

  // High / Low water of the displayed series — outlier-rejected, and only
  // drawn when the window actually spans a tide (#2): on a flat record the
  // "HW/LW" of a 5 cm wiggle is noise wearing a label.
  const okMask = robustInlierMask(values, 6, TIDE_MIN_RANGE_M);
  let hi = -Infinity, lo = Infinity, hiI = -1, loI = -1;
  values.forEach((v, i) => {
    if (!okMask[i]) return;
    if (v > hi) { hi = v; hiI = i; }
    if (v < lo) { lo = v; loI = i; }
  });
  if (hiI >= 0 && loI >= 0 && hiI !== loI && (hi - lo) >= TIDE_MIN_RANGE_M) {
    const plotW = document.getElementById('mainChart').clientWidth - 60, half = 44;
    const xAdj = idx => {                       // slide a label in from the left or right edge
      const left = (xs ? (xs[idx] - xs[0]) / ((xs[xs.length - 1] - xs[0]) || 1) : idx / Math.max(1, values.length - 1)) * plotW;
      return Math.max(0, half - left) - Math.max(0, half - (plotW - left));
    };
    const mkTideLabel = (idx, val, tag, colour, bg, yAdj) => ({
      type: 'label',
      xValue: xs ? xs[idx] : idx, yValue: val, yAdjust: yAdj, xAdjust: xAdj(idx),
      content: [`${tag} ${val.toFixed(3)} m`, labels[idx] || ''],
      font: { size: 12, family: CHART_FONT, weight: '700' },
      color: colour, backgroundColor: bg, padding: 3, borderRadius: 4,
    });
    // Put a label on the inner side of its point when the chart edge is too close to fit it.
    const plotPx = document.getElementById('mainChart').clientHeight - 45;
    const room = m => (m / (yRange.max - yRange.min)) * plotPx >= 40;
    ann.hw = mkTideLabel(hiI, hi, T('hwTag'), th.ink, th.surface, room(yRange.max - hi) ? -20 : 24);
    ann.lw = mkTideLabel(loI, lo, T('lwTag'), th.ink, th.surface, room(lo - yRange.min) ? 20 : -24);
  }
  return ann;
}

/**
 * Largest-Triangle-Three-Buckets: indices of about `target` points that keep
 * the line's shape (peaks, troughs), always including the first and last.
 * x = index — readings are near-uniform in time. A bucket holding a gap (null)
 * also keeps one null so the drawn line still breaks there. null = no thinning.
 */
function lttbIndices(values, target) {
  const n = values.length;
  if (n <= target || target < 3) return null;
  const ok = i => values[i] !== null && values[i] !== undefined && !isNaN(values[i]);
  const out = [0];
  const size = (n - 2) / (target - 2);
  let a = 0;                                    // last selected index
  for (let b = 0; b < target - 2; b++) {
    const start = Math.floor(b * size) + 1;
    const end   = Math.min(Math.floor((b + 1) * size) + 1, n - 1);
    // Average of the NEXT bucket — the third corner of each triangle.
    const nStart = end, nEnd = Math.min(Math.floor((b + 2) * size) + 1, n);
    let ax = 0, ay = 0, cnt = 0;
    for (let i = nStart; i < nEnd; i++) if (ok(i)) { ax += i; ay += values[i]; cnt++; }
    if (cnt) { ax /= cnt; ay /= cnt; } else { ax = nEnd - 1; ay = ok(a) ? values[a] : 0; }
    let best = -1, bestArea = -1, gap = -1;
    const pa = ok(a) ? values[a] : ay;
    for (let i = start; i < end; i++) {
      if (!ok(i)) { if (gap < 0) gap = i; continue; }
      const area = Math.abs((a - ax) * (values[i] - pa) - (a - i) * (ay - pa));
      if (area > bestArea) { bestArea = area; best = i; }
    }
    if (gap >= 0) out.push(gap);
    if (best >= 0) { out.push(best); a = best; }
  }
  out.push(n - 1);
  return Array.from(new Set(out)).sort((x, y) => x - y);
}

// Y-axis bounds for the main chart, taken from the primary water level alone.
// Left to Chart.js, the axis spans EVERY dataset: one stray ultrasonic echo
// (3.4 m beside a 1.6 m radar level, drawn as an invisible lone point) or a
// handling spike while mounting stretched it to 4 m and flattened the tide
// into a line. The range is the outlier-rejected level (the same mask the
// HW/LW labels use) plus any configured datum planes, padded and rounded out
// to a tidy tick step. Points outside it are clipped; anomaly counts and the
// drag-selection statistics still use the full series.
function levelAxisRange(values) {
  const mask = robustInlierMask(values, 6, TIDE_MIN_RANGE_M);
  let lo = Infinity, hi = -Infinity;
  values.forEach((v, i) => {
    if (!mask[i]) return;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  });
  if (!Number.isFinite(lo)) return { min: undefined, max: undefined };
  [g_stationMeta.cd_off, g_stationMeta.msl_off].forEach(off => {
    if (off) { lo = Math.min(lo, -off / 100); hi = Math.max(hi, -off / 100); }
  });
  const pad  = Math.max((hi - lo) * 0.08, 0.005);
  const raw  = (hi - lo + 2 * pad) / 8;
  const mag  = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].find(m => m * mag >= raw) * mag;
  const r    = v => Math.round(v * 1e6) / 1e6;   // drop float dust (1.5800000001)
  return { min: r(Math.floor((lo - pad) / step) * step),
           max: r(Math.ceil((hi + pad) / step) * step) };
}

// Tick text: 2 decimals normally, 3 when the axis spans under 5 cm so
// millimetre ticks don't all read "1.62 m".
function levelTick(v) {
  return v.toFixed((this.max - this.min) < 0.05 ? 3 : 2) + ' m';
}

// The main chart draws at most this many points; lttbIndices() thins longer
// windows first (keeping every anomaly), so Chart.js's own decimation is off.
const MAIN_CHART_MAX_PTS = 600;

// Extra lines and marks on the main chart. All off at first, so the tide itself is what you see; the choice is remembered.
let g_show = { avg: false, model: false, us: false, anom: false };
try { Object.assign(g_show, JSON.parse(localStorage.getItem('kabstar_show') || '{}')); } catch (e) {}
function toggleSeries(k) {
  g_show[k] = !g_show[k];
  try { localStorage.setItem('kabstar_show', JSON.stringify(g_show)); } catch (e) {}
  syncChips();
  updateDashboard(activeStation);
}
function syncChips() { document.querySelectorAll('.chip[data-series]').forEach(b => b.setAttribute('aria-pressed', String(!!g_show[b.dataset.series]))); }

/** Colours the charts use for the current light/dark theme. */
function chartTheme() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const c = dark
    ? { line: '#58c3c9', rgb: '88,195,201', grid: 'rgba(255,255,255,0.07)', tick: '#9db8b8', soft: '157,184,184', ink: '#e8f3f2', surface: 'rgba(18,35,38,0.92)', model: '#e39a4a', red: '#ff9a8f' }
    : { line: '#0a6b78', rgb: '10,107,120', grid: 'rgba(12,34,38,0.07)', tick: '#4f676b', soft: '79,103,107', ink: '#0c2226', surface: 'rgba(255,255,255,0.92)', model: '#b8650a', red: '#b3261e' };
  return Object.assign(c, { fillTop: `rgba(${c.rgb},0.24)`, fillBot: `rgba(${c.rgb},0.02)`, us: `rgba(${c.soft},0.85)`,
    usSolid: c.tick, usFillTop: `rgba(${c.soft},0.2)`, usFillBot: `rgba(${c.soft},0.01)` });
}

/** Epoch ms of a Malaysia-local "YYYY-MM-DDTHH:mm[:ss]" stamp, NaN if unusable. */
function mytMs(ts) {
  if (!ts || ts.length < 16) return NaN;
  return Date.parse(ts.slice(0, 16) + ':' + (ts.length >= 19 ? ts.slice(17, 19) : '00') + '+08:00');
}

// Tick spacing for a time axis: the first step giving at most `maxTicks` ticks.
const TIME_STEPS_MS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080]
  .map(m => m * 60000);
function timeTickStep(spanMs, maxTicks) {
  return TIME_STEPS_MS.find(s => spanMs / s <= maxTicks) || TIME_STEPS_MS[TIME_STEPS_MS.length - 1];
}

/** Axis label for an instant, in Malaysia time, sized to the window span. */
function fmtAxisTime(ms, spanMs) {
  const d  = new Date(ms + MYT_OFFSET_MS);
  const p  = n => String(n).padStart(2, '0');
  const hm = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  const dm = p(d.getUTCDate()) + '/' + p(d.getUTCMonth() + 1);
  if (spanMs > 3 * 86400000) return dm;
  if (spanMs > 18 * 3600000) return [hm, dm];
  return hm;
}

/**
 * Linear x-axis config that reads as a time axis: ticks on round Malaysia-time
 * boundaries (built in afterBuildTicks), labelled by fmtAxisTime. With xs = null
 * (no usable timestamps) it falls back to the point index and its label.
 */
function timeAxisX(xs, labels, theme) {
  const timed = !!xs;
  const min = timed ? xs[0] : 0;
  const max = timed ? xs[xs.length - 1] : Math.max(0, labels.length - 1);
  const span = Math.max(1, max - min);
  const maxTicks = window.innerWidth < 600 ? 5 : 10;
  return {
    type: 'linear',
    min, max,
    grid: { color: theme.grid, drawBorder: false },
    afterBuildTicks: (axis) => {
      if (!timed) return;
      const step = timeTickStep(span, maxTicks);
      const off  = MYT_OFFSET_MS;
      const ticks = [];
      for (let t = Math.ceil((min + off) / step) * step - off; t <= max; t += step) ticks.push({ value: t });
      axis.ticks = ticks;
    },
    ticks: {
      color: theme.tick,
      font: { size: 12, family: CHART_FONT },
      maxRotation: 0,
      autoSkip: !timed,
      maxTicksLimit: maxTicks,
      callback: (v) => timed ? fmtAxisTime(v, span) : (labels[Math.round(v)] || ''),
    },
  };
}

/**
 * Lines break across real outages: consecutive points farther apart than this
 * are not joined. 3x the typical interval, never under 10 minutes.
 */
function gapSpanMs(xs) {
  if (!xs || xs.length < 3) return 10 * 60000;
  const d = [];
  for (let i = 1; i < xs.length; i++) d.push(xs[i] - xs[i - 1]);
  d.sort((a, b) => a - b);
  return Math.max(10 * 60000, 3 * d[Math.floor(d.length / 2)]);
}

function renderMainChart(labels, values, mean, prediction, timestamps, usValues) {
  const ctx = document.getElementById('mainChart').getContext('2d');
  const th  = chartTheme();
  // Ultrasonic cross-check series (dual-sensor nodes): drawn only when the
  // window actually has some, so single-sensor stations see no change.
  let usSeries = usValues || [];
  const hasUs  = usSeries.some(v => v !== null && v !== undefined);

  // Compute average
  const validVals = values.filter(v => v !== null && !isNaN(v));
  const computedAvg = validVals.length > 0
    ? validVals.reduce((a, b) => a + b, 0) / validVals.length
    : mean;

  // Anomaly detection on the FULL series (counts and flags stay exact)
  let anomalyFlags = detectAnomalies(values, timestamps);
  const anomalyCount = anomalyFlags.filter(Boolean).length;
  const yRange = levelAxisRange(values);   // full series, before thinning
  const nOff = values.filter(v => v !== null && !isNaN(v) && (v > yRange.max || v < yRange.min)).length;
  const offEl = document.getElementById('chart-offscale');
  if (offEl) { offEl.hidden = !nOff; offEl.textContent = nOff ? T('offScale', { n: nOff }) : ''; }
  const modelEl = document.getElementById('legend-model'), usEl = document.getElementById('legend-us');
  if (modelEl) modelEl.hidden = !(prediction && prediction.length);
  if (usEl) usEl.hidden = !hasUs;

  // Thin long windows before drawing — every anomaly point is kept so it still
  // shows. `full` keeps the original arrays for exact drag-selection stats.
  const full = { values, idx: null };
  let idx = lttbIndices(values, MAIN_CHART_MAX_PTS);
  if (idx) {
    anomalyFlags.forEach((f, i) => { if (f) idx.push(i); });
    idx = Array.from(new Set(idx)).sort((x, y) => x - y);
    const pick = arr => (arr && arr.length === values.length) ? idx.map(i => arr[i]) : arr;
    labels       = pick(labels);
    timestamps   = pick(timestamps);
    prediction   = pick(prediction);
    usSeries     = pick(usSeries);
    anomalyFlags = pick(anomalyFlags);
    values       = pick(values);
    full.idx     = idx;
  }
  g_anomalyFlags = anomalyFlags;   // refresh what the tooltip callbacks see

  // x positions: real time when every point has a usable stamp, so outages
  // show at their true width; otherwise the point index.
  let xs = (timestamps && timestamps.length === values.length) ? timestamps.map(mytMs) : null;
  if (xs && xs.some(x => isNaN(x))) xs = null;
  const X = i => xs ? xs[i] : i;
  const pts = arr => (arr || []).map((y, i) => ({ x: X(i), y: (y === undefined ? null : y) }));
  const spanGaps = xs ? gapSpanMs(xs) : false;

  const avgY = Math.round(computedAvg * 1000) / 1000;
  const avgLine = values.length ? [{ x: X(0), y: avgY }, { x: X(values.length - 1), y: avgY }] : [];
  const showA = g_show.anom;
  const pointColours = values.map((_, i) => (showA && anomalyFlags[i]) ? 'rgba(220,38,38,0.85)' : 'transparent');
  const pointRadii   = values.map((_, i) => (showA && anomalyFlags[i]) ? 3 : 0);
  const pointHoverR  = values.map((_, i) => anomalyFlags[i] ? 5 : 4);

  const emptyEl = document.getElementById('chart-empty');
  if (emptyEl) emptyEl.hidden = validVals.length > 0;
  g_anomalyCount = anomalyCount;
  syncAnomalyLegend(anomalyCount);

  const annotations = buildMainChartAnnotations(values, labels, xs, yRange);

  if (mainChartInstance) {
    mainChartInstance._tsStrings = timestamps || [];   // for drag-zoom
    mainChartInstance._labels    = labels;
    mainChartInstance._full      = full;
    const ds = mainChartInstance.data.datasets;
    ds[0].data = pts(values);
    ds[0].spanGaps = spanGaps;
    ds[0].pointBackgroundColor = pointColours;
    ds[0].pointBorderColor     = pointColours;
    ds[0].pointRadius          = pointRadii;
    ds[0].pointHoverRadius     = pointHoverR;
    ds[1].data = avgLine;
    ds[2].data = prediction ? pts(prediction) : [];
    ds[2].spanGaps = spanGaps;
    ds[1].hidden = !g_show.avg;
    ds[2].hidden = !g_show.model;
    ds[3].data = pts(usSeries);
    ds[3].spanGaps = spanGaps;
    ds[3].hidden = !hasUs || !g_show.us;
    mainChartInstance.options.scales.x = timeAxisX(xs, labels, th);
    mainChartInstance.options.scales.y.min = yRange.min;
    mainChartInstance.options.scales.y.max = yRange.max;
    mainChartInstance.options.plugins.annotation = { annotations };
    const avgEl = document.getElementById('chart-avg-display');
    if (avgEl) avgEl.textContent = (validVals.length && g_show.avg) ? computedAvg.toFixed(3) + ' m' : '';
    // Default update mode, NOT 'active': 'active' is Chart.js's hover
    // transition and resolves every point with its hover style if a refresh
    // lands while the cursor is on the chart.
    mainChartInstance.update();
    return;
  }

  mainChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      datasets: [
        {
          label: T('dsLevel'),
          data: pts(values),
          borderColor: th.line,
          borderWidth: 2,
          pointRadius: pointRadii,
          pointHoverRadius: pointHoverR,
          pointBackgroundColor: pointColours,
          pointBorderColor: pointColours,
          pointHoverBackgroundColor: th.line,
          fill: true,
          spanGaps,          // joins short holes, breaks across real outages
          backgroundColor: (ctx2) => {
            const g = ctx2.chart.ctx.createLinearGradient(0, 0, 0, ctx2.chart.height);
            g.addColorStop(0, th.fillTop);
            g.addColorStop(1, th.fillBot);
            return g;
          },
          tension: 0.3,
          cubicInterpolationMode: 'monotone',   // no overshoot loops at steps
        },
        {
          label: T('dsAvg'),
          data: avgLine,
          hidden: !g_show.avg,
          borderColor: th.us,
          borderWidth: 1.5,
          borderDash: [6, 4],
          pointRadius: 0,
          pointHoverRadius: 0,
          fill: false,
          tension: 0,
        },
        {
          label: T('dsForecast'),
          data: prediction ? pts(prediction) : [],
          hidden: !g_show.model,
          borderColor: th.model,
          borderWidth: 1.4,
          borderDash: [3, 3],
          pointRadius: 0,
          fill: false,
          spanGaps,
          tension: 0.3,
          cubicInterpolationMode: 'monotone',   // no overshoot loops at steps
        },
        {
          label: T('dsUs'),
          data: pts(usSeries),
          hidden: !hasUs || !g_show.us,
          borderColor: th.us,
          borderWidth: 1.4,
          borderDash: [2, 3],
          pointRadius: 0,
          fill: false,
          spanGaps,
          tension: 0.3,
          cubicInterpolationMode: 'monotone',   // no overshoot loops at steps
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      normalized: true,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        decimation: { enabled: false },
        legend: { display: false },
        annotation: { annotations },
        tooltip: {
          backgroundColor: '#0c2f36',
          titleColor: '#9fd8da',
          bodyColor: '#f1f6f6',
          padding: 10,
          filter: (item) => item.datasetIndex !== 1,   // the flat mean line needs no row
          callbacks: {
            // Created ONCE (in-place updates never rebuild them), so they read
            // state stored on the chart / module, not render-time locals.
            title: (items) => {
              if (!items.length) return '';
              const c = items[0].chart;
              const ts = (c._tsStrings || [])[items[0].dataIndex];
              return ts && ts.length >= 16 ? fmtTsLong(ts) : ((c._labels || [])[items[0].dataIndex] || '');
            },
            label: (ctx3) => {
              if (ctx3.datasetIndex === 0) {
                const flag = g_anomalyFlags[ctx3.dataIndex] ? T('ttAnom') : '';
                return `  ${T('ttLevel')}: ${ctx3.parsed.y.toFixed(3)} m${flag}`;
              }
              if (ctx3.datasetIndex === 2) return `  ${T('ttForecast')}: ${ctx3.parsed.y.toFixed(3)} m`;
              if (ctx3.datasetIndex === 3) return `  ${T('ttUs')}: ${ctx3.parsed.y.toFixed(3)} m`;
              return `  ${T('ttAvg')}: ${ctx3.parsed.y.toFixed(3)} m`;
            },
            labelColor: (ctx3) => {
              if (ctx3.datasetIndex === 0 && g_anomalyFlags[ctx3.dataIndex]) {
                return { borderColor: '#dc2626', backgroundColor: '#dc2626' };
              }
              if (ctx3.datasetIndex === 3) return { borderColor: '#9db8b8', backgroundColor: '#9db8b8' };
              return { borderColor: '#58c3c9', backgroundColor: '#58c3c9' };
            },
          },
        },
      },
      scales: {
        x: timeAxisX(xs, labels, th),
        y: {
          min: yRange.min,
          max: yRange.max,
          grid: { color: th.grid, drawBorder: false },
          ticks: {
            color: th.tick,
            font: { size: 12, family: CHART_FONT },
            callback: levelTick,
          },
        },
      },
    },
  });

  mainChartInstance._tsStrings = timestamps || [];   // for drag-zoom
  mainChartInstance._labels    = labels;
  mainChartInstance._full      = full;

  // Update avg display after chart creation
  const avgEl = document.getElementById('chart-avg-display');
  if (avgEl) avgEl.textContent = (validVals.length && g_show.avg) ? computedAvg.toFixed(3) + ' m' : '';

  // Attach drag-select brush after chart is ready
  attachDragSelect();
}

/** Legend toggle for the anomaly markers: label, count and on/off state. */
function syncAnomalyLegend(count) {
  const btn = document.getElementById('legend-anom-toggle');
  if (!btn) return;
  btn.hidden = !count;
  btn.setAttribute('aria-pressed', String(g_show.anom));
  const n = document.getElementById('legend-anom-count');
  if (n) n.textContent = count;
}



/* ═══════════════════════════════════════════════════
   ENV CHARTS — Temperature & Humidity
   Same time axis as the main chart (timeAxisX), so the three line up and an
   outage shows at its real width.
═══════════════════════════════════════════════════ */
// The env and sensor-distance charts draw at most this many points;
// envSeries() thins longer windows itself, so Chart.js's decimation is off.
const ENV_CHART_MAX_PTS = 400;

// {x, y} points + x positions for an env series: real time when every stamp
// parses, else the point index (sim/legacy data).
// Outages are decided HERE, on the raw readings, before any thinning: where no
// valid reading arrives for longer than gapSpanMs, one null point goes in the
// middle of the hole, and only those nulls break the line (spanGaps: false).
// Measuring the gap on thinned points instead drew false outages, because
// thinning alone leaves 10+ minutes between kept points on a 24 h window.
function envSeries(data, timestamps) {
  let xs = (timestamps && timestamps.length === data.length) ? timestamps.map(mytMs) : null;
  if (xs && xs.some(x => isNaN(x))) xs = null;
  const ok   = v => v !== null && v !== undefined && !isNaN(v);
  const nums = data.filter(ok);
  const avg  = nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length * 10) / 10 : null;
  let px = [], py = [];
  if (xs) {
    const gap = gapSpanMs(xs);
    let prev = null;
    for (let i = 0; i < data.length; i++) {
      if (!ok(data[i])) continue;   // invalid reading: a short run is bridged, a long one becomes a hole
      if (prev !== null && xs[i] - prev > gap) { px.push((prev + xs[i]) / 2); py.push(null); }
      px.push(xs[i]); py.push(data[i]); prev = xs[i];
    }
  } else {
    px = data.map((_, i) => i);
    py = data.map(v => ok(v) ? v : null);
  }
  const idx = lttbIndices(py, ENV_CHART_MAX_PTS);   // keeps a null wherever a bucket holds one
  if (idx) { px = idx.map(i => px[i]); py = idx.map(i => py[i]); }
  const x0 = xs ? xs[0] : 0, x1 = xs ? xs[xs.length - 1] : data.length - 1;
  return {
    xs,
    pts: px.map((x, i) => ({ x, y: py[i] })),
    avg: (avg === null || !data.length) ? [] : [{ x: x0, y: avg }, { x: x1, y: avg }],
  };
}

// `style` (optional) overrides the temperature/humidity defaults that are
// otherwise picked from `unit`: { label, gradTop, gradBottom }.
function _buildEnvChartConfig(ctx, data, labels, timestamps, color, unit, threshold, style) {
  const th = chartTheme();
  const s  = envSeries(data, timestamps);
  const dsLabel = (style && style.label) || (unit === '°C' ? T('ttTemp') : T('ttHumid'));

  const plugins = {
    decimation: { enabled: false },   // envSeries() already thinned the series
    legend: { display: false },
    tooltip: {
      backgroundColor: '#0c2f36',
      titleColor: '#9fd8da',
      bodyColor: '#f1f6f6',
      padding: 10,
      filter: (item) => item.datasetIndex === 0,
      callbacks: {
        title: (items) => {
          if (!items.length) return '';
          const c  = items[0].chart;
          // envSeries() thins the series (LTTB), so dataIndex counts the thinned
          // points, not the full series: never index _tsStrings with it. The
          // point's own x is the reading's epoch ms (timed axis) or its index.
          const x  = items[0].parsed.x;
          if (x > 1e11) {
            const d = new Date(x + MYT_OFFSET_MS), p = n => String(n).padStart(2, '0');
            return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
          }
          const i  = Math.round(x);
          const ts = (c._tsStrings || [])[i];
          return ts && ts.length >= 16 ? fmtTsLong(ts) : ((c._labels || [])[i] || '');
        },
        label: (c) => `  ${dsLabel}: ${c.parsed.y.toFixed(1)} ${unit}`,
      },
    },
  };

  // Threshold annotation line for temperature
  if (threshold !== null) {
    plugins.annotation = {
      annotations: {
        threshLine: {
          type: 'line',
          yMin: threshold,
          yMax: threshold,
          borderColor: th.red,
          borderWidth: 1.5,
          borderDash: [5, 4],
          label: {
            display: true,
            content: T('limitAt', { v: threshold + unit }),
            position: 'end',
            backgroundColor: th.surface,
            color: th.red,
            font: { size: 12, weight: '700', family: CHART_FONT },
            padding: { x: 5, y: 2 },
          },
        },
      },
    };
  }

  // Pre-compute RGBA stop colours so the gradient closure has no dependency on
  // the `color` hex string (which can't be transformed at paint time).
  const gradTop    = (style && style.gradTop)    || (unit === '°C' ? 'rgba(224,82,82,0.22)' : 'rgba(39,163,201,0.22)');
  const gradBottom = (style && style.gradBottom) || (unit === '°C' ? 'rgba(224,82,82,0.01)' : 'rgba(39,163,201,0.01)');

  return {
    type: 'line',
    data: {
      datasets: [
        {
          label: dsLabel,
          data: s.pts,
          borderColor: color,
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointHoverBackgroundColor: color,
          fill: true,
          spanGaps: false,   // only envSeries()'s outage nulls (and sim-data nulls) break the line
          backgroundColor: (ctx2) => {
            const g = ctx2.chart.ctx.createLinearGradient(0, 0, 0, ctx2.chart.height);
            g.addColorStop(0, gradTop);
            g.addColorStop(1, gradBottom);
            return g;
          },
          tension: 0.3,
          cubicInterpolationMode: 'monotone',   // no overshoot loops at steps
        },
        {
          label: T('dsAvg'),
          data: s.avg,
          borderColor: th.us,
          borderWidth: 1.5,
          borderDash: [6, 4],
          pointRadius: 0,
          pointHoverRadius: 0,
          fill: false,
          tension: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      parsing: false,
      normalized: true,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins,
      scales: {
        x: timeAxisX(s.xs, labels, th),
        y: {
          grid: { color: th.grid, drawBorder: false },
          ticks: {
            color: th.tick,
            font: { size: 12, family: CHART_FONT },
            callback: v => v.toFixed(1) + ' ' + unit,
          },
        },
      },
    },
  };
}

// Create or update one env chart in place. Returns the (possibly new) instance.
function _renderEnvChart(inst, canvasEl, labels, data, timestamps, color, unit, threshold, style) {
  const config = _buildEnvChartConfig(canvasEl.getContext('2d'), data, labels, timestamps, color, unit, threshold, style);
  if (inst) {
    inst.data.datasets[0].data     = config.data.datasets[0].data;
    inst.data.datasets[0].spanGaps = config.data.datasets[0].spanGaps;
    inst.data.datasets[1].data     = config.data.datasets[1].data;
    inst.options.scales.x          = config.options.scales.x;
    inst.update();   // see renderMainChart: never 'active'
  } else {
    inst = new Chart(canvasEl.getContext('2d'), config);
  }
  inst._tsStrings = timestamps || [];
  inst._labels    = labels;
  return inst;
}

function renderTempChart(labels, tempData, timestamps) {
  const canvasEl  = document.getElementById('tempChart');
  const noDataEl  = document.getElementById('temp-no-data');
  const statEl    = document.getElementById('temp-chart-stat');
  const hasData   = tempData && tempData.some(v => v !== null && !isNaN(v));

  if (noDataEl) noDataEl.style.display = hasData ? 'none' : 'flex';
  if (!hasData) {
    if (tempChartInstance) { tempChartInstance.destroy(); tempChartInstance = null; }
    return;
  }

  const nums = tempData.filter(v => v !== null && !isNaN(v));
  const latest = nums[nums.length - 1];
  const avg    = nums.reduce((a, b) => a + b, 0) / nums.length;
  if (statEl) statEl.textContent = T('meanIs', { v: avg.toFixed(1) + ' °C' });

  tempChartInstance = _renderEnvChart(tempChartInstance, canvasEl, labels, tempData, timestamps, chartTheme().line, '°C', 35, { gradTop: chartTheme().fillTop, gradBottom: chartTheme().fillBot });
}

function renderHumidChart(labels, humidData, timestamps) {
  const canvasEl = document.getElementById('humidChart');
  const noDataEl = document.getElementById('humid-no-data');
  const statEl   = document.getElementById('humid-chart-stat');
  const hasData  = humidData && humidData.some(v => v !== null && !isNaN(v));

  if (noDataEl) noDataEl.style.display = hasData ? 'none' : 'flex';
  if (!hasData) {
    if (humidChartInstance) { humidChartInstance.destroy(); humidChartInstance = null; }
    return;
  }

  const nums   = humidData.filter(v => v !== null && !isNaN(v));
  const latest = nums[nums.length - 1];
  const avg    = nums.reduce((a, b) => a + b, 0) / nums.length;
  if (statEl) statEl.textContent = T('meanIs', { v: avg.toFixed(1) + ' %' });

  humidChartInstance = _renderEnvChart(humidChartInstance, canvasEl, labels, humidData, timestamps, chartTheme().line, '%', null, { gradTop: chartTheme().fillTop, gradBottom: chartTheme().fillBot });
}

/**
 * Each distance sensor's range to the water (cm), per reading of a chart
 * series. The read API has no per-sensor distance, so it is worked back from
 * the levels the cloud computed: distance = datum_cm − level × 100.
 *   radar      — the primary level, but only on rows the radar fed (sn
 *                'LD2413'); when its burst was empty the ultrasonic stood in.
 *                The bucket-mean series carries no `sn`, so there it is the
 *                primary sensor's mean (stand-in rows included).
 *   ultrasonic — from `usl`, which already includes Config us_offset_cm.
 * Returns nulls throughout when the datum is unknown.
 */
function sensorDistances(cs, isLong) {
  const datum = g_stationMeta ? g_stationMeta.datum_cm : null;
  const n = (cs.values || []).length;
  if (datum === null || datum === undefined || isNaN(datum)) {
    return { radar: new Array(n).fill(null), us: new Array(n).fill(null) };
  }
  const toDist = (lvl) => (lvl === null || lvl === undefined || isNaN(lvl))
    ? null : Math.round((datum - lvl * 100) * 100) / 100;
  const sn = cs.sensorNames || [];
  const us = cs.usValues || [];
  return {
    radar: cs.values.map((v, i) => (isLong || sn[i] === 'LD2413') ? toDist(v) : null),
    us:    cs.values.map((v, i) => toDist(us[i] === undefined ? null : us[i])),
  };
}

// One distance chart (radar or ultrasonic): placeholder when the window holds
// no reading from that sensor, else latest/mean in the subtitle + the chart.
function renderSensorDistChart(which, labels, data, timestamps, aggS) {
  const isRadar  = which === 'radar';
  const canvasEl = document.getElementById(isRadar ? 'radarChart' : 'usChart');
  const noDataEl = document.getElementById(isRadar ? 'radar-no-data' : 'us-no-data');
  const statEl   = document.getElementById(isRadar ? 'radar-chart-stat' : 'us-chart-stat');
  const nums     = (data || []).filter(v => v !== null && !isNaN(v));
  const inst     = isRadar ? radarChartInstance : usChartInstance;
  const setInst  = (c) => { if (isRadar) radarChartInstance = c; else usChartInstance = c; };

  if (noDataEl) noDataEl.style.display = nums.length ? 'none' : 'flex';
  if (!nums.length) {
    if (inst) { inst.destroy(); setInst(null); }
    if (statEl) statEl.textContent = '—';
    return;
  }

  const latest = nums[nums.length - 1];
  const avg    = nums.reduce((a, b) => a + b, 0) / nums.length;
  let stat = T('envStat', { latest: latest.toFixed(1) + ' cm', avg: avg.toFixed(1) + ' cm' });
  if (aggS) stat += ' · ' + T('aggMeans', { m: Math.round(aggS / 60) }) + (isRadar ? ' ' + T('distPrimaryNote') : '');
  if (statEl) statEl.textContent = stat;

  const th = chartTheme();
  const style = isRadar
    ? { label: T('ttRadar'), gradTop: th.fillTop,   gradBottom: th.fillBot }
    : { label: T('ttUs'),    gradTop: th.usFillTop, gradBottom: th.usFillBot };
  setInst(_renderEnvChart(inst, canvasEl, labels, data, timestamps,
                          isRadar ? th.line : th.usSolid, 'cm', null, style));
}

// Both distance charts, shown for the real (IoT) station only.
function renderSensorDistCharts(show, labels, dist, timestamps, aggS) {
  const grid = document.getElementById('sensor-chart-grid');
  if (grid) grid.hidden = !show;
  if (!show) {
    if (radarChartInstance) { radarChartInstance.destroy(); radarChartInstance = null; }
    if (usChartInstance)    { usChartInstance.destroy();    usChartInstance    = null; }
    return;
  }
  renderSensorDistChart('radar', labels, dist.radar, timestamps, aggS);
  renderSensorDistChart('us',    labels, dist.us,    timestamps, aggS);
}


function getTideStatus(values, timestamps) {
  // Collect valid (time, value) pairs so gaps and uneven spacing don't skew
  // the rising/falling decision.
  const inlier = robustInlierMask(values, 6, TIDE_MIN_RANGE_M);
  const pts = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!inlier[i]) continue;                       // null, NaN or a spike
    const t = (timestamps && timestamps[i]) ? new Date(timestamps[i]).getTime() : i;
    pts.push({ t, v });
  }
  if (pts.length < 4) return { status: 'unknown', label: T('tideUnknown'), cls: 'status-high' };

  const vals  = pts.map(p => p.v);
  const mx    = Math.max(...vals);
  const mn    = Math.min(...vals);
  const range = mx - mn;
  const cur   = pts[pts.length - 1].v;
  const highThresh = mn + range * 0.80;
  const lowThresh  = mn + range * 0.20;

  // Rising/falling: mean of the most-recent 30 min vs the prior 30 min (by time).
  const lastT = pts[pts.length - 1].t;
  const HALF  = 30 * 60 * 1000;
  const recent = pts.filter(p => p.t >  lastT - HALF);
  const older  = pts.filter(p => p.t <= lastT - HALF && p.t > lastT - 2 * HALF);
  let diff;
  if (recent.length && older.length) {
    diff = recent.reduce((a,p) => a+p.v, 0) / recent.length -
           older.reduce((a,p) => a+p.v, 0) / older.length;
  } else {
    diff = cur - pts[Math.max(0, pts.length - 5)].v;   // fallback slope
  }

  // A "high/low water" call needs a tide-sized window; a few cm of range is
  // noise or a bench test, and must not be read as a tidal state.
  if (range > TIDE_MIN_RANGE_M && cur >= highThresh) return { status: 'high',    label: T('tideHigh'),    cls: 'status-high' };
  if (range > TIDE_MIN_RANGE_M && cur <= lowThresh)  return { status: 'low',     label: T('tideLow'),     cls: 'status-low'  };
  if (diff > 0.005)                       return { status: 'rising',  label: T('tideRising'),  cls: 'status-rising'  };
  if (diff < -0.005)                      return { status: 'falling', label: T('tideFalling'), cls: 'status-falling' };
  return { status: 'high', label: T('tideStable'), cls: 'status-high' };
}

function getRateOfChange(values, timestamps) {
  // Anchor on the most-recent VALID reading — the real station's latest point can
  // be a null gap, which would otherwise coerce to 0 and report a bogus rate.
  let lastIdx = values.length - 1;
  while (lastIdx >= 0 && (values[lastIdx] === null || isNaN(values[lastIdx]))) lastIdx--;
  if (lastIdx < 1) return '0.0';
  const last = values[lastIdx];

  // Preferred: true mm/min using ACTUAL elapsed time, looking back ~60 min.
  // Spacing varies (60 s normal, 30 s survey, gaps, older cadences in the
  // history), so a fixed point-count assumption would give a wrong rate.
  if (timestamps && timestamps.length === values.length) {
    const lastMs = new Date(timestamps[lastIdx]).getTime();
    if (!isNaN(lastMs)) {
      const targetMs = lastMs - 60 * 60 * 1000;
      let i = lastIdx;
      while (i > 0 && new Date(timestamps[i]).getTime() > targetMs) i--;
      while (i < lastIdx && (values[i] === null || isNaN(values[i]))) i++;  // skip gaps
      const prevMs = new Date(timestamps[i]).getTime();
      const mins   = (lastMs - prevMs) / 60000;
      if (mins > 0.1 && values[i] !== null && !isNaN(values[i])) {
        return ((last - values[i]) * 1000 / mins).toFixed(1);  // mm/min
      }
    }
  }

  // Fallback (no usable timestamps): assume ~10-min spacing as before.
  let pIdx = lastIdx - 6;
  while (pIdx < lastIdx && (values[pIdx] === null || isNaN(values[pIdx]))) pIdx++;
  const prev = (pIdx >= 0 && values[pIdx] != null && !isNaN(values[pIdx])) ? values[pIdx] : last;
  return ((last - prev) * 1000 / 60).toFixed(1);
}

/* ═══════════════════════════════════════════════════
   HIGH / LOW TIDE EVENTS — local turning points
═══════════════════════════════════════════════════ */
/**
 * Robust inlier mask (median ± k·MAD) for a numeric series. Rejects the
 * metre-scale spikes a hand or a passing object puts into a radar record
 * without touching a genuine tide: the MAD of a real tidal window is tens of
 * cm, so the k·MAD band is metres wide there; on a flat record MAD ≈ 0 and
 * the band collapses to `floor`, which is still generous for real noise.
 * Nulls/NaN are simply marked false.
 */
function robustInlierMask(values, k, floor) {
  k = k || 6; floor = (floor === undefined) ? 0.10 : floor;
  const valid = values.filter(v => v !== null && !isNaN(v)).slice().sort((a, b) => a - b);
  if (valid.length < 4) return values.map(v => v !== null && !isNaN(v));
  const med = valid[Math.floor(valid.length / 2)];
  const dev = valid.map(v => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = dev[Math.floor(dev.length / 2)] * 1.4826;
  const band = Math.max(k * mad, floor);
  return values.map(v => v !== null && !isNaN(v) && Math.abs(v - med) <= band);
}

function fmtEventLabel(ms, fallback) {
  if (!(ms > 0)) return fallback || '';
  const d = new Date(ms);
  const p2 = n => String(n).padStart(2, '0');
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/**
 * High/low tide turning points — zig-zag detector with prominence and
 * minimum separation. A turning point only counts once the series has
 * reversed by ≥ TIDE_EVENT_PROM_M, and consecutive events must be at least
 * TIDE_EVENT_SEP_MS apart. Outliers are removed first. Sub-cm wiggles and
 * handling spikes therefore never become "Air Pasang / Air Surut".
 */
function findTideEvents(values, timestamps, labels) {
  const mask = robustInlierMask(values, 6, TIDE_EVENT_PROM_M);
  const pts = [];
  for (let i = 0; i < values.length; i++) {
    if (!mask[i]) continue;
    const t = (timestamps && timestamps[i]) ? new Date(timestamps[i]).getTime() : NaN;
    pts.push({ v: values[i], t: isNaN(t) ? i * 60000 : t, l: (labels && labels[i]) || '' });
  }
  if (pts.length < 5) return [];

  const raw = [];
  let dir = 0;                 // 0 = undetermined, 1 = rising (tracking a max), -1 = falling
  let cand = 0;                // index of the current candidate turning point
  let minI = 0, maxI = 0;      // running extremes while direction is unknown
  for (let i = 1; i < pts.length; i++) {
    const v = pts[i].v;
    if (dir === 0) {
      if (v < pts[minI].v) minI = i;
      if (v > pts[maxI].v) maxI = i;
      if (pts[maxI].v - pts[minI].v >= TIDE_EVENT_PROM_M) {
        // The first extreme is a real turning point only if the series had
        // already moved INTO it by the prominence — otherwise it is simply
        // where the window starts, not a high or low water.
        const before = pts.slice(0, Math.min(minI, maxI) + 1).map(p => p.v);
        if (minI < maxI) {
          if (Math.max(...before) - pts[minI].v >= TIDE_EVENT_PROM_M) raw.push({ type: 'low', i: minI });
          dir = 1;  cand = maxI;
        } else {
          if (pts[maxI].v - Math.min(...before) >= TIDE_EVENT_PROM_M) raw.push({ type: 'high', i: maxI });
          dir = -1; cand = minI;
        }
      }
      continue;
    }
    if (dir === 1) {
      if (v > pts[cand].v) { cand = i; continue; }
      if (pts[cand].v - v >= TIDE_EVENT_PROM_M) { raw.push({ type: 'high', i: cand }); dir = -1; cand = i; }
    } else {
      if (v < pts[cand].v) { cand = i; continue; }
      if (v - pts[cand].v >= TIDE_EVENT_PROM_M) { raw.push({ type: 'low', i: cand }); dir = 1; cand = i; }
    }
  }

  const events = [];
  let lastT = -Infinity;
  raw.forEach(e => {
    const pt = pts[e.i];
    if (pt.t - lastT < TIDE_EVENT_SEP_MS) return;   // too close to the previous event → noise
    lastT = pt.t;
    events.push({ type: e.type, v: pt.v, l: fmtEventLabel(pt.t, pt.l) });
  });
  return events.slice(-6).reverse();  // most recent first
}

function renderTideEvents(values, timestamps, labels) {
  const el = document.getElementById('tide-events');
  if (!el) return;
  const events = findTideEvents(values, timestamps, labels);
  el.innerHTML = '';
  if (!events.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = T('tideEventsNone');
    el.appendChild(empty);
    return;
  }
  // e.l is derived from sheet data (the unauthenticated GAS endpoint), so it
  // MUST go in via textContent, never innerHTML — otherwise a crafted
  // timestamp/label value could execute as HTML/script for every visitor.
  events.forEach(e => {
    const isHigh = e.type === 'high';
    const row = document.createElement('div');
    row.className = 'info-row';
    const keySpan = document.createElement('span');
    keySpan.className = 'key ' + (isHigh ? 'tide-high' : 'tide-low');
    keySpan.textContent = isHigh ? T('evHigh') : T('evLow');
    const valSpan = document.createElement('span');
    valSpan.className = 'val';
    valSpan.textContent = `${e.l} · ${e.v.toFixed(3)} m`;
    row.appendChild(keySpan);
    row.appendChild(valSpan);
    el.appendChild(row);
  });
}


/* ═══════════════════════════════════════════════════
   CONNECTIVITY PANEL
   Only shown for Station 1 (the real IoT Arduino).
   Derives status purely from the freshness of the
   most-recent timestamp in the API response.
═══════════════════════════════════════════════════ */

// Thresholds (ms)
const CONN_STALE_MS   = 15 * 60 * 1000;   // warning after 15 min, or 3 reading intervals if longer
const CONN_OFFLINE_FACTOR = 4;            // offline after 4x that (60 min)

/**
 * Call this after every API fetch (or failed fetch) to update both:
 *   • The connectivity panel UI
 *   • STATIONS[0].sysStatus / errorCode (so sidebar dot + header badge sync)
 *
 * @param {Array|null} readings  — array of reading objects from raw.sensors["1"],
 *                                 or null if fetch failed entirely.
 */
/** "14601 min 3 s lalu" → "10 hari lalu". */
function fmtAge(ms, short) {
  if (!(ms >= 0)) return '—';
  const sec = Math.floor(ms / 1000), min = Math.floor(sec / 60), hr = Math.floor(min / 60), day = Math.floor(hr / 24);
  if (sec < 60) return T('ageS', { n: sec });
  if (min < 60) return T('ageMin', { n: min });
  if (hr  < 48) return short ? T('ageHr', { h: hr }) : T('ageHrMin', { h: hr, m: min % 60 });
  return T('ageDay', { n: day });
}

/** Header pill (#3): green LIVE only while the real station is actually fresh. */

let g_lastConnReadings = null;
function updateConnectivityPanel(readings) {
  g_lastConnReadings = readings;
  const panel    = document.getElementById('conn-panel');
  const lastPost = document.getElementById('conn-last-post');
  const ageEl    = document.getElementById('conn-age');
  const countEl  = document.getElementById('conn-count');
  const valEl    = document.getElementById('conn-last-val');
  if (!panel) return;

  // Panel is only relevant for IoT station (index 0)
  // Show/hide is handled by updateDashboard based on selected station

  if (!readings || readings.length === 0) {
    // No data at all
    STATIONS[0].sysStatus = 'offline';
    STATIONS[0].errorCode = null;

    lastPost.textContent = T('connNoData');  lastPost.className = 'conn-stat-value none';
    ageEl.textContent    = '—';           ageEl.className    = 'conn-stat-value none';
    countEl.textContent  = '0';           countEl.className  = 'conn-stat-value none';
    valEl.textContent    = '—';           valEl.className    = 'conn-stat-value none';
    const batE = document.getElementById('conn-bat');
    const snrE = document.getElementById('conn-snr');
    if (batE) { batE.textContent = '—'; batE.className = 'conn-stat-value none'; }
    if (snrE) { snrE.textContent = '—'; snrE.className = 'conn-stat-value none'; }
    const qcE = document.getElementById('conn-qc');
    if (qcE) { qcE.textContent = '—'; qcE.className = 'conn-stat-value none'; }
    return;
  }

  // Find latest timestamp
  let latestMs = 0;
  let latestVal = null;
  let latestBat = null;
  let latestSnr = null;
  let latestTilt = null, latestPres = null, latestSensor = null, latestUs = null;
  readings.forEach(r => {
    const t = r.timestamp ? new Date(r.timestamp).getTime() : 0;
    if (t > latestMs) {
      latestMs  = t;
      latestVal = r.finalReading ?? r.waterLevel ?? r.emaDist ?? null;
      latestBat = (r.battery ?? null);
      latestSnr = (r.gwSnr   ?? null);
      latestTilt = (r.tilt ?? null);
      latestPres = (r.pres ?? null);
      latestSensor = (r.sn  ?? null);
      latestUs     = (r.usl ?? null);
    }
  });
  // Optional sensors (node >= 1.2.9): show the cells only when the node reports them.
  const tiltCell = document.getElementById('conn-tilt-wrap'), presCell = document.getElementById('conn-pres-wrap');
  const tiltE = document.getElementById('conn-tilt'), presE = document.getElementById('conn-pres');
  if (tiltCell) tiltCell.hidden = (latestTilt === null);
  if (presCell) presCell.hidden = (latestPres === null);
  if (tiltE && latestTilt !== null) tiltE.textContent = latestTilt.toFixed(1) + '°';
  if (presE && latestPres !== null) presE.textContent = latestPres.toFixed(1) + ' hPa';
  // Dual-sensor nodes (>= 1.2.10): which sensor fed the level, and the
  // ultrasonic's own level with its offset from it — a live cross-check of
  // the two sensors. Hidden for single-sensor / older nodes.
  const snCell = document.getElementById('conn-sensor-wrap'), usCell = document.getElementById('conn-us-wrap');
  const snE = document.getElementById('conn-sensor'), usE = document.getElementById('conn-us');
  if (snCell) snCell.hidden = (latestSensor === null);
  if (usCell) usCell.hidden = (latestUs === null);
  if (snE && latestSensor !== null) {
    snE.textContent = latestSensor +
      ((latestUs !== null && latestSensor !== 'RCWL-1670') ? ' + RCWL-1670' : '');
  }
  if (usE && latestUs !== null) {
    // Δ compares the ultrasonic with the RADAR's level; when the ultrasonic
    // itself fed this reading (radar burst empty) there is nothing to compare.
    const deltaCm = (latestVal !== null && latestVal !== undefined && latestSensor !== 'RCWL-1670')
                    ? (latestUs - latestVal) * 100 : null;
    usE.textContent = latestUs.toFixed(3) + ' m' +
      (deltaCm !== null ? ` (Δ ${deltaCm >= 0 ? '+' : ''}${deltaCm.toFixed(1)} cm)` : '');
  }

  const ageMs  = Date.now() - latestMs;
  const ageMins = Math.floor(ageMs / 60000);
  const ageSecs = Math.floor((ageMs % 60000) / 1000);

  // The reading interval is set in the Config sheet (up to 1 h), so judge
  // lateness against the spacing of the latest readings.
  const times = readings.map(r => r.timestamp ? new Date(r.timestamp).getTime() : 0)
    .filter(t => t > 0).sort((a, b) => a - b).slice(-10);
  const gapMs   = gapSpanMs(times);
  const staleMs = Math.max(CONN_STALE_MS, gapMs);

  // Format last-post time
  const lastDate = new Date(latestMs);
  const lastStr  = lastDate.getFullYear() + '-' +
    String(lastDate.getMonth()+1).padStart(2,'0') + '-' +
    String(lastDate.getDate()).padStart(2,'0') + ' ' +
    String(lastDate.getHours()).padStart(2,'0') + ':' +
    String(lastDate.getMinutes()).padStart(2,'0') + ':' +
    String(lastDate.getSeconds()).padStart(2,'0');

  // Determine status
  let status, errCode;
  if (ageMs > CONN_OFFLINE_FACTOR * staleMs) {
    status  = 'offline';
    errCode = null;
  } else if (ageMs > staleMs) {
    status  = 'warning';
    errCode = 'ERR-0x31';
  } else {
    status  = 'active';
    errCode = null;
  }

  // Update STATIONS[0] so sidebar dot + header badge reflect this
  STATIONS[0].sysStatus  = status;
  STATIONS[0].errorCode  = errCode;
  STATIONS[0]._lastSeenMs = latestMs || null;

  // Last post time
  lastPost.textContent = lastStr;
  lastPost.className   = 'conn-stat-value ' + (status === 'active' ? 'fresh' : 'stale');

  // Age
  const ageStr = fmtAge(ageMs);
  ageEl.textContent  = ageStr;
  ageEl.className    = 'conn-stat-value ' + (status === 'active' ? 'fresh' : 'stale');

  // Count — the label says "(24j)", so count only the last 24 hours, not every
  // fetched row (the API returns up to 1000 rows spanning several days).
  const dayAgoMs = Date.now() - 24 * 3600 * 1000;
  let count24 = 0;
  readings.forEach(r => {
    const t = r.timestamp ? new Date(r.timestamp).getTime() : 0;
    if (t >= dayAgoMs) count24++;
  });
  countEl.textContent = count24 + ' ' + T('readingsUnit');
  countEl.className   = 'conn-stat-value';

  // Reference quality over the same 24 h window — the "can this window be
  // trusted for tide reduction?" glance: % of readings with a valid RTC
  // stamp, gaps (over 10 min or 3 intervals between readings), worst burst std-dev.
  const qcEl = document.getElementById('conn-qc');
  if (qcEl) {
    const recent = readings
      .map(r => ({ t: r.timestamp ? new Date(r.timestamp).getTime() : 0,
                   rv: r.rv, sd: r.sd, moved: r.moved, skew: r.skew }))
      .filter(r => r.t >= dayAgoMs)
      .sort((a, b) => a.t - b.t);
    if (recent.length >= 2) {
      const rvKnown = recent.filter(r => r.rv !== undefined && r.rv !== null);
      const rvPct   = rvKnown.length
        ? Math.round(100 * rvKnown.filter(r => Number(r.rv) === 1).length / rvKnown.length)
        : null;
      let gapCount = 0;
      for (let i = 1; i < recent.length; i++) {
        if (recent[i].t - recent[i - 1].t > gapMs) gapCount++;
      }
      const sds   = recent.map(r => r.sd).filter(v => v !== null && v !== undefined && !isNaN(v));
      const maxSd = sds.length ? Math.max(...sds) : null;
      const movedN = recent.filter(r => Number(r.moved) === 1).length;
      const skews = recent.map(r => r.skew).filter(v => v !== null && v !== undefined && !isNaN(v));
      const maxSkew = skews.length ? Math.max(...skews) : null;
      // Readings the tide reduction would drop: burst SD or node/gateway clock
      // skew over the Config limits (survey_max_sd_cm / max_clock_skew_s).
      const sdLim = g_stationMeta.max_sd_cm, skewLim = g_stationMeta.max_skew_s;
      const failN = recent.filter(r =>
        (sdLim > 0   && r.sd   !== null && r.sd   !== undefined && Number(r.sd)   > sdLim) ||
        (skewLim > 0 && r.skew !== null && r.skew !== undefined && Number(r.skew) > skewLim)).length;

      const parts = [];
      if (rvPct !== null) parts.push(`RTC ${rvPct}%`);
      parts.push(gapCount === 0 ? T('qcNoGap') : T('qcGaps', { n: gapCount }));
      if (maxSd !== null) parts.push(`SD≤${maxSd.toFixed(1)}cm`);
      if (maxSkew !== null) parts.push(T('qcClock', { s: maxSkew }));
      if (failN > 0) parts.push(T('qcFailed', { n: failN }));
      if (movedN > 0) parts.push(T('qcMoved', { n: movedN }));   // mount moved — critical
      qcEl.textContent = parts.join(' · ');
      // Any mount-movement is disqualifying for a reference gauge.
      qcEl.className   = 'conn-stat-value ' +
        ((movedN === 0 && failN === 0 && (rvPct === null || rvPct >= 95) && gapCount === 0) ? 'fresh' : 'stale');
    } else {
      qcEl.textContent = '—';
      qcEl.className   = 'conn-stat-value none';
    }
  }

  // Last value
  valEl.textContent = latestVal !== null ? latestVal.toFixed(3) + ' m' : '—';
  valEl.className   = 'conn-stat-value ' + (status === 'active' ? 'fresh' : 'stale');

  // Node battery + LoRa link quality
  const freshCls = 'conn-stat-value ' + (status === 'active' ? 'fresh' : 'stale');
  const batE = document.getElementById('conn-bat');
  const snrE = document.getElementById('conn-snr');
  if (batE) { batE.textContent = latestBat !== null ? latestBat.toFixed(2) + ' V'  : '—'; batE.className = freshCls; }
  if (snrE) { snrE.textContent = latestSnr !== null ? latestSnr.toFixed(1) + ' dB' : '—'; snrE.className = freshCls; }

}

/* ═══════════════════════════════════════════════════
   UPDATE DASHBOARD
═══════════════════════════════════════════════════ */
/** "15 Dec, 00:18" in Malaysia time, in the page's language. */
function fmtWhen(ms) {
  return isNaN(ms) ? '—' : new Date(ms).toLocaleString(T('locale'), { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** The left column: is it live, how high is the water, which way is it going, and the last 24 hours. */
function renderNow(s, isReal, k) {
  const el = id => document.getElementById(id);
  el('main-station-name').textContent = el('picker-name').textContent = stationDisplayName(s);
  el('main-station-meta').textContent = s.location;
  el('picker-dot').className = 'dot ' + (isReal ? s.sysStatus : '');

  // One message says how fresh the data is. Nothing below claims to be "now" unless it is.
  const seen = isReal ? s._lastSeenMs : null, when = seen ? fmtWhen(seen) : '', age = seen ? fmtAge(Date.now() - seen) : '';
  const st = !isReal ? 'sim' : seen ? s.sysStatus : (g_firstLoadDone ? 'offline' : 'loading');
  el('state').className = 'state ' + st;
  el('state').querySelector('.dot').className = 'dot ' + (isReal ? st : '');
  el('state-text').textContent = T({ sim: 'stateSim', active: 'stateLive', warning: 'stateLate', loading: 'stateLoading' }[st] || (seen ? 'stateOff' : 'stateNone'), { when, age });

  // The newest reading can be a gap (radar fault), so the level carries its own time.
  let li = k.kpiValues.length - 1; while (li >= 0 && (k.kpiValues[li] === null || isNaN(k.kpiValues[li]))) li--;
  const lvlMs = li >= 0 ? mytMs(k.kpiTs[li]) : NaN, newest = mytMs(k.rawTimestamps[k.rawTimestamps.length - 1]);
  const old = (isReal && s.sysStatus !== 'active') || newest - lvlMs > 15 * 60000;
  el('now').classList.toggle('old', old);
  el('level-label').textContent = k.current === null ? T('levelNone') : old ? T('levelLast', { when: fmtWhen(lvlMs) }) : T('levelNow');
  el('card-level').innerHTML = k.current === null ? '—' : `${k.current.toFixed(2)}<span>m</span>`;
  el('card-level-sub').textContent = k.current === null ? '' : T('aboveZero');

  const known = !old && k.current !== null && k.tideInfo.status !== 'unknown', flat = k.tideInfo.label === T('tideStable'), r = Number(k.rate);
  el('tide').className = 'tide ' + (!known ? 'unknown' : flat ? 'flat' : r < 0 ? 'down' : r > 0 ? 'up' : 'flat');
  el('tide-word').textContent = known ? k.tideInfo.label : T('tideNoLive');
  el('tide-rate').textContent = known && r ? T(['rising', 'falling'].includes(k.tideInfo.status) ? 'rateOnly' : r > 0 ? 'rateUp' : 'rateDown', { v: Math.abs(r).toFixed(1) }) : '';

  // Highest and lowest of the same 24 hours, single spikes left out (robustInlierMask).
  const ok = robustInlierMask(k.kpiValues, 6, TIDE_MIN_RANGE_M); let hi = -1, lo = -1;
  k.kpiValues.forEach((v, i) => { if (!ok[i]) return; if (hi < 0 || v > k.kpiValues[hi]) hi = i; if (lo < 0 || v < k.kpiValues[lo]) lo = i; });
  const m = i => i < 0 ? '—' : k.kpiValues[i].toFixed(2) + ' m', at = i => i < 0 ? '' : fmtWhen(mytMs(k.kpiTs[i]));
  el('day-title').textContent = old && !isNaN(newest) ? T('dayTo', { when: fmtWhen(newest) }) : T('dayLast');
  el('info-max').textContent = m(hi); el('info-max-at').textContent = at(hi); el('info-min').textContent = m(lo); el('info-min-at').textContent = at(lo);
  el('info-amp').textContent = hi < 0 ? '—' : (k.kpiValues[hi] - k.kpiValues[lo]).toFixed(2) + ' m';
  drawStaff(k.current, hi < 0 ? null : k.kpiValues[lo], hi < 0 ? null : k.kpiValues[hi], old);
}

/** A tide staff beside the number: water up to the level, with the day's high and low marked. */
function drawStaff(cur, lo, hi, old) {
  const svg = document.getElementById('staff'), H = 250, x = 34, w = 26, wash = old ? 'var(--muted)' : 'var(--accent)';
  const a = Math.min(cur ?? lo ?? 0, lo ?? cur ?? 0), b = Math.max(cur ?? hi ?? 1, hi ?? cur ?? 1), need = Math.max(b - a, 0.2) * 1.25;
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1].find(q => need / q <= 26) || 2, y0 = Math.floor(((a + b) / 2 - need / 2) / step) * step, n = Math.ceil(need / step) + 1, Y = v => H - 6 - ((v - y0) / (n * step)) * (H - 12);
  let g = `<rect x="${x}" y="5" width="${w}" height="${H - 10}" rx="2" fill="var(--surface)" stroke="var(--line)"/>`;
  for (let i = 0; i < n; i++) {                                  // blocks alternate sides, as on a painted staff
    const v = y0 + i * step, k = Math.round(v / step), top = Y(v + step), h = Y(v) - top;
    g += `<rect x="${x + (k % 2 ? w / 2 : 0)}" y="${top.toFixed(1)}" width="${w / 2}" height="${h.toFixed(1)}" fill="var(--ink)" opacity="0.82"/>`;
    if (((k % 5) + 5) % 5 === 0) g += `<text x="${x - 5}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="var(--muted)">${v.toFixed(step < 0.1 ? 2 : 1)}</text>`;
  }
  if (cur !== null) { const y = Y(cur); g += `<rect x="${x - 3}" y="${y.toFixed(1)}" width="${w + 6}" height="${(H - 5 - y).toFixed(1)}" fill="${wash}" opacity="0.55"/><path d="M${x - 3} ${y.toFixed(1)}h${w + 14}" stroke="${wash}" stroke-width="3"/>`; }
  for (const v of [lo, hi]) if (v !== null) g += `<path d="M${x + w + 3} ${Y(v).toFixed(1)}h8" stroke="var(--ink)" stroke-width="2"/>`;
  svg.innerHTML = g;
}

function updateDashboard(idx) {
  const s = STATIONS[idx];
  const d = allData[idx];
  const { labels: rawLabels, values: rawValues } = d;

  if (!rawValues) return;   // an empty series still renders, so old values are cleared

  const isReal = (idx === 0 && s.isIoT);
  document.getElementById('conn-panel').hidden = !isReal;
  document.getElementById('sim-tag').hidden = !!s.isIoT;

  const rawTimestamps = d.timestamps || [];

  // Chart series: the raw readings, or the long-window 10-minute means when
  // the window reaches back before the raw read (see chartSeriesFor).
  const cs       = chartSeriesFor(idx);
  const csIsLong = (cs !== d);
  const csLabels = cs.labels, csValues = cs.values, csTimestamps = cs.timestamps || [];

  // ── Populate calendar pickers from the actual data timestamps ──────────────
  calendarSetData(idx === activeStation ? calendarTimestamps() : rawTimestamps);

  // ── Apply filters to get the chart slice ──────────────────────────────────
  // A long series is only ever drawn whole or by date range — never capped at
  // the raw point count (chartFilter.maxPts).
  const capPts = csIsLong ? csValues.length : undefined;
  const { labels, values, timestamps: filtTimestamps } = getFilteredData(csLabels, csValues, csTimestamps, capPts);

  // ── Update slider max to match total available points ─────────────────────
  const totalPts = rawValues.length;
  const slider   = document.getElementById('pts-slider');
  const input    = document.getElementById('pts-input');
  if (slider) {
    slider.max = totalPts;
    if (parseInt(slider.value) > totalPts) slider.value = totalPts;
  }
  if (input) {
    input.max = totalPts;
    if (parseInt(input.value) > totalPts) input.value = totalPts;
  }
  const shownPts = values.length;
  const badge = document.getElementById('pts-badge');
  if (badge) badge.textContent = csIsLong ? `${shownPts}` : `${shownPts} / ${totalPts}`;
  updateWindowSpan(filtTimestamps, shownPts, csIsLong ? cs.aggS : 0);
  if (idx === activeStation) maybeLoadLong();

  // ── KPI cards describe NOW: the 24 h up to the newest reading ───────────────────────────────────────────
  // The real IoT station (index 0) can have null gaps in its readings — including
  // a null as the most-recent point (sensor dropout). Derive "current" and stats
  // from the valid (non-null) values only; otherwise current.toFixed() below throws
  // and aborts updateDashboard *before* the chart renders, blanking the graph.
  // Never the chart window: zooming into the past must not change "current".
  const kpiFrom   = mytMs(rawTimestamps[rawTimestamps.length - 1]) - 24 * 3600000;
  const inKpi     = (_, i) => isNaN(kpiFrom) || mytMs(rawTimestamps[i]) >= kpiFrom;   // no usable times: keep all
  const kpiValues = rawValues.filter(inKpi);
  const kpiTs     = rawTimestamps.filter(inKpi);
  const validValues = kpiValues.filter(v => v !== null && !isNaN(v));
  const current = validValues.length ? validValues[validValues.length - 1] : null;
  const tideInfo = getTideStatus(kpiValues, kpiTs);
  const rate = getRateOfChange(kpiValues, kpiTs);
  renderNow(s, isReal, { kpiValues, kpiTs, rawTimestamps, current, tideInfo, rate });

  // Air beside the gauge
  const latestTemp = d.latestTemp ?? null, latestHumid = d.latestHumid ?? null, TEMP_THRESHOLD = 35;   // °C
  document.getElementById('card-temp').textContent  = latestTemp  !== null ? latestTemp.toFixed(1)  + ' °C' : '—';
  document.getElementById('card-humid').textContent = latestHumid !== null ? latestHumid.toFixed(1) + ' %'  : '—';
  const hot = document.getElementById('card-temp-sub');
  hot.hidden = !(latestTemp > TEMP_THRESHOLD) || (isReal && s.sysStatus !== 'active');      // no live warning from an old reading
  hot.textContent = T('tempHot', { t: TEMP_THRESHOLD });

  document.getElementById('info-id').textContent   = s.id;
  document.getElementById('info-lat').textContent  = s.lat.toFixed(4) + '° N';
  document.getElementById('info-lng').textContent  = s.lng.toFixed(4) + '° E';
  document.getElementById('info-type').textContent = stationTypeLabel(s);
  document.getElementById('about-brief').textContent = `${s.location} · ${s.lat.toFixed(4)}° N, ${s.lng.toFixed(4)}° E`;

  // Update station map
  updateStationMap(s);

  // Charts — filtered slice (with harmonic prediction overlay + surge residual)
  const fit = harmonicFit(values, filtTimestamps);
  renderMainChart(labels, values, s.mean, fit ? fit.pred : null, filtTimestamps,
                  alignToFilter(cs.usValues || [], csLabels, csTimestamps.length ? csTimestamps : csLabels, capPts));
  renderTideEvents(values, filtTimestamps, labels);

  document.getElementById('model-fit').textContent = (g_show.model && fit && fit.rms !== null) ? T('modelOff', { v: fit.rms.toFixed(3) }) : '';
  const bat = document.getElementById('conn-bat').textContent;
  document.getElementById('health-brief').textContent = [bat !== '—' ? T('batIs', { v: bat }) : '', g_anomalyCount ? T('anomCount', { n: g_anomalyCount }) : ''].filter(Boolean).join(' · ');

  // ── Env charts — apply same filter to temp/humid arrays ───────────────────
  const rawTempVals  = cs.tempValues  || [];
  const rawHumidVals = cs.humidValues || [];

  // Align filtered indices with the tide filter result (same window rule)
  const filtLabels = labels;
  const rawTs      = csTimestamps.length ? csTimestamps : csLabels;
  const filtTemp   = alignToFilter(rawTempVals,  csLabels, rawTs, capPts);
  const filtHumid  = alignToFilter(rawHumidVals, csLabels, rawTs, capPts);

  renderTempChart(filtLabels,  filtTemp.length  ? filtTemp  : rawTempVals,  filtTemp.length  ? filtTimestamps : null);
  renderHumidChart(filtLabels, filtHumid.length ? filtHumid : rawHumidVals, filtHumid.length ? filtTimestamps : null);

  // ── Per-sensor distance charts (below the map), same window ───────────────
  const dist = sensorDistances(cs, csIsLong);
  const filtRadar = alignToFilter(dist.radar, csLabels, rawTs, capPts);
  const filtUs    = alignToFilter(dist.us,    csLabels, rawTs, capPts);
  renderSensorDistCharts(idx === 0 && s.isIoT, filtLabels,
                         { radar: filtRadar.length ? filtRadar : dist.radar,
                           us:    filtUs.length    ? filtUs    : dist.us },
                         filtRadar.length ? filtTimestamps : null,
                         csIsLong ? cs.aggS : 0);
}

/* ═══════════════════════════════════════════════════
   STATION MAP  (Leaflet)
   Two maps:
   1. Full-screen overlay — station selector shown by "Peta Stesen" button.
      Displays all stations as custom tide-gauge icons; clicking opens a popup
      with live level + a "Lihat Stesen" button that loads the station.
   2. Small map inside the Maklumat Stesen tab — single-station position view.
═══════════════════════════════════════════════════ */

/* ── Shared tile layer factory (ESRI — no Referer required) ─── */
function makeEsriTileLayer() {
  return L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    { maxZoom: 19, attribution: 'Tiles © <a href="https://www.esri.com/">Esri</a>' }
  );
}

/* ═══════════════════════════════════════════════════
   1. FULL-SCREEN OVERLAY MAP
═══════════════════════════════════════════════════ */
let overlayMap        = null;
let overlayMarkers    = [];    // one per STATION
let overlayInitialised = false;

/** SVG tide gauge icon used in the overlay map */
function makeTideGaugeIcon(s, isSelected) {
  const gradId = { active: 'linear-gradient(135deg,#0a6b78,#11909c)', warning: 'linear-gradient(135deg,#b45309,#d97706)', offline: 'linear-gradient(135deg,#374151,#5d7a7c)' }[s.sysStatus] || 'linear-gradient(135deg,#374151,#5d7a7c)';
  const pulseHtml = s.sysStatus !== 'offline'
    ? `<div class="tg-pulse ${s.sysStatus}"></div>` : '';
  const selectedClass = isSelected ? ' selected' : '';
  // Short label — strip "Stesen N: " prefix for compactness
  const shortName = s.name.replace(/^Stesen \d+:\s*/i, '');
  return L.divIcon({
    className: '',
    html: `
      <div class="tg-marker">
        <div class="tg-icon ${s.sysStatus}${selectedClass}" style="background:${gradId}">
          ${pulseHtml}
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,0.95)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 22c1.5-1.5 3.5-2 5-1s3 1 5 0 3.5-1.5 5 0"/>
            <path d="M2 17c1.5-1.5 3.5-2 5-1s3 1 5 0 3.5-1.5 5 0"/>
            <rect x="9" y="2" width="6" height="11" rx="1"/>
            <line x1="12" y1="2" x2="12" y2="1"/>
          </svg>
        </div>
        <div class="tg-label">${shortName}</div>
      </div>`,
    iconSize:    [42, 62],
    iconAnchor:  [21, 42],
    popupAnchor: [0, -46],
  });
}

/** Build the rich popup HTML for the overlay map */
function buildOverlayPopup(s, idx) {
  const statusLabel = statusLabel_(s.sysStatus);
  const typeLabel   = stationTypeLabel(s);

  // Get latest reading from allData if available
  let levelHtml = '—';
  if (allData && allData[idx]) {
    const vals = allData[idx].values.filter(v => v !== null && !isNaN(v));
    if (vals.length) {
      const latest = vals[vals.length - 1];
      levelHtml = `<span style="font-size:22px;font-weight:700;color:#0c2f36;">${latest.toFixed(3)}<span style="font-size:14px;font-weight:400;color:#5d7a7c;"> m</span></span>`;
    }
  }

  const errRow = (s.sysStatus === 'warning' && s.errorCode)
    ? `<div class="msp-row"><span class="msp-key">${T('mapCode')}</span><span class="msp-val" style="color:#b45309">${s.errorCode}</span></div>` : '';

  return `
    <div class="map-station-popup">
      <div class="msp-header">
        <div class="msp-id">${s.id}</div>
        <div class="msp-name">${stationDisplayName(s)}</div>
        <div class="msp-location">${s.location}</div>
      </div>
      <div class="msp-body">
        <div style="text-align:center;padding:6px 0 2px;">${levelHtml}</div>
        <div style="font-size:14px;color:#5d7a7c;text-align:center;margin-bottom:8px;font-weight:500;">${T('mapLatest')}</div>
        <div class="msp-row">
          <span class="msp-key">${T('mapStatus')}</span>
          <span class="msp-status ${s.sysStatus}">${statusLabel}</span>
        </div>
        <div class="msp-row">
          <span class="msp-key">${T('mapCoords')}</span>
          <span class="msp-val">${s.lat.toFixed(4)}° N, ${s.lng.toFixed(4)}° E</span>
        </div>
        <div class="msp-row">
          <span class="msp-key">${T('mapType')}</span>
          <span class="msp-val">${typeLabel}</span>
        </div>
        ${errRow}
      </div>
      <button class="msp-select-btn" onclick="selectStationFromMap(${idx})">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        ${T('mapView')}
      </button>
    </div>`;
}

/** Called from the popup button — switches dashboard to the station and closes overlay */
function selectStationFromMap(idx) {
  // Highlight the clicked marker briefly
  overlayMarkers.forEach((mk, i) => {
    if (mk) mk.setIcon(makeTideGaugeIcon(STATIONS[i], i === idx));
  });

  setTimeout(() => {
    closeMapOverlay();
    switchToStation(idx);
  }, 250);
}

function openMapOverlay() {
  const overlay = document.getElementById('map-overlay');
  overlay.classList.add('open');

  // Initialise map the first time
  if (!overlayInitialised) {
    overlayInitialised = true;
    overlayMap = L.map('map-overlay-map', {
      zoomControl: true,
      scrollWheelZoom: true,
    });
    makeEsriTileLayer().addTo(overlayMap);

    // Fit to Malaysia bounds
    overlayMap.fitBounds([[0.8, 99.5], [7.5, 119.5]]);

    // Place a marker for every station
    STATIONS.forEach((s, i) => {
      const mk = L.marker([s.lat, s.lng], {
        icon: makeTideGaugeIcon(s, i === activeStation),
        zIndexOffset: i === activeStation ? 1000 : 0,
      }).addTo(overlayMap);

      mk.bindPopup(buildOverlayPopup(s, i), {
        maxWidth: 260,
        closeButton: true,
        autoPan: true,
      });

      // Open popup on click
      mk.on('click', () => {
        // Highlight selected icon
        overlayMarkers.forEach((m, j) => {
          if (m) m.setIcon(makeTideGaugeIcon(STATIONS[j], j === i));
          if (m) m.setZIndexOffset(j === i ? 1000 : 0);
        });
        // Refresh popup with latest data
        mk.setPopupContent(buildOverlayPopup(s, i));
      });

      overlayMarkers.push(mk);
    });
  } else {
    // Refresh all markers and popup content (data may have updated)
    overlayMarkers.forEach((mk, i) => {
      if (!mk) return;
      mk.setIcon(makeTideGaugeIcon(STATIONS[i], i === activeStation));
      mk.setZIndexOffset(i === activeStation ? 1000 : 0);
      mk.setPopupContent(buildOverlayPopup(STATIONS[i], i));
    });
    overlayMap.fitBounds([[0.8, 99.5], [7.5, 119.5]]);
  }

  // Invalidate size after CSS transition completes
  setTimeout(() => overlayMap && overlayMap.invalidateSize(), 420);
}

function closeMapOverlay() {
  document.getElementById('map-overlay').classList.remove('open');
}

document.getElementById('map-view-btn').addEventListener('click', openMapOverlay);
document.getElementById('map-overlay-close').addEventListener('click', closeMapOverlay);

// Close on Escape key
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMapOverlay();
});

/* ═══════════════════════════════════════════════════
   2. SMALL STATION MAP (Maklumat Stesen tab)
═══════════════════════════════════════════════════ */
let stationMap    = null;
let activeMarker  = null;
let allMarkers    = [];

function makeSmallPinIcon(status, isActive) {
  const colour = { active: '#0a6b78', warning: '#b45309', offline: '#5d7a7c' }[status] || '#5d7a7c';
  if (isActive) {
    return L.divIcon({
      className: '',
      html: `<div style="width:26px;height:26px;background:${colour};border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:2.5px solid #fff;box-shadow:0 2px 10px rgba(0,0,0,0.35);display:flex;align-items:center;justify-content:center;"><div style="width:8px;height:8px;background:#fff;border-radius:50%;transform:rotate(45deg);"></div></div>`,
      iconSize:   [26, 26],
      iconAnchor: [13, 26],
      popupAnchor:[0, -28],
    });
  }
  return L.divIcon({
    className: '',
    html: `<div style="width:10px;height:10px;background:${colour};border-radius:50%;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.25);opacity:0.75;"></div>`,
    iconSize:   [10, 10],
    iconAnchor: [5, 5],
    popupAnchor:[0, -8],
  });
}

function buildSmallPopupHtml(s) {
  const statusLabel = statusLabel_(s.sysStatus);
  return `<div class="map-popup"><div class="map-popup-name">${stationDisplayName(s)}</div><div class="map-popup-loc">${s.location}</div><div class="map-popup-coord">${s.lat.toFixed(4)}° N &nbsp;${s.lng.toFixed(4)}° E</div><br><span class="map-popup-status ${s.sysStatus}">${statusLabel}</span></div>`;
}

function updateStationMap(activeS) {
  if (!stationMap) {
    stationMap = L.map('station-map', {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom: false,
      dragging: true,
    });
    makeEsriTileLayer().addTo(stationMap);

    STATIONS.forEach((s, i) => {
      const mk = L.marker([s.lat, s.lng], { icon: makeSmallPinIcon(s.sysStatus, false) })
        .addTo(stationMap)
        .bindPopup(buildSmallPopupHtml(s), { maxWidth: 220 });

      mk.on('click', () => switchToStation(i));
      allMarkers.push(mk);
    });
  }

  STATIONS.forEach((s, i) => {
    const mk = allMarkers[i];
    if (!mk) return;
    mk.setIcon(makeSmallPinIcon(s.sysStatus, s === activeS));
    mk.setZIndexOffset(s === activeS ? 1000 : 0);
    mk.setPopupContent(buildSmallPopupHtml(s));
  });

  stationMap.setView([activeS.lat, activeS.lng], 12, { animate: true, duration: 0.5 });

  if (activeMarker) activeMarker.closePopup();
  activeMarker = allMarkers[STATIONS.indexOf(activeS)];
  if (activeMarker) setTimeout(() => activeMarker.openPopup(), 600);

  setTimeout(() => stationMap && stationMap.invalidateSize(), 50);
}

/* ═══════════════════════════════════════════════════
   SHARED STATION-SWITCH HELPER
   Used by both maps and the sidebar list
═══════════════════════════════════════════════════ */
function switchToStation(idx) {
  activeStation = idx;
  try { localStorage.setItem('kabstar_station', String(idx)); } catch (e) {}
  // Destroy charts
  if (mainChartInstance)  { mainChartInstance.destroy();  mainChartInstance  = null; }
  if (tempChartInstance)  { tempChartInstance.destroy();  tempChartInstance  = null; }
  if (humidChartInstance) { humidChartInstance.destroy(); humidChartInstance = null; }
  if (radarChartInstance) { radarChartInstance.destroy(); radarChartInstance = null; }
  if (usChartInstance)    { usChartInstance.destroy();    usChartInstance    = null; }
  // Reset to the default window, anchored to THIS station's newest reading
  calClose();
  applyPreset(DEFAULT_PRESET, { silent: true });
  const selBar = document.getElementById('chart-selection-bar');
  if (selBar) selBar.classList.remove('visible');
  const hint = document.getElementById('chart-drag-hint');
  if (hint) hint.style.opacity = '1';
  closeSidebar();
  updateDashboard(idx);
}

/* ═══════════════════════════════════════════════════
   CUSTOM CALENDAR PICKER
   Shows a month grid with dots on dates that have
   actual readings.  Replaces the native datetime-local
   inputs which cannot highlight individual dates.
═══════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════
   TIME WINDOW — presets, single range calendar, URL state
   chartFilter is the single source of truth:
     preset      : '1h'|'3h'|'6h'|'12h'|'24h'|'7d'|'15d'|'30d'|'today'|'all'|null
     dtFrom/dtTo : "YYYY-MM-DDTHH:mm" (minute) — derived from the preset, or a
                   custom range (calendar / drag-brush), or null
     maxPts      : cap on the newest N points; only used when no dtFrom/dtTo
   Presets are TIME-based and anchored to the newest reading of the active
   station, so "24J" is 24 hours at ANY sampling cadence (the old point-count
   presets assumed 10-min sampling and showed 2.4 h at the 60 s cadence), and
   an offline station still shows its last day instead of an empty chart.
═══════════════════════════════════════════════════ */
const PRESET_MS = {
  '1h': 3600e3, '3h': 3 * 3600e3, '6h': 6 * 3600e3, '12h': 12 * 3600e3, '24h': 24 * 3600e3,
  '7d': 7 * 86400e3, '15d': 15 * 86400e3, '30d': 30 * 86400e3,
};
const DEFAULT_PRESET = '24h';

function tsToMs(ts) { const m = new Date(ts).getTime(); return isNaN(m) ? null : m; }
// Local wall-clock "YYYY-MM-DDTHH:mm". Timestamps are zone-less MYT wall-clock
// strings that Date parses as LOCAL; formatting back with local getters keeps
// the arithmetic self-consistent whatever zone the browser is in.
function msToLocalMin(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtTsShort(ts) {   // "YYYY-MM-DDTHH:mm…" → "DD/MM HH:mm"
  return (ts && ts.length >= 16) ? `${ts.substring(8, 10)}/${ts.substring(5, 7)} ${ts.substring(11, 16)}` : (ts || '');
}
function fmtTsLong(ts) {    // → "DD/MM/YYYY HH:mm"
  return (ts && ts.length >= 16) ? `${ts.substring(8, 10)}/${ts.substring(5, 7)}/${ts.substring(0, 4)} ${ts.substring(11, 16)}` : (ts || '');
}
function fmtDuration(ms) {
  const en = g_lang === 'en';
  const min = Math.round(ms / 60000), h = Math.floor(min / 60), d = Math.floor(h / 24);
  if (min < 60) return `${min}m`;
  if (h < 48)   return `${h}${en ? 'h' : 'j'} ${min % 60}m`;
  return `${d}${en ? 'd' : 'h'} ${h % 24}${en ? 'h' : 'j'}`;
}

function activeSeries()   { return (allData && allData[activeStation]) ? allData[activeStation] : null; }
function activeTotalPts() { const d = activeSeries(); return (d && d.values) ? d.values.length : 144; }
/** Newest timestamp of the active station, or null. */
function windowAnchorTs() {
  const d = activeSeries(); if (!d) return null;
  const ts = d.timestamps || [];
  for (let i = ts.length - 1; i >= 0; i--) if (ts[i]) return ts[i];
  return null;
}

/** Apply a preset window anchored to the newest reading. */
function applyPreset(preset, opts) {
  opts = opts || {};
  if (!(preset in PRESET_MS) && preset !== 'all' && preset !== 'today') preset = DEFAULT_PRESET;
  chartFilter.preset = preset;
  chartFilter.maxPts = activeTotalPts();
  CAL.picking = false;
  if (preset === 'all') {
    chartFilter.dtFrom = null;
  } else {
    const a = windowAnchorTs();
    const aMs = a ? tsToMs(a) : null;
    if (preset === 'today') chartFilter.dtFrom = a ? a.substring(0, 10) + 'T00:00' : null;
    else                    chartFilter.dtFrom = (aMs !== null) ? msToLocalMin(aMs - PRESET_MS[preset]) : null;
  }
  chartFilter.dtTo = null;
  syncWindowUI();
  if (!opts.silent) applyChartFilter();   // (updateDashboard fetches long data if needed)
}

/** Newest-N-points mode (the advanced slider). */
function applyPointCap(n) {
  const total = activeTotalPts();
  n = Math.max(6, Math.min(parseInt(n, 10) || 6, total));
  chartFilter.preset = null; chartFilter.dtFrom = null; chartFilter.dtTo = null;
  chartFilter.maxPts = n; CAL.picking = false;
  syncWindowUI();
  applyChartFilter();
}

/** Custom range (calendar / drag-brush). */
function applyCustomRange(from, to, opts) {
  opts = opts || {};
  chartFilter.preset = null;
  chartFilter.dtFrom = from || null; chartFilter.dtTo = to || null;
  chartFilter.maxPts = activeTotalPts();
  if (to) CAL.picking = false;
  syncWindowUI();
  if (!opts.silent) applyChartFilter();
}

/** Push chartFilter into every control + the URL. */
function syncWindowUI() {
  document.querySelectorAll('.zoom-preset-btn').forEach(b => b.classList.toggle('active', b.dataset.preset === chartFilter.preset));
  syncZoomMore();
  const slider = document.getElementById('pts-slider'), input = document.getElementById('pts-input');
  if (slider) slider.value = chartFilter.maxPts;
  if (input)  input.value  = chartFilter.maxPts;
  calUpdateLabel();
  if (CAL.open) calRender();
  document.getElementById('zoom-reset-inline-btn').hidden = chartFilter.preset === DEFAULT_PRESET;
  writeUrlState();
}

/** Human-readable span of what's on the chart (called after filtering). */
let g_lastSpan = null;   // remembered so a language switch can re-render the units
function updateWindowSpan(filtTimestamps, shownPts, aggS) {
  g_lastSpan = { ts: filtTimestamps, n: shownPts, aggS: aggS || 0 };
  const el = document.getElementById('window-span'); if (!el) return;
  const ts = (filtTimestamps || []).filter(Boolean);
  // What kind of points these are, and — for a window longer than the raw
  // read — whether its long-window means are still loading / unavailable.
  let note = '';
  if (aggS) note = ` · ${T('aggMeans', { m: Math.round(aggS / 60) })}`;
  else if (windowNeedsLong(activeStation) && !longSeriesFor(activeStation)) {
    note = g_long.loading ? ` · ${T('longLoading')}`
         : g_long.unsupported ? ` · ${T('longOld')}` : '';
  }
  if (ts.length < 2) { el.textContent = '—' + note; return; }
  const a = tsToMs(ts[0]), b = tsToMs(ts[ts.length - 1]);
  const dur = (a !== null && b !== null) ? fmtDuration(b - a) : '';
  el.textContent = `${fmtTsShort(ts[0])} – ${fmtTsShort(ts[ts.length - 1])}` +
                   (dur ? ` · ${dur}` : '') + ` · ${shownPts} ${T('ptsWord')}` + note;
}

function clearSelectionBar() {
  const selBar = document.getElementById('chart-selection-bar'); if (selBar) selBar.classList.remove('visible');
  const hint = document.getElementById('chart-drag-hint');      if (hint)   hint.style.opacity = '1';
}

// ── URL state (?station=&preset= | &from=&to= | &pts=) ─────────────────────
// Makes a view shareable/bookmarkable ("look at this exact window").
function writeUrlState() {
  try {
    const p = new URLSearchParams();
    p.set('station', String(activeStation));
    if (chartFilter.preset) p.set('preset', chartFilter.preset);
    else if (chartFilter.dtFrom || chartFilter.dtTo) {
      if (chartFilter.dtFrom) p.set('from', chartFilter.dtFrom);
      if (chartFilter.dtTo)   p.set('to',   chartFilter.dtTo);
    } else p.set('pts', String(chartFilter.maxPts));
    history.replaceState(null, '', location.pathname + '?' + p.toString());
  } catch (e) {}
}
/** Restore station + window from the URL (URL beats the saved station). Call once after data has loaded, before the first render. */
function applyUrlState() {
  let p; try { p = new URLSearchParams(location.search); } catch (e) { p = null; }
  if (p) {
    const st = parseInt(p.get('station'), 10);
    if (!isNaN(st) && st >= 0 && st < STATIONS.length) activeStation = st;
    const isMin = v => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v || '');
    const preset = p.get('preset');
    if (preset) { applyPreset(preset, { silent: true }); return; }
    const from = p.get('from'), to = p.get('to');
    if (isMin(from) || isMin(to)) { applyCustomRange(isMin(from) ? from : null, isMin(to) ? to : null, { silent: true }); return; }
    const pts = parseInt(p.get('pts'), 10);
    if (!isNaN(pts) && pts >= 6) {
      chartFilter.preset = null; chartFilter.dtFrom = null; chartFilter.dtTo = null;
      chartFilter.maxPts = Math.min(pts, activeTotalPts());
      syncWindowUI(); return;
    }
  }
  applyPreset(DEFAULT_PRESET, { silent: true });
}

/* ── Single range calendar: click a start day, click an end day, set times ── */
const CAL = {
  open: false,
  picking: false,                 // a start day is chosen; the next click is the end day
  dateDates: new Set(),           // "YYYY-MM-DD" days that have readings
  allTimestamps: [],
  view: { year: new Date().getFullYear(), month: new Date().getMonth() },
};
const MONTHS_MS = ['Jan','Feb','Mac','Apr','Mei','Jun','Jul','Ogo','Sep','Okt','Nov','Dis'];
const MONTHS_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const DOW_MS    = ['Isn','Sel','Rab','Kha','Jum','Sab','Ahd'];
const DOW_EN    = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

/** Feed the calendar all timestamps for the current station. */
function calendarSetData(rawTimestamps) {
  CAL.allTimestamps = [...new Set(rawTimestamps)].sort();
  CAL.dateDates.clear();
  CAL.allTimestamps.forEach(ts => CAL.dateDates.add(ts.substring(0, 10)));
  if (CAL.allTimestamps.length && !CAL.open) {
    const latest = CAL.allTimestamps[CAL.allTimestamps.length - 1];
    CAL.view = { year: parseInt(latest.substring(0, 4), 10), month: parseInt(latest.substring(5, 7), 10) - 1 };
  }
  calUpdateLabel();
}
function timesForDate(dateStr) {   // unique "HH:mm" for a day, sorted
  return [...new Set(CAL.allTimestamps.filter(ts => ts.startsWith(dateStr)).map(ts => ts.substring(11, 16)))];
}
function calOpen() {
  CAL.open = true;
  // Offer the long window's days too (older than the raw read) once loaded.
  ensureLongData().then(ok => { if (ok && CAL.open) { calendarSetData(calendarTimestamps()); calRender(); } });
  const anchor = chartFilter.dtFrom || (CAL.allTimestamps.length ? CAL.allTimestamps[CAL.allTimestamps.length - 1] : null);
  if (anchor) CAL.view = { year: parseInt(anchor.substring(0, 4), 10), month: parseInt(anchor.substring(5, 7), 10) - 1 };
  calRender();
  document.getElementById('cal-popup').classList.add('open');
  document.getElementById('cal-btn').classList.add('open');
}
function calClose() {
  CAL.open = false;
  const pop = document.getElementById('cal-popup'), btn = document.getElementById('cal-btn');
  if (pop) pop.classList.remove('open');
  if (btn) btn.classList.remove('open');
}
function calUpdateLabel() {
  const el = document.getElementById('cal-label'); if (!el) return;
  const d = I18N[g_lang] || I18N.ms;
  if (chartFilter.preset || (!chartFilter.dtFrom && !chartFilter.dtTo)) { el.textContent = d.rangePlaceholder; return; }
  const from = chartFilter.dtFrom ? fmtTsLong(chartFilter.dtFrom) : '…';
  const to   = chartFilter.dtTo ? fmtTsLong(chartFilter.dtTo) : (CAL.picking ? '…' : d.rangeEnd);
  el.textContent = `${from} → ${to}`;
}
const _calUpdateLabels = calUpdateLabel;   // legacy name used by older call sites

function calRender() {
  const popup = document.getElementById('cal-popup'); if (!popup) return;
  const d  = I18N[g_lang] || I18N.ms;
  const en = g_lang === 'en';
  const { year, month } = CAL.view;
  const firstDow    = (new Date(year, month, 1).getDay() + 6) % 7;   // Mon-first
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const fromDate = chartFilter.dtFrom ? chartFilter.dtFrom.substring(0, 10) : null;
  const toDate   = chartFilter.dtTo   ? chartFilter.dtTo.substring(0, 10)   : null;

  let dayHTML = '';
  for (let f = 0; f < firstDow; f++) dayHTML += '<div class="cal-day other-month"></div>';
  for (let day = 1; day <= daysInMonth; day++) {
    const ds = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const hasData = CAL.dateDates.has(ds);
    let cls = 'cal-day';
    if (hasData) cls += ' has-data';
    if (ds === fromDate || ds === toDate) cls += ' selected';
    if (fromDate && toDate && ds > fromDate && ds < toDate) cls += ' in-range';
    if (ds === fromDate && toDate && fromDate !== toDate) cls += ' range-start';
    if (ds === toDate && fromDate && fromDate !== toDate) cls += ' range-end';
    dayHTML += `<div class="${cls}" ${hasData ? `data-date="${ds}"` : ''}>${day}</div>`;
  }
  const total = firstDow + daysInMonth, trail = total % 7 === 0 ? 0 : 7 - (total % 7);
  for (let t = 0; t < trail; t++) dayHTML += '<div class="cal-day other-month"></div>';

  const fromTime = chartFilter.dtFrom ? chartFilter.dtFrom.substring(11, 16) : '';
  const toTime   = chartFilter.dtTo   ? chartFilter.dtTo.substring(11, 16)   : '';
  const hint = CAL.picking ? d.calPickEnd : (fromDate ? d.calPickAgain : d.calPickStart);

  popup.innerHTML = `
    <div class="cal-header">
      <button class="cal-nav" data-nav="-1" type="button">&#8249;</button>
      <span class="cal-month-label">${(en ? MONTHS_EN : MONTHS_MS)[month]} ${year}</span>
      <button class="cal-nav" data-nav="1" type="button">&#8250;</button>
    </div>
    <div class="cal-dow-row">${(en ? DOW_EN : DOW_MS).map(x => `<div class="cal-dow">${x}</div>`).join('')}</div>
    <div class="cal-grid">${dayHTML}</div>
    <div class="cal-hint">${hint}</div>
    <div class="cal-time-grid">
      <label class="cal-time-cell"><span class="cal-time-label">${d.calFrom}</span>
        <input type="time" class="cal-time-input" id="cal-from-time" value="${fromTime}" ${fromDate ? '' : 'disabled'}></label>
      <label class="cal-time-cell"><span class="cal-time-label">${d.calTo}</span>
        <input type="time" class="cal-time-input" id="cal-to-time" value="${toTime}" ${toDate ? '' : 'disabled'}></label>
    </div>
    <div class="cal-actions">
      <button class="cal-clear" data-cal-clear type="button">${d.calClear}</button>
      <button class="cal-clear cal-done" data-cal-close type="button">${d.calDone}</button>
    </div>`;
}

function calDayClick(ds) {
  const times = timesForDate(ds);
  const first = times[0] || '00:00', last = times[times.length - 1] || '23:59';
  const fromDate = chartFilter.dtFrom ? chartFilter.dtFrom.substring(0, 10) : null;
  if (!CAL.picking || !fromDate || ds < fromDate) {
    CAL.picking = true;                                   // (re)start: this day begins the range
    applyCustomRange(`${ds}T${first}`, null);
  } else {
    applyCustomRange(chartFilter.dtFrom, `${ds}T${last}`); // end of the range (same day = whole day)
  }
  calRender();
}
function calTimeChange(which, val) {
  if (!/^\d{2}:\d{2}$/.test(val || '')) return;
  let from = chartFilter.dtFrom, to = chartFilter.dtTo;
  if (which === 'from' && from) from = from.substring(0, 10) + 'T' + val;
  if (which === 'to'   && to)   to   = to.substring(0, 10)   + 'T' + val;
  if (from && to && to < from) { if (which === 'from') to = from; else from = to; }
  applyCustomRange(from, to);
}

// ── Event delegation ───────────────────────────────────────────────────────
document.addEventListener('click', e => {
  if (e.target.closest('#cal-btn')) { e.stopPropagation(); if (CAL.open) calClose(); else calOpen(); return; }
  const nav = e.target.closest('#cal-popup [data-nav]');
  if (nav) {
    CAL.view.month += parseInt(nav.dataset.nav, 10);
    if (CAL.view.month > 11) { CAL.view.month = 0;  CAL.view.year++; }
    if (CAL.view.month < 0)  { CAL.view.month = 11; CAL.view.year--; }
    calRender(); e.stopPropagation(); return;
  }
  const dayEl = e.target.closest('#cal-popup .cal-day.has-data[data-date]');
  if (dayEl) { calDayClick(dayEl.dataset.date); e.stopPropagation(); return; }
  if (e.target.closest('#cal-popup [data-cal-clear]')) { applyPreset(DEFAULT_PRESET); calRender(); e.stopPropagation(); return; }
  if (e.target.closest('#cal-popup [data-cal-close]')) { calClose(); e.stopPropagation(); return; }
  if (e.target.closest('#cal-popup')) { e.stopPropagation(); return; }   // clicks inside (time inputs) don't close
  if (CAL.open) calClose();
});
document.addEventListener('change', e => {
  if (e.target.id === 'cal-from-time') calTimeChange('from', e.target.value);
  if (e.target.id === 'cal-to-time')   calTimeChange('to',   e.target.value);
});

/* ═══════════════════════════════════════════════════
   DRAG-SELECT BRUSH ZOOM
   Lets the user click-drag on the main chart canvas
   to select a time range, then zooms into it.
═══════════════════════════════════════════════════ */

const dragState = {
  active:    false,   // currently dragging
  startX:    null,    // pixel X where drag started (canvas-relative)
  endX:      null,    // pixel X where drag ended
  startIdx:  null,    // data index at drag start
  endIdx:    null,    // data index at drag end
};

function getChartArea() {
  if (!mainChartInstance) return null;
  return mainChartInstance.chartArea;
}

/** Convert a canvas-relative X pixel to the nearest data index */
function xPixelToDataIndex(px) {
  if (!mainChartInstance) return null;
  const ca   = mainChartInstance.chartArea;
  const meta = mainChartInstance.getDatasetMeta(0);
  if (!meta || !meta.data.length) return null;
  // Clamp to chart area
  const clamped = Math.max(ca.left, Math.min(ca.right, px));
  // Compare on the time axis, not drawn positions: those still move while the chart animates.
  const at = mainChartInstance.scales.x.getValueForPixel(clamped);
  let closest = 0, minDist = Infinity;
  mainChartInstance.data.datasets[0].data.forEach((p, i) => {
    const d = Math.abs(p.x - at);
    if (d < minDist) { minDist = d; closest = i; }
  });
  return closest;
}

function getCanvasRelativeX(canvas, clientX) {
  return clientX - canvas.getBoundingClientRect().left;   // CSS px, as Chart.js uses
}

function showOverlay(x1, x2) {
  const overlay = document.getElementById('select-overlay');
  if (!overlay || !mainChartInstance) return;
  const ca = mainChartInstance.chartArea;
  const left  = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  overlay.style.left    = left + 'px';
  overlay.style.width   = (right - left) + 'px';
  overlay.style.display = 'block';
}

function hideOverlay() {
  const overlay = document.getElementById('select-overlay');
  if (overlay) overlay.style.display = 'none';
}

/** Called after drag ends — zoom into the selected index range */
function applyDragZoom(i0, i1) {
  if (!allData || i0 === null || i1 === null) return;
  const startIdx = Math.min(i0, i1);
  const endIdx   = Math.max(i0, i1);
  if (endIdx - startIdx < 1) return;   // too small, ignore

  // Get the currently rendered labels (post-filter) from the chart
  const chartLabels = mainChartInstance._labels || [];
  const chartData   = mainChartInstance.data.datasets[0].data.map(p => p.y);

  const selLabels = chartLabels.slice(startIdx, endIdx + 1);
  // Stats from the full-resolution series when the chart is thinned.
  const full = mainChartInstance._full;
  const selValues = (full && full.idx)
    ? full.values.slice(full.idx[startIdx], full.idx[endIdx] + 1)
    : chartData.slice(startIdx, endIdx + 1);

  if (!selLabels.length) return;

  function toLocalISO(d) {
    return d.getFullYear() + '-' +
      String(d.getMonth()+1).padStart(2,'0') + '-' +
      String(d.getDate()).padStart(2,'0') + 'T' +
      String(d.getHours()).padStart(2,'0') + ':' +
      String(d.getMinutes()).padStart(2,'0');
  }

  // Prefer the full "YYYY-MM-DDTHH:mm" timestamps stashed by renderMainChart:
  // rebuilding dates from bare "HH:mm" labels has to GUESS the day (wrong on
  // multi-day data), and the old code used the UTC calendar date, which is
  // yesterday's date before 08:00 MYT.
  const tsStrings = mainChartInstance._tsStrings || [];
  const tsFrom = tsStrings[startIdx];
  const tsTo   = tsStrings[endIdx];

  let fromStr, toStr;
  if (tsFrom && tsFrom.length >= 16 && tsTo && tsTo.length >= 16) {
    fromStr = tsFrom.slice(0, 16);
    toStr   = tsTo.slice(0, 16);
  } else {
    // Simulated stations only carry "HH:mm" labels — build dates on the
    // LOCAL calendar (sim data is generated relative to local now).
    const today = new Date();
    function lblToDate(lbl) {
      if (!lbl) return null;
      if (lbl.length <= 5) {
        const d = new Date(today.getFullYear(), today.getMonth(), today.getDate(),
                           parseInt(lbl.slice(0, 2), 10) || 0,
                           parseInt(lbl.slice(3, 5), 10) || 0);
        return d > today ? new Date(d.getTime() - 86400000) : d;
      }
      const d = new Date(lbl);
      return isNaN(d.getTime()) ? null : d;
    }
    const fromDate = lblToDate(selLabels[0]);
    const toDate   = lblToDate(selLabels[selLabels.length - 1]);
    if (!fromDate || !toDate) return;
    fromStr = toLocalISO(fromDate);
    toStr   = toLocalISO(toDate);
  }

  // A brush selection is a custom range: clears the preset, updates the
  // calendar label, slider and URL through the single code path.
  applyCustomRange(fromStr, toStr, { silent: true });

  // Compute stats for the selection bar
  const nums = selValues.filter(v => v !== null && !isNaN(v));
  if (nums.length) {
    const minV = Math.min(...nums);
    const maxV = Math.max(...nums);
    const avgV = nums.reduce((a,b)=>a+b,0) / nums.length;
    const rngV = maxV - minV;

    const selBar = document.getElementById('chart-selection-bar');
    document.getElementById('sel-bar-range').textContent =
      `${selLabels[0]}  →  ${selLabels[selLabels.length-1]}`;
    document.getElementById('sel-stat-pts').textContent = nums.length;
    document.getElementById('sel-stat-min').textContent = minV.toFixed(3) + ' m';
    document.getElementById('sel-stat-max').textContent = maxV.toFixed(3) + ' m';
    document.getElementById('sel-stat-avg').textContent = avgV.toFixed(3) + ' m';
    document.getElementById('sel-stat-rng').textContent = rngV.toFixed(3) + ' m';
    if (selBar) selBar.classList.add('visible');
  }

  // Hide the drag hint once user has made a selection
  const hint = document.getElementById('chart-drag-hint');
  if (hint) hint.style.opacity = '0';

  applyChartFilter();
}

/** Wire up mouse events on the canvas */
function attachDragSelect() {
  const canvas = document.getElementById('mainChart');
  if (!canvas) return;

  // The canvas element outlives Chart destroy/recreate cycles (e.g. theme
  // changes), so re-attaching here would stack duplicate listeners and fire
  // applyDragZoom several times per drag. Bind once.
  if (canvas.dataset.dragBound) return;
  canvas.dataset.dragBound = '1';

  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;     // left button only
    const ca = getChartArea();
    if (!ca) return;
    const px = getCanvasRelativeX(canvas, e.clientX);
    if (px < ca.left || px > ca.right) return;   // outside plot area
    dragState.active = true;
    dragState.startX = px;
    dragState.endX   = px;
    dragState.startIdx = xPixelToDataIndex(px);
    canvas.style.cursor = 'ew-resize';
    e.preventDefault();
  });

  canvas.addEventListener('mousemove', (e) => {
    if (!dragState.active) return;
    const px = getCanvasRelativeX(canvas, e.clientX);
    dragState.endX = px;
    showOverlay(dragState.startX, dragState.endX);
  });

  function endDrag(e) {
    if (!dragState.active) return;
    dragState.active = false;
    canvas.style.cursor = 'crosshair';
    const px = getCanvasRelativeX(canvas, e.clientX ?? dragState.endX);
    dragState.endIdx = xPixelToDataIndex(px);
    hideOverlay();

    const dist = Math.abs((dragState.endX ?? px) - dragState.startX);
    if (dist > 8) {   // minimum drag width (pixels) to count as a selection
      applyDragZoom(dragState.startIdx, dragState.endIdx);
    }
  }

  canvas.addEventListener('mouseup',    endDrag);
  canvas.addEventListener('mouseleave', (e) => {
    if (dragState.active) {
      dragState.endX = getCanvasRelativeX(canvas, e.clientX);
      endDrag(e);
    }
  });

  // Touch support (mobile)
  canvas.addEventListener('touchstart', (e) => {
    const ca = getChartArea();
    if (!ca) return;
    const touch = e.touches[0];
    const px = getCanvasRelativeX(canvas, touch.clientX);
    if (px < ca.left || px > ca.right) return;
    dragState.active   = true;
    dragState.startX   = px;
    dragState.endX     = px;
    dragState.startIdx = xPixelToDataIndex(px);
  }, { passive: true });

  canvas.addEventListener('touchmove', (e) => {
    if (!dragState.active) return;
    const touch = e.touches[0];
    const px = getCanvasRelativeX(canvas, touch.clientX);
    dragState.endX = px;
    showOverlay(dragState.startX, dragState.endX);
  }, { passive: true });

  canvas.addEventListener('touchend', (e) => {
    if (!dragState.active) return;
    dragState.active = false;
    const touch = e.changedTouches[0];
    const px = getCanvasRelativeX(canvas, touch.clientX);
    dragState.endIdx = xPixelToDataIndex(px);
    hideOverlay();
    const dist = Math.abs(px - dragState.startX);
    if (dist > 8) applyDragZoom(dragState.startIdx, dragState.endIdx);
  });
}

/** Zoom-out button — clears selection and restores full view */
document.addEventListener('DOMContentLoaded', () => {
  const zoomOutBtn = document.getElementById('zoom-out-btn');
  if (zoomOutBtn) {
    zoomOutBtn.addEventListener('click', () => {
      calClose();
      applyPreset(DEFAULT_PRESET, { silent: true });
      document.getElementById('chart-selection-bar').classList.remove('visible');
      const hint = document.getElementById('chart-drag-hint');
      if (hint) hint.style.opacity = '1';

      // Sync toolbar preset highlight
      document.querySelectorAll('.zoom-preset-btn').forEach(b => b.classList.remove('active'));
      const btn24h = document.querySelector('.zoom-preset-btn[data-preset="24h"]');
      if (btn24h) btn24h.classList.add('active');

      applyChartFilter();
    });
  }
});

/* ═══════════════════════════════════════════════════
   SIDEBAR
═══════════════════════════════════════════════════ */
function getSysStatusClass(status) {
  if (status === 'active')  return 'st-active';
  if (status === 'warning') return 'st-warning';
  return 'st-offline';
}

// Demo-station group open/closed (remembered). Opens on its own whenever a demo
// station is the one being viewed.
let g_demoOpen = false;
try { g_demoOpen = localStorage.getItem('kabstar_demo_open') === '1'; } catch (e) {}

function stationItemEl(s, i) {
  const item = document.createElement('div');
  item.className = 'station-item' + (i === activeStation ? ' active' : '') + (s.isIoT ? ' is-real' : '');
  item.dataset.idx = i;
  item.setAttribute('role', 'button');
  item.setAttribute('tabindex', '0');
  item.setAttribute('aria-label', `${stationDisplayName(s)} — ${stationTypeLabel(s)}`);
  if (i === activeStation) item.setAttribute('aria-current', 'true');
  let typeLabel = stationTypeLabel(s);
  if (s.isIoT && s._lastSeenMs) {
    typeLabel += ' · ' + fmtAge(Date.now() - s._lastSeenMs, true);
  } else if (s.isIoT && s.sysStatus === 'offline') {
    typeLabel += ' · ' + T('noLink');
  }
  // A (simulated) error code rides on the type line, so the name keeps its width.
  const err = (s.sysStatus === 'warning' && s.errorCode)
    ? ` · <span class="station-err-inline" title="${s.isIoT ? '' : T('simCodeTitle')}">${s.errorCode}</span>` : '';
  item.innerHTML = `
    <div class="station-num">${i + 1}</div>
    <div class="station-info">
      <div class="station-name">${stationDisplayName(s)}</div>
      <div class="station-type">${typeLabel}${err}</div>
    </div>
    <div class="station-dot ${getSysStatusClass(s.sysStatus)}"></div>
  `;
  item.addEventListener('click', () => switchToStation(i));
  item.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchToStation(i); }
  });
  return item;
}

/**
 * Sidebar station list: the real (IoT) station(s) pinned at the top, the
 * simulated demo stations in a collapsible group below.
 */
function buildSidebar() {
  const list = document.getElementById('station-list');
  list.innerHTML = '';
  const real = [], demo = [];
  STATIONS.forEach((s, i) => (s.isIoT ? real : demo).push(i));

  const label = (text) => {
    const el = document.createElement('div');
    el.className = 'sidebar-section-label';
    el.textContent = text;
    return el;
  };

  if (real.length) {
    list.appendChild(label(T('stationsReal')));
    real.forEach(i => list.appendChild(stationItemEl(STATIONS[i], i)));
  }
  if (demo.length) {
    const open = g_demoOpen || demo.includes(activeStation);
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'sidebar-group-toggle' + (open ? ' open' : '');
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    head.innerHTML = `<span class="chev">&#9656;</span> ${T('stationsDemo', { n: demo.length })}`;
    head.addEventListener('click', () => {
      g_demoOpen = !open;
      try { localStorage.setItem('kabstar_demo_open', g_demoOpen ? '1' : '0'); } catch (e) {}
      buildSidebar();
    });
    list.appendChild(head);
    if (open) {
      const group = document.createElement('div');
      group.className = 'sidebar-demo-group';
      demo.forEach(i => group.appendChild(stationItemEl(STATIONS[i], i)));
      list.appendChild(group);
    }
  }
}

/* ═══════════════════════════════════════════════════
   THEME (dark/light) + LANGUAGE (BM/EN) TOGGLES
═══════════════════════════════════════════════════ */
function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('kabstar_theme', t); } catch (e) {}
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${t === 'dark' ? '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M5 19l1.4-1.4M17.6 6.4L19 5"/>' : '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'}</svg>`;
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
  // Chart colours are fixed at creation (chartTheme) — rebuild them.
  [mainChartInstance, tempChartInstance, humidChartInstance, radarChartInstance, usChartInstance]
    .forEach(c => { if (c) c.destroy(); });
  mainChartInstance = tempChartInstance = humidChartInstance = null;
  radarChartInstance = usChartInstance = null;
  if (allData) updateDashboard(activeStation);
}

// Bilingual chrome. Extend by adding entries + tagging more elements.
const I18N = {
  ms: {
    rateOnly: '{v} mm/min', designClassic: 'Reka bentuk klasik', designTitle: 'Tukar ke reka bentuk klasik', shortTitle: 'Tolok Pasang Surut', simTag: 'Simulasi', stateLive: 'Langsung. Bacaan terakhir {age}.', stateLate: 'Lewat. Bacaan terakhir {when}, {age}.', stateOff: 'Luar talian. Bacaan terakhir {when}, {age}.', stateNone: 'Belum ada bacaan diterima daripada stesen ini.', stateLoading: 'Memuatkan bacaan terkini…', stateSim: 'Stesen demo. Semua nilai adalah simulasi, bukan bacaan sebenar.', levelNow: 'Paras air sekarang', levelLast: 'Paras air terakhir, {when}', levelNone: 'Paras air', aboveZero: 'di atas sifar tolok', tideNoLive: 'Arah pasang surut semasa tidak diketahui', dayLast: '24 jam terakhir', dayTo: '24 jam hingga {when}', dayHigh: 'Tertinggi', dayLow: 'Terendah', dayRange: 'Julat', exportShort: 'Eksport', exportDatum: 'Ketinggian diukur dari', datumCd: 'Datum carta (CD)', datumMsl: 'Aras laut min (MSL)', alsoShow: 'Tunjuk juga', modelTitle: 'Lengkung pasang surut yang dipadankan pada bacaan ini', modelOff: 'beza {v} m (RMS)', chartAria: 'Carta paras air dalam meter mengikut masa', chartEmpty: 'Tiada bacaan paras air dalam tempoh ini.', meanIs: 'Purata {v}', limitAt: 'Had {v}', hwTag: 'Tertinggi', lwTag: 'Terendah', healthTitle: 'Keadaan nod', batIs: 'Bateri {v}', aboutTitle: 'Stesen dan peralatan',
    locale: 'ms-MY',
    pageTitle: 'Low-Cost Tide Measurement System Based on Integrated Arduino Sensors',
    title: 'Low-Cost Tide Measurement System Based on Integrated Arduino Sensors',
    subtitle: 'Sains Ukur Geomatik UiTM Shah Alam',
    live: 'LANGSUNG', 
    
    map: 'Pilih pada peta', mapBtnTitle: 'Pilih Stesen dari Peta', themeTitle: 'Tema Gelap/Cerah',
    exportCsv: 'Muat turun CSV', exportCsvTitle: 'Muat turun data sebagai CSV', refresh: 'Muat Semula', loading: 'Memuatkan…',
    // time window
    quickZoom: 'Zum Cepat', p1h: '1J', p3h: '3J', p6h: '6J', p12h: '12J', p24h: '24J',
    p7d: '7H', p15d: '15H', p30d: '30H', pToday: 'Hari ini', pAll: 'Semua',
    p7dTitle: '7 hari — satu minggu', p15dTitle: '15 hari — kitaran pasang perbani/anak', p30dTitle: '30 hari — analisis harmonik',
    reset: 'Kembali ke 24 jam', rangeLabel: 'Julat Tarikh & Masa',
    rangePlaceholder: 'Pilih tarikh', rangeEnd: 'akhir', 
    pointsLabel: 'Hanya bacaan terbaharu', exportRangeOnly: 'Hanya tempoh pada graf',
    exportRangeTitle: 'Eksport hanya tetingkap yang dipaparkan pada graf; tanpa tanda = keseluruhan set data',
    calPickStart: 'Pilih tarikh mula', calPickEnd: 'Pilih tarikh tamat',
    calPickAgain: 'Pilih tarikh mula baharu', calFrom: 'Dari', calTo: 'Hingga',
    calClear: 'Padam', calDone: 'Tutup',
    // map overlay
    mapPick: 'Pilih Stesen — Klik Ikon untuk Butiran', close: 'Tutup',
    mapLatest: 'Paras Terkini', mapStatus: 'Status', mapCoords: 'Koordinat', mapType: 'Jenis', mapCode: 'Kod Ralat', mapView: 'Lihat Data Stesen',
    // sidebar
    stationsReal: 'Stesen sebenar', stationsDemo: 'Stesen demo ({n})', 
    more: 'Lagi', legendAnom: 'Bacaan luar biasa', legendModel: 'Model pasang surut', legendUsLine: 'Ultrasonik', offScale: '{n} bacaan jauh di luar julat ini dan tidak ditunjukkan.', anomToggleTitle: 'Lompatan mendadak atau nilai jauh dari yang lain', 
    stActive: 'Aktif', stWarning: 'Amaran', stOffline: 'Luar Talian', stLoading: 'Memuatkan…',
    typeIoT: 'Stesen sebenar', typeSim: 'Demo, data simulasi', noLink: 'Tiada Sambungan', simCodeTitle: 'Kod ralat simulasi (demo)',
    stationWord: 'Stesen',
    // banners
    
    apiUnconfigured: '⚠️ <strong>Mod Pratonton:</strong> API URL tidak dikonfigurasi. Data simulasi digunakan. Tetapkan <code>GAS_API_URL</code> untuk data langsung.',
    errFetchStatic: 'Gagal mengambil data daripada Google Sheets. Semak sambungan atau URL API anda.',
    errFetch: 'Data tidak dapat dimuatkan ({msg}). Bacaan tersimpan terakhir ditunjukkan, jika ada.', errBackend: 'ralat backend',
    
    
    
    // connectivity
    
    connLastPost: 'Bacaan terakhir', connAge: 'Masa Berlalu', connCount: 'Bacaan (24 jam)', connLastVal: 'Paras terakhir',
    connBat: 'Bateri', connSnr: 'Isyarat (SNR)', connQc: 'Kualiti data (24 jam)',
    connTilt: 'Kecondongan', connPres: 'Tekanan Udara',
    connSensor: 'Sensor Jarak', connUs: 'Paras Ultrasonik',
    connUsTitle: 'Bacaan sensor ultrasonik pada datum yang sama; Δ = ultrasonik − bacaan utama (radar)',
    connQcTitle: 'Kualiti tetingkap sebagai rujukan pasang surut: % bacaan dengan jam RTC sah, bilangan gap >10 min, dan sisihan piawai pancaran terburuk',
    
    connNoData: 'Tiada data',
    readingsUnit: 'bacaan', 
    qcNoGap: 'tiada gap', qcGaps: '{n} gap', qcClock: 'jam Δ≤{s}s', qcMoved: '⚠ ALIH×{n}', qcFailed: '{n} gagal QC',
    ageS: '{n} s lalu', ageMin: '{n} min lalu', ageHr: '{h} jam lalu', ageHrMin: '{h} jam {m} min lalu', ageDay: '{n} hari lalu',
    // station header + tiles
    datumGauge: 'Sifar tolok',
    
    
    anomCount: '{n} bacaan luar biasa dalam tempoh ini',
    
    tideUnknown: 'Tidak Diketahui', tideHigh: 'Air Tinggi', tideLow: 'Air Rendah', tideRising: 'Sedang Naik', tideFalling: 'Sedang Surut', tideStable: 'Stabil', 
    
    
    rateUp: 'naik {v} mm/min', rateDown: 'turun {v} mm/min', 
    tempHot: 'Melebihi {t} °C', 
    
    
    // charts
    chartTitle: 'Paras air', legendAvg: 'Purata',
    dragHint: 'Seret pada graf untuk zum', dsLevel: 'Paras air (m)', dsAvg: 'Purata', dsForecast: 'Model harmonik (padanan)',
    ttAnom: ' (luar biasa)', ttLevel: 'Paras air', ttAvg: 'Purata', ttForecast: 'Model',
    ptsWord: 'bacaan', aggMeans: 'purata {m} min', longLoading: 'memuatkan tetingkap panjang…',
    longOld: 'tetingkap panjang perlukan skrip awan terkini — data dimuatkan sahaja',
    ttUs: 'Ultrasonik', dsUs: 'Paras (Ultrasonik)',
    
    selLabel: 'Pilihan', selPts: 'Titik', selMax: 'Maks', selAvg: 'Purata', selRange: 'Julat', zoomOut: 'Zum Keluar',
    tempChart: 'Suhu udara', tempChartSub: 'Suhu persekitaran (°C) berbanding masa', 
    tempNoData: 'Tiada data suhu tersedia', humidChart: 'Kelembapan', humidChartSub: 'Kelembapan relatif (%) berbanding masa',
    humidNoData: 'Tiada data kelembapan tersedia',
    envStat: 'Terkini: {latest} · Purata: {avg}', ttTemp: 'Suhu', ttHumid: 'Kelembapan',
    radarChart: 'Jarak radar', radarChartSub: 'Dari radar ke permukaan air.',
    usChart: 'Jarak ultrasonik', usChartSub: 'Dari sensor ultrasonik ke permukaan air.',
    ttRadar: 'Radar',
    radarNoData: 'Tiada data radar dalam tetingkap ini', usNoData: 'Tiada data ultrasonik dalam tetingkap ini',
    radarChartAria: 'Carta jarak radar (cm) mengikut masa', usChartAria: 'Carta jarak ultrasonik (cm) mengikut masa',
    distDerivTitle: 'Dikira daripada awan: datum − paras air (hanya baris yang dibaca oleh radar)',
    distDerivUsTitle: 'Dikira daripada awan: datum − paras ultrasonik (termasuk anjakan Config us_offset_cm)',
    distPrimaryNote: '(sensor utama)',
    // info panel
    infoId: 'ID Stesen', infoLat: 'Latitud', infoLng: 'Longitud',
    infoType: 'Data', 
    tideEventsTitle: 'Air pasang dan surut',
    tideEventsNone: 'Tiada air pasang atau surut yang jelas dalam tempoh ini.', evHigh: 'Pasang', evLow: 'Surut',
    // system panel (matches the real hardware)
    sysHeader: 'Perkakasan',
    sysRadarName: 'Radar HLK-LD2413 (24 GHz)',
    sysEnvName: 'Sensor SHT3x',
    sysRtcName: 'RTC DS3231',
    sysSdName: 'Kad Micro SD',
    sysLoraName: 'LoRa SX1262 (922 MHz)',
    sysFooter: 'Platform: LilyGO T3-S3 (ESP32-S3), nod tidur dalam · LoRa 922 MHz → get laluan XIAO ESP32-C3 → HTTPS ke Google Apps Script · Empat lapisan perlindungan data: SD → LoRa+ACK → WiFi → baris gilir cuba semula',
  },
  en: {
    rateOnly: '{v} mm/min', designClassic: 'Classic design', designTitle: 'Switch to the classic design', shortTitle: 'Tide Gauge', simTag: 'Simulated', stateLive: 'Live. Last reading {age}.', stateLate: 'Late. Last reading {when}, {age}.', stateOff: 'Offline. Last reading {when}, {age}.', stateNone: 'No readings received from this station yet.', stateLoading: 'Loading the latest readings…', stateSim: 'Demo station. All values are simulated, not real readings.', levelNow: 'Water level now', levelLast: 'Last water level, {when}', levelNone: 'Water level', aboveZero: 'above gauge zero', tideNoLive: 'Current tide direction unknown', dayLast: 'Last 24 hours', dayTo: '24 hours to {when}', dayHigh: 'Highest', dayLow: 'Lowest', dayRange: 'Range', exportShort: 'Export', exportDatum: 'Heights measured from', datumCd: 'Chart datum (CD)', datumMsl: 'Mean sea level (MSL)', alsoShow: 'Also show', modelTitle: 'A tide curve fitted to these readings', modelOff: 'differs by {v} m (RMS)', chartAria: 'Chart of water level in metres over time', chartEmpty: 'No water level readings in this period.', meanIs: 'Mean {v}', limitAt: 'Limit {v}', hwTag: 'High', lwTag: 'Low', healthTitle: 'Node health', batIs: 'Battery {v}', aboutTitle: 'Station and equipment',
    locale: 'en-GB',
    pageTitle: 'Low-Cost Tide Measurement System Based on Integrated Arduino Sensors',
    title: 'Low-Cost Tide Measurement System Based on Integrated Arduino Sensors',
    subtitle: 'Geomatic Surveying Science, UiTM Shah Alam',
    live: 'LIVE', 
    
    map: 'Choose on the map', mapBtnTitle: 'Choose a station from the map', themeTitle: 'Dark / light theme',
    exportCsv: 'Download CSV', exportCsvTitle: 'Download data as CSV', refresh: 'Refresh', loading: 'Loading…',
    quickZoom: 'Quick zoom', p1h: '1h', p3h: '3h', p6h: '6h', p12h: '12h', p24h: '24h',
    p7d: '7d', p15d: '15d', p30d: '30d', pToday: 'Today', pAll: 'All',
    p7dTitle: '7 days — one week', p15dTitle: '15 days — spring–neap cycle', p30dTitle: '30 days — harmonic analysis',
    reset: 'Back to 24 hours', rangeLabel: 'Date & time range',
    rangePlaceholder: 'Choose dates', rangeEnd: 'end', 
    pointsLabel: 'Only the newest readings', exportRangeOnly: 'Only the period on the chart',
    exportRangeTitle: 'Export only the window shown on the chart; unticked = the whole dataset',
    calPickStart: 'Pick a start date', calPickEnd: 'Pick an end date',
    calPickAgain: 'Pick a new start date', calFrom: 'From', calTo: 'To',
    calClear: 'Clear', calDone: 'Done',
    mapPick: 'Select a Station — click an icon for details', close: 'Close',
    mapLatest: 'Latest Level', mapStatus: 'Status', mapCoords: 'Coordinates', mapType: 'Type', mapCode: 'Error Code', mapView: 'View Station Data',
    stationsReal: 'Live station', stationsDemo: 'Demo stations ({n})', 
    more: 'More', legendAnom: 'Unusual readings', legendModel: 'Tide model', legendUsLine: 'Ultrasonic', offScale: '{n} readings fall far outside this scale and are not shown.', anomToggleTitle: 'Sudden jumps, or values far from the rest', 
    stActive: 'Active', stWarning: 'Warning', stOffline: 'Offline', stLoading: 'Loading…',
    typeIoT: 'Live station', typeSim: 'Demo, simulated data', noLink: 'No Connection', simCodeTitle: 'Simulated error code (demo)',
    stationWord: 'Station',
    
    apiUnconfigured: '⚠️ <strong>Preview mode:</strong> API URL not configured. Simulated data is shown. Set <code>GAS_API_URL</code> for live data.',
    errFetchStatic: 'Failed to fetch data from Google Sheets. Check your connection or API URL.',
    errFetch: 'Could not load new data ({msg}). Showing the last saved readings, if any.', errBackend: 'backend error',
    
    
    
    
    connLastPost: 'Last reading', connAge: 'Elapsed', connCount: 'Readings (24 hours)', connLastVal: 'Last level',
    connBat: 'Battery', connSnr: 'Signal (SNR)', connQc: 'Data quality (24 hours)',
    connTilt: 'Tilt', connPres: 'Air Pressure',
    connSensor: 'Distance Sensor', connUs: 'Ultrasonic Level',
    connUsTitle: 'Ultrasonic sensor reading on the same datum; Δ = ultrasonic − primary (radar) reading',
    connQcTitle: 'Quality of this window as a tide reference: % of readings with a valid RTC clock, number of gaps >10 min, and the worst burst standard deviation',
    
    connNoData: 'No data',
    readingsUnit: 'readings', 
    qcNoGap: 'no gaps', qcGaps: '{n} gap(s)', qcClock: 'clock Δ≤{s}s', qcMoved: '⚠ MOVED×{n}', qcFailed: '{n} fail QC',
    ageS: '{n} s ago', ageMin: '{n} min ago', ageHr: '{h} h ago', ageHrMin: '{h} h {m} min ago', ageDay: '{n} days ago',
    datumGauge: 'Gauge zero',
    
    
    anomCount: '{n} unusual readings in this period',
    
    tideUnknown: 'Unknown', tideHigh: 'High Water', tideLow: 'Low Water', tideRising: 'Rising', tideFalling: 'Falling', tideStable: 'Stable', 
    
    
    rateUp: 'rising {v} mm/min', rateDown: 'falling {v} mm/min', 
    tempHot: 'Above {t} °C', 
    
    
    chartTitle: 'Water level', legendAvg: 'Mean',
    dragHint: 'Drag across the chart to zoom', dsLevel: 'Water level (m)', dsAvg: 'Mean', dsForecast: 'Harmonic model (fit)',
    ttAnom: ' (unusual)', ttLevel: 'Water level', ttAvg: 'Mean', ttForecast: 'Model',
    ptsWord: 'readings', aggMeans: '{m}-min means', longLoading: 'loading long window…',
    longOld: 'long windows need the updated cloud script — loaded data only',
    ttUs: 'Ultrasonic', dsUs: 'Level (Ultrasonic)',
    
    selLabel: 'Selection', selPts: 'Points', selMax: 'Max', selAvg: 'Mean', selRange: 'Range', zoomOut: 'Zoom Out',
    tempChart: 'Air temperature', tempChartSub: 'Ambient temperature (°C) vs time', 
    tempNoData: 'No temperature data available', humidChart: 'Humidity', humidChartSub: 'Relative humidity (%) vs time',
    humidNoData: 'No humidity data available',
    envStat: 'Latest: {latest} · Mean: {avg}', ttTemp: 'Temperature', ttHumid: 'Humidity',
    radarChart: 'Radar distance', radarChartSub: 'From the radar to the water.',
    usChart: 'Ultrasonic distance', usChartSub: 'From the ultrasonic sensor to the water.',
    ttRadar: 'Radar',
    radarNoData: 'No radar data in this window', usNoData: 'No ultrasonic data in this window',
    radarChartAria: 'Radar distance (cm) over time', usChartAria: 'Ultrasonic distance (cm) over time',
    distDerivTitle: 'Worked out from the cloud data: datum − water level (rows the radar measured only)',
    distDerivUsTitle: 'Worked out from the cloud data: datum − ultrasonic level (includes the Config us_offset_cm shift)',
    distPrimaryNote: '(primary sensor)',
    infoId: 'Station ID', infoLat: 'Latitude', infoLng: 'Longitude',
    infoType: 'Data', 
    tideEventsTitle: 'High and low water',
    tideEventsNone: 'No clear high or low water in this period.', evHigh: 'High', evLow: 'Low',
    sysHeader: 'Equipment',
    sysRadarName: 'HLK-LD2413 Radar (24 GHz)',
    sysEnvName: 'SHT3x Sensor',
    sysRtcName: 'DS3231 RTC',
    sysSdName: 'Micro SD Card',
    sysLoraName: 'LoRa SX1262 (922 MHz)',
    sysFooter: 'Platform: LilyGO T3-S3 (ESP32-S3) deep-sleep node · LoRa 922 MHz → XIAO ESP32-C3 gateway → HTTPS to Google Apps Script · Four layers of data protection: SD → LoRa+ACK → WiFi → retry queues',
  },
};

/** Translate a key in the active language (Malay fallback), with {placeholder} substitution. */
function T(key, vars) {
  const tbl = I18N[g_lang] || I18N.ms;
  let str = (tbl[key] !== undefined) ? tbl[key] : (I18N.ms[key] !== undefined ? I18N.ms[key] : key);
  if (vars) Object.keys(vars).forEach(k => { str = str.split('{' + k + '}').join(String(vars[k])); });
  return str;
}
function statusLabel_(st) {
  return { active: T('stActive'), warning: T('stWarning'), offline: T('stOffline'), loading: T('stLoading') }[st] || '—';
}
function stationTypeLabel(s) { return s.isIoT ? T('typeIoT') : T('typeSim'); }
/** "Stesen 2: Lumut" → "Station 2: Lumut" in EN; the STATIONS data stays Malay (it feeds the CSV). */
function stationDisplayName(s) { return String(s.name || '').replace(/^Stesen\s+/, T('stationWord') + ' '); }
function applyLang(lang) {
  const L = lang === 'en' ? 'en' : 'ms';
  const d = I18N[L];
  const byClass = (sel, txt) => { const el = document.querySelector(sel); if (el) el.textContent = txt; };
  const byId    = (id,  txt) => { const el = document.getElementById(id);  if (el) el.textContent = txt; };
  g_lang = L;
  byClass('.main-title', d.title);
  byClass('.sub-title',  d.subtitle);
  document.querySelectorAll('[data-i18n]').forEach(el => { const k = el.dataset.i18n; if (d[k] !== undefined) el.textContent = d[k]; });
  document.querySelectorAll('[data-i18n-html]').forEach(el => { const k = el.dataset.i18nHtml; if (d[k] !== undefined) el.innerHTML = d[k]; });
  document.querySelectorAll('[data-i18n-title]').forEach(el => { const k = el.dataset.i18nTitle; if (d[k] !== undefined) el.title = d[k]; });
  document.querySelectorAll('[data-i18n-aria]').forEach(el => { const k = el.dataset.i18nAria; if (d[k] !== undefined) el.setAttribute('aria-label', d[k]); });
  document.title = d.pageTitle;
  if (typeof calUpdateLabel === 'function') { calUpdateLabel(); if (CAL.open) calRender(); }
  if (g_lastSpan) updateWindowSpan(g_lastSpan.ts, g_lastSpan.n);
  syncZoomMore();
  // Everything rendered from JS (tiles, chart legends/tooltips, sidebar, link
  // panel) is rebuilt in the new language. Charts are recreated because their
  // dataset labels are fixed at construction.
  if (allData) {
    try { if (mainChartInstance)  { mainChartInstance.destroy();  mainChartInstance  = null; } } catch (e) {}
    try { if (tempChartInstance)  { tempChartInstance.destroy();  tempChartInstance  = null; } } catch (e) {}
    try { if (humidChartInstance) { humidChartInstance.destroy(); humidChartInstance = null; } } catch (e) {}
    try { if (radarChartInstance) { radarChartInstance.destroy(); radarChartInstance = null; } } catch (e) {}
    try { if (usChartInstance)    { usChartInstance.destroy();    usChartInstance    = null; } } catch (e) {}
    if (g_lastConnReadings) updateConnectivityPanel(g_lastConnReadings);
    buildSidebar();
    updateDashboard(activeStation);
  }
  byId('btn-map-text',     d.map);
  byId('btn-export-text',  d.exportCsv);
  byId('refresh-btn-text', d.refresh);
  document.documentElement.lang = L;
  try { localStorage.setItem('kabstar_lang', L); } catch (e) {}
  const btn = document.getElementById('lang-toggle');
  if (btn) btn.textContent = L === 'en' ? 'BM' : 'EN';
}
function toggleLang() {
  let cur = 'ms';
  try { cur = localStorage.getItem('kabstar_lang') || 'ms'; } catch (e) {}
  applyLang(cur === 'en' ? 'ms' : 'en');
}

/* ═══════════════════════════════════════════════════
   CLOCK
═══════════════════════════════════════════════════ */
function updateClock() {
  const now = new Date();
  // Always display Malaysia time (UTC+8), regardless of the viewer's timezone.
  const MYT = 'Asia/Kuala_Lumpur';
  document.getElementById('clock').textContent =
    new Intl.DateTimeFormat('en-GB', {
      timeZone: MYT, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(now);
  document.getElementById('date-str').textContent =
    now.toLocaleDateString(T('locale'), {
      timeZone: MYT, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
    });
}

/* ═══════════════════════════════════════════════════
   MOBILE SIDEBAR TOGGLE
═══════════════════════════════════════════════════ */
function closeSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('menu-toggle').setAttribute('aria-expanded', 'false');
  document.getElementById('overlay').classList.remove('show');
}

document.getElementById('menu-toggle').addEventListener('click', () => {
  buildSidebar();
  const open = document.getElementById('sidebar').classList.toggle('open');
  document.getElementById('menu-toggle').setAttribute('aria-expanded', String(open));
  document.getElementById('overlay').classList.toggle('show', open);
});

document.getElementById('overlay').addEventListener('click', closeSidebar);

/* ═══════════════════════════════════════════════════
   REFRESH BUTTON
═══════════════════════════════════════════════════ */
document.getElementById('refresh-btn').addEventListener('click', async () => {
  const btn    = document.getElementById('refresh-btn');
  const btnTxt = document.getElementById('refresh-btn-text');
  btn.classList.add('loading');
  btn.disabled = true;
  if (btnTxt) btnTxt.textContent = T('loading');

  // Re-fetch real station + regenerate the simulated mock stations
  await loadData();

  // Charts update in place (renderers handle their own lifecycle) — this
  // preserves any active zoom across the refresh instead of resetting it.
  updateDashboard(activeStation);

  setTimeout(() => {
    btn.classList.remove('loading');
    btn.disabled = false;
    if (btnTxt) btnTxt.textContent = T('refresh');
  }, 600);
});

/* ═══════════════════════════════════════════════════
   INIT
═══════════════════════════════════════════════════ */
/**
 * loadData — build the dataset for all 10 stations.
 * Stations 2–10 are ALWAYS simulated; station 1 (the real IoT node) is
 * overlaid with live Google-Sheets data whenever the API returns any.
 * This is what produces "1 real + 9 mock" instead of all-or-nothing.
 */
// The top banner has exactly three honest states (#5): "loading" (first
// fetch in flight), "not configured" (placeholder URL → sim data only), and
// hidden. A fetch FAILURE is reported by the separate red error banner, never
// by claiming the URL is unset.
function setApiBanner(state) {
  const banner = document.getElementById('api-banner');
  const msg    = document.getElementById('api-banner-msg');
  if (!banner) return;
  // Loading is said once, beside the level.
  if (state !== 'unconfigured') { banner.classList.add('hidden'); return; }
  banner.classList.remove('hidden');
  if (!msg) return;
  msg.innerHTML = T('apiUnconfigured');
}

let g_pollFailed = false;   // the last request failed: retry at the normal rate
async function loadData() {
  const base = buildAllSimData();                 // 10 simulated stations
  const usingApi = GAS_API_URL && GAS_API_URL !== "YOUR_WEB_APP_URL_HERE";
  if (!usingApi) setApiBanner('unconfigured');
  if (usingApi) {
    base[0] = buildSeries([]);                    // the real station never shows simulated data
    if (!g_firstLoadDone) setApiBanner('loading');
    const raw    = await fetchData();
    g_pollFailed = !raw;
    const parsed = parseApiData(raw);             // updates connectivity panel on success
    // Whatever happened, the "loading" state is over; failures show the red
    // error banner (fetchData) and the stale banner (updateDashboard).
    setApiBanner('hidden');
    g_firstLoadDone = true;
    if (parsed) {
      // Overlay each real sensor onto the simulated base (id 1 -> index 0).
      Object.keys(parsed).forEach(idx => { base[idx] = parsed[idx]; });
      try { localStorage.setItem('kabstar_lastdata', JSON.stringify(parsed)); } catch (e) {}
    } else {
      // Fetch/parse failed — fall back to the last good real data (if cached)
      // so a transient outage doesn't empty the real station.
      let cached = null;
      try { cached = JSON.parse(localStorage.getItem('kabstar_lastdata') || 'null'); } catch (e) {}
      if (cached) Object.keys(cached).forEach(idx => { base[idx] = cached[idx]; });
      // A failed request says nothing about the node: judge it by the age of
      // the last readings seen (none yet: shown as offline).
      updateConnectivityPanel(raw ? null : g_lastConnReadings);
    }
  }
  allData = base;
}

/** Replace the quick first read with the full DASHBOARD_READ_LIMIT window. */
async function loadFullHistory() {
  const usingApi = GAS_API_URL && GAS_API_URL !== "YOUR_WEB_APP_URL_HERE";
  if (!usingApi || g_readN === DASHBOARD_READ_LIMIT) return;
  g_readN  = DASHBOARD_READ_LIMIT;
  g_rawApi = null;   // next fetch is a full read, not an incremental merge
  g_cursor = null;
  await loadData();
  if (CAL.open) { calendarSetData(calendarTimestamps()); calRender(); }
  updateDashboard(activeStation);
}

async function init() {
  updateClock();
  setInterval(updateClock, 1000);

  // Restore theme + language, and wire the toggles.
  try { applyTheme(localStorage.getItem('kabstar_theme') || 'light'); } catch (e) { applyTheme('light'); }
  try { applyLang(localStorage.getItem('kabstar_lang') || 'ms'); } catch (e) { applyLang('ms'); }
  const themeBtn = document.getElementById('theme-toggle');
  const langBtn  = document.getElementById('lang-toggle');
  if (themeBtn) themeBtn.addEventListener('click', toggleTheme);
  if (langBtn)  langBtn.addEventListener('click', toggleLang);

  // Restore the last-viewed station across reloads.
  try {
    const saved = parseInt(localStorage.getItem('kabstar_station'), 10);
    if (!isNaN(saved) && saved >= 0 && saved < STATIONS.length) activeStation = saved;
  } catch (e) {}

  await loadData();
  applyUrlState();   // ?station=&preset= | &from=&to= — a shared link beats the saved station

  updateDashboard(activeStation);
  loadFullHistory();   // the rest of the read window, after the first paint

  // Single refresh loop below (scheduleRefresh). A second 5-minute
  // setInterval used to run alongside it, double-polling the GAS endpoint
  // and redrawing every chart twice.

  // Auto-refresh: live API every DASHBOARD_NORMAL_REFRESH_MS (15 s), backing off
  // to 5 min (warning) / 10 min (offline); sim every 60 s to advance its tidal curve.
  const simRefreshMs = 60 * 1000;           // 60 s — smooth live feel for mock stations
  const apiRefreshMs = DASHBOARD_NORMAL_REFRESH_MS;

  function scheduleRefresh() {
    const usingApi = GAS_API_URL && GAS_API_URL !== "YOUR_WEB_APP_URL_HERE";
    // Survey mode: poll every DASHBOARD_SURVEY_REFRESH_MS (15 s, same as normal)
    // and skip the warning/offline back-off, so the survey party sees new
    // readings the moment the station recovers during sounding operations.
    const st = (STATIONS[0] && STATIONS[0].isIoT) ? STATIONS[0].sysStatus : 'active';
    const delay    = usingApi
      ? (g_stationMeta.survey_mode ? DASHBOARD_SURVEY_REFRESH_MS
         : g_pollFailed            ? apiRefreshMs
         : st === 'offline'        ? DASHBOARD_OFFLINE_REFRESH_MS
         : st === 'warning'        ? DASHBOARD_STALE_REFRESH_MS
         : apiRefreshMs)
      : simRefreshMs;

    setTimeout(async () => {
      await loadData();
      // A long window keeps its 10-minute means fresh too (at most every
      // LONG_REFRESH_MS; a no-op otherwise).
      if (windowNeedsLong(activeStation)) await ensureLongData();
      // A preset window follows the newest reading; a custom range or point
      // cap is the user's selection and must not be stomped.
      if (chartFilter.preset) {
        applyPreset(chartFilter.preset, { silent: true });
        updateDashboard(activeStation);   // charts update in place
      } else if (!chartFilter.dtFrom && !chartFilter.dtTo) {
        updateDashboard(activeStation);
      }
      scheduleRefresh();   // chain next tick
    }, delay);
  }

  scheduleRefresh();
}

/* ═══════════════════════════════════════════════════
   CHART CONTROLS — slider, textbox, datetime range
═══════════════════════════════════════════════════ */

/** Re-render the main chart using the current chartFilter state. */
function applyChartFilter() {
  if (!allData) return;
  updateDashboard(activeStation);   // charts update in place (no destroy/recreate)
}

// ── Slider ↔ textbox sync ────────────────────────────────────────────────────
document.getElementById('pts-slider').addEventListener('input', function () { applyPointCap(this.value); });
document.getElementById('pts-input').addEventListener('change', function () { applyPointCap(this.value); });
document.getElementById('pts-input').addEventListener('keydown', function (e) {
  if (e.key === 'Enter') this.dispatchEvent(new Event('change'));
});

// ── Reset: back to the default preset window ─────────────────────────────────
function doResetFilter() {
  calClose();
  clearSelectionBar();
  applyPreset(DEFAULT_PRESET);
}
const zoomResetInline = document.getElementById('zoom-reset-inline-btn');
if (zoomResetInline) zoomResetInline.addEventListener('click', doResetFilter);

// ── Advanced (point-cap slider) disclosure, remembered per browser ───────────
/* ─── CSV EXPORT ─── */
document.getElementById('export-csv-btn').addEventListener('click', () => {
  if (!allData || !allData[activeStation]) return;
  const s    = STATIONS[activeStation];
  const d    = allData[activeStation];
  const rows = [];

  // Build rows from the full raw dataset (not just what's shown on chart).
  // Use rawTimestamps (full seconds + explicit +08:00), never the minute-
  // truncated chart labels — the export feeds survey reduction.
  const ts   = (d.rawTimestamps && d.rawTimestamps.length) ? d.rawTimestamps : (d.timestamps || []);
  const vals = d.values      || [];
  const temp = d.tempValues  || [];
  const hum  = d.humidValues || [];
  const rv   = d.rvFlags     || [];
  const sd   = d.sdValues    || [];
  const sm   = d.smFlags     || [];

  // Vertical datum for the exported heights. The Config-tab offsets are
  // "gauge zero ABOVE <datum>" in cm, so height_<datum> = gauge height + off.
  const datumSel = (document.getElementById('export-datum-sel') || {}).value || 'GAUGE';
  const offM = datumSel === 'CD'  ? (g_stationMeta.cd_off  || 0) / 100
             : datumSel === 'MSL' ? (g_stationMeta.msl_off || 0) / 100
             : 0;

  // UTC alongside MYT: hydrographic software expects UTC. Stored strings
  // carry an explicit +08:00 offset, so Date resolves the exact instant.
  function toUtc(t) {
    if (!t) return '';
    const dd = new Date(t);
    return isNaN(dd.getTime()) ? '' : dd.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  const fmt = (v, dp) => (v !== null && v !== undefined && !isNaN(v)) ? Number(v).toFixed(dp) : '';

  // The backend endpoint is unauthenticated, so any field sourced from the
  // sheet (timestamps in particular) must be treated as untrusted before it
  // reaches a CSV a survey team will open in Excel: quote/escape per RFC
  // 4180, and neutralise leading =/+/-/@ so a crafted value can't run as a
  // spreadsheet formula (CSV formula injection).
  const csvField = (v) => {
    let s = (v === null || v === undefined) ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  };

  const tiltArr = d.tiltValues || [], presArr = d.presValues || [];
  const usArr   = d.usValues   || [], snArr   = d.sensorNames || [];
  rows.push(['Timestamp_UTC', 'Timestamp_MYT', `Height_${datumSel}_m`,
             'Suhu_C', 'Kelembapan_%', 'RTC_Valid', 'Burst_SD_cm',
             'SurveyMode', 'Datum_cm', 'Stesen_ID', 'Stesen_Nama',
             'Tilt_deg', 'Pressure_hPa',
             'Sensor', `Height_US_${datumSel}_m`].map(csvField).join(','));
  // "Julat dipilih sahaja": export only what the chart is showing. Same rule
  // as getFilteredData — a date range wins; otherwise the newest-N cap.
  const rangeOnly = !!(document.getElementById('export-range-only') || {}).checked;
  let keep = () => true;
  if (rangeOnly) {
    const f = chartFilter.dtFrom, t = chartFilter.dtTo, tsMin = d.timestamps || [];
    if (f || t) keep = i => { const m = (tsMin[i] || '').substring(0, 16); return (!f || m >= f) && (!t || m <= t); };
    else { const startAt = Math.max(0, vals.length - chartFilter.maxPts); keep = i => i >= startAt; }
  }
  for (let i = 0; i < vals.length; i++) {
    if (!keep(i)) continue;
    rows.push([
      toUtc(ts[i]),
      ts[i] || '',
      vals[i] !== null && vals[i] !== undefined ? (vals[i] + offM).toFixed(3) : '',
      fmt(temp[i], 1),
      fmt(hum[i], 1),
      (rv[i] === null || rv[i] === undefined) ? '' : rv[i],
      fmt(sd[i], 2),
      (sm[i] === null || sm[i] === undefined) ? '' : sm[i],
      g_stationMeta.datum_cm !== null ? g_stationMeta.datum_cm : '',
      s.id,
      s.name,
      fmt(tiltArr[i], 1),
      fmt(presArr[i], 1),
      snArr[i] || '',
      (usArr[i] !== null && usArr[i] !== undefined) ? (usArr[i] + offM).toFixed(3) : '',
    ].map(csvField).join(','));
  }

  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href     = url;
  a.download = `STAR_${s.id}_${datumSel}_${dateStr}${rangeOnly ? '_julat' : ''}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

// ── Preset buttons (time-based; see TIME WINDOW) ─────────────────────────────
document.querySelectorAll('.zoom-preset-btn').forEach(btn => {
  btn.addEventListener('click', function () {
    calClose();
    clearSelectionBar();
    applyPreset(this.dataset.preset);
  });
});

// ── "More" presets menu ──────────────────────────────────────────────────────
// The four common windows sit in the segmented control; the rest live in this
// menu. Its button shows the chosen one when that is active.
function syncZoomMore() {
  const lbl = document.getElementById('zoom-more-label');
  const btn = document.getElementById('zoom-more-btn');
  if (!lbl || !btn) return;
  const chosen = document.querySelector('#zoom-more-menu .zoom-preset-btn.active');
  lbl.textContent = chosen ? chosen.textContent : T('more');
  btn.classList.toggle('active', !!chosen);
}
function setZoomMenu(open) {
  const wrap = document.getElementById('zoom-more');
  const btn  = document.getElementById('zoom-more-btn');
  if (!wrap || !btn) return;
  wrap.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
(function wireZoomMore() {
  const btn = document.getElementById('zoom-more-btn');
  if (!btn) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setZoomMenu(!document.getElementById('zoom-more').classList.contains('open'));
  });
  document.querySelectorAll('#zoom-more-menu .zoom-preset-btn').forEach(b =>
    b.addEventListener('click', () => setZoomMenu(false)));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#zoom-more')) setZoomMenu(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setZoomMenu(false); });
})();


// ── Anomaly markers on/off (chart legend) ────────────────────────────────────
(function wireAnomToggle() {
  const btn = document.getElementById('legend-anom-toggle');
  if (btn) btn.addEventListener('click', () => toggleSeries('anom'));
  document.querySelectorAll('.chip[data-series]').forEach(b => b.addEventListener('click', () => toggleSeries(b.dataset.series)));
  syncChips();
})();

// Closed sections have no size, so the map is measured again when its section opens.
document.getElementById('station-details').addEventListener('toggle', () => { if (stationMap) { stationMap.invalidateSize(); updateStationMap(STATIONS[activeStation]); } });
document.addEventListener('click', (e) => { const x = document.getElementById('export'); if (x.open && !e.target.closest('#export')) x.open = false; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSidebar(); document.getElementById('export').open = false; } });

init();

// ─── PWA: register the service worker (only when served over http/https) ───
// Service workers don't run from file:// — host the folder to enable offline.
// The single-file build (tools/build_single_file.py) has no sw.js beside it.
if (!window.KAB_SINGLE_FILE && 'serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .catch(err => console.warn('Service worker registration failed:', err));
  });
}
