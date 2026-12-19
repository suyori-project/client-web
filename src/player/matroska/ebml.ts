// EBML uses a leading marker bit for variable-length sizes and track numbers.
// Element IDs include that bit. A size with all value bits set means unknown.
export type Bytes = Uint8Array<ArrayBuffer>;

export function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unsupported Matroska stream.");
}

export function vint(bytes: Bytes, offset = 0, id = false) {
  const first = bytes[offset];
  requireValid(first);
  const width = Math.clz32(first) - 23;
  requireValid(width <= (id ? 4 : 8) && offset + width <= bytes.length);
  const mask = 0xff >> width;
  let value = id ? first : first & mask;
  let unknown = !id && value === mask;
  for (let i = 1; i < width; i++) {
    const byte = bytes[offset + i]!;
    unknown &&= byte === 255;
    value = value * 256 + byte;
  }
  requireValid(unknown || Number.isSafeInteger(value));
  return { value: unknown ? -1 : value, width };
}

export function header(bytes: Bytes, offset = 0) {
  const id = vint(bytes, offset, true);
  const size = vint(bytes, offset + id.width);
  return {
    id: id.value,
    length: size.value,
    start: offset + id.width + size.width,
  };
}

export function* elements(bytes: Bytes, match?: number) {
  let count = 0;
  for (let offset = 0; offset < bytes.length;) {
    const { id, start, length } = header(bytes, offset);
    requireValid(
      ++count <= 150_000 && length >= 0 && start + length <= bytes.length,
    );
    const end = start + length;
    if (!match || match === id) {
      yield {
        id,
        data: bytes.subarray(start, end),
        raw: bytes.subarray(offset, end),
      };
    }
    offset = end;
  }
}

export function field(bytes: Bytes, id: number): Bytes | undefined {
  return elements(bytes, id).next().value?.data;
}

export function uint(bytes: Bytes | undefined, fallback = 0) {
  if (!bytes) return fallback;
  requireValid(bytes.length <= 8);
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  requireValid(Number.isSafeInteger(value));
  return value;
}

export function str(bytes?: Bytes) {
  return new TextDecoder().decode(bytes).replace(/\0+$/, "");
}

export function join(parts: Bytes[]) {
  const result = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0),
  );
  let pos = 0;
  for (const part of parts) {
    result.set(part, pos);
    pos += part.length;
  }
  return result;
}

export function element(id: number, parts: Bytes[]) {
  const key: number[] = [];
  for (let value = id; value; value >>>= 8) key.unshift(value & 255);
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  // Four bytes cover every bounded initialization segment and cluster.
  requireValid(size < 0xff_ff_fff);
  return join([
    Uint8Array.of(...key, 0x10 | (size >>> 24), size >>> 16, size >>> 8, size),
    ...parts,
  ]);
}
