cmake_minimum_required(VERSION 3.22)

# Intel Macs on Catalina must load the plugin: x86_64 slice targets macOS 10.13 (arm64 is 11.0 by nature)
set(CMAKE_OSX_DEPLOYMENT_TARGET "10.13" CACHE STRING "Minimum macOS version" FORCE)

# Bump VERSION at every release: Logic then revalidates only this plugin (never delete the AU caches)
project(WavePolyChrome VERSION 1.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(MSVC)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
  add_compile_options(/utf-8)
endif()

set(JUCE_DIR "" CACHE PATH "Local JUCE checkout (optional)")
if(JUCE_DIR AND EXISTS "${JUCE_DIR}/CMakeLists.txt")
  add_subdirectory(${JUCE_DIR} juce)
else()
  include(FetchContent)
  FetchContent_Declare(JUCE GIT_REPOSITORY https://github.com/juce-framework/JUCE.git GIT_TAG 8.0.15 GIT_SHALLOW TRUE)
  FetchContent_MakeAvailable(JUCE)
endif()

set(WPC_FORMATS VST3 Standalone)
if(APPLE)
  list(APPEND WPC_FORMATS AU)
endif()

juce_add_plugin(WavePolyChrome
  COMPANY_NAME "Eric Tripper"
  COMPANY_WEBSITE "https://erictrippermusic.com"
  BUNDLE_ID "com.trippermusic.wavepolychrome"
  PLUGIN_MANUFACTURER_CODE Trip
  PLUGIN_CODE Wpch
  FORMATS ${WPC_FORMATS}
  PRODUCT_NAME "WavePolyChrome"
  DESCRIPTION "Polyphonic combo synthesizer"
  IS_SYNTH TRUE
  NEEDS_MIDI_INPUT TRUE
  NEEDS_MIDI_OUTPUT FALSE
  IS_MIDI_EFFECT FALSE
  EDITOR_WANTS_KEYBOARD_FOCUS TRUE
  AU_MAIN_TYPE kAudioUnitType_MusicDevice
  VST3_CATEGORIES Instrument Synth
  NEEDS_WEB_BROWSER TRUE
  NEEDS_WEBVIEW2 TRUE
  COPY_PLUGIN_AFTER_BUILD FALSE)

juce_generate_juce_header(WavePolyChrome)

juce_add_binary_data(WavePolyChromeData SOURCES Resources/ui/index.html)

target_sources(WavePolyChrome PRIVATE
  Source/PluginProcessor.cpp
  Source/PluginEditor.cpp)

target_include_directories(WavePolyChrome PRIVATE Source)

target_compile_definitions(WavePolyChrome PUBLIC
  JUCE_WEB_BROWSER=1
  JUCE_USE_CURL=0
  JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1
  JUCE_VST3_CAN_REPLACE_VST2=0
  JUCE_DISPLAY_SPLASH_SCREEN=0)

target_link_libraries(WavePolyChrome
  PRIVATE
    WavePolyChromeData
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_gui_extra
  PUBLIC
    juce::juce_recommended_config_flags
    juce::juce_recommended_lto_flags
    juce::juce_recommended_warning_flags)
