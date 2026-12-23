import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(__dirname, 'cmega_kernel.wasm');

function uleb128(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0);
  return bytes;
}

function sleb128(value) {
  const bytes = [];
  let v = value | 0;
  let more = true;
  while (more) {
    let byte = v & 0x7f;
    v >>= 7;
    const signBit = (byte & 0x40) !== 0;
    if ((v === 0 && !signBit) || (v === -1 && signBit)) more = false;
    else byte |= 0x80;
    bytes.push(byte);
  }
  return bytes;
}

function str(s) {
  const buf = Buffer.from(s, 'utf8');
  return [...uleb128(buf.length), ...buf];
}
function vec(items) { return [...uleb128(items.length), ...items.flat()]; }
function section(id, payload) { return [id, ...uleb128(payload.length), ...payload]; }
function funcType(params, results) { return [0x60, ...vec(params.map((p) => [p])), ...vec(results.map((r) => [r]))]; }
function funcBody(locals, bodyBytes) {
  const payload = [...vec(locals), ...bodyBytes, 0x0b];
  return [...uleb128(payload.length), ...payload];
}

const I32 = 0x7f;
const VOID = 0x40;

const typeSection = section(1, vec([
  funcType([], [I32]),
  funcType([I32, I32], [I32]),
  funcType([I32], []),
  funcType([I32], [I32]),
  funcType([], []),
]));

const funcSection = section(3, vec([[0], [0], [1], [1], [2], [0], [3], [0], [4]]));

const globalSection = section(6, vec([
  [I32, 0x01, 0x41, ...sleb128(0), 0x0b],
  [I32, 0x01, 0x41, ...sleb128(0), 0x0b],
  [I32, 0x01, 0x41, ...sleb128(2), 0x0b],
]));

const exportNames = [
  'cmega_version_major', 'cmega_version_minor', 'cmega_checksum',
  'cmega_filter_match', 'cmega_status_set', 'cmega_status_get',
  'cmega_cmd_push', 'cmega_cmd_count', 'cmega_reset',
];
const exportSection = section(7, vec(exportNames.map((name, idx) => [...str(name), 0x00, ...uleb128(idx)])));

const codeSection = section(10, vec([
  funcBody([], [0x41, ...sleb128(2)]),
  funcBody([], [0x41, ...sleb128(1)]),
  funcBody([], [0x20, 0x00, 0x20, 0x01, 0x41, ...sleb128(0xff), 0x71, 0x73, 0x41, ...sleb128(16777619), 0x6c]),
  funcBody([], [0x20, 0x00, 0x20, 0x01, 0x71, 0x20, 0x01, 0x46]),
  funcBody([], [0x20, 0x00, 0x41, ...sleb128(5), 0x4d, 0x04, VOID, 0x20, 0x00, 0x24, 0x00, 0x0b]),
  funcBody([], [0x23, 0x00]),
  funcBody([], [0x20, 0x00, 0x24, 0x02, 0x23, 0x01, 0x41, ...sleb128(120), 0x49, 0x04, VOID, 0x23, 0x01, 0x41, ...sleb128(1), 0x6a, 0x24, 0x01, 0x0b, 0x23, 0x01]),
  funcBody([], [0x23, 0x01]),
  funcBody([], [0x41, ...sleb128(0), 0x24, 0x00, 0x41, ...sleb128(0), 0x24, 0x01, 0x41, ...sleb128(2), 0x24, 0x02]),
]));

const wasmBytes = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  ...typeSection, ...funcSection, ...globalSection, ...exportSection, ...codeSection,
]);

if (!WebAssembly.validate(wasmBytes)) {
  throw new Error('WASM не пройшов WebAssembly.validate()');
}

fs.writeFileSync(OUT_FILE, wasmBytes);
console.log(`OK: ${OUT_FILE} (${wasmBytes.byteLength} bytes, valid WebAssembly v1)`);