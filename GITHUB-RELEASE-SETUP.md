# GitHub Release & Repository Setup Guide (`sasagaber0-afk/MyRebo`)

---

## 1. Repository Configuration Summary

| Setting | Configured Value |
|---|---|
| GitHub Owner | `sasagaber0-afk` |
| Repository Name | `MyRebo` |
| URL | `https://github.com/sasagaber0-afk/MyRebo` |
| Visibility | **Public** (Verified via GitHub REST API — required so users can download updates anonymously without embedding PAT tokens) |
| Release Provider in `package.json` | `github` (`owner: "sasagaber0-afk"`, `repo: "MyRebo"`, `releaseType: "draft"`) |
| CI Verification Workflow | `.github/workflows/build-installers.yml` (`contents: read`) |
| Automated Release Workflow | `.github/workflows/release.yml` (tags `v*.*.*` & manual dispatch; `contents: write` scoped ONLY to `publish-release` job) |

---

## 2. Required GitHub Repository Settings (Verify Once in Browser)

Because local `gh` CLI authentication and repository admin settings were not authenticated during local setup, verify these on GitHub before your first push/release:

1. **Keep Repository Visibility Public:**
   - Do **not** set `sasagaber0-afk/MyRebo` to private if end users rely on in-app `electron-updater` updates (embedding PATs in client builds is insecure and forbidden).
2. **Enable GitHub Actions Release Creation Permission:**
   - Open `https://github.com/sasagaber0-afk/MyRebo/settings/actions`
   - Under **Workflow permissions**, confirm **Read and write permissions** (or allow workflow-scoped `contents: write` via `GITHUB_TOKEN`) is permitted.
   - Note: Built-in `${{ secrets.GITHUB_TOKEN }}` is used automatically by `.github/workflows/release.yml`; **never create or commit a personal PAT into source code**.

---

## 3. Optional Code-Signing Secrets (Add Later for Production Signing)

Workflows already work with **zero extra secrets** for unsigned draft QA releases. When ready for signed production releases, configure secrets under **Repository Settings -> Secrets and variables -> Actions**:

### Windows Authenticode Signing (Recommended for Production)
- `WIN_CSC_LINK`: Base64-encoded `.pfx` / `.p12` code-signing certificate.
- `WIN_CSC_KEY_PASSWORD`: Certificate password.

### macOS Developer ID + Notarization (Required for macOS In-App Auto-Update)
- `MAC_CSC_LINK`: Base64-encoded Developer ID Application `.p12`.
- `MAC_CSC_KEY_PASSWORD`: `.p12` password.
- `APPLE_ID`: Apple Developer email.
- `APPLE_APP_SPECIFIC_PASSWORD`: App-specific password from `appleid.apple.com`.
- `APPLE_TEAM_ID`: 10-character Apple Team ID.

> **Important Future Signing Override (`package.json`):** `build.mac.identity` in `package.json` is currently pinned to `null` so unsigned local and CI builds do not fail without an Apple Developer ID certificate (keeping unsigned macOS in honest `manual-dmg` fallback mode). When you add the Apple signing secrets above to enable automatic Squirrel.Mac in-app installation on macOS, remove `"identity": null` from `package.json` `build.mac` (or pass `-c.mac.identity="Developer ID Application: <Your Team>"` in the `electron-builder` command) and update the corresponding `build.mac` equality check in `tests/windowsMainUtils.test.ts`.

---

## 4. Safe First-Push Strategy (Before Publishing Any Release)

Important Git history note discovered during audit:
- Remote `origin/main` currently holds GitHub's auto-created commit `23be500` (`Initial commit`, `8`-byte `README.md`).
- Local `main` and tag `baseline-macos` point to `15bd0cc`, and active development sits on `feat/windows-migration`.
- **Never force-push (`git push --force`) or delete `baseline-macos`.**

When explicitly authorized to initialize GitHub Actions on the remote:
1. Authenticate local Git / `gh` CLI cleanly (SSH key, credential helper, or `gh auth login`).
2. Push development branch and baseline tag without touching remote `main`:
   ```bash
   git push -u origin feat/windows-migration
   git push origin baseline-macos
   ```
3. Reconcile `main` separately when ready (for example via a dedicated merge with `--allow-unrelated-histories` preserving SlideFlow Studio's `README.md`, leaving `baseline-macos` intact at `15bd0cc`).
4. Push a version tag (`v2.0.0` or `v2.0.1`) ONLY when ready to trigger `.github/workflows/release.yml` (which creates a **Draft** release by default).
5. Verify uploaded artifacts + `latest.yml` + `.blockmap` + `latest-mac.yml` on GitHub and click **Publish release** manually.
