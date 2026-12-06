// The Study mark's three.js scene (the compass + candle, extruded and lit), shared by the live mark (StudyMark3D),
// the weekly intro (components/intro/introMarkScene.js) and tools/render_mark3d_sprites.py, which bakes the sidebar logo
// from THIS file so the still, the hover turn and the live mark can never drift apart. `variant` is the twelve-step
// ladder (see StudyMark3D); the product renders 12. `halo` and `floor` default on; the sidebar bake turns both off
// (a glow and a floor shadow are noise at 46 px).
import * as THREE from 'three'

const GREEN = 0x34be70, RED = 0xe84c46, GOLD = 0xdcbb5e
const D = Math.PI / 180
function arcPts(r, a0, a1, n) { const o = []; for (let i = 0; i <= n; i++) { const a = a0 + ((a1 - a0) * i) / n; o.push([r * Math.cos(a), -r * Math.sin(a)]) } return o }
function ring(a0, a1, n) { return [...arcPts(37, a0, a1, n), ...arcPts(27, a1, a0, n)] }
function outlines(n) {
  return [
    { pts: ring(-173 * D, -97 * D, n), color: RED }, { pts: ring(-83 * D, -7 * D, n), color: GREEN },
    { pts: ring(97 * D, 173 * D, n), color: GREEN }, { pts: ring(7 * D, 83 * D, n), color: RED },
    { pts: [[-4.5, 19], [4.5, 19], [1.5, 50]], color: GREEN }, { pts: [[-4.5, -19], [4.5, -19], [-1.5, -50]], color: GREEN },
    { pts: [[-19, 4.5], [-19, -4.5], [-50, -1]], color: RED }, { pts: [[19, 4.5], [19, -4.5], [50, 1]], color: RED },
    { pts: [[-8, 17], [8, 17], [-8, -17]], color: GREEN }, { pts: [[8, 17], [8, -17], [-8, -17]], color: RED },
    { pts: [[-1.6, 25], [1.6, 25], [1.6, 17], [-1.6, 17]], color: GREEN }, { pts: [[-1.6, -17], [1.6, -17], [1.6, -25], [-1.6, -25]], color: GREEN },
  ]
}

/** The renderer settings the ladder adds (soft shadows from step 6; tone mapping and sRGB from step 9). */
export function configureRenderer(renderer, v) {
  renderer.shadowMap.enabled = v >= 6; renderer.shadowMap.type = THREE.PCFSoftShadowMap
  if (v >= 9) { renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.3 }
}

export function buildScene(v, { halo = true, floor = true } = {}) {
  const scene = new THREE.Scene()
  const group = new THREE.Group()
  const fine = v >= 7
  const depth = v >= 10 ? 11 : 9
  outlines(fine ? 64 : 18).forEach(({ pts, color }) => {
    const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)))
    const geo = new THREE.ExtrudeGeometry(shape, v >= 2
      ? { depth, bevelEnabled: true, bevelThickness: fine ? 1.5 : 1.0, bevelSize: fine ? 1.2 : 0.8, bevelSegments: fine ? 6 : 2, curveSegments: fine ? 24 : 6 }
      : { depth, bevelEnabled: false, curveSegments: 6 })
    geo.translate(0, 0, -depth / 2)
    const mat = v >= 5
      ? new THREE.MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.3 })
      : new THREE.MeshLambertMaterial({ color })
    const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = v >= 6
    group.add(mesh)
    if (v >= 8) {   // gold trim: the outline as a thin gold line along the edges
      const edges = new THREE.EdgesGeometry(geo, 40)
      group.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: GOLD, transparent: true, opacity: 0.55 })))
    }
  })
  if (v >= 12 && halo) {   // a soft halo behind the mark: a radial falloff in the shader (a canvas texture showed its square edge)
    const haloMesh = new THREE.Mesh(new THREE.PlaneGeometry(190, 190), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 vUv; void main() { float d = length(vUv - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); a = a * a * 0.3; gl_FragColor = vec4(vec3(0.86, 0.73, 0.37) * a, a); }',
    }))
    haloMesh.position.z = -30
    scene.add(haloMesh)
  }
  scene.add(group)
  if (v >= 3) { const key = new THREE.DirectionalLight(0xfff1c2, v >= 9 ? 2.4 : 1.6); key.position.set(-60, 80, 120); key.castShadow = v >= 6; key.shadow.mapSize.set(1024, 1024); Object.assign(key.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 10, far: 400 }); key.shadow.radius = 4; scene.add(key) }
  else { const l = new THREE.DirectionalLight(0xffffff, 1.4); l.position.set(0, 0, 100); scene.add(l) }
  if (v >= 4) { const fill = new THREE.DirectionalLight(0xbfd8ff, 0.7); fill.position.set(90, 20, 60); scene.add(fill); const rim = new THREE.DirectionalLight(GOLD, 1.2); rim.position.set(30, 40, -120); scene.add(rim) }
  scene.add(new THREE.HemisphereLight(0x2a2414, 0x050505, v >= 4 ? 0.9 : 0.5))
  if (v >= 6 && floor) { const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.45 })); floorMesh.rotation.x = -Math.PI / 2; floorMesh.position.y = -56; floorMesh.receiveShadow = true; scene.add(floorMesh) }
  const camera = new THREE.PerspectiveCamera(30, 1, 10, 1000); camera.position.set(0, v >= 10 ? 18 : 10, 235); camera.lookAt(0, -2, 0)
  group.rotation.x = v >= 10 ? 0.12 : 0.04
  return { scene, camera, group }
}

