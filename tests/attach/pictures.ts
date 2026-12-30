// The smallest pictures of each kind the tests need.
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

export const BMP = (() => {
  const b = Buffer.alloc(58);
  b.write("BM");
  for (const [value, at] of [[58, 2], [54, 10], [40, 14], [1, 18], [1, 22]] as const) b.writeUInt32LE(value, at);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  return b;
})();

export const TIFF = (() => {
  const entries = [[256, 3, 1], [257, 3, 1], [258, 3, 8], [259, 3, 1], [262, 3, 1], [273, 4, 122], [277, 3, 1], [278, 3, 1], [279, 4, 1]] as const;
  const b = Buffer.alloc(123);
  b.write("II");
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(entries.length, 8);
  entries.forEach(([tag, type, value], i) => {
    const at = 10 + i * 12;
    b.writeUInt16LE(tag, at);
    b.writeUInt16LE(type, at + 2);
    b.writeUInt32LE(1, at + 4);
    b.writeUInt32LE(value, at + 8);
  });
  return b;
})();
