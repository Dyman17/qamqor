import { E7Point, COLLAR_MAX_VERTICES, COLLAR_MIN_VERTICES } from './polygon-simplify';

/**
 * QLC1: the collar configuration blob of docs/architecture/lora-protocol.md (draft, branch hardware-v1),
 * byte for byte the layout of `qc::buildConfigBlob` / `parseConfigBlob` in esp/core/qc_lora.cpp:
 *
 *   configVersion u32 | vertexCount u8 | N x (lat i32, lon i32) | boundaryMarginM u16 | validUntil u32 | policyFlags u8
 *
 * all little endian, lat/lon in 1e-7 degrees. Size 12 + 8N, N <= 64, so at most 524 bytes.
 */
export const BLOB_FORMAT = 'QLC1';
export const BLOB_FIXED_BYTES = 12;
export const MAX_BLOB_BYTES = BLOB_FIXED_BYTES + 8 * COLLAR_MAX_VERTICES; // 524

/** policyFlags bits (esp/core/qc_lora.h). Other bits must be 0. */
export const POLICY_SIGNALS_ENABLED = 1;
export const POLICY_MANUAL_MODE = 2;

export interface ConfigBlobFields {
  configVersion: number; // uint32
  vertices: E7Point[]; // 3..64
  boundaryMarginM: number; // uint16
  validUntil: number; // uint32, unix seconds, 0 = already expired
  policyFlags: number; // uint8, bits 0-1 only
}

const u32 = (n: number) => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

export function buildQlc1(f: ConfigBlobFields): Buffer {
  const n = f.vertices.length;
  if (n < COLLAR_MIN_VERTICES || n > COLLAR_MAX_VERTICES) throw new RangeError('vertex count out of range');
  if (!u32(f.configVersion) || !u32(f.validUntil)) throw new RangeError('uint32 field out of range');
  if (!Number.isInteger(f.boundaryMarginM) || f.boundaryMarginM < 0 || f.boundaryMarginM > 0xffff) throw new RangeError('boundaryMarginM out of range');
  if (!Number.isInteger(f.policyFlags) || f.policyFlags < 0 || (f.policyFlags & 0xfc) !== 0) throw new RangeError('policyFlags: reserved bits must be 0');
  const buf = Buffer.alloc(BLOB_FIXED_BYTES + 8 * n);
  buf.writeUInt32LE(f.configVersion, 0);
  buf.writeUInt8(n, 4);
  f.vertices.forEach((v, i) => {
    buf.writeInt32LE(v.lat, 5 + 8 * i);
    buf.writeInt32LE(v.lon, 9 + 8 * i);
  });
  const t = 5 + 8 * n;
  buf.writeUInt16LE(f.boundaryMarginM, t);
  buf.writeUInt32LE(f.validUntil, t + 2);
  buf.writeUInt8(f.policyFlags, t + 6);
  return buf;
}

/** Reference decoder (framing only; geometry is checked by the C++ parser in the cross-language test). */
export function parseQlc1(buf: Buffer): ConfigBlobFields {
  if (buf.length < BLOB_FIXED_BYTES || buf.length > MAX_BLOB_BYTES) throw new RangeError('length');
  const n = buf.readUInt8(4);
  if (n < COLLAR_MIN_VERTICES || n > COLLAR_MAX_VERTICES || buf.length !== BLOB_FIXED_BYTES + 8 * n) throw new RangeError('length');
  const vertices: E7Point[] = [];
  for (let i = 0; i < n; i++) vertices.push({ lat: buf.readInt32LE(5 + 8 * i), lon: buf.readInt32LE(9 + 8 * i) });
  const t = 5 + 8 * n;
  return {
    configVersion: buf.readUInt32LE(0),
    vertices,
    boundaryMarginM: buf.readUInt16LE(t),
    validUntil: buf.readUInt32LE(t + 2),
    policyFlags: buf.readUInt8(t + 6),
  };
}

let TABLE: Uint32Array | null = null;
/** CRC-32/ISO-HDLC (reflected 0xEDB88320, init and xorout 0xFFFFFFFF), as `qc::crc32`. */
export function crc32(data: Uint8Array): number {
  if (!TABLE) {
    TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      TABLE[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface BlobDto {
  format: 'QLC1';
  base64: string;
  sizeBytes: number;
  /** 8 lower-case hex digits */
  crc32: string;
}

export function toBlobDto(buf: Buffer): BlobDto {
  return { format: BLOB_FORMAT, base64: buf.toString('base64'), sizeBytes: buf.length, crc32: crc32(buf).toString(16).padStart(8, '0') };
}
