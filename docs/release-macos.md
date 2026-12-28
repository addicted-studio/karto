# macOS arm64 release

Karto is packaged for Apple silicon. Without the variables below the build is unsigned and runs only on the Mac that made it. This repository contains no certificates, API keys or passwords, and none may be committed.

`npm run package:mac` builds only the unsigned bundle, `release/mac-arm64/Karto.app`. `npm run verify:release` deletes `release/`, builds the `.app`, the `.dmg` and the `.zip`, checks them, and prints `ok` or `fail: …`. It refuses to run on Linux or on Intel.

## A release

1. Raise the version in `package.json` and `src/shared/version.ts` (a test checks they match) and add it to `CHANGELOG.md`.
2. After a dependency change run `node scripts/third-party-notices.mjs`.
3. Build, sign and notarize:

```sh
export FLOW_MAC_SIGN=1 FLOW_MAC_NOTARIZE=1
export CSC_NAME='Your Name (TEAMID)'
export APPLE_API_KEY="$HOME/path/to/AuthKey_KEYID.p8" APPLE_API_KEY_ID=KEYID APPLE_API_ISSUER=ISSUER-UUID
npm run verify:release
```

`CSC_NAME` is the certificate name without the `Developer ID Application:` prefix. When the certificate is not in the login keychain, set `CSC_LINK` (the `.p12`) and `CSC_KEY_PASSWORD`. Instead of the API key, notarization also takes `APPLE_KEYCHAIN_PROFILE`, a profile saved with `xcrun notarytool store-credentials`, or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`.

The app is not sandboxed: it opens a folder the person picks and starts agent CLIs. The entitlements allow JIT and unsigned executable memory (Electron and V8) and turn off library validation (native modules).

## Updates

The app reads `https://karto.my/updates/latest-mac.yml` 15 seconds after start, every six hours, and on Karto › Check for Updates. A newer version downloads in the background and installs when Karto quits. Once it is downloaded, a notice in the sidebar offers Restart and links to the release page of that version, so publish the release with its notes. macOS accepts it only when it is signed by the same developer as the installed app.

The builder uploads nothing. The files go into a GitHub release of this repository, tagged `v<version>`, and `karto.my/updates` and `karto.my/download` redirect there:

```sh
cp release/Karto-<version>-arm64.dmg release/Karto.dmg
gh release create v<version> --draft --title "Karto <version>" --notes-file notes.md release/Karto.dmg release/Karto-<version>-arm64-mac.zip release/Karto-<version>-arm64-mac.zip.blockmap release/latest-mac.yml
```

Check the draft, then publish it, not as a pre-release: the redirects follow the latest release. Keep the older releases. The app asks for the previous `.blockmap` to download only what changed.

The repository has to be public for this. Until the address answers, a background check fails silently and a check from the menu says so.

## What is checked

`latest-mac.yml` is for this version, and the app carries the update address. A signed build passes `codesign --verify --deep --strict`; a notarized one also passes `stapler validate` and Gatekeeper (`spctl`), and its disk image is signed, notarized and stapled too.

Then the packaged app runs with `--smoke`, in its own settings folder. It writes a file through the atomic rename, runs a search in the indexer process, sees a file created outside the app, runs the bundled Claude CLI, and starts the MCP server. It prints a `FLOW_SMOKE` JSON line. Afterwards the native modules are rebuilt for the system Node so `npm test` still works.
