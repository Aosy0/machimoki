import { describe, expect, it } from 'vitest';

import { createManifoldFromMesh } from '../src/manifoldOps.js';
import { createSectionSlicer } from '../src/sectionSlicer.js';
import type { RawMesh } from '../src/types.js';
import { createCubeMesh } from './fixtures.js';

function translateX(mesh: RawMesh, dx: number): RawMesh {
  const positions = new Float32Array(mesh.positions.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    positions[i] = mesh.positions[i] + dx;
    positions[i + 1] = mesh.positions[i + 1];
    positions[i + 2] = mesh.positions[i + 2];
  }
  return { positions, indices: mesh.indices };
}

async function volumeOf(mesh: RawMesh): Promise<number> {
  const manifold = await createManifoldFromMesh(mesh);
  try {
    return manifold.volume();
  } finally {
    manifold.delete();
  }
}

describe('createSectionSlicer', () => {
  it('cuts at a relative position and returns a capped closed mesh', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()]);
    try {
      const [minSide] = slicer.slice(0.25, 'min');
      expect(minSide).not.toBeNull();
      expect(minSide!.offset).toBeCloseTo(0.25, 6);
      expect(await volumeOf(minSide!.mesh)).toBeCloseTo(0.25, 5);

      const [maxSide] = slicer.slice(0.75, 'max');
      expect(maxSide).not.toBeNull();
      expect(maxSide!.offset).toBeCloseTo(0.75, 6);
      expect(await volumeOf(maxSide!.mesh)).toBeCloseTo(0.25, 5);
    } finally {
      slicer.dispose();
    }
  });

  it('returns null when the kept side is empty', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()]);
    try {
      expect(slicer.slice(0, 'min')).toEqual([null]);
      expect(slicer.slice(1, 'max')).toEqual([null]);
    } finally {
      slicer.dispose();
    }
  });

  it('cuts each part at its own X range', async () => {
    const slicer = await createSectionSlicer([
      createCubeMesh(),
      translateX(createCubeMesh(), 2),
    ]);
    try {
      const slices = slicer.slice(0.5, 'min');
      expect(slices[0]?.offset).toBeCloseTo(0.5, 6);
      expect(slices[1]?.offset).toBeCloseTo(2.5, 6);
      expect(await volumeOf(slices[0]!.mesh)).toBeCloseTo(0.5, 5);
      expect(await volumeOf(slices[1]!.mesh)).toBeCloseTo(0.5, 5);
    } finally {
      slicer.dispose();
    }
  });

  it('throws after dispose', async () => {
    const slicer = await createSectionSlicer([createCubeMesh()]);
    slicer.dispose();
    expect(() => slicer.slice(0.5, 'min')).toThrow();
  });
});
