// Job-local: allow cleartext HTTP to 10.0.2.2 (the emulator's alias of the runner) in the PREBUILT android project only.
// Release builds block cleartext by default. app.json is never touched. Usage: node patch-android.mjs <android dir>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const NSC = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`;

export function patchManifest(xml) {
  if (/android:networkSecurityConfig=/.test(xml)) throw new Error('manifest already has a networkSecurityConfig: not overwriting it');
  if (/android:usesCleartextTraffic="true"/.test(xml)) throw new Error('manifest already allows cleartext for every host');
  const out = xml.replace(/<application\b/, '<application android:networkSecurityConfig="@xml/network_security_config"');
  if (out === xml) throw new Error('no <application> element in the manifest');
  return out;
}

export function patchAndroid(androidDir) {
  const mf = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
  const xmlDir = path.join(androidDir, 'app/src/main/res/xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  fs.writeFileSync(path.join(xmlDir, 'network_security_config.xml'), NSC);
  fs.writeFileSync(mf, patchManifest(fs.readFileSync(mf, 'utf8')));
  return 'cleartext allowed for 10.0.2.2 only (network_security_config.xml, base-config stays false)';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(patchAndroid(path.resolve(process.argv[2])));
