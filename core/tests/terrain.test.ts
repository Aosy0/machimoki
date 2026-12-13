import { describe, it, expect, vi, beforeEach, type MockInstance } from 'vitest';
import {
  buildTerrainMesh,
  buildTerrainSlabFromSample,
  sampleTerrainGrid,
} from '../src/terrain';
import type { Bounds } from '../src/types';
import { scaleTerrainSampleHeights } from '../src/terrainSample';

vi.mock('cesium', () => {
  class Cartesian3 {
    constructor(public x = 0, public y = 0, public z = 0) {}
    static fromDegrees(lon: number, lat: number, height = 0): Cartesian3 {
      return new Cartesian3(lon, lat, height);
    }
    static fromRadians(lon: number, lat: number, height = 0): Cartesian3 {
      return new Cartesian3(lon, lat, height);
    }
    static fromElements(x: number, y: number, z: number): Cartesian3 {
      return new Cartesian3(x, y, z);
    }
  }

  class Cartographic {
    constructor(public longitude = 0, public latitude = 0, public height = 0) {}
    static fromDegrees(lon: number, lat: number, height = 0): Cartographic {
      return new Cartographic((lon * Math.PI) / 180, (lat * Math.PI) / 180, height);
    }
  }

  class Matrix4 {
    constructor(public elements: number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) {}
    static inverse(matrix: Matrix4, result: Matrix4): Matrix4 {
      result.elements = [...matrix.elements];
      return result;
    }
    static multiplyByPoint(_matrix: Matrix4, cartesian: Cartesian3, result: Cartesian3): Cartesian3 {
      result.x = cartesian.x;
      result.y = cartesian.y;
      result.z = cartesian.z;
      return result;
    }
    static IDENTITY = new Matrix4();
  }

  return {
    Cartesian3,
    Cartographic,
    CesiumTerrainProvider: { fromUrl: vi.fn(), fromIonAssetId: vi.fn() },
    Ion: { defaultAccessToken: '' },
    Matrix4,
    sampleTerrainMostDetailed: vi.fn(),
    Math: { toDegrees: (r: number) => (r * 180) / Math.PI, toRadians: (d: number) => (d * Math.PI) / 180 },
    Transforms: {
      eastNorthUpToFixedFrame: () => new Matrix4(),
    },
  };
});

const bounds: Bounds = {
  west: 139.69,
  south: 35.69,
  east: 139.7,
  north: 35.7,
};

describe('terrain', () => {
  beforeEach(async () => {
    const { CesiumTerrainProvider, sampleTerrainMostDetailed } = await import('cesium');
    (CesiumTerrainProvider.fromUrl as unknown as MockInstance)
      .mockReset()
      .mockResolvedValue({ availability: {} });
    (CesiumTerrainProvider.fromIonAssetId as unknown as MockInstance)
      .mockReset()
      .mockResolvedValue({});
    (sampleTerrainMostDetailed as unknown as MockInstance).mockReset().mockImplementation((_provider, positions) => {
      return Promise.resolve(
        positions.map((p, i) => ({
          longitude: p.longitude,
          latitude: p.latitude,
          height: i * 0.1,
        })),
      );
    });
  });

  it('samples a 128x128 grid and returns a solid mesh', async () => {
    const mesh = await buildTerrainMesh(bounds, 10, true);

    expect(mesh.positions).toBeInstanceOf(Float32Array);
    expect(mesh.indices).toBeInstanceOf(Uint32Array);

    const numVertices = 128 * 128 * 2;
    expect(mesh.positions.length).toBe(numVertices * 3);
  });

  it('builds a custom grid size (64x64)', async () => {
    const mesh = await buildTerrainMesh(bounds, 10, true, 64);

    expect(mesh.positions.length).toBe(64 * 64 * 2 * 3);
    expect(mesh.indices.length).toBeGreaterThan(0);
  });

  it('flattens bottom when flattenBottom is true', async () => {
    const mesh = await buildTerrainMesh(bounds, 10, true);
    const numVertices = 128 * 128;

    const bottomYValues: number[] = [];
    for (let i = numVertices; i < numVertices * 2; i++) {
      bottomYValues.push(mesh.positions[i * 3 + 1]);
    }

    const uniqueY = [...new Set(bottomYValues.map((y) => Math.round(y * 1000) / 1000))];
    expect(uniqueY.length).toBe(1);
  });

  it('keeps bottom relative to surface when flattenBottom is false', async () => {
    const mesh = await buildTerrainMesh(bounds, 10, false);
    const numVertices = 128 * 128;

    const bottomYValues: number[] = [];
    for (let i = numVertices; i < numVertices * 2; i++) {
      bottomYValues.push(mesh.positions[i * 3 + 1]);
    }

    const uniqueY = [...new Set(bottomYValues.map((y) => Math.round(y * 1000) / 1000))];
    expect(uniqueY.length).toBeGreaterThan(1);
  });

  it('applies axis swap (ENU -> engine)', async () => {
    const mesh = await buildTerrainMesh(bounds, 10, true);

    const southLatitudeRadians = (bounds.south * Math.PI) / 180;
    const westLongitudeRadians = (bounds.west * Math.PI) / 180;
    const expectedEngineX = westLongitudeRadians;
    const expectedEngineY = 0;
    const expectedEngineZ = -southLatitudeRadians;

    expect(mesh.positions[0]).toBeCloseTo(expectedEngineX);
    expect(mesh.positions[1]).toBe(expectedEngineY);
    expect(mesh.positions[2]).toBeCloseTo(expectedEngineZ);
  });

  it('rejects incomplete terrain samples instead of creating invalid geometry', async () => {
    const { sampleTerrainMostDetailed } = await import('cesium');
    (sampleTerrainMostDetailed as unknown as MockInstance).mockResolvedValueOnce(
      Array.from({ length: 1024 }, (_, i) => ({
        longitude: 139.69,
        latitude: 35.69,
        height: i === 512 ? Number.NaN : 100,
      })),
    );

    await expect(buildTerrainMesh(bounds, 10, true)).rejects.toThrow(
      'PLATEAU-Terrain取得失敗: 標高サンプルが不完全です',
    );
  });

  it('places the bottom at sea level when reflectActualElevation is true', async () => {
    const { sampleTerrainMostDetailed } = await import('cesium');
    (sampleTerrainMostDetailed as unknown as MockInstance).mockImplementation((_provider, positions) =>
      Promise.resolve(
        positions.map((p: { longitude: number; latitude: number }, i: number) => ({
          longitude: p.longitude,
          latitude: p.latitude,
          height: 100 + i * 0.1,
        })),
      ),
    );

    const mesh = await buildTerrainMesh(bounds, 10, true, undefined, true);
    const numVertices = 128 * 128;
    for (let i = numVertices; i < numVertices * 2; i++) {
      expect(mesh.positions[i * 3 + 1]).toBe(0);
    }
  });

  it('keeps a flat sea-level bottom with reflectActualElevation even when flattenBottom is false', async () => {
    const { sampleTerrainMostDetailed } = await import('cesium');
    (sampleTerrainMostDetailed as unknown as MockInstance).mockImplementation((_provider, positions) =>
      Promise.resolve(
        positions.map((p: { longitude: number; latitude: number }, i: number) => ({
          longitude: p.longitude,
          latitude: p.latitude,
          height: 100 + i * 0.1,
        })),
      ),
    );

    const mesh = await buildTerrainMesh(bounds, 10, false, undefined, true);
    const numVertices = 128 * 128;
    const uniqueY = new Set<number>();
    for (let i = numVertices; i < numVertices * 2; i++) {
      uniqueY.add(mesh.positions[i * 3 + 1]);
    }
    expect(uniqueY.size).toBe(1);
    expect([...uniqueY][0]).toBe(0);
  });

  it('clamps the sea-level bottom to thickness below terrain at/below sea level', async () => {
    const { sampleTerrainMostDetailed } = await import('cesium');
    (sampleTerrainMostDetailed as unknown as MockInstance).mockImplementation((_provider, positions) =>
      Promise.resolve(
        positions.map((p: { longitude: number; latitude: number }, i: number) => ({
          longitude: p.longitude,
          latitude: p.latitude,
          height: 5 + i * 0.1,
        })),
      ),
    );

    const mesh = await buildTerrainMesh(bounds, 10, true, undefined, true);
    const numVertices = 128 * 128;
    for (let i = numVertices; i < numVertices * 2; i++) {
      expect(mesh.positions[i * 3 + 1]).toBe(-5);
    }
  });
});

describe('terrain sample reuse (sample + slab)', () => {
  beforeEach(async () => {
    const { CesiumTerrainProvider, sampleTerrainMostDetailed } = await import('cesium');
    (CesiumTerrainProvider.fromUrl as unknown as MockInstance)
      .mockReset()
      .mockResolvedValue({ availability: {} });
    (sampleTerrainMostDetailed as unknown as MockInstance).mockReset().mockImplementation((_provider, positions) =>
      Promise.resolve(
        positions.map((p: { longitude: number; latitude: number }, i: number) => ({
          longitude: p.longitude,
          latitude: p.latitude,
          height: i * 0.1,
        })),
      ),
    );
  });

  it('sample + slab の合成は buildTerrainMesh と完全一致する（体積・bbox・三角形数）', async () => {
    const gridSize = 64;
    const sample = await sampleTerrainGrid(bounds, gridSize, false);
    const fromSample = buildTerrainSlabFromSample(sample, 10, true);
    const direct = await buildTerrainMesh(bounds, 10, true, gridSize, false);

    expect(fromSample.indices).toEqual(direct.indices);
    expect(fromSample.positions).toEqual(direct.positions);
    expect(fromSample.positions.length / 3).toBe(gridSize * gridSize * 2);
  });

  it('同じサンプルから厚みだけ変えたスラブは、都度生成した結果と完全一致する', async () => {
    const gridSize = 64;
    const sample = await sampleTerrainGrid(bounds, gridSize, false);

    const thick10 = buildTerrainSlabFromSample(sample, 10, true);
    const thick25 = buildTerrainSlabFromSample(sample, 25, true);
    const direct25 = await buildTerrainMesh(bounds, 25, true, gridSize, false);

    // 表層は同一（サンプル再利用で変わらない）。
    const topVertexCount = gridSize * gridSize * 3;
    expect(thick25.positions.slice(0, topVertexCount)).toEqual(
      thick10.positions.slice(0, topVertexCount),
    );
    // 厚み変更後の結果は都度サンプリングした場合と完全一致。
    expect(thick25.indices).toEqual(direct25.indices);
    expect(thick25.positions).toEqual(direct25.positions);
  });

  it('scaleTerrainSampleHeights は最低点を基点に高さだけを誇張し元のサンプルを変更しない', async () => {
    const sample = await sampleTerrainGrid(bounds, 4, false);
    const scaled = scaleTerrainSampleHeights(sample, 3);
    const pivot = sample.minTopY;
    expect(scaled.minTopY).toBe(pivot);
    expect(scaled.topYValues.length).toBe(sample.topYValues.length);
    for (let i = 0; i < sample.topYValues.length; i++) {
      expect(scaled.topYValues[i]).toBeCloseTo(pivot + (sample.topYValues[i] - pivot) * 3, 10);
      expect(scaled.topPositions[i * 3 + 1]).toBe(scaled.topYValues[i]);
      expect(scaled.topPositions[i * 3]).toBe(sample.topPositions[i * 3]);
      expect(scaled.topPositions[i * 3 + 2]).toBe(sample.topPositions[i * 3 + 2]);
    }
    expect(scaled.topPositions).not.toBe(sample.topPositions);
    expect(scaleTerrainSampleHeights(sample, 1)).toBe(sample);
  });

  it('flattenBottom の変更も同じサンプルから完全一致で構築できる', async () => {
    const gridSize = 64;
    const sample = await sampleTerrainGrid(bounds, gridSize, false);

    const flat = buildTerrainSlabFromSample(sample, 10, true);
    const relative = buildTerrainSlabFromSample(sample, 10, false);
    const directRelative = await buildTerrainMesh(bounds, 10, false, gridSize, false);

    expect(relative.indices).toEqual(directRelative.indices);
    expect(relative.positions).toEqual(directRelative.positions);
    // flatten の違いで底面だけが変わる。
    const topVertexCount = gridSize * gridSize * 3;
    expect(relative.positions.slice(0, topVertexCount)).toEqual(
      flat.positions.slice(0, topVertexCount),
    );
    expect(relative.positions.slice(topVertexCount)).not.toEqual(
      flat.positions.slice(topVertexCount),
    );
  });
});
