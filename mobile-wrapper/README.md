# VRAP Transit — Mobile App Wrapper

Two ways to run **vrap.mpro.site** as a mobile app on Android & iOS:

## 1. Install directly as a PWA (Zero Play Store build needed)
The live portal (`https://vrap.mpro.site`) serves:
- `/manifest.webmanifest` (8-language localized standalone manifest + 192 / 512 / maskable icons)
- `/sw.js` (Network-First navigation + offline shell `/offline.html` + immutable hashed CSS/JS caching)
- Android Chrome / Samsung Internet: tap **„Įdiegti programėlę“ / Install app** or browser menu → **Add to Home screen**.
- iPhone / Safari: tap **Share → Add to Home Screen**.

## 2. Trusted Web Activity (Android APK / Play Store via Bubblewrap)
Requires JDK 17+ and Android SDK:
```bash
cd mobile-wrapper
npm install
npm run twa:init
npm run twa:build
```
Set your keystore SHA-256 fingerprint on the server via `VRAP_ANDROID_ASSETLINKS_SHA256=<AA:BB:...>` so `https://vrap.mpro.site/.well-known/assetlinks.json` verifies full-screen chromeless TWA launches.

## 3. Native Shell (Android & iOS via Capacitor 6)
```bash
cd mobile-wrapper
npm install
npm run cap:add:android   # or cap:add:ios on macOS
npm run cap:sync
npm run cap:open:android  # builds APK / AAB in Android Studio
```
