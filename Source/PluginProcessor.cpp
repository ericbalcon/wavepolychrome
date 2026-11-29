#include "PluginProcessor.h"
#include "PluginEditor.h"

using namespace wpc;

juce::AudioProcessorValueTreeState::ParameterLayout WavePolyChromeProcessor::createLayout()
{
    juce::AudioProcessorValueTreeState::ParameterLayout l;
    for (int i = 0; i < NUM_PARAMS; ++i)
    {
        const auto& d = kParams[i];
        const juce::ParameterID pid { d.id, 1 };
        if (d.kind == 2)
            l.add (std::make_unique<juce::AudioParameterChoice> (pid, d.name, juce::StringArray::fromTokens (d.choices, "|", ""), (int) d.def));
        else if (d.kind == 1)
            l.add (std::make_unique<juce::AudioParameterBool> (pid, d.name, d.def > 0.5f));
        else
            l.add (std::make_unique<juce::AudioParameterFloat> (pid, d.name, juce::NormalisableRange<float> (0.0f, 1.0f), d.def,
                       juce::AudioParameterFloatAttributes().withStringFromValueFunction ([] (float v, int) { return juce::String (juce::roundToInt (v * 100)) + "%"; })));
    }
    return l;
}

WavePolyChromeProcessor::WavePolyChromeProcessor()
    : AudioProcessor (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true)),
      apvts (*this, nullptr, "WavePolyChrome", createLayout())
{
    for (int i = 0; i < NUM_PARAMS; ++i)
        raw[(size_t) i] = apvts.getRawParameterValue (kParams[i].id);
}

bool WavePolyChromeProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo();
}

void WavePolyChromeProcessor::prepareToPlay (double sampleRate, int)
{
    for (int i = 0; i < NUM_PARAMS; ++i) engine.prm[i] = raw[(size_t) i]->load();
    engine.prepare (sampleRate);
}

void WavePolyChromeProcessor::pushUiEvent (UiEvent e)
{
    const auto scope = uiFifo.write (1);
    if (scope.blockSize1 > 0) uiEvents[(size_t) scope.startIndex1] = e;
    else if (scope.blockSize2 > 0) uiEvents[(size_t) scope.startIndex2] = e;
}

void WavePolyChromeProcessor::handleMidi (const juce::MidiMessage& m)
{
    if (m.isNoteOn()) engine.keyOn (m.getNoteNumber(), m.getFloatVelocity());
    else if (m.isNoteOff()) engine.keyOff (m.getNoteNumber());
    else if (m.isPitchWheel()) engine.setBend ((m.getPitchWheelValue() - 8192) / 8192.0);
    else if (m.isControllerOfType (1)) engine.setWheel (m.getControllerValue() / 127.0);
    else if (m.isControllerOfType (11) || m.isControllerOfType (4)) engine.setSwell (m.getControllerValue() / 127.0); // swell pedal
    else if (m.isControllerOfType (64)) engine.setSustain (m.getControllerValue() >= 64);
    else if (m.isChannelPressure()) engine.setAftertouch (m.getChannelPressureValue() / 127.0);
    else if (m.isAftertouch()) engine.setAftertouch (m.getAfterTouchValue() / 127.0);
    else if (m.isAllNotesOff() || m.isAllSoundOff()) engine.allNotesOff();
}

void WavePolyChromeProcessor::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    juce::ScopedNoDenormals noDenormals;
    const int n = buffer.getNumSamples();
    buffer.clear();
    if (buffer.getNumChannels() < 2 || n <= 0) return;

    for (int i = 0; i < NUM_PARAMS; ++i) engine.prm[i] = raw[(size_t) i]->load();

    {
        const auto scope = uiFifo.read (uiFifo.getNumReady());
        auto run = [this] (const UiEvent& e) {
            switch (e.type)
            {
                case evNoteOn: engine.keyOn (e.note, e.value); break;
                case evNoteOff: engine.keyOff (e.note); break;
                case evWheel: engine.setWheel (e.value); break;
                case evAftertouch: engine.setAftertouch (e.value); break;
                case evBend: engine.setBend (e.value); break;
                case evPanic: engine.panic(); break;
                default: break;
            }
        };
        for (int i = 0; i < scope.blockSize1; ++i) run (uiEvents[(size_t) (scope.startIndex1 + i)]);
        for (int i = 0; i < scope.blockSize2; ++i) run (uiEvents[(size_t) (scope.startIndex2 + i)]);
    }

    float* L = buffer.getWritePointer (0);
    float* R = buffer.getWritePointer (1);
    int pos = 0;
    for (const auto meta : midi)
    {
        const int at = juce::jlimit (0, n, meta.samplePosition);
        if (at > pos) { engine.render (L + pos, R + pos, at - pos); pos = at; }
        handleMidi (meta.getMessage());
    }
    if (pos < n) engine.render (L + pos, R + pos, n - pos);
    midi.clear();
    for (int ch = 2; ch < buffer.getNumChannels(); ++ch) buffer.clear (ch, 0, n);
}

juce::File WavePolyChromeProcessor::dataFolder()
{
    auto f = juce::File::getSpecialLocation (juce::File::userDocumentsDirectory).getChildFile ("TripperMusic").getChildFile ("WavePolyChrome");
    f.createDirectory();
    return f;
}

juce::File WavePolyChromeProcessor::presetFolder()
{
    auto f = dataFolder().getChildFile ("Presets");
    f.createDirectory();
    return f;
}

void WavePolyChromeProcessor::getStateInformation (juce::MemoryBlock& destData)
{
    auto state = apvts.copyState();
    state.setProperty ("presetName", getPresetName(), nullptr);
    state.setProperty ("uiScale", uiScale.load(), nullptr);
    state.setProperty ("version", JucePlugin_VersionString, nullptr);
    if (auto xml = state.createXml()) copyXmlToBinary (*xml, destData);
}

void WavePolyChromeProcessor::setStateInformation (const void* data, int sizeInBytes)
{
    if (auto xml = getXmlFromBinary (data, sizeInBytes))
        if (xml->hasTagName (apvts.state.getType()))
        {
            auto vt = juce::ValueTree::fromXml (*xml);
            apvts.replaceState (vt);
            setPresetName (vt.getProperty ("presetName", "Init").toString());
            uiScale.store ((float) (double) vt.getProperty ("uiScale", 0.75));
        }
}

juce::AudioProcessorEditor* WavePolyChromeProcessor::createEditor() { return new WavePolyChromeEditor (*this); }

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new WavePolyChromeProcessor(); }
