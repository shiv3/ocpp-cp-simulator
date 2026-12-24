import { describe, expect, it } from "vitest";

import { crc32, createStoredZip, readStoredZip } from "../zip";

const bytes = (s: string) => new TextEncoder().encode(s);
const MODIFIED = new Date("2026-03-04T05:06:08Z");

describe("crc32", () => {
  it("matches the CRC-32 (IEEE 802.3) check value of the ASCII digits 1..9", () => {
    expect(crc32(bytes("123456789"))).toBe(0xcbf43926);
  });

  it("is 0 for no data and stays unsigned", () => {
    expect(crc32(new Uint8Array())).toBe(0);
    expect(crc32(bytes("a"))).toBe(0xe8b7be43);
    expect(
      crc32(Uint8Array.from([0xff, 0xff, 0xff, 0xff])),
    ).toBeGreaterThanOrEqual(0);
  });
});

describe("createStoredZip / readStoredZip", () => {
  it("round-trips entries in order, with UTF-8 names and binary data", () => {
    const entries = [
      { name: "a.txt", data: bytes("hello") },
      { name: "dir/日本語.json", data: bytes('{"k":1}') },
      { name: "empty", data: new Uint8Array() },
      { name: "bin", data: Uint8Array.from([0, 1, 2, 255, 254]) },
    ];
    const read = readStoredZip(createStoredZip(entries, MODIFIED));
    expect(read.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    read.forEach((e, i) => expect([...e.data]).toEqual([...entries[i].data]));
  });

  it("writes the ZIP signatures (local header, central directory, end record)", () => {
    const zip = createStoredZip([{ name: "a", data: bytes("x") }], MODIFIED);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    // One entry, stored (method 0), UTF-8 flag set.
    expect(view.getUint16(zip.length - 22 + 10, true)).toBe(1);
    expect(view.getUint16(8, true)).toBe(0);
    expect(view.getUint16(6, true) & 0x0800).toBe(0x0800);
  });

  it("stamps the modification time in MS-DOS format, 2 s resolution", () => {
    const zip = createStoredZip([{ name: "a", data: bytes("x") }], MODIFIED);
    const view = new DataView(zip.buffer);
    const time = view.getUint16(10, true);
    const date = view.getUint16(12, true);
    expect({ h: time >> 11, m: (time >> 5) & 63, s: (time & 31) * 2 }).toEqual({
      h: 5,
      m: 6,
      s: 8,
    });
    expect({
      y: (date >> 9) + 1980,
      mo: (date >> 5) & 15,
      d: date & 31,
    }).toEqual({ y: 2026, mo: 3, d: 4 });
  });

  it("clamps the year to the MS-DOS range", () => {
    const early = createStoredZip(
      [{ name: "a", data: bytes("x") }],
      new Date("1970-01-01T00:00:00Z"),
    );
    expect((new DataView(early.buffer).getUint16(12, true) >> 9) + 1980).toBe(
      1980,
    );
    const late = createStoredZip(
      [{ name: "a", data: bytes("x") }],
      new Date("2200-01-01T00:00:00Z"),
    );
    expect((new DataView(late.buffer).getUint16(12, true) >> 9) + 1980).toBe(
      2107,
    );
  });

  it("makes an archive of no entries that reads back empty", () => {
    expect(readStoredZip(createStoredZip([], MODIFIED))).toEqual([]);
  });

  it("reads a view into a larger buffer", () => {
    const zip = createStoredZip([{ name: "a", data: bytes("xyz") }], MODIFIED);
    const padded = new Uint8Array(zip.length + 10);
    padded.set(zip, 5);
    const read = readStoredZip(padded.subarray(5, 5 + zip.length));
    expect(new TextDecoder().decode(read[0].data)).toBe("xyz");
  });
});

describe("readStoredZip integrity checks", () => {
  const zip = () =>
    createStoredZip([{ name: "a.txt", data: bytes("hello world") }], MODIFIED);

  it("throws when a data byte was changed (CRC mismatch)", () => {
    const z = zip();
    z[30 + "a.txt".length] ^= 0xff;
    expect(() => readStoredZip(z)).toThrow(/CRC mismatch in a\.txt/);
  });

  it("throws when the end of central directory is missing", () => {
    expect(() => readStoredZip(zip().subarray(0, 40))).toThrow(
      /no end of central directory/,
    );
    expect(() => readStoredZip(new Uint8Array(10))).toThrow(
      /no end of central directory/,
    );
  });

  it("throws on a damaged central directory entry", () => {
    const z = zip();
    const view = new DataView(z.buffer);
    const start = view.getUint32(z.length - 22 + 16, true);
    view.setUint32(start, 0, true);
    expect(() => readStoredZip(z)).toThrow(/bad central directory entry/);
  });

  it("throws on a compressed entry instead of returning garbage", () => {
    const z = zip();
    const view = new DataView(z.buffer);
    const start = view.getUint32(z.length - 22 + 16, true);
    view.setUint16(start + 10, 8, true);
    expect(() => readStoredZip(z)).toThrow(/a\.txt is compressed/);
  });

  it("throws on a damaged local header", () => {
    const z = zip();
    new DataView(z.buffer).setUint32(0, 0, true);
    expect(() => readStoredZip(z)).toThrow(/bad local header for a\.txt/);
  });
});
