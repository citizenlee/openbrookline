import * as THREE from 'three';
import { borrowClip, clonePerson, loadPerson, type PersonProto } from './blenderModels';
import { contactMaterial, contactPlane, contactTexture } from './contact';

// Boarding and alighting riders: the same rigged characters as the street pedestrians, from the same
// loader cache, in a small pool. Who rides, and when, is illustrative (see transitBoarding.ts).

/** Riders drawn at once. Each is a skinned character with its own mixer, so the pool stays small. */
export const PASSENGER_CAP = 20;
export const PASSENGER_LOW_CAP = 12;
/** Longest animation step, so a slow frame does not make the gait jump. */
const MAX_STEP = .05;
const OUTFITS = 8;

/** The pram is left out: it would pass through the door frames. */
export const RIDER_TYPES = ['young_professional', 'student', 'medical_female', 'older', 'resident'] as const;
export type RiderType = typeof RIDER_TYPES[number];

/** Stable look for a rider: depends only on the seed. */
export const riderLook = (seed: number) => ({
  type: RIDER_TYPES[seed % RIDER_TYPES.length] as RiderType,
  outfit: (seed >>> 8) % OUTFITS,
});

export interface PassengerInstance {
  /** identity across frames */
  key: string;
  seed: number;
  x: number;
  /** height of the soles */
  y: number;
  z: number;
  /** heading: local +Z (the way the character faces) turned about +Y */
  yaw: number;
  /** ground speed while walking, m/s */
  speed: number;
  /** 0 standing, 1 walking */
  walk: number;
  /** 0 to 1; drawn as a screen-door dissolve */
  fade: number;
  /** gait phase in radians, used to start the clips in step with the path */
  phase: number;
}

interface Gait { idle: THREE.AnimationClip | null; walk: THREE.AnimationClip; natural: number }
interface Model { proto: PersonProto; gait: Gait }
interface Actor {
  type: RiderType;
  outfit: number;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  idle: THREE.AnimationAction | null;
  walk: THREE.AnimationAction;
  natural: number;
  fade: { value: number };
  casts: boolean;
  owned: { dispose(): void }[];
}

/** Every material of an actor gets its own dissolve uniform; all of them share one shader program per base material. */
function ownMaterials(body: THREE.Object3D, fade: { value: number }): { dispose(): void }[] {
  const owned: { dispose(): void }[] = [];
  const copies = new Map<THREE.Material, THREE.Material>();
  const own = (source: THREE.Material) => {
    let copy = copies.get(source);
    if (!copy) {
      copy = source.clone();
      copy.onBeforeCompile = (shader) => {
        shader.uniforms.uFade = fade;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float uFade;')
          .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
if (uFade < .999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) >= uFade) discard;`);
      };
      copy.customProgramCacheKey = () => 'ob-transit-rider';
      copies.set(source, copy);
      owned.push(copy);
    }
    return copy;
  };
  body.traverse((node) => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
    if (mesh.isSkinnedMesh) owned.push(mesh.skeleton);
  });
  return owned;
}

/** Bounded pool of rigged riders. Without a browser (the Node checks) it only does the bookkeeping. */
export function createPassengerBatch(scene: THREE.Object3D) {
  const group = new THREE.Group();
  group.name = 'transit-passengers';
  scene.add(group);
  const shadows = new THREE.InstancedMesh(contactPlane(.74, .94, .016), contactMaterial(contactTexture(1, .05, 1), .62), PASSENGER_CAP);
  shadows.count = 0;
  shadows.frustumCulled = false;
  shadows.name = 'transit-passenger-shadows';
  group.add(shadows);

  const canLoad = typeof window !== 'undefined';
  let loading = false, settled = false;
  const models = new Map<RiderType, Model>();
  const active = new Map<string, Actor>();
  const free: Actor[] = [];
  const riders: PassengerInstance[] = [];
  const decal = new THREE.Matrix4(), scale = new THREE.Vector3();

  async function load() {
    const protos = new Map<RiderType, PersonProto>();
    await Promise.all(RIDER_TYPES.map((type) => loadPerson(type).then(
      (proto) => { protos.set(type, proto); },
      (error) => console.warn('Transit rider ' + type + ' unavailable', error),
    )));
    // The walkers ship a walk and the resident ships an idle. They share one skeleton, so each borrows the other.
    const idler = protos.get('resident'), walker = protos.get('young_professional') ?? protos.get('medical_female') ?? protos.get('student');
    for (const [type, proto] of protos) {
      if (type === 'resident') {
        if (walker) {
          const walk = borrowClip(proto, walker.clip, true);
          models.set(type, { proto, gait: { idle: proto.clip, walk: walk.clip, natural: walk.natural } });
        }
      } else {
        models.set(type, { proto, gait: { idle: idler ? borrowClip(proto, idler.clip, false).clip : null, walk: proto.clip, natural: proto.natural } });
      }
    }
    settled = true;
  }

  function dispose(actor: Actor) {
    actor.mixer.stopAllAction();
    actor.mixer.uncacheRoot(actor.mixer.getRoot());
    actor.root.removeFromParent();
    for (const item of actor.owned) item.dispose();
  }

  function build(type: RiderType, outfit: number): Actor {
    const { proto, gait } = models.get(type)!;
    const { root, body } = clonePerson(proto, type, outfit);
    const fade = { value: 1 };
    const owned = ownMaterials(body, fade);
    const mixer = new THREE.AnimationMixer(body);
    group.add(root);
    return {
      type, outfit, root, mixer, fade, owned, natural: gait.natural, casts: true,
      idle: gait.idle ? mixer.clipAction(gait.idle) : null, walk: mixer.clipAction(gait.walk),
    };
  }

  function acquire(rider: PassengerInstance): Actor | null {
    const look = riderLook(rider.seed);
    // A character that failed to load is replaced by the next one, the same way every time.
    let type = look.type;
    for (let i = 1; !models.has(type) && i < RIDER_TYPES.length; i++) type = RIDER_TYPES[(RIDER_TYPES.indexOf(look.type) + i) % RIDER_TYPES.length];
    if (!models.has(type)) return null;
    const match = free.findIndex((a) => a.type === type && a.outfit === look.outfit);
    let actor: Actor;
    if (match >= 0) actor = free.splice(match, 1)[0];
    else {
      if (free.length && active.size + free.length >= PASSENGER_CAP) dispose(free.shift()!);
      actor = build(type, look.outfit);
    }
    const turn = ((rider.phase / (2 * Math.PI)) % 1 + 1) % 1;
    for (const action of [actor.idle, actor.walk]) {
      if (!action) continue;
      action.reset().play();
      action.time = turn * action.getClip().duration;
    }
    active.set(rider.key, actor);
    return actor;
  }

  return {
    group,
    shadows,
    get count() { return riders.length; },
    riders: riders as readonly PassengerInstance[],
    /** test hook: pooled characters and what each active rider wears */
    debug: () => ({
      settled, pooled: active.size + free.length,
      actors: [...active].map(([key, a]) => ({ key, type: a.type, outfit: a.outfit, natural: a.natural, x: a.root.position.x, y: a.root.position.y, z: a.root.position.z, yaw: a.root.rotation.y })),
    }),
    begin() { riders.length = 0; },
    push(rider: PassengerInstance, cap = PASSENGER_CAP): boolean {
      if (riders.length >= Math.min(cap, PASSENGER_CAP)) return false;
      riders.push(rider);
      return true;
    },
    end(dt = 0) {
      if (riders.length && canLoad && !loading) { loading = true; void load(); }
      if (active.size) {
        const wanted = new Set(riders.map((r) => r.key));
        for (const [key, actor] of active) {
          if (wanted.has(key)) continue;
          active.delete(key);
          actor.root.visible = false;
          free.push(actor);
        }
      }
      const step = Math.max(0, Math.min(MAX_STEP, dt));
      let n = 0;
      for (const rider of riders) {
        // Wait for the whole cast, so nobody changes character when a later file arrives.
        const actor = canLoad ? (settled ? active.get(rider.key) ?? acquire(rider) : null) : null;
        if (canLoad && !actor) continue;
        if (actor) {
          actor.root.visible = true;
          actor.root.position.set(rider.x, rider.y, rider.z);
          actor.root.rotation.y = rider.yaw;
          actor.fade.value = rider.fade;
          const casts = rider.fade > .5;
          if (casts !== actor.casts) {
            actor.casts = casts;
            actor.root.traverse((node) => { if ((node as THREE.Mesh).isMesh) node.castShadow = casts; });
          }
          actor.walk.timeScale = rider.speed / actor.natural;
          if (actor.idle) {
            actor.walk.setEffectiveWeight(rider.walk);
            actor.idle.setEffectiveWeight(1 - rider.walk);
          } else if (rider.walk === 0) actor.walk.timeScale = 0;
          actor.mixer.update(step);
        }
        scale.set(rider.fade, 1, rider.fade);
        decal.makeRotationY(rider.yaw).scale(scale).setPosition(rider.x, rider.y, rider.z);
        shadows.setMatrixAt(n++, decal);
      }
      shadows.count = n;
      shadows.instanceMatrix.needsUpdate = true;
    },
  };
}

export type PassengerBatch = ReturnType<typeof createPassengerBatch>;
