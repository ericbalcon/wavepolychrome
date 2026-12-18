#pragma once
#include <JuceHeader.h>
#include "PolyEngine.h"

class WavePolyChromeProcessor : public juce::AudioProcessor
{
public:
    WavePolyChromeProcessor();
    ~WavePolyChromeProcessor() override = default;

    void prepareToPlay (double sampleRate, int samplesPerBlock) override;
    void releaseResources() override {}
    bool isBusesLayoutSupported (const BusesLayout& layouts) const override;
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    const juce::String getName() const override { return JucePlugin_Name; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 6.0; }

    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

    void getStateInformation (juce::MemoryBlock& destData) override;
    void setStateInformation (const void* data, int sizeInBytes) override;

    juce::AudioProcessorValueTreeState apvts;
    wpc::Engine engine;

    // events from the UI (on-screen keyboard, wheels, panic) -> audio thread, lock-free
    enum UiEventType { evNoteOn, evNoteOff, evWheel, evAftertouch, evBend, evPanic };
    struct UiEvent { int type = 0, note = 0; float value = 0; };
    void pushUiEvent (UiEvent e);

    juce::String getPresetName() const { const juce::ScopedLock sl (textLock); return presetName; }
    void setPresetName (const juce::String& s) { const juce::ScopedLock sl (textLock); presetName = s; }
    std::atomic<float> uiScale { 0.0f };   // 0 = auto (largest size that fits the screen)

    static juce::File dataFolder();
    static juce::File presetFolder();

private:
    static juce::AudioProcessorValueTreeState::ParameterLayout createLayout();
    void handleMidi (const juce::MidiMessage& m);

    std::array<std::atomic<float>*, wpc::NUM_PARAMS> raw {};
    juce::AbstractFifo uiFifo { 1024 };
    std::array<UiEvent, 1024> uiEvents {};

    juce::CriticalSection textLock;
    juce::String presetName { "Init" };

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (WavePolyChromeProcessor)
};
