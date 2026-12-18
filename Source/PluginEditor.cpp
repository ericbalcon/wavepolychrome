#include "PluginEditor.h"
#include "BinaryData.h"

using namespace wpc;

static juce::File logFile() { return WavePolyChromeProcessor::dataFolder().getChildFile ("ui-errors.txt"); }

WavePolyChromeEditor::WavePolyChromeEditor (WavePolyChromeProcessor& p) : AudioProcessorEditor (&p), proc (p)
{
    using Opt = juce::WebBrowserComponent::Options;
    auto opts = Opt{}
        .withBackend (Opt::Backend::webview2)
        .withWinWebView2Options (Opt::WinWebView2{}
            .withUserDataFolder (juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("WavePolyChrome_WebView2"))
            .withBackgroundColour (juce::Colour (0xff120d0a)))
        .withNativeIntegrationEnabled()
        .withResourceProvider ([this] (const juce::String& url) { return getResource (url); })
        .withEventListener ("ui", [this] (const juce::var& v) { handleUi (v); });

    web = std::make_unique<juce::WebBrowserComponent> (opts);
    addAndMakeVisible (*web);
    lastSent.assign ((size_t) NUM_PARAMS, -100000.0f);

    // the size chosen in the SIZE menu (saved with the project), else the largest fixed scale that fits the screen.
    // Fixed scales only (no free resizing); the page is vector + canvases drawn at the real pixel size, so it stays sharp.
    const float chosen = proc.uiScale.load();
    applyScale (chosen > 0 ? juce::jmin (chosen, maxFitScale()) : maxFitScale(), false);   // setSize before goToURL
    web->goToURL (juce::WebBrowserComponent::getResourceProviderRoot());
    startTimerHz (30);
}

WavePolyChromeEditor::~WavePolyChromeEditor() { stopTimer(); }

float WavePolyChromeEditor::maxFitScale() const
{
    float best = 0.5f;
    if (auto* d = juce::Desktop::getInstance().getDisplays().getPrimaryDisplay())
    {
        const auto area = d->userBounds.toNearestInt();
        for (float c : kScales)
            if (baseW * c <= area.getWidth() - 20 && baseH * c <= area.getHeight() - 70) best = juce::jmax (best, c);
    }
    else best = 1.0f;
    return best;
}

void WavePolyChromeEditor::applyScale (float s, bool remember)
{
    s = juce::jlimit (0.5f, 2.0f, s);
    curScale = s;
    if (remember) proc.uiScale.store (s);
    setSize (juce::roundToInt (baseW * s), juce::roundToInt (baseH * s));
}

void WavePolyChromeEditor::resized() { if (web) web->setBounds (getLocalBounds()); }

std::optional<juce::WebBrowserComponent::Resource> WavePolyChromeEditor::getResource (const juce::String& url)
{
    const auto path = url.fromFirstOccurrenceOf (juce::WebBrowserComponent::getResourceProviderRoot(), false, false);
    if (path.isEmpty() || path == "/" || path == "index.html" || path == "/index.html")
    {
        std::vector<std::byte> data ((size_t) BinaryData::index_htmlSize);
        std::memcpy (data.data(), BinaryData::index_html, data.size());
        return juce::WebBrowserComponent::Resource { std::move (data), "text/html; charset=utf-8" };
    }
    return std::nullopt;
}

juce::var WavePolyChromeEditor::currentValues (bool onlyChanged)
{
    auto* obj = new juce::DynamicObject();
    bool any = false;
    for (int i = 0; i < NUM_PARAMS; ++i)
    {
        auto* p = param (kParams[i].id);
        if (p == nullptr) continue;
        const float plain = p->convertFrom0to1 (p->getValue());
        if (! onlyChanged || std::abs (plain - lastSent[(size_t) i]) > 0.0005f)
        {
            obj->setProperty (kParams[i].id, plain);
            lastSent[(size_t) i] = plain;
            any = true;
        }
    }
    if (onlyChanged && ! any) { delete obj; return {}; }
    return juce::var (obj);
}

void WavePolyChromeEditor::setParamPlain (juce::RangedAudioParameter* p, float plain, const juce::String& g)
{
    const float v = p->convertTo0to1 (plain);
    if (g == "begin") { p->beginChangeGesture(); p->setValueNotifyingHost (v); }
    else if (g == "end") { p->setValueNotifyingHost (v); p->endChangeGesture(); }
    else if (g == "drag") p->setValueNotifyingHost (v);
    else { p->beginChangeGesture(); p->setValueNotifyingHost (v); p->endChangeGesture(); }
    for (int i = 0; i < NUM_PARAMS; ++i)
        if (p->getParameterID() == kParams[i].id) { lastSent[(size_t) i] = p->convertFrom0to1 (p->getValue()); break; }
}

void WavePolyChromeEditor::sendState()
{
    auto* o = new juce::DynamicObject();
    o->setProperty ("values", currentValues (false));
    o->setProperty ("presetName", proc.getPresetName());
    o->setProperty ("scale", curScale); o->setProperty ("maxScale", maxFitScale());
    o->setProperty ("version", JucePlugin_VersionString);
    web->emitEventIfBrowserIsVisible ("state", juce::var (o));
}

void WavePolyChromeEditor::sendPresetList()
{
    juce::Array<juce::var> list;
    auto files = WavePolyChromeProcessor::presetFolder().findChildFiles (juce::File::findFiles, false, "*.wpchrome");
    files.sort();
    for (auto& f : files)
    {
        auto* e = new juce::DynamicObject();
        e->setProperty ("name", f.getFileNameWithoutExtension());
        e->setProperty ("data", f.loadFileAsString());
        list.add (juce::var (e));
    }
    auto* o = new juce::DynamicObject();
    o->setProperty ("presets", list);
    web->emitEventIfBrowserIsVisible ("presetList", juce::var (o));
}

void WavePolyChromeEditor::handleUi (const juce::var& msg)
{
    const auto type = msg.getProperty ("type", "").toString();
    if (type == "hello") { uiReady = true; sendState(); sendPresetList(); return; }
    if (type == "param")
    {
        if (auto* p = param (msg.getProperty ("id", "").toString()))
            setParamPlain (p, (float) (double) msg.getProperty ("v", 0.0), msg.getProperty ("g", "").toString());
        return;
    }
    if (type == "setAll")
    {
        if (auto* vals = msg.getProperty ("values", {}).getDynamicObject())
            for (auto& kv : vals->getProperties())
                if (auto* p = param (kv.name.toString()))
                    setParamPlain (p, (float) (double) kv.value, "");
        proc.setPresetName (msg.getProperty ("presetName", proc.getPresetName()).toString());
        return;
    }
    if (type == "presetName") { proc.setPresetName (msg.getProperty ("presetName", "").toString()); return; }
    if (type == "presetList") { sendPresetList(); return; }
    if (type == "presetSave")
    {
        const auto name = juce::File::createLegalFileName (msg.getProperty ("name", "").toString().trim());
        if (name.isNotEmpty())
            WavePolyChromeProcessor::presetFolder().getChildFile (name + ".wpchrome").replaceWithText (msg.getProperty ("data", "").toString());
        proc.setPresetName (name);
        sendPresetList();
        return;
    }
    if (type == "presetDelete")
    {
        auto f = WavePolyChromeProcessor::presetFolder().getChildFile (juce::File::createLegalFileName (msg.getProperty ("name", "").toString()) + ".wpchrome");
        if (f.existsAsFile()) f.deleteFile();
        sendPresetList();
        return;
    }
    if (type == "note")
    {
        const int n = juce::jlimit (0, 127, (int) msg.getProperty ("n", 60));
        if ((bool) msg.getProperty ("on", false)) proc.pushUiEvent ({ WavePolyChromeProcessor::evNoteOn, n, (float) (double) msg.getProperty ("v", 0.8) });
        else proc.pushUiEvent ({ WavePolyChromeProcessor::evNoteOff, n, 0.0f });
        return;
    }
    if (type == "wheel") { proc.pushUiEvent ({ WavePolyChromeProcessor::evWheel, 0, (float) (double) msg.getProperty ("v", 0.0) }); return; }
    if (type == "at") { proc.pushUiEvent ({ WavePolyChromeProcessor::evAftertouch, 0, (float) (double) msg.getProperty ("v", 0.0) }); return; }
    if (type == "bend") { proc.pushUiEvent ({ WavePolyChromeProcessor::evBend, 0, (float) (double) msg.getProperty ("v", 0.0) }); return; }
    if (type == "panic") { proc.pushUiEvent ({ WavePolyChromeProcessor::evPanic, 0, 0.0f }); return; }
    if (type == "size") { applyScale (juce::jmin ((float) (double) msg.getProperty ("scale", 1.0), maxFitScale()), true); return; }
    if (type == "log")
    {
        logFile().appendText (juce::Time::getCurrentTime().toString (true, true) + "  " + msg.getProperty ("msg", "").toString() + "\n");
        return;
    }
}

void WavePolyChromeEditor::timerCallback()
{
    if (! uiReady) return;
    // parameter changes coming from the host (automation, project recall)
    auto changed = currentValues (true);
    if (! changed.isVoid()) web->emitEventIfBrowserIsVisible ("params", changed);

    auto* o = new juce::DynamicObject();
    o->setProperty ("pk", proc.engine.uiPeak.exchange (0.0f));
    o->setProperty ("na", proc.engine.uiActive.load());
    {
        auto& e = proc.engine;
        const int n = juce::jmax (1, e.uiN.exchange (0));
        o->setProperty ("rl", std::sqrt (e.uiSqL.exchange (0.0f) / (float) n));
        o->setProperty ("rr", std::sqrt (e.uiSqR.exchange (0.0f) / (float) n));
        o->setProperty ("pl", e.uiPkL.exchange (0.0f));
        o->setProperty ("pr", e.uiPkR.exchange (0.0f));
        juce::Array<juce::var> lp; for (auto& ph : e.uiLfoPh) lp.add (ph.load());
        o->setProperty ("lp", lp);
        o->setProperty ("ex", e.uiEqX.load()); o->setProperty ("ey", e.uiEqY.load()); o->setProperty ("eu", e.uiEqU.load());
    }
    web->emitEventIfBrowserIsVisible ("mod", juce::var (o));
}
