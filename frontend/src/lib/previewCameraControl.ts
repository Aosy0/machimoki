import {
  Cartesian2,
  Cartesian3,
  Ellipsoid,
  IntersectionTests,
  Matrix3,
  Matrix4,
  OrthographicFrustum,
  PerspectiveFrustum,
  Transforms,
  type Viewer,
} from 'cesium'

export const ORBIT_DRAG_RATE = 0.006
export const ZOOM_WHEEL_RATE = 0.0005
export const ZOOM_MIN_WIDTH = 1
export const ZOOM_MAX_WIDTH = 20000
export const ZOOM_MIN_RADIUS = 1
export const ZOOM_MAX_RADIUS = 100000
export const DRAG_THRESHOLD_PX = 6
const TWO_FINGER_THRESHOLD_PX = 6

export interface LocalFrame {
  east: Cartesian3
  north: Cartesian3
  up: Cartesian3
}

export interface OrbitState {
  target: Cartesian3
  radius: number
  azimuth: number
  polar: number
}

export interface CameraPose {
  position: Cartesian3
  direction: Cartesian3
  up: Cartesian3
}

export interface CameraBasis extends CameraPose {
  right: Cartesian3
}

export interface PreviewCameraControlOptions {
  isBlocked: () => boolean
  onInteractStart: () => void
  getTarget: () => Cartesian3 | null
  onMoveEnd?: () => void
}

export function localFrameAt(target: Cartesian3): LocalFrame {
  const rotation = Matrix4.getMatrix3(Transforms.eastNorthUpToFixedFrame(target), new Matrix3())
  return {
    east: Cartesian3.normalize(Matrix3.getColumn(rotation, 0, new Cartesian3()), new Cartesian3()),
    north: Cartesian3.normalize(Matrix3.getColumn(rotation, 1, new Cartesian3()), new Cartesian3()),
    up: Cartesian3.normalize(Matrix3.getColumn(rotation, 2, new Cartesian3()), new Cartesian3()),
  }
}

export function orbitPose(state: OrbitState): CameraBasis {
  const frame = localFrameAt(state.target)
  const sinAz = Math.sin(state.azimuth)
  const cosAz = Math.cos(state.azimuth)
  const sinPolar = Math.sin(state.polar)
  const cosPolar = Math.cos(state.polar)
  const horizontal = Cartesian3.add(
    Cartesian3.multiplyByScalar(frame.east, sinAz, new Cartesian3()),
    Cartesian3.multiplyByScalar(frame.north, cosAz, new Cartesian3()),
    new Cartesian3(),
  )
  const offsetDir = Cartesian3.add(
    Cartesian3.multiplyByScalar(frame.up, cosPolar, new Cartesian3()),
    Cartesian3.multiplyByScalar(horizontal, sinPolar, new Cartesian3()),
    new Cartesian3(),
  )
  Cartesian3.normalize(offsetDir, offsetDir)
  const position = Cartesian3.add(
    state.target,
    Cartesian3.multiplyByScalar(offsetDir, state.radius, new Cartesian3()),
    new Cartesian3(),
  )
  const direction = Cartesian3.negate(offsetDir, new Cartesian3())
  const up = Cartesian3.normalize(
    Cartesian3.subtract(
      Cartesian3.multiplyByScalar(frame.up, sinPolar, new Cartesian3()),
      Cartesian3.multiplyByScalar(horizontal, cosPolar, new Cartesian3()),
      new Cartesian3(),
    ),
    new Cartesian3(),
  )
  const right = Cartesian3.normalize(
    Cartesian3.cross(direction, up, new Cartesian3()),
    new Cartesian3(),
  )
  return { position, direction, up, right }
}

export function orbitStateFromCamera(pose: CameraPose, target: Cartesian3): OrbitState {
  const offset = Cartesian3.subtract(pose.position, target, new Cartesian3())
  const radius = Math.max(Cartesian3.magnitude(offset), 1e-3)
  const offsetDir = Cartesian3.normalize(offset, new Cartesian3())
  const frame = localFrameAt(target)
  const polar = Math.acos(Math.min(1, Math.max(-1, Cartesian3.dot(offsetDir, frame.up))))
  const fromOffset = Cartesian3.subtract(
    offsetDir,
    Cartesian3.multiplyByScalar(frame.up, Cartesian3.dot(offsetDir, frame.up), new Cartesian3()),
    new Cartesian3(),
  )
  let horizontal: Cartesian3
  if (Cartesian3.magnitude(fromOffset) > 1e-4) {
    horizontal = Cartesian3.normalize(fromOffset, fromOffset)
  } else {
    const raw =
      polar < Math.PI / 2 ? Cartesian3.negate(pose.up, new Cartesian3()) : Cartesian3.clone(pose.up)
    const projected = Cartesian3.subtract(
      raw,
      Cartesian3.multiplyByScalar(frame.up, Cartesian3.dot(raw, frame.up), new Cartesian3()),
      new Cartesian3(),
    )
    horizontal =
      Cartesian3.magnitude(projected) > 1e-6
        ? Cartesian3.normalize(projected, projected)
        : Cartesian3.clone(frame.east)
  }
  const azimuth = Math.atan2(
    Cartesian3.dot(horizontal, frame.east),
    Cartesian3.dot(horizontal, frame.north),
  )
  return { target: Cartesian3.clone(target), radius, azimuth, polar }
}

export function rotateOrbit(state: OrbitState, dxPx: number, dyPx: number): OrbitState {
  if (!Number.isFinite(dxPx) || !Number.isFinite(dyPx)) return state
  return {
    ...state,
    azimuth: state.azimuth + dxPx * ORBIT_DRAG_RATE,
    polar: Math.min(Math.PI, Math.max(0, state.polar - dyPx * ORBIT_DRAG_RATE)),
  }
}

export function zoomOrbit(
  state: OrbitState,
  factor: number,
  minRadius = ZOOM_MIN_RADIUS,
  maxRadius = ZOOM_MAX_RADIUS,
): OrbitState {
  if (!Number.isFinite(factor) || factor <= 0) return state
  return { ...state, radius: Math.min(maxRadius, Math.max(minRadius, state.radius * factor)) }
}

export function panOrbit(
  state: OrbitState,
  dxPx: number,
  dyPx: number,
  worldPerPixel: number,
): OrbitState {
  if (!Number.isFinite(dxPx) || !Number.isFinite(dyPx) || !Number.isFinite(worldPerPixel))
    return state
  const pose = orbitPose(state)
  const delta = Cartesian3.add(
    Cartesian3.multiplyByScalar(pose.right, -dxPx * worldPerPixel, new Cartesian3()),
    Cartesian3.multiplyByScalar(pose.up, dyPx * worldPerPixel, new Cartesian3()),
    new Cartesian3(),
  )
  return { ...state, target: Cartesian3.add(state.target, delta, new Cartesian3()) }
}

export function perspectiveWorldPerPixel(
  radius: number,
  fovy: number,
  canvasHeight: number,
): number {
  const height = Math.max(canvasHeight, 1)
  const distance = Math.max(radius, 0)
  const angle = Number.isFinite(fovy) && fovy > 0 ? fovy : Math.PI / 3
  return (2 * distance * Math.tan(angle / 2)) / height
}

export function orthoWorldPerPixel(width: number, canvasWidth: number): number {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1
  return safeWidth / Math.max(canvasWidth, 1)
}

export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
  const normalized = deltaMode === 1 ? deltaY * 40 : deltaY
  if (!Number.isFinite(normalized)) return 1
  return Math.exp(normalized * ZOOM_WHEEL_RATE)
}

interface PointRecord {
  x: number
  y: number
}

interface SingleGesture {
  pointerId: number
  pan: boolean
  startX: number
  startY: number
  lastX: number
  lastY: number
  moved: boolean
}

interface TwoGesture {
  startCentroidX: number
  startCentroidY: number
  startDistance: number
  lastCentroidX: number
  lastCentroidY: number
  lastDistance: number
  started: boolean
}

export function attachPreviewCameraControl(
  viewer: Viewer,
  options: PreviewCameraControlOptions,
): () => void {
  const canvas = viewer.scene.canvas
  const camera = viewer.camera
  const controller = viewer.scene.screenSpaceCameraController
  const pointers = new Map<number, PointRecord>()
  let state: OrbitState | null = null
  let lastApplied: CameraBasis | null = null
  let single: SingleGesture | null = null
  let two: TwoGesture | null = null
  let cameraMovedInGesture = false
  let disposed = false

  const savedController = {
    enableRotate: controller.enableRotate,
    enableTilt: controller.enableTilt,
    enableTranslate: controller.enableTranslate,
    enableZoom: controller.enableZoom,
    enableLook: controller.enableLook,
  }
  controller.enableRotate = false
  controller.enableTilt = false
  controller.enableTranslate = false
  controller.enableZoom = false
  controller.enableLook = false

  const previousTouchAction = canvas.style.touchAction
  canvas.style.touchAction = 'none'

  const cancelFlight = (): void => {
    const fn = (camera as unknown as { cancelFlight?: () => void }).cancelFlight
    if (fn) fn.call(camera)
  }

  const beginInteraction = (): void => {
    options.onInteractStart()
    cancelFlight()
  }

  const poseMatchesCamera = (pose: CameraBasis): boolean =>
    Cartesian3.distance(camera.positionWC, pose.position) < 1e-4 &&
    Cartesian3.dot(camera.directionWC, pose.direction) > 1 - 1e-10 &&
    Cartesian3.dot(camera.upWC, pose.up) > 1 - 1e-10

  const fallbackTarget = (position: Cartesian3, direction: Cartesian3): Cartesian3 => {
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (width > 0 && height > 0) {
      const ray = camera.getPickRay(new Cartesian2(width / 2, height / 2))
      if (ray) {
        const interval = IntersectionTests.rayEllipsoid(ray, Ellipsoid.WGS84)
        if (interval) {
          return Cartesian3.add(
            ray.origin,
            Cartesian3.multiplyByScalar(ray.direction, interval.start, new Cartesian3()),
            new Cartesian3(),
          )
        }
      }
    }
    return Cartesian3.add(
      position,
      Cartesian3.multiplyByScalar(direction, 500, new Cartesian3()),
      new Cartesian3(),
    )
  }

  const ensureState = (): OrbitState => {
    camera.lookAtTransform(Matrix4.IDENTITY)
    if (state && lastApplied && poseMatchesCamera(lastApplied)) return state
    const position = Cartesian3.clone(camera.positionWC)
    const direction = Cartesian3.clone(camera.directionWC)
    const up = Cartesian3.clone(camera.upWC)
    const target = options.getTarget()
    const resolvedTarget = target ? Cartesian3.clone(target) : fallbackTarget(position, direction)
    state = orbitStateFromCamera({ position, direction, up }, resolvedTarget)
    return state
  }

  const applyPose = (pose: CameraBasis): void => {
    camera.lookAtTransform(Matrix4.IDENTITY)
    Cartesian3.clone(pose.position, camera.position)
    Cartesian3.normalize(pose.direction, camera.direction)
    Cartesian3.normalize(Cartesian3.cross(camera.direction, pose.up, camera.right), camera.right)
    Cartesian3.normalize(Cartesian3.cross(camera.right, camera.direction, camera.up), camera.up)
    lastApplied = pose
    if (!viewer.isDestroyed()) viewer.scene.requestRender()
  }

  const applyOrbitState = (next: OrbitState): void => {
    state = next
    applyPose(orbitPose(next))
    cameraMovedInGesture = true
  }

  const worldPerPixel = (orbit: OrbitState): number => {
    const frustum = camera.frustum
    if (frustum instanceof OrthographicFrustum) {
      return orthoWorldPerPixel(frustum.width ?? 1, canvas.clientWidth)
    }
    const fovy = frustum instanceof PerspectiveFrustum ? (frustum.fovy ?? Math.PI / 3) : Math.PI / 3
    return perspectiveWorldPerPixel(orbit.radius, fovy, canvas.clientHeight)
  }

  const applyZoom = (orbit: OrbitState, factor: number): OrbitState => {
    const frustum = camera.frustum
    if (frustum instanceof OrthographicFrustum) {
      const current = frustum.width
      const width = current !== undefined && Number.isFinite(current) && current > 0 ? current : 1
      frustum.width = Math.min(ZOOM_MAX_WIDTH, Math.max(ZOOM_MIN_WIDTH, width * factor))
      return orbit
    }
    return zoomOrbit(orbit, factor)
  }

  const applyTwoFinger = (dxPx: number, dyPx: number, factor: number): void => {
    const base = ensureState()
    const pose = orbitPose(base)
    const zoomed = factor !== 1 ? applyZoom(base, factor) : base
    let target = zoomed.target
    if (dxPx !== 0 || dyPx !== 0) {
      const worldPerPx = worldPerPixel(base)
      const delta = Cartesian3.add(
        Cartesian3.multiplyByScalar(pose.right, -dxPx * worldPerPx, new Cartesian3()),
        Cartesian3.multiplyByScalar(pose.up, dyPx * worldPerPx, new Cartesian3()),
        new Cartesian3(),
      )
      target = Cartesian3.add(target, delta, new Cartesian3())
    }
    applyOrbitState({ ...zoomed, target })
  }

  const resetInteraction = (): void => {
    pointers.clear()
    single = null
    two = null
    if (cameraMovedInGesture) {
      cameraMovedInGesture = false
      options.onMoveEnd?.()
    }
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (disposed) return
    if (options.isBlocked()) {
      resetInteraction()
      return
    }
    if (event.button !== 0 && event.button !== 1 && event.button !== 2) return
    if (pointers.has(event.pointerId)) return
    if (pointers.size >= 2) return
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      // capture 非対応環境では無視
    }
    if (pointers.size === 2) {
      single = null
      const [a, b] = [...pointers.values()]
      const distance = Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1e-3)
      const cx = (a.x + b.x) / 2
      const cy = (a.y + b.y) / 2
      two = {
        startCentroidX: cx,
        startCentroidY: cy,
        startDistance: distance,
        lastCentroidX: cx,
        lastCentroidY: cy,
        lastDistance: distance,
        started: false,
      }
      return
    }
    single = {
      pointerId: event.pointerId,
      pan: event.button === 1 || event.button === 2,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
    }
  }

  const onPointerMove = (event: PointerEvent): void => {
    const record = pointers.get(event.pointerId)
    if (!record || disposed) return
    if (options.isBlocked()) {
      resetInteraction()
      return
    }
    record.x = event.clientX
    record.y = event.clientY
    if (two && pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      const cx = (a.x + b.x) / 2
      const cy = (a.y + b.y) / 2
      const distance = Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1e-3)
      if (!two.started) {
        const movedCentroid = Math.hypot(cx - two.startCentroidX, cy - two.startCentroidY)
        const movedDistance = Math.abs(distance - two.startDistance)
        if (movedCentroid < TWO_FINGER_THRESHOLD_PX && movedDistance < TWO_FINGER_THRESHOLD_PX)
          return
        two.started = true
        const dx = cx - two.startCentroidX
        const dy = cy - two.startCentroidY
        const factor = two.startDistance / distance
        two.lastCentroidX = cx
        two.lastCentroidY = cy
        two.lastDistance = distance
        beginInteraction()
        event.preventDefault()
        applyTwoFinger(dx, dy, factor)
        return
      }
      const dx = cx - two.lastCentroidX
      const dy = cy - two.lastCentroidY
      const factor = two.lastDistance / distance
      two.lastCentroidX = cx
      two.lastCentroidY = cy
      two.lastDistance = distance
      if (dx === 0 && dy === 0 && factor === 1) return
      event.preventDefault()
      applyTwoFinger(dx, dy, factor)
      return
    }
    if (!single || single.pointerId !== event.pointerId) return
    if (!single.moved) {
      const totalDx = event.clientX - single.startX
      const totalDy = event.clientY - single.startY
      if (Math.hypot(totalDx, totalDy) < DRAG_THRESHOLD_PX) return
      single.moved = true
      single.lastX = single.startX
      single.lastY = single.startY
      beginInteraction()
    }
    const dx = event.clientX - single.lastX
    const dy = event.clientY - single.lastY
    if (dx === 0 && dy === 0) return
    single.lastX = event.clientX
    single.lastY = event.clientY
    event.preventDefault()
    const base = ensureState()
    if (single.pan) {
      applyOrbitState(panOrbit(base, dx, dy, worldPerPixel(base)))
    } else {
      applyOrbitState(rotateOrbit(base, dx, dy))
    }
  }

  const onPointerEnd = (event: PointerEvent): void => {
    if (!pointers.has(event.pointerId)) return
    pointers.delete(event.pointerId)
    try {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    } catch {
      // capture 非対応環境では無視
    }
    if (disposed) return
    if (options.isBlocked()) {
      resetInteraction()
      return
    }
    if (pointers.size === 0) {
      single = null
      two = null
      if (cameraMovedInGesture) {
        cameraMovedInGesture = false
        options.onMoveEnd?.()
      }
      return
    }
    if (two) {
      two = null
      const [pointerId, record] = [...pointers.entries()][0]
      single = {
        pointerId,
        pan: false,
        startX: record.x,
        startY: record.y,
        lastX: record.x,
        lastY: record.y,
        moved: false,
      }
    }
  }

  const onPointerCancel = (event: PointerEvent): void => {
    onPointerEnd(event)
  }

  const onLostPointerCapture = (event: PointerEvent): void => {
    onPointerEnd(event)
  }

  const onWheel = (event: WheelEvent): void => {
    if (disposed || options.isBlocked()) return
    event.preventDefault()
    const factor = wheelZoomFactor(event.deltaY, event.deltaMode)
    if (factor === 1) return
    beginInteraction()
    const current = ensureState()
    applyOrbitState(applyZoom(current, factor))
    cameraMovedInGesture = false
    options.onMoveEnd?.()
  }

  const onContextMenu = (event: MouseEvent): void => {
    if (!disposed && !options.isBlocked()) event.preventDefault()
  }

  const onBlur = (): void => {
    if (!disposed) resetInteraction()
  }

  const onWheelListener = onWheel as EventListener
  const onContextMenuListener = onContextMenu as EventListener
  const onBlurListener = onBlur as EventListener

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerEnd)
  canvas.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('lostpointercapture', onLostPointerCapture)
  canvas.addEventListener('wheel', onWheelListener, { passive: false })
  canvas.addEventListener('contextmenu', onContextMenuListener)
  window.addEventListener('blur', onBlurListener)

  return () => {
    if (disposed) return
    disposed = true
    for (const pointerId of pointers.keys()) {
      try {
        if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId)
      } catch {
        // capture 非対応環境では無視
      }
    }
    pointers.clear()
    single = null
    two = null
    canvas.removeEventListener('pointerdown', onPointerDown)
    canvas.removeEventListener('pointermove', onPointerMove)
    canvas.removeEventListener('pointerup', onPointerEnd)
    canvas.removeEventListener('pointercancel', onPointerCancel)
    canvas.removeEventListener('lostpointercapture', onLostPointerCapture)
    canvas.removeEventListener('wheel', onWheelListener)
    canvas.removeEventListener('contextmenu', onContextMenuListener)
    window.removeEventListener('blur', onBlurListener)
    canvas.style.touchAction = previousTouchAction
    controller.enableRotate = savedController.enableRotate
    controller.enableTilt = savedController.enableTilt
    controller.enableTranslate = savedController.enableTranslate
    controller.enableZoom = savedController.enableZoom
    controller.enableLook = savedController.enableLook
  }
}
