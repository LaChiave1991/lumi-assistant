(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LumiMusicDsp = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'lumi_music_dsp_v1';
  const EQ_BANDS = [
    { freq: 31, label: '31', type: 'lowshelf' },
    { freq: 62, label: '62', type: 'peaking' },
    { freq: 125, label: '125', type: 'peaking' },
    { freq: 250, label: '250', type: 'peaking' },
    { freq: 500, label: '500', type: 'peaking' },
    { freq: 1000, label: '1K', type: 'peaking' },
    { freq: 2000, label: '2K', type: 'peaking' },
    { freq: 4000, label: '4K', type: 'peaking' },
    { freq: 8000, label: '8K', type: 'peaking' },
    { freq: 16000, label: '16K', type: 'highshelf' }
  ];

  const DSP_PRESETS = {
    flat: { name: '直通原声', preamp: 0, reverb: 0, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    bass: { name: '重低音', preamp: -2, reverb: 0, gains: [6, 5, 4, 2, 0, 0, 0, 1, 2, 2] },
    vocal: { name: '人声清澈', preamp: -1, reverb: 0, gains: [-2, -1, 0, 2, 4, 4, 3, 2, 1, 0] },
    rock: { name: '摇滚现场', preamp: -2, reverb: 12, gains: [4, 3, 2, 0, -1, 0, 2, 3, 4, 4] },
    electronic: { name: '电子舞曲', preamp: -2, reverb: 8, gains: [5, 4, 1, 0, -1, 1, 2, 3, 4, 5] },
    classical: { name: '古典交响', preamp: 0, reverb: 22, gains: [0, 0, 0, 0, 0, 0, -1, -1, -2, -3] },
    night: { name: '深夜轻听', preamp: 0, reverb: 0, gains: [-3, -1, 1, 2, 2, 1, 0, -1, -2, -4] }
  };

  const VIZ_MODES = ['spectrum', 'oscilloscope', 'mirror', 'vu'];

  function clamp(num, min, max, fallback = 0) {
    const n = Number(num);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }

  function dbToGain(db) {
    return Math.pow(10, clamp(db, -24, 24, 0) / 20);
  }

  function computeCalibrationGain(rmsSamples = [], { targetDb = -16, gateDb = -48, minDb = -6, maxDb = 6 } = {}) {
    const validDbs = [];
    for (const rms of Array.isArray(rmsSamples) ? rmsSamples : []) {
      if (!Number.isFinite(rms) || rms <= 0) continue;
      const db = 20 * Math.log10(Math.max(rms, 1e-6));
      if (db >= gateDb) validDbs.push(db);
    }
    if (!validDbs.length) return 0;
    // Use trimmed mean when enough samples exist to reject transient drum spikes
    validDbs.sort((a, b) => a - b);
    const trim = validDbs.length >= 8 ? Math.floor(validDbs.length * 0.15) : 0;
    const slice = validDbs.slice(trim, validDbs.length - trim || validDbs.length);
    const avgDb = slice.reduce((sum, v) => sum + v, 0) / slice.length;
    return Math.round(clamp(targetDb - avgDb, minDb, maxDb, 0) * 100) / 100;
  }

  function normalizeDspState(raw = {}) {
    const preset = raw && DSP_PRESETS[raw.preset] ? raw.preset : (raw?.preset === 'custom' ? 'custom' : 'flat');
    const rawGains = Array.isArray(raw?.gains) ? raw.gains : DSP_PRESETS[preset === 'custom' ? 'flat' : preset].gains;
    const gains = EQ_BANDS.map((_, i) => Math.round(clamp(rawGains[i], -12, 12, 0) * 2) / 2);
    return {
      preset,
      bypass: Boolean(raw?.bypass),
      autoLevel: raw?.autoLevel !== false,
      limiter: raw?.limiter !== false,
      preamp: Math.round(clamp(raw?.preamp, -12, 12, 0) * 2) / 2,
      reverb: Math.round(clamp(raw?.reverb, 0, 60, 0)),
      balance: Math.round(clamp(raw?.balance, -100, 100, 0)),
      vizMode: VIZ_MODES.includes(raw?.vizMode) ? raw.vizMode : 'spectrum',
      collapsed: raw?.collapsed !== false,
      gains
    };
  }

  function isEffectActive(state) {
    if (!state || state.bypass) return false;
    return state.preamp !== 0 || state.reverb > 0 || state.balance !== 0 || state.gains.some(g => g !== 0);
  }

  function createImpulseResponse(ctx, seconds = 1.6, decay = 2.6) {
    const rate = ctx.sampleRate || 48000;
    const length = Math.max(1, Math.floor(rate * seconds));
    const buffer = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (Math.random() * 2 - 1) * env * 0.45;
      }
    }
    return buffer;
  }

  function createController() {
    let state = normalizeDspState();
    try {
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      if (saved) state = normalizeDspState(JSON.parse(saved));
    } catch {}

    let audioEl = null;
    let ctx = null;
    let sourceNode = null;
    let agcGainNode = null;
    let preampNode = null;
    let eqNodes = [];
    let dryNode = null;
    let wetNode = null;
    let convolverNode = null;
    let pannerNode = null;
    let limiterNode = null;
    let analyserMain = null;
    let analyserL = null;
    let analyserR = null;
    let attached = false;
    let failed = false;

    let rafId = 0;
    let agcTimer = 0;
    let currentAgcDb = 0;
    let agcLocked = false;
    let agcLockMode = 'none'; // 'none' | 'lufs' | 'sampled' | 'calibrating'
    let calibrateSamples = [];
    let calibrateStartedAt = 0;
    let freqData = null;
    let timeData = null;
    let leftTime = null;
    let rightTime = null;
    let peakCaps = new Float32Array(48);
    let vuPeakL = 0;
    let vuPeakR = 0;
    let lastInfoAt = 0;

    function save() {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {}
    }

    function ensureGraph() {
      if (attached || failed || !audioEl) return attached;
      const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
      if (!AudioCtx) { failed = true; return false; }
      try {
        ctx = new AudioCtx();
        sourceNode = ctx.createMediaElementSource(audioEl);
        agcGainNode = ctx.createGain();
        preampNode = ctx.createGain();
        eqNodes = EQ_BANDS.map(band => {
          const node = ctx.createBiquadFilter();
          node.type = band.type;
          node.frequency.value = band.freq;
          if (band.type === 'peaking') node.Q.value = 1.4;
          node.gain.value = 0;
          return node;
        });

        dryNode = ctx.createGain();
        wetNode = ctx.createGain();
        convolverNode = ctx.createConvolver();
        convolverNode.buffer = createImpulseResponse(ctx);
        const mixSum = ctx.createGain();

        pannerNode = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
        limiterNode = ctx.createDynamicsCompressor();
        limiterNode.knee.value = 6;
        limiterNode.attack.value = 0.003;
        limiterNode.release.value = 0.12;

        analyserMain = ctx.createAnalyser();
        analyserMain.fftSize = 2048;
        analyserMain.smoothingTimeConstant = 0.78;

        const splitter = ctx.createChannelSplitter(2);
        analyserL = ctx.createAnalyser();
        analyserR = ctx.createAnalyser();
        analyserL.fftSize = 1024;
        analyserR.fftSize = 1024;

        let cur = sourceNode;
        cur.connect(agcGainNode);
        cur = agcGainNode;
        cur.connect(preampNode);
        cur = preampNode;
        for (const eq of eqNodes) {
          cur.connect(eq);
          cur = eq;
        }
        cur.connect(dryNode);
        cur.connect(convolverNode);
        convolverNode.connect(wetNode);
        dryNode.connect(mixSum);
        wetNode.connect(mixSum);

        cur = mixSum;
        if (pannerNode) {
          cur.connect(pannerNode);
          cur = pannerNode;
        }
        cur.connect(limiterNode);
        limiterNode.connect(analyserMain);
        analyserMain.connect(splitter);
        splitter.connect(analyserL, 0);
        splitter.connect(analyserR, 1);
        analyserMain.connect(ctx.destination);

        freqData = new Uint8Array(analyserMain.frequencyBinCount);
        timeData = new Uint8Array(analyserMain.fftSize);
        leftTime = new Uint8Array(analyserL.fftSize);
        rightTime = new Uint8Array(analyserR.fftSize);

        attached = true;
        applyAudioNodes();
        return true;
      } catch {
        failed = true;
        return false;
      }
    }

    function applyAudioNodes() {
      if (!attached || !ctx) return;
      const now = ctx.currentTime;
      if (state.bypass) {
        currentAgcDb = 0;
        if (agcGainNode) agcGainNode.gain.setTargetAtTime(1, now, 0.015);
        preampNode.gain.setTargetAtTime(1, now, 0.015);
        for (const eq of eqNodes) eq.gain.setTargetAtTime(0, now, 0.015);
        dryNode.gain.setTargetAtTime(1, now, 0.015);
        wetNode.gain.setTargetAtTime(0, now, 0.015);
        if (pannerNode) pannerNode.pan.setTargetAtTime(0, now, 0.015);
        limiterNode.threshold.setTargetAtTime(0, now, 0.015);
        limiterNode.ratio.setTargetAtTime(1, now, 0.015);
        return;
      }
      if (!state.autoLevel) {
        currentAgcDb = 0;
        if (agcGainNode) agcGainNode.gain.setTargetAtTime(1, now, 0.02);
      } else if (agcGainNode) {
        agcGainNode.gain.setTargetAtTime(dbToGain(currentAgcDb), now, 0.04);
      }
      preampNode.gain.setTargetAtTime(dbToGain(state.preamp), now, 0.015);
      eqNodes.forEach((eq, i) => eq.gain.setTargetAtTime(state.gains[i] || 0, now, 0.015));
      const wet = clamp(state.reverb, 0, 60, 0) / 100;
      dryNode.gain.setTargetAtTime(1 - wet * 0.35, now, 0.02);
      wetNode.gain.setTargetAtTime(wet, now, 0.02);
      if (pannerNode) pannerNode.pan.setTargetAtTime(clamp(state.balance, -100, 100, 0) / 100, now, 0.015);
      const effectiveLimiter = state.limiter || state.autoLevel;
      limiterNode.threshold.setTargetAtTime(effectiveLimiter ? -1 : 0, now, 0.015);
      limiterNode.ratio.setTargetAtTime(effectiveLimiter ? 12 : 1, now, 0.015);
    }

    function tickAutoLevel() {
      if (!attached || !ctx || !analyserMain || !timeData || !audioEl || audioEl.paused) return;
      if (state.bypass || !state.autoLevel || agcLocked) {
        if (agcTimer) { window.clearInterval(agcTimer); agcTimer = 0; }
        return;
      }
      analyserMain.getByteTimeDomainData(timeData);
      const stat = computeChannelRms(timeData);
      if (stat.rms > 0) {
        const db = 20 * Math.log10(Math.max(stat.rms, 1e-6));
        if (db >= -48) calibrateSamples.push(stat.rms);
      }
      const elapsed = Date.now() - calibrateStartedAt;
      if (calibrateSamples.length >= 14 || (elapsed >= 3500 && calibrateSamples.length >= 4) || elapsed >= 5000) {
        currentAgcDb = computeCalibrationGain(calibrateSamples);
        agcLocked = true;
        agcLockMode = 'sampled';
        if (agcGainNode) {
          agcGainNode.gain.setTargetAtTime(dbToGain(currentAgcDb), ctx.currentTime, 0.08);
        }
        if (agcTimer) { window.clearInterval(agcTimer); agcTimer = 0; }
        updateAgcReadout();
      }
    }

    function syncAgcLoop() {
      if (typeof window === 'undefined') return;
      if (audioEl && !audioEl.paused && attached && state.autoLevel && !state.bypass && !agcLocked) {
        if (!agcTimer) {
          if (!calibrateStartedAt) calibrateStartedAt = Date.now();
          agcTimer = window.setInterval(tickAutoLevel, 120);
        }
      } else if (agcTimer) {
        window.clearInterval(agcTimer);
        agcTimer = 0;
      }
    }

    function setTrackLoudness(replayGainDb) {
      if (agcTimer) { window.clearInterval(agcTimer); agcTimer = 0; }
      calibrateSamples = [];
      calibrateStartedAt = 0;
      if (Number.isFinite(Number(replayGainDb)) && replayGainDb !== null && replayGainDb !== '') {
        currentAgcDb = Math.round(clamp(Number(replayGainDb), -10, 10, 0) * 100) / 100;
        agcLocked = true;
        agcLockMode = 'lufs';
      } else {
        currentAgcDb = 0;
        agcLocked = false;
        agcLockMode = 'calibrating';
      }
      if (attached && ctx && agcGainNode) {
        const targetLinear = (!state.bypass && state.autoLevel) ? dbToGain(currentAgcDb) : 1;
        agcGainNode.gain.setValueAtTime(targetLinear, ctx.currentTime);
      }
      updateAgcReadout();
    }

    function resetAutoLevel() {
      setTrackLoudness(null);
    }

    function updateAgcReadout() {
      if (typeof document === 'undefined') return;
      const el = document.querySelector('#musicDspAgcVal');
      if (!el) return;
      if (state.bypass || !state.autoLevel) {
        el.textContent = '已关闭';
        return;
      }
      if (!agcLocked && agcLockMode === 'calibrating') {
        el.textContent = '采样中…';
        return;
      }
      const sign = currentAgcDb > 0.05 ? '+' : '';
      const prefix = agcLockMode === 'lufs' ? '恒定 ' : (agcLockMode === 'sampled' ? '锁定 ' : '');
      el.textContent = `${prefix}${sign}${currentAgcDb.toFixed(1)} dB`;
    }

    function dspStatusLabel() {
      if (state.bypass) return 'DSP 直通';
      const parts = [];
      if (state.autoLevel) {
        if (!agcLocked && agcLockMode === 'calibrating') {
          parts.push('响度采样中');
        } else {
          const sign = currentAgcDb > 0.05 ? '+' : '';
          parts.push(`恒定响度 ${sign}${currentAgcDb.toFixed(1)}dB`);
        }
      }
      const presetLabel = DSP_PRESETS[state.preset]?.name || '自定义';
      if (state.preset !== 'flat' || state.gains.some(g => g !== 0)) parts.push(`EQ: ${presetLabel}`);
      if (state.preamp !== 0) parts.push(`增益 ${state.preamp > 0 ? '+' : ''}${state.preamp}dB`);
      if (state.reverb > 0) parts.push(`混响 ${state.reverb}%`);
      if (state.limiter) parts.push('防爆音');
      return parts.length ? parts.join(' · ') : '直通原声';
    }

    function updateTelemetry(peakDb = null) {
      if (typeof document === 'undefined') return;
      const infoEl = document.querySelector('#musicDspInfo');
      if (infoEl) {
        const sr = ctx?.sampleRate ? `${(ctx.sampleRate / 1000).toFixed(1)} kHz` : 'FLAC 无损';
        const peakText = Number.isFinite(peakDb) ? `${peakDb.toFixed(1)} dBFS` : '-- dBFS';
        infoEl.textContent = `${sr} · ${peakText} · ${dspStatusLabel()}`;
      }
      const shortcut = document.querySelector('#musicDspShortcut');
      if (shortcut) {
        shortcut.classList.toggle('is-active', isEffectActive(state));
        shortcut.title = `音效工作台（${dspStatusLabel()}）`;
      }
    }

    function isVisualizerVisible() {
      if (typeof document === 'undefined') return false;
      if (document.hidden || state.collapsed) return false;
      const panel = document.querySelector('#music');
      return Boolean(panel && panel.classList.contains('visible'));
    }

    function drawIdleFrame() {
      if (typeof document === 'undefined') return;
      const canvas = document.querySelector('#musicVisualizerCanvas');
      if (!canvas) return;
      const c2d = canvas.getContext('2d');
      if (!c2d) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(240, canvas.clientWidth || 640);
      const h = Math.max(90, canvas.clientHeight || 112);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      c2d.save();
      c2d.scale(dpr, dpr);
      c2d.fillStyle = '#11161f';
      c2d.fillRect(0, 0, w, h);
      c2d.strokeStyle = 'rgba(212, 175, 102, 0.16)';
      c2d.lineWidth = 1;
      for (let y = 22; y < h; y += 22) {
        c2d.beginPath();
        c2d.moveTo(0, y + 0.5);
        c2d.lineTo(w, y + 0.5);
        c2d.stroke();
      }
      c2d.fillStyle = 'rgba(226, 232, 240, 0.52)';
      c2d.font = '12px system-ui, -apple-system, sans-serif';
      c2d.textAlign = 'center';
      c2d.fillText('播放无损音频后自动启动 Foobar 实时频谱与电平监视', w / 2, h / 2 + 4);
      c2d.restore();
    }

    function computeChannelRms(buf) {
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      return { rms: Math.sqrt(sum / buf.length), peak };
    }

    function renderFrame(ts) {
      rafId = 0;
      if (!audioEl || audioEl.paused || !attached || !isVisualizerVisible()) return;
      const canvas = document.querySelector('#musicVisualizerCanvas');
      if (!canvas) return;
      const c2d = canvas.getContext('2d');
      if (!c2d) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(240, canvas.clientWidth || 640);
      const h = Math.max(90, canvas.clientHeight || 112);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      c2d.save();
      c2d.scale(dpr, dpr);
      c2d.fillStyle = '#11161f';
      c2d.fillRect(0, 0, w, h);

      // Subtle Foobar grid
      c2d.strokeStyle = 'rgba(148, 163, 184, 0.11)';
      c2d.lineWidth = 1;
      for (let y = 20; y < h; y += 22) {
        c2d.beginPath();
        c2d.moveTo(0, y + 0.5);
        c2d.lineTo(w, y + 0.5);
        c2d.stroke();
      }

      analyserMain.getByteTimeDomainData(timeData);
      const mainStats = computeChannelRms(timeData);
      const peakDb = mainStats.peak > 0.0001 ? 20 * Math.log10(mainStats.peak) : -60;
      if (!lastInfoAt || ts - lastInfoAt > 180) {
        lastInfoAt = ts;
        updateTelemetry(peakDb);
      }

      if (state.vizMode === 'spectrum' || state.vizMode === 'mirror') {
        analyserMain.getByteFrequencyData(freqData);
        const bars = 48;
        const padX = 10;
        const gap = 3;
        const barW = Math.max(3, (w - padX * 2 - gap * (bars - 1)) / bars);
        const maxBin = Math.floor(freqData.length * 0.65);

        for (let i = 0; i < bars; i++) {
          const start = Math.floor(Math.pow(i / bars, 1.45) * maxBin);
          const end = Math.max(start + 1, Math.floor(Math.pow((i + 1) / bars, 1.45) * maxBin));
          let sum = 0;
          for (let b = start; b < end && b < freqData.length; b++) sum += freqData[b];
          const norm = Math.min(1, (sum / Math.max(1, end - start)) / 255);
          const x = padX + i * (barW + gap);

          if (state.vizMode === 'spectrum') {
            const barH = Math.max(2, norm * (h - 18));
            if (barH > peakCaps[i]) peakCaps[i] = barH;
            else peakCaps[i] = Math.max(2, peakCaps[i] - 0.85);

            const grad = c2d.createLinearGradient(0, h, 0, 10);
            grad.addColorStop(0, '#8a6423');
            grad.addColorStop(0.55, '#d4af66');
            grad.addColorStop(0.88, '#f59e0b');
            grad.addColorStop(1, '#ef4444');
            c2d.fillStyle = grad;

            // Segmented LED-style blocks (Foobar signature look)
            const segH = 4;
            const segGap = 2;
            const topY = h - 6 - barH;
            for (let sy = h - 6 - segH; sy >= topY; sy -= (segH + segGap)) {
              c2d.fillRect(x, sy, barW, segH);
            }
            // Peak hold cap
            c2d.fillStyle = '#fef3c7';
            c2d.fillRect(x, h - 6 - peakCaps[i] - 2, barW, 2);
          } else {
            const halfH = Math.max(2, norm * ((h - 16) / 2));
            const midY = h / 2;
            const grad = c2d.createLinearGradient(0, midY - halfH, 0, midY + halfH);
            grad.addColorStop(0, '#f5d08a');
            grad.addColorStop(0.5, '#b78d43');
            grad.addColorStop(1, '#f5d08a');
            c2d.fillStyle = grad;
            c2d.fillRect(x, midY - halfH, barW, halfH * 2);
          }
        }
      } else if (state.vizMode === 'oscilloscope') {
        c2d.strokeStyle = '#e5c687';
        c2d.lineWidth = 2;
        c2d.beginPath();
        const slice = w / timeData.length;
        for (let i = 0; i < timeData.length; i++) {
          const v = timeData[i] / 128 - 1;
          const y = h / 2 + v * (h * 0.42);
          if (i === 0) c2d.moveTo(0, y);
          else c2d.lineTo(i * slice, y);
        }
        c2d.stroke();
      } else if (state.vizMode === 'vu') {
        analyserL.getByteTimeDomainData(leftTime);
        analyserR.getByteTimeDomainData(rightTime);
        const lStat = computeChannelRms(leftTime);
        const rStat = computeChannelRms(rightTime);
        const toNorm = rms => Math.min(1, Math.max(0, (20 * Math.log10(Math.max(rms, 0.0005)) + 54) / 54));
        const lNorm = toNorm(lStat.rms);
        const rNorm = toNorm(rStat.rms);
        vuPeakL = lNorm > vuPeakL ? lNorm : Math.max(0, vuPeakL - 0.008);
        vuPeakR = rNorm > vuPeakR ? rNorm : Math.max(0, vuPeakR - 0.008);

        const drawMeter = (label, norm, peakNorm, clipped, y) => {
          const padL = 34;
          const padR = 26;
          const meterW = Math.max(80, w - padL - padR);
          const meterH = 22;
          c2d.fillStyle = '#cbd5e1';
          c2d.font = 'bold 12px monospace';
          c2d.textAlign = 'left';
          c2d.fillText(label, 12, y + 15);
          c2d.fillStyle = '#1e293b';
          c2d.fillRect(padL, y, meterW, meterH);
          const grad = c2d.createLinearGradient(padL, 0, padL + meterW, 0);
          grad.addColorStop(0, '#22c55e');
          grad.addColorStop(0.68, '#eab308');
          grad.addColorStop(0.9, '#f97316');
          grad.addColorStop(1, '#ef4444');
          c2d.fillStyle = grad;
          c2d.fillRect(padL, y + 2, meterW * norm, meterH - 4);
          c2d.fillStyle = '#ffffff';
          c2d.fillRect(padL + meterW * peakNorm, y + 1, 2, meterH - 2);
          // Clip LED
          c2d.fillStyle = clipped ? '#ef4444' : '#334155';
          c2d.beginPath();
          c2d.arc(w - 13, y + meterH / 2, 5, 0, Math.PI * 2);
          c2d.fill();
        };

        drawMeter('L', lNorm, vuPeakL, lStat.peak >= 0.98, Math.round(h * 0.22));
        drawMeter('R', rNorm, vuPeakR, rStat.peak >= 0.98, Math.round(h * 0.58));
      }

      c2d.restore();
      rafId = window.requestAnimationFrame(renderFrame);
    }

    function syncVisualizerLoop() {
      syncAgcLoop();
      if (typeof window === 'undefined') return;
      if (audioEl && !audioEl.paused && attached && isVisualizerVisible()) {
        if (!rafId) rafId = window.requestAnimationFrame(renderFrame);
      } else {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (isVisualizerVisible() && (!audioEl || audioEl.paused)) {
          drawIdleFrame();
        }
      }
    }

    function syncDomFromState() {
      if (typeof document === 'undefined') return;
      const card = document.querySelector('#musicFoobarCard');
      const toggle = document.querySelector('#toggleMusicWorkbench');
      if (card) card.hidden = state.collapsed;
      if (toggle) {
        toggle.classList.toggle('active', !state.collapsed);
        toggle.setAttribute('aria-expanded', String(!state.collapsed));
      }
      const presetSel = document.querySelector('#musicDspPreset');
      if (presetSel) presetSel.value = state.preset;
      const bypassEl = document.querySelector('#musicDspBypass');
      if (bypassEl) bypassEl.checked = state.bypass;
      const autoLevelEl = document.querySelector('#musicDspAutoLevel');
      if (autoLevelEl) autoLevelEl.checked = state.autoLevel;
      const limiterEl = document.querySelector('#musicDspLimiter');
      if (limiterEl) limiterEl.checked = state.limiter;
      updateAgcReadout();
      const preampEl = document.querySelector('#musicDspPreamp');
      if (preampEl) preampEl.value = String(state.preamp);
      const preampVal = document.querySelector('#musicDspPreampVal');
      if (preampVal) preampVal.textContent = `${state.preamp > 0 ? '+' : ''}${state.preamp} dB`;
      const reverbEl = document.querySelector('#musicDspReverb');
      if (reverbEl) reverbEl.value = String(state.reverb);
      const reverbVal = document.querySelector('#musicDspReverbVal');
      if (reverbVal) reverbVal.textContent = `${state.reverb}%`;
      const balEl = document.querySelector('#musicDspBalance');
      if (balEl) balEl.value = String(state.balance);
      const balVal = document.querySelector('#musicDspBalanceVal');
      if (balVal) balVal.textContent = state.balance === 0 ? '居中' : (state.balance < 0 ? `左 ${Math.abs(state.balance)}%` : `右 ${state.balance}%`);

      document.querySelectorAll('.music-viz-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.viz === state.vizMode);
      });
      document.querySelectorAll('.music-eq-slider').forEach((slider, idx) => {
        const g = state.gains[idx] || 0;
        slider.value = String(g);
        const valEl = slider.closest('.music-eq-band')?.querySelector('.music-eq-val');
        if (valEl) valEl.textContent = `${g > 0 ? '+' : ''}${g}`;
      });
      const deck = document.querySelector('.music-dsp-deck');
      if (deck) deck.classList.toggle('is-bypassed', state.bypass);
      updateTelemetry();
    }

    function buildEqRack() {
      if (typeof document === 'undefined') return;
      const rack = document.querySelector('#musicEqBands');
      if (!rack || rack.childElementCount > 0) return;
      const frag = document.createDocumentFragment();
      EQ_BANDS.forEach((band, idx) => {
        const col = document.createElement('div');
        col.className = 'music-eq-band';
        const val = document.createElement('span');
        val.className = 'music-eq-val';
        val.textContent = '0';
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'music-eq-slider';
        slider.min = '-12';
        slider.max = '12';
        slider.step = '0.5';
        slider.value = String(state.gains[idx] || 0);
        slider.dataset.band = String(idx);
        slider.setAttribute('aria-label', `${band.label}Hz 增益`);
        const lbl = document.createElement('span');
        lbl.className = 'music-eq-freq';
        lbl.textContent = band.label;
        col.append(val, slider, lbl);
        frag.appendChild(col);
      });
      rack.replaceChildren(frag);
    }

    function bindUi() {
      if (typeof document === 'undefined') return;
      buildEqRack();
      syncDomFromState();
      drawIdleFrame();

      document.querySelector('#toggleMusicWorkbench')?.addEventListener('click', () => {
        state.collapsed = !state.collapsed;
        save();
        syncDomFromState();
        syncVisualizerLoop();
      });

      document.querySelectorAll('.music-viz-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          const mode = tab.dataset.viz;
          if (!VIZ_MODES.includes(mode)) return;
          state.vizMode = mode;
          peakCaps.fill(0);
          save();
          syncDomFromState();
          syncVisualizerLoop();
        });
      });

      document.querySelector('#musicDspPreset')?.addEventListener('change', e => {
        const key = e.target.value;
        if (DSP_PRESETS[key]) {
          state.preset = key;
          state.bypass = false;
          state.gains = [...DSP_PRESETS[key].gains];
          state.preamp = DSP_PRESETS[key].preamp;
          state.reverb = DSP_PRESETS[key].reverb;
          save();
          applyAudioNodes();
          syncDomFromState();
        }
      });

      document.querySelector('#musicDspBypass')?.addEventListener('change', e => {
        state.bypass = Boolean(e.target.checked);
        save();
        applyAudioNodes();
        syncAgcLoop();
        syncDomFromState();
      });

      document.querySelector('#musicDspAutoLevel')?.addEventListener('change', e => {
        state.autoLevel = Boolean(e.target.checked);
        if (state.autoLevel) state.bypass = false;
        save();
        applyAudioNodes();
        syncAgcLoop();
        syncDomFromState();
      });

      document.querySelector('#musicDspLimiter')?.addEventListener('change', e => {
        state.limiter = Boolean(e.target.checked);
        save();
        applyAudioNodes();
        syncDomFromState();
      });

      document.querySelector('#musicDspReset')?.addEventListener('click', () => {
        state = normalizeDspState({ vizMode: state.vizMode, collapsed: state.collapsed, autoLevel: state.autoLevel });
        save();
        applyAudioNodes();
        syncAgcLoop();
        syncDomFromState();
      });

      document.querySelector('#musicEqBands')?.addEventListener('input', e => {
        const slider = e.target.closest('.music-eq-slider');
        if (!slider) return;
        const idx = Number(slider.dataset.band);
        if (!Number.isInteger(idx) || idx < 0 || idx >= EQ_BANDS.length) return;
        state.gains[idx] = Math.round(clamp(slider.value, -12, 12, 0) * 2) / 2;
        state.preset = 'custom';
        state.bypass = false;
        save();
        applyAudioNodes();
        syncDomFromState();
      });

      document.querySelector('#musicDspPreamp')?.addEventListener('input', e => {
        state.preamp = Math.round(clamp(e.target.value, -12, 12, 0) * 2) / 2;
        state.bypass = false;
        save();
        applyAudioNodes();
        syncDomFromState();
      });

      document.querySelector('#musicDspReverb')?.addEventListener('input', e => {
        state.reverb = Math.round(clamp(e.target.value, 0, 60, 0));
        state.bypass = false;
        save();
        applyAudioNodes();
        syncDomFromState();
      });

      document.querySelector('#musicDspBalance')?.addEventListener('input', e => {
        state.balance = Math.round(clamp(e.target.value, -100, 100, 0));
        state.bypass = false;
        save();
        applyAudioNodes();
        syncDomFromState();
      });

      document.addEventListener('visibilitychange', syncVisualizerLoop);
      document.querySelectorAll('.nav').forEach(btn => {
        btn.addEventListener('click', () => setTimeout(syncVisualizerLoop, 50));
      });
    }

    function attach(el) {
      if (!el) return;
      audioEl = el;
      ensureGraph();
      if (ctx && ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      syncVisualizerLoop();
    }

    function openWorkbench() {
      state.collapsed = false;
      save();
      syncDomFromState();
      syncVisualizerLoop();
      document.querySelector('#musicFoobarCard')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }

    return {
      attach,
      bindUi,
      openWorkbench,
      setTrackLoudness,
      resetAutoLevel,
      syncVisualizerLoop,
      getState: () => ({ ...state, gains: [...state.gains], currentAgcDb, agcLocked, agcLockMode })
    };
  }

  const controller = createController();
  if (typeof window !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => controller.bindUi());
  }

  return {
    EQ_BANDS,
    DSP_PRESETS,
    VIZ_MODES,
    dbToGain,
    computeCalibrationGain,
    normalizeDspState,
    isEffectActive,
    attach: controller.attach,
    openWorkbench: controller.openWorkbench,
    setTrackLoudness: controller.setTrackLoudness,
    resetAutoLevel: controller.resetAutoLevel,
    syncVisualizerLoop: controller.syncVisualizerLoop,
    getState: controller.getState
  };
});
