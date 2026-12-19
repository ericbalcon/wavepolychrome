#pragma once
#include <JuceHeader.h>
#include "PluginProcessor.h"

// The HTML page is the UI only; the native engine makes the sound (never Web Audio inside the plugin).
class WavePolyChromeEditor : public juce::AudioProcessorEditor, private juce::Timer
{
public:
    explicit WavePolyChromeEditor (WavePolyChromeProcessor&);
    ~WavePolyChromeEditor() override;
    void resized() override;
    void paint (juce::Graphics& g) override { g.fillAll (juce::Colour (0xff120d0a)); }

    static constexpr int baseW = 1600, baseH = 900;

private:
    void timerCallback() override;
    void handleUi (const juce::var& msg);
    void sendState();
    void sendPresetList();
    void applyScale (float s, bool remember);
    float maxFitScale() const;
    float curScale = 1.0f;
    static constexpr float kScales[] = { 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f };
    std::optional<juce::WebBrowserComponent::Resource> getResource (const juce::String& url);
    juce::var currentValues (bool onlyChanged);
    juce::RangedAudioParameter* param (const juce::String& id) { return proc.apvts.getParameter (id); }
    void setParamPlain (juce::RangedAudioParameter* p, float plain, const juce::String& gesture);

    WavePolyChromeProcessor& proc;
    std::unique_ptr<juce::WebBrowserComponent> web;
    std::vector<float> lastSent;
    bool uiReady = false;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (WavePolyChromeEditor)
};
