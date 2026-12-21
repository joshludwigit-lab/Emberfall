(function () {
  window.Emberfall = window.Emberfall || {};

  let ctx = null;

  function ensureCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function isEnabled() {
    return window.Emberfall.STATE.getState().settings?.sound !== false;
  }

  function tone(freq, duration, type = 'sine', gain = 0.08, endFreq = null, delay = 0) {
    if (!isEnabled()) return;
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(gain, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(g);
    g.connect(ac.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function noiseBurst(duration, gain = 0.07, filterFreq = 900, delay = 0) {
    if (!isEnabled()) return;
    const ac = ensureCtx();
    if (!ac) return;
    const now = ac.currentTime + delay;
    const bufferSize = Math.max(1, Math.floor(ac.sampleRate * duration));
    const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource();
    src.buffer = buffer;
    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterFreq, now);
    const g = ac.createGain();
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(ac.destination);
    src.start(now);
  }

  const SFX = {
    click() {
      tone(520, 0.055, 'triangle', 0.04, 380);
    },
    step() {
      noiseBurst(0.055, 0.035, 360);
    },
    dice() {
      for (let i = 0; i < 4; i++) {
        tone(340 + Math.random() * 260, 0.045, 'square', 0.022, 180, i * 0.045);
      }
    },
    hit() {
      noiseBurst(0.14, 0.11, 700);
      tone(150, 0.16, 'sawtooth', 0.08, 60);
    },
    crit() {
      noiseBurst(0.2, 0.14, 1200);
      tone(220, 0.12, 'sawtooth', 0.09, 110);
      tone(587, 0.22, 'triangle', 0.07, 880, 0.06);
      tone(880, 0.28, 'sine', 0.06, 1174, 0.12);
    },
    miss() {
      noiseBurst(0.1, 0.04, 1400);
      tone(280, 0.11, 'sine', 0.035, 140);
    },
    spell() {
      tone(320, 0.28, 'sine', 0.065, 760);
      tone(480, 0.24, 'triangle', 0.045, 240, 0.08);
      noiseBurst(0.22, 0.055, 1600, 0.04);
    },
    heal() {
      tone(523.25, 0.18, 'sine', 0.06, null, 0);
      tone(659.25, 0.18, 'sine', 0.06, null, 0.08);
      tone(783.99, 0.28, 'sine', 0.06, null, 0.16);
    },
    loot() {
      tone(740, 0.12, 'triangle', 0.06, null, 0);
      tone(988, 0.22, 'triangle', 0.06, null, 0.09);
    },
    trap() {
      noiseBurst(0.16, 0.12, 500);
      tone(190, 0.2, 'sawtooth', 0.08, 55);
    },
    levelUp() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, i) => tone(n, 0.28, 'triangle', 0.07, null, i * 0.1));
    },
    turn() {
      tone(392, 0.09, 'sine', 0.035, 440);
    },
  };

  window.Emberfall.AUDIO = SFX;
})();
