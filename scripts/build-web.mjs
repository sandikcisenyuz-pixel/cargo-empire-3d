import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
// Internal build only. Preserve UMP phase and numeric code without exposing device data.
const executor = path.join(ROOT,'node_modules/@capacitor-community/admob/ios/Sources/AdMobPlugin/Consent/ConsentExecutor.swift');
const oldSwift = fs.readFileSync(executor,'utf8');
if (!oldSwift.includes('UMP INFO ')) {
  const updated = oldSwift.replace('if error != nil {','if let umpError = error {')
    .replace('call.reject("Request consent info failed")','call.reject("UMP INFO " + String((umpError as NSError).code))')
    .replace('call.reject("Request consent info failed")','call.reject("UMP FORM " + String((error as NSError).code))');
  if (!updated.includes('let umpError = error') || !updated.includes('UMP FORM ')) throw Error('Check UMP plugin version');
  fs.writeFileSync(executor,updated);
}
const OUT_DIR = path.join(ROOT, 'www');

function ensureCleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(srcRel, dstRel = srcRel) {
  const src = path.join(ROOT, srcRel);
  const dst = path.join(OUT_DIR, dstRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

async function main() {
  ensureCleanDir(OUT_DIR);

  // 1. Copy & adapt index.html for offline-safe native Capacitor bundle
  // Strip external CrazyGames SDK script tag so iOS app never depends on third-party web scripts.
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  html = html.replace(
    /\s*<script\s+src="https:\/\/sdk\.crazygames\.com\/crazygames-sdk-v3\.js"><\/script>\s*/gi,
    '\n'
  );
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html, 'utf8');

  // 2. Copy static engine & game files
  copyFile('lib/three.module.min.js');
  copyFile('src/game.js');
  copyFile('src/sdk.js');

  // 3. Bundle Capacitor + AdMob native bridge into a standalone browser ESM module
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/capacitor-bridge.js')],
    outfile: path.join(OUT_DIR, 'src/capacitor-bridge.js'),
    bundle: true,
    define: { INTERNAL_DEMO: 'true' },
    format: 'esm',
    platform: 'browser',
    target: ['safari15', 'ios15'],
    minify: true,
    sourcemap: false,
  });

  console.log('[build-web] Built Capacitor web bundle -> www/');
}

main().catch((err) => {
  console.error('[build-web] Failed:', err);
  process.exit(1);
});
