// WavePolyChrome native engine - C++ port of Resources/ui/src/worklet.js (keep both in sync).
// Divide-down polyphony (12 free-running top-octave masters divided down, every key playable),
// 4 sections (Percussive, Strings, Ensemble, Vocal Chorus), slow/fast delay-line ensembles, 6-stage phaser.
// Header-only, no allocation or locks in render().
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include <atomic>
#include <algorithm>
#include "Params.h"

namespace wpc
{
static constexpr double PI = 3.141592653589793, TWO_PI = 6.283185307179586;

struct SVF
{
    double ic1 = 0, ic2 = 0, k = 1, a1 = 0, a2 = 0, a3 = 0, lp = 0, bp = 0, hp = 0, sr = 48000;
    void set (double fc, double q)
    {
        fc = std::min (std::max (fc, 20.0), sr * 0.45);
        const double g = std::tan (PI * fc / sr);
        k = 1.0 / q; a1 = 1.0 / (1.0 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    double run (double v0)
    {
        const double v3 = v0 - ic2;
        const double v1 = a1 * ic1 + a2 * v3;
        const double v2 = ic2 + a2 * ic1 + a3 * v3;
        ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
        lp = v2; bp = v1; hp = v0 - k * v1 - v2;
        return v2;
    }
    void reset() { ic1 = ic2 = lp = bp = hp = 0; }
};

struct OnePole
{
    double z = 0, a = 0;
    void set (double fc, double sr) { a = std::exp (-TWO_PI * fc / sr); }
    double run (double x) { z = x + (z - x) * a; return z; }
};

static constexpr int DSIZE = 8192; // power of two, > 14 ms at 192 kHz
struct Delay
{
    float b[DSIZE] {};
    int w = 0;
    void clear() { std::memset (b, 0, sizeof (b)); w = 0; }
    void write (double x) { b[w] = (float) x; w = (w + 1) & (DSIZE - 1); }
    double read (double d) const
    {
        const double r = w - 1 - d;
        const int ri = (int) std::floor (r);
        const double f = r - ri;
        const double a = b[ri & (DSIZE - 1)], c = b[(ri - 1) & (DSIZE - 1)];
        return a + (c - a) * f;
    }
};

// 3 taps, slow + fast LFO at 120 degrees (the slow & fast delay lines)
struct Ensemble
{
    Delay d;
    OnePole lp[3];
    double L = 0, R = 0, t[3] {}, tt[3] {}, st[3] {}, sr = 48000; bool started = false;
    void prepare (double s) { sr = s; d.clear(); for (auto& p : lp) { p.z = 0; p.set (7500, sr); } for (int j = 0; j < 3; ++j) t[j] = tt[j] = st[j] = 0; L = R = 0; started = false; }
    void ctl (double depth, double ps, double pf, double slowAmt, double fastAmt)
    {
        const double base = 0.0055 * sr, sd = 0.0019 * sr * slowAmt * depth, fd = 0.00028 * sr * fastAmt * depth;
        for (int j = 0; j < 3; ++j)
        {
            const double o = j * 2.0944;
            const double tg = base + sd * std::sin (ps + o) + fd * std::sin (pf + o);
            if (! started) t[j] = tg;
            st[j] = (tg - t[j]) / 16.0; tt[j] = tg;
        }
        started = true;
    }
    void run (double x, double depth)
    {
        d.write (x);
        t[0] += st[0]; t[1] += st[1]; t[2] += st[2];
        const double t0 = lp[0].run (d.read (t[0]));
        const double t1 = lp[1].run (d.read (t[1]));
        const double t2 = lp[2].run (d.read (t[2]));
        const double dry = 1 - depth * 0.75;
        L = x * dry + (t0 + 0.5 * t1) * depth * 0.8;
        R = x * dry + (t2 + 0.5 * t1) * depth * 0.8;
    }
};

struct Phaser
{
    double z[6] {}, fb = 0;
    void reset() { for (auto& v : z) v = 0; fb = 0; }
    double run (double x, double a, double emph)
    {
        double y = x + fb * emph;
        for (int j = 0; j < 6; ++j) { const double o = a * y + z[j]; z[j] = y - a * o; y = o; }
        fb = y;
        return y;
    }
};

// wave table rows: { type (0 saw, 1 square, 2 pulse), semitone offset, level }
struct Wv { int ty, off; double lv; };
struct PercVoice { Wv w[3]; int nw; double dec, cut, q, br, gtr; int honk; };
struct EnsVoice { Wv w[3]; int nw; double cut, env, bp, bpf; int mus; };
struct ChoVoice { double f[3][2]; double lp; };

static const PercVoice PERC[7] = {
    { { { 0, 0, .55 }, { 1, 12, .25 }, { 0, -12, .18 } }, 3, 2.8, 2600, .75, .55, 0, 0 }, // Piano
    { { { 1, 0, .45 }, { 0, 12, .38 }, { 2, 0, .3 } }, 3, 1.5, 6500, 1.6, .9, 0, 0 },      // Harpsichord
    { { { 0, 0, .55 }, { 1, 12, .25 }, { 0, -12, .18 } }, 3, 2.4, 3000, .8, .6, 0, 1 },    // Honky tonk
    { { { 2, 0, .7 }, { 0, 12, .2 }, { 0, 0, 0 } }, 2, 1.0, 2300, 3.2, .6, 0, 0 },         // Clavichord
    { { { 1, 0, .5 }, { 0, 0, .4 }, { 0, 0, 0 } }, 2, 2.2, 850, 4.2, .2, 3.2, 0 },         // Electric guitar
    { { { 0, 0, .6 }, { 1, 0, .2 }, { 0, 0, 0 } }, 2, 1.3, 1300, 1.1, .3, 1.4, 0 },        // Classic guitar
    { { { 0, 0, .5 }, { 1, 12, .3 }, { 0, -12, .2 } }, 3, 1, 2000, 1, .4, 0, 0 }           // Free
};
static const EnsVoice ENS[3] = {
    { { { 0, 0, .6 }, { 0, -12, .4 }, { 0, 0, 0 } }, 2, 1.0, 3.0, 0, 0, 0 },                   // Brass
    { { { 1, 0, .5 }, { 2, 12, .3 }, { 0, 0, 0 } }, 2, 1.3, .6, .7, 1350, 0 },                 // Reed
    { { { 1, 0, .5 }, { 1, 12, .35 }, { 0, -12, .15 } }, 3, 1.6, .3, .6, 1800, 1 }             // Accordion
};
static const ChoVoice CHO[4] = {
    { { { 300, 1 }, { 870, .5 }, { 2240, .22 } }, 1900 },
    { { { 700, 1 }, { 1220, .6 }, { 2600, .3 } }, 3200 },
    { { { 420, 1 }, { 2000, .45 }, { 2850, .38 } }, 4300 },
    { { { 600, .6 }, { 1100, .4 }, { 2500, .2 } }, 0 }
};

class Engine
{
public:
    float prm[NUM_PARAMS] {};
    std::atomic<float> uiPeak { 0.0f };
    std::atomic<int> uiActive { 0 };

    Engine() { for (int i = 0; i < NUM_PARAMS; ++i) prm[i] = kParams[i].def; }

    void prepare (double sampleRate)
    {
        sr = sampleRate;
        for (int i = 0; i < 12; ++i) incTop[i] = 440.0 * std::pow (2.0, (108 + i - 69) / 12.0) / sr;
        for (int i = 0; i < 10; ++i) SC[i] = std::pow (2.0, -i);
        for (int i = 0; i < 160; ++i)
        {
            const int n = i - 16;
            if (n < 12 || n > 119) { NPC[i] = -1; NSC[i] = 0; continue; }
            const int pc = n % 12; NPC[i] = pc; NSC[i] = SC[(108 + pc - n) / 12];
        }
        for (int i = 0; i < 12; ++i) { P[i] = rnd01() * 256; for (int c = 0; c < 3; ++c) PC[c][i] = rnd01() * 256; }
        SVF* fs[] = { &percF, &strHP, &strF, &strF2, &ensF, &ensBP, &choLP, &form[0], &form[1], &form[2] };
        for (auto* f : fs) { f->sr = sr; f->reset(); }
        strHP.set (110, 0.7);
        ensStr.prepare (sr); ensSlow.prepare (sr); choEns.prepare (sr);
        honk.clear(); musette.clear(); phL.reset(); phR.reset();
        honkD = 0.012 * sr; musD = 0.007 * sr;
        panic();
        dirty = true; ctlCount = 0;
        std::copy (prm, prm + NUM_PARAMS, last);
    }

    void keyOn (int n, float vel01)
    {
        if (n < 0 || n > 127) return;
        if (vel01 <= 0) { keyOff (n); return; }
        if (dirty) recalc();
        gate[n] = 1; held[n] = 1;
        double lv = 1;
        if (D.touch) lv = std::pow ((double) vel01, 0.3 + D.sens * 1.7) * 0.85 + 0.15;
        vel[n] = lv; pe[n] = std::max (pe[n], 1.0);
        addActive (n);
        gStage = 1; eStage = 1;
    }
    void keyOff (int n) { if (n < 0 || n > 127) return; held[n] = 0; if (! sustainPedal) gate[n] = 0; }
    void setBend (double v) { bend = v; }
    void setWheel (double v) { modWheel = v; }
    void setAftertouch (double v) { after = v; }
    void setSwell (double v) { swell = v; }
    void setSustain (bool on) { sustainPedal = on; if (! on) for (int j = 0; j < 128; ++j) if (! held[j]) gate[j] = 0; }
    void allNotesOff() { for (int j = 0; j < 128; ++j) { gate[j] = 0; held[j] = 0; } sustainPedal = false; }
    void panic()
    {
        allNotesOff();
        for (int q = 0; q < 128; ++q) { pe[q] = se[q] = ee[q] = ce[q] = 0; isAct[q] = 0; }
        nActive = 0; gEnv = eEnv = 0; gStage = eStage = 0;
    }

    void render (float* outL, float* outR, int N)
    {
        if (std::memcmp (prm, last, sizeof (prm)) != 0) { dirty = true; std::memcpy (last, prm, sizeof (prm)); }
        if (dirty) recalc();
        // rebuild the active key list
        int na = 0;
        for (int a = 0; a < nActive; ++a)
        {
            const int n = active[a];
            if (gate[n] || pe[n] > 1e-4 || se[n] > 1e-4 || ee[n] > 1e-4 || ce[n] > 1e-4) active[na++] = n;
            else { isAct[n] = 0; pe[n] = se[n] = ee[n] = ce[n] = 0; }
        }
        nActive = na;
        const PercVoice& pr = PERC[D.pp];
        const EnsVoice& ep = ENS[D.ep];
        const ChoVoice& cp = CHO[D.cp];
        const double bendF = std::pow (2.0, bend * 2 / 12) * D.tune;
        const double vibD = (D.vibDepth + modWheel) * 40 / 1200;
        const double atB = std::pow (2.0, after * D.after * 2.2);
        const bool choirOn = D.cVol > 0, percOn = D.pVol > 0, strOn = D.sVol > 0, ensOn = D.eVol > 0;
        const double phInc = TWO_PI * D.phRate / sr, trInc = TWO_PI * D.trRate / sr, vibInc = TWO_PI * D.vibRate / sr;
        const double sSlowInc = TWO_PI * 0.63 / sr, sFastInc = TWO_PI * 5.9 / sr, lSlowInc = TWO_PI * 0.21 / sr, lFastInc = TWO_PI * 4.3 / sr;
        const double guitarDec = ex (0.45 / 6.9), eDec = ex (0.6 / 6.9), eAttS = 1.0 / (std::max (D.eDrvAtt, 0.003) * sr);
        float pk = 0;
        for (int i = 0; i < N; ++i)
        {
            if ((ctlCount++ & 15) == 0)
            {
                const double vib = std::sin (vibLfo) * vibD;
                curMod = bendF * std::pow (2.0, vib);
                for (int c = 0; c < 3; ++c) { driftT[c] -= 16; if (driftT[c] <= 0) { driftT[c] = sr * (0.3 + rnd01() * 0.6); drift[c] = (rnd01() - .5) * 0.0025; } }
                for (int c = 0; c < 3; ++c) curModC[c] = curMod * D.cTune * choirDet[c] * (1 + drift[c] * (D.cDouble ? 1.8 : 1));
                if (percOn) percF.set (D.pCut * (1 + pr.gtr * gEnv) * atB, D.pQ);
                if (strOn) { strF.set (D.sCut * atB, 0.6); strF2.set (D.sCut * atB * 1.3, 0.55); }
                if (ensOn) { ensF.set (D.eCut * ep.cut * (1 + ep.env * eEnv) * atB, D.eQ); if (ep.bp > 0) ensBP.set (ep.bpf, 2.2); }
                if (choirOn) choLP.set (D.cCut * atB, D.cQ);
                ensStr.ctl (D.sEns, ensS, ensF2, 1, 1); ensSlow.ctl (1, slS, slF, 1, 0.6); choEns.ctl (0.55, ensS * 0.8 + 1, ensF2 * 0.7, 0.8, 0.5);
                const double lf = 0.5 + 0.5 * std::sin (phLfo), lf2 = 0.5 + 0.5 * std::sin (phLfo + 1.2);
                const double tA = std::tan (PI * 180 * std::pow (16.0, lf) / sr), tB = std::tan (PI * 180 * std::pow (16.0, lf2) / sr);
                aA = (tA - 1) / (tA + 1); aB = (tB - 1) / (tB + 1);
                tremG = 1 - D.pTrem * 0.45 * (1 + std::sin (trLfo));
                honkD = 0.012 * sr + 0.0016 * sr * std::sin (honkL); musD = 0.007 * sr + 0.00045 * sr * std::sin (muL);
                phLfo = std::fmod (phLfo + phInc * 16, TWO_PI); trLfo = std::fmod (trLfo + trInc * 16, TWO_PI); vibLfo = std::fmod (vibLfo + vibInc * 16, TWO_PI);
                ensS = std::fmod (ensS + sSlowInc * 16, TWO_PI); ensF2 = std::fmod (ensF2 + sFastInc * 16, TWO_PI);
                slS = std::fmod (slS + lSlowInc * 16, TWO_PI); slF = std::fmod (slF + lFastInc * 16, TWO_PI);
                muL = std::fmod (muL + TWO_PI * 6.2 * 16 / sr, TWO_PI); honkL = std::fmod (honkL + TWO_PI * 0.37 * 16 / sr, TWO_PI);
            }
            // divide-down masters
            for (int pc = 0; pc < 12; ++pc)
            {
                double x = P[pc] + incTop[pc] * curMod; if (x >= 256) x -= 256; P[pc] = x;
                if (choirOn) for (int c = 0; c < 3; ++c) { double y = PC[c][pc] + incTop[pc] * curModC[c]; if (y >= 256) y -= 256; PC[c][pc] = y; }
            }
            // paraphonic drivers
            bool anyGate = false;
            for (int a = 0; a < nActive; ++a) if (gate[active[a]]) { anyGate = true; break; }
            if (gStage == 1) { gEnv += (1.05 - gEnv) * 0.02; if (gEnv >= 1) { gEnv = 1; gStage = 2; } } else if (gStage == 2) gEnv *= guitarDec;
            if (eStage == 1) { eEnv += eAttS; if (eEnv >= 1) { eEnv = 1; eStage = 2; } }
            else if (eStage == 2) { eEnv = 0.55 + (eEnv - 0.55) * eDec; if (! anyGate) eStage = 3; }
            else if (eStage == 3) { eEnv *= 0.9995; if (anyGate) eStage = 2; }

            double bP = 0, bS = 0, bE = 0, bC = 0, sumP = 0, sumE = 0;
            const bool oct = D.dbl;
            for (int a = 0; a < nActive; ++a)
            {
                const int n = active[a]; const bool g = gate[n] != 0; const double lv = vel[n];
                if (percOn) pe[n] *= g ? D.pDecC : D.pRelC; else pe[n] = 0;
                se[n] = g ? se[n] + (1.25 - se[n]) * (1 - D.sAtt) : se[n] * D.sRel; if (se[n] > 1) se[n] = 1;
                ee[n] = g ? ee[n] + (1.25 - ee[n]) * (1 - D.eAtt) : ee[n] * D.eRel; if (ee[n] > 1) ee[n] = 1;
                ce[n] = g ? ce[n] + (1.25 - ce[n]) * (1 - D.cAtt) : ce[n] * D.cRel; if (ce[n] > 1) ce[n] = 1;
                if (percOn && pe[n] > 1e-4)
                {
                    const double e = pe[n]; double s = 0;
                    for (int k = 0; k < pr.nw; ++k)
                    {
                        const Wv& wk = pr.w[k]; const int nt = n + wk.off;
                        double o = wave (P, wk.ty, nt, curMod, 0.14);
                        if (oct) o += 0.6 * wave (P, wk.ty, nt - 12, curMod, 0.14);
                        s += o * wk.lv;
                    }
                    s += pr.br * e * saw (P, n + 12, curMod) * 0.35;
                    bP += s * e * lv; sumP += e * lv;
                }
                if (strOn && se[n] > 1e-4)
                {
                    double s2 = 0;
                    if (D.sFt[0]) s2 += saw (P, n - 12, curMod);
                    if (D.sFt[1]) s2 += saw (P, n, curMod);
                    if (D.sFt[2]) s2 += saw (P, n + 12, curMod) * 0.8;
                    if (oct) { if (D.sFt[1]) s2 += 0.6 * saw (P, n - 12, curMod); if (D.sFt[0]) s2 += 0.6 * saw (P, n - 24, curMod); if (D.sFt[2]) s2 += 0.5 * saw (P, n, curMod); }
                    bS += s2 * se[n] * lv;
                }
                if (ensOn && ee[n] > 1e-4)
                {
                    double s3 = 0;
                    for (int k = 0; k < ep.nw; ++k)
                    {
                        const Wv& wq = ep.w[k]; const int nq = n + wq.off;
                        double oq = wave (P, wq.ty, nq, curMod, 0.25);
                        if (oct) oq += 0.6 * wave (P, wq.ty, nq - 12, curMod, 0.25);
                        s3 += oq * wq.lv;
                    }
                    bE += s3 * ee[n] * lv; sumE += ee[n] * lv;
                }
                if (choirOn && ce[n] > 1e-4)
                {
                    double s4 = 0;
                    for (int f = 0; f < 3; ++f)
                    {
                        if (! D.cFt[f]) continue;
                        const int nc = n + (f == 0 ? -12 : (f == 2 ? 12 : 0));
                        s4 += saw (PC[0], nc, curModC[0]) * 0.85 + saw (PC[2], nc, curModC[2]) * 0.85 + pul (PC[1], nc, curModC[1], 0.3) * 0.9;
                        if (D.cDouble) s4 += 0.5 * saw (PC[0], nc - 12, curModC[0]) + 0.5 * saw (PC[2], nc - 12, curModC[2]);
                    }
                    if (oct) for (int c = 0; c < 3; ++c) s4 += 0.6 * saw (PC[c], n - 12, curModC[c]);
                    bC += s4 * ce[n] * lv;
                }
            }
            const double wn = rndPM(); noiseB = noiseB * 0.6 + wn * 0.4;
            double sp = 0, ss = 0, sE = 0, sC = 0;
            if (percOn)
            {
                double pin = bP * 0.85; if (D.nP) pin += noiseB * sumP * 0.06;
                sp = percF.run (pin);
                if (pr.honk) { honk.write (sp); sp = 0.6 * sp + 0.6 * honk.read (honkD); }
                sp *= tremG * D.pVol;
            }
            if (strOn) { strHP.run (bS * D.sNorm); ss = strF2.run (strF.run (strHP.hp)) * D.sVol; }
            if (ensOn)
            {
                double ein = bE * 0.19; if (D.nE) ein += noiseB * sumE * 0.09;
                double ef = ensF.run (ein);
                if (ep.bp > 0) { ensBP.run (ein); ef = ef * (1 - ep.bp) + ensBP.bp * ep.bp * 2.2; }
                if (ep.mus) { musette.write (ef); ef = 0.65 * ef + 0.55 * musette.read (musD); }
                sE = ef * D.eVol;
            }
            if (choirOn)
            {
                const double cin = choLP.run (bC * D.cNorm);
                double fo = 0;
                for (int fj = 0; fj < 3; ++fj) { form[fj].run (cin); fo += form[fj].bp * cp.f[fj][1]; }
                sC = (fo * 1.6 + cin * (D.cFree ? 0.55 : 0.25)) * D.cVol;
            }
            double L = 0, R = 0;
            eStr = eStr * 0.9999 + std::abs (ss); if (eStr > 1e-5) { ensStr.run (ss, D.sEns); L = ensStr.L; R = ensStr.R; }
            const double modIn = (D.modP ? sp : 0) + (D.modE ? sE : 0);
            double mL = 0, mR = 0;
            eSlow = eSlow * 0.9999 + std::abs (modIn); if (eSlow > 1e-5) { ensSlow.run (modIn, 1); mL = ensSlow.L - modIn * 0.25; mR = ensSlow.R - modIn * 0.25; }
            const double inP = (D.tabP[0] ? sp : 0) + (D.tabP[2] ? sE : 0) + (D.nPh ? noiseB * 0.05 : 0);
            const double inPL = inP + (D.tabP[1] ? L : 0), inPR = inP + (D.tabP[1] ? R : 0);
            const double dryL = (D.tabP[0] ? 0 : sp) + (D.tabP[2] ? 0 : sE) + (D.tabP[1] ? 0 : L);
            const double dryR = (D.tabP[0] ? 0 : sp) + (D.tabP[2] ? 0 : sE) + (D.tabP[1] ? 0 : R);
            double yL = 0, yR = 0;
            if (D.tabP[0] || D.tabP[1] || D.tabP[2] || D.nPh) { yL = phL.run (inPL, aA, D.phEmph); yR = phR.run (inPR, aB, D.phEmph); }
            const double pL = inPL * (1 - D.phMix * 0.5) + yL * D.phMix * 0.5, pR = inPR * (1 - D.phMix * 0.5) + yR * D.phMix * 0.5;
            double cL = 0, cR = 0;
            eCho = eCho * 0.9999 + std::abs (sC); if (eCho > 1e-5) { choEns.run (sC, 0.55); cL = choEns.L; cR = choEns.R; }
            const double oL = (dryL + pL + mL + cL) * D.master * swell, oR = (dryR + pR + mR + cR) * D.master * swell;
            double hL = oL - dcxL + 0.9995 * dcL; dcxL = oL; dcL = hL;
            double hR = oR - dcxR + 0.9995 * dcR; dcxR = oR; dcR = hR;
            hL = sclip (hL * 0.9) / 0.9; hR = sclip (hR * 0.9) / 0.9;
            outL[i] = (float) hL; outR[i] = (float) hR;
            const float ab = (float) std::abs (hL); if (ab > pk) pk = ab;
        }
        if (pk > uiPeak.load (std::memory_order_relaxed)) uiPeak.store (pk, std::memory_order_relaxed);
        uiActive.store (nActive, std::memory_order_relaxed);
    }

private:
    struct Derived
    {
        int pp = 0, ep = 0, cp = 0; bool pFree = false, cFree = false;
        double pDec = 1, pCut = 1000, pQ = 1, pDecC = 1, pRelC = 1, pVol = 0, pTrem = 0;
        double sAtt = 0, sRel = 0, sCut = 1000, sVol = 0, sEns = 0, sNorm = 0.17; bool sFt[3] {};
        double eAtt = 0, eRel = 0, eDrvAtt = 0.01, eCut = 1000, eQ = 1, eVol = 0;
        double cAtt = 0, cRel = 0, cCut = 1000, cQ = 1, cVol = 0, cTune = 1, cNorm = 0.036; bool cFt[3] {}, cDouble = false;
        double phMix = 0, phEmph = 0, phRate = 0.2, trRate = 4.2; bool tabP[3] {}, modP = false, modE = false;
        bool dbl = false, touch = true; double sens = .5, after = .4, vibRate = 5, vibDepth = 0;
        bool nP = false, nE = false, nPh = false; double tune = 1, master = 1;
    } D;

    double ex (double t) const { return std::exp (-1.0 / (std::max (t, 0.0005) * sr)); }
    static double sclip (double x) { if (x > 3) return 1; if (x < -3) return -1; const double x2 = x * x; return x * (27 + x2) / (27 + 9 * x2); }
    bool b (int i) const { return prm[i] > 0.5f; }
    double f (int i) const { return (double) prm[i]; }

    void recalc()
    {
        dirty = false;
        const int pp = std::min (6, std::max (0, (int) std::lround (prm[P_perc_preset])));
        const PercVoice& pr = PERC[pp]; const bool free = pp == 6;
        D.pp = pp; D.pFree = free;
        const double dk = f (P_perc_decay), bk = f (P_perc_bril), qk = f (P_perc_emph);
        D.pDec = free ? 0.1 * std::pow (2.0, dk * 6) : pr.dec * std::pow (2.0, (dk - .5) * 3);
        D.pCut = free ? 150 * std::pow (2.0, bk * 7) : pr.cut * std::pow (2.0, (bk - .5) * 4);
        D.pQ = free ? 0.5 + qk * 9 : std::max (.5, pr.q * (0.4 + 1.2 * qk));
        D.pDecC = ex (D.pDec / 6.9); D.pRelC = ex (b (P_perc_sus) ? D.pDec / 4 : 0.12 / 6.9);
        D.pVol = b (P_perc_on) ? f (P_perc_vol) : 0;
        D.pTrem = f (P_perc_trem);
        D.sAtt = ex (0.003 * std::pow (2.0, f (P_str_att) * 10) / 2.2); D.sRel = ex (0.02 * std::pow (2.0, f (P_str_rel) * 8) / 6.9);
        D.sCut = 300 * std::pow (2.0, f (P_str_bril) * 6);
        D.sVol = b (P_str_on) ? f (P_str_vol) : 0;
        D.sFt[0] = b (P_str_16); D.sFt[1] = b (P_str_8); D.sFt[2] = b (P_str_4);
        D.sEns = f (P_str_ens);
        const int nf = (int) D.sFt[0] + (int) D.sFt[1] + (int) D.sFt[2]; D.sNorm = 0.17 / std::sqrt ((double) std::max (1, nf));
        D.ep = std::min (2, std::max (0, (int) std::lround (prm[P_ens_preset])));
        const double ea = 0.003 * std::pow (2.0, f (P_ens_att) * 10);
        D.eAtt = ex (ea / 2.2); D.eRel = ex (0.02 * std::pow (2.0, f (P_ens_sus) * 8) / 6.9);
        D.eDrvAtt = ea;
        D.eCut = 200 * std::pow (2.0, f (P_ens_bril) * 6.5); D.eQ = 0.6 + f (P_ens_emph) * 8;
        D.eVol = b (P_ens_on) ? f (P_ens_vol) : 0;
        D.cp = std::min (3, std::max (0, (int) std::lround (prm[P_cho_preset]))); D.cFree = D.cp == 3;
        const ChoVoice& cv = CHO[D.cp];
        D.cAtt = ex (0.01 * std::pow (2.0, f (P_cho_att) * 8) / 2.2); D.cRel = ex (0.05 * std::pow (2.0, f (P_cho_sus) * 7) / 6.9);
        const double ck = f (P_cho_cut), rk = f (P_cho_res);
        D.cCut = D.cFree ? 200 * std::pow (2.0, ck * 6.3) : cv.lp * std::pow (2.0, (ck - .6) * 3);
        D.cQ = D.cFree ? 0.6 + rk * 7 : 0.6 + rk * 2.5;
        D.cVol = b (P_cho_on) ? f (P_cho_vol) : 0;
        D.cFt[0] = b (P_cho_16); D.cFt[1] = b (P_cho_8); D.cFt[2] = b (P_cho_4);
        D.cDouble = b (P_cho_double);
        const int nc = (int) D.cFt[0] + (int) D.cFt[1] + (int) D.cFt[2];
        D.cNorm = 0.036 / std::sqrt ((double) std::max (1, nc)) / (D.cDouble ? 1.35 : 1);
        D.cTune = std::pow (2.0, (f (P_cho_tune) - .5) * 100 / 1200);
        for (int j = 0; j < 3; ++j) form[j].set (cv.f[j][0], cv.f[j][0] / 110);
        choLP.set (D.cCut, D.cQ);
        D.phMix = f (P_ph_vol); D.phEmph = f (P_ph_emph) * 0.88;
        D.phRate = 0.05 * std::pow (2.0, f (P_ph_speed) * 6) * (b (P_ph_fast) ? 3 : 1);
        D.trRate = b (P_ph_fast) ? 6.6 : 4.2;
        D.tabP[0] = b (P_perc_phase); D.tabP[1] = b (P_str_phase); D.tabP[2] = b (P_ens_phase);
        D.modP = b (P_perc_mod); D.modE = b (P_ens_mod);
        D.dbl = b (P_g_double);
        D.touch = b (P_g_touch); D.sens = f (P_g_sens);
        D.after = f (P_g_after);
        D.vibRate = 3 + f (P_g_vib_rate) * 5; D.vibDepth = f (P_g_vib_depth);
        D.nP = b (P_g_noise_perc); D.nE = b (P_g_noise_ens); D.nPh = b (P_g_noise_ph);
        D.tune = std::pow (2.0, (f (P_g_tune) - .5) * 200 / 1200);
        const double g = f (P_g_vol); D.master = g * g * 1.6 * (D.dbl ? 0.75 : 1);
        percF.set (D.pCut, D.pQ);
    }

    void addActive (int n) { if (! isAct[n]) { isAct[n] = 1; active[nActive++] = n; } }

    // polyBLEP waves on the divide-down phases
    static double blep (double t, double dt)
    {
        if (t < dt) { const double x = t / dt; return x + x - x * x - 1; }
        if (t > 1 - dt) { const double y = (t - 1) / dt; return y * y + y + y + 1; }
        return 0;
    }
    inline bool ph (const double* arr, int n, double m, double& t, double& dt) const
    {
        const int j = n + 16; if (j < 0 || j >= 160) return false;
        const int pc = NPC[j]; if (pc < 0) return false;
        const double sc = NSC[j]; t = arr[pc] * sc; t -= (double) (int64_t) t; dt = incTop[pc] * m * sc;
        return true;
    }
    inline double saw (const double* arr, int n, double m) const
    {
        double t, dt; if (! ph (arr, n, m, t, dt)) return 0;
        double v = 2 * t - 1;
        if (t < dt) { const double x = t / dt; v -= x + x - x * x - 1; }
        else if (t > 1 - dt) { const double y = (t - 1) / dt; v -= y * y + y + y + 1; }
        return v;
    }
    inline double sq (const double* arr, int n, double m) const
    {
        double t, dt; if (! ph (arr, n, m, t, dt)) return 0;
        double v = t < 0.5 ? 1 : -1; v += blep (t, dt); double t2 = t + 0.5; if (t2 >= 1) t2 -= 1; v -= blep (t2, dt); return v;
    }
    inline double pul (const double* arr, int n, double m, double pw) const
    {
        double t, dt; if (! ph (arr, n, m, t, dt)) return 0;
        double v = t < pw ? 1 : -1; v += blep (t, dt); double t2 = t - pw; if (t2 < 0) t2 += 1; v -= blep (t2, dt); return v;
    }
    inline double wave (const double* arr, int ty, int n, double m, double pw) const
    { return ty == 0 ? saw (arr, n, m) : (ty == 1 ? sq (arr, n, m) : pul (arr, n, m, pw)); }

    double rnd01() { rs = rs * 1664525u + 1013904223u; return (rs >> 8) * (1.0 / 16777216.0); }
    double rndPM() { seed = (seed * 1103515245u + 12345u) & 0x7fffffffu; return seed / 1073741824.0 - 1; }

    double sr = 48000;
    float last[NUM_PARAMS] {};
    bool dirty = true;
    uint32_t ctlCount = 0, rs = 0x12345u, seed = 22222u;
    // keys
    uint8_t gate[128] {}, held[128] {}, isAct[128] {};
    double vel[128] {}, pe[128] {}, se[128] {}, ee[128] {}, ce[128] {};
    int active[128] {}; int nActive = 0;
    bool sustainPedal = false;
    double bend = 0, modWheel = 0, after = 0, swell = 1;
    // generators
    double P[12] {}, PC[3][12] {}, incTop[12] {}, SC[10] {}, NSC[160] {};
    int NPC[160] {};
    const double choirDet[3] = { std::pow (2.0, -7 / 1200.0), 1.0, std::pow (2.0, 6 / 1200.0) };
    double curMod = 1, curModC[3] { 1, 1, 1 };
    // sections
    SVF percF, strHP, strF, strF2, ensF, ensBP, choLP, form[3];
    Ensemble ensStr, ensSlow, choEns;
    Delay honk, musette;
    Phaser phL, phR;
    double dcL = 0, dcR = 0, dcxL = 0, dcxR = 0;
    double gEnv = 0, eEnv = 0; int gStage = 0, eStage = 0;
    double phLfo = 0, trLfo = 0, vibLfo = 0, ensS = 0, ensF2 = 0, slS = 0, slF = 0, muL = 0, honkL = 0;
    double drift[3] {}, driftT[3] {};
    double noiseB = 0;
    double aA = 0, aB = 0, tremG = 1, honkD = 576, musD = 336, eStr = 0, eSlow = 0, eCho = 0;
};
} // namespace wpc
