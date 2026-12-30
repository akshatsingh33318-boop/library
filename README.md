# library

A Kindle-style cross-platform book reader built as an installable **PWA** (for **Mac, iPad, iPhone, and Android**) and a standalone **Android `.apk`**, backed by **Google Cloud Run**, **Firebase Authentication**, and **Cloud Firestore**.

## Features

- **Custom Brand & Light/Dark Themes:** Minimal editorial paper (`Light`) and ink (`Dark`) themes, plus 5 text sizes (`-2`, `-1`, `0`, `+1`, `+2`).
- **PDF & JPEG Book Support:** Upload PDF books or multi-page JPEG/image books; Page 1 / Image 1 automatically renders on the shelf as the cover.
- **Realistic 3D Animations:** Physical 3D book-opening animation on selection plus a toggleable 3D page-turn effect in Reading Settings.
- **Full-Screen Immersive Reading:** Reader toolbars hide automatically; tap the center of the page to reveal controls, zoom (`50%–260%`), TOC, bookmarks, highlights, and notes.
- **Hindi & Multilingual Neural Translation:** Translates full pages or selected passages into Hindi (`हिन्दी`) and 14 other languages, with inline **"Read on Page"** mode and offline translation caching.
- **Free Audio Narrator ("Listen like a podcast"):** High-definition neural narration in Indian/US/UK English and Hindi (`hi-IN-SwaraNeural`, `hi-IN-MadhurNeural`), with speed controls (`0.75×–2.0×`), sentence highlighting, and offline device voice fallback.
- **Offline Download Mode:** Tap **Save Offline** while online to store books in IndexedDB for reading without an internet connection.
- **Founder-Gated Catalog:** Free Google Sign-In + reader profile (`Name` & `Mobile Number`) for all users; only the Founder (`akshatsingh20032@gmail.com`) can publish or remove books.

## Live App & Multi-Device Installation

- **Live Web / PWA URL:** `https://library-839998914966.asia-east1.run.app`
- **Mac (Chrome / Edge / Safari):** Open the live URL and click **Install app** (Chrome/Edge address bar) or **File → Add to Dock** (Safari) to run `library` as a standalone Mac app.
- **iPhone & iPad (Safari):** Open the live URL → **Share → Add to Home Screen** (`library` launches full-screen like a native app).
- **Android (`library-android.apk`):** [Download `library-android.apk`](https://github.com/akshatsingh33318-boop/library/raw/main/downloads/library-android.apk) directly on your Android phone, or install via **Chrome → Install App**.

## Local Development

```bash
npm install
npm run dev      # Vite dev server (http://localhost:5173)
npm run build    # Build web bundle into dist/
npm start        # Run Express server on port 8080
```

## Build Android APK

```bash
VITE_API_BASE="https://library-839998914966.asia-east1.run.app" npm run build
npx cap sync android
cd android && ./gradlew assembleDebug
```
