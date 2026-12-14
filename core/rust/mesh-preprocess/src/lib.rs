//! WASM replacements for the hot path of mesh preprocessing.
//!
//! The JavaScript versions in `core/src/buildingCapper.ts` use string-keyed
//! Maps. These functions use integer keys and Rust's HashMap, while keeping
//! the same traversal order so exported meshes remain deterministic.

use std::collections::HashMap;

use js_sys::{Array, Float32Array, Object, Reflect, Uint32Array};
use wasm_bindgen::prelude::*;

struct Mesh {
    positions: Vec<f32>,
    indices: Vec<u32>,
}

fn weld_impl(positions: &[f32], indices: &[u32], tolerance: f64) -> Mesh {
    let vertex_count = positions.len() / 3;
    if vertex_count == 0 {
        return Mesh {
            positions: Vec::new(),
            indices: Vec::new(),
        };
    }
    if !(tolerance > 0.0) || !tolerance.is_finite() {
        return Mesh {
            positions: positions.to_vec(),
            indices: indices.to_vec(),
        };
    }

    let mut cells: HashMap<(i64, i64, i64), Vec<u32>> = HashMap::new();
    let mut new_positions: Vec<f32> = Vec::with_capacity(positions.len());
    let mut remap: Vec<u32> = Vec::with_capacity(vertex_count);

    for i in 0..vertex_count {
        let x = positions[i * 3];
        let y = positions[i * 3 + 1];
        let z = positions[i * 3 + 2];
        let x64 = x as f64;
        let y64 = y as f64;
        let z64 = z as f64;

        // Divide exactly like the JS implementation; multiplying by a
        // reciprocal can land on the other side of a cell boundary.
        let cx = (x64 / tolerance).floor() as i64;
        let cy = (y64 / tolerance).floor() as i64;
        let cz = (z64 / tolerance).floor() as i64;

        let mut found: Option<u32> = None;
        'outer: for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    if let Some(list) = cells.get(&(cx + dx, cy + dy, cz + dz)) {
                        for &idx in list {
                            let o = idx as usize * 3;
                            let ox = new_positions[o];
                            let oy = new_positions[o + 1];
                            let oz = new_positions[o + 2];
                            if (ox as f64 - x64).abs() <= tolerance
                                && (oy as f64 - y64).abs() <= tolerance
                                && (oz as f64 - z64).abs() <= tolerance
                            {
                                found = Some(idx);
                                break 'outer;
                            }
                        }
                    }
                }
            }
        }

        let idx = match found {
            Some(idx) => idx,
            None => {
                let idx = (new_positions.len() / 3) as u32;
                cells
                    .entry((cx, cy, cz))
                    .or_default()
                    .push(idx);
                new_positions.extend_from_slice(&[x, y, z]);
                idx
            }
        };
        remap.push(idx);
    }

    let new_indices: Vec<u32> = indices
        .iter()
        .map(|&i| remap.get(i as usize).copied().unwrap_or(0))
        .collect();

    Mesh {
        positions: new_positions,
        indices: new_indices,
    }
}

#[inline]
fn edge_key(a: u32, b: u32) -> u64 {
    let (lo, hi) = if a < b { (a, b) } else { (b, a) };
    ((lo as u64) << 32) | hi as u64
}

fn split_impl(positions: &[f32], indices: &[u32]) -> Vec<Mesh> {
    let triangle_count = indices.len() / 3;
    if triangle_count == 0 {
        return Vec::new();
    }

    // Edge -> triangles that use it. Most edges have one or two triangles.
    let mut edge_to_triangles: HashMap<u64, Vec<u32>> =
        HashMap::with_capacity(triangle_count * 2);
    for tri in 0..triangle_count {
        let i0 = indices[tri * 3];
        let i1 = indices[tri * 3 + 1];
        let i2 = indices[tri * 3 + 2];
        for &(a, b) in &[(i0, i1), (i1, i2), (i2, i0)] {
            edge_to_triangles
                .entry(edge_key(a, b))
                .or_default()
                .push(tri as u32);
        }
    }

    let mut visited = vec![0u8; triangle_count];
    let mut stack: Vec<u32> = Vec::new();
    let mut components: Vec<Mesh> = Vec::new();

    for start in 0..triangle_count {
        if visited[start] != 0 {
            continue;
        }

        let mut tri_indices: Vec<u32> = Vec::new();
        stack.push(start as u32);
        visited[start] = 1;

        while let Some(tri) = stack.pop() {
            tri_indices.push(tri);

            let i0 = indices[tri as usize * 3];
            let i1 = indices[tri as usize * 3 + 1];
            let i2 = indices[tri as usize * 3 + 2];
            // Collect first, then mark and push to match the JS traversal.
            // On non-manifold edges the same neighbour can appear twice in
            // one step; re-check visited before enqueueing so a triangle is
            // never emitted more than once.
            let mut neighbors: Vec<u32> = Vec::new();
            for &(a, b) in &[(i0, i1), (i1, i2), (i2, i0)] {
                if let Some(list) = edge_to_triangles.get(&edge_key(a, b)) {
                    for &neighbor in list {
                        if neighbor != tri && visited[neighbor as usize] == 0 {
                            neighbors.push(neighbor);
                        }
                    }
                }
            }
            for neighbor in neighbors {
                if visited[neighbor as usize] != 0 {
                    continue;
                }
                visited[neighbor as usize] = 1;
                stack.push(neighbor);
            }
        }

        let mut used_verts: Vec<u32> = Vec::new();
        for &tri in &tri_indices {
            let base = tri as usize * 3;
            used_verts.push(indices[base]);
            used_verts.push(indices[base + 1]);
            used_verts.push(indices[base + 2]);
        }
        used_verts.sort_unstable();
        used_verts.dedup();

        let mut old_to_new: HashMap<u32, u32> = HashMap::with_capacity(used_verts.len());
        for (new_idx, &old_idx) in used_verts.iter().enumerate() {
            old_to_new.insert(old_idx, new_idx as u32);
        }

        let mut comp_positions: Vec<f32> = Vec::with_capacity(used_verts.len() * 3);
        for &old_idx in &used_verts {
            let base = old_idx as usize * 3;
            if base + 2 < positions.len() {
                comp_positions.extend_from_slice(&positions[base..base + 3]);
            } else {
                comp_positions.extend_from_slice(&[0.0, 0.0, 0.0]);
            }
        }

        let mut comp_indices: Vec<u32> = Vec::with_capacity(tri_indices.len() * 3);
        for &tri in &tri_indices {
            let base = tri as usize * 3;
            for &v in &indices[base..base + 3] {
                comp_indices.push(old_to_new.get(&v).copied().unwrap_or(0));
            }
        }

        components.push(Mesh {
            positions: comp_positions,
            indices: comp_indices,
        });
    }

    components
}

fn mesh_to_js(mesh: Mesh) -> JsValue {
    let obj = Object::new();
    let positions = Float32Array::from(&mesh.positions[..]);
    let indices = Uint32Array::from(&mesh.indices[..]);
    let _ = Reflect::set(&obj, &JsValue::from_str("positions"), &positions);
    let _ = Reflect::set(&obj, &JsValue::from_str("indices"), &indices);
    obj.into()
}

fn meshes_to_js(components: Vec<Mesh>) -> Array {
    let out = Array::new_with_length(components.len() as u32);
    for (i, mesh) in components.into_iter().enumerate() {
        out.set(i as u32, mesh_to_js(mesh));
    }
    out
}

#[wasm_bindgen]
pub fn weld(positions: &[f32], indices: &[u32], tolerance: f64) -> JsValue {
    let mesh = weld_impl(positions, indices, tolerance);
    mesh_to_js(mesh)
}

#[wasm_bindgen]
pub fn split(positions: &[f32], indices: &[u32]) -> Array {
    meshes_to_js(split_impl(positions, indices))
}

#[wasm_bindgen]
pub fn weld_and_split(positions: &[f32], indices: &[u32], tolerance: f64) -> Array {
    let welded = weld_impl(positions, indices, tolerance);
    meshes_to_js(split_impl(&welded.positions, &welded.indices))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weld_merges_near_duplicates() {
        let positions = [0.0, 0.0, 0.0, 1e-6, 0.0, 0.0, 1.0, 0.0, 0.0];
        let indices = [0, 1, 2];
        let mesh = weld_impl(&positions, &indices, 1e-5);
        assert_eq!(mesh.positions.len(), 6);
        assert_eq!(mesh.indices, vec![0, 0, 1]);
    }

    #[test]
    fn split_separates_disconnected_triangles() {
        let positions = [
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 10.0, 0.0, 0.0, 11.0, 0.0, 0.0,
            10.0, 1.0, 0.0,
        ];
        let indices = [0, 1, 2, 3, 4, 5];
        let components = split_impl(&positions, &indices);
        assert_eq!(components.len(), 2);
        assert_eq!(components[0].indices, vec![0, 1, 2]);
        assert_eq!(components[1].indices, vec![0, 1, 2]);
    }

    #[test]
    fn split_emits_each_triangle_once() {
        // Coincident faces with opposite winding share all three edges, so
        // the same neighbour is reachable more than once in one BFS step.
        let positions = [
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0,
        ];
        let indices = [0, 1, 2, 1, 3, 2, 0, 1, 3, 3, 0, 1];
        let components = split_impl(&positions, &indices);
        let triangles: usize = components.iter().map(|c| c.indices.len() / 3).sum();
        assert_eq!(components.len(), 1);
        assert_eq!(triangles, 4);
    }

    #[test]
    fn split_keeps_shared_edge_connected() {
        let positions = [
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0,
        ];
        let indices = [0, 1, 2, 1, 3, 2];
        let components = split_impl(&positions, &indices);
        assert_eq!(components.len(), 1);
        assert_eq!(components[0].positions.len(), 12);
        assert_eq!(components[0].indices.len(), 6);
    }
}
