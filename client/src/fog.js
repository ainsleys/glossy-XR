// Fog over what is changing. A program at the laptop raises it over one region or over the whole room, changes the scene
// behind it, and lifts it, or asks the page to lift it once the changed asset is drawn. Nothing is stored. The page lifts
// every fog by itself after a time limit, so a message that never comes cannot leave somebody standing in it.
//
// One region is one see-through shell around the region's box, fixed in the room. The whole room is three.js's own distance
// fog. Setting scene.fog where there was none makes three.js build every material's program again, a stall in the
// headset, so the scene holds a fog of density 0 from the start and only its density changes. At density 0 the fog's
// share of every pixel is exactly 0.
import * as THREE from 'three';

const FADE_S = 0.33;               // in and out
const HOLD_MS = 20_000, HOLD_MAX_MS = 60_000;
const MAX_REGIONS = 6;             // at once, and as many ids for the whole room
const ID_MAX = 40;
const AT_MAX = 200;                // metres from the origin, per axis
const SIZE_MIN = 0.1, SIZE_MAX = 40;   // metres, per side of the box
const GREY = 0x808080;             // mid grey: a white fog is a glare in a headset
const DENSITY = 0.55;              // at full strength 54% of a surface 1.6 m away is fog (the floor at the feet of somebody standing stays visible), 93% at 3 m, 99% at 4 m
const FAR_M = 8;                   // the background takes the fog's colour as a surface this far away would
const ROUND = 6;                   // the shell is |x|^6 + |y|^6 + |z|^6 = 1: a box with round edges
const MARGIN = 1.28;               // the shell's half side over the box's; the box's corners touch the shell at 3^(1/6) = 1.2

/** The unit shell: 320 triangles, with the normals of the rounded box (before scaling). */
function shellGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 3), p = g.attributes.position, n = g.attributes.normal, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    v.divideScalar((Math.abs(v.x) ** ROUND + Math.abs(v.y) ** ROUND + Math.abs(v.z) ** ROUND) ** (1 / ROUND));
    p.setXYZ(i, v.x, v.y, v.z);
    v.set(v.x ** (ROUND - 1), v.y ** (ROUND - 1), v.z ** (ROUND - 1)).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeBoundingSphere(); g.computeBoundingBox();
  return g;
}
const VERTEX = /* glsl */`
  varying vec3 vNormalW, vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vNormalW = normal / vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));   // the shell is scaled, never turned
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;
const FRAGMENT = /* glsl */`
  uniform float uStrength, uTime;
  uniform vec3 uColor;
  varying vec3 vNormalW, vWorld;
  void main() {
    float facing = abs(dot(normalize(vNormalW), normalize(cameraPosition - vWorld)));
    float soft = smoothstep(0.0, 0.8, facing);             // nothing at the outline, full where the shell faces the eye
    float drift = sin(vWorld.x * 3.1 + uTime * 0.5 + 1.4 * sin(vWorld.z * 2.3 - uTime * 0.3))
                * sin(vWorld.y * 2.7 - uTime * 0.4 + 1.2 * sin(vWorld.x * 1.9 + uTime * 0.2));
    gl_FragColor = vec4(uColor * (1.0 + 0.12 * drift), uStrength * soft * (0.92 + 0.06 * drift));
    #include <colorspace_fragment>
  }`;

/**
 * Keep the fog off something that belongs to the person or to the tool: hands, panels, marks. `over`: also draw it after
 * the shells, for an opaque mesh (the shells are drawn after everything opaque and before everything see-through).
 */
export function clearOfFog(object, { over = false } = {}) {
  object.traverse((o) => {
    for (const m of [o.material].flat()) {
      if (!m || (m.fog !== true && !over)) continue;
      if (m.fog === true) m.fog = false;
      if (over) m.transparent = true;
      m.needsUpdate = true;
    }
  });
}

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const triple = (v, clean) => (Array.isArray(v) && v.length === 3 && v.every(isNumber) ? v.map(clean) : null);
const clamp = THREE.MathUtils.clamp;

/**
 * @param {object} o
 * @param {THREE.Scene} o.scene its fog is set here and its background colour follows the whole-room fog
 * @param {(id: string) => ({ here: boolean, drawn: boolean, box: THREE.Box3 | null })} o.asset what the page has of an asset
 * @param {() => boolean} o.hasSplats whether a Gaussian splat is shown
 * @param {(type: string, data: object) => void} o.log
 */
export function createFog({ scene, asset, hasSplats, log }) {
  const roomFog = scene.fog = new THREE.FogExp2(GREY, 0);
  const plain = scene.background.clone(), grey = new THREE.Color(GREY);
  const geometry = shellGeometry();
  const shells = Array.from({ length: MAX_REGIONS }, () => {
    const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, side: THREE.DoubleSide,   // both sides in one draw (ShaderMaterial), so it is there for a person inside it
      uniforms: { uStrength: { value: 0 }, uTime: { value: 0 }, uColor: { value: grey } },
    }));
    mesh.name = 'fog-shell'; mesh.visible = false; mesh.raycast = () => {};
    mesh.renderOrder = -1;                                  // before the see-through hands, panels and marks, which stay readable
    scene.add(mesh);
    return mesh;
  });
  const regions = [];                // { id, whole, box, up, strength, until, asset, shell }
  const size = new THREE.Vector3();
  let time = 0, saidSplats = false;
  let warm = 1;                      // frames in which every shell is drawn with strength 0, so that its program is built then and not at the first fog

  function place(r) {
    r.box.getCenter(r.shell.position);
    r.shell.scale.copy(r.box.getSize(size)).multiplyScalar(MARGIN / 2);
  }
  function command(args) {
    const id = typeof args.id === 'string' ? args.id.trim().slice(0, ID_MAX) : '';
    const refuse = (why) => log('fog:refused', { id, why });
    if (!id) return refuse('id');
    if (args.lift === true) { for (const r of regions) if (r.id === id) r.up = false; return; }
    const whole = args.whole === true;
    let r;
    if (whole || args.at !== undefined || args.size !== undefined) {
      const at = triple(args.at, (v) => clamp(v, -AT_MAX, AT_MAX)), dims = triple(args.size, (v) => clamp(v, SIZE_MIN, SIZE_MAX));
      if (!whole && (!at || !dims)) return refuse('at and size must be three numbers each');
      for (const o of regions) if (o.id === id && o.whole !== whole) o.up = false;   // the id moves from a region to the room, or back
      r = regions.find((o) => o.id === id && o.whole === whole);
      if (!r) {
        const shell = whole ? null : shells.find((s) => !regions.some((o) => o.shell === s));
        if (whole ? regions.filter((o) => o.whole).length >= MAX_REGIONS : !shell) return refuse('too many at once');
        regions.push(r = { id, whole, box: new THREE.Box3(), up: false, strength: 0, asset: null, shell });
      }
      if (!r.up) r.asset = null;                            // raised again while it lifts: a new fog. Raised while it is up: only its place, size and time change
      r.up = true;
      r.until = performance.now() + (isNumber(args.holdMs) ? clamp(args.holdMs, 0, HOLD_MAX_MS) : HOLD_MS);
      if (!whole) { r.box.setFromCenterAndSize(new THREE.Vector3(...at), new THREE.Vector3(...dims)); place(r); }
      if (!saidSplats && hasSplats()) { saidSplats = true; log('fog:splats', { covered: false }); }   // the splat renderer has shaders of its own: the room's fog does not reach them
    }
    if (args.liftWhenDrawn !== undefined) {
      r ||= regions.find((o) => o.id === id && o.up);
      if (!r || typeof args.liftWhenDrawn !== 'string') return refuse('liftWhenDrawn needs a raised fog and an asset id');
      r.asset = args.liftWhenDrawn.slice(0, ID_MAX);
    } else if (!r) refuse('nothing to do');
  }

  /** Once a frame, before the scene is drawn. */
  function update(dt) {
    time += dt;
    const now = performance.now();
    let room = 0;
    for (let i = regions.length - 1; i >= 0; i--) {
      const r = regions[i];
      if (r.up && r.asset) {
        const a = asset(r.asset);
        if (a.here && !r.whole && !r.box.containsBox(a.box)) { r.box.union(a.box); place(r); }   // the real thing is larger than what was announced: cover it from its first frame
        if (a.drawn) r.up = false;
      }
      if (r.up && now > r.until) { r.up = false; log('fog:timeout', { id: r.id }); }
      r.strength = clamp(r.strength + (r.up ? dt : -dt) / FADE_S, 0, 1);
      if (!r.up && r.strength === 0) { regions.splice(i, 1); continue; }
      const eased = THREE.MathUtils.smoothstep(r.strength, 0, 1);
      if (r.whole) room = Math.max(room, eased);
      else { r.shell.material.uniforms.uStrength.value = eased; r.shell.material.uniforms.uTime.value = time; }
    }
    roomFog.density = DENSITY * room;
    scene.background.lerpColors(plain, grey, room ? 1 - Math.exp(-((roomFog.density * FAR_M) ** 2)) : 0);
    for (const s of shells) {
      const used = regions.some((r) => r.shell === s);
      s.visible = used || warm > 0;
      s.frustumCulled = used;
      if (!used) s.material.uniforms.uStrength.value = 0;
    }
    if (warm > 0) warm--;
  }

  return {
    command, update, shells, roomFog,
    /** Draw every shell once more with strength 0: a headset session draws to another target and may need another program. */
    warmUp() { warm = 1; },
    /** Take every fog away: another project opens. */
    clear() { for (const r of regions) { r.up = false; r.strength = 0; } },
    get state() { return regions.map((r) => ({ id: r.id, whole: r.whole, up: r.up, strength: r.strength })); },
  };
}
