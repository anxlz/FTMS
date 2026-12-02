#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sdk = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME;
const webUrl = process.env.FTMS_WEB_URL;

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function run(command, args, options = {}) {
  execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });
}

function findFile(directory, predicate) {
  if (!existsSync(directory)) return null;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(target, predicate);
      if (found) return found;
    } else if (predicate(target)) {
      return target;
    }
  }
  return null;
}

if (!webUrl) throw new Error('FTMS_WEB_URL is required');
if (!/^https:\/\/[^/]/.test(webUrl))
  throw new Error('FTMS_WEB_URL must be an HTTPS production URL');

const keystoreBase64 = requireEnv('ANDROID_KEYSTORE_BASE64');
const keyAlias = requireEnv('ANDROID_KEY_ALIAS');
const keyPassword = requireEnv('ANDROID_KEY_PASSWORD');
const storePassword = process.env.ANDROID_STORE_PASSWORD?.trim() || keyPassword;
const versionCode = requireEnv('ANDROID_VERSION_CODE');
const tauri = JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const versionName = tauri.version;
if (!/^\d+$/.test(versionCode) || Number(versionCode) < 1) {
  throw new Error('ANDROID_VERSION_CODE must be a positive integer');
}

const temp = mkdtempSync(path.join(os.tmpdir(), 'ftms-android-'));
const keystore = path.join(temp, 'ftms-release.jks');
try {
  writeFileSync(keystore, Buffer.from(keystoreBase64, 'base64'));
  if (statSync(keystore).size === 0) throw new Error('Decoded Android keystore is empty');

  process.env.ANDROID_KEYSTORE_PATH = keystore;
  process.env.ANDROID_KEY_ALIAS = keyAlias;
  process.env.ANDROID_KEY_PASSWORD = keyPassword;
  process.env.ANDROID_STORE_PASSWORD = storePassword;
  process.env.ANDROID_VERSION_CODE = versionCode;
  process.env.ANDROID_VERSION_NAME = versionName;

  run('pnpm', ['android:init'], { env: process.env });

  const gradleFile = path.join(root, 'src-tauri', 'gen', 'android', 'app', 'build.gradle.kts');
  if (!existsSync(gradleFile)) throw new Error(`Generated Gradle file not found: ${gradleFile}`);

  let gradle = readFileSync(gradleFile, 'utf8');
  if (!gradle.includes('create("release")')) {
    const signing = `\n    signingConfigs {\n        create("release") {\n            val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")\n                ?: throw GradleException("ANDROID_KEYSTORE_PATH is required")\n            storeFile = file(keystorePath)\n            storePassword = System.getenv("ANDROID_STORE_PASSWORD")\n                ?: throw GradleException("ANDROID_STORE_PASSWORD is required")\n            keyAlias = System.getenv("ANDROID_KEY_ALIAS")\n                ?: throw GradleException("ANDROID_KEY_ALIAS is required")\n            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")\n                ?: throw GradleException("ANDROID_KEY_PASSWORD is required")\n        }\n    }\n`;
    gradle = gradle.replace(/(\n\s*buildTypes\s*\{)/, `${signing}$1`);
  }
  gradle = gradle.replace(
    /(\n\s*getByName\("release"\)\s*\{)/,
    '$1\n            signingConfig = signingConfigs.getByName("release")',
  );
  gradle = gradle.replace(
    /versionCode\s*=\s*\d+/g,
    'versionCode = (System.getenv("ANDROID_VERSION_CODE")?.toIntOrNull() ?: 1)',
  );
  gradle = gradle.replace(
    /versionName\s*=\s*"[^"]*"/g,
    'versionName = (System.getenv("ANDROID_VERSION_NAME") ?: "0.8.0")',
  );
  writeFileSync(gradleFile, gradle);

  run('pnpm', ['android:build'], { env: process.env });

  const output = path.join(root, 'src-tauri', 'gen', 'android', 'app', 'build', 'outputs', 'apk');
  const unsigned = findFile(
    output,
    (file) =>
      file.endsWith('.apk') &&
      file.includes('universal') &&
      file.includes('release') &&
      !file.includes('signed'),
  );
  if (!unsigned) throw new Error('Universal release APK not found');

  if (!sdk) throw new Error('ANDROID_SDK_ROOT or ANDROID_HOME is required');
  const buildTools = path.join(sdk, 'build-tools');
  if (!existsSync(buildTools)) throw new Error(`Android build-tools not found at ${buildTools}`);
  const toolVersion = readdirSync(buildTools)
    .filter((entry) => /^\d+\.\d+\.\d+$/.test(entry))
    .sort()
    .at(-1);
  if (!toolVersion) throw new Error('No Android build-tools version was found');
  const tools = path.join(buildTools, toolVersion);
  const zipalign = path.join(tools, process.platform === 'win32' ? 'zipalign.exe' : 'zipalign');
  const apksigner = path.join(tools, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
  const aapt = path.join(tools, process.platform === 'win32' ? 'aapt.exe' : 'aapt');

  const aligned = path.join(temp, 'aligned.apk');
  run(zipalign, ['-P', '16', '-f', '4', unsigned, aligned]);
  run(zipalign, ['-c', '-P', '16', '4', aligned]);

  const signed = path.join(path.dirname(unsigned), 'app-universal-release-signed.apk');
  run(apksigner, [
    'sign',
    '--ks',
    keystore,
    '--ks-key-alias',
    keyAlias,
    '--ks-pass',
    `pass:${storePassword}`,
    '--key-pass',
    `pass:${keyPassword}`,
    '--out',
    signed,
    aligned,
  ]);
  run(apksigner, ['verify', '--verbose', '--print-certs', signed]);
  run(zipalign, ['-c', '-P', '16', '4', signed]);

  const badging = execFileSync(aapt, ['dump', 'badging', signed], { encoding: 'utf8' });
  const tauriVersion = process.env.ANDROID_VERSION_NAME;
  const tauri = JSON.parse(readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  if (!badging.includes(`package: name='${tauri.identifier}'`)) {
    throw new Error(`Unexpected package name in ${signed}`);
  }
  if (!badging.includes(`versionCode='${versionCode}'`)) {
    throw new Error(`Unexpected versionCode in ${signed}`);
  }
  if (
    !badging.includes(`versionName='${tauriVersion}'`) &&
    !badging.includes(`versionName='${tauri.version}'`)
  ) {
    throw new Error(`Unexpected versionName in ${signed}`);
  }
  if (!badging.includes("sdkVersion:'24'")) {
    throw new Error(`Expected minSdkVersion 24 in ${signed}`);
  }
  if (!badging.includes("targetSdkVersion:'35'")) {
    throw new Error(`Expected targetSdkVersion 35 in ${signed}`);
  }

  process.stdout.write(`Verified release APK: ${signed}\n`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
