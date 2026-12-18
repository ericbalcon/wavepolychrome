/* WavePolyChrome FX page: WaveTape (3-head tape echo + spring) -> WaveSky (ambient reverb).
   The two engines are copies of ericbalcon/WaveTape ui/tape-dsp.js and ericbalcon/waveSky Resources/ui/src/worklet.js
   (C++ twins: Source/fx/TapeEngine.h, Source/fx/WaveSkyEngine.h + Mapping.h). Keep them in sync with PolyEngine.h's FxChain. */
var FXChain=(function(){
"use strict";
var TapeFX=(function(){
// WaveTape — three-head tape echo + spring reverb. All maths in 64-bit floats.
// Tape: the record head writes at a fixed rate; the tape position P(t) is the running integral of the
//   tape speed (motor inertia + wow & flutter). Each playback head sits at a fixed distance on the tape,
//   so its delay is found by solving P(t - T) = P(t) - d (Newton, tracked sample to sample). Speed changes
//   therefore repitch what is already on the tape, exactly like a real machine. Reads use an 8-tap
//   Kaiser-windowed sinc. Record path saturation is tanh with first-order antiderivative anti-aliasing.
// Spring reverb: three springs, each a feedback delay loop holding a cascade of stretched all-pass
//   filters (dispersion -> the characteristic chirp), band-limited like a real tank.
const LN10_20 = Math.LN10 / 20, TWO_PI = 2 * Math.PI;
const NT = 8, NPH = 128;
//            H1 H2 H3 REV
const MODES = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,1,1,0],[1,0,0,1],[0,1,0,1],[0,0,1,1],[1,1,0,1],[0,1,1,1],[1,0,1,1],[1,1,1,1],[0,0,0,1]];

function besselI0(x){ let s = 1, t = 1; for (let k = 1; k < 40; k++){ t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-13 * s) break; } return s; }
function lncosh(x){ const a = x < 0 ? -x : x; return a - 0.6931471805599453 + Math.log1p(Math.exp(-2 * a)); }

const SINC = (function(){
  const h = new Float64Array((NPH + 1) * NT), beta = 6.0, i0b = besselI0(beta);
  for (let p = 0; p <= NPH; p++){
    const f = p / NPH; let sum = 0;
    for (let k = 0; k < NT; k++){
      const t = (k - 3) - f, u = t / 4;
      const w = Math.abs(u) < 1 ? besselI0(beta * Math.sqrt(1 - u * u)) / i0b : 0;
      const s = Math.abs(t) < 1e-12 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
      h[p * NT + k] = s * w; sum += s * w;
    }
    for (let k = 0; k < NT; k++) h[p * NT + k] /= sum;
  }
  return h;
})();

class BQ {            // RBJ biquad, transposed direct form II, two channels of state
  constructor(){ this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = new Float64Array(2); this.z2 = new Float64Array(2); }
  run(x, ch){ const y = this.b0 * x + this.z1[ch]; this.z1[ch] = this.b1 * x - this.a1 * y + this.z2[ch]; this.z2[ch] = this.b2 * x - this.a2 * y; return y; }
  flush(){ for (let c = 0; c < 2; c++){ if (Math.abs(this.z1[c]) < 1e-25) this.z1[c] = 0; if (Math.abs(this.z2[c]) < 1e-25) this.z2[c] = 0; } }
  set(b0, b1, b2, a0, a1, a2){ this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0; }
  flat(){ this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; }
  lp(f, q, sr){ const w = TWO_PI * Math.min(f, sr * 0.47) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q); this.set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al); }
  hp(f, q, sr){ const w = TWO_PI * Math.min(f, sr * 0.47) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q); this.set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al); }
  peak(f, q, db, sr){ const A = Math.exp(db * LN10_20 / 2), w = TWO_PI * Math.min(f, sr * 0.47) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q); this.set(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A); }
  loShelf(f, db, sr){ const A = Math.exp(db * LN10_20 / 2), w = TWO_PI * f / sr, c = Math.cos(w), k = 2 * Math.sqrt(A) * Math.sin(w) * Math.SQRT1_2;
    this.set(A * ((A + 1) - (A - 1) * c + k), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - k), (A + 1) + (A - 1) * c + k, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - k); }
  hiShelf(f, db, sr){ const A = Math.exp(db * LN10_20 / 2), w = TWO_PI * Math.min(f, sr * 0.45) / sr, c = Math.cos(w), k = 2 * Math.sqrt(A) * Math.sin(w) * Math.SQRT1_2;
    this.set(A * ((A + 1) + (A - 1) * c + k), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - k), (A + 1) - (A - 1) * c + k, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - k); }
}

class Sat {           // tanh with first-order antiderivative anti-aliasing
  constructor(){ this.x1 = 0; this.F1 = 0; }
  run(x){ const F = lncosh(x), d = x - this.x1; const y = (d > 1e-5 || d < -1e-5) ? (F - this.F1) / d : Math.tanh(0.5 * (x + this.x1)); this.x1 = x; this.F1 = F; return y; }
}

class Tape {
  constructor(sr, seed){
    this.sr = sr; this.D1 = 0.1 * sr;                 // head 1 sits 0.1 s of tape away at nominal speed (v = 1)
    let size = 1024; while (size < 1.8 * sr + 64) size <<= 1;
    this.mask = size - 1; this.maxT = size - 16;
    this.buf = new Float64Array(size); this.pos = new Float64Array(size);
    this.wi = 0; this.P = 0; this.v = 1; this.vNow = 1;
    for (let k = 0; k < size; k++) this.pos[(-k) & this.mask] = -k;
    this.T = new Float64Array([this.D1, 2 * this.D1, 3 * this.D1]);
    this.hg = new Float64Array(3); this.hgT = new Float64Array(3);
    this.kH = 1 - Math.exp(-1 / (0.012 * sr));
    this.seed = seed >>> 0;
    this.phW = (seed % 7) * 0.9; this.phF = (seed % 5) * 1.3; this.phG = (seed % 3) * 2.1;
    this.nz = 0; this.drift = 0;
    this.kN = 1 - Math.exp(-TWO_PI * 35 / sr); this.kD = 1 - Math.exp(-TWO_PI * 0.3 / sr);
    this.nScale = Math.sqrt(sr / 48000);
    this.lp = new BQ(); this.hp = new BQ(); this.hp.hp(65, 0.707, sr); this.sat = new Sat();
  }
  rnd(){ this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 2147483648 - 1; }
  // advance the tape by one sample and return what the active playback heads read
  play(vT, kV, fl, nAmp){
    const sr = this.sr, mask = this.mask, pos = this.pos, buf = this.buf;
    this.v += (vT - this.v) * kV;
    let v = this.v;
    if (fl > 0){
      const r = this.rnd();
      this.nz += (r - this.nz) * this.kN; this.drift += (this.rnd() - this.drift) * this.kD;
      this.phW += TWO_PI * (0.55 + 60 * this.nScale * this.drift) / sr; if (this.phW > TWO_PI) this.phW -= TWO_PI;
      this.phF += TWO_PI * 9.3 / sr; if (this.phF > TWO_PI) this.phF -= TWO_PI;
      this.phG += TWO_PI * 23.7 / sr; if (this.phG > TWO_PI) this.phG -= TWO_PI;
      v *= 1 + fl * (0.0030 * Math.sin(this.phW) + 0.0010 * Math.sin(this.phF) + 0.0004 * Math.sin(this.phG) + 0.016 * this.nScale * this.nz);
    }
    this.vNow = v;
    const wi = this.wi = (this.wi + 1) & mask;
    const P = this.P += v; pos[wi] = P;
    let out = 0;
    const T = this.T, hg = this.hg, hgT = this.hgT, kH = this.kH, maxT = this.maxT;
    for (let k = 0; k < 3; k++){
      const target = P - (k + 1) * this.D1;
      let t = T[k];
      for (let it = 0; it < 2; it++){
        const r = wi - t, i0 = Math.floor(r), fr = r - i0;
        const p0 = pos[i0 & mask], sl = pos[(i0 + 1) & mask] - p0;
        t += ((p0 + fr * sl) - target) / (sl > 1e-4 ? sl : 1e-4);
        if (t < 8) t = 8; else if (t > maxT) t = maxT;
      }
      T[k] = t;
      const g = hg[k] += (hgT[k] - hg[k]) * kH;
      if (g < 1e-6 && hgT[k] === 0) continue;
      const r = wi - t, i0 = Math.floor(r), ph = (r - i0) * NPH, pi = ph | 0, pf = ph - pi, o = pi * NT, b = i0 - 3;
      let acc = 0;
      for (let j = 0; j < NT; j++){ const c0 = SINC[o + j]; acc += buf[(b + j) & mask] * (c0 + pf * (SINC[o + NT + j] - c0)); }
      out += g * acc;
    }
    if (nAmp > 0) out += nAmp * this.rnd();
    return this.hp.run(this.lp.run(out, 0), 0);
  }
  write(x){ const y = 0.7 * this.sat.run(x * 1.4285714285714286);   // tape ceiling about -3 dBFS
    this.buf[this.wi] = (y < 1e-20 && y > -1e-20) ? 0 : y; }
}

class Spring {
  constructor(sr, Td, sign, seed){
    const K = this.K = Math.max(1, Math.round(sr / 8400)), M = this.M = 50, a = this.a = 0.62;
    this.fc = sr / (2 * K);
    this.ap = new Float64Array(M * K); this.api = 0;
    const L = Td * sr - M * K * (1 - a) / (1 + a);
    let size = 256; while (size < L + 64) size <<= 1;
    this.dl = new Float64Array(size); this.dmask = size - 1; this.dw = 0; this.L = L;
    this.g = sign * Math.pow(10, -3 * Td / 2.4);       // about 2.4 s RT60
    this.lpz = 0; this.lpk = 1 - Math.exp(-TWO_PI * 3300 / sr);
    this.seed = seed >>> 0; this.mt = 0; this.ms = 0; this.mc = 0; this.mEvery = Math.round(0.21 * sr);
    this.mk = 1 - Math.exp(-1 / (0.12 * sr)); this.depth = 3 * sr / 48000;
  }
  run(x){
    if (--this.mc <= 0){ this.mc = this.mEvery; this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; this.mt = this.seed / 2147483648 - 1; }
    this.ms += (this.mt - this.ms) * this.mk;
    const r = this.dw - (this.L + this.depth * this.ms), i0 = Math.floor(r), fr = r - i0, dl = this.dl, dm = this.dmask;
    const d0 = dl[i0 & dm], fb = d0 + fr * (dl[(i0 + 1) & dm] - d0);
    this.lpz += (fb - this.lpz) * this.lpk;
    let v = x + this.g * this.lpz + 1e-18;
    const ap = this.ap, K = this.K, a = this.a, base = this.api, n = this.M * K;
    for (let idx = base; idx < n; idx += K){ const d = ap[idx], w = v - a * d; ap[idx] = w; v = a * w + d; }
    if (++this.api === K) this.api = 0;
    dl[this.dw] = v; this.dw = (this.dw + 1) & dm;
    return v;
  }
}

class TapeFX {
  constructor(sr){
    this.sr = sr; this.started = false; this.startByp = false;
    this.p = { inGain:0, mode:5, tA:180, tB:180, off:0, fb:45, echo:70, reverb:40, mix:35, type:0, width:100, bass:0, treble:0,
               inertia:250, flutter:25, noise:10, hpf:20, eqF:1000, eqQ:1, eqG:0, lpf:20000, eqOn:true,
               lfoShape:0, lfoHz:0.5, lfoAmt:0, mods:[], bypass:false };
    this.q = {};
    this.kS = 1 - Math.exp(-1 / (0.015 * sr));
    this.sIn = 1; this.sFb = 0; this.sEcho = 0; this.sRev = 0; this.sDry = 1; this.sWet = 0; this.sWid = 1; this.sByp = 0; this.sEq = 1;
    this.tIn = 1; this.tFb = 0; this.tEcho = 0; this.tRev = 0; this.tDry = 1; this.tWet = 0; this.tWid = 1; this.tByp = 0; this.tEq = 1;
    this.A = new Tape(sr, 1234567); this.B = new Tape(sr, 7654321);
    this.eqHP = new BQ(); this.eqPk = new BQ(); this.eqLP = new BQ();
    this.bass = new BQ(); this.treb = new BQ();
    this.springs = [new Spring(sr, 0.0437, 1, 11), new Spring(sr, 0.0563, -1, 23), new Spring(sr, 0.0689, 1, 37)];
    this.rSat = new Sat(); this.rHP = new BQ(); this.rHP.hp(140, 0.707, sr);
    const fcR = Math.min(this.springs[0].fc * 0.9, sr * 0.45);
    this.rLP1 = new BQ(); this.rLP1.lp(fcR, 0.5412, sr); this.rLP2 = new BQ(); this.rLP2.lp(fcR, 1.3066, sr);
    this.lfoPh = 0; this.lfoVal = 0; this.lfoSH = 0; this.lfoSeed = 99991;
    this.type = 0;
    // meters
    this.mN = 0; this.mEvery = Math.round(sr / 50); this.sub = Math.max(1, Math.floor(this.mEvery / 8)); this.mEvery = this.sub * 8;
    this.mSq = 0; this.mIn = 0; this.mEcho = 0; this.mRev = 0; this.mOut = 0;
    this.recA = new Float32Array(8); this.recB = new Float32Array(8); this.P0A = 0; this.P0B = 0;
  }

  derive(n){
    const p = this.p, q = this.q, sr = this.sr;
    // LFO (block rate)
    this.lfoPh += n * Math.max(0.001, p.lfoHz) / sr;
    if (this.lfoPh >= 1){ this.lfoPh -= Math.floor(this.lfoPh); this.lfoSeed = (Math.imul(this.lfoSeed, 1664525) + 1013904223) >>> 0; this.lfoSH = this.lfoSeed / 2147483648 - 1; }
    const ph = this.lfoPh; let l;
    switch (p.lfoShape | 0){
      case 0: l = Math.sin(TWO_PI * ph); break;
      case 1: l = ph < 0.25 ? 4 * ph : ph < 0.75 ? 2 - 4 * ph : 4 * ph - 4; break;
      case 2: l = 2 * ph - 1; break;
      case 3: l = 1 - 2 * ph; break;
      case 4: l = ph < 0.5 ? 1 : -1; break;
      default: l = this.lfoSH;
    }
    this.lfoVal = l;
    q.tA = p.tA; q.tB = p.tB; q.fb = p.fb; q.echo = p.echo; q.reverb = p.reverb; q.bass = p.bass; q.treble = p.treble;
    q.width = p.width; q.mix = p.mix; q.eqF = p.eqF; q.flutter = p.flutter;
    const mods = p.mods, amt = p.lfoAmt;
    if (mods && amt > 0) for (let i = 0; i < mods.length; i++){
      const m = mods[i]; let x = m.n + l * amt * 0.5; x = x < 0 ? 0 : x > 1 ? 1 : x;
      q[m.key] = m.log ? m.min * Math.pow(m.max / m.min, x) : m.min + x * (m.max - m.min);
    }
    const md = MODES[Math.min(11, Math.max(0, (p.mode | 0) - 1))];
    let nh = md[0] + md[1] + md[2];
    for (let k = 0; k < 3; k++){ this.A.hgT[k] = md[k]; this.B.hgT[k] = md[k]; }
    this.tIn = Math.exp(p.inGain * LN10_20);
    const nn = Math.max(1, nh);
    this.tFb = 1.3 * (q.fb / 100) / Math.pow(nn, 0.8);          // several heads sum partly in phase: keep the runaway point close
    this.tEcho = 1.6 * (q.echo / 100) * (q.echo / 100) / Math.sqrt(nn);
    this.tRev = md[3] ? 1.6 * (q.reverb / 100) * (q.reverb / 100) : 0;
    const a = Math.min(1, Math.max(0, q.mix / 100)) * Math.PI / 2;
    this.tDry = Math.cos(a); this.tWet = Math.sin(a);
    this.tWid = q.width / 100; this.tByp = p.bypass ? 1 : 0; this.tEq = p.eqOn ? 1 : 0;
    this.type = p.type | 0;
    this.vTA = 100 / Math.min(500, Math.max(30, q.tA));
    this.vTB = 100 / Math.min(500, Math.max(30, q.tB * (1 + p.off / 100)));
    this.kV = 1 - Math.exp(-1 / (sr * Math.max(0.005, p.inertia / 1000)));
    this.fl = 3 * Math.pow(Math.max(0, q.flutter) / 100, 1.6);
    this.nAmp = 0.02 * (p.noise / 100) * (p.noise / 100);
    const top = Math.min(10000, sr * 0.45);
    this.A.lp.lp(Math.min(top, Math.max(1800, 4800 * Math.pow(this.A.v, 0.4))), 0.62, sr);
    this.B.lp.lp(Math.min(top, Math.max(1800, 4800 * Math.pow(this.B.v, 0.4))), 0.62, sr);
    if (p.hpf > 20.5) this.eqHP.hp(p.hpf, 0.707, sr); else this.eqHP.flat();
    this.eqPk.peak(q.eqF, p.eqQ, p.eqG, sr);
    if (p.lpf < 19900) this.eqLP.lp(p.lpf, 0.707, sr); else this.eqLP.flat();
    this.bass.loShelf(160, q.bass, sr); this.treb.hiShelf(3200, q.treble, sr);
    if (!this.started){               // first block: no fade-in of the controls, tape already at speed
      this.started = true;
      this.sIn = this.tIn; this.sFb = this.tFb; this.sEcho = this.tEcho; this.sRev = this.tRev; this.sDry = this.tDry; this.sWet = this.tWet;
      this.sWid = this.tWid; this.sByp = this.startByp ? 1 : this.tByp; this.sEq = this.tEq;
      [[this.A, this.vTA], [this.B, this.vTB]].forEach((t) => { const tp = t[0], v = t[1]; tp.v = v;
        for (let k = 0; k <= tp.mask; k++) tp.pos[(-k) & tp.mask] = -k * v;
        for (let k = 0; k < 3; k++){ tp.T[k] = (k + 1) * tp.D1 / v; tp.hg[k] = tp.hgT[k]; } });
    }
  }

  process(oL, oR, base, n){
    const iL = oL, iR = oR;
    this.derive(n);
    const kS = this.kS, A = this.A, B = this.B, type = this.type;
    const eqHP = this.eqHP, eqPk = this.eqPk, eqLP = this.eqLP, bass = this.bass, treb = this.treb;
    const s0 = this.springs[0], s1 = this.springs[1], s2 = this.springs[2];
    const vTA = this.vTA, vTB = this.vTB, kV = this.kV, fl = this.fl, nAmp = this.nAmp, sub = this.sub;

    for (let i = 0; i < n; i++){
      this.sIn += (this.tIn - this.sIn) * kS; this.sFb += (this.tFb - this.sFb) * kS; this.sEcho += (this.tEcho - this.sEcho) * kS;
      this.sRev += (this.tRev - this.sRev) * kS; this.sDry += (this.tDry - this.sDry) * kS; this.sWet += (this.tWet - this.sWet) * kS;
      this.sWid += (this.tWid - this.sWid) * kS; this.sByp += (this.tByp - this.sByp) * kS; this.sEq += (this.tEq - this.sEq) * kS;
      const rawL = iL[base + i], rawR = iR[base + i];
      let xL = rawL * this.sIn, xR = rawR * this.sIn;
      const qL = eqLP.run(eqPk.run(eqHP.run(xL, 0), 0), 0), qR = eqLP.run(eqPk.run(eqHP.run(xR, 1), 1), 1);
      xL += (qL - xL) * this.sEq; xR += (qR - xR) * this.sEq;

      // ---- tape echo ----
      let aIn, bIn;
      if (type === 2){ aIn = (xL + xR) * 0.5; bIn = (xL - xR) * 0.5; }
      else if (type === 1){ aIn = (xL + xR) * 0.5; bIn = 0; }
      else { aIn = xL; bIn = xR; }
      const pA = A.play(vTA, kV, fl, nAmp), pB = B.play(vTB, kV, fl, nAmp);
      const g = this.sFb;
      let rA, rB;
      if (type === 1){ rA = aIn + g * pB; rB = g * pA; } else { rA = aIn + g * pA; rB = bIn + g * pB; }
      A.write(rA); B.write(rB);
      let eL, eR;
      if (type === 2){ eL = pA + pB; eR = pA - pB; } else { eL = pA; eR = pB; }
      eL = treb.run(bass.run(eL, 0), 0) * this.sEcho; eR = treb.run(bass.run(eR, 1), 1) * this.sEcho;

      // ---- spring reverb ----
      let rL = 0, rR = 0;
      {
        const rin = this.rHP.run(this.rSat.run((xL + xR) * 0.5), 0) * 0.5;
        const y0 = s0.run(rin), y1 = s1.run(rin), y2 = s2.run(rin);
        rL = this.rLP2.run(this.rLP1.run(y0 + 0.55 * y1 - 0.15 * y2, 0), 0) * this.sRev;
        rR = this.rLP2.run(this.rLP1.run(y2 + 0.55 * y1 - 0.15 * y0, 1), 1) * this.sRev;
      }

      // ---- mix ----
      let wL = eL + rL, wR = eR + rR;
      const mid = (wL + wR) * 0.5, side = (wL - wR) * 0.5 * this.sWid;
      wL = mid + side; wR = mid - side;
      const byp = this.sByp;
      const yL = (rawL * this.sDry + wL * this.sWet) * (1 - byp) + rawL * byp;
      const yR = (rawR * this.sDry + wR * this.sWet) * (1 - byp) + rawR * byp;
      oL[base + i] = yL; oR[base + i] = yR;

    }
    A.lp.flush(); A.hp.flush(); B.lp.flush(); B.hp.flush();
    eqHP.flush(); eqPk.flush(); eqLP.flush(); bass.flush(); treb.flush(); this.rHP.flush(); this.rLP1.flush(); this.rLP2.flush();
  }
}

return TapeFX;
})();
var SkyEngine=(function(){
// WaveAether reverb engine — AudioWorkletProcessor
// 16-line FDN (Hadamard), input diffusion, per-line modulated delays + inline allpass,
// two-band decay, early reflections, in-loop shimmer (2 voices), bloom cascade,
// auto-swell, tape echoes, freeze, ducking, wet EQ and stereo width.
const N = 16;
const BASE_MS = [29.7, 37.1, 41.1, 43.7, 53.0, 59.9, 67.7, 73.3, 79.3, 83.9, 89.3, 97.1, 101.9, 107.3, 113.9, 127.1];
const AP_MS = [1.13, 1.71, 2.33, 1.31, 2.93, 1.97, 3.11, 2.13, 1.53, 2.71, 3.37, 1.23, 2.51, 1.83, 3.71, 2.23];
const SGN_L = [1, -1, 1, 1, -1, 1, -1, -1, 1, 1, -1, 1, -1, 1, 1, -1];
const SGN_R = [1, 1, -1, 1, 1, -1, -1, 1, -1, 1, 1, -1, 1, -1, 1, -1];
const IN_SGN = [1, 1, -1, 1, -1, -1, 1, -1, 1, -1, 1, 1, -1, 1, -1, 1];
const DIFF_MS_L = [4.77, 3.59, 12.73, 9.30];
const DIFF_MS_R = [4.93, 3.71, 13.27, 8.87];
const BLOOM_MS = [61, 97, 149, 211];
const ER_L = [4.3, 7.9, 11.7, 16.1, 21.3, 27.9, 35.3, 44.1];
const ER_R = [5.1, 9.3, 13.1, 18.7, 23.9, 31.1, 39.7, 48.3];

function pow2(n) { let p = 1; while (p < n) p <<= 1; return p; }

class Allpass {
  constructor(size) { this.b = new Float32Array(pow2(size)); this.m = this.b.length - 1; this.w = 0; }
  runFrac(x, d, g) {
    const r = read(this.b, this.m, this.w, d);
    const v = x + g * r;
    this.b[this.w] = v; this.w = (this.w + 1) & this.m;
    return r - g * v;
  }
  run(x, d, g) {
    const r = this.b[(this.w - d) & this.m];
    const v = x + g * r;
    this.b[this.w] = v; this.w = (this.w + 1) & this.m;
    return r - g * v;
  }
}

class Shifter {
  constructor(fs) { this.G = Math.round(fs * 0.075); this.p = 0; }
  run(buf, mask, w, ratio) {
    const G = this.G;
    let p = this.p - (ratio - 1) / G;
    if (p < 0) p += 1; else if (p >= 1) p -= 1;
    this.p = p;
    const p2 = p + 0.5 >= 1 ? p - 0.5 : p + 0.5;
    const s1 = Math.sin(Math.PI * p), s2 = Math.sin(Math.PI * p2);
    return read(buf, mask, w, p * G + 2) * s1 * s1 + read(buf, mask, w, p2 * G + 2) * s2 * s2;
  }
}
function read(buf, mask, w, d) { // linear
  const pos = w - d; const i = Math.floor(pos); const f = pos - i;
  const a = buf[i & mask], b = buf[(i + 1) & mask];
  return a + (b - a) * f;
}
function readH(buf, mask, w, d) { // cubic hermite
  const pos = w - d; const i = Math.floor(pos); const f = pos - i;
  const xm = buf[(i - 1) & mask], x0 = buf[i & mask], x1 = buf[(i + 1) & mask], x2 = buf[(i + 2) & mask];
  const c1 = 0.5 * (x1 - xm), c2 = xm - 2.5 * x0 + 2 * x1 - 0.5 * x2, c3 = 0.5 * (x2 - xm) + 1.5 * (x0 - x1);
  return ((c3 * f + c2) * f + c1) * f + x0;
}
function biq(type, f, q, fs) {
  const w = 2 * Math.PI * Math.min(f, fs * 0.45) / fs, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
  let b0, b1, b2; const a0 = 1 + al;
  if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
  return [b0 / a0, b1 / a0, b2 / a0, (-2 * c) / a0, (1 - al) / a0];
}

const DEFAULTS = {
  delayScale: 1, decay: 4, predelay: 0.02, diffusion: 0.6, inlineDiff: 0.5, mix: 0.4,
  highRatio: 0.5, lowRatio: 1, hiCut: 9000, lowCut: 40, modDepth: 0.6, modRate: 0.6, width: 0.5,
  er: 0, erScale: 1, shimmer: 0, shimRatio1: 2, shimRatio2: 2, shimMix2: 0,
  bloom: 0, bloomTime: 0.5, swellOn: 0, swellTime: 0.8, swellDry: 0,
  echoLevel: 0, echoTime: 0.35, echoFb: 0.4, erMode: 0, duck: 0, freeze: 0, bypass: 0, outGain: 1
};

class Engine {
  constructor(fs) {
    this.fs = fs;
    this.p = Object.assign({}, DEFAULTS);
    this.inited = false;
    this.lenInc = new Float64Array(N);
    this.cDiffL = new Float64Array(4); this.cDiffR = new Float64Array(4); this.cBloomL = new Float64Array(4); this.cBloomR = new Float64Array(4);
    this.rs = new Float64Array([0, 1, 0, 0, 0.5]); // ramped scalars: mod depth, erScale, diffG, inlG, bloom g
    this.ri = [new Float64Array(4), new Float64Array(4), new Float64Array(4), new Float64Array(4)]; this.rsInc = new Float64Array(5);
    this.rampInit = false;
    this.tDL = new Float64Array(32); this.tDR = new Float64Array(32); this.tGL = new Float64Array(32); this.tGR = new Float64Array(32);
    this.cDL = new Float64Array(32); this.cDR = new Float64Array(32); this.cGL = new Float64Array(32); this.cGR = new Float64Array(32);
    this.erInit = false;
    const L = pow2(Math.ceil(fs * (0.1271 * 2.6 + 0.012)) + 8);
    this.L = L; this.mask = L - 1; this.w = 0;
    this.lines = []; for (let i = 0; i < N; i++) this.lines.push(new Float32Array(L));
    this.len = new Float64Array(N); for (let i = 0; i < N; i++) this.len[i] = BASE_MS[i] * fs / 1000;
    this.ap = []; for (let i = 0; i < N; i++) this.ap.push(new Allpass(Math.ceil(fs * 0.005)));
    this.apD = AP_MS.map(m => Math.round(m * fs / 1000));
    this.lpLow = new Float64Array(N); this.damp = new Float64Array(N);
    this.gMid = new Float64Array(N); this.gLow = new Float64Array(N); this.aD = new Float64Array(N);
    // random smooth modulators
    this.mA = new Float64Array(N); this.mB = new Float64Array(N); this.mPh = new Float64Array(N); this.mRate = new Float64Array(N); this.mDepthJ = new Float64Array(N);
    let seed = 12345; this.rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < N; i++) { this.mA[i] = this.rnd() * 2 - 1; this.mB[i] = this.rnd() * 2 - 1; this.mPh[i] = this.rnd(); this.mRate[i] = 0.6 + 0.8 * this.rnd(); this.mDepthJ[i] = 0.6 + 0.8 * this.rnd(); }
    this.vec = new Float64Array(N); this.out = new Float64Array(N);
    // input diffusers
    this.dL = DIFF_MS_L.map(m => new Allpass(Math.ceil(fs * m / 1000 * 2.7)));
    this.dR = DIFF_MS_R.map(m => new Allpass(Math.ceil(fs * m / 1000 * 2.7)));
    // predelay + ER
    this.PD = pow2(Math.ceil(fs * 1.4)); this.pdL = new Float32Array(this.PD); this.pdR = new Float32Array(this.PD); this.pdW = 0; this.pdCur = 0.02 * fs;
    // bloom
    this.bL = BLOOM_MS.map(m => new Allpass(Math.ceil(fs * m / 1000 * 2.05)));
    this.bR = BLOOM_MS.map(m => new Allpass(Math.ceil(fs * m / 1000 * 2.05 * 1.08)));
    this.bloomLp = [0, 0];
    // shimmer
    this.SH = pow2(Math.ceil(fs * 0.2)); this.shBuf = new Float32Array(this.SH); this.shW = 0;
    this.sh1 = new Shifter(fs); this.sh2 = new Shifter(fs); this.sh2.p = 0.27;
    this.shHp = 0; this.shLp = 0; this.shimFb = 0;
    // echo
    this.EB = pow2(Math.ceil(fs * 2.6)); this.eL = new Float32Array(this.EB); this.eR = new Float32Array(this.EB); this.eW = 0;
    this.eLp = [0, 0]; this.eTime = 0.35 * fs; this.wow = 0;
    // envelopes
    this.envF = 0; this.envS = 0; this.armed = true; this.swellG = 1; this.envDuck = 0;
    // wet filters
    this.fs_ = [new Float64Array(4), new Float64Array(4), new Float64Array(4), new Float64Array(4)];
    this.hp = biq('hp', 40, 0.707, fs); this.lp = biq('lp', 9000, 0.707, fs);
    // smoothed
    this.s = { mix: 0.4, out: 1, width: 0.5, freeze: 0, er: 0, shimmer: 0, bloom: 0, echo: 0, bypass: 0, duck: 0 };
    this.blockCount = 0; this.peak = 0;
  }
  setParams(pp) {
    Object.assign(this.p, pp);
    if (!this.inited) { this.inited = true; const s = this.s, p = this.p; s.mix = p.mix; s.out = p.outGain; s.width = p.width; s.er = p.er; s.shimmer = p.shimmer; s.bloom = p.bloom; s.echo = p.echoLevel; s.duck = p.duck; this.pdCur = Math.min(0.5, p.predelay) * this.fs; for (let i = 0; i < N; i++) this.len[i] = BASE_MS[i] * p.delayScale * this.fs / 1000; }
  }
  setER(d) {
    const n = Math.min(32, d.dl.length); const fs = this.fs;
    for (let k = 0; k < 32; k++) {
      const on = k < n;
      this.tDL[k] = on ? d.dl[k] * fs : this.tDL[k]; this.tDR[k] = on ? d.dr[k] * fs : this.tDR[k];
      this.tGL[k] = on ? d.gl[k] : 0; this.tGR[k] = on ? d.gr[k] : 0;
    }
    if (!this.erInit) { this.erInit = true; this.cDL.set(this.tDL); this.cDR.set(this.tDR); this.cGL.set(this.tGL); this.cGR.set(this.tGR); }
  }
  // fresh instance with new parameters (preset change): empty tail, no glide
  restart(pp, er) {
    this.clear(); this.inited = false; this.erInit = false; this.rampInit = false; this.peak = 0;
    this.envF = 0; this.envS = 0; this.envDuck = 0; this.swellG = 1; this.armed = true;
    this.bloomLp = [0, 0]; this.eLp = [0, 0]; this.shHp = 0; this.shLp = 0;
    for (const f of this.fs_) f.fill(0);
    this.setParams(pp); if (er) this.setER(er);
  }
  clear() {
    for (const b of this.lines) b.fill(0);
    for (const a of [...this.ap, ...this.dL, ...this.dR, ...this.bL, ...this.bR]) a.b.fill(0);
    this.pdL.fill(0); this.pdR.fill(0); this.shBuf.fill(0); this.eL.fill(0); this.eR.fill(0);
    this.lpLow.fill(0); this.damp.fill(0); this.shimFb = 0;
  }
  updateBlock(n) {
    const p = this.p, fs = this.fs;
    // filters
    this.hp = biq('hp', Math.max(15, p.lowCut), 0.707, fs);
    this.lp = biq('lp', Math.max(500, p.hiCut), 0.707, fs);
    // line lengths smoothing (slow to avoid strong pitch artefacts)
    const k = 0.04;
    for (let i = 0; i < N; i++) {
      const tgt = BASE_MS[i] * p.delayScale * fs / 1000;
      const lenNext = this.len[i] + (tgt - this.len[i]) * k;
      this.lenInc[i] = (lenNext - this.len[i]) / n;
      const lenS = (lenNext + this.apD[i] + (1 + 0) * p.modDepth * fs / 1000 * this.mDepthJ[i] + 2) / fs;
      const dec = Math.max(0.05, p.decay);
      const gm = Math.pow(10, -3 * lenS / dec);
      const gl = Math.pow(10, -3 * lenS / (dec * p.lowRatio));
      const gh = Math.pow(10, -3 * lenS / (dec * p.highRatio));
      const fz = this.s.freeze;
      this.gMid[i] = gm + (1 - gm) * fz;
      this.gLow[i] = gl + (1 - gl) * fz;
      const r = Math.min(1, gh / gm);
      const a = (1 - r) / (1 + r);
      this.aD[i] = a * (1 - fz);
    }
  }
  processBuf(iL, iR, oL, oR) {
    const n = oL.length;
    const p = this.p, fs = this.fs, s = this.s;
    // block smoothing
    const sm = 0.15;
    s.mix += (p.mix - s.mix) * sm; s.out += (p.outGain - s.out) * sm; s.width += (p.width - s.width) * sm;
    s.freeze += ((p.freeze ? 1 : 0) - s.freeze) * 0.05; s.er += (p.er - s.er) * sm; s.shimmer += (p.shimmer - s.shimmer) * sm;
    s.bloom += (p.bloom - s.bloom) * sm; s.echo += (p.echoLevel - s.echo) * sm; s.bypass += ((p.bypass ? 1 : 0) - s.bypass) * 0.2; s.duck += (p.duck - s.duck) * sm;
    this.updateBlock(n);
    const lines = this.lines, mask = this.mask, vec = this.vec, out = this.out;
    const lenArr = this.len, gMid = this.gMid, gLow = this.gLow, aD = this.aD, lpLow = this.lpLow, damp = this.damp;
    const aLow = Math.exp(-2 * Math.PI * 250 / fs);
    const invN = 1 / n, rk = 0.12, ri0 = this.rampInit;
    const ramp = (arr, i, tgt) => { if (!ri0) { arr[i] = tgt; return 0; } return (tgt - arr[i]) * rk * invN; };
    const rs = this.rs, rsInc = this.rsInc;
    rsInc[0] = ramp(rs, 0, p.modDepth * fs / 1000);
    const modInc = p.modRate / fs;
    rsInc[2] = ramp(rs, 2, Math.min(0.78, p.diffusion * 0.78));
    rsInc[3] = ramp(rs, 3, Math.min(0.7, p.inlineDiff * 0.7));
    const dScaleIn = Math.min(1.6, Math.max(0.5, Math.sqrt(p.delayScale)));
    const bTime = 0.35 + 1.65 * p.bloomTime;
    const cDiffL = this.cDiffL, cDiffR = this.cDiffR, cBloomL = this.cBloomL, cBloomR = this.cBloomR;
    const dDLi = this.ri[0], dDRi = this.ri[1], bDLi = this.ri[2], bDRi = this.ri[3];
    for (let k = 0; k < 4; k++) {
      dDLi[k] = ramp(cDiffL, k, DIFF_MS_L[k] * dScaleIn * fs / 1000); dDRi[k] = ramp(cDiffR, k, DIFF_MS_R[k] * dScaleIn * fs / 1000);
      bDLi[k] = ramp(cBloomL, k, BLOOM_MS[k] * bTime * fs / 1000); bDRi[k] = ramp(cBloomR, k, BLOOM_MS[k] * bTime * 1.08 * fs / 1000);
    }
    rsInc[4] = ramp(rs, 4, 0.5 + 0.25 * s.bloom);
    const pdTarget = Math.min(0.5, p.predelay) * fs;
    rsInc[1] = ramp(rs, 1, p.erScale);
    this.rampInit = true;
    const lenInc = this.lenInc;
    const erGain = s.er * 0.55;
    if (p.erMode === 1) { const a = 0.12; for (let k = 0; k < 32; k++) { this.cDL[k] += (this.tDL[k] - this.cDL[k]) * a; this.cDR[k] += (this.tDR[k] - this.cDR[k]) * a; this.cGL[k] += (this.tGL[k] - this.cGL[k]) * a; this.cGR[k] += (this.tGR[k] - this.cGR[k]) * a; } }
    const echoOn = s.echo > 0.001;
    const eTgt = Math.min(2.4, Math.max(0.03, p.echoTime)) * fs;
    const shimOn = s.shimmer > 0.001;
    const fzIn = 1 - s.freeze;
    const swellK = 1 / (Math.max(0.03, p.swellTime) * fs);
    const aF = Math.exp(-1 / (0.001 * fs)), rF = Math.exp(-1 / (0.03 * fs));
    const aS = Math.exp(-1 / (0.04 * fs)), rS = Math.exp(-1 / (0.4 * fs));
    const aDk = Math.exp(-1 / (0.01 * fs)), rDk = Math.exp(-1 / (0.3 * fs));
    const mixW = Math.min(1, 2 * s.mix), mixD = Math.min(1, 2 * (1 - s.mix));
    const wGain = 0.35;
    const hp = this.hp, lp = this.lp, F = this.fs_;
    const sW = s.width * 2;
    let peak = this.peak * 0.9;
    for (let t = 0; t < n; t++) {
      rs[0] += rsInc[0]; rs[1] += rsInc[1]; rs[2] += rsInc[2]; rs[3] += rsInc[3]; rs[4] += rsInc[4];
      for (let k = 0; k < 4; k++) { cDiffL[k] += dDLi[k]; cDiffR[k] += dDRi[k]; cBloomL[k] += bDLi[k]; cBloomR[k] += bDRi[k]; }
      for (let i = 0; i < N; i++) lenArr[i] += lenInc[i];
      const modSamp = rs[0], diffG = rs[2], inlG = rs[3], bG = rs[4], erSc = rs[1];
      let xl = iL ? iL[t] : 0, xr = iR ? iR[t] : 0;
      const dryl = xl, dryr = xr;
      // envelopes
      const ax = Math.max(Math.abs(xl), Math.abs(xr));
      this.envF = ax > this.envF ? aF * this.envF + (1 - aF) * ax : rF * this.envF + (1 - rF) * ax;
      const prevS = this.envS;
      this.envS = this.envF > this.envS ? aS * this.envS + (1 - aS) * this.envF : rS * this.envS + (1 - rS) * this.envF;
      this.envDuck = ax > this.envDuck ? aDk * this.envDuck + (1 - aDk) * ax : rDk * this.envDuck + (1 - rDk) * ax;
      // swell
      let swellIn = 1, swellDry = 1;
      if (p.swellOn) {
        if (this.armed && this.envF > 0.004 && this.envF > prevS * 2.2) { this.swellG = 0; this.armed = false; }
        if (!this.armed && this.envF < this.envS * 1.15) this.armed = true;
        this.swellG = Math.min(1, this.swellG + swellK);
        const g = this.swellG * this.swellG * (3 - 2 * this.swellG);
        swellIn = g; swellDry = 1 - p.swellDry + p.swellDry * g;
      }
      xl *= swellIn; xr *= swellIn;
      // echo (tape, 2 heads)
      let echoL = 0, echoR = 0;
      if (echoOn) {
        this.eTime += (eTgt - this.eTime) * 0.00005;
        this.wow += 0.00002; const wf = 1 + 0.0025 * Math.sin(this.wow * 6.28 * 0.6 * 48000 / fs) + 0.0008 * Math.sin(this.wow * 6.28 * 7.3 * 48000 / fs);
        const T = this.eTime * wf;
        const h1L = read(this.eL, this.EB - 1, this.eW, T), h1R = read(this.eR, this.EB - 1, this.eW, T * 1.01);
        const h2L = read(this.eL, this.EB - 1, this.eW, T * 1.5), h2R = read(this.eR, this.EB - 1, this.eW, T * 1.5 * 0.99);
        const ca = Math.exp(-2 * Math.PI * 3500 / fs);
        this.eLp[0] = ca * this.eLp[0] + (1 - ca) * h1R; // ping-pong-ish cross
        this.eLp[1] = ca * this.eLp[1] + (1 - ca) * h1L;
        const fb = Math.min(0.97, p.echoFb);
        this.eL[this.eW] = xl + Math.tanh(this.eLp[0] * fb * 1.1) / 1.1;
        this.eR[this.eW] = xr + Math.tanh(this.eLp[1] * fb * 1.1) / 1.1;
        this.eW = (this.eW + 1) & (this.EB - 1);
        echoL = (h1L + 0.55 * h2L) * s.echo; echoR = (h1R + 0.55 * h2R) * s.echo;
      }
      // predelay
      this.pdCur += (pdTarget - this.pdCur) * 0.0005;
      this.pdL[this.pdW] = xl + echoL; this.pdR[this.pdW] = xr + echoR;
      const pm = this.PD - 1;
      let pl = read(this.pdL, pm, this.pdW, this.pdCur), pr = read(this.pdR, pm, this.pdW, this.pdCur);
      // early reflections
      let erl = 0, err = 0;
      if (p.erMode === 1 && erGain > 0.0005) {
        const cDL = this.cDL, cDR = this.cDR, cGL = this.cGL, cGR = this.cGR, pdc = this.pdCur;
        for (let k = 0; k < 32; k++) {
          const gl = cGL[k], gr = cGR[k];
          if (gl > 1e-5) erl += gl * read(this.pdL, pm, this.pdW, pdc + cDL[k]);
          if (gr > 1e-5) err += gr * read(this.pdR, pm, this.pdW, pdc + cDR[k]);
        }
        erl *= erGain * 1.6; err *= erGain * 1.6;
      } else if (erGain > 0.0005) {
        let g = 1;
        for (let k = 0; k < 8; k++) {
          erl += g * read(this.pdL, pm, this.pdW, this.pdCur + ER_L[k] * erSc * fs / 1000) * (k & 1 ? -1 : 1);
          err += g * read(this.pdR, pm, this.pdW, this.pdCur + ER_R[k] * erSc * fs / 1000) * (k & 1 ? 1 : -1);
          g *= 0.8;
        }
        erl *= erGain; err *= erGain;
      }
      this.pdW = (this.pdW + 1) & pm;
      // injection
      let jl = (pl + erl * 0.6) * fzIn + this.shimFb, jr = (pr + err * 0.6) * fzIn + this.shimFb;
      jl += (t & 1) ? 1e-15 : -1e-15;
      // input diffusion
      for (let k = 0; k < 4; k++) { jl = this.dL[k].runFrac(jl, cDiffL[k], diffG); jr = this.dR[k].runFrac(jr, cDiffR[k], diffG); }
      // bloom
      if (s.bloom > 0.001) {
        let bl = jl, br = jr;
        for (let k = 0; k < 4; k++) { bl = this.bL[k].runFrac(bl, cBloomL[k], bG); br = this.bR[k].runFrac(br, cBloomR[k], bG); }
        const ba = 0.6;
        this.bloomLp[0] = ba * this.bloomLp[0] + (1 - ba) * bl; this.bloomLp[1] = ba * this.bloomLp[1] + (1 - ba) * br;
        const b = s.bloom;
        jl = jl * (1 - b) + this.bloomLp[0] * b * 1.05; jr = jr * (1 - b) + this.bloomLp[1] * b * 1.05;
      }
      // FDN read
      const w = this.w;
      let yl = 0, yr = 0;
      for (let i = 0; i < N; i++) {
        let ph = this.mPh[i] + modInc * this.mRate[i];
        if (ph >= 1) { ph -= 1; this.mA[i] = this.mB[i]; this.mB[i] = this.rnd() * 2 - 1; }
        this.mPh[i] = ph;
        const sm2 = ph * ph * (3 - 2 * ph);
        const m = this.mA[i] + (this.mB[i] - this.mA[i]) * sm2;
        const d = lenArr[i] + (1 + m) * modSamp * this.mDepthJ[i] + 2;
        let v = readH(lines[i], mask, w, d);
        v = this.ap[i].run(v, this.apD[i], inlG);
        // two-band decay + damping
        lpLow[i] = aLow * lpLow[i] + (1 - aLow) * v;
        v = gMid[i] * v + (gLow[i] - gMid[i]) * lpLow[i];
        damp[i] = (1 - aD[i]) * v + aD[i] * damp[i];
        v = damp[i];
        out[i] = v;
        yl += v * SGN_L[i]; yr += v * SGN_R[i];
      }
      // Hadamard 16 (fast WHT), normalized
      for (let i = 0; i < N; i++) vec[i] = out[i];
      for (let h = 1; h < N; h <<= 1) {
        for (let i = 0; i < N; i += h << 1) {
          for (let j = i; j < i + h; j++) { const a = vec[j], b = vec[j + h]; vec[j] = a + b; vec[j + h] = a - b; }
        }
      }
      for (let i = 0; i < N; i++) {
        let v = vec[i] * 0.25 + ((i & 1) ? jr : jl) * IN_SGN[i] * 0.5;
        const av = v < 0 ? -v : v;
        if (av > 1.2) v = (v < 0 ? -1 : 1) * (1.2 + Math.tanh(av - 1.2) * 0.8);
        lines[i][w] = v;
      }
      this.w = (w + 1) & mask;
      yl *= 0.25; yr *= 0.25;
      // shimmer (in loop)
      if (shimOn) {
        const mono = (yl + yr) * 0.5;
        const ah = Math.exp(-2 * Math.PI * 300 / fs);
        this.shHp = ah * this.shHp + (1 - ah) * mono;
        this.shBuf[this.shW] = mono - this.shHp;
        let v1 = this.sh1.run(this.shBuf, this.SH - 1, this.shW, p.shimRatio1);
        let v = v1;
        if (p.shimMix2 > 0.001) { const v2 = this.sh2.run(this.shBuf, this.SH - 1, this.shW, p.shimRatio2); v = v1 * (1 - p.shimMix2 * 0.5) + v2 * p.shimMix2 * 0.7; }
        this.shW = (this.shW + 1) & (this.SH - 1);
        const al = Math.exp(-2 * Math.PI * 7000 / fs);
        this.shLp = al * this.shLp + (1 - al) * v;
        this.shimFb = this.shLp * s.shimmer * 0.9 * fzIn;
      } else this.shimFb = 0;
      // wet bus
      let wl = (yl + erl) * wGain + echoL * 0.45, wr = (yr + err) * wGain + echoR * 0.45;
      // wet EQ (HP then LP), biquad DF1
      {
        const f0 = F[0]; let y = hp[0] * wl + hp[1] * f0[0] + hp[2] * f0[1] - hp[3] * f0[2] - hp[4] * f0[3]; f0[1] = f0[0]; f0[0] = wl; f0[3] = f0[2]; f0[2] = y; wl = y;
        const f1 = F[1]; y = hp[0] * wr + hp[1] * f1[0] + hp[2] * f1[1] - hp[3] * f1[2] - hp[4] * f1[3]; f1[1] = f1[0]; f1[0] = wr; f1[3] = f1[2]; f1[2] = y; wr = y;
        const f2 = F[2]; y = lp[0] * wl + lp[1] * f2[0] + lp[2] * f2[1] - lp[3] * f2[2] - lp[4] * f2[3]; f2[1] = f2[0]; f2[0] = wl; f2[3] = f2[2]; f2[2] = y; wl = y;
        const f3 = F[3]; y = lp[0] * wr + lp[1] * f3[0] + lp[2] * f3[1] - lp[3] * f3[2] - lp[4] * f3[3]; f3[1] = f3[0]; f3[0] = wr; f3[3] = f3[2]; f3[2] = y; wr = y;
      }
      // width
      const mid = (wl + wr) * 0.5, side = (wl - wr) * 0.5 * sW;
      wl = mid + side; wr = mid - side;
      // duck
      const dk = 1 / (1 + s.duck * 25 * this.envDuck);
      let ol = dryl * swellDry * mixD + wl * mixW * dk;
      let or = dryr * swellDry * mixD + wr * mixW * dk;
      ol = ol * (1 - s.bypass) + dryl * s.bypass; or = or * (1 - s.bypass) + dryr * s.bypass;
      ol *= s.out; or *= s.out;
      // safety soft clip
      if (ol > 0.95 || ol < -0.95) ol = Math.tanh(ol);
      if (or > 0.95 || or < -0.95) or = Math.tanh(or);
      if (ol !== ol) { ol = 0; this.clear(); } if (or !== or) { or = 0; }
      oL[t] = ol; oR[t] = or;
      const a2 = Math.abs(wl) > Math.abs(wr) ? Math.abs(wl) : Math.abs(wr); if (a2 > peak) peak = a2;
    }
    this.peak = peak;
  }
}


return Engine;
})();
// ---- knob (0..1) -> engine parameters: same maths as PolyEngine.h FxChain / WaveSky Mapping.h ----
var SKY_M=[ {smin:.12,smax:.5,inl:.5,modMax:.4},{smin:.45,smax:1.3,inl:.55,modMax:.8},{smin:.22,smax:.65,inl:.8,modMax:.5},{smin:.5,smax:1.4,inl:.6,modMax:1.0},
            {smin:.9,smax:2.4,inl:.8,modMax:2.0},{smin:.5,smax:1.5,inl:.6,modMax:1.0},{smin:.45,smax:1.3,inl:.6,modMax:.9},{smin:.4,smax:1.2,inl:.55,modMax:.7} ];
var SKY_INT=[[0.5,0],[0.7492,0],[1.3348,0],[1.4983,0],[2,0],[2,2.9966],[2,4]];
function lerp(a,b,t){ return a+(b-a)*t; }
function skyParams(v){
  var mi=Math.max(0,Math.min(7,Math.round(v('sk_mach',1)))), m=SKY_M[mi], e={};
  var size=v('sk_size',.5), dif=v('sk_diff',.7), tone=v('sk_tone',.6), low=v('sk_low',.5), A=v('sk_a',.4), B=v('sk_b',0);
  e.delayScale=lerp(m.smin,m.smax,size); e.decay=0.2*Math.pow(300,v('sk_decay',.47)); var pn=v('sk_pre',.2); e.predelay=500*pn*pn/1000;
  e.diffusion=dif; e.inlineDiff=m.inl*(0.4+0.6*dif); e.mix=v('sk_mix',.24);
  e.highRatio=0.08+0.92*Math.pow(tone,1.3); e.hiCut=1200*Math.pow(15,tone); e.lowRatio=0.5*Math.pow(4,low); e.lowCut=low<0.5?20+(0.5-low)*2*400:20;
  e.modDepth=m.modMax*Math.pow(v('sk_mdepth',.45),1.3); e.modRate=0.05*Math.pow(60,v('sk_mrate',.45)); e.width=v('sk_width',.5); e.erScale=lerp(0.4,1.2,size);
  e.er=0; e.shimmer=0; e.shimRatio1=2; e.shimRatio2=2; e.shimMix2=0; e.bloom=0; e.bloomTime=0.5; e.swellOn=0; e.swellTime=0.8; e.swellDry=0;
  e.echoLevel=0; e.echoTime=0.35; e.echoFb=0.4; e.erMode=0;
  switch(mi){
    case 0: case 1: e.er=A; e.shimmer=B*0.85; break;
    case 2: e.inlineDiff=0.4+0.6*A; e.shimmer=B*0.85; break;
    case 3: e.shimmer=A; var ix=Math.min(6,Math.floor(B*7)); e.shimRatio1=SKY_INT[ix][0]; if(SKY_INT[ix][1]>0){ e.shimRatio2=SKY_INT[ix][1]; e.shimMix2=1; } break;
    case 4: e.bloom=A*0.85; e.bloomTime=0.4+0.5*A; e.modDepth*=1+2*B; e.modRate*=1+B; e.diffusion=Math.min(1,e.diffusion+0.15); break;
    case 5: e.bloom=A; e.bloomTime=B; break;
    case 6: e.swellOn=1; e.swellTime=0.05*Math.pow(80,A); e.swellDry=B; break;
    case 7: e.echoLevel=0.85; e.echoTime=0.04*Math.pow(30,A); e.echoFb=B*0.95; break;
  }
  e.duck=0; e.freeze=v('sk_freeze',0)>0.5?1:0; e.bypass=0; e.outGain=1;
  return e;
}
function tapeParams(v,p){
  var ms=30*Math.pow(500/30,v('tp_rate',.83));
  p.inGain=0; p.mode=Math.max(0,Math.min(11,Math.round(v('tp_mode',4))))+1; p.type=Math.max(0,Math.min(2,Math.round(v('tp_type',0))));
  p.tA=ms; p.tB=ms; p.off=0; p.fb=v('tp_fb',.5)*100; p.echo=v('tp_echo',.7)*100; p.reverb=v('tp_spring',.45)*100; p.mix=v('tp_mix',.35)*100;
  p.width=v('tp_width',.5)*200; p.bass=(v('tp_bass',.5)-.5)*24; p.treble=(v('tp_treble',.5)-.5)*24; p.inertia=250; p.flutter=v('tp_flutter',.25)*100; p.noise=v('tp_noise',.1)*100;
  p.hpf=20; p.eqF=1000; p.eqQ=1; p.eqG=0; p.lpf=20000; p.eqOn=false; p.lfoShape=0; p.lfoHz=0.5; p.lfoAmt=0; p.mods=[];
}
// in-place stereo chain. An effect that is off fades to dry (its own bypass ramp), then stops running (no CPU);
// switched on again it starts from an empty tape / an empty room.
function FXChain(sr){ this.sr=sr; this.tape=new TapeFX(sr); this.sky=new SkyEngine(sr); this.tOn=false; this.sOn=false; this.tIdle=true; this.sIdle=true; this.tOff=0; this.sOff=0; this.sp=null; }
FXChain.prototype.set=function(v){
  this.tOn=v('tp_on',0)>0.5; this.sOn=v('sk_on',1)>0.5;
  this.tp=this.tp||{}; tapeParams(v,this.tp); this.tp.bypass=!this.tOn; Object.assign(this.tape.p,this.tp);
  this.sp=skyParams(v); this.sp.bypass=this.sOn?0:1; if(!this.sIdle) this.sky.setParams(this.sp);
};
FXChain.prototype.process=function(L,R,n){
  var sr=this.sr, pos, k;
  if(this.tOn&&this.tIdle){ this.tape=new TapeFX(sr); Object.assign(this.tape.p,this.tp); this.tape.startByp=true; this.tIdle=false; this.tOff=0; }
  if(this.tOn) this.tOff=0;
  if(!this.tIdle){ for(pos=0;pos<n;pos+=128){ k=Math.min(128,n-pos); this.tape.process(L,R,pos,k); }
    if(!this.tOn){ this.tOff+=n; if(this.tOff>0.3*sr) this.tIdle=true; } }
  if(this.sOn&&this.sIdle){ var p0=Object.assign({},this.sp); p0.bypass=1; this.sky.restart(p0,null); this.sky.s.bypass=1; this.sky.setParams(this.sp); this.sIdle=false; this.sOff=0; }
  if(this.sOn) this.sOff=0;
  if(!this.sIdle){ for(pos=0;pos<n;pos+=128){ k=Math.min(128,n-pos); var a=L.subarray(pos,pos+k), b=R.subarray(pos,pos+k); this.sky.processBuf(a,b,a,b); }
    if(!this.sOn){ this.sOff+=n; if(this.sOff>0.4*sr) this.sIdle=true; } }
};
return FXChain;
})();
