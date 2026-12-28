import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Reading a reference city from reference/: <name>.json (metadata and the
 * street graph) and <name>.heights.bin (the height grid, little-endian
 * Float32, samples × samples, row 0 at the south edge, column 0 at the west).
 */
export const REFERENCE_DIR = fileURLToPath(new URL('../../reference/', import.meta.url));

/** What <name>.json holds. Plain arrays; coordinates rounded to 0.1 m. */
export interface ReferenceFile {
  readonly name: string;
  readonly why: string;
  readonly centre: { readonly lat: number; readonly lon: number };
  readonly size: number;
  readonly samples: number;
  /** DEM height (m) that became SHORE in the grid: land = max(dem - level, 0) + 1.5. */
  readonly level: number;
  readonly sources: {
    readonly dem: string;
    readonly osm: string;
    readonly osmTimestamp: string;
  };
  readonly nodes: { readonly x: number[]; readonly y: number[] };
  readonly edges: {
    readonly from: number[];
    readonly to: number[];
    readonly kind: number[];
    readonly flags: number[];
  };
}

export interface ReferenceCity {
  readonly name: string;
  readonly size: number;
  readonly centre: { readonly lat: number; readonly lon: number };
  readonly terrain: { readonly samples: number; readonly heights: Float32Array };
  readonly streets: {
    readonly nodes: { readonly x: Float64Array; readonly y: Float64Array };
    readonly edges: {
      readonly from: Int32Array;
      readonly to: Int32Array;
      readonly kind: Uint8Array;
      readonly flags: Uint8Array;
    };
  };
}

export function loadReferenceCity(name: string, dir = REFERENCE_DIR): ReferenceCity {
  const file = JSON.parse(readFileSync(`${dir}/${name}.json`, 'utf8')) as ReferenceFile;
  const bytes = readFileSync(`${dir}/${name}.heights.bin`);
  const count = file.samples * file.samples;
  if (bytes.byteLength !== count * 4) {
    throw new Error(`${name}.heights.bin: expected ${String(count * 4)} bytes`);
  }
  const heights = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let k = 0; k < count; k++) {
    heights[k] = view.getFloat32(k * 4, true);
  }
  return {
    name: file.name,
    size: file.size,
    centre: file.centre,
    terrain: { samples: file.samples, heights },
    streets: {
      nodes: { x: Float64Array.from(file.nodes.x), y: Float64Array.from(file.nodes.y) },
      edges: {
        from: Int32Array.from(file.edges.from),
        to: Int32Array.from(file.edges.to),
        kind: Uint8Array.from(file.edges.kind),
        flags: Uint8Array.from(file.edges.flags),
      },
    },
  };
}

/** Bytes of a height grid as stored in <name>.heights.bin. */
export function encodeHeights(heights: Float32Array): Uint8Array {
  const bytes = new Uint8Array(heights.length * 4);
  const view = new DataView(bytes.buffer);
  heights.forEach((h, k) => {
    view.setFloat32(k * 4, h, true);
  });
  return bytes;
}
