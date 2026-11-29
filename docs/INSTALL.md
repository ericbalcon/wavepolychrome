# Installing WavePolyChrome

## macOS (Intel and Apple Silicon, macOS 10.13 or later)
1. Unzip `WavePolyChrome-x.y.z-macOS.zip` and open `WavePolyChrome-x.y.z-macOS.pkg`.
   The installer is not notarised by Apple yet:
   - macOS 14 and earlier: right-click the .pkg > **Open**, then **Open** again.
   - macOS 15 and later: double-click, then **System Settings > Privacy & Security > Open Anyway**.
2. The installer puts:
   - `/Library/Audio/Plug-Ins/Components/WavePolyChrome.component` (Audio Unit)
   - `/Library/Audio/Plug-Ins/VST3/WavePolyChrome.vst3`
   - `/Applications/WavePolyChrome.app` (standalone)
3. Logic Pro: if WavePolyChrome does not appear, open **Logic > Settings > Plug-in Manager**, select WavePolyChrome and
   click **Reset & Rescan Selection** (only WavePolyChrome is rescanned).

Manual copy instead of the installer (VST3/AU zips): copy the bundle to the folder above, then run
`xattr -dr com.apple.quarantine "/Library/Audio/Plug-Ins/Components/WavePolyChrome.component"`
(same for the .vst3).

## Windows 10 / 11 (64-bit)
1. Unzip `WavePolyChrome-x.y.z-Windows.zip`.
2. Copy the **WavePolyChrome.vst3** folder to `C:\Program Files\Common Files\VST3\`.
3. `WavePolyChrome.exe` is the standalone version.
WavePolyChrome uses Microsoft Edge WebView2 for its interface (already installed on Windows 10/11).

## Updating
Install the new version over the old one. Your user presets
(`Documents/TripperMusic/WavePolyChrome/Presets`) are kept.
