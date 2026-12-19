// WavePolyChrome native engine v2 - C++ twin of Resources/ui/src/worklet.js (keep both in sync).
// Divide-down polyphony (12 free-running top-octave masters divided down, every key playable), oscillators
// generated at 2x and decimated with a 47-tap halfband FIR, 4 sections (Percussive, Strings, Ensemble,
// Vocal Chorus), slow/fast delay-line ensembles with cubic interpolation, 6-stage phaser.
// Click-free by design: every modulation is interpolated per sample, every switch is a smoothed gain,
// percussive keys have a 1.5 ms attack, delay lines and the phaser always run.
// Header-only, no allocation or locks in render().
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include <atomic>
#include <algorithm>
#include "Params.h"
#include "fx/TapeEngine.h"
#include "fx/Mapping.h"

namespace wpc
{
static constexpr double PI = 3.141592653589793, TWO_PI = 6.283185307179586;

struct SVF
{
    double ic1 = 0, ic2 = 0, k = 1, a1 = 0, a2 = 0, a3 = 0, lp = 0, bp = 0, sr = 48000;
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
        lp = v2; bp = v1;
        return v2;
    }
    void reset() { ic1 = ic2 = lp = bp = 0; }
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
    // cubic (Hermite) read, d = delay in samples (>= 2)
    double read (double d) const
    {
        const double r = w - 1 - d;
        const int i0 = (int) std::floor (r);
        const double f = r - i0;
        const double xm1 = b[(i0 - 1) & (DSIZE - 1)], x0 = b[i0 & (DSIZE - 1)], x1 = b[(i0 + 1) & (DSIZE - 1)], x2 = b[(i0 + 2) & (DSIZE - 1)];
        const double c1 = 0.5 * (x1 - xm1), c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2, c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
        return ((c3 * f + c2) * f + c1) * f + x0;
    }
};

// 47-tap halfband FIR, 2x -> 1x (flat to 19.7 kHz at 48 kHz out, stopband -74 dB)
static const double HB[12] = { 0.316662350216, -0.10124380128, 0.0558476697146, -0.0350925691313, 0.0229213468772, -0.0149720534942,
                               0.00956558679486, -0.00586633996177, 0.00339305781427, -0.00180075410402, 0.000844199816297, -0.000343387433617 };
struct Decim2
{
    double x[64] {}; int p = 0;
    void reset() { std::memset (x, 0, sizeof (x)); p = 0; }
    double run (double a, double b)
    {
        x[p & 63] = a; x[(p + 1) & 63] = b; p += 2;
        const int c = p - 1 - 23;
        double y = 0.5 * x[c & 63];
        for (int k = 0; k < 12; ++k) { const int o = 2 * k + 1; y += HB[k] * (x[(c - o) & 63] + x[(c + o) & 63]); }
        return y;
    }
};

// 3 taps, slow + fast LFO at 120 degrees (the slow & fast delay lines). Delay targets every 16 samples, ramped per sample.
struct Ensemble
{
    Delay d;
    OnePole lp[3];
    double L = 0, R = 0, t[3] {}, st[3] {}, sr = 48000; bool started = false;
    void prepare (double s) { sr = s; d.clear(); for (auto& p : lp) { p.z = 0; p.set (7500, sr); } for (int j = 0; j < 3; ++j) t[j] = st[j] = 0; L = R = 0; started = false; }
    void ctl (double depth, double ps, double pf, double slowAmt, double fastAmt)
    {
        const double base = 0.0055 * sr, sd = 0.0019 * sr * slowAmt * depth, fd = 0.00028 * sr * fastAmt * depth;
        for (int j = 0; j < 3; ++j)
        {
            const double o = j * 2.0943951;
            const double tg = base + sd * std::sin (ps + o) + fd * std::sin (pf + o);
            if (! started) t[j] = tg;
            st[j] = (tg - t[j]) / 16.0;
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
    double z[8] {}, fb = 0;
    void reset() { for (auto& v : z) v = 0; fb = 0; }
    double run (double x, double a, double emph)
    {
        double y = x + fb * emph;
        for (int j = 0; j < 8; ++j) { const double o = a * y + z[j]; z[j] = y - a * o; y = o; }
        fb = y;
        return y;
    }
};

struct Smooth { double v = 0, t = 0; inline double next (double a) { v += (t - v) * a; return v; } };

// wave rows: { type (0 saw, 1 square, 2 pulse), semitone offset, level }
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
    { { { 650, 1 }, { 1080, .6 }, { 2650, .35 } }, 1 },   // Chorus I: 'aah' (male choir)
    { { { 400, 1 }, { 800, .5 }, { 2600, .22 } }, 1 },    // Chorus II: 'ooh'
    { { { 420, 1 }, { 2150, .65 }, { 2950, .5 } }, 1 },   // Chorus III: 'eeh' (female choir)
    { { { 600, .5 }, { 1100, .35 }, { 2500, .2 } }, 1 }   // Free
};


// FX page: WaveTape (3-head tape echo + spring) -> WaveSky (ambient reverb), in place. Same logic as FXChain in
// Resources/ui/src/fx_dsp.js. An effect that is off fades to dry, then stops running; switched on again it starts empty.
struct FxChain
{
    wt::Engine tape; wavesky::Engine sky; wt::Params tp; wavesky::EngineParams sp;
    bool tOn = false, sOn = false, tIdle = true, sIdle = true; int tOff = 0, sOff = 0; double sr = 48000;
    void prepare (double s) { sr = s; tape.prepare (sr); sky.prepare (sr); tIdle = sIdle = true; tOff = sOff = 0; }
    void set (const float* e)
    {
        auto v = [e] (int i) { return (double) e[i]; };
        tOn = v (P_tp_on) > 0.5; sOn = v (P_sk_on) > 0.5;
        const double ms = 30 * std::pow (500.0 / 30.0, v (P_tp_rate));
        tp.inGain = 0; tp.mode = std::max (0, std::min (11, (int) std::lround (v (P_tp_mode)))) + 1; tp.type = std::max (0, std::min (2, (int) std::lround (v (P_tp_type))));
        tp.tA = ms; tp.tB = ms; tp.off = 0; tp.fb = v (P_tp_fb) * 100; tp.echo = v (P_tp_echo) * 100; tp.reverb = v (P_tp_spring) * 100; tp.mix = v (P_tp_mix) * 100;
        tp.width = v (P_tp_width) * 200; tp.bass = (v (P_tp_bass) - .5) * 24; tp.treble = (v (P_tp_treble) - .5) * 24; tp.inertia = 250;
        tp.flutter = v (P_tp_flutter) * 100; tp.noise = v (P_tp_noise) * 100;
        tp.hpf = 20; tp.eqF = 1000; tp.eqQ = 1; tp.eqG = 0; tp.lpf = 20000; tp.eqOn = false; tp.lfoShape = 0; tp.lfoHz = 0.5; tp.lfoAmt = 0; tp.nMods = 0;
        tp.bypass = ! tOn;
        wavesky::UiValues u;
        u.machine = std::max (0, std::min (7, (int) std::lround (v (P_sk_mach)))); u.lfoTarget = 0;
        u.decay = v (P_sk_decay); u.size = v (P_sk_size); u.mix = v (P_sk_mix); u.tone = v (P_sk_tone); u.lowend = v (P_sk_low); u.width = v (P_sk_width);
        u.a = v (P_sk_a); u.b = v (P_sk_b); u.predelay = v (P_sk_pre); u.diffusion = v (P_sk_diff); u.duck = 0; u.moddepth = v (P_sk_mdepth); u.modrate = v (P_sk_mrate);
        u.lfoDepth = 0; u.out = 2.0 / 3.0; u.freeze = v (P_sk_freeze) > 0.5; u.bypass = ! sOn;
        sp = wavesky::mapToEngine (u);
        if (! sIdle) sky.setParams (sp);
    }
    void process (float* L, float* R, int n)
    {
        if (tOn && tIdle) { tape.prepare (sr); tape.startByp = true; tIdle = false; }
        if (tOn) tOff = 0;
        if (! tIdle)
        {
            tape.process (L, R, L, R, n, tp, 128);
            if (! tOn && (tOff += n) > (int) (0.3 * sr)) tIdle = true;
        }
        if (sOn && sIdle) { wavesky::EngineParams p0 = sp; p0.bypass = true; sky.restart (p0); sky.setBypassState (1); sky.setParams (sp); sIdle = false; }
        if (sOn) sOff = 0;
        if (! sIdle)
        {
            sky.process (L, R, n);
            if (! sOn && (sOff += n) > (int) (0.4 * sr)) sIdle = true;
        }
    }
};

class Engine
{
public:
    static constexpr double CHO_BW[3] = { 90, 120, 170 }, CHO_TILT[3] = { 1, 1.7, 2.4 }, CHO_FG = 6.5;
    static constexpr double MASTER_GAIN = 0.8, PH_F0 = 120, PH_SPAN = 64; // phaser sweep 120 Hz .. 7.7 kHz
    float prm[NUM_PARAMS] {};
    std::atomic<float> uiPeak { 0.0f };
    std::atomic<int> uiActive { 0 };
    // VU feed: sums of squares and peaks per channel since the editor last read them (editor resets)
    std::atomic<float> uiSqL { 0.0f }, uiSqR { 0.0f }, uiPkL { 0.0f }, uiPkR { 0.0f };
    std::atomic<int> uiN { 0 };
    std::atomic<float> uiEqX { 0.5f }, uiEqY { 0.5f }, uiEqU { 0 };   // XY EQ point for the display
    std::atomic<float> uiLfoPh[6] {};   // LFO phases for the knob animation

    Engine() { for (int i = 0; i < NUM_PARAMS; ++i) prm[i] = kParams[i].def; }

    void prepare (double sampleRate)
    {
        sr = sampleRate; fx.prepare (sr); spD1 = (int) std::lround (331 * sr / 48000); spD2 = (int) std::lround (557 * sr / 48000);
        for (int i = 0; i < 12; ++i) incTop[i] = 440.0 * std::pow (2.0, (108 + i - 69) / 12.0) / (2 * sr); // phases run at 2x
        double SC[10]; for (int i = 0; i < 10; ++i) SC[i] = std::pow (2.0, -i);
        for (int i = 0; i < 160; ++i)
        {
            const int n = i - 16;
            if (n < 12 || n > 119) { NPC[i] = -1; NSC[i] = 0; continue; }
            const int pc = n % 12; NPC[i] = pc; NSC[i] = SC[(108 + pc - n) / 12];
        }
        for (int i = 0; i < 12; ++i) { P[i] = rnd01() * 256; for (int c = 0; c < 3; ++c) PC[c][i] = rnd01() * 256; }
        SVF* fs[] = { &percF, &strF, &strF2, &ensF, &ensBP, &choLP, &form[0], &form[1], &form[2] };
        for (auto* f : fs) { f->sr = sr; f->reset(); }
        decP.reset(); decS.reset(); decE.reset(); decC.reset();
        ensStr.prepare (sr); ensSlow.prepare (sr); choEns.prepare (sr);
        honk.clear(); musette.clear(); phL.reset(); phR.reset();
        honkD = 0.012 * sr; musD = 0.007 * sr; honkSt = musSt = 0; aA = aB = daA = daB = 0; tremG = 1; tremSt = 0; strHPz = 0;
        smA = 1.0 - std::exp (-1.0 / (0.012 * sr));    // 12 ms parameter smoothing
        pAttC = 1.0 - std::exp (-1.0 / (0.0015 * sr)); // 1.5 ms percussive attack
        panic();
        ctlCount = 0;
        std::copy (prm, prm + NUM_PARAMS, last);
        applyMods(); recalc(); snapSmooth();
    }

    void keyOn (int n, float vel01)
    {
        if (n < 0 || n > 127) return;
        if (vel01 <= 0) { keyOff (n); return; }
        if (dirty) { applyMods(); recalc(); }
        gate[n] = 1; held[n] = 1; eqTime = 0;
        double lv = 1;
        if (D.touch) lv = std::pow ((double) vel01, 0.3 + D.sens * 1.7) * 0.85 + 0.15;
        vel[n] = lv; patt[n] = 1; ast[n] = 1; // percussive attack ramps up from the current level
        addActive (n);
        gStage = 1; eStage = 1;
    }
    void keyOff (int n) { if (n < 0 || n > 127) return; held[n] = 0; if (! sustainPedal) gate[n] = 0; }
    void setBend (double v) { bend = v; }
    void setWheel (double v) { modWheel = v; }
    void setAftertouch (double v) { after = v; }
    void setSwell (double v) { swell.t = v; }
    void setSustain (bool on) { sustainPedal = on; if (! on) for (int j = 0; j < 128; ++j) if (! held[j]) gate[j] = 0; }
    void allNotesOff() { for (int j = 0; j < 128; ++j) { gate[j] = 0; held[j] = 0; } sustainPedal = false; }
    void panic()
    {
        allNotesOff();
        for (int q = 0; q < 128; ++q) { pe[q] = se[q] = ee[q] = ce[q] = 0; isAct[q] = 0; patt[q] = 0; ae[q] = 0; ast[q] = 0; }
        nActive = 0; gEnv = eEnv = 0; gStage = eStage = 0;
    }

    void render (float* outL, float* outR, int N)
    {
        if (std::memcmp (prm, last, sizeof (prm)) != 0) { dirty = true; std::memcpy (last, prm, sizeof (prm)); }
        if (dirty) { applyMods(); recalc(); }
        int na = 0;
        for (int a = 0; a < nActive; ++a)
        {
            const int n = active[a];
            if (gate[n] || patt[n] || pe[n] > 1e-4 || se[n] > 1e-4 || ee[n] > 1e-4 || ce[n] > 1e-4) active[na++] = n;
            else { isAct[n] = 0; pe[n] = se[n] = ee[n] = ce[n] = 0; ae[n] = 0; ast[n] = 0; }
        }
        nActive = na;
        // voice choices are never modulated, so these stay valid when the LFOs refresh D below
        const PercVoice& pr = PERC[D.pp];
        const EnsVoice& ep = ENS[D.ep];
        const double bendF = std::pow (2.0, bend * 2 / 12) * D.tune;
        const double vibD = (D.vibDepth + modWheel) * 40 / 1200;
        const double atB = std::pow (2.0, after * D.after * 2.2);
        const bool percOn = D.pOn || sPVol.v > 1e-5, strOn = D.sOn || sSVol.v > 1e-5, ensOn = D.eOn || sEVol.v > 1e-5, choirOn = D.cOn || sCVol.v > 1e-5;
        const double phInc = TWO_PI * D.phRate / sr, trInc = TWO_PI * D.trRate / sr, vibInc = TWO_PI * D.vibRate / sr;
        const double sSlowInc = TWO_PI * 0.63 / sr, sFastInc = TWO_PI * 5.9 / sr, lSlowInc = TWO_PI * 0.21 / sr, lFastInc = TWO_PI * 4.3 / sr;
        const double guitarDec = ex (0.45 / 6.9), eDec = ex (0.6 / 6.9), eAttS = 1.0 / (std::max (D.eDrvAtt, 0.003) * sr);
        const bool oct = D.dbl;
        bool eqGate = false;   // block-level, like the JS engine
        for (int a = 0; a < nActive; ++a) if (gate[active[a]]) { eqGate = true; break; }
        float pk = 0, pkL = 0, pkR = 0; double sqL = 0, sqR = 0;
        for (int i = 0; i < N; ++i)
        {
            const uint32_t cc = ctlCount++;
            if ((cc & 15) == 0)
            {
                const bool lfoOn = runLfos (16);
                if (lfoOn || lfoWas) { applyMods(); recalc(); }
                lfoWas = lfoOn;
                const double vib = std::sin (vibLfo) * vibD;
                curMod = bendF * std::pow (2.0, vib);
                for (int c = 0; c < 3; ++c)
                {
                    driftT[c] -= 16; if (driftT[c] <= 0) { driftT[c] = sr * (0.4 + rnd01() * 0.8); driftTg[c] = (rnd01() - .5) * 0.0025; }
                    drift[c] += (driftTg[c] - drift[c]) * 0.004; // slewed: never a pitch step
                    curModC[c] = curMod * D.cTune * choirDet[c] * (1 + drift[c] * (D.cDouble ? 1.8 : 1));
                }
                if (strOn) { strF.set (D.sCut * atB, 0.6); strF2.set (D.sCut * atB * 1.3, 0.55); }
                if (choirOn) choLP.set (D.cCut * atB, D.cQ);
                if (ensOn && ep.bp > 0) ensBP.set (ep.bpf, 2.2);
                ensStr.ctl (sEns.v, ensS, ensF2, 1, 1); ensSlow.ctl (1, slS, slF, 1, 0.6); choEns.ctl (0.9, choS, choF, 1.2, 0.6);
                // phaser coefficient, tremolo and modulated delays: target 16 samples ahead, ramped per sample
                const double lf = 0.5 + 0.5 * std::sin (phLfo + phInc * 16), lf2 = 0.5 + 0.5 * std::sin (phLfo + phInc * 16 + 1.5708);
                const double tA = std::tan (PI * std::min (0.45 * sr, PH_F0 * std::pow (PH_SPAN, lf)) / sr), tB = std::tan (PI * std::min (0.45 * sr, PH_F0 * std::pow (PH_SPAN, lf2)) / sr);
                daA = ((tA - 1) / (tA + 1) - aA) / 16; daB = ((tB - 1) / (tB + 1) - aB) / 16;
                tremSt = ((1 - sTrem.v * 0.45 * (1 + std::sin (trLfo + trInc * 16))) - tremG) / 16;
                honkSt = ((0.012 * sr + 0.0016 * sr * std::sin (honkL + TWO_PI * 0.37 * 16 / sr)) - honkD) / 16;
                musSt = ((0.007 * sr + 0.00045 * sr * std::sin (muL + TWO_PI * 6.2 * 16 / sr)) - musD) / 16;
                // XY EQ point: position on the path, smoothed, then bell coefficients for the next 16 samples
                eqMix += ((D.eqOn ? 1.0 : 0.0) - eqMix) * 0.08;
                if (eqMix > 1e-4)
                {
                    eqTime += 16.0 / sr; double eu = eqTime / D.eqT;
                    if (D.eqLoop && eqGate) eu = eu - std::floor (eu); else if (eu > 1) eu = 1;
                    const double es = eu * 15; const int ei = std::min (14, (int) std::floor (es)); const double ef = es - ei;
                    const double tx = D.eqX[ei] + (D.eqX[ei + 1] - D.eqX[ei]) * ef, ty = D.eqY[ei] + (D.eqY[ei + 1] - D.eqY[ei]) * ef;
                    eqX += (tx - eqX) * 0.08; eqY += (ty - eqY) * 0.08;
                    const double eA = std::pow (10.0, (eqY - 0.5) * 36 * eqMix / 40), eg = std::tan (PI * std::min (0.45 * sr, 40 * std::pow (400.0, eqX)) / sr), ek = 1 / (D.eqQ * eA);
                    eqA1 = 1 / (1 + eg * (eg + ek)); eqA2 = eg * eqA1; eqA3 = eg * eqA2; eqM1 = ek * (eA * eA - 1);
                }
                else { eqM1 = 0; eqIc[0] = eqIc[1] = eqIc[2] = eqIc[3] = 0; }
                eqOnBlk = eqMix > 1e-4;
                phLfo = std::fmod (phLfo + phInc * 16, TWO_PI); trLfo = std::fmod (trLfo + trInc * 16, TWO_PI); vibLfo = std::fmod (vibLfo + vibInc * 16, TWO_PI);
                ensS = std::fmod (ensS + sSlowInc * 16, TWO_PI); ensF2 = std::fmod (ensF2 + sFastInc * 16, TWO_PI);
                choS = std::fmod (choS + 0.8 * sSlowInc * 16, TWO_PI); choF = std::fmod (choF + 0.7 * sFastInc * 16, TWO_PI);
                slS = std::fmod (slS + lSlowInc * 16, TWO_PI); slF = std::fmod (slF + lFastInc * 16, TWO_PI);
                muL = std::fmod (muL + TWO_PI * 6.2 * 16 / sr, TWO_PI); honkL = std::fmod (honkL + TWO_PI * 0.37 * 16 / sr, TWO_PI);
            }
            // smoothed gains (section volumes, on/off switches, routing tabs)
            const double gP = sPVol.next (smA), gS = sSVol.next (smA), gE = sEVol.next (smA), gC = sCVol.next (smA);
            const double tP = sTabP.next (smA), tS = sTabS.next (smA), tE = sTabE.next (smA), mP = sModP.next (smA), mE = sModE.next (smA);
            const double nzP = sNPh.next (smA), phMix = sPhMix.next (smA), master = sMaster.next (smA) * swell.next (smA);
            sEns.next (smA); sTrem.next (smA);
            aA += daA; aB += daB; tremG += tremSt; honkD += honkSt; musD += musSt;
            // paraphonic drivers
            bool anyGate = false;
            for (int a = 0; a < nActive; ++a) if (gate[active[a]]) { anyGate = true; break; }
            if (gStage == 1) { gEnv += (1.05 - gEnv) * 0.02; if (gEnv >= 1) { gEnv = 1; gStage = 2; } } else if (gStage == 2) gEnv *= guitarDec;
            if (eStage == 1) { eEnv += eAttS; if (eEnv >= 1) { eEnv = 1; eStage = 2; } }
            else if (eStage == 2) { eEnv = 0.55 + (eEnv - 0.55) * eDec; if (! anyGate) eStage = 3; }
            else if (eStage == 3) { eEnv *= 0.9995; if (anyGate) eStage = 2; }
            if ((cc & 1) == 0) // swept filters follow their driver every 2 samples
            {
                if (percOn) percF.set (D.pCut * (1 + pr.gtr * gEnv) * atB, D.pQ);
                if (ensOn) ensF.set (D.eCut * ep.cut * (1 + ep.env * eEnv) * atB, D.eQ);
            }
            // per-key envelopes
            for (int a = 0; a < nActive; ++a)
            {
                const int n = active[a]; const bool g = gate[n] != 0;
                if (ast[n] == 1) { ae[n] += D.aAtt; if (ae[n] >= 1) { ae[n] = 1; ast[n] = 2; } }
                else if (ast[n] == 2) ae[n] = D.aSus + (ae[n] - D.aSus) * D.aDec;
                else ae[n] *= D.aRel;
                if (! g && (ast[n] == 1 || ast[n] == 2)) ast[n] = 3;
                aG[n] = D.aOn ? ae[n] : 1.0;
                const bool gs = D.aOn ? (g || ae[n] > 1e-4) : g;
                if (percOn)
                {
                    if (patt[n]) { pe[n] += (1.02 - pe[n]) * pAttC; if (pe[n] >= 1) { pe[n] = 1; patt[n] = 0; } }
                    else pe[n] *= g ? D.pDecC : D.pRelC;
                }
                else { pe[n] = 0; patt[n] = 0; }
                se[n] = gs ? se[n] + (1.25 - se[n]) * (1 - D.sAtt) : se[n] * D.sRel; if (se[n] > 1) se[n] = 1;
                ee[n] = gs ? ee[n] + (1.25 - ee[n]) * (1 - D.eAtt) : ee[n] * D.eRel; if (ee[n] > 1) ee[n] = 1;
                ce[n] = gs ? ce[n] + (1.25 - ce[n]) * (1 - D.cAtt) : ce[n] * D.cRel; if (ce[n] > 1) ce[n] = 1;
            }
            // oscillators at 2x (two sub-samples), halfband-decimated per section bus
            double oP[2], oS[2], oE[2], oC[2], sumP = 0, sumE = 0;
            for (int sub = 0; sub < 2; ++sub)
            {
                for (int pc = 0; pc < 12; ++pc)
                {
                    double x = P[pc] + incTop[pc] * curMod; if (x >= 256) x -= 256; P[pc] = x;
                    if (choirOn) for (int c = 0; c < 3; ++c) { double y = PC[c][pc] + incTop[pc] * curModC[c]; if (y >= 256) y -= 256; PC[c][pc] = y; }
                }
                double bP = 0, bS = 0, bE = 0, bC = 0;
                for (int a = 0; a < nActive; ++a)
                {
                    const int n = active[a]; const double lv = vel[n] * aG[n];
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
                        bP += s * e * lv; if (sub == 0) sumP += e * lv;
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
                        bE += s3 * ee[n] * lv; if (sub == 0) sumE += ee[n] * lv;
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
                oP[sub] = bP; oS[sub] = bS; oE[sub] = bE; oC[sub] = bC;
            }
            const double bP = decP.run (oP[0], oP[1]), bS = decS.run (oS[0], oS[1]);
            const double bE = decE.run (oE[0], oE[1]), bC = decC.run (oC[0], oC[1]);
            const double wn = rndPM(); noiseB = noiseB * 0.6 + wn * 0.4;
            // ---- section buses ----
            double sp = 0, ss = 0, sE = 0, sC = 0;
            {
                double pin = bP * 0.5; if (D.nP) pin += noiseB * sumP * 0.06;
                sp = percF.run (pin);
                honk.write (sp);
                if (pr.honk) sp = 0.6 * sp + 0.6 * honk.read (honkD);
                sp *= tremG * gP;
            }
            { const double h = bS * D.sNorm - strHPz; strHPz += h * strHPa; ss = strF2.run (strF.run (h)) * gS; }
            {
                double ein = bE * 0.19; if (D.nE) ein += noiseB * sumE * 0.09;
                double ef = ensF.run (ein);
                if (ep.bp > 0) { ensBP.run (ein); ef = ef * (1 - ep.bp) + ensBP.bp * ep.bp * 2.2; }
                musette.write (ef);
                if (ep.mus) ef = 0.65 * ef + 0.55 * musette.read (musD);
                sE = ef * gE;
            }
            {
                const double cin = bC * D.cNorm;
                double fo = 0;
                for (int fj = 0; fj < 3; ++fj) { form[fj].run (cin); fo += form[fj].bp * D.cFw[fj]; }
                sC = choLP.run (fo * CHO_FG + cin * (D.cFree ? 1.8 : 0.3)) * gC;
            }
            // ---- delay lines: always running (no stale buffer, no gating click) ----
            ensStr.run (ss, sEns.v);
            const double L = ensStr.L, R = ensStr.R;
            const double modIn = sp * mP + sE * mE;
            ensSlow.run (modIn, 1);
            const double mL = ensSlow.L - modIn * 0.25, mR = ensSlow.R - modIn * 0.25; // wet part only, added to the dry sections
            // ---- phaser, crossfaded routing ----
            const double nz = noiseB * 0.05 * nzP;
            const double inPL = sp * tP + sE * tE + L * tS + nz, inPR = sp * tP + sE * tE + R * tS + nz;
            const double dryL = sp * (1 - tP) + sE * (1 - tE) + L * (1 - tS), dryR = sp * (1 - tP) + sE * (1 - tE) + R * (1 - tS);
            const double yL = phL.run (inPL, aA, D.phEmph), yR = phR.run (inPR, aB, D.phEmph);
            const double phW = 0.5 * (phMix < 0.6 ? phMix / 0.6 : 1.0), phG = 1 + 0.6 * phW;
            const double pL = (inPL * (1 - phW) + yL * phW) * phG, pR = (inPR * (1 - phW) + yR * phW) * phG;
            // ---- vocal chorus: own path, never phased ----
            choEns.run (sC, 0.9);
            const double oL = (dryL + pL + mL + choEns.L) * master, oR = (dryR + pR + mR + choEns.R) * master;
            double hL = oL - dcxL + 0.9995 * dcL; dcxL = oL; dcL = hL;
            double hR = oR - dcxR + 0.9995 * dcR; dcxR = oR; dcR = hR;
            {
                const double spT = D.space < 0.5 ? D.space * 2 : 1 + (D.space - 0.5) * 1.2, spU = D.space > 0.5 ? (D.space - 0.5) * 0.9 : 0.0;
                spSd += (spT - spSd) * 0.002; spDc += (spU - spDc) * 0.002;
                const double spM = (hL + hR) * 0.5; double spS = (hL - hR) * 0.5;
                const double spY = spB1[(spW - spD1) & 4095] - 0.6 * spM; spB1[spW] = spM + 0.6 * spY;
                const double spZ = spB2[(spW - spD2) & 4095] - 0.6 * spY; spB2[spW] = spY + 0.6 * spZ; spW = (spW + 1) & 4095;
                spS = spS * spSd + spZ * spDc; hL = spM + spS; hR = spM - spS;
            }
            if (eqOnBlk)
            {
                double v3 = hL - eqIc[1], v1 = eqA1 * eqIc[0] + eqA2 * v3, v2 = eqIc[1] + eqA2 * eqIc[0] + eqA3 * v3; eqIc[0] = 2 * v1 - eqIc[0]; eqIc[1] = 2 * v2 - eqIc[1]; hL += eqM1 * v1;
                v3 = hR - eqIc[3]; v1 = eqA1 * eqIc[2] + eqA2 * v3; v2 = eqIc[3] + eqA2 * eqIc[2] + eqA3 * v3; eqIc[2] = 2 * v1 - eqIc[2]; eqIc[3] = 2 * v2 - eqIc[3]; hR += eqM1 * v1;
            }
            outL[i] = (float) hL; outR[i] = (float) hR;
        }
        // ---- FX page (tape echo -> reverb), then the output safety knee + meters ----
        fx.process (outL, outR, N);
        for (int i = 0; i < N; ++i)
        {
            const double hL = sat (outL[i]), hR = sat (outR[i]);
            outL[i] = (float) hL; outR[i] = (float) hR;
            const float aL = (float) std::abs (hL), aR = (float) std::abs (hR);
            if (aL > pkL) pkL = aL;
            if (aR > pkR) pkR = aR;
            if (std::max (aL, aR) > pk) pk = std::max (aL, aR);
            sqL += hL * hL; sqR += hR * hR;
        }
        if (pk > uiPeak.load (std::memory_order_relaxed)) uiPeak.store (pk, std::memory_order_relaxed);
        uiActive.store (nActive, std::memory_order_relaxed);
        uiEqX.store ((float) eqX, std::memory_order_relaxed); uiEqY.store ((float) eqY, std::memory_order_relaxed);
        uiEqU.store ((eqMix > 0.5 && eqTime < D.eqT * 1.5) ? 1.0f : 0.0f, std::memory_order_relaxed);
        uiSqL.store (uiSqL.load (std::memory_order_relaxed) + (float) sqL, std::memory_order_relaxed);
        uiSqR.store (uiSqR.load (std::memory_order_relaxed) + (float) sqR, std::memory_order_relaxed);
        if (pkL > uiPkL.load (std::memory_order_relaxed)) uiPkL.store (pkL, std::memory_order_relaxed);
        if (pkR > uiPkR.load (std::memory_order_relaxed)) uiPkR.store (pkR, std::memory_order_relaxed);
        uiN.store (uiN.load (std::memory_order_relaxed) + N, std::memory_order_relaxed);
    }

private:
    struct Derived
    {
        int pp = 0, ep = 0, cp = 0; bool pFree = false, cFree = false, pOn = false, sOn = false, eOn = false, cOn = false;
        double pDec = 1, pCut = 1000, pQ = 1, pDecC = 1, pRelC = 1;
        double sAtt = 0, sRel = 0, sCut = 1000, sNorm = 0.17; bool sFt[3] {};
        double eAtt = 0, eRel = 0, eDrvAtt = 0.01, eCut = 1000, eQ = 1;
        double cAtt = 0, cRel = 0, cCut = 1000, cQ = 1, cTune = 1, cNorm = 0.036, cFw[3] {}; bool cFt[3] {}, cDouble = false;
        double phEmph = 0, phRate = 0.2, trRate = 4.2;
        bool dbl = false, touch = true; double sens = .5, after = .4, vibRate = 5, vibDepth = 0;
        bool nP = false, nE = false; double tune = 1;
        bool aOn = false; double aAtt = 1, aDec = 0, aSus = 1, aRel = 0;
        double space = 0.5;
        bool eqOn = false, eqLoop = false; double eqT = 1, eqQ = 1, eqX[16] {}, eqY[16] {};
    } D;

    // transparent up to 0.7 (-3 dBFS), smooth knee to a 1.0 ceiling (safety only: the gain staging keeps normal peaks below it)
    static double sat (double x)
    {
        const double a = std::abs (x);
        if (a <= 0.7) return x;
        const double y = 0.7 + 0.3 * std::tanh ((a - 0.7) / 0.3);
        return x < 0 ? -y : y;
    }
    double ex (double t) const { return std::exp (-1.0 / (std::max (t, 0.0005) * sr)); }
    bool b (int i) const { return eff[i] > 0.5f; }
    double f (int i) const { return (double) eff[i]; }

    void snapSmooth() { Smooth* s[] = { &sPVol, &sSVol, &sEVol, &sCVol, &sTabP, &sTabS, &sTabE, &sModP, &sModE, &sNPh, &sPhMix, &sMaster, &sEns, &sTrem, &swell }; for (auto* x : s) x->v = x->t; }

    void recalc()
    {
        dirty = false;
        const int pp = std::min (6, std::max (0, (int) std::lround (eff[P_perc_preset])));
        const PercVoice& pr = PERC[pp]; const bool free = pp == 6;
        D.pp = pp; D.pFree = free;
        const double dk = f (P_perc_decay), bk = f (P_perc_bril), qk = f (P_perc_emph);
        D.pDec = free ? 0.1 * std::pow (2.0, dk * 6) : pr.dec * std::pow (2.0, (dk - .5) * 3);
        D.pCut = free ? 150 * std::pow (2.0, bk * 7) : pr.cut * std::pow (2.0, (bk - .5) * 4);
        D.pQ = free ? 0.5 + qk * 9 : std::max (.5, pr.q * (0.4 + 1.2 * qk));
        D.pDecC = ex (D.pDec / 6.9); D.pRelC = ex (b (P_perc_sus) ? D.pDec / 4 : 0.12 / 6.9);
        D.pOn = b (P_perc_on); sPVol.t = D.pOn ? f (P_perc_vol) : 0;
        sTrem.t = f (P_perc_trem);
        D.sAtt = ex (0.003 * std::pow (2.0, f (P_str_att) * 10) / 2.2); D.sRel = ex (0.02 * std::pow (2.0, f (P_str_rel) * 8) / 6.9);
        D.sCut = 300 * std::pow (2.0, f (P_str_bril) * 6);
        D.sOn = b (P_str_on); sSVol.t = D.sOn ? f (P_str_vol) : 0;
        D.sFt[0] = b (P_str_16); D.sFt[1] = b (P_str_8); D.sFt[2] = b (P_str_4);
        sEns.t = f (P_str_ens);
        const int nf = (int) D.sFt[0] + (int) D.sFt[1] + (int) D.sFt[2]; D.sNorm = 0.17 / std::sqrt ((double) std::max (1, nf));
        D.ep = std::min (2, std::max (0, (int) std::lround (eff[P_ens_preset])));
        const double ea = 0.003 * std::pow (2.0, f (P_ens_att) * 10);
        D.eAtt = ex (ea / 2.2); D.eRel = ex (0.02 * std::pow (2.0, f (P_ens_sus) * 8) / 6.9);
        D.eDrvAtt = ea;
        D.eCut = 200 * std::pow (2.0, f (P_ens_bril) * 6.5); D.eQ = 0.6 + f (P_ens_emph) * 8;
        D.eOn = b (P_ens_on); sEVol.t = D.eOn ? f (P_ens_vol) : 0;
        D.cp = std::min (3, std::max (0, (int) std::lround (eff[P_cho_preset]))); D.cFree = D.cp == 3;
        const ChoVoice& cv = CHO[D.cp];
        D.cAtt = ex (0.01 * std::pow (2.0, f (P_cho_att) * 8) / 2.2); D.cRel = ex (0.05 * std::pow (2.0, f (P_cho_sus) * 7) / 6.9);
        const double ck = f (P_cho_cut), rk = f (P_cho_res);
        D.cCut = 250 * std::pow (2.0, ck * 6); D.cQ = 0.55 + rk * 5.5;   // post-formant low-pass: 250 Hz .. 16 kHz, resonance up to Q 6
        D.aOn = b (P_adsr_on); D.aAtt = 1.0 / std::max (1.0, 0.002 * std::pow (2.0, f (P_adsr_att) * 11) * sr);
        D.aDec = ex (0.02 * std::pow (2.0, f (P_adsr_dec) * 8) / 4.6); D.aSus = f (P_adsr_sus); D.aRel = ex (0.02 * std::pow (2.0, f (P_adsr_rel) * 8.5) / 6.9);
        D.cOn = b (P_cho_on); sCVol.t = D.cOn ? f (P_cho_vol) : 0;
        D.cFt[0] = b (P_cho_16); D.cFt[1] = b (P_cho_8); D.cFt[2] = b (P_cho_4);
        D.cDouble = b (P_cho_double);
        const int nc = (int) D.cFt[0] + (int) D.cFt[1] + (int) D.cFt[2];
        D.cNorm = 0.036 / std::sqrt ((double) std::max (1, nc)) / (D.cDouble ? 1.35 : 1);
        D.cTune = std::pow (2.0, (f (P_cho_tune) - .5) * 100 / 1200);
        for (int j = 0; j < 3; ++j) { form[j].set (cv.f[j][0], cv.f[j][0] / CHO_BW[j]); D.cFw[j] = cv.f[j][1] * CHO_TILT[j] * CHO_BW[j] / cv.f[j][0]; }
        sPhMix.t = f (P_ph_vol); D.phEmph = f (P_ph_emph) * 0.88;
        D.phRate = 0.08 * std::pow (2.0, f (P_ph_speed) * 6) * (b (P_ph_fast) ? 3 : 1);
        fx.set (eff);
        D.space = f (P_g_space);
        D.eqOn = b (P_eq_on); D.eqT = 0.1 * std::pow (2.0, f (P_eq_time) * 6.3); D.eqQ = 0.4 * std::pow (25.0, f (P_eq_q)); D.eqLoop = b (P_eq_loop);
        for (int q = 0; q < 16; ++q) { D.eqX[q] = f (P_eq_p0x + 2 * q); D.eqY[q] = f (P_eq_p0y + 2 * q); }
        D.trRate = b (P_ph_fast) ? 6.6 : 4.2;
        sTabP.t = b (P_perc_phase) ? 1 : 0; sTabS.t = b (P_str_phase) ? 1 : 0; sTabE.t = b (P_ens_phase) ? 1 : 0;
        sModP.t = b (P_perc_mod) ? 1 : 0; sModE.t = b (P_ens_mod) ? 1 : 0;
        D.dbl = b (P_g_double);
        D.touch = b (P_g_touch); D.sens = f (P_g_sens);
        D.after = f (P_g_after);
        D.vibRate = 3 + f (P_g_vib_rate) * 5; D.vibDepth = f (P_g_vib_depth);
        D.nP = b (P_g_noise_perc); D.nE = b (P_g_noise_ens); sNPh.t = b (P_g_noise_ph) ? 1 : 0;
        D.tune = std::pow (2.0, (f (P_g_tune) - .5) * 200 / 1200);
        const double g = f (P_g_vol); sMaster.t = g * g * MASTER_GAIN * (D.dbl ? 0.75 : 1);
        strHPa = 1 - std::exp (-TWO_PI * 110 / sr);
    }

    void addActive (int n) { if (! isAct[n]) { isAct[n] = 1; active[nActive++] = n; } }

    // ---- per-panel LFOs: one knob of the panel, offset = depth * 0.5 * sin (normalised 0..1 range) ----
    struct LfoDef { int rate, depth, dest; int n; int tg[7]; };
    const LfoDef LFOS[6] = {
        { P_perc_lfo_rate, P_perc_lfo_depth, P_perc_lfo_dest, 5, { P_perc_vol, P_perc_decay, P_perc_bril, P_perc_emph, P_perc_trem, 0 } },
        { P_str_lfo_rate, P_str_lfo_depth, P_str_lfo_dest, 5, { P_str_att, P_str_rel, P_str_bril, P_str_vol, P_str_ens, 0 } },
        { P_ens_lfo_rate, P_ens_lfo_depth, P_ens_lfo_dest, 5, { P_ens_att, P_ens_sus, P_ens_bril, P_ens_emph, P_ens_vol, 0 } },
        { P_cho_lfo_rate, P_cho_lfo_depth, P_cho_lfo_dest, 6, { P_cho_att, P_cho_sus, P_cho_cut, P_cho_res, P_cho_tune, P_cho_vol } },
        { P_ph_lfo_rate, P_ph_lfo_depth, P_ph_lfo_dest, 3, { P_ph_speed, P_ph_vol, P_ph_emph, 0, 0, 0 } },
        { P_g_lfo_rate, P_g_lfo_depth, P_g_lfo_dest, 7, { P_g_sens, P_g_after, P_g_vib_rate, P_g_vib_depth, P_g_tune, P_g_vol, P_g_space } } };
    bool runLfos (int n)
    {
        bool any = false;
        for (int q = 0; q < 6; ++q)
        {
            const LfoDef& L = LFOS[q];
            lfoPh[q] = std::fmod (lfoPh[q] + TWO_PI * 0.05 * std::pow (2.0, (double) prm[L.rate] * 8.64) * n / sr, TWO_PI);
            uiLfoPh[q].store ((float) lfoPh[q], std::memory_order_relaxed);
            const int d = (int) std::lround (prm[L.dest]);
            lfoTarget[q] = -1;
            if (d > 0 && d <= L.n && prm[L.depth] > 0.0f)
            {
                lfoTarget[q] = L.tg[d - 1];
                lfoVal[q] = (float) (prm[L.depth] * 0.5 * std::sin (lfoPh[q]));
                any = true;
            }
        }
        return any;
    }
    void applyMods()
    {
        std::memcpy (eff, prm, sizeof (eff));
        for (int q = 0; q < 6; ++q)
            if (lfoTarget[q] >= 0) eff[lfoTarget[q]] = std::min (1.0f, std::max (0.0f, prm[lfoTarget[q]] + lfoVal[q]));
    }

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
    { double t, dt; if (! ph (arr, n, m, t, dt)) return 0; return 2 * t - 1 - blep (t, dt); }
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
    float last[NUM_PARAMS] {}, eff[NUM_PARAMS] {};
    bool dirty = true, lfoWas = false;
    double lfoPh[6] {}; int lfoTarget[6] { -1, -1, -1, -1, -1, -1 }; float lfoVal[6] {};
    uint32_t ctlCount = 0, rs = 0x12345u, seed = 22222u;
    uint8_t gate[128] {}, held[128] {}, isAct[128] {}, patt[128] {};
    double vel[128] {}, pe[128] {}, se[128] {}, ee[128] {}, ce[128] {}, ae[128] {}, aG[128] {}; uint8_t ast[128] {}; // global ADSR per key
    int active[128] {}; int nActive = 0;
    bool sustainPedal = false;
    double bend = 0, modWheel = 0, after = 0;
    double P[12] {}, PC[3][12] {}, incTop[12] {}, NSC[160] {};
    int NPC[160] {};
    const double choirDet[3] = { std::pow (2.0, -10 / 1200.0), 1.0, std::pow (2.0, 9 / 1200.0) };
    double curMod = 1, curModC[3] { 1, 1, 1 };
    SVF percF, strF, strF2, ensF, ensBP, choLP, form[3];
    double strHPz = 0, strHPa = 0.014;
    Decim2 decP, decS, decE, decC;
    Ensemble ensStr, ensSlow, choEns;
    Delay honk, musette;
    Phaser phL, phR;
    FxChain fx;
    bool eqOnBlk = false; double eqTime = 1e9, eqX = 0.5, eqY = 0.5, eqMix = 0, eqIc[4] {}, eqA1 = 0, eqA2 = 0, eqA3 = 0, eqM1 = 0;
    Smooth sPVol, sSVol, sEVol, sCVol, sTabP, sTabS, sTabE, sModP, sModE, sNPh, sPhMix, sMaster, sEns, sTrem, swell { 1, 1 };
    double smA = 0.002, pAttC = 0.014;
    double dcL = 0, dcR = 0, dcxL = 0, dcxR = 0;
    // spatial width: M/S + a mono-compatible decorrelated side (two allpasses on the mid)
    double spB1[4096] {}, spB2[4096] {}, spSd = 1, spDc = 0; int spW = 0, spD1 = 331, spD2 = 557;
    double gEnv = 0, eEnv = 0; int gStage = 0, eStage = 0;
    double phLfo = 0, trLfo = 0, vibLfo = 0, ensS = 0, ensF2 = 0, slS = 0, slF = 0, muL = 0, honkL = 0, choS = 1, choF = 0; // own choir-ensemble phases
    double drift[3] {}, driftTg[3] {}, driftT[3] {};
    double noiseB = 0;
    double aA = 0, aB = 0, daA = 0, daB = 0, tremG = 1, tremSt = 0, honkD = 576, musD = 336, honkSt = 0, musSt = 0;
};
} // namespace wpc
