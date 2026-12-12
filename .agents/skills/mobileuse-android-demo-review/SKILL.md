---
name: mobileuse-android-demo-review
description: Generate or refresh an offline HTML review of MobileUse Android demo cases with emulator screenshots and muse tree YAML/JSON, including interactive modal states.
---

# MobileUse Android Demo Review

Use this skill when generating or updating the Android demo review HTML from the MobileUse repository.

Run the generator from the repository root. It writes the report to `e2e/mobileuse-android-demo-review.html` unless another path is passed:

```sh
node .agents/skills/mobileuse-android-demo-review/scripts/generate_report.mjs --device emulator-5554
```

Pass `--output <path>` to choose another destination.

The device must be an online Android emulator or device. By default, the generator builds the CLI and debug demo APK, installs the APK, captures all 42 cases, and adds interactive captures for A30 and A31. A30 covers the native Dialog. A31 covers Compose Popup and Dialog. Each interaction state is grouped under its case with the explanation and YAML/JSON output on the left and the matching screenshot on the right.

Use `--cases A30,A31` to capture selected cases during review. Use `--skip-build` only when the CLI bundle and APK already reflect the current source. The script releases its device lock and returns the demo to the case catalog when it finishes.

The HTML embeds screenshots and tree output, so it can be opened offline. Case titles, groups, and expected behavior are read from `DemoCases.kt`; update that source when the catalog changes.
