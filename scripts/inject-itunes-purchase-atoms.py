#!/usr/bin/env python3
"""Inject synthetic iTunes-purchase atoms into an .m4a ilst for detector tests.

ffmpeg cannot write cnID/atID/sfID/apID/purd, so this appends them to
moov/udta/meta/ilst and fixes the ancestor box sizes. Values are dummies
(apID is a fake account string) — the app must only ever report that such
atoms exist, never their values.

Usage: inject-itunes-purchase-atoms.py <in.m4a> <out.m4a>
"""
import struct
import sys


def box(typ: bytes, payload: bytes) -> bytes:
    return struct.pack(">I4s", 8 + len(payload), typ) + payload


def data_atom(type_indicator: int, value: bytes) -> bytes:
    # 'data' atom: type indicator (1=utf8, 13=jpeg, 21=signed int) + locale
    return box(b"data", struct.pack(">II", type_indicator, 0) + value)


def purchase_atoms() -> bytes:
    atoms = [
        box(b"cnID", data_atom(21, struct.pack(">I", 123456789))),   # catalog id
        box(b"atID", data_atom(21, struct.pack(">I", 987654321))),   # artist id
        box(b"plID", data_atom(21, struct.pack(">Q", 555000111))),   # playlist id
        box(b"sfID", data_atom(21, struct.pack(">I", 143441))),      # storefront id
        box(b"apID", data_atom(1, b"test-account@example.invalid")),  # account (dummy)
        box(b"purd", data_atom(1, b"2024-01-15 12:00:00")),          # purchase date
    ]
    return b"".join(atoms)


def find_box(data: bytes, start: int, end: int, wanted: bytes):
    pos = start
    while pos + 8 <= end:
        size, typ = struct.unpack(">I4s", data[pos:pos + 8])
        if size == 1:
            size = struct.unpack(">Q", data[pos + 8:pos + 16])[0]
        elif size == 0:
            size = end - pos
        if typ == wanted:
            return pos, size
        pos += size
    raise ValueError(f"box {wanted!r} not found")


def main() -> None:
    src, dst = sys.argv[1], sys.argv[2]
    data = bytearray(open(src, "rb").read())
    moov_pos, moov_size = find_box(data, 0, len(data), b"moov")
    udta_pos, udta_size = find_box(data, moov_pos + 8, moov_pos + moov_size, b"udta")
    meta_pos, meta_size = find_box(data, udta_pos + 8, udta_pos + udta_size, b"meta")
    ilst_pos, ilst_size = find_box(data, meta_pos + 12, meta_pos + meta_size, b"ilst")

    extra = purchase_atoms()
    insert_at = ilst_pos + ilst_size
    data[insert_at:insert_at] = extra
    for pos, size in [(ilst_pos, ilst_size), (meta_pos, meta_size),
                      (udta_pos, udta_size), (moov_pos, moov_size)]:
        struct.pack_into(">I", data, pos, size + len(extra))
    open(dst, "wb").write(data)
    print(f"wrote {dst} (+{len(extra)} bytes of purchase atoms)")


if __name__ == "__main__":
    main()
