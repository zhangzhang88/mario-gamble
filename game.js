'use strict';
(() => {
  // ---------------------------------------------------------------- 設定
  const START_CREDIT = 500;     // 首次開台點數
  const COIN_VALUE = 100;       // 每次投幣
  const MAX_BET = 99;           // 每格押注上限
  const MAX_CREDIT = 999999;
  const MAX_WIN = 99999;
  const RTP = 0.97;             // 水位回饋率（長期吐分比例）
  const START_POOL = 500;       // 開台水位，讓新台比較有機會開出大獎
  const HIT_BOOST = 1.8;        // 有押注的格子落點權重加成（提高中獎機率）
  const STORE_KEY = 'mario-gamble-v1';
  const CRUISE_MS = 32;         // 跑燈全速時每格間隔（ms）
  const DECEL_STEPS = 16;       // 最後減速的格數（原為 12）
  const DECEL_MAX_MS = 570;     // 停下來前尾段的最大額外延遲（ms，原約 390）
  const DECEL_POWER = 2.3;      // 減速曲線陡度（越大尾段拖越慢）

  const Sound = window.MarioSound;

  // 押注順序（左 → 右），與押注鍵一致
  const SYMBOLS = [
    { id: 'bar',    name: 'BAR',  mult: 100, color: '#3a3a46', dark: '#15151c' },
    { id: 'seven',  name: '雙七', mult: 40,  img: 'img/seven.png',      color: '#e8262e', dark: '#8c0d12' },
    { id: 'star',   name: '雙星', mult: 30,  img: 'img/star.png',       color: '#ffb400', dark: '#a86a00' },
    { id: 'melon',  name: '西瓜', mult: 20,  img: 'img/watermelon.png', color: '#2fb24a', dark: '#14682a' },
    { id: 'bell',   name: '鈴鐺', mult: 20,  img: 'img/bell.png',       color: '#ffd23a', dark: '#a8810a' },
    { id: 'mango',  name: '芒果', mult: 15,  img: 'img/mango.png',      color: '#ff9a1f', dark: '#a85600' },
    { id: 'orange', name: '橘子', mult: 10,  img: 'img/orange.png',     color: '#ff6a1a', dark: '#a33600' },
    { id: 'apple',  name: '蘋果', mult: 5,   img: 'img/apple.png',      color: '#e8262e', dark: '#8c0d12' },
  ];
  const SYM_INDEX = Object.fromEntries(SYMBOLS.map((s, i) => [s.id, i]));

  // 24 顆燈，從左上角順時針。big 賠該符號倍率，small 只賠 ×2。w = 基礎落點權重
  const CELLS = [
    { sym: 'orange', size: 'big',   w: 3.15 },
    { sym: 'bell',   size: 'big',   w: 1.6 },
    { sym: 'bar',    mult: 50,  bars: 2, w: 0.45 },
    { sym: 'bar',    mult: 100, bars: 3, w: 0.22 },
    { sym: 'bar',    mult: 25,  bars: 1, w: 1.25 },
    { sym: 'apple',  size: 'big',   w: 4.2 },
    { sym: 'mango',  size: 'big',   w: 4.2 },
    { sym: 'melon',  size: 'big',   w: 1.6 },
    { sym: 'melon',  size: 'small', w: 7.5 },
    { once: true, w: 3.6 },
    { sym: 'apple',  size: 'big',   w: 4.2 },
    { sym: 'orange', size: 'small', w: 7.5 },
    { sym: 'orange', size: 'big',   w: 3.15 },
    { sym: 'bell',   size: 'big',   w: 1.6 },
    { sym: 'seven',  size: 'small', w: 7.5 },
    { sym: 'seven',  size: 'big',   w: 1.6 },
    { sym: 'apple',  size: 'big',   w: 4.2 },
    { sym: 'mango',  size: 'small', w: 7.5 },
    { sym: 'melon',  size: 'big',   w: 1.6 },
    { sym: 'star',   size: 'big',   w: 2.1 },
    { sym: 'star',   size: 'small', w: 7.5 },
    { sym: 'bell',   size: 'small', w: 7.5 },
    { once: true, w: 3.6 },
    { sym: 'apple',  size: 'small', w: 7.5 },
  ];
  CELLS.forEach(c => {
    if (c.once) return;
    c.bet = SYM_INDEX[c.sym];
    if (c.mult == null) c.mult = c.size === 'small' ? 2 : SYMBOLS[c.bet].mult;
  });
  const NON_ONCE = CELLS.map((c, i) => i).filter(i => !CELLS[i].once);

  const BONUS_TYPES = [
    { id: 'none',    name: '銘謝惠顧', w: 12 },
    { id: 'again',   name: '再來一次', w: 32 },
    { id: 'scatter', name: '天女散花', w: 14 },
    { id: 'train',   name: '開火車',   w: 11 },
    { id: 'small3',  name: '小三元',   w: 8 },
    { id: 'four',    name: '大四喜',   w: 6 },
    { id: 'big3',    name: '大三元',   w: 5 },
  ];

  // ---------------------------------------------------------------- 狀態
  const st = {
    credit: START_CREDIT,
    win: 0,
    pending: 0,          // 本局已決定、尚未入帳的派彩
    pool: START_POOL,
    bets: Array(8).fill(0),
    betsPaid: true,      // false = 畫面上是上一局保留的注碼（尚未扣點）
    phase: 'idle',       // idle | running | counting | win | double | collecting
    auto: false,
    pos: 0,
    muted: false,
  };
  let firstVisit = true;

  const sum = a => a.reduce((x, y) => x + y, 0);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const rnd = arr => arr[Math.floor(Math.random() * arr.length)];

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE_KEY));
      if (!d) return;
      firstVisit = false;
      st.credit = Math.max(0, Math.floor(d.bank ?? START_CREDIT));
      st.pool = Number.isFinite(d.pool) ? d.pool : START_POOL;
      st.muted = !!d.muted;
      if (Array.isArray(d.lastBets) && d.lastBets.length === 8) {
        st.bets = d.lastBets.map(v => Math.min(MAX_BET, Math.max(0, v | 0)));
        st.betsPaid = false;
      }
    } catch (e) { /* 無法讀取就當作新台 */ }
  }

  function save() {
    // 不論停在哪個階段，重新整理都不會吃掉或多送點數
    const paidBets = st.betsPaid && st.phase === 'idle' ? sum(st.bets) : 0;
    const bank = st.credit + st.win + st.pending + paidBets;
    const lastBets = st.betsPaid && st.phase === 'idle' ? Array(8).fill(0) : st.bets;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ bank, pool: st.pool, muted: st.muted, lastBets }));
    } catch (e) { /* 私密模式等情況，略過 */ }
  }

  // ---------------------------------------------------------------- 七段顯示器
  const NS = 'http://www.w3.org/2000/svg';
  const hSeg = y => `9,${y} 14,${y - 5} 42,${y - 5} 47,${y} 42,${y + 5} 14,${y + 5}`;
  const vSeg = (x, y1, y2) => `${x},${y1} ${x + 5},${y1 + 5} ${x + 5},${y2 - 5} ${x},${y2} ${x - 5},${y2 - 5} ${x - 5},${y1 + 5}`;
  const SEG_POLY = {
    a: hSeg(6), g: hSeg(50), d: hSeg(94),
    f: vSeg(6, 8, 48), b: vSeg(50, 8, 48), e: vSeg(6, 52, 92), c: vSeg(50, 52, 92),
  };
  const DIGIT_SEGS = {
    0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd',
    6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '',
  };

  function makeSeg(el, n) {
    const digits = [];
    for (let k = 0; k < n; k++) {
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '-11 0 68 100');
      svg.classList.add('digit');
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('transform', 'skewX(-6)');
      const segs = {};
      for (const s of 'abcdefg') {
        const p = document.createElementNS(NS, 'polygon');
        p.setAttribute('points', SEG_POLY[s]);
        g.appendChild(p);
        segs[s] = p;
      }
      svg.appendChild(g);
      el.appendChild(svg);
      digits.push(segs);
    }
    return {
      set(value) {
        const str = String(value).padStart(n, ' ').slice(-n);
        digits.forEach((d, k) => {
          const on = DIGIT_SEGS[str[k]] || '';
          for (const s in d) d[s].classList.toggle('on', on.includes(s));
        });
      },
    };
  }

  // ---------------------------------------------------------------- 畫面建構
  const $ = id => document.getElementById(id);
  const board = $('board');
  const cellEls = [];
  const slotEls = [];
  const betBtns = [];
  const betSegs = [];

  function cellPos(i) {               // [row, col]
    if (i <= 6) return [0, i];
    if (i <= 12) return [i - 6, 6];
    if (i <= 18) return [6, 18 - i];
    return [24 - i, 0];
  }
  function cellSide(i) {              // 燈號在格子的哪一側（朝向中央）
    if (i === 0) return 'tl';
    if (i === 6) return 'tr';
    if (i === 12) return 'br';
    if (i === 18) return 'bl';
    if (i < 6) return 'top';
    if (i < 12) return 'right';
    if (i < 18) return 'bottom';
    return 'left';
  }
  // 比倍時盤面左右兩半邊（各 11 格，中間第 3 欄留空當分界線）
  const LEFT_CELLS = CELLS.map((_, i) => i).filter(i => cellPos(i)[1] < 3);
  const RIGHT_CELLS = CELLS.map((_, i) => i).filter(i => cellPos(i)[1] > 3);

  function barStack(n) {
    return `<div class="bars bars-${n}">${'<span>BAR</span>'.repeat(n)}</div>`;
  }

  function buildBoard() {
    CELLS.forEach((c, i) => {
      const el = document.createElement('div');
      const [r, col] = cellPos(i);
      el.className = 'cell';
      el.style.gridRow = r + 1;
      el.style.gridColumn = col + 1;
      el.dataset.side = cellSide(i);
      let html = '';
      if (c.once) {
        el.classList.add('once');
        html = '<div class="once-txt"><span>ONCE</span><span>MORE</span></div>';
      } else if (c.sym === 'bar') {
        el.classList.add('bar');
        html = (c.mult !== 100 ? `<div class="mult-tag">×${c.mult}</div>` : '') + barStack(c.bars);
      } else {
        el.classList.add(c.size);
        html = `<img src="${SYMBOLS[c.bet].img}" alt="${SYMBOLS[c.bet].name}">`;
        if (c.size === 'small') html += '<div class="x2">×2</div>';
      }
      el.innerHTML = html + '<i class="lamp"></i>';
      board.appendChild(el);
      cellEls.push(el);
    });
  }

  function symbolFace(s, cls = '') {
    return s.id === 'bar' ? `<div class="bar-face ${cls}">${barStack(3)}</div>` : `<img class="${cls}" src="${s.img}" alt="${s.name}">`;
  }

  function buildBets() {
    const strip = $('betstrip');
    const grid = $('betGrid');
    SYMBOLS.forEach((s, i) => {
      const slot = document.createElement('div');
      slot.className = 'slot' + (i === 0 || i === 7 ? ' edge' : '');
      slot.innerHTML = `<div class="odds">${s.mult}</div><div class="seg"></div>`;
      slot.addEventListener('pointerdown', e => { e.preventDefault(); placeBet(i); });
      strip.appendChild(slot);
      slotEls.push(slot);
      betSegs.push(makeSeg(slot.querySelector('.seg'), 2));

      const b = document.createElement('button');
      b.className = 'bet-btn';
      b.setAttribute('aria-label', `${s.name} ×${s.mult}`);
      b.title = `${s.name} ×${s.mult}`;
      b.innerHTML = `<span class="bet-cap"><span class="bet-face">${symbolFace(s)}</span></span>`;
      b.addEventListener('pointerdown', e => { e.preventDefault(); pressFx(b); placeBet(i); });
      grid.appendChild(b);
      betBtns.push(b);
    });
  }

  function buildPaytable() {
    const rows = SYMBOLS.map(s => {
      const small = s.id === 'bar' ? '×50、×25' : '×2';
      return `<tr><td>${symbolFace(s, 'pt-ico')}</td><td>${s.name}</td><td><b>×${s.mult}</b></td><td>${small}</td></tr>`;
    }).join('');
    $('paytable').innerHTML = `<table><thead><tr><th></th><th>符號</th><th>大格</th><th>小格</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  const winSeg = makeSeg($('winDisp'), 5);
  const creditSeg = makeSeg($('creditDisp'), 6);
  const dbSeg = makeSeg($('dbDisp'), 2);
  let winShown = null;    // 動畫期間 WIN 顯示的暫時值

  // ---------------------------------------------------------------- 跑馬燈
  const Marquee = (() => {
    const box = $('marquee');
    const txt = $('mqText');
    let x = 0, w = 0, bw = 0, scrolling = false, last = 0, hold = 0;
    function frame(t) {
      const dt = Math.min(50, t - last);
      last = t;
      if (scrolling) {
        if (hold > 0) hold -= dt;
        else {
          x -= dt * 0.075 * parseFloat(getComputedStyle(document.documentElement).fontSize);
          if (x < -w) x = bw;
        }
        txt.style.transform = `translateX(${x}px)`;
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(t => { last = t; frame(t); });
    return {
      set(text, flash = false) {
        txt.textContent = text;
        w = txt.offsetWidth;
        bw = box.clientWidth;
        scrolling = w > bw - 20;
        x = scrolling ? 14 : (bw - w) / 2;
        hold = 1200;
        txt.style.transform = `translateX(${x}px)`;
        box.classList.remove('flash');
        if (flash) { void box.offsetWidth; box.classList.add('flash'); }
      },
    };
  })();
  const msg = (t, flash) => Marquee.set(t, flash);

  // ---------------------------------------------------------------- 繪製狀態
  function render() {
    creditSeg.set(st.credit);
    const w = winShown ?? st.win;
    winSeg.set(w > 0 ? w : 0);
    st.bets.forEach((v, i) => {
      betSegs[i].set(v);
      slotEls[i].classList.toggle('zero', v === 0);
      slotEls[i].classList.toggle('repeat', !st.betsPaid && v > 0);
    });
    const p = st.phase;
    const canBet = p === 'idle' || p === 'win' || p === 'collecting';
    betBtns.forEach(b => b.classList.toggle('off', !canBet));
    $('startBtn').disabled = !canBet;
    $('smallBtn').disabled = p !== 'win';
    $('bigBtn').disabled = p !== 'win';
    $('takeBtn').disabled = p !== 'win';
    $('shiftBtn').disabled = p !== 'win' || st.win <= 0 || st.credit <= 0 || st.win >= MAX_WIN;
    $('clearBtn').disabled = p !== 'idle' || sum(st.bets) === 0;
    $('autoBtn').classList.toggle('on', st.auto);
    $('muteBtn').classList.toggle('muted', st.muted);
    document.body.classList.toggle('can-double', p === 'win');
    const need = st.betsPaid ? 1 : Math.max(1, sum(st.bets));
    document.body.classList.toggle('no-credit', p === 'idle' && st.win === 0 && st.credit < need);
  }

  function pressFx(el) {
    el.classList.add('pressed');
    setTimeout(() => el.classList.remove('pressed'), 120);
  }

  // ---------------------------------------------------------------- 燈號
  let trail = [];
  function setCursor(i, withTrail) {
    trail.forEach(t => cellEls[t].classList.remove('cur', 't1', 't2'));
    cellEls[st.pos].classList.remove('cur');
    trail = withTrail ? [st.pos, trail[0]].filter(v => v != null && v !== i) : [];
    st.pos = i;
    cellEls[i].classList.add('cur');
    if (trail[0] != null) cellEls[trail[0]].classList.add('t1');
    if (trail[1] != null) cellEls[trail[1]].classList.add('t2');
  }

  // music = true 時，跑燈前段配背景音樂，減速時音樂收掉只剩「嘟…嘟…」
  async function runLight(to, laps = 2, quickStart = false, music = false) {
    const from = st.pos;
    const total = ((to - from + 24) % 24) + 24 * laps;
    const decelSteps = Math.min(DECEL_STEPS, total);
    let musicStopped = false;
    for (let s = 1; s <= total; s++) {
      const remain = total - s;
      let d;
      if (s <= 8 && !quickStart) d = 175 - s * 17;
      else if (remain < decelSteps) {
        const p = (decelSteps - remain) / decelSteps;
        d = CRUISE_MS + DECEL_MAX_MS * (p ** DECEL_POWER);
      } else d = CRUISE_MS;
      if (music && !musicStopped && d >= 50) {
        musicStopped = true;
        Sound.runStop();
      }
      setCursor((from + s) % 24, d < 70);
      Sound.tick(d);
      await sleep(d);
    }
    if (music && !musicStopped) Sound.runStop();
    setCursor(to, false);
  }

  async function flashHit(i) {
    Sound.hit();
    cellEls[i].classList.add('hit');
    await sleep(900);
    cellEls[i].classList.remove('hit');
  }

  async function runTrain(cells) {
    const n = cells.length;
    const head = cells[n - 1];
    const from = st.pos;
    const total = ((head - from + 24) % 24) + 24;
    const body = [];
    for (let s = 1; s <= total; s++) {
      const p = (from + s) % 24;
      body.push(p);
      if (body.length > n) cellEls[body.shift()].classList.remove('train');
      cellEls[p].classList.add('train');
      Sound.chug(s);
      const remain = total - s;
      const trainDecel = 8;
      const d = remain < trainDecel
        ? 70 + 400 * (((trainDecel - remain) / trainDecel) ** 2)
        : 70;
      await sleep(d);
    }
    body.forEach(p => { cellEls[p].classList.remove('train'); cellEls[p].classList.add('lit'); });
  }

  function clearBoardMarks() {
    board.classList.remove('db-mode');
    cellEls.forEach(el => el.classList.remove('lit', 'winning', 'train', 'hit', 'db-small', 'db-big', 'db-win'));
    slotEls.forEach(el => el.classList.remove('winning'));
  }
  function clearWinBlink() {
    cellEls.forEach(el => el.classList.remove('winning', 'db-win'));
    slotEls.forEach(el => el.classList.remove('winning'));
    $('chipSmall').classList.remove('win');
    $('chipBig').classList.remove('win');
  }

  function banner(text, ms, tone = 'gold') {
    const b = $('banner');
    b.innerHTML = `<span class="bn-${tone}">${text}</span>`;
    return sleep(ms).then(() => { b.innerHTML = ''; });
  }

  // ---------------------------------------------------------------- 開獎邏輯
  function payOf(i, bets) {
    const c = CELLS[i];
    return c.once ? 0 : bets[c.bet] * c.mult;
  }
  // 有押到的格子比較容易停（落點權重 × HIT_BOOST）
  function weightOf(i, bets) {
    return CELLS[i].w * (payOf(i, bets) > 0 ? HIT_BOOST : 1);
  }
  function pick(items) {
    let r = Math.random() * sum(items.map(x => x.w));
    for (const it of items) { if ((r -= it.w) < 0) return it; }
    return items[items.length - 1];
  }

  // 依水位挑出這局要停的格子：吐分不會超過目前累積的水位
  function decideOutcome(bets) {
    st.pool += sum(bets) * RTP;
    const cands = CELLS.map((c, i) => ({ i, w: weightOf(i, bets), pay: payOf(i, bets) })).filter(x => x.pay <= st.pool);
    const t = pick(cands);
    const out = { target: t.i, payout: t.pay, bonus: null, cells: [t.i] };
    if (CELLS[t.i].once) {
      out.bonus = decideBonus(bets);
      out.payout = out.bonus.payout;
      out.cells.push(...out.bonus.cells);
    }
    st.pool -= out.payout;
    return out;
  }

  function decideBonus(bets) {
    let types = BONUS_TYPES.slice();
    while (types.length) {
      const t = pick(types);
      types = types.filter(x => x !== t);
      const b = buildBonus(t.id, bets);
      if (b && b.payout <= st.pool) return { ...b, id: t.id, name: t.name };
    }
    return { id: 'none', name: '銘謝惠顧', cells: [], payout: 0 };
  }

  function buildBonus(id, bets) {
    const total = cells => sum(cells.map(i => payOf(i, bets)));
    const fixed = cells => ({ cells, payout: total(cells) });
    switch (id) {
      case 'none': return { cells: [], payout: 0 };
      case 'again': {
        const c = NON_ONCE.map(i => ({ i, w: weightOf(i, bets), pay: payOf(i, bets) })).filter(x => x.pay <= st.pool);
        const t = pick(c);
        return { cells: [t.i], payout: t.pay };
      }
      case 'scatter': {
        const n = 2 + Math.floor(Math.random() * 3);
        let left = NON_ONCE.map(i => ({ i, w: CELLS[i].w }));
        const cells = [];
        while (cells.length < n) {
          const x = pick(left);
          cells.push(x.i);
          left = left.filter(p => p !== x);
        }
        return fixed(cells);
      }
      case 'train': {
        const n = 3 + Math.floor(Math.random() * 3);
        for (let k = 0; k < 8; k++) {
          const head = Math.floor(Math.random() * 24);
          const cells = Array.from({ length: n }, (_, j) => (head - n + 1 + j + 24) % 24);
          if (total(cells) <= st.pool) return fixed(cells);
        }
        return null;
      }
      case 'small3': return fixed([rnd([0, 12]), rnd([1, 13]), 6]);
      case 'big3':   return fixed([rnd([7, 18]), 15, 19]);
      case 'four':   return fixed([5, 10, 16, 23]);
    }
    return null;
  }

  // ---------------------------------------------------------------- 玩家操作
  let collectToken = 0;

  function collectNow() {
    collectToken++;
    if (st.win > 0) {
      st.credit = Math.min(MAX_CREDIT, st.credit + st.win);
      st.win = 0;
    }
    winShown = null;
    st.phase = 'idle';
    clearWinBlink();
    clearDoubleBoard();
    $('smallBtn').classList.remove('picked');
    $('bigBtn').classList.remove('picked');
  }

  function placeBet(i) {
    Sound.init();
    if (st.phase === 'win' || st.phase === 'collecting') collectNow();
    if (st.phase !== 'idle') return;
    if (!st.betsPaid) {               // 上一局保留的注碼 → 重新押注
      st.bets = Array(8).fill(0);
      st.betsPaid = true;
      clearBoardMarks();
      resetDoubleDisplay();
    }
    if (st.credit < 1) {
      Sound.error();
      msg('點數不足！請按【投幣】+100', true);
      render();
      return;
    }
    if (st.bets[i] >= MAX_BET) { Sound.error(); return; }
    st.bets[i]++;
    st.credit--;
    Sound.bet(i, st.bets[i]);
    pressFx(slotEls[i]);
    msg(`押 ${SYMBOLS[i].name} ${st.bets[i]} 分　｜　總押注 ${sum(st.bets)} 分　｜　按【開始】`);
    save();
    render();
  }

  function clearBets() {
    if (st.phase !== 'idle') return;
    if (st.betsPaid) st.credit += sum(st.bets);
    st.bets = Array(8).fill(0);
    st.betsPaid = true;
    clearBoardMarks();
    resetDoubleDisplay();
    Sound.clear();
    msg('已清除押注，請重新押注');
    save();
    render();
  }

  async function startRound() {
    Sound.init();
    if (st.phase === 'win' || st.phase === 'collecting') collectNow();
    if (st.phase !== 'idle') return;
    const total = sum(st.bets);
    if (!total) {
      Sound.error();
      msg('請先按押注鍵押注，再按【開始】', true);
      stopAuto();
      return;
    }
    if (!st.betsPaid) {
      if (st.credit < total) {
        Sound.error();
        msg(`點數不足，續押需要 ${total} 分，請按【投幣】`, true);
        stopAuto();
        render();
        return;
      }
      st.credit -= total;
      st.betsPaid = true;
    }

    clearBoardMarks();
    resetDoubleDisplay();
    st.phase = 'running';
    const out = decideOutcome(st.bets);
    st.pending = out.payout;
    save();
    render();
    msg(`總押注 ${total} 分　祝您好運！`);
    Sound.start();
    Sound.runStart(0.2);

    await runLight(out.target, Math.random() < 0.35 ? 3 : 2, false, true);
    await flashHit(out.target);
    if (out.bonus) await playBonus(out);

    // 結算
    st.betsPaid = false;
    const pay = out.payout;
    const winners = out.cells.filter(i => payOf(i, st.bets) > 0);
    winners.forEach(i => cellEls[i].classList.add('lit', 'winning'));
    new Set(winners.map(i => CELLS[i].bet)).forEach(b => slotEls[b].classList.add('winning'));

    st.pending = 0;
    if (pay > 0) {
      st.win = Math.min(MAX_WIN, pay);
      st.phase = 'counting';
      save();
      render();
      const big = pay >= total * 10;
      Sound.win(big);
      if (big) banner(`WIN ${pay}`, 1600, 'win');
      await countUp(st.win);
      st.phase = 'win';
      msg(`恭喜中獎 ${st.win} 分！按【得分】收分，或押【大】【小】比倍`, true);
    } else {
      st.phase = 'idle';
      msg(st.credit >= total ? '可惜沒中！直接按【開始】以同樣注碼續押' : '可惜沒中！點數不足續押，請重新押注或按【投幣】');
    }
    save();
    render();
    if (st.auto) autoNext();
  }

  async function countUp(target) {
    const steps = Math.min(24, target);
    for (let k = 1; k <= steps; k++) {
      winShown = Math.round(target * k / steps);
      render();
      if (k % 2) Sound.count();
      await sleep(32);
    }
    winShown = null;
  }

  async function playBonus(out) {
    const b = out.bonus;
    cellEls[out.target].classList.add('lit');
    Sound.onceMore();
    msg('★ ONCE MORE ★ 特別獎！', true);
    await banner('ONCE MORE', 1150);
    if (b.id === 'none') {
      Sound.none();
      await banner(b.name, 1500, 'gray');
      msg('銘謝惠顧，再接再厲！');
      return;
    }
    Sound.bonus();
    await banner(b.name, 1000);
    msg(`★ ${b.name} ★`, true);
    if (b.id === 'again') {
      await runLight(b.cells[0], 1, true);
      await flashHit(b.cells[0]);
      cellEls[b.cells[0]].classList.add('lit');
    } else if (b.id === 'train') {
      Sound.whistle();
      await sleep(500);
      await runTrain(b.cells);
    } else {
      const cells = b.id === 'scatter' ? b.cells : b.cells.slice().sort((x, y) => x - y);
      for (let k = 0; k < cells.length; k++) {
        cellEls[cells[k]].classList.add('lit', 'hit');
        Sound.pop(k);
        await sleep(420);
        cellEls[cells[k]].classList.remove('hit');
      }
      await sleep(300);
    }
  }

  async function collect() {
    if (st.phase !== 'win' || st.win <= 0) return;
    st.phase = 'collecting';
    render();
    const token = ++collectToken;
    const steps = Math.min(30, st.win);
    for (let k = steps; k > 0; k--) {
      if (token !== collectToken) return;
      const chunk = Math.ceil(st.win / k);
      st.win -= chunk;
      st.credit = Math.min(MAX_CREDIT, st.credit + chunk);
      if (k % 2) Sound.count();
      render();
      await sleep(30);
    }
    if (token !== collectToken) return;
    collectNow();
    Sound.collected();
    msg('得分完成！繼續押注，或直接按【開始】續押');
    save();
    render();
  }

  function shiftToWin() {
    if (st.phase !== 'win' || st.win <= 0) return;
    if (st.credit <= 0 || st.win >= MAX_WIN) { Sound.error(); return; }
    const add = Math.min(st.win, st.credit, MAX_WIN - st.win);
    if (add <= 0) { Sound.error(); return; }
    st.credit -= add;
    st.win += add;
    Sound.count();
    msg(`左移加碼 +${add} 分！目前比倍區 ${st.win} 分`, true);
    save();
    render();
  }

  async function doubleUp(guessBig) {
    if (st.phase !== 'win' || st.win <= 0) return;
    if (st.win * 2 > MAX_WIN) { Sound.error(); msg('已達比倍上限，請按【得分】', true); return; }
    const before = st.win;
    const n = 1 + Math.floor(Math.random() * 14);
    const isBig = n >= 8;
    const ok = isBig === guessBig;
    st.phase = 'double';
    st.win = ok ? before * 2 : 0;
    winShown = before;
    save();             // 結果先存檔，重新整理也不能反悔
    render();
    clearBoardMarks();
    resetDoubleDisplay();
    board.classList.add('db-mode');
    $(guessBig ? 'chipBig' : 'chipSmall').classList.add('pick');
    $(guessBig ? 'bigBtn' : 'smallBtn').classList.add('picked');
    msg(`押【${guessBig ? '大' : '小'}】… 1–7 小、8–14 大`);
    const base = Math.random() < 0.5 ? 16 : 18;
    const total = isBig ? base : base + 1;
    for (let k = 0; k < total; k++) {
      const stepBig = (k % 2) === 1;
      const last = k === total - 1;
      setDoubleSide(stepBig ? 'big' : 'small');
      dbSeg.set(last ? n : (stepBig ? 8 + Math.floor(Math.random() * 7) : 1 + Math.floor(Math.random() * 7)));
      Sound.roll(stepBig ? 1 : 0);
      const p = k / (total - 1);
      await sleep(last ? 460 : 75 + 480 * (p ** 2.4));
    }
    winShown = null;
    if (ok) {
      $(isBig ? 'chipBig' : 'chipSmall').classList.add('win');
      (isBig ? RIGHT_CELLS : LEFT_CELLS).forEach(i => cellEls[i].classList.add('db-win'));
      Sound.doubleWin();
      st.phase = 'win';
      msg(`${n} 點【${isBig ? '大' : '小'}】猜中了！贏分加倍為 ${st.win} 分`, true);
    } else {
      Sound.lose();
      st.phase = 'idle';
      clearWinBlink();
      msg(`${n} 點【${isBig ? '大' : '小'}】沒猜中，贏分歸零…`, true);
    }
    save();
    render();
  }

  function setDoubleSide(side) {
    $('chipSmall').classList.toggle('on', side === 'small');
    $('chipBig').classList.toggle('on', side === 'big');
    LEFT_CELLS.forEach(i => cellEls[i].classList.toggle('db-small', side === 'small'));
    RIGHT_CELLS.forEach(i => cellEls[i].classList.toggle('db-big', side === 'big'));
  }

  function clearDoubleBoard() {
    board.classList.remove('db-mode');
    cellEls.forEach(el => el.classList.remove('db-small', 'db-big', 'db-win'));
  }

  function resetDoubleDisplay() {
    dbSeg.set('  ');
    $('chipSmall').className = '';
    $('chipBig').className = '';
    $('smallBtn').classList.remove('picked');
    $('bigBtn').classList.remove('picked');
    clearDoubleBoard();
  }

  function insertCoin() {
    if (st.credit + COIN_VALUE > MAX_CREDIT) { Sound.error(); return; }
    st.credit += COIN_VALUE;
    Sound.coin();
    msg(`投幣成功 +${COIN_VALUE} 點，目前 ${st.credit} 點`, true);
    save();
    render();
  }

  function stopAuto() {
    if (!st.auto) return;
    st.auto = false;
    render();
  }

  function toggleAuto() {
    st.auto = !st.auto;
    render();
    if (!st.auto) { msg('自動已關閉'); return; }
    msg('自動開始：中獎自動得分，並以相同注碼續押');
    if (st.phase === 'idle' || st.phase === 'win') autoNext(0);
  }

  async function autoNext(delay = 800) {
    await sleep(delay);
    if (!st.auto) return;
    if (st.phase === 'win') { await collect(); await sleep(350); }
    if (!st.auto || st.phase !== 'idle') return;
    startRound();
  }

  function resetMachine() {
    if (!['idle', 'win'].includes(st.phase)) return;
    Sound.init();
    collectToken++;
    Object.assign(st, {
      credit: START_CREDIT, win: 0, pending: 0, pool: START_POOL,
      bets: Array(8).fill(0), betsPaid: true, phase: 'idle', auto: false,
    });
    winShown = null;
    clearBoardMarks();
    resetDoubleDisplay();
    save();
    render();
    $('helpModal').hidden = true;
    Sound.powerOn();
    msg(`重新開台！贈送 ${START_CREDIT} 點，祝您好運`, true);
  }

  // ---------------------------------------------------------------- 事件綁定
  function bindButton(id, fn, clickSound = true) {
    const el = $(id);
    el.addEventListener('pointerdown', e => {
      e.preventDefault();
      Sound.init();
      if (el.disabled) return;
      pressFx(el);
      if (clickSound) Sound.button();
      fn();
    });
  }

  function bind() {
    bindButton('startBtn', startRound, false);
    bindButton('smallBtn', () => doubleUp(false));
    bindButton('bigBtn', () => doubleUp(true));
    bindButton('takeBtn', collect);
    bindButton('shiftBtn', shiftToWin);
    bindButton('clearBtn', clearBets, false);
    bindButton('autoBtn', toggleAuto);
    bindButton('coinBtn', insertCoin, false);
    bindButton('muteBtn', () => {
      st.muted = !st.muted;
      Sound.setMuted(st.muted);
      if (!st.muted) Sound.button();
      save();
      render();
    }, false);
    bindButton('helpBtn', () => { $('helpModal').hidden = false; });
    $('helpClose').addEventListener('click', () => { $('helpModal').hidden = true; });
    $('helpModal').addEventListener('click', e => { if (e.target.id === 'helpModal') $('helpModal').hidden = true; });
    $('resetBtn').addEventListener('click', resetMachine);

    // 手機瀏覽器要在使用者操作時才能開啟音效
    ['pointerdown', 'touchend', 'click', 'keydown'].forEach(ev =>
      document.addEventListener(ev, () => Sound.init(), { capture: true, passive: true }));

    window.addEventListener('keydown', e => {
      if (e.repeat && !/^[1-8]$/.test(e.key)) return;
      if (!$('helpModal').hidden) {
        if (e.key === 'Escape') $('helpModal').hidden = true;
        return;
      }
      const press = (id, fn) => {
        const el = $(id);
        if (el.disabled) return;
        pressFx(el);
        fn();
      };
      const k = e.key.toLowerCase();
      if (/^[1-8]$/.test(k)) { const i = +k - 1; pressFx(betBtns[i]); placeBet(i); }
      else if (k === ' ' || k === 'enter') { e.preventDefault(); press('startBtn', startRound); }
      else if (k === 'z') press('smallBtn', () => { Sound.button(); doubleUp(false); });
      else if (k === 'x') press('bigBtn', () => { Sound.button(); doubleUp(true); });
      else if (k === 'c' || e.key === 'ArrowRight') press('takeBtn', () => { Sound.button(); collect(); });
      else if (e.key === 'ArrowLeft') press('shiftBtn', () => { Sound.button(); shiftToWin(); });
      else if (k === 'delete' || k === 'backspace') press('clearBtn', clearBets);
      else if (k === 'a') press('autoBtn', () => { Sound.button(); toggleAuto(); });
    });

    document.addEventListener('visibilitychange', () => { if (document.hidden) Sound.runStop(); });
    window.addEventListener('beforeunload', save);
  }

  // ---------------------------------------------------------------- 啟動
  load();
  Sound.setMuted(st.muted);
  buildBoard();
  buildBets();
  buildPaytable();
  bind();
  resetDoubleDisplay();
  setCursor(0, false);
  render();
  document.fonts?.ready.then(() => {
    msg(firstVisit
      ? `歡迎光臨 ★ 小瑪莉 ★ 首次開台贈送 ${START_CREDIT} 點！按押注鍵押注，再按【開始】`
      : `歡迎回來 ★ 小瑪莉 ★ 目前 ${st.credit} 點，按【開始】試試手氣！`);
  });
  save();
})();
