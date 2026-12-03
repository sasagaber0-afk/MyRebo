# SlideFlow Studio — Release Guide

Target GitHub Repository: `sasagaber0-afk/MyRebo` (`https://github.com/sasagaber0-afk/MyRebo`, **Public**)

---

## 1. Versioning Rules

- SlideFlow Studio uses **Semantic Versioning (`MAJOR.MINOR.PATCH`)** with optional prerelease suffixes (`-beta.1`, `-rc.1`).
- The single source of truth for application version is `"version"` in `package.json`.
- **Every Git release tag must exactly match `v<version>`** (for example, `"version": "2.0.1"` requires tag `v2.0.1`). The GitHub Actions `verify` job in `.github/workflows/release.yml` rejects mismatches automatically.
- Use `-beta.N`, `-alpha.N`, or `-rc.N` suffixes (e.g. `v2.1.0-beta.1`) for testing channels; `.github/workflows/release.yml` automatically marks them as GitHub Pre-releases so `Stable` channel users stay unaffected.

---

## 2. Incrementing the Version & Publishing a Release

### Step 1: Verify Clean Local State Before Bumping
```bash
git checkout feat/windows-migration
git status
npm run typecheck
npm test
npm run build
SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron
```

### Step 2: Increment `package.json` Version
Use `npm version` **without** auto-creating a tag until tests pass, or update `"version"` in `package.json` + `package-lock.json`:
```bash
npm version patch --no-git-tag-version   # or minor / major / prerelease --preid=beta
git add package.json package-lock.json
git commit -m "chore(release): prepare v$(node -p "require('./package.json').version")"
```

### Step 3: Local Installer Generation & Artifact Verification
```bash
# Windows x64 NSIS (.exe + .exe.blockmap + latest.yml)
npm run package:win
npm run verify:release-artifacts -- --platform=win

# macOS x64 (.dmg + .zip + .zip.blockmap + latest-mac.yml) — run on macOS
npm run package:mac
npm run verify:release-artifacts -- --platform=mac
```

### Step 4: Trigger Automated GitHub Draft Release (Only After Repo Auth & Approval)
Once GitHub authentication and repository Actions settings are verified (see `GITHUB-RELEASE-SETUP.md`):
```bash
VERSION=$(node -p "require('./package.json').version")
git tag -a "v${VERSION}" -m "SlideFlow Studio v${VERSION}"
git push origin feat/windows-migration
git push origin "v${VERSION}"
```
Alternatively, trigger `.github/workflows/release.yml` manually via GitHub **Actions -> Release SlideFlow Studio -> Run workflow** (`draft_release: true` by default).

### Step 5: Verify Draft Release Before Making Live
Open `https://github.com/sasagaber0-afk/MyRebo/releases` and inspect the created **Draft** release. Confirm ALL of these assets exist:
- `SlideFlow-Studio-Setup-<version>-x64.exe`
- `SlideFlow-Studio-Setup-<version>-x64.exe.blockmap`
- `latest.yml` for stable releases, or channel metadata such as `beta.yml` / `rc.yml` for prerelease tags
- `SlideFlow-Studio-<version>-x64.dmg`
- `SlideFlow-Studio-<version>-x64.zip`
- `SlideFlow-Studio-<version>-x64.zip.blockmap`
- `latest-mac.yml` for stable releases, or channel metadata such as `beta-mac.yml` / `rc-mac.yml` for prerelease tags
- `SHA256SUMS.txt`

Then click **Edit -> Publish release** on GitHub. Only after publishing do installed desktop apps detect the update.

---

## 3. How Differential Updates Work (and When Full Downloads Happen)

- `electron-builder` generates a content-defined chunked v2 `.blockmap` next to `SlideFlow-Studio-Setup-<version>-x64.exe` (and `SlideFlow-Studio-<version>-x64.zip`).
- On Windows, `electron-updater` compares the installed version's blockmap (`v<oldVersion>`) against the target release's blockmap (`v<newVersion>`), downloads **only changed byte ranges** via HTTPS `Range: bytes=...` (`206 Partial Content`), assembles the NSIS installer locally, and verifies its full **SHA-512** hash against `latest.yml`.
- **Full download automatically occurs when:**
  1. The previous version's `.blockmap` asset is missing from GitHub Releases or cached install metadata is absent.
  2. GitHub CDN/proxy strips `Range` headers or returns non-`206`.
  3. The Electron runtime (`~90 MB app.asar` + Chromium binary) or major dependencies changed enough that most blocks differ, or differential assembly fails SHA-512 (automatic full-download fallback retries seamlessly).

---

## 4. macOS Code-Signing Limitations

- Currently `package.json` configures `build.mac.identity: null` (unsigned).
- **Squirrel.Mac enforces Apple code-signature verification** and refuses in-app installation of unsigned builds.
- Therefore, unsigned macOS builds perform **HTTPS update discovery + release notes display** and offer a direct **Download DMG from GitHub** fallback rather than failing inside Squirrel.Mac.
- To enable full macOS in-app auto-updates later: configure `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` in GitHub Secrets, remove `"identity": null` from `build.mac` in `package.json` (or override `-c.mac.identity="Developer ID Application: <Your Team>"`), and update the corresponding check in `tests/windowsMainUtils.test.ts`.

---

## 5. Rollback Procedure for a Problematic Release

Never leave broken artifacts live as `Latest`:
1. Immediately edit the faulty release on GitHub (`https://github.com/sasagaber0-afk/MyRebo/releases`) and mark it **Set back to Draft** or delete the release + tag (note: end-user installations keep `allowDowngrade: false` for safety).
2. If users already upgraded to the bad `vX.Y.Z`, ship a **forward patch** `vX.Y.(Z+1)` (revert the offending commit in Git, bump version, tag `vX.Y.(Z+1)`). Forward upgrades work reliably with differential blockmaps and preserve user settings.
3. Users stuck manually can always run the previous known-good `.exe` or `.dmg` installer directly from GitHub Releases; `%APPDATA%\SlideFlow Studio` (Windows) and `~/Library/Application Support/SlideFlow Studio` (macOS) remain preserved (`deleteAppDataOnUninstall: false`).
