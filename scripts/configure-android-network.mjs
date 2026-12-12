import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifestPath = join(root, 'src-tauri/gen/android/app/src/main/AndroidManifest.xml');
const securityConfigPath = join(root, 'src-tauri/gen/android/app/src/main/res/xml/network_security_config.xml');
const securityConfigTemplatePath = join(root, 'src-tauri/android/app/src/main/res/xml/network_security_config.xml');

let manifest;
try {
  manifest = await readFile(manifestPath, 'utf8');
} catch {
  throw new Error('Android project not initialized. Run `npm run android:init` first.');
}

if (!manifest.includes('<application')) {
  throw new Error('Generated AndroidManifest.xml has no application element.');
}

manifest = manifest.replace(/<application\b([^>]*)>/, (_match, attributes) => {
  let updated = attributes;
  if (!/\bandroid:usesCleartextTraffic=/.test(updated)) {
    updated += ' android:usesCleartextTraffic="true"';
  }
  if (!/\bandroid:networkSecurityConfig=/.test(updated)) {
    updated += ' android:networkSecurityConfig="@xml/network_security_config"';
  }
  return `<application${updated}>`;
});

await writeFile(manifestPath, manifest);
await mkdir(dirname(securityConfigPath), { recursive: true });
await writeFile(securityConfigPath, await readFile(securityConfigTemplatePath, 'utf8'));
