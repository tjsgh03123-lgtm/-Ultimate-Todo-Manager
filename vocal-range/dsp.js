// 음높이 분석(YIN) + 진성/가성 추정 + 삑사리 감지. 페이지와 테스트가 같이 쓴다.
(function (root) {
  'use strict';
  const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const KO = ['도', '도#', '레', '레#', '미', '파', '파#', '솔', '솔#', '라', '라#', '시'];
  const hzToMidi = f => 69 + 12 * Math.log2(f / 440);
  const pc = n => ((n % 12) + 12) % 12;
  const name = m => { const n = Math.round(m); return NOTE[pc(n)] + (Math.floor(n / 12) - 1); };
  // 한국식 표기: C4 = 2옥타브 도
  const ko = m => { const n = Math.round(m); return (Math.floor(n / 12) - 3) + '옥타브 ' + KO[pc(n)]; };
  const median = a => { const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; };

  function makeAnalyzer(sr) {
    const N = 2048;
    const d = Math.max(1, Math.floor(sr / 20000));
    const M = Math.floor(N / d), dsr = sr / d;
    const tauMin = Math.max(2, Math.floor(dsr / 1100));
    const tauMax = Math.min(Math.ceil(dsr / 62), Math.floor(M / 2) - 1);
    const W = M - tauMax;
    const x = new Float32Array(M), cm = new Float32Array(tauMax + 2);
    const win = new Float32Array(N), re = new Float32Array(N), im = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    const rev = new Uint16Array(N);
    for (let i = 0, bits = Math.log2(N); i < N; i++) {
      let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r;
    }
    function fft() {
      for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let len = 2; len <= N; len <<= 1) {
        const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
        for (let i = 0; i < N; i += len) {
          let cr = 1, ci = 0;
          for (let k = 0; k < half; k++) {
            const a = i + k, b = a + half;
            const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
            re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
            const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
          }
        }
      }
    }
    function analyze(buf) {
      let s = 0; for (let i = 0; i < N; i++) s += buf[i] * buf[i];
      const out = { rms: Math.sqrt(s / N), f0: 0, clarity: 0, D: 0, B: 0 };
      if (out.rms < 1e-4) return out;
      let mean = 0;
      for (let i = 0; i < M; i++) { let a = 0; for (let j = 0; j < d; j++) a += buf[i * d + j]; x[i] = a / d; mean += x[i]; }
      mean /= M; for (let i = 0; i < M; i++) x[i] -= mean;
      let run = 0; cm[0] = 1;
      for (let tau = 1; tau <= tauMax; tau++) {
        let sum = 0;
        for (let j = 0; j < W; j++) { const df = x[j] - x[j + tau]; sum += df * df; }
        run += sum; cm[tau] = run > 0 ? sum * tau / run : 1;
      }
      let best = -1;
      for (let tau = tauMin; tau < tauMax; tau++) {
        if (cm[tau] < 0.15) { while (tau + 1 < tauMax && cm[tau + 1] < cm[tau]) tau++; best = tau; break; }
      }
      if (best < 0) { let mn = 1e9; for (let tau = tauMin; tau < tauMax; tau++) if (cm[tau] < mn) { mn = cm[tau]; best = tau; } }
      const a = cm[best - 1], b = cm[best], c = cm[best + 1], den = a - 2 * b + c;
      let sh = den !== 0 ? 0.5 * (a - c) / den : 0; if (!(Math.abs(sh) <= 1)) sh = 0;
      out.f0 = dsr / (best + sh); out.clarity = Math.max(0, 1 - b);
      if (out.clarity < 0.5) return out;
      // 배음 구조: D = 기본음이 전체 배음 에너지에서 차지하는 비율(dB), B = 2~5kHz 대 0~2kHz 에너지(dB)
      for (let i = 0; i < N; i++) { re[i] = buf[i] * win[i]; im[i] = 0; }
      fft();
      const bin = sr / N, top = Math.min(5000, sr / 2 - 300), f0 = out.f0;
      const P = k => re[k] * re[k] + im[k] * im[k];
      const w = Math.max(1, Math.min(2, Math.floor(f0 / bin / 2 - 0.01)));
      let E1 = 0, Eall = 0;
      for (let h = 1; h * f0 <= top; h++) {
        const cc = Math.round(h * f0 / bin); let e = 0;
        for (let k = cc - w; k <= cc + w; k++) if (k > 0 && k < N / 2) e += P(k);
        if (h === 1) E1 = e; Eall += e;
      }
      let lo = 0, hi = 0; const k2 = Math.floor(2000 / bin), kt = Math.floor(top / bin);
      for (let k = Math.ceil(80 / bin); k < k2; k++) lo += P(k);
      for (let k = k2; k <= kt; k++) hi += P(k);
      out.D = 10 * Math.log10((E1 + 1e-12) / (Eall + 1e-12));
      out.B = 10 * Math.log10((hi + 1e-12) / (lo + 1e-12));
      return out;
    }
    return { analyze, N };
  }

  const DEF = { c: [-10, -12], f: [-2, -25] };

  // S = {notes:{midi:{c,f,held,pass,cl,wb,cr}}, cracks:[], cal:{c:[D,B],f:[D,B]}|null}
  function makeTracker(S) {
    let lastT = null, floor = Infinity, raw = [], tl = [], gap = 0, rough = 0, run = 0, regE = 0, lastCrack = -9, lastRms = 0;
    const hist = [];
    const note = n => S.notes[n] || (S.notes[n] = { c: 0, f: 0, held: 0, pass: 0, cl: 0, wb: 0, cr: 0 });
    function score(fr, m) {
      const cal = S.cal || {}, C = cal.c || DEF.c, F = cal.f || DEF.f, sc = 5;
      const dc = ((fr.D - C[0]) / sc) ** 2 + ((fr.B - C[1]) / sc) ** 2;
      const df = ((fr.D - F[0]) / sc) ** 2 + ((fr.B - F[1]) / sc) ** 2;
      let s = dc - df;
      if (!(cal.c && cal.f) && m < 45) s = Math.min(s, -1);
      return Math.max(-4, Math.min(4, s));
    }
    function crack(t, n, to, type) {
      S.cracks.push({ t: +t.toFixed(2), n, to, type }); if (S.cracks.length > 200) S.cracks.shift();
      note(n).cr++; lastCrack = t; return 1;
    }
    function resetRun() { raw = []; tl = []; run = 0; rough = 0; }
    function push(t, fr) {
      let dt = lastT == null ? 0 : t - lastT;
      if (dt < 0 || dt > 0.25) { resetRun(); gap = 1; dt = 0; }
      dt = Math.min(dt, 0.1); lastT = t;
      floor = fr.rms < floor ? fr.rms : floor * 1.002 + 1e-6;
      const gate = Math.max(0.003, floor * 3);
      const voiced = fr.f0 >= 62 && fr.f0 <= 1100 && fr.clarity >= 0.75 && fr.rms > gate;
      const P = { t, m: null, r: null, k: 0, hz: 0, rms: fr.rms, held: false, conf: 0 };
      if (voiced) {
        raw.push(hzToMidi(fr.f0)); if (raw.length > 3) raw.shift();
        const m = median(raw);
        const s = score(fr, m);
        regE = run === 0 ? s : regE * 0.75 + s * 0.25;
        const reg = regE > 0 ? 'f' : 'c';
        // 잡음으로 잠깐 끊겼다가 다시 이어진 경우 = 갈라짐
        if (rough >= 0.04 && run >= 0.2 && tl.length && t - lastCrack > 0.4) P.k = crack(t, Math.round(tl[tl.length - 1].m), Math.round(m), 'break');
        rough = 0; gap = 0; run += dt;
        tl.push({ t, m }); while (tl.length && tl[0].t < t - 0.32) tl.shift();
        // 이어 부르던 중 60~110ms 사이에 5반음 이상 튐 = 뒤집힘
        if (!P.k && t - lastCrack > 0.4 && run >= 0.2 && fr.rms > gate * 1.5) {
          const pre = tl.filter(p => p.t <= t - 0.05);
          if (pre.length >= 3) {
            const ms = pre.map(p => p.m), ref = median(ms);
            if (Math.max(...ms) - Math.min(...ms) <= 2.5 && Math.abs(m - ref) >= 5 && Math.abs(raw[raw.length - 1] - ref) >= 4)
              P.k = crack(t, Math.round(ref), Math.round(m), m > ref ? 'up' : 'down');
          }
        }
        const rec = tl.filter(p => p.t >= t - 0.25), o = note(Math.round(m));
        let mn = 1e9, mx = -1e9; for (const p of rec) { if (p.m < mn) mn = p.m; if (p.m > mx) mx = p.m; }
        if (rec.length >= 3 && rec[rec.length - 1].t - rec[0].t >= 0.17 && mx - mn <= 1.2) {
          o.held += dt; o[reg] += dt; o.cl += fr.clarity * dt; o.wb += (mx - mn) * 50 * dt; P.held = true;
        } else o.pass += dt;
        P.m = m; P.r = reg; P.hz = fr.f0; P.conf = Math.min(1, Math.abs(regE) / 2);
        P.D = fr.D; P.B = fr.B;
      } else {
        if (fr.rms > gate * 2 && fr.rms > lastRms * 0.4 && run >= 0.2) rough += dt;
        gap += dt; if (gap > 0.12) resetRun();
      }
      if (voiced) lastRms = fr.rms;
      hist.push(P); if (hist.length > 40000) hist.splice(0, 10000);
      return P;
    }
    return { push, hist, clear() { hist.length = 0; lastT = null; resetRun(); } };
  }

  function summarize(S) {
    const rows = [];
    for (const k in S.notes) {
      const o = S.notes[k], n = +k, h = o.held;
      let st = null;
      if (h >= 1 && o.cl / h >= 0.82 && o.wb / h <= 35 && !o.cr) st = 'stable';
      else if (h >= 0.4) st = 'shaky';
      else if (h + o.pass >= 0.15 || o.cr) st = 'pass';
      if (st) rows.push({ n, st, c: o.c, f: o.f, held: h, cr: o.cr, wb: h ? o.wb / h : 0, cl: h ? o.cl / h : 0 });
    }
    rows.sort((a, b) => a.n - b.n);
    const rng = a => a.length ? [a[0].n, a[a.length - 1].n] : null;
    const full = rng(rows.filter(r => r.st !== 'pass'));
    const chest = rng(rows.filter(r => r.c >= 0.4)), fals = rng(rows.filter(r => r.f >= 0.4));
    let best = null, cur = null;
    for (const r of rows.filter(r => r.st === 'stable')) {
      if (cur && r.n - cur[1] <= 2) cur[1] = r.n; else cur = [r.n, r.n];
      if (!best || cur[1] - cur[0] > best[1] - best[0]) best = cur.slice();
    }
    const cr = rows.filter(r => r.cr).sort((a, b) => b.cr - a.cr);
    return { rows, full, stable: best, chest, fals, cracks: rows.reduce((s, r) => s + r.cr, 0), crackNotes: cr.slice(0, 3).map(r => r.n) };
  }

  const VR = { makeAnalyzer, makeTracker, summarize, name, ko, hzToMidi, DEF };
  if (typeof module !== 'undefined' && module.exports) module.exports = VR; else root.VR = VR;
})(typeof self !== 'undefined' ? self : this);
