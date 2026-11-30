"""Verify preset identities and derive the playable MIDI key ranges from the SF2 zones."""
import argparse
import hashlib
import json
import struct
from pathlib import Path

CATALOG = Path(__file__).resolve().parents[1] / "shared/arrangement/generaluser-gs.json"


def chunks(data):
    offset = 0
    while offset + 8 <= len(data):
        name, size = struct.unpack_from("<4sI", data, offset)
        end = offset + 8 + size
        if end > len(data):
            raise ValueError("Truncated SF2 chunk")
        yield name, data[offset + 8:end]
        offset = end + (size & 1)


def zone_keys(headers, bags, generators, linked_generator):
    result = []
    for start, stop in zip(headers, headers[1:]):
        parent, children = set(range(128)), []
        for i in range(start, stop):
            values = dict(generators[bags[i]:bags[i + 1]])
            span = values.get(43, 127 << 8)
            keys = set(range(span & 255, (span >> 8) + 1))
            if linked_generator in values:
                children.append((values[linked_generator], keys))
            else:
                parent &= keys
        result.append([(linked, keys & parent) for linked, keys in children])
    return result


def ranges(keys):
    result = []
    for key in sorted(keys):
        if result and key == result[-1][1] + 1:
            result[-1][1] = key
        else:
            result.append([key, key])
    return result


def scan(data):
    if data[:4] != b"RIFF" or data[8:12] != b"sfbk":
        raise ValueError("Expected an SF2 soundbank")
    (payload,) = [body[4:] for name, body in chunks(data[12:]) if name == b"LIST" and body[:4] == b"pdta"]
    tables = dict(chunks(payload))
    presets = list(struct.iter_unpack("<20sHHHIII", tables[b"phdr"]))
    instruments = list(struct.iter_unpack("<20sH", tables[b"inst"]))

    def bags(name):
        return [n for n, _ in struct.iter_unpack("<HH", tables[name])]

    def gen(name):
        return list(struct.iter_unpack("<HH", tables[name]))

    preset_zones = zone_keys([p[3] for p in presets], bags(b"pbag"), gen(b"pgen"), 41)
    instrument_zones = zone_keys([i[1] for i in instruments], bags(b"ibag"), gen(b"igen"), 53)
    return {
        (preset[2], preset[1]): ranges(set().union(*(
            patch_keys & sample_keys for instrument, patch_keys in zones
            for _, sample_keys in instrument_zones[instrument]
        )))
        for preset, zones in zip(presets, preset_zones)
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("soundfont", type=Path)
    parser.add_argument("--update", action="store_true", help="Refresh committed playable ranges")
    args = parser.parse_args()
    data = args.soundfont.read_bytes()
    catalog = json.loads(CATALOG.read_text())
    if hashlib.sha256(data).hexdigest() != catalog["soundfontSha256"]:
        parser.error("The supplied soundbank does not match the pinned SHA-256.")
    table = scan(data)
    if set(table) != {(entry["midiBank"], entry["midiProgram"]) for entry in catalog["timbres"]}:
        parser.error("The soundbank's Bank/Program identities do not match the catalog.")
    for entry in catalog["timbres"]:
        actual = table[(entry["midiBank"], entry["midiProgram"])]
        if not actual:
            parser.error(f"No playable MIDI keys for {entry['id']}.")
        if args.update:
            entry["keyRanges"] = actual
        elif entry.get("keyRanges") != actual:
            parser.error(f"Different playable MIDI keys for {entry['id']}.")
    if args.update:
        entries = catalog.pop("timbres")
        header = json.dumps(catalog, ensure_ascii=False, indent=2)[:-2]
        CATALOG.write_text(header + ',\n  "timbres": [\n' + ',\n'.join(
            '    ' + json.dumps(entry, ensure_ascii=False, separators=(',', ': ')) for entry in entries
        ) + '\n  ]\n}\n')
    print(f"{len(table)} verified presets and key maps")


if __name__ == "__main__":
    main()
