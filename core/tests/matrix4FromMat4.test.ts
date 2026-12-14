import { describe, expect, it } from 'vitest'
import { Cartesian3, Matrix4 } from 'cesium'
import { matrix4FromMat4 } from '../src/meshBuilder'

describe('matrix4FromMat4', () => {
  it('preserves the column-major translation', () => {
    const translation = [12, 34, 56]
    const matrix = matrix4FromMat4([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...translation, 1])
    const actual = Matrix4.getTranslation(matrix, new Cartesian3())
    expect([actual.x, actual.y, actual.z]).toEqual(translation)
  })
})
