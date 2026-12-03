# SlideFlow Studio — Auto-Update User Guide

---

## 1. Installing Once vs. Receiving Future Updates

- You only need to download and install the full **SlideFlow Studio** installer (`~102 MB`) **once**.
- After installation, SlideFlow Studio securely checks **GitHub Releases** (`https://github.com/sasagaber0-afk/MyRebo/releases`) over HTTPS for newer versions.
- **On Windows (`x64`):** SlideFlow Studio uses `electron-updater` with `.blockmap` differential downloads whenever possible—meaning you usually download only the changed portions of a release instead of the entire installer again—with automatic full-download fallback and mandatory SHA-512 verification.
- **On macOS (`x64` — Unsigned Current Build):** SlideFlow Studio checks for updates automatically, shows release notes, and provides a one-click verified link to download the newest `.dmg` directly from GitHub Releases. *(In-app silent replacement on macOS requires future Apple Developer ID signing and notarization.)*

---

## 2. How to Check, Download, and Install Updates

1. Open **Settings -> Updates** (الإعدادات -> التحديثات).
2. Review your **Current Version** and **Available Version**.
3. Click **Check for Updates / التحقق الآن**.
4. When a newer version appears:
   - Read the **Release Notes**.
   - **Windows:** Click **Download Update / تنزيل التحديث** (or enable automatic background downloads in preferences). Once verified, click **Install and Restart / تثبيت وإعادة التشغيل**.
   - **macOS (Unsigned Build):** Click **Download DMG from GitHub**, open the downloaded `.dmg`, and drag **SlideFlow Studio** into Applications.
5. Click **Remind Me Later / تذكيري لاحقاً** to hide the prompt until a newer version is released.

---

## 3. Classroom & Presentation Safety Guarantee

- **Background downloads never interrupt lectures:** notifications are hidden automatically while you are in **Presenter Mode**, **Smart Board Standalone Mode**, or while any **Audience Display** window is open.
- **Safe restart guard:** SlideFlow Studio will never close Audience screens or restart mid-class. If you click **Install and Restart** during an active presentation, an explicit confirmation prompt warns you first (`End Presentation & Install` vs. `Keep Presenting`).

---

## 4. Settings & Data Preservation

Updating SlideFlow Studio **preserves all your local settings, custom shortcuts, Smart Board preferences, recent files metadata, and crash recovery snapshots** (`%APPDATA%\SlideFlow Studio` on Windows; `~/Library/Application Support/SlideFlow Studio` on macOS).

---

## 5. Troubleshooting Updates

| Symptom | What It Means & How to Fix It |
|---|---|
| **Offline / Unable to check** | No internet access or GitHub blocked by a firewall/proxy. SlideFlow Studio works normally offline; click **Check for Updates** once connected. |
| **No update available (`Up to date`)** | You already run the latest published stable release (or no release has been published yet). Switch to `Beta` in Settings -> Updates only if testing early QA builds. |
| **SHA-512 checksum error / Download failed** | The downloaded file did not match the cryptographic hash and was safely discarded. Click **Retry Download** on a stable connection. |
| **Installer hangs on Windows** | Close any leftover SlideFlow Studio windows cleanly and re-run **Install and Restart**, or check diagnostic logs in `%APPDATA%\SlideFlow Studio\logs\updater.log`. |
