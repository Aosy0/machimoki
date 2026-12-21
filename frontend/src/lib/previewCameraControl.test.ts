import assert from 'node:assert/strict'
import { Cartesian3 } from 'cesium'
import { describe, it } from 'vitest'
import {
  DRAG_THRESHOLD_PX,
  ORBIT_DRAG_RATE,
  ZOOM_MAX_RADIUS,
  ZOOM_MAX_WIDTH,
  ZOOM_MIN_RADIUS,
  ZOOM_MIN_WIDTH,
  ZOOM_WHEEL_RATE,
  localFrameAt,
  orbitPose,
  orbitStateFromCamera,
  orthoWorldPerPixel,
  panOrbit,
  perspectiveWorldPerPixel,
  rotateOrbit,
  wheelZoomFactor,
  zoomOrbit,
  type OrbitState,
} from './previewCameraControl'

const target = Cartesian3.fromDegrees(139.7, 35.7, 10)
const frame = localFrameAt(target)

function makeState(partial: Partial<OrbitState> = {}): OrbitState {
  return {
    target: Cartesian3.clone(target),
    radius: 100,
    azimuth: 0,
    polar: Math.PI / 2,
    ...partial,
  }
}

function assertClose(actual: number, expected: number, epsilon = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${actual} ≈ ${expected}`)
}

function angleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b))
}

describe('previewCameraControl math', () => {
  it('builds orthonormal camera bases around the target', () => {
    const northView = orbitPose(makeState({ azimuth: 0, polar: Math.PI / 2 }))
    const offset = Cartesian3.subtract(northView.position, target, new Cartesian3())
    assertClose(Cartesian3.dot(offset, frame.north), 100, 1e-6)
    assertClose(Cartesian3.dot(offset, frame.east), 0, 1e-6)
    assertClose(Cartesian3.dot(northView.direction, frame.north), -1, 1e-9)
    assertClose(Cartesian3.dot(northView.up, frame.up), 1, 1e-9)
    assertClose(Cartesian3.dot(northView.right, frame.east), -1, 1e-9)

    const eastView = orbitPose(makeState({ azimuth: Math.PI / 2, polar: Math.PI / 2 }))
    const eastOffset = Cartesian3.subtract(eastView.position, target, new Cartesian3())
    assertClose(Cartesian3.dot(eastOffset, frame.east), 100, 1e-6)
    assertClose(Cartesian3.dot(eastView.direction, frame.east), -1, 1e-9)
    assertClose(Cartesian3.dot(eastView.right, frame.north), 1, 1e-9)

    const topView = orbitPose(makeState({ polar: 0 }))
    assertClose(
      Cartesian3.distance(
        topView.position,
        Cartesian3.add(
          target,
          Cartesian3.multiplyByScalar(frame.up, 100, new Cartesian3()),
          new Cartesian3(),
        ),
      ),
      0,
      1e-6,
    )
    assertClose(Cartesian3.dot(topView.direction, frame.up), -1, 1e-9)
    assertClose(Cartesian3.dot(topView.up, frame.up), 0, 1e-9)
    assertClose(Cartesian3.magnitude(topView.right), 1, 1e-9)
    assertClose(Cartesian3.dot(topView.right, topView.up), 0, 1e-9)
    assertClose(Cartesian3.dot(topView.right, topView.direction), 0, 1e-9)
  })

  it('round-trips camera pose to orbit state', () => {
    for (const state of [
      makeState({ azimuth: 1.1, polar: 1.2, radius: 250 }),
      makeState({ azimuth: -2.4, polar: 0.35, radius: 80 }),
      makeState({ azimuth: 201, polar: 2.8, radius: 5000 }),
      makeState({ azimuth: 0.7, polar: 0, radius: 120 }),
      makeState({ azimuth: 0.7, polar: Math.PI, radius: 120 }),
    ]) {
      const pose = orbitPose(state)
      const recovered = orbitStateFromCamera(pose, state.target)
      assertClose(recovered.radius, state.radius, 1e-4 * Math.max(1, state.radius))
      assertClose(recovered.polar, state.polar, 1e-6)
      assertClose(angleDiff(recovered.azimuth, state.azimuth), 0, 1e-6)
      const rebuilt = orbitPose(recovered)
      assertClose(Cartesian3.distance(rebuilt.position, pose.position), 0, 1e-3)
      assertClose(Cartesian3.dot(rebuilt.direction, pose.direction), 1, 1e-8)
      assertClose(Cartesian3.dot(rebuilt.up, pose.up), 1, 1e-6)
    }
  })

  it('rotates orbit with drag deltas and clamps elevation', () => {
    const state = makeState({ azimuth: 0, polar: Math.PI / 2 })
    const rotated = rotateOrbit(state, 100, 100)
    assertClose(rotated.azimuth, 100 * ORBIT_DRAG_RATE, 1e-12)
    assertClose(rotated.polar, Math.PI / 2 - 100 * ORBIT_DRAG_RATE, 1e-12)
    assertClose(state.azimuth, 0, 1e-12)
    assertClose(state.polar, Math.PI / 2, 1e-12)

    assertClose(rotateOrbit(makeState({ polar: 0.05 }), 0, 100).polar, 0, 1e-12)
    assertClose(rotateOrbit(makeState({ polar: Math.PI - 0.05 }), 0, -100).polar, Math.PI, 1e-12)
    assert.equal(rotateOrbit(state, Number.NaN, 10), state)
  })

  it('rotates heading from horizontal drag when looking straight down', () => {
    const top = makeState({ azimuth: 0.4, polar: 0 })
    const before = orbitPose(top)
    const after = orbitPose(rotateOrbit(top, 50, 100))
    assert.ok(Cartesian3.distance(before.position, after.position) < 1e-6)
    assertClose(Cartesian3.dot(before.direction, after.direction), 1, 1e-9)
    assertClose(Cartesian3.angleBetween(before.up, after.up), 50 * ORBIT_DRAG_RATE, 1e-6)
    assertClose(Cartesian3.dot(after.up, frame.up), 0, 1e-9)
  })

  it('pans target and camera in screen space', () => {
    const state = makeState({ azimuth: 0, polar: Math.PI / 2 })
    const before = orbitPose(state)
    const panned = panOrbit(state, 10, 20, 0.5)
    const delta = Cartesian3.subtract(panned.target, state.target, new Cartesian3())
    assertClose(Cartesian3.dot(delta, frame.east), 5, 1e-9)
    assertClose(Cartesian3.dot(delta, frame.up), 10, 1e-9)
    assertClose(Cartesian3.dot(delta, frame.north), 0, 1e-9)
    const after = orbitPose(panned)
    assert.ok(
      Cartesian3.distance(
        Cartesian3.subtract(after.position, before.position, new Cartesian3()),
        delta,
      ) < 1e-3,
    )
    assert.ok(Cartesian3.distance(state.target, target) < 1e-9)
    assert.equal(panOrbit(state, Number.NaN, 0, 1), state)
    assert.equal(panOrbit(state, 0, 0, Number.POSITIVE_INFINITY), state)
  })

  it('zooms radius and ortho width within limits', () => {
    const state = makeState({ radius: 100 })
    assertClose(zoomOrbit(state, 0.5).radius, 50, 1e-12)
    assertClose(zoomOrbit(state, 2).radius, 200, 1e-12)
    assertClose(zoomOrbit(state, 1e-9).radius, ZOOM_MIN_RADIUS, 1e-12)
    assertClose(zoomOrbit(state, 1e9).radius, ZOOM_MAX_RADIUS, 1e-12)
    assert.equal(zoomOrbit(state, 0), state)
    assert.equal(zoomOrbit(state, Number.NaN), state)
    assertClose(wheelZoomFactor(0, 0), 1, 1e-12)
    assertClose(wheelZoomFactor(1, 1), Math.exp(40 * ZOOM_WHEEL_RATE), 1e-12)
    assert.ok(wheelZoomFactor(100, 0) > 1)
    assert.ok(wheelZoomFactor(-100, 0) < 1)
    assert.equal(wheelZoomFactor(Number.NaN, 0), 1)
    assert.equal(ZOOM_MIN_WIDTH, 1)
    assert.equal(ZOOM_MAX_WIDTH, 20000)
    assert.equal(DRAG_THRESHOLD_PX, 6)
  })

  it('converts view size to world units per pixel', () => {
    assertClose(
      perspectiveWorldPerPixel(100, Math.PI / 3, 500),
      (2 * 100 * Math.tan(Math.PI / 6)) / 500,
      1e-12,
    )
    assertClose(
      perspectiveWorldPerPixel(100, Number.NaN, 500),
      (2 * 100 * Math.tan(Math.PI / 6)) / 500,
      1e-12,
    )
    assert.ok(Number.isFinite(perspectiveWorldPerPixel(100, Math.PI / 3, 0)))
    assertClose(orthoWorldPerPixel(1000, 500), 2, 1e-12)
    assertClose(orthoWorldPerPixel(Number.NaN, 0), 1, 1e-12)
  })
})
