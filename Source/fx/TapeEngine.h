// Copy of ericbalcon/WaveTape Source/TapeEngine.h (WavePolyChrome FX page; one change: startByp).
// WaveTape engine — three-head tape echo + spring reverb. Pure C++17, no JUCE, 64-bit maths.
// Line-for-line port of ui/tape-dsp.js (the browser AudioWorklet): tests/parity.sh compares both.
//
// Tape: the record head writes at a fixed rate; the tape position P(t) is the running integral of the
//   tape speed (motor inertia + wow & flutter). Each playback head sits at a fixed distance on the tape,
//   so its delay is found by solving P(t - T) = P(t) - d (Newton, tracked sample to sample). Speed changes
//   therefore repitch what is already on the tape. Reads use an 8-tap Kaiser-windowed sinc.
//   Record path saturation is tanh with first-order antiderivative anti-aliasing.
// Spring reverb: three springs, each a feedback delay loop holding a cascade of stretched all-pass filters.
#pragma once
#include <cmath>
#include <cstdint>
#include <vector>
#include <algorithm>

namespace wt
{
constexpr double kPi = 3.14159265358979323846, kTwoPi = 2.0 * kPi, kLn10_20 = 2.302585092994046 / 20.0;
constexpr int NT = 8, NPH = 128;

inline double besselI0 (double x)
{
    double s = 1, t = 1;
    for (int k = 1; k < 40; ++k) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; if (t < 1e-13 * s) break; }
    return s;
}
inline double lncosh (double x) { const double a = x < 0 ? -x : x; return a - 0.6931471805599453 + std::log1p (std::exp (-2 * a)); }

inline const double* sincTable()
{
    static std::vector<double> h = []
    {
        std::vector<double> t ((size_t) ((NPH + 1) * NT));
        const double beta = 6.0, i0b = besselI0 (beta);
        for (int p = 0; p <= NPH; ++p)
        {
            const double f = (double) p / NPH; double sum = 0;
            for (int k = 0; k < NT; ++k)
            {
                const double x = (k - 3) - f, u = x / 4;
                const double w = std::abs (u) < 1 ? besselI0 (beta * std::sqrt (1 - u * u)) / i0b : 0;
                const double s = std::abs (x) < 1e-12 ? 1 : std::sin (kPi * x) / (kPi * x);
                t[(size_t) (p * NT + k)] = s * w; sum += s * w;
            }
            for (int k = 0; k < NT; ++k) t[(size_t) (p * NT + k)] /= sum;
        }
        return t;
    }();
    return h.data();
}

struct BQ   // RBJ biquad, transposed direct form II, two channels of state
{
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, z1[2] = { 0, 0 }, z2[2] = { 0, 0 };
    inline double run (double x, int ch) { const double y = b0 * x + z1[ch]; z1[ch] = b1 * x - a1 * y + z2[ch]; z2[ch] = b2 * x - a2 * y; return y; }
    void flush() { for (int c = 0; c < 2; ++c) { if (std::abs (z1[c]) < 1e-25) z1[c] = 0; if (std::abs (z2[c]) < 1e-25) z2[c] = 0; } }
    void clear() { z1[0] = z1[1] = z2[0] = z2[1] = 0; }
    void set (double B0, double B1, double B2, double A0, double A1, double A2) { b0 = B0 / A0; b1 = B1 / A0; b2 = B2 / A0; a1 = A1 / A0; a2 = A2 / A0; }
    void flat() { b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0; }
    void lp (double f, double q, double sr) { const double w = kTwoPi * std::min (f, sr * 0.47) / sr, c = std::cos (w), al = std::sin (w) / (2 * q); set ((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al); }
    void hp (double f, double q, double sr) { const double w = kTwoPi * std::min (f, sr * 0.47) / sr, c = std::cos (w), al = std::sin (w) / (2 * q); set ((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al); }
    void peak (double f, double q, double db, double sr) { const double A = std::exp (db * kLn10_20 / 2), w = kTwoPi * std::min (f, sr * 0.47) / sr, c = std::cos (w), al = std::sin (w) / (2 * q); set (1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A); }
    void loShelf (double f, double db, double sr)
    {
        const double A = std::exp (db * kLn10_20 / 2), w = kTwoPi * f / sr, c = std::cos (w), k = 2 * std::sqrt (A) * std::sin (w) * 0.7071067811865476;
        set (A * ((A + 1) - (A - 1) * c + k), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - k), (A + 1) + (A - 1) * c + k, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - k);
    }
    void hiShelf (double f, double db, double sr)
    {
        const double A = std::exp (db * kLn10_20 / 2), w = kTwoPi * std::min (f, sr * 0.45) / sr, c = std::cos (w), k = 2 * std::sqrt (A) * std::sin (w) * 0.7071067811865476;
        set (A * ((A + 1) + (A - 1) * c + k), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - k), (A + 1) - (A - 1) * c + k, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - k);
    }
};

struct Sat  // tanh with first-order antiderivative anti-aliasing
{
    double x1 = 0, F1 = 0;
    inline double run (double x)
    {
        const double F = lncosh (x), d = x - x1;
        const double y = (d > 1e-5 || d < -1e-5) ? (F - F1) / d : std::tanh (0.5 * (x + x1));
        x1 = x; F1 = F; return y;
    }
};

inline uint32_t lcg (uint32_t& s) { s = s * 1664525u + 1013904223u; return s; }

struct Tape
{
    double sr = 48000, D1 = 4800;
    int mask = 0; double maxT = 0;
    std::vector<double> buf, pos;
    int wi = 0; double P = 0, v = 1;
    double T[3] = { 0, 0, 0 }, hg[3] = { 0, 0, 0 }, hgT[3] = { 0, 0, 0 };
    double kH = 0, phW = 0, phF = 0, phG = 0, nz = 0, drift = 0, kN = 0, kD = 0, nScale = 1;
    uint32_t seed = 1;
    BQ lp, hp; Sat sat;

    void prepare (double sampleRate, uint32_t sd)
    {
        sr = sampleRate; D1 = 0.1 * sr;                    // head 1 sits 0.1 s of tape away at nominal speed (v = 1)
        int size = 1024; while (size < 1.8 * sr + 64) size <<= 1;
        mask = size - 1; maxT = size - 16;
        buf.assign ((size_t) size, 0.0); pos.assign ((size_t) size, 0.0);
        wi = 0; P = 0; v = 1;
        for (int k = 0; k < size; ++k) pos[(size_t) ((-k) & mask)] = -k;
        for (int k = 0; k < 3; ++k) { T[k] = (k + 1) * D1; hg[k] = 0; hgT[k] = 0; }
        kH = 1 - std::exp (-1 / (0.012 * sr));
        seed = sd;
        phW = (sd % 7) * 0.9; phF = (sd % 5) * 1.3; phG = (sd % 3) * 2.1;
        nz = 0; drift = 0;
        kN = 1 - std::exp (-kTwoPi * 35 / sr); kD = 1 - std::exp (-kTwoPi * 0.3 / sr);
        nScale = std::sqrt (sr / 48000);
        lp = BQ(); hp = BQ(); hp.hp (65, 0.707, sr); sat = Sat();
    }
    inline double rnd() { return lcg (seed) / 2147483648.0 - 1; }

    // advance the tape by one sample and return what the active playback heads read
    inline double play (double vT, double kV, double fl, double nAmp)
    {
        static const double* const SINC = sincTable();
        v += (vT - v) * kV;
        double vv = v;
        if (fl > 0)
        {
            const double r = rnd();
            nz += (r - nz) * kN; drift += (rnd() - drift) * kD;
            phW += kTwoPi * (0.55 + 60 * nScale * drift) / sr; if (phW > kTwoPi) phW -= kTwoPi;
            phF += kTwoPi * 9.3 / sr; if (phF > kTwoPi) phF -= kTwoPi;
            phG += kTwoPi * 23.7 / sr; if (phG > kTwoPi) phG -= kTwoPi;
            vv *= 1 + fl * (0.0030 * std::sin (phW) + 0.0010 * std::sin (phF) + 0.0004 * std::sin (phG) + 0.016 * nScale * nz);
        }
        wi = (wi + 1) & mask;
        P += vv; pos[(size_t) wi] = P;
        double out = 0;
        const double* pp = pos.data(); const double* bb = buf.data();
        for (int k = 0; k < 3; ++k)
        {
            const double target = P - (k + 1) * D1;
            double t = T[k];
            for (int it = 0; it < 2; ++it)
            {
                const double r = wi - t, fl0 = std::floor (r), fr = r - fl0; const int i0 = (int) fl0;
                const double p0 = pp[i0 & mask], sl = pp[(i0 + 1) & mask] - p0;
                t += ((p0 + fr * sl) - target) / (sl > 1e-4 ? sl : 1e-4);
                if (t < 8) t = 8; else if (t > maxT) t = maxT;
            }
            T[k] = t;
            const double g = hg[k] += (hgT[k] - hg[k]) * kH;
            if (g < 1e-6 && hgT[k] < 0.5) continue;
            const double r = wi - t, fl0 = std::floor (r), ph = (r - fl0) * NPH; const int i0 = (int) fl0;
            const int pi = (int) ph; const double pf = ph - pi; const int o = pi * NT, b = i0 - 3;
            double acc = 0;
            for (int j = 0; j < NT; ++j) { const double c0 = SINC[o + j]; acc += bb[(b + j) & mask] * (c0 + pf * (SINC[o + NT + j] - c0)); }
            out += g * acc;
        }
        if (nAmp > 0) out += nAmp * rnd();
        return hp.run (lp.run (out, 0), 0);
    }
    inline void write (double x)
    {
        const double y = 0.7 * sat.run (x * 1.4285714285714286);    // tape ceiling about -3 dBFS
        buf[(size_t) wi] = (y < 1e-20 && y > -1e-20) ? 0 : y;
    }
};

struct Spring
{
    int K = 1, M = 50, api = 0, dmask = 0, dw = 0, mc = 0, mEvery = 1;
    double a = 0.62, fc = 4000, L = 0, g = 0, lpz = 0, lpk = 0, mt = 0, ms = 0, mk = 0, depth = 0;
    uint32_t seed = 1;
    std::vector<double> ap, dl;

    void prepare (double sr, double Td, double sign, uint32_t sd)
    {
        K = std::max (1, (int) std::floor (sr / 8400 + 0.5)); M = 50; a = 0.62;
        fc = sr / (2 * K);
        ap.assign ((size_t) (M * K), 0.0); api = 0;
        L = Td * sr - M * K * (1 - a) / (1 + a);
        int size = 256; while (size < L + 64) size <<= 1;
        dl.assign ((size_t) size, 0.0); dmask = size - 1; dw = 0;
        g = sign * std::pow (10.0, -3 * Td / 2.4);          // about 2.4 s RT60 before damping
        lpz = 0; lpk = 1 - std::exp (-kTwoPi * 3300 / sr);
        seed = sd; mt = 0; ms = 0; mc = 0; mEvery = (int) std::floor (0.21 * sr + 0.5);
        mk = 1 - std::exp (-1 / (0.12 * sr)); depth = 3 * sr / 48000;
    }
    inline double run (double x)
    {
        if (--mc <= 0) { mc = mEvery; mt = lcg (seed) / 2147483648.0 - 1; }
        ms += (mt - ms) * mk;
        const double r = dw - (L + depth * ms), fl0 = std::floor (r), fr = r - fl0; const int i0 = (int) fl0;
        const double d0 = dl[(size_t) (i0 & dmask)], fb = d0 + fr * (dl[(size_t) ((i0 + 1) & dmask)] - d0);
        lpz += (fb - lpz) * lpk;
        double vv = x + g * lpz + 1e-18;
        double* p = ap.data(); const int n = M * K;
        for (int idx = api; idx < n; idx += K) { const double d = p[idx], w = vv - a * d; p[idx] = w; vv = a * w + d; }
        if (++api == K) api = 0;
        dl[(size_t) dw] = vv; dw = (dw + 1) & dmask;
        return vv;
    }
};

enum ModKey { kTA = 0, kTB, kFb, kEcho, kReverb, kBass, kTreble, kWidth, kMix, kEqF, kFlutter, kNumModKeys };
struct Mod { int key = 0; double n = 0, min = 0, max = 1; bool log = false; };

struct Params
{
    double inGain = 0; int mode = 5; double tA = 180, tB = 180, off = 0, fb = 45, echo = 70, reverb = 45, mix = 35;
    int type = 0; double width = 100, bass = 0, treble = 0, inertia = 250, flutter = 25, noise = 10;
    double hpf = 20, eqF = 1000, eqQ = 1, eqG = 0, lpf = 20000; bool eqOn = true;
    int lfoShape = 0; double lfoHz = 0.5, lfoAmt = 0; int nMods = 0; Mod mods[2];
    bool bypass = false;
    double lfoPhaseSync = -1;       // >= 0: LFO phase at the start of the block (host-locked)
};

struct MeterFrame { float vu, inPk, echoPk, revPk, outPk, lfo, tA, tB, dPA, dPB, recA[8], recB[8]; };
struct MeterSink { virtual ~MeterSink() = default; virtual void pushMeter (const MeterFrame&) = 0; };

class Engine
{
public:
    void prepare (double sampleRate)
    {
        sr = sampleRate;
        kS = 1 - std::exp (-1 / (0.015 * sr));
        A.prepare (sr, 1234567u); B.prepare (sr, 7654321u);
        eqHP = BQ(); eqPk = BQ(); eqLP = BQ(); bass = BQ(); treb = BQ();
        s0.prepare (sr, 0.0437, 1, 11u); s1.prepare (sr, 0.0563, -1, 23u); s2.prepare (sr, 0.0689, 1, 37u);
        rSat = Sat(); rHP = BQ(); rHP.hp (140, 0.707, sr);
        const double fcR = std::min (s0.fc * 0.9, sr * 0.45);
        rLP1 = BQ(); rLP1.lp (fcR, 0.5412, sr); rLP2 = BQ(); rLP2.lp (fcR, 1.3066, sr);
        lfoPh = 0; lfoVal = 0; lfoSH = 0; lfoSeed = 99991u; started = false;
        mN = 0; mEvery = (int) std::floor (sr / 50 + 0.5); sub = std::max (1, mEvery / 8); mEvery = sub * 8;
        mSq = mIn = mEcho = mRev = mOut = 0; P0A = P0B = 0;
        for (int i = 0; i < 8; ++i) recA[i] = recB[i] = 0;
    }

    bool startByp = false;   // WavePolyChrome: start from the bypassed state (fade in when the FX page switches it on)
    void setMeterSink (MeterSink* s) { sink = s; }
    double getSampleRate() const { return sr; }
    float getLfoValue() const { return (float) lfoVal; }

    // in-place safe: every input sample is read before the matching output sample is written
    void process (const float* iL, const float* iR, float* oL, float* oR, int numSamples, const Params& p, int maxChunk = 128)
    {
        if (p.lfoPhaseSync >= 0)
        {
            if (p.lfoPhaseSync + 0.5 < lfoPh) lfoSH = lcg (lfoSeed) / 2147483648.0 - 1;
            lfoPh = p.lfoPhaseSync;
        }
        int done = 0;
        while (done < numSamples)
        {
            const int n = std::min (maxChunk, numSamples - done);
            derive (p, n);
            run (iL + done, iR + done, oL + done, oR + done, n);
            done += n;
        }
    }

private:
    void derive (const Params& p, int n)
    {
        static const int MODES[12][4] = { {1,0,0,0},{0,1,0,0},{0,0,1,0},{0,1,1,0},{1,0,0,1},{0,1,0,1},{0,0,1,1},{1,1,0,1},{0,1,1,1},{1,0,1,1},{1,1,1,1},{0,0,0,1} };
        lfoPh += n * std::max (0.001, p.lfoHz) / sr;
        if (lfoPh >= 1) { lfoPh -= std::floor (lfoPh); lfoSH = lcg (lfoSeed) / 2147483648.0 - 1; }
        const double ph = lfoPh; double l;
        switch (p.lfoShape)
        {
            case 0:  l = std::sin (kTwoPi * ph); break;
            case 1:  l = ph < 0.25 ? 4 * ph : ph < 0.75 ? 2 - 4 * ph : 4 * ph - 4; break;
            case 2:  l = 2 * ph - 1; break;
            case 3:  l = 1 - 2 * ph; break;
            case 4:  l = ph < 0.5 ? 1 : -1; break;
            default: l = lfoSH;
        }
        lfoVal = l;
        double q[kNumModKeys];
        q[kTA] = p.tA; q[kTB] = p.tB; q[kFb] = p.fb; q[kEcho] = p.echo; q[kReverb] = p.reverb; q[kBass] = p.bass; q[kTreble] = p.treble;
        q[kWidth] = p.width; q[kMix] = p.mix; q[kEqF] = p.eqF; q[kFlutter] = p.flutter;
        if (p.lfoAmt > 0)
            for (int i = 0; i < p.nMods; ++i)
            {
                const Mod& m = p.mods[i]; double x = m.n + l * p.lfoAmt * 0.5; x = x < 0 ? 0 : x > 1 ? 1 : x;
                q[m.key] = m.log ? m.min * std::pow (m.max / m.min, x) : m.min + x * (m.max - m.min);
            }
        const int* md = MODES[std::min (11, std::max (0, p.mode - 1))];
        const int nh = md[0] + md[1] + md[2];
        for (int k = 0; k < 3; ++k) { A.hgT[k] = md[k]; B.hgT[k] = md[k]; }
        tIn = std::exp (p.inGain * kLn10_20);
        const double nn = std::max (1, nh);
        tFb = 1.3 * (q[kFb] / 100) / std::pow (nn, 0.8);    // several heads sum partly in phase: keep the runaway point close
        tEcho = 1.6 * (q[kEcho] / 100) * (q[kEcho] / 100) / std::sqrt (nn);
        tRev = md[3] ? 1.6 * (q[kReverb] / 100) * (q[kReverb] / 100) : 0;
        const double a = std::min (1.0, std::max (0.0, q[kMix] / 100)) * kPi / 2;
        tDry = std::cos (a); tWet = std::sin (a);
        tWid = q[kWidth] / 100; tByp = p.bypass ? 1 : 0; tEq = p.eqOn ? 1 : 0;
        type = p.type;
        vTA = 100 / std::min (500.0, std::max (30.0, q[kTA]));
        vTB = 100 / std::min (500.0, std::max (30.0, q[kTB] * (1 + p.off / 100)));
        kV = 1 - std::exp (-1 / (sr * std::max (0.005, p.inertia / 1000)));
        fl = 3 * std::pow (std::max (0.0, q[kFlutter]) / 100, 1.6);
        nAmp = 0.02 * (p.noise / 100) * (p.noise / 100);
        const double top = std::min (10000.0, sr * 0.45);
        A.lp.lp (std::min (top, std::max (1800.0, 4800 * std::pow (A.v, 0.4))), 0.62, sr);
        B.lp.lp (std::min (top, std::max (1800.0, 4800 * std::pow (B.v, 0.4))), 0.62, sr);
        if (p.hpf > 20.5) eqHP.hp (p.hpf, 0.707, sr); else eqHP.flat();
        eqPk.peak (q[kEqF], p.eqQ, p.eqG, sr);
        if (p.lpf < 19900) eqLP.lp (p.lpf, 0.707, sr); else eqLP.flat();
        bass.loShelf (160, q[kBass], sr); treb.hiShelf (3200, q[kTreble], sr);
        if (! started)                 // first block: no fade-in of the controls, tape already at speed
        {
            started = true;
            sIn = tIn; sFb = tFb; sEcho = tEcho; sRev = tRev; sDry = tDry; sWet = tWet; sWid = tWid; sByp = startByp ? 1 : tByp; sEq = tEq;
            Tape* tp[2] = { &A, &B }; const double vs[2] = { vTA, vTB };
            for (int t = 0; t < 2; ++t)
            {
                Tape& x = *tp[t]; const double vv = vs[t]; x.v = vv;
                for (int k = 0; k <= x.mask; ++k) x.pos[(size_t) ((-k) & x.mask)] = -k * vv;
                for (int k = 0; k < 3; ++k) { x.T[k] = (k + 1) * x.D1 / vv; x.hg[k] = x.hgT[k]; }
            }
        }
    }

    void run (const float* iL, const float* iR, float* oL, float* oR, int n)
    {
        for (int i = 0; i < n; ++i)
        {
            sIn += (tIn - sIn) * kS; sFb += (tFb - sFb) * kS; sEcho += (tEcho - sEcho) * kS;
            sRev += (tRev - sRev) * kS; sDry += (tDry - sDry) * kS; sWet += (tWet - sWet) * kS;
            sWid += (tWid - sWid) * kS; sByp += (tByp - sByp) * kS; sEq += (tEq - sEq) * kS;
            const double rawL = iL[i], rawR = iR[i];
            double xL = rawL * sIn, xR = rawR * sIn;
            const double qL = eqLP.run (eqPk.run (eqHP.run (xL, 0), 0), 0), qR = eqLP.run (eqPk.run (eqHP.run (xR, 1), 1), 1);
            xL += (qL - xL) * sEq; xR += (qR - xR) * sEq;

            // ---- tape echo ----
            double aIn, bIn;
            if (type == 2)      { aIn = (xL + xR) * 0.5; bIn = (xL - xR) * 0.5; }
            else if (type == 1) { aIn = (xL + xR) * 0.5; bIn = 0; }
            else                { aIn = xL; bIn = xR; }
            const double pA = A.play (vTA, kV, fl, nAmp), pB = B.play (vTB, kV, fl, nAmp);
            const double g = sFb;
            double rA, rB;
            if (type == 1) { rA = aIn + g * pB; rB = g * pA; } else { rA = aIn + g * pA; rB = bIn + g * pB; }
            A.write (rA); B.write (rB);
            double eL, eR;
            if (type == 2) { eL = pA + pB; eR = pA - pB; } else { eL = pA; eR = pB; }
            eL = treb.run (bass.run (eL, 0), 0) * sEcho; eR = treb.run (bass.run (eR, 1), 1) * sEcho;

            // ---- spring reverb ----
            const double rin = rHP.run (rSat.run ((xL + xR) * 0.5), 0) * 0.5;
            const double y0 = s0.run (rin), y1 = s1.run (rin), y2 = s2.run (rin);
            const double rL = rLP2.run (rLP1.run (y0 + 0.55 * y1 - 0.15 * y2, 0), 0) * sRev;
            const double rR = rLP2.run (rLP1.run (y2 + 0.55 * y1 - 0.15 * y0, 1), 1) * sRev;

            // ---- mix ----
            double wL = eL + rL, wR = eR + rR;
            const double mid = (wL + wR) * 0.5, side = (wL - wR) * 0.5 * sWid;
            wL = mid + side; wR = mid - side;
            const double byp = sByp;
            const double yL = (rawL * sDry + wL * sWet) * (1 - byp) + rawL * byp;
            const double yR = (rawR * sDry + wR * sWet) * (1 - byp) + rawR * byp;
            oL[i] = (float) yL; oR[i] = (float) yR;

            // ---- meters ----
            double a = std::abs (xL); if (a > mIn) mIn = a; a = std::abs (xR); if (a > mIn) mIn = a;
            mSq += (xL * xL + xR * xR) * 0.5;
            a = std::abs (eL); if (a > mEcho) mEcho = a; a = std::abs (eR); if (a > mEcho) mEcho = a;
            a = std::abs (rL); if (a > mRev) mRev = a; a = std::abs (rR); if (a > mRev) mRev = a;
            a = std::abs (yL); if (a > mOut) mOut = a; a = std::abs (yR); if (a > mOut) mOut = a;
            const int si = mN / sub;
            a = std::abs (A.buf[(size_t) A.wi]); if (a > recA[si]) recA[si] = (float) a;
            a = std::abs (B.buf[(size_t) B.wi]); if (a > recB[si]) recB[si] = (float) a;
            if (++mN >= mEvery)
            {
                if (sink != nullptr)
                {
                    MeterFrame f;
                    f.vu = (float) std::sqrt (mSq / mN); f.inPk = (float) mIn; f.echoPk = (float) mEcho; f.revPk = (float) mRev; f.outPk = (float) mOut;
                    f.lfo = (float) lfoVal; f.tA = (float) A.T[0]; f.tB = (float) B.T[0]; f.dPA = (float) (A.P - P0A); f.dPB = (float) (B.P - P0B);
                    for (int k = 0; k < 8; ++k) { f.recA[k] = recA[k]; f.recB[k] = recB[k]; }
                    sink->pushMeter (f);
                }
                mN = 0; mSq = mIn = mEcho = mRev = mOut = 0;
                for (int k = 0; k < 8; ++k) recA[k] = recB[k] = 0;
                P0A = A.P; P0B = B.P;
            }
        }
        A.lp.flush(); A.hp.flush(); B.lp.flush(); B.hp.flush();
        eqHP.flush(); eqPk.flush(); eqLP.flush(); bass.flush(); treb.flush(); rHP.flush(); rLP1.flush(); rLP2.flush();
    }

    double sr = 48000, kS = 0;
    double sIn = 1, sFb = 0, sEcho = 0, sRev = 0, sDry = 1, sWet = 0, sWid = 1, sByp = 0, sEq = 1;
    double tIn = 1, tFb = 0, tEcho = 0, tRev = 0, tDry = 1, tWet = 0, tWid = 1, tByp = 0, tEq = 1;
    double vTA = 1, vTB = 1, kV = 1, fl = 0, nAmp = 0;
    int type = 0; bool started = false;
    Tape A, B;
    BQ eqHP, eqPk, eqLP, bass, treb, rHP, rLP1, rLP2;
    Spring s0, s1, s2; Sat rSat;
    double lfoPh = 0, lfoVal = 0, lfoSH = 0; uint32_t lfoSeed = 99991u;
    int mN = 0, mEvery = 960, sub = 120;
    double mSq = 0, mIn = 0, mEcho = 0, mRev = 0, mOut = 0, P0A = 0, P0B = 0;
    float recA[8] = {}, recB[8] = {};
    MeterSink* sink = nullptr;
};
} // namespace wt
