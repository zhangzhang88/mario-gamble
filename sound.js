'use strict';
// 小瑪莉音效引擎：用 WebAudio 即時合成，模仿老機台的 PSG 音源
// （脈衝方波、三角波貝斯、雜訊鼓）、FM 金屬鈴聲，再經過「機台小喇叭」濾波與一點電動間殘響。
window.MarioSound = (() => {
  let ctx = null;
  let bus = null;        // 所有音效的總線（會經過喇叭音色與殘響）
  let musicBus = null;   // 跑燈背景音樂
  let jingleBus = null;  // 中獎、特別獎等過場音樂
  let out = null;
  let noiseBuf = null;
  let muted = false;
  let loop = null;
  const waves = {};

  // ---------------------------------------------------------------- 基礎
  const midi = m => 440 * 2 ** ((m - 69) / 12);
  const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function hz(name) {
    const m = /^([A-G])([#b]?)(\d)$/.exec(name);
    return midi(NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (+m[3] + 1) * 12);
  }

  function init() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    if (!ctx) build(AC);
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  }

  function build(AC) {
    ctx = new AC();
    out = ctx.createGain();
    out.gain.value = muted ? 0 : 0.9;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 12;
    comp.ratio.value = 4;
    comp.attack.value = 0.002;
    comp.release.value = 0.12;

    // 機台小喇叭：切掉低頻、中高頻略微突出、高頻收邊
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 110;
    const pk = ctx.createBiquadFilter();
    pk.type = 'peaking';
    pk.frequency.value = 2300;
    pk.Q.value = 0.8;
    pk.gain.value = 3.5;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 8500;

    bus = ctx.createGain();
    bus.connect(hp);
    hp.connect(pk);
    pk.connect(lp);
    lp.connect(comp);

    // 電動間的空間感
    const verb = ctx.createConvolver();
    verb.buffer = impulse(1.3, 3);
    const wet = ctx.createGain();
    wet.gain.value = 0.17;
    lp.connect(verb);
    verb.connect(wet);
    wet.connect(comp);

    comp.connect(out);
    out.connect(ctx.destination);

    musicBus = ctx.createGain();
    musicBus.gain.value = 0.26;
    musicBus.connect(bus);
    jingleBus = ctx.createGain();
    jingleBus.gain.value = 0.6;
    jingleBus.connect(bus);

    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  function impulse(sec, decay) {
    const len = Math.floor(ctx.sampleRate * sec);
    const b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay;
    }
    return b;
  }

  // 脈衝波（PSG 常見的 12.5% / 25% / 50% 工作週期）
  function pulseWave(duty) {
    if (waves[duty]) return waves[duty];
    const N = 48;
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    for (let k = 1; k < N; k++) re[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
    waves[duty] = ctx.createPeriodicWave(re, im);
    return waves[duty];
  }

  function env(g, t, { vol, dur, a = 0.003, hold = 0, dec = 0.08, sus = 0.5, rel = 0.04 }) {
    dur = Math.max(dur, a + hold + 0.002);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + a);
    g.gain.setTargetAtTime(vol * sus, t + a + hold, dec / 3);
    g.gain.setTargetAtTime(0.0001, t + dur, rel / 3);
    return t + dur + rel * 2.5;
  }

  // ---------------------------------------------------------------- 音源
  function tone(f, t, dur, o = {}) {
    const { wave = 'pulse', duty = 0.25, vol = 0.15, to = null, glide = dur, vib = 0, vibRate = 6, vibDelay = 0, detune = 0, dest = bus } = o;
    const osc = ctx.createOscillator();
    if (wave === 'pulse') osc.setPeriodicWave(pulseWave(duty));
    else osc.type = wave;
    osc.frequency.setValueAtTime(f, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + glide);
    if (detune) osc.detune.value = detune;
    const g = ctx.createGain();
    const end = env(g, t, { vol, dur, a: o.a, hold: o.hold, dec: o.dec, sus: o.sus, rel: o.rel });
    if (vib) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = vibRate;
      depth.gain.setValueAtTime(0, t + vibDelay);
      depth.gain.linearRampToValueAtTime(vib, t + vibDelay + 0.08);
      lfo.connect(depth).connect(osc.detune);
      lfo.start(t);
      lfo.stop(end);
    }
    osc.connect(g).connect(dest);
    osc.start(t);
    osc.stop(end);
  }

  function hiss(t, dur, o = {}) {
    const { vol = 0.15, type = 'bandpass', f = 3000, to = null, q = 1, dest = bus } = o;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.frequency.setValueAtTime(f, t);
    if (to) flt.frequency.exponentialRampToValueAtTime(to, t + dur);
    flt.Q.value = q;
    const g = ctx.createGain();
    const end = env(g, t, { vol, dur, a: o.a ?? 0.001, hold: o.hold ?? 0, dec: o.dec ?? dur, sus: o.sus ?? 0.3, rel: o.rel ?? 0.03 });
    src.connect(flt).connect(g).connect(dest);
    src.start(t, Math.random() * 0.8);
    src.stop(end);
  }

  // FM 合成的金屬鈴聲（投幣、中獎的「叮」）
  function bell(f, t, o = {}) {
    const { dur = 0.6, vol = 0.12, ratio = 3.5, index = 2, dest = bus } = o;
    const car = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const mg = ctx.createGain();
    const g = ctx.createGain();
    car.frequency.value = f;
    mod.frequency.value = f * ratio;
    mg.gain.setValueAtTime(f * index, t);
    mg.gain.exponentialRampToValueAtTime(f * 0.02 + 1, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    mod.connect(mg).connect(car.frequency);
    car.connect(g).connect(dest);
    car.start(t);
    mod.start(t);
    car.stop(t + dur + 0.02);
    mod.stop(t + dur + 0.02);
  }

  function kick(t, vol = 0.45, dest = bus) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(170, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + 0.25);
    hiss(t, 0.008, { vol: vol * 0.25, type: 'highpass', f: 2500, dest });
  }
  function snare(t, vol = 0.2, dest = bus) {
    hiss(t, 0.13, { vol, type: 'bandpass', f: 2400, q: 0.6, dec: 0.09, sus: 0.05, dest });
    tone(200, t, 0.05, { wave: 'triangle', vol: vol * 0.9, to: 140, sus: 0.2, dec: 0.04, dest });
  }
  function hat(t, vol = 0.06, dest = bus) {
    hiss(t, 0.03, { vol, type: 'highpass', f: 7500, dec: 0.02, sus: 0.05, dest });
  }
  function crash(t, vol = 0.12, dest = bus) {
    hiss(t, 0.9, { vol, type: 'highpass', f: 5000, dec: 0.7, sus: 0.1, rel: 0.4, dest });
  }
  function click(t, vol = 0.12) {
    hiss(t, 0.006, { vol, type: 'highpass', f: 3500 });
    tone(240, t, 0.03, { wave: 'triangle', vol: vol * 1.6, to: 80, sus: 0.1, dec: 0.02 });
  }

  // ---------------------------------------------------------------- 簡易音序器
  // 每個 token 是一個 16 分音符：音名（C5、F#4…）、'.' 休止、'-' 延長前一個音；
  // 鼓譜用 k=大鼓 s=小鼓 h=鈸 c=銅鈸，可組合（如 kh）。
  function parse(str) {
    const ev = [];
    let step = 0;
    let last = null;
    for (const tok of str.trim().split(/\s+/)) {
      if (tok === '-') { if (last) last.len++; }
      else if (tok === '.') last = null;
      else { last = { step, tok, len: 1 }; ev.push(last); }
      step++;
    }
    return { ev, steps: step };
  }

  const INST = {
    lead: (f, t, d, dest) => tone(f, t, d * 0.9, { duty: 0.25, vol: 0.12, vib: 14, vibRate: 6.5, vibDelay: 0.12, dec: 0.15, sus: 0.65, dest }),
    harm: (f, t, d, dest) => tone(f, t, d * 0.85, { duty: 0.125, vol: 0.07, dec: 0.12, sus: 0.5, dest }),
    arp:  (f, t, d, dest) => tone(f, t, d * 0.6, { duty: 0.125, vol: 0.06, dec: 0.05, sus: 0.25, dest }),
    bass: (f, t, d, dest) => tone(f, t, d * 0.8, { wave: 'triangle', vol: 0.3, dec: 0.1, sus: 0.7, dest }),
    bell: (f, t, d, dest) => bell(f, t, { dur: 0.5, vol: 0.08, ratio: 3.01, index: 1.2, dest }),
  };

  function playEvents(part, t0, stepDur, dest) {
    for (const e of part.ev) {
      const t = t0 + e.step * stepDur;
      if (part.inst === 'drum') {
        for (const ch of e.tok) {
          if (ch === 'k') kick(t, 0.42, dest);
          else if (ch === 's') snare(t, 0.2, dest);
          else if (ch === 'h') hat(t, 0.06, dest);
          else if (ch === 'c') crash(t, 0.11, dest);
        }
      } else {
        INST[part.inst](hz(e.tok), t, e.len * stepDur, dest);
      }
    }
  }

  function compile(song) {
    const parts = song.parts.map(([inst, str]) => ({ inst, ...parse(str) }));
    return { bpm: song.bpm, parts, steps: Math.max(...parts.map(p => p.steps)) };
  }

  // song 需先經過 compile()
  function playSong(c, at = 0) {
    const stepDur = 60 / c.bpm / 4;
    c.parts.forEach(p => playEvents(p, ctx.currentTime + 0.02 + at, stepDur, jingleBus));
    return c.steps * stepDur;
  }

  function startLoop(c, at = 0) {
    stopLoop(0.01);
    const stepDur = 60 / c.bpm / 4;
    const g = ctx.createGain();
    g.connect(musicBus);
    const L = { g, next: ctx.currentTime + 0.03 + at, timer: null };
    const schedule = () => {
      while (L.next < ctx.currentTime + 0.3) {
        c.parts.forEach(p => playEvents(p, L.next, stepDur, g));
        L.next += c.steps * stepDur;
      }
    };
    schedule();
    L.timer = setInterval(schedule, 120);
    loop = L;
  }

  function stopLoop(fade = 0.15) {
    if (!loop) return;
    const L = loop;
    loop = null;
    clearInterval(L.timer);
    const now = ctx.currentTime;
    L.g.gain.cancelScheduledValues(now);
    L.g.gain.setValueAtTime(L.g.gain.value, now);
    L.g.gain.linearRampToValueAtTime(0.0001, now + fade);
    setTimeout(() => L.g.disconnect(), (fade + 4) * 1000);
  }

  // ---------------------------------------------------------------- 曲目（原創 8-bit 風格）
  const SONGS = {
    // 跑燈時的背景音樂（循環）：C – F – G – C，琶音加旋律
    run: {
      bpm: 150,
      parts: [
        ['arp',  'E5 G5 C6 G5 E5 G5 C6 G5 F5 A5 C6 A5 F5 A5 C6 A5 D5 G5 B5 G5 D5 G5 B5 G5 E5 G5 C6 G5 C6 E6 G6 E6'],
        ['lead', 'E6 - . C6 G5 - C6 - F6 - . C6 A5 - C6 - D6 - . B5 G5 - B5 D6 C6 - E6 - G6 - . .'],
        ['bass', 'C3 . C4 . C3 . C4 . F2 . F3 . F2 . F3 . G2 . G3 . G2 . G3 . C3 . C4 . C3 . G2 .'],
        ['drum', 'k . h . s . h . k . h . s . h h k . h . s . h . k k h . s . s s'],
      ],
    },
    win: {
      bpm: 160,
      parts: [
        ['lead', 'G5 C6 E6 G6 - . E6 G6 C7 - - - - - - .'],
        ['harm', 'E5 G5 C6 E6 - . C6 E6 G6 - - - - - - .'],
        ['bass', 'C3 . . . G2 . . . C3 - - - - - - .'],
        ['drum', 'k . h . s . h h kc . . . . . . .'],
      ],
    },
    bigWin: {
      bpm: 150,
      parts: [
        ['lead', 'G5 . G5 G5 C6 - - . G5 . G5 G5 D6 - - . E6 . D6 C6 D6 . C6 B5 C6 - - - - - . .'],
        ['harm', 'E5 . E5 E5 E5 - - . D5 . D5 D5 B5 - - . C6 . B5 A5 B5 . A5 G5 E5 - - - - - . .'],
        ['bass', 'C3 . C3 C3 C3 . G2 . G2 . G2 G2 G2 . B2 . A2 . A2 . G2 . G2 . C3 - - - - - . .'],
        ['drum', 'k . s s k . h . k . s s k . h . k h s h k h s h kc . . . . . . .'],
        ['bell', '. . . . . . . . . . . . . . . . . . . . . . . . C7 . E7 . G7 . C8 .'],
      ],
    },
    bonus: {
      bpm: 180,
      parts: [
        ['lead', 'C6 C6 C6 . G6 - - - - .'],
        ['harm', 'E5 E5 E5 . B5 - - - - .'],
        ['bass', 'C3 C3 C3 . G2 - - - - .'],
        ['drum', 's s s . kc . . . . .'],
      ],
    },
    doubleWin: {
      bpm: 200,
      parts: [
        ['lead', 'C6 E6 G6 C7 - - E7 - - - - .'],
        ['harm', 'G5 C6 E6 G6 - - C7 - - - - .'],
        ['bass', 'C3 . . . . . C3 - - - - .'],
        ['drum', 'h h h k . . kc . . . . .'],
      ],
    },
    powerOn: {
      bpm: 170,
      parts: [
        ['arp',  'C5 E5 G5 C6 E6 G6 C7 - - - - .'],
        ['lead', '. . . . . . C6 - - - - .'],
        ['bass', 'C3 . . . . . C3 - - - - .'],
        ['drum', '. . . . . . kc . . . . .'],
      ],
    },
  };
  Object.keys(SONGS).forEach(k => { SONGS[k] = compile(SONGS[k]); });

  // ---------------------------------------------------------------- 對外的音效
  const now = () => ctx.currentTime + 0.005;
  const ok = () => ctx && !muted;
  const BET_SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31];

  return {
    init,
    setMuted(m) {
      muted = m;
      if (out) out.gain.setTargetAtTime(m ? 0 : 0.9, ctx.currentTime, 0.02);
      if (m) stopLoop(0.05);
    },

    // 押注：每多押一分音高往上爬（五聲音階），加上按鍵的機械聲
    bet(i, count) {
      if (!ok()) return;
      const t = now();
      const f = midi(72 + BET_SCALE[Math.min(count - 1, BET_SCALE.length - 1)]);
      click(t, 0.22);
      tone(f, t, 0.09, { duty: 0.125, vol: 0.26, dec: 0.06, sus: 0.45 });
      tone(f * 2, t + 0.01, 0.05, { duty: 0.25, vol: 0.09, sus: 0.2 });
    },

    button() {
      if (!ok()) return;
      const t = now();
      click(t, 0.24);
      tone(880, t, 0.05, { duty: 0.25, vol: 0.13, sus: 0.3 });
    },

    start() {
      if (!ok()) return;
      const t = now();
      click(t, 0.2);
      ['C5', 'E5', 'G5', 'C6', 'E6'].forEach((nm, k) => tone(hz(nm), t + k * 0.035, 0.06, { duty: 0.125, vol: 0.12, sus: 0.4 }));
    },

    runStart(at = 0.2) { if (ok()) startLoop(SONGS.run, at); },
    runStop() { if (ctx) stopLoop(0.12); },

    // 跑燈的「嘀」：快的時候輕輕帶過，減速時變成清楚的「嘟…嘟…」
    tick(delayMs) {
      if (!ok()) return;
      const t = now();
      if (delayMs < 55) {
        tone(1568, t, 0.016, { duty: 0.125, vol: 0.06, sus: 0.2, dec: 0.01 });
        return;
      }
      const d = Math.min(0.16, delayMs / 1000 * 0.55);
      tone(1046.5, t, d, { duty: 0.25, vol: 0.12, to: 1000, sus: 0.55, dec: d });
      tone(523.25, t, d, { wave: 'triangle', vol: 0.1, sus: 0.5, dec: d });
      hiss(t, 0.005, { vol: 0.05, type: 'highpass', f: 4000 });
    },

    // 停燈：鈴聲加和弦
    hit() {
      if (!ok()) return;
      const t = now();
      bell(hz('C7'), t, { dur: 0.7, vol: 0.12, ratio: 3.01, index: 1.4 });
      ['C6', 'E6', 'G6'].forEach(nm => tone(hz(nm), t, 0.14, { duty: 0.25, vol: 0.06, sus: 0.6 }));
      tone(hz('C3'), t, 0.18, { wave: 'triangle', vol: 0.25 });
    },

    win(big) { if (ok()) playSong(big ? SONGS.bigWin : SONGS.win); },

    // ONCE MORE：警報器般的上下滑音 + 鈴聲
    onceMore() {
      if (!ok()) return;
      const t = now();
      for (let k = 0; k < 4; k++) {
        const s = t + k * 0.26;
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.setPeriodicWave(pulseWave(0.25));
        o.frequency.setValueAtTime(620, s);
        o.frequency.exponentialRampToValueAtTime(1400, s + 0.13);
        o.frequency.exponentialRampToValueAtTime(620, s + 0.25);
        g.gain.setValueAtTime(0.0001, s);
        g.gain.linearRampToValueAtTime(0.09, s + 0.01);
        g.gain.setTargetAtTime(0.0001, s + 0.22, 0.02);
        o.connect(g).connect(bus);
        o.start(s);
        o.stop(s + 0.32);
        bell(k % 2 ? hz('G6') : hz('C7'), s, { dur: 0.3, vol: 0.06, ratio: 3.01, index: 1 });
      }
    },

    bonus() { if (ok()) playSong(SONGS.bonus); },

    // 銘謝惠顧：「哇～哇～」下滑
    none() {
      if (!ok()) return;
      const t = now();
      tone(hz('G4'), t, 0.3, { duty: 0.5, vol: 0.09, to: hz('F#4'), sus: 0.8 });
      tone(hz('F#4'), t + 0.36, 0.3, { duty: 0.5, vol: 0.09, to: hz('F4'), sus: 0.8 });
      tone(hz('F4'), t + 0.72, 0.7, { duty: 0.5, vol: 0.09, to: hz('E4'), glide: 0.7, vib: 40, vibRate: 7, vibDelay: 0.15, sus: 0.8, rel: 0.2 });
      tone(hz('G2'), t, 0.3, { wave: 'triangle', vol: 0.2 });
      tone(hz('F#2'), t + 0.36, 0.3, { wave: 'triangle', vol: 0.2 });
      tone(hz('F2'), t + 0.72, 0.7, { wave: 'triangle', vol: 0.2, to: hz('E2'), rel: 0.2 });
    },

    // 特別獎亮燈：逐顆往上爬的「叮」
    pop(k) {
      if (!ok()) return;
      const t = now();
      const f = midi(84 + [0, 4, 7, 12, 16, 19][k % 6]);
      bell(f, t, { dur: 0.5, vol: 0.24, ratio: 3.01, index: 1.5 });
      tone(f / 2, t, 0.12, { duty: 0.125, vol: 0.14, to: f, glide: 0.08, sus: 0.4 });
    },

    // 開火車：汽笛「嗚—嗚—」
    whistle() {
      if (!ok()) return;
      const t = now();
      [0, 0.5].forEach((off, k) => {
        [587.3, 740, 880].forEach(f => tone(f, t + off, k ? 0.6 : 0.35, {
          wave: 'sine', vol: 0.07, a: 0.04, sus: 0.9, rel: 0.12, vib: 18, vibRate: 5.5, to: f * 1.02, glide: 0.2,
        }));
        hiss(t + off, k ? 0.6 : 0.35, { vol: 0.04, type: 'bandpass', f: 1800, q: 2, a: 0.04, sus: 0.8 });
      });
    },
    chug(k) {
      if (!ok()) return;
      const t = now();
      hiss(t, 0.06, { vol: k % 2 ? 0.18 : 0.26, type: 'bandpass', f: k % 2 ? 900 : 600, q: 1.2, dec: 0.05, sus: 0.1 });
      tone(k % 2 ? 196 : 147, t, 0.04, { wave: 'triangle', vol: 0.25, sus: 0.2 });
    },

    // 投幣：金屬「鏗」+ 掉落聲 + 「叮咚」
    coin() {
      if (!ok()) return;
      const t = now();
      bell(2637, t, { dur: 0.5, vol: 0.16, ratio: 2.76, index: 1.6 });
      bell(3951, t + 0.004, { dur: 0.3, vol: 0.07, ratio: 3.1, index: 1 });
      [0.07, 0.12, 0.155, 0.18].forEach((d, k) => hiss(t + d, 0.02, { vol: 0.09 - k * 0.018, type: 'bandpass', f: 5200, q: 5, sus: 0.1 }));
      bell(hz('E6'), t + 0.26, { dur: 0.8, vol: 0.12, ratio: 2, index: 0.8 });
      tone(hz('E6'), t + 0.26, 0.12, { duty: 0.125, vol: 0.04 });
      bell(hz('C6'), t + 0.48, { dur: 1, vol: 0.12, ratio: 2, index: 0.8 });
      tone(hz('C6'), t + 0.48, 0.16, { duty: 0.125, vol: 0.04 });
    },

    // 算分 / 收分：一枚一枚硬幣的「鏘」
    count() {
      if (!ok()) return;
      const t = now();
      const f = [2093, 2349, 2637, 2794, 3136][Math.floor(Math.random() * 5)];
      bell(f, t, { dur: 0.12, vol: 0.15, ratio: 3.01, index: 1.1 });
      hiss(t, 0.01, { vol: 0.06, type: 'highpass', f: 6000 });
    },
    collected() {
      if (!ok()) return;
      const t = now();
      bell(hz('G6'), t, { dur: 0.5, vol: 0.1, ratio: 3.01, index: 1.2 });
      bell(hz('C7'), t + 0.08, { dur: 0.7, vol: 0.12, ratio: 3.01, index: 1.2 });
      ['C6', 'E6', 'G6'].forEach(nm => tone(hz(nm), t + 0.08, 0.16, { duty: 0.25, vol: 0.05 }));
    },

    // 比倍：數字跳動時的「嗶嗶」交替
    roll(k) {
      if (!ok()) return;
      const t = now();
      tone(k % 2 ? 1568 : 1175, t, 0.035, { duty: 0.25, vol: 0.17, sus: 0.4 });
    },
    doubleWin() { if (ok()) playSong(SONGS.doubleWin); },

    // 輸：「哇 哇 哇 哇～」
    lose() {
      if (!ok()) return;
      const t = now();
      ['G4', 'F#4', 'F4'].forEach((nm, k) => tone(hz(nm), t + k * 0.22, 0.18, { duty: 0.5, vol: 0.09, sus: 0.8 }));
      tone(hz('E4'), t + 0.66, 0.7, { duty: 0.5, vol: 0.09, vib: 45, vibRate: 7, vibDelay: 0.1, to: hz('D#4'), glide: 0.7, sus: 0.8, rel: 0.2 });
      tone(hz('E2'), t + 0.66, 0.7, { wave: 'triangle', vol: 0.2, rel: 0.2 });
    },

    // 錯誤：低沉的蜂鳴「噗—」
    error() {
      if (!ok()) return;
      const t = now();
      tone(98, t, 0.22, { duty: 0.5, vol: 0.055, sus: 0.9 });
      tone(104, t, 0.22, { duty: 0.5, vol: 0.055, sus: 0.9 });
    },

    clear() {
      if (!ok()) return;
      const t = now();
      click(t, 0.2);
      tone(1400, t, 0.18, { duty: 0.25, vol: 0.13, to: 220, sus: 0.7 });
    },

    powerOn() { if (ok()) playSong(SONGS.powerOn); },
  };
})();
