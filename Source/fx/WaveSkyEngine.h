// WaveSky reverb engine — native port of the validated HTML/AudioWorklet engine.
// 16-line FDN (Hadamard), input diffusion, modulated delays + inline allpass, two-band decay,
// early reflections (fixed pattern or GEOMETRY image-source taps), in-loop shimmer (2 voices),
// bloom cascade, auto-swell, tape echoes, freeze, ducking, wet EQ and stereo width.
// No allocation or locking in process(): all buffers are sized in prepare().
#pragma once
#if defined(__clang__) || defined(__GNUC__)
 #pragma GCC diagnostic push
 #pragma GCC diagnostic ignored "-Wsign-conversion"
 #pragma GCC diagnostic ignored "-Wshadow"
#endif
#include <vector>
#include <array>
#include <cmath>
#include <cstdint>
#include <algorithm>

namespace wavesky {

static constexpr int N = 16;
static constexpr double PI = 3.14159265358979323846;
static constexpr double BASE_MS[N] = {29.7, 37.1, 41.1, 43.7, 53.0, 59.9, 67.7, 73.3, 79.3, 83.9, 89.3, 97.1, 101.9, 107.3, 113.9, 127.1};
static constexpr double AP_MS[N] = {1.13, 1.71, 2.33, 1.31, 2.93, 1.97, 3.11, 2.13, 1.53, 2.71, 3.37, 1.23, 2.51, 1.83, 3.71, 2.23};
static constexpr int SGN_L[N] = {1, -1, 1, 1, -1, 1, -1, -1, 1, 1, -1, 1, -1, 1, 1, -1};
static constexpr int SGN_R[N] = {1, 1, -1, 1, 1, -1, -1, 1, -1, 1, 1, -1, 1, -1, 1, -1};
static constexpr int IN_SGN[N] = {1, 1, -1, 1, -1, -1, 1, -1, 1, -1, 1, 1, -1, 1, -1, 1};
static constexpr double DIFF_MS_L[4] = {4.77, 3.59, 12.73, 9.30};
static constexpr double DIFF_MS_R[4] = {4.93, 3.71, 13.27, 8.87};
static constexpr double BLOOM_MS[4] = {61, 97, 149, 211};
static constexpr double ER_L[8] = {4.3, 7.9, 11.7, 16.1, 21.3, 27.9, 35.3, 44.1};
static constexpr double ER_R[8] = {5.1, 9.3, 13.1, 18.7, 23.9, 31.1, 39.7, 48.3};
static constexpr int MAX_ER = 32;

inline int pow2 (int n) { int p = 1; while (p < n) p <<= 1; return p; }

struct Ring {
    std::vector<float> b; int mask = 0; int w = 0;
    void init (int size) { const int s = pow2 (std::max (4, size)); b.assign ((size_t) s, 0.0f); mask = s - 1; w = 0; }
    void clear() { std::fill (b.begin(), b.end(), 0.0f); }
};

struct Allpass {
    Ring r;
    void init (int size) { r.init (size); }
    inline double run (double x, int d, double g) {
        const double rd = r.b[(size_t) ((r.w - d) & r.mask)];
        const double v = x + g * rd;
        r.b[(size_t) r.w] = (float) v; r.w = (r.w + 1) & r.mask;
        return rd - g * v;
    }
    // fractional delay (linear interpolation) so the delay can glide without clicks
    inline double runFrac (double x, double d, double g) {
        const double rd = readLinRing (d);
        const double v = x + g * rd;
        r.b[(size_t) r.w] = (float) v; r.w = (r.w + 1) & r.mask;
        return rd - g * v;
    }
    inline double readLinRing (double d) const {
        const double pos = (double) r.w - d; const double fl = std::floor (pos); const int i = (int) fl; const double f = pos - fl;
        const double a = r.b[(size_t) (i & r.mask)], b = r.b[(size_t) ((i + 1) & r.mask)];
        return a + (b - a) * f;
    }
};

inline double readLin (const std::vector<float>& buf, int mask, int w, double d) {
    const double pos = (double) w - d; const double fl = std::floor (pos); const int i = (int) fl; const double f = pos - fl;
    const double a = buf[(size_t) (i & mask)], b = buf[(size_t) ((i + 1) & mask)];
    return a + (b - a) * f;
}
inline double readHermite (const std::vector<float>& buf, int mask, int w, double d) {
    const double pos = (double) w - d; const double fl = std::floor (pos); const int i = (int) fl; const double f = pos - fl;
    const double xm = buf[(size_t) ((i - 1) & mask)], x0 = buf[(size_t) (i & mask)], x1 = buf[(size_t) ((i + 1) & mask)], x2 = buf[(size_t) ((i + 2) & mask)];
    const double c1 = 0.5 * (x1 - xm), c2 = xm - 2.5 * x0 + 2.0 * x1 - 0.5 * x2, c3 = 0.5 * (x2 - xm) + 1.5 * (x0 - x1);
    return ((c3 * f + c2) * f + c1) * f + x0;
}

struct Biquad {
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    void set (bool lowpass, double f, double q, double fs) {
        const double w = 2.0 * PI * std::min (f, fs * 0.45) / fs, c = std::cos (w), s = std::sin (w), al = s / (2.0 * q), a0 = 1.0 + al;
        if (lowpass) { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
        b0 /= a0; b1 /= a0; b2 /= a0; a1 = (-2 * c) / a0; a2 = (1 - al) / a0;
    }
};
struct BiquadState {
    double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    inline double run (const Biquad& q, double x) { const double y = q.b0 * x + q.b1 * x1 + q.b2 * x2 - q.a1 * y1 - q.a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; }
    void reset() { x1 = x2 = y1 = y2 = 0; }
};

struct Shifter {
    double p = 0; int G = 3600;
    inline double run (const std::vector<float>& buf, int mask, int w, double ratio) {
        double pp = p - (ratio - 1.0) / G;
        if (pp < 0) pp += 1; else if (pp >= 1) pp -= 1;
        p = pp;
        const double p2 = pp + 0.5 >= 1 ? pp - 0.5 : pp + 0.5;
        const double s1 = std::sin (PI * pp), s2 = std::sin (PI * p2);
        return readLin (buf, mask, w, pp * G + 2) * s1 * s1 + readLin (buf, mask, w, p2 * G + 2) * s2 * s2;
    }
};

// Engine-level parameters (already mapped from the UI knobs)
struct EngineParams {
    double delayScale = 1, decay = 4, predelay = 0.02, diffusion = 0.6, inlineDiff = 0.5, mix = 0.4;
    double highRatio = 0.5, lowRatio = 1, hiCut = 9000, lowCut = 40, modDepth = 0.6, modRate = 0.6, width = 0.5;
    double er = 0, erScale = 1, shimmer = 0, shimRatio1 = 2, shimRatio2 = 2, shimMix2 = 0;
    double bloom = 0, bloomTime = 0.5; bool swellOn = false; double swellTime = 0.8, swellDry = 0;
    double echoLevel = 0, echoTime = 0.35, echoFb = 0.4; int erMode = 0; double duck = 0;
    bool freeze = false, bypass = false; double outGain = 1;
};

struct ERTaps { int n = 0; std::array<double, MAX_ER> dl{}, dr{}, gl{}, gr{}; };

class Engine {
public:
    void prepare (double sampleRate) {
        fs = sampleRate;
        L = pow2 ((int) std::ceil (fs * (0.1271 * 2.6 + 0.012)) + 8); mask = L - 1; w = 0;
        for (auto& b : lines) b.assign ((size_t) L, 0.0f);
        for (int i = 0; i < N; ++i) {
            len[i] = BASE_MS[i] * fs / 1000.0;
            ap[i].init ((int) std::ceil (fs * 0.005));
            apD[i] = (int) std::lround (AP_MS[i] * fs / 1000.0);
            lpLow[i] = damp[i] = 0;
        }
        uint32_t seed = 12345u;
        rndState = seed;
        for (int i = 0; i < N; ++i) { mA[i] = rnd() * 2 - 1; mB[i] = rnd() * 2 - 1; mPh[i] = rnd(); mRate[i] = 0.6 + 0.8 * rnd(); mDepthJ[i] = 0.6 + 0.8 * rnd(); }
        for (int k = 0; k < 4; ++k) {
            dL[k].init ((int) std::ceil (fs * DIFF_MS_L[k] / 1000 * 2.7)); dR[k].init ((int) std::ceil (fs * DIFF_MS_R[k] / 1000 * 2.7));
            bL[k].init ((int) std::ceil (fs * BLOOM_MS[k] / 1000 * 2.05)); bR[k].init ((int) std::ceil (fs * BLOOM_MS[k] / 1000 * 2.05 * 1.08));
        }
        pdL.init ((int) std::ceil (fs * 1.4)); pdR.init ((int) std::ceil (fs * 1.4)); pdCur = 0.02 * fs;
        sh.init ((int) std::ceil (fs * 0.2));
        sh1.G = sh2.G = (int) std::lround (fs * 0.075); sh1.p = 0; sh2.p = 0.27;
        eL.init ((int) std::ceil (fs * 2.6)); eR.init ((int) std::ceil (fs * 2.6)); eTime = 0.35 * fs; wow = 0;
        envF = envS = envDuck = 0; armed = true; swellG = 1;
        for (auto& f : wetF) f.reset();
        hp.set (false, 40, 0.707, fs); lp.set (true, 9000, 0.707, fs);
        inited = false; erInit = false; rampInit = false; clearState();
    }

    void clearState() {
        for (auto& b : lines) std::fill (b.begin(), b.end(), 0.0f);
        for (auto& a : ap) a.r.clear();
        for (int k = 0; k < 4; ++k) { dL[k].r.clear(); dR[k].r.clear(); bL[k].r.clear(); bR[k].r.clear(); }
        pdL.clear(); pdR.clear(); sh.clear(); eL.clear(); eR.clear();
        for (int i = 0; i < N; ++i) { lpLow[i] = damp[i] = 0; }
        shimFb = shHp = shLp = 0; bloomLp[0] = bloomLp[1] = 0; eLp[0] = eLp[1] = 0;
        for (auto& f : wetF) f.reset();
    }

    void setParams (const EngineParams& np) {
        p = np;
        if (! inited) {
            inited = true;
            sMix = p.mix; sOut = p.outGain; sWidth = p.width; sEr = p.er; sShim = p.shimmer; sBloom = p.bloom; sEcho = p.echoLevel; sDuck = p.duck;
            pdCur = std::min (0.5, p.predelay) * fs;
            for (int i = 0; i < N; ++i) len[i] = BASE_MS[i] * p.delayScale * fs / 1000.0;
        }
    }

    void setERTaps (const ERTaps& t) {
        for (int k = 0; k < MAX_ER; ++k) {
            const bool on = k < t.n;
            if (on) { tDL[k] = t.dl[k] * fs; tDR[k] = t.dr[k] * fs; }
            tGL[k] = on ? t.gl[k] : 0; tGR[k] = on ? t.gr[k] : 0;
        }
        if (! erInit) { erInit = true; cDL = tDL; cDR = tDR; cGL = tGL; cGR = tGR; }
    }

    float wetPeak = 0;
    // Restart as a fresh instance with the given parameters (used for preset changes: no glide, empty tail)
    void restart (const EngineParams& np) { clearState(); inited = false; erInit = false; rampInit = false; peak = 0; wetPeak = 0; envF = envS = envDuck = 0; swellG = 1; armed = true; setParams (np); }
    const EngineParams& params() const { return p; }
    void setBypassState (double b) { sBypass = b; }   // WavePolyChrome FX page: start bypassed, fade in

    // In-place stereo processing. Processes in sub-blocks of 128 for parameter smoothing.
    void process (float* outL, float* outR, int numSamples) {
        int pos = 0;
        while (pos < numSamples) {
            const int n = std::min (128, numSamples - pos);
            processBlock (outL + pos, outR + pos, n);
            pos += n;
        }
    }

private:
    double fs = 48000; int L = 0, mask = 0, w = 0;
    std::array<std::vector<float>, N> lines;
    std::array<double, N> lenInc{};
    double cDiffL[4] = {0,0,0,0}, cDiffR[4] = {0,0,0,0}, cBloomL[4] = {0,0,0,0}, cBloomR[4] = {0,0,0,0};
    double cMod = 0, cErScale = 1, cDiffG = 0, cInlG = 0, cBG = 0.5; bool rampInit = false;
    std::array<double, N> len{}, lpLow{}, damp{}, gMid{}, gLow{}, aD{}, mA{}, mB{}, mPh{}, mRate{}, mDepthJ{}, outv{}, vec{};
    std::array<Allpass, N> ap; std::array<int, N> apD{};
    std::array<Allpass, 4> dL, dR, bL, bR;
    Ring pdL, pdR; double pdCur = 0;
    Ring sh; Shifter sh1, sh2; double shHp = 0, shLp = 0, shimFb = 0;
    Ring eL, eR; double eLp[2] = {0, 0}, eTime = 0, wow = 0;
    double bloomLp[2] = {0, 0};
    double envF = 0, envS = 0, envDuck = 0, swellG = 1; bool armed = true;
    std::array<BiquadState, 4> wetF; Biquad hp, lp;
    std::array<double, MAX_ER> tDL{}, tDR{}, tGL{}, tGR{}, cDL{}, cDR{}, cGL{}, cGR{};
    bool erInit = false, inited = false;
    EngineParams p;
    double sMix = 0.4, sOut = 1, sWidth = 0.5, sFreeze = 0, sEr = 0, sShim = 0, sBloom = 0, sEcho = 0, sBypass = 0, sDuck = 0;
    uint32_t rndState = 12345u;
    double peak = 0;

    inline double rnd() { rndState = rndState * 1664525u + 1013904223u; return rndState / 4294967296.0; }

    void updateBlock (int n) {
        hp.set (false, std::max (15.0, p.lowCut), 0.707, fs);
        lp.set (true, std::max (500.0, p.hiCut), 0.707, fs);
        const double k = 0.04;
        for (int i = 0; i < N; ++i) {
            const double tgt = BASE_MS[i] * p.delayScale * fs / 1000.0;
            const double lenNext = len[i] + (tgt - len[i]) * k;
            lenInc[i] = (lenNext - len[i]) / (double) n;
            const double lenS = (lenNext + apD[i] + p.modDepth * fs / 1000.0 * mDepthJ[i] + 2) / fs;
            const double dec = std::max (0.05, p.decay);
            const double gm = std::pow (10.0, -3.0 * lenS / dec);
            const double gl = std::pow (10.0, -3.0 * lenS / (dec * p.lowRatio));
            const double gh = std::pow (10.0, -3.0 * lenS / (dec * p.highRatio));
            const double fz = sFreeze;
            gMid[i] = gm + (1 - gm) * fz;
            gLow[i] = gl + (1 - gl) * fz;
            const double r = std::min (1.0, gh / gm);
            aD[i] = ((1 - r) / (1 + r)) * (1 - fz);
        }
    }

    void processBlock (float* oL, float* oR, int n) {
        const double sm = 0.15;
        sMix += (p.mix - sMix) * sm; sOut += (p.outGain - sOut) * sm; sWidth += (p.width - sWidth) * sm;
        sFreeze += ((p.freeze ? 1.0 : 0.0) - sFreeze) * 0.05; sEr += (p.er - sEr) * sm; sShim += (p.shimmer - sShim) * sm;
        sBloom += (p.bloom - sBloom) * sm; sEcho += (p.echoLevel - sEcho) * sm; sBypass += ((p.bypass ? 1.0 : 0.0) - sBypass) * 0.2; sDuck += (p.duck - sDuck) * sm;
        updateBlock (n);
        if (p.erMode == 1) {
            const double a = 0.12;
            for (int k = 0; k < MAX_ER; ++k) { cDL[k] += (tDL[k] - cDL[k]) * a; cDR[k] += (tDR[k] - cDR[k]) * a; cGL[k] += (tGL[k] - cGL[k]) * a; cGR[k] += (tGR[k] - cGR[k]) * a; }
        }
        const double aLow = std::exp (-2 * PI * 250 / fs);
        const double invN = 1.0 / (double) n, rk = 0.12;
        auto rampTo = [&] (double& cur, double tgt) { if (! rampInit) { cur = tgt; return 0.0; } return (tgt - cur) * rk * invN; };
        const double modInc_ = rampTo (cMod, p.modDepth * fs / 1000.0);
        const double modInc = p.modRate / fs;
        const double diffGInc = rampTo (cDiffG, std::min (0.78, p.diffusion * 0.78));
        const double inlGInc = rampTo (cInlG, std::min (0.7, p.inlineDiff * 0.7));
        const double dScaleIn = std::min (1.6, std::max (0.5, std::sqrt (p.delayScale)));
        double dDLi[4], dDRi[4], bDLi[4], bDRi[4];
        const double bTime = 0.35 + 1.65 * p.bloomTime;
        for (int k = 0; k < 4; ++k) {
            dDLi[k] = rampTo (cDiffL[k], DIFF_MS_L[k] * dScaleIn * fs / 1000); dDRi[k] = rampTo (cDiffR[k], DIFF_MS_R[k] * dScaleIn * fs / 1000);
            bDLi[k] = rampTo (cBloomL[k], BLOOM_MS[k] * bTime * fs / 1000); bDRi[k] = rampTo (cBloomR[k], BLOOM_MS[k] * bTime * 1.08 * fs / 1000);
        }
        const double bGInc = rampTo (cBG, 0.5 + 0.25 * sBloom);
        const double pdTarget = std::min (0.5, p.predelay) * fs;
        const double erScaleInc = rampTo (cErScale, p.erScale);
        rampInit = true;
        const double erGain = sEr * 0.55;
        const bool echoOn = sEcho > 0.001;
        const double eTgt = std::min (2.4, std::max (0.03, p.echoTime)) * fs;
        const bool shimOn = sShim > 0.001;
        const double fzIn = 1 - sFreeze;
        const double swellK = 1.0 / (std::max (0.03, p.swellTime) * fs);
        const double aF = std::exp (-1 / (0.001 * fs)), rF = std::exp (-1 / (0.03 * fs));
        const double aS = std::exp (-1 / (0.04 * fs)), rS = std::exp (-1 / (0.4 * fs));
        const double aDk = std::exp (-1 / (0.01 * fs)), rDk = std::exp (-1 / (0.3 * fs));
        const double mixW = std::min (1.0, 2 * sMix), mixD = std::min (1.0, 2 * (1 - sMix));
        const double wGain = 0.35;
        const double sW = sWidth * 2;
        const double ah = std::exp (-2 * PI * 300 / fs), al7 = std::exp (-2 * PI * 7000 / fs), ca = std::exp (-2 * PI * 3500 / fs);
        const int pm = pdL.mask;
        double pk = peak * 0.9;

        for (int t = 0; t < n; ++t) {
            cMod += modInc_; cDiffG += diffGInc; cInlG += inlGInc; cBG += bGInc; cErScale += erScaleInc;
            for (int k = 0; k < 4; ++k) { cDiffL[k] += dDLi[k]; cDiffR[k] += dDRi[k]; cBloomL[k] += bDLi[k]; cBloomR[k] += bDRi[k]; }
            for (int i = 0; i < N; ++i) len[i] += lenInc[i];
            const double modSamp = cMod, diffG = cDiffG, inlG = cInlG, bG = cBG;
            double xl = oL[t], xr = oR[t];
            const double dryl = xl, dryr = xr;
            const double ax = std::max (std::abs (xl), std::abs (xr));
            envF = ax > envF ? aF * envF + (1 - aF) * ax : rF * envF + (1 - rF) * ax;
            const double prevS = envS;
            envS = envF > envS ? aS * envS + (1 - aS) * envF : rS * envS + (1 - rS) * envF;
            envDuck = ax > envDuck ? aDk * envDuck + (1 - aDk) * ax : rDk * envDuck + (1 - rDk) * ax;
            double swellIn = 1, swellDryG = 1;
            if (p.swellOn) {
                if (armed && envF > 0.004 && envF > prevS * 2.2) { swellG = 0; armed = false; }
                if (! armed && envF < envS * 1.15) armed = true;
                swellG = std::min (1.0, swellG + swellK);
                const double g = swellG * swellG * (3 - 2 * swellG);
                swellIn = g; swellDryG = 1 - p.swellDry + p.swellDry * g;
            }
            xl *= swellIn; xr *= swellIn;
            // tape echoes
            double echoL = 0, echoR = 0;
            if (echoOn) {
                eTime += (eTgt - eTime) * 0.00005;
                wow += 0.00002;
                const double wf = 1 + 0.0025 * std::sin (wow * 6.28 * 0.6 * 48000 / fs) + 0.0008 * std::sin (wow * 6.28 * 7.3 * 48000 / fs);
                const double T = eTime * wf;
                const double h1L = readLin (eL.b, eL.mask, eL.w, T), h1R = readLin (eR.b, eR.mask, eR.w, T * 1.01);
                const double h2L = readLin (eL.b, eL.mask, eL.w, T * 1.5), h2R = readLin (eR.b, eR.mask, eR.w, T * 1.5 * 0.99);
                eLp[0] = ca * eLp[0] + (1 - ca) * h1R;
                eLp[1] = ca * eLp[1] + (1 - ca) * h1L;
                const double fb = std::min (0.97, p.echoFb);
                eL.b[(size_t) eL.w] = (float) (xl + std::tanh (eLp[0] * fb * 1.1) / 1.1);
                eR.b[(size_t) eR.w] = (float) (xr + std::tanh (eLp[1] * fb * 1.1) / 1.1);
                eL.w = (eL.w + 1) & eL.mask; eR.w = eL.w;
                echoL = (h1L + 0.55 * h2L) * sEcho; echoR = (h1R + 0.55 * h2R) * sEcho;
            }
            // predelay
            pdCur += (pdTarget - pdCur) * 0.0005;
            pdL.b[(size_t) pdL.w] = (float) (xl + echoL); pdR.b[(size_t) pdL.w] = (float) (xr + echoR);
            const int pw = pdL.w;
            const double pl = readLin (pdL.b, pm, pw, pdCur), pr = readLin (pdR.b, pm, pw, pdCur);
            // early reflections
            double erl = 0, err = 0;
            if (p.erMode == 1 && erGain > 0.0005) {
                for (int k = 0; k < MAX_ER; ++k) {
                    if (cGL[k] > 1e-5) erl += cGL[k] * readLin (pdL.b, pm, pw, pdCur + cDL[k]);
                    if (cGR[k] > 1e-5) err += cGR[k] * readLin (pdR.b, pm, pw, pdCur + cDR[k]);
                }
                erl *= erGain * 1.6; err *= erGain * 1.6;
            } else if (erGain > 0.0005) {
                double g = 1;
                for (int k = 0; k < 8; ++k) {
                    erl += g * readLin (pdL.b, pm, pw, pdCur + ER_L[k] * cErScale * fs / 1000) * ((k & 1) ? -1 : 1);
                    err += g * readLin (pdR.b, pm, pw, pdCur + ER_R[k] * cErScale * fs / 1000) * ((k & 1) ? 1 : -1);
                    g *= 0.8;
                }
                erl *= erGain; err *= erGain;
            }
            pdL.w = (pdL.w + 1) & pm; pdR.w = pdL.w;
            // injection
            double jl = (pl + erl * 0.6) * fzIn + shimFb, jr = (pr + err * 0.6) * fzIn + shimFb;
            jl += (t & 1) ? 1e-15 : -1e-15;
            for (int k = 0; k < 4; ++k) { jl = dL[k].runFrac (jl, cDiffL[k], diffG); jr = dR[k].runFrac (jr, cDiffR[k], diffG); }
            if (sBloom > 0.001) {
                double bl = jl, br = jr;
                for (int k = 0; k < 4; ++k) { bl = bL[k].runFrac (bl, cBloomL[k], bG); br = bR[k].runFrac (br, cBloomR[k], bG); }
                const double ba = 0.6;
                bloomLp[0] = ba * bloomLp[0] + (1 - ba) * bl; bloomLp[1] = ba * bloomLp[1] + (1 - ba) * br;
                const double b = sBloom;
                jl = jl * (1 - b) + bloomLp[0] * b * 1.05; jr = jr * (1 - b) + bloomLp[1] * b * 1.05;
            }
            // FDN read
            double yl = 0, yr = 0;
            for (int i = 0; i < N; ++i) {
                double ph = mPh[i] + modInc * mRate[i];
                if (ph >= 1) { ph -= 1; mA[i] = mB[i]; mB[i] = rnd() * 2 - 1; }
                mPh[i] = ph;
                const double sm2 = ph * ph * (3 - 2 * ph);
                const double m = mA[i] + (mB[i] - mA[i]) * sm2;
                const double d = len[i] + (1 + m) * modSamp * mDepthJ[i] + 2;
                double v = readHermite (lines[(size_t) i], mask, w, d);
                v = ap[i].run (v, apD[i], inlG);
                lpLow[i] = aLow * lpLow[i] + (1 - aLow) * v;
                v = gMid[i] * v + (gLow[i] - gMid[i]) * lpLow[i];
                damp[i] = (1 - aD[i]) * v + aD[i] * damp[i];
                v = damp[i];
                outv[i] = v;
                yl += v * SGN_L[i]; yr += v * SGN_R[i];
            }
            vec = outv;
            for (int h = 1; h < N; h <<= 1)
                for (int i = 0; i < N; i += h << 1)
                    for (int j = i; j < i + h; ++j) { const double a = vec[j], b = vec[j + h]; vec[j] = a + b; vec[j + h] = a - b; }
            for (int i = 0; i < N; ++i) {
                double v = vec[i] * 0.25 + ((i & 1) ? jr : jl) * IN_SGN[i] * 0.5;
                const double av = std::abs (v);
                if (av > 1.2) v = (v < 0 ? -1 : 1) * (1.2 + std::tanh (av - 1.2) * 0.8);
                lines[(size_t) i][(size_t) w] = (float) v;
            }
            w = (w + 1) & mask;
            yl *= 0.25; yr *= 0.25;
            // shimmer
            if (shimOn) {
                const double mono = (yl + yr) * 0.5;
                shHp = ah * shHp + (1 - ah) * mono;
                sh.b[(size_t) sh.w] = (float) (mono - shHp);
                const double v1 = sh1.run (sh.b, sh.mask, sh.w, p.shimRatio1);
                double v = v1;
                if (p.shimMix2 > 0.001) { const double v2 = sh2.run (sh.b, sh.mask, sh.w, p.shimRatio2); v = v1 * (1 - p.shimMix2 * 0.5) + v2 * p.shimMix2 * 0.7; }
                sh.w = (sh.w + 1) & sh.mask;
                shLp = al7 * shLp + (1 - al7) * v;
                shimFb = shLp * sShim * 0.9 * fzIn;
            } else shimFb = 0;
            // wet bus
            double wl = (yl + erl) * wGain + echoL * 0.45, wr = (yr + err) * wGain + echoR * 0.45;
            wl = wetF[0].run (hp, wl); wr = wetF[1].run (hp, wr);
            wl = wetF[2].run (lp, wl); wr = wetF[3].run (lp, wr);
            const double mid = (wl + wr) * 0.5, side = (wl - wr) * 0.5 * sW;
            wl = mid + side; wr = mid - side;
            const double dk = 1.0 / (1.0 + sDuck * 25 * envDuck);
            double ol = dryl * swellDryG * mixD + wl * mixW * dk;
            double orr = dryr * swellDryG * mixD + wr * mixW * dk;
            ol = ol * (1 - sBypass) + dryl * sBypass; orr = orr * (1 - sBypass) + dryr * sBypass;
            ol *= sOut; orr *= sOut;
            if (ol > 0.95 || ol < -0.95) ol = std::tanh (ol);
            if (orr > 0.95 || orr < -0.95) orr = std::tanh (orr);
            if (! std::isfinite (ol) || ! std::isfinite (orr)) { ol = orr = 0; clearState(); }
            oL[t] = (float) ol; oR[t] = (float) orr;
            const double a2 = std::max (std::abs (wl), std::abs (wr)); if (a2 > pk) pk = a2;
        }
        peak = pk; wetPeak = (float) pk;
    }
};

} // namespace wavesky

#if defined(__clang__) || defined(__GNUC__)
 #pragma GCC diagnostic pop
#endif
