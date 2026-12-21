// TEST HELPER ONLY: builds throw-away X.509 certificates (ECDSA P-256) with node:crypto and hand-made DER, so that the trust tools can be
// tested against a local TLS server without openssl and without any committed key. Keys live in memory only; nothing is written by this file.
import { generateKeyPairSync, createPrivateKey, sign, randomBytes, X509Certificate } from 'node:crypto';

const len = (n) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const oid = (hex) => tlv(0x06, Buffer.from(hex, 'hex'));
const int = (buf) => { let b = Buffer.from(buf); while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return tlv(0x02, b); };
const utc = (d) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const name = (cn) => seq(tlv(0x31, seq(oid('550403'), tlv(0x0c, Buffer.from(cn)))));
const ALG = seq(oid('2a8648ce3d040302'));   // ecdsa-with-SHA256

export function newKey() { return generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); }

/** opts: { cn, key, issuerCn, issuerKey, ca, notBefore, notAfter, dns[], ip4[] } -> PEM */
export function makeCert(o) {
  const nb = o.notBefore ?? new Date(Date.now() - 3600e3), na = o.notAfter ?? new Date(Date.now() + 86400e3);
  const exts = [];
  exts.push(seq(oid('551d13'), tlv(0x01, Buffer.from([0xff])), tlv(0x04, o.ca ? seq(tlv(0x01, Buffer.from([0xff]))) : seq())));
  exts.push(seq(oid('551d0f'), tlv(0x01, Buffer.from([0xff])), tlv(0x04, o.ca ? Buffer.from('03020106', 'hex') : Buffer.from('03020780', 'hex'))));
  if (!o.ca) {
    const names = [...(o.dns ?? []).map((d) => tlv(0x82, Buffer.from(d))), ...(o.ip4 ?? []).map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number))))];
    exts.push(seq(oid('551d11'), tlv(0x04, seq(...names))));
    exts.push(seq(oid('551d25'), tlv(0x04, seq(oid('2b06010505070301')))));
  }
  const spki = o.key.publicKey.export({ type: 'spki', format: 'der' });
  const tbs = seq(tlv(0xa0, int(Buffer.from([2]))), int(randomBytes(8)), ALG, name(o.issuerCn ?? o.cn), seq(utc(nb), utc(na)), name(o.cn), spki, tlv(0xa3, seq(...exts)));
  const sig = sign('sha256', tbs, createPrivateKey(o.issuerKey ? o.issuerKey.privateKey.export({ type: 'pkcs8', format: 'pem' }) : o.key.privateKey.export({ type: 'pkcs8', format: 'pem' })));
  const der = seq(tbs, ALG, tlv(0x03, Buffer.from([0]), sig));
  const pem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  new X509Certificate(pem);   // throws when the DER is malformed
  return { pem, der, key: o.key };
}
export const keyPem = (k) => k.privateKey.export({ type: 'pkcs8', format: 'pem' });
