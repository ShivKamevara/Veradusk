# Local builds

Veradusk uses one Vite + React frontend for browser, Tauri v2 desktop, and Tauri v2 Android builds. The native wrappers do not add a hosted service: vault records remain in each app's local IndexedDB and are protected by the same Web Crypto vault. Use **Profile → Portable encrypted save** to move an encrypted vault, characters, chats, and memory graph between devices.

## Shared setup

- Node.js 22 or newer and npm.
- Rust stable via [rustup](https://rustup.rs/) for Tauri.
- Install dependencies once with `npm ci`.

Web builds remain independent of Rust:

```sh
npm run dev:web
npm run build:web
npm run preview
```

`npm run build` remains an alias for `npm run build:web`.

## Windows desktop

Install the Rust MSVC toolchain, [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the Desktop development with C++ workload, and [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/). Then run:

```powershell
npm ci
npm run dev:desktop
npm run build:desktop
```

Tauri bundles MSI and NSIS installers under `src-tauri/target/release/bundle/`.

## macOS desktop

Install Xcode Command Line Tools (`xcode-select --install`), Rust stable, and Node.js 22+. Then run:

```sh
npm ci
npm run dev:desktop
npm run build:desktop
```

The release bundle includes a `.app` and `.dmg` under `src-tauri/target/release/bundle/`. Signing and notarization require the developer's own Apple credentials.

## Linux desktop

On Ubuntu/Debian install Tauri's WebKit and build dependencies:

```sh
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev librsvg2-dev patchelf
npm ci
npm run dev:desktop
npm run build:desktop
```

Tauri produces AppImage and `.deb` bundles under `src-tauri/target/release/bundle/`.

## Android

Install Android Studio and its Android SDK Platform Tools, Android SDK Platform 35, Build Tools 35, and NDK `27.2.12479018`. Install JDK 17, Rust stable with Android targets, and set `ANDROID_HOME`/`ANDROID_SDK_ROOT` and `NDK_HOME` to the installed SDK/NDK.

```sh
npm ci
npm run android:init
npm run dev:android
npm run build:android
```

The Android build produces an APK under `src-tauri/gen/android/app/build/outputs/apk/`. The `android:init` script enables cleartext traffic and applies the network security configuration needed for local HTTP inference servers. The Android app can use a cloud provider over HTTPS or a model server's LAN address. On a phone, `127.0.0.1` refers to the phone itself, not a desktop computer; use the computer's private LAN IP (for example `192.168.1.20`) and configure the local inference server to listen on the LAN and permit the app's requests. Do not expose an inference server to untrusted networks.

## Local model access and hardware estimates

In web builds, local HTTP access follows browser CORS and mixed-content rules. Desktop Tauri builds use the native HTTP plugin to access configured HTTP(S) endpoints, including loopback inference servers. The Rust local bridge only accepts loopback/private-LAN HTTP URLs; it is not an arbitrary internet proxy. Tauri hardware detection reports system RAM and attempts to read GPU memory from `nvidia-smi`, Linux DRM sysfs, Windows WMI, or macOS System Profiler. Hardware availability varies by driver and platform; use a manual ModelFit profile in API Vault if GPU memory is unavailable or inaccurate. In browser builds, model estimates use the browser's available hardware hints.

The API Vault accepts HTTP for loopback endpoints on all platforms, and private LAN HTTP only in Android builds. Keep local model servers bound to a trusted interface and use the smallest necessary network exposure.

## Cross-platform CI releases

Push a `v*` tag or start **Cross-platform releases** from GitHub Actions to build Windows, macOS, Linux, and Android artifacts. CI attaches bundles to tag releases and also keeps per-platform workflow artifacts. Apple signing is not configured by default.
