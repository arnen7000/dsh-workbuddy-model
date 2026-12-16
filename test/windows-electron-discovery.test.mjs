// Windows Electron discovery regression suite.
//
// WorkBuddy 5.12.x moved the runnable Electron from `<root>\workbuddy.exe` to
// `<root>\versions\<version>\workbuddy-app.exe`, while registry DisplayIcon
// keeps pointing at the root launcher. These tests use only synthetic temp
// dirs and neutral placeholder paths — no machine-specific absolute paths.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  WorkBuddyAtRestKeyProvider,
  inspectWindowsElectronCandidate as inspectCandidate,
  parseWindowsRegistryOutput,
} from "../lib/host-heartbeat-SJaZ33tR.js";

const CN_PRODUCT = {
  productName: "WorkBuddy",
  envVar: "WORKBUDDY_ELECTRON_BIN",
  macOS: { bundleId: "com.example.invalid" },
  windows: {
    displayNamePattern: /^WorkBuddy$/u,
    exeBasename: "workbuddy.exe",
  },
};

/** Build a fake install tree; returns the root path. */
function makeRoot(prefix = "wbm-discovery-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Mark a fake exe executable. Linux runners need this for X_OK checks. */
function markExecutable(file) {
  try { chmodSync(file, 0o755); } catch {}
  return file;
}

/** Create a legacy layout: `<root>\workbuddy.exe` + version + resources. */
function makeLegacyInstall(root, version = "5.8.4") {
  const exe = join(root, "workbuddy.exe");
  writeFileSync(exe, "fake-binary");
  markExecutable(exe);
  writeFileSync(join(root, "version"), version);
  mkdirSync(join(root, "resources"));
  writeFileSync(join(root, "resources", "app.asar"), "fake-asar");
  return join(root, "workbuddy.exe");
}

/** Create a versioned layout folder under `<root>\versions\<version>`. */
function makeVersionFolder(root, version) {
  const folder = join(root, "versions", version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "workbuddy-app.exe"), "fake-binary");
  markExecutable(join(folder, "workbuddy-app.exe"));
  writeFileSync(join(folder, "version"), "37.10.3-43"); // at-rest Electron version, not the client version
  mkdirSync(join(folder, "resources"));
  writeFileSync(join(folder, "resources", "app.asar"), "fake-asar");
  return join(folder, "workbuddy-app.exe");
}

/** Root launcher (DisplayIcon target) for a versioned install. */
function makeLauncher(root) {
  const launcher = join(root, "WorkBuddy.exe");
  writeFileSync(launcher, "fake-launcher");
  markExecutable(launcher);
  return launcher;
}

/** Build a reg.exe-style document for one uninstall record. */
function registryDocument(displayIcon, installLocation) {
  const iconLine = displayIcon === undefined ? "" : `    DisplayIcon    REG_SZ    ${displayIcon}\r\n`;
  const locationLine = installLocation === undefined ? "" : `    InstallLocation    REG_SZ    ${installLocation}\r\n`;
  return `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{TEST}\r\n    DisplayName    REG_SZ    WorkBuddy\r\n${iconLine}${locationLine}`;
}

/** Resolve discovery with a stubbed registry source. */
async function discover(records, overrides = {}) {
  // Discovery must be isolated from any real WORKBUDDY_ELECTRON_BIN this
  // machine happens to set; the dedicated env-override test sets its own.
  const savedEnv = process.env.WORKBUDDY_ELECTRON_BIN;
  delete process.env.WORKBUDDY_ELECTRON_BIN;
  const provider = new WorkBuddyAtRestKeyProvider({
    product: CN_PRODUCT,
    discovery: "windows-workbuddy",
    platform: "win32",
    windowsTools: { queryUninstallRoot: async () => records },
    // Use a default path that does not exist so discovery must run.
    defaultElectronPath: join(tmpdir(), "wbm-definitely-missing-electric-path"),
    electronPath: overrides.electronPath,
  });
  try {
    return await provider.resolveElectronPath();
  } finally {
    if (savedEnv === undefined) delete process.env.WORKBUDDY_ELECTRON_BIN;
    else process.env.WORKBUDDY_ELECTRON_BIN = savedEnv;
  }
}

const winTest = process.platform === "win32" ? test : test.skip;

winTest("legacy layout: exe beside version + app.asar is still accepted", () => {
  const root = makeRoot();
  try {
    const exe = makeLegacyInstall(root);
    const result = inspectCandidate({ displayIcon: exe }, "win32", "workbuddy.exe");
    assert.ok(result && result.electronPath === exe, JSON.stringify(result));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("new versioned layout: launcher resolves to versions/<v>/workbuddy-app.exe", () => {
  const root = makeRoot();
  try {
    const launcher = makeLauncher(root);
    const expected = makeVersionFolder(root, "5.12.3");
    const result = inspectCandidate({ displayIcon: launcher }, "win32", "workbuddy.exe");
    assert.ok(result && result.electronPath === expected, JSON.stringify(result));
    assert.equal(result.version, "5.12.3");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("activation.record selects the healthy older folder over a higher version", () => {
  const root = makeRoot();
  try {
    const launcher = makeLauncher(root);
    const healthy = makeVersionFolder(root, "5.12.3");
    makeVersionFolder(root, "5.12.4");
    writeFileSync(join(root, "activation.record"), `state\nhealthy\n5.12.3\ncurrent\n5.12.4\n`);
    const result = inspectCandidate({ displayIcon: launcher }, "win32", "workbuddy.exe");
    assert.ok(result && result.electronPath === healthy, JSON.stringify(result));
    assert.equal(result.version, "5.12.3");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("no activation.record: highest numeric version folder wins", () => {
  const root = makeRoot();
  try {
    const launcher = makeLauncher(root);
    makeVersionFolder(root, "5.9.9");
    const highest = makeVersionFolder(root, "5.12.4");
    const result = inspectCandidate({ displayIcon: launcher }, "win32", "workbuddy.exe");
    assert.ok(result && result.electronPath === highest, JSON.stringify(result));
    assert.equal(result.version, "5.12.4");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("registry InstallLocation is parsed and can supply the install root", () => {
  const root = makeRoot();
  try {
    const launcher = join(root, "WorkBuddy.exe");
    writeFileSync(launcher, "fake-launcher");
    const expected = makeVersionFolder(root, "5.12.4");
    const parsed = parseWindowsRegistryOutput(registryDocument(`"${launcher}"`, root), /^WorkBuddy$/u);
    assert.equal(parsed.candidates.length, 1);
    assert.equal(parsed.candidates[0].installLocation, root);
    const result = inspectCandidate(parsed.candidates[0], "win32", "workbuddy.exe");
    assert.ok(result && result.electronPath === expected, JSON.stringify(result));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("discoverWindowsApp resolves the versioned layout end to end", async () => {
  const root = makeRoot();
  try {
    const launcher = makeLauncher(root);
    const expected = makeVersionFolder(root, "5.12.3");
    const resolved = await discover(registryDocument(`"${launcher}"`));
    assert.equal(resolved, expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("multiple versions under one root are not ambiguous", async () => {
  const root = makeRoot();
  try {
    const launcher = makeLauncher(root);
    makeVersionFolder(root, "5.12.3");
    const expected = makeVersionFolder(root, "5.12.4");
    // Two uninstall records for the same install, pointing at the same launcher.
    const resolved = await discover(registryDocument(`"${launcher}"`) + "\r\n" + registryDocument(`"${launcher}"`));
    assert.equal(resolved, expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("two genuinely distinct install roots remain ambiguous", async () => {
  const rootA = makeRoot();
  const rootB = makeRoot();
  try {
    const launcherA = makeLauncher(rootA);
    const launcherB = makeLauncher(rootB);
    makeVersionFolder(rootA, "5.12.3");
    makeVersionFolder(rootB, "5.12.3");
    const records = registryDocument(`"${launcherA}"`).replace("{TEST}", "{A}") + "\r\n" + registryDocument(`"${launcherB}"`).replace("{TEST}", "{B}");
    await assert.rejects(discover(records), (error) => error.reasonCode === "electron-binary-ambiguous");
  } finally {
    rmSync(rootA, { recursive: true, force: true });
    rmSync(rootB, { recursive: true, force: true });
  }
});

winTest("env override wins over discovery", async () => {
  const root = makeRoot();
  const override = makeRoot();
  try {
    const launcher = makeLauncher(root);
    makeVersionFolder(root, "5.12.3");
    const explicit = makeLegacyInstall(override);
    // Simulate the env var by letting the provider read it at construction.
    const savedEnv = process.env.WORKBUDDY_ELECTRON_BIN;
    process.env.WORKBUDDY_ELECTRON_BIN = explicit;
    try {
      const provider = new WorkBuddyAtRestKeyProvider({
        product: CN_PRODUCT,
        discovery: "windows-workbuddy",
        platform: "win32",
        windowsTools: { queryUninstallRoot: async () => registryDocument(`"${launcher}"`) },
      });
      const resolved = await provider.resolveElectronPath();
      assert.equal(resolved, explicit);
    } finally {
      if (savedEnv === undefined) delete process.env.WORKBUDDY_ELECTRON_BIN;
      else process.env.WORKBUDDY_ELECTRON_BIN = savedEnv;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(override, { recursive: true, force: true });
  }
});

winTest("existing invalid default launcher does not bypass registry discovery", async () => {
  // Production reproducer: atRestKeyProviderFor passes only {product, discovery},
  // and on Windows the default is %LOCALAPPDATA%\Programs\WorkBuddy\WorkBuddy.exe —
  // an executable launcher with no version/app.asar. It must not be returned just
  // because isExecutable() says yes; discovery must find the real versioned exe.
  const defaultRoot = makeRoot();
  const installRoot = makeRoot();
  try {
    const defaultLauncher = join(defaultRoot, "WorkBuddy.exe"); // executable, but no layout
    writeFileSync(defaultLauncher, "fake-launcher");
    const registryLauncher = makeLauncher(installRoot);
    const expected = makeVersionFolder(installRoot, "5.12.3");

    const savedEnv = process.env.WORKBUDDY_ELECTRON_BIN;
    delete process.env.WORKBUDDY_ELECTRON_BIN;
    try {
      const provider = new WorkBuddyAtRestKeyProvider({
        product: CN_PRODUCT,
        discovery: "windows-workbuddy",
        platform: "win32",
        windowsTools: { queryUninstallRoot: async () => registryDocument(`"${registryLauncher}"`) },
        defaultElectronPath: defaultLauncher, // existing + executable, but not an Electron app
      });
      const resolved = await provider.resolveElectronPath();
      assert.equal(resolved, expected);
      assert.notEqual(resolved, defaultLauncher);
    } finally {
      if (savedEnv === undefined) delete process.env.WORKBUDDY_ELECTRON_BIN;
      else process.env.WORKBUDDY_ELECTRON_BIN = savedEnv;
    }
  } finally {
    rmSync(defaultRoot, { recursive: true, force: true });
    rmSync(installRoot, { recursive: true, force: true });
  }
});

winTest("invalid explicit path errors instead of falling back to discovery", async () => {
  const root = makeRoot();
  try {
    const launcher = makeLauncher(root);
    makeVersionFolder(root, "5.12.3");
    const missing = join(makeRoot(), "not-there.exe");
    await assert.rejects(
      discover(registryDocument(`"${launcher}"`), { electronPath: missing }),
      (error) => error.reasonCode === "electron-path-invalid",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

winTest("not-found message mentions the versioned layout", async () => {
  const bad = join(makeRoot(), "Unknown.exe");
  await assert.rejects(
    discover(registryDocument(`"${bad}"`)),
    (error) => error.reasonCode === "electron-binary-not-found" && /versions\\<version>/u.test(error.message),
  );
});
