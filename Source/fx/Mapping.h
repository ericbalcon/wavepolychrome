// UI knob values (normalised 0..1) -> engine parameters. Must stay identical to engineParams()
// and geometry() in Resources/ui/index.html.
#pragma once
#if defined(__clang__) || defined(__GNUC__)
 #pragma GCC diagnostic push
 #pragma GCC diagnostic ignored "-Wsign-conversion"
 #pragma GCC diagnostic ignored "-Wshadow"
#endif
#include "WaveSkyEngine.h"

namespace wavesky {

enum Machine { ROOM, HALL, PLATE, HALO, NEBULA, BLOSSOM, TIDE, ECHOES, GEOMETRY, NUM_MACHINES };
enum LfoTarget { LFO_OFF, LFO_TONE, LFO_MIX, LFO_DECAY, LFO_A, NUM_LFO_TARGETS };

struct MachineDef { const char* id; double smin, smax, inl, modMax; };
static constexpr MachineDef MACHINES[NUM_MACHINES] = {
    {"ROOM", .12, .5, .5, .4}, {"HALL", .45, 1.3, .55, .8}, {"PLATE", .22, .65, .8, .5},
    {"HALO", .5, 1.4, .6, 1.0}, {"NEBULA", .9, 2.4, .8, 2.0}, {"BLOSSOM", .5, 1.5, .6, 1.0},
    {"TIDE", .45, 1.3, .6, .9}, {"ECHOES", .4, 1.2, .55, .7}, {"GEOMETRY", .15, .9, .5, .35}};

struct Interval { double r1, r2; };
static constexpr Interval INTERVALS[7] = {{0.5, 0}, {0.7492, 0}, {1.3348, 0}, {1.4983, 0}, {2, 0}, {2, 2.9966}, {2, 4}};

inline double clamp01 (double v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
inline double lerp (double a, double b, double t) { return a + (b - a) * t; }
inline double decayFromN (double n) { return 0.2 * std::pow (300.0, n); }
inline double predelayMsFromN (double n) { return 500.0 * n * n; }
inline double outDbFromN (double n) { return -24.0 + 36.0 * n; }
inline double lfoHzFromN (double n) { return 0.02 * std::pow (250.0, n); }

// All UI values, normalised as the knobs store them
struct UiValues {
    int machine = 1, lfoTarget = 0;
    double decay = 0, size = .5, mix = .4, tone = .6, lowend = .5, width = .5, a = .4, b = 0;
    double predelay = 0, diffusion = .7, duck = 0, moddepth = .45, modrate = .45, lfoRate = .5, lfoDepth = 0, out = 2.0 / 3.0;
    double gx = .5, gy = .7; bool freeze = false, bypass = false;
};

// value after the motion LFO (lfo in -1..1)
inline UiValues applyLfo (UiValues u, double lfo) {
    const double off = u.lfoDepth * 0.5 * lfo;
    switch (u.lfoTarget) {
        case LFO_TONE: u.tone = clamp01 (u.tone + off); break;
        case LFO_MIX: u.mix = clamp01 (u.mix + off); break;
        case LFO_DECAY: u.decay = clamp01 (u.decay + off); break;
        case LFO_A: u.a = clamp01 (u.a + off); break;
        default: break;
    }
    return u;
}

inline EngineParams mapToEngine (const UiValues& v) {
    const auto& m = MACHINES[std::max (0, std::min ((int) NUM_MACHINES - 1, v.machine))];
    EngineParams e;
    e.delayScale = lerp (m.smin, m.smax, v.size);
    e.decay = decayFromN (v.decay);
    e.predelay = predelayMsFromN (v.predelay) / 1000.0;
    e.diffusion = v.diffusion;
    e.inlineDiff = m.inl * (0.4 + 0.6 * v.diffusion);
    e.mix = v.mix;
    e.highRatio = 0.08 + 0.92 * std::pow (v.tone, 1.3);
    e.hiCut = 1200.0 * std::pow (15.0, v.tone);
    e.lowRatio = 0.5 * std::pow (4.0, v.lowend);
    e.lowCut = v.lowend < 0.5 ? 20 + (0.5 - v.lowend) * 2 * 400 : 20;
    e.modDepth = m.modMax * std::pow (v.moddepth, 1.3);
    e.modRate = 0.05 * std::pow (60.0, v.modrate);
    e.width = v.width;
    e.erScale = lerp (0.4, 1.2, v.size);
    const double A = v.a, B = v.b;
    switch (v.machine) {
        case ROOM: case HALL: e.er = A; e.shimmer = B * 0.85; break;
        case PLATE: e.inlineDiff = 0.4 + 0.6 * A; e.shimmer = B * 0.85; break;
        case HALO: { e.shimmer = A; const int idx = std::min (6, (int) std::floor (B * 7)); e.shimRatio1 = INTERVALS[idx].r1;
                     if (INTERVALS[idx].r2 > 0) { e.shimRatio2 = INTERVALS[idx].r2; e.shimMix2 = 1; } break; }
        case NEBULA: e.bloom = A * 0.85; e.bloomTime = 0.4 + 0.5 * A; e.modDepth *= 1 + 2 * B; e.modRate *= 1 + B; e.diffusion = std::min (1.0, e.diffusion + 0.15); break;
        case BLOSSOM: e.bloom = A; e.bloomTime = B; break;
        case TIDE: e.swellOn = true; e.swellTime = 0.05 * std::pow (80.0, A); e.swellDry = B; break;
        case ECHOES: e.echoLevel = 0.85; e.echoTime = 0.04 * std::pow (30.0, A); e.echoFb = B * 0.95; break;
        case GEOMETRY: e.er = 1; e.erMode = 1; break;
        default: break;
    }
    e.duck = v.duck; e.freeze = v.freeze; e.bypass = v.bypass;
    e.outGain = std::pow (10.0, outDbFromN (v.out) / 20.0);
    return e;
}

// ---- GEOMETRY: image-source early reflections (same maths as the HTML) ----
struct Shape { double w, l; };
static constexpr Shape SHAPES[4] = {{1, 1}, {1, 1.6}, {1, 3.2}, {2.6, 1}};

inline ERTaps computeGeometry (const UiValues& v) {
    struct Cand { double delay, g, pan; };
    std::array<Cand, 320> c; int nc = 0;
    const auto& shp = SHAPES[std::min (3, (int) std::floor (v.a * 4))];
    const double base = 3 + 24 * std::pow (v.size, 1.2);
    const double W = base * std::sqrt (shp.w / shp.l), Lr = base * std::sqrt (shp.l / shp.w), H = std::min (W, Lr) * 0.55 + 2.2;
    const double r = 0.35 + 0.6 * v.b;
    const double sx = W * 0.5, sy = Lr * 0.12, sz = 1.5;
    const double lx = W * std::max (0.04, std::min (0.96, v.gx)), ly = Lr * std::max (0.04, std::min (0.96, v.gy)), lz = 1.5;
    const double fx = sx - lx, fy = sy - ly; double fn = std::hypot (fx, fy); if (fn <= 0) fn = 1;
    const double ux = fx / fn, uy = fy / fn;
    double d0 = std::hypot (sx - lx, sy - ly); if (d0 <= 0) d0 = 0.3;
    for (int mx = -2; mx <= 2; ++mx) for (int kx = 0; kx < 2; ++kx) {
        const double ix = kx == 0 ? 2 * mx * W + sx : 2 * mx * W - sx; const int ox = kx == 0 ? std::abs (2 * mx) : std::abs (2 * mx - 1);
        for (int my = -2; my <= 2; ++my) for (int ky = 0; ky < 2; ++ky) {
            const double iy = ky == 0 ? 2 * my * Lr + sy : 2 * my * Lr - sy; const int oy = ky == 0 ? std::abs (2 * my) : std::abs (2 * my - 1);
            const double zs[3] = {sz, -sz, 2 * H - sz}; const int oz[3] = {0, 1, 1};
            for (int kz = 0; kz < 3; ++kz) {
                const int order = ox + oy + oz[kz]; if (order == 0 || order > 4) continue;
                const double dx = ix - lx, dy = iy - ly, dz = zs[kz] - lz;
                const double d = std::sqrt (dx * dx + dy * dy + dz * dz);
                const double delay = (d - d0) / 343.0; if (delay <= 0 || delay > 0.6) continue;
                const double g = std::pow (r, order) * d0 / d;
                double hd = std::hypot (dx, dy); if (hd <= 0) hd = 1;
                const double pan = std::max (-1.0, std::min (1.0, (ux * dy - uy * dx) / hd));
                if (nc < (int) c.size()) c[(size_t) nc++] = {delay, g, pan};
            }
        }
    }
    const int nTop = std::min (MAX_ER, nc);
    std::partial_sort (c.begin(), c.begin() + nTop, c.begin() + nc, [] (const Cand& x, const Cand& y) { return x.g > y.g; });
    double e2 = 0; for (int k = 0; k < nTop; ++k) e2 += c[(size_t) k].g * c[(size_t) k].g;
    const double norm = (0.55 + 0.45 * r) / std::sqrt (e2 > 0 ? e2 : 1);
    ERTaps t; t.n = nTop;
    for (int k = 0; k < nTop; ++k) {
        const auto& q = c[(size_t) k]; const double G = q.g * norm;
        t.gl[(size_t) k] = G * std::sqrt ((1 - q.pan) / 2); t.gr[(size_t) k] = G * std::sqrt ((1 + q.pan) / 2);
        t.dl[(size_t) k] = q.delay + std::max (0.0, q.pan) * 0.00065; t.dr[(size_t) k] = q.delay + std::max (0.0, -q.pan) * 0.00065;
    }
    return t;
}

} // namespace wavesky

#if defined(__clang__) || defined(__GNUC__)
 #pragma GCC diagnostic pop
#endif
