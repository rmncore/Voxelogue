import * as THREE from './vendor/three.module.js';
import { blinkClosure, saccadeGaze, springFollow, onset, pendulumAngles, smoothNoise, seedFrom, clamp,
  smoothSamples }
  from './naturalism.js';

const CAMPFIRE_MASCOT_YAW = -0.12;
const MASCOT_ARM_Y = -0.12;
const MASCOT_ARM_X = 0.38;
const MASCOT_ARM_BLOCK_OFFSET_X = 0.05;
// Lower only the occupied Campfire arm so the hand and skewer read below the
// face. Claude's free arm keeps its ordinary height; the mount stays lateral.
const CAMPFIRE_MASCOT_ARM_Y = -0.30;
const CAMPFIRE_MASCOT_GRIP_YAW_DRIFT = 0.055;
const CAMPFIRE_MASCOT_GRIP_YAW_TOLERANCE = 0.075;
// Keep Claude's occupied Campfire arm on the lower lateral mount, below his
// eyes. The grip stays centered on the side block, never on the face plane.
const CAMPFIRE_MASCOT_ARM_CENTER_LOCAL = Object.freeze([
  -(MASCOT_ARM_X + MASCOT_ARM_BLOCK_OFFSET_X), CAMPFIRE_MASCOT_ARM_Y, 0,
]);
const CAMPFIRE_MASCOT_GRIP_LOCAL = Object.freeze([-0.05, 0, 0]);
const QUICK_PLACE_SET_IDS = new Set([
  'kitchen', 'living-room', 'bedroom', 'store', 'restaurant', 'office-place', 'bank',
  'wedding-hall', 'garage-startup', 'classroom', 'clinic', 'corner-cafe',
]);
const campfireGripRaycaster = new THREE.Raycaster();
const HUMAN_NOD_HEAD_PITCH = 0.45;
const DESK_HUMAN_CLOSEUP_NOD_HEAD_PITCH = 0.52;
const HUMAN_NOD_BODY_PITCH = 0.06;
const HUMAN_NOD_WAIST_PITCH = 0.012;
const material = (color) => new THREE.MeshStandardMaterial({
  color, flatShading: true, roughness: 0.92, metalness: 0,
});
const unlit = (color) => new THREE.MeshBasicMaterial({ color });

// Deterministic, irregular mascot blinks: 2.2-4.6 s apart, with an
// occasional double blink. Seek-safe because it depends only on time.
function mascotBlink(t) {
  const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  let start = 1.3;
  for (let i = 0; start <= t; i++) {
    const r = hash(i);
    if (t < start + 0.11) return true;
    if (r > 0.78 && t >= start + 0.22 && t < start + 0.32) return true;
    start += 2.2 + 2.4 * r;
  }
  return false;
}

function mesh(parent, geometry, finish, x, y, z) {
  const object = new THREE.Mesh(geometry, finish);
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}

function box(parent, finish, x, y, z, w, h, d) {
  return mesh(parent, new THREE.BoxGeometry(w, h, d), finish, x, y, z);
}

function group(parent, x, y, z) {
  const result = new THREE.Group();
  result.position.set(x, y, z);
  parent.add(result);
  return result;
}

// Hang set pieces from a pivot at their attachment point so they can sway
// like a pendulum. Parts keep their exact rest position.
function hangFrom(parent, [x, y, z], parts, { length, amplitude, seed = 0 }) {
  const pivot = group(parent, x, y, z);
  for (const part of parts) {
    part.position.x -= x;
    part.position.y -= y;
    part.position.z -= z;
    pivot.add(part);
  }
  pivot.userData.swing = { length, amplitude, seed };
  return pivot;
}

// Plants and other rooted pieces bend slightly from their base.
function rootAt(parent, [x, y, z], parts, { amplitude, seed = 0 }) {
  const pivot = hangFrom(parent, [x, y, z], parts, { length: 1, amplitude: 0, seed });
  pivot.userData.swing = null;
  pivot.userData.sway = { amplitude, seed };
  return pivot;
}

function poseBlockSegment(segment, start, end) {
  const direction = end.clone().sub(start);
  const length = direction.length();
  segment.visible = length > 0.012;
  if (!segment.visible) return;
  segment.position.copy(start).add(end).multiplyScalar(0.5);
  segment.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), direction.normalize());
  segment.scale.set(length, 1, 1);
}

function segmentOverlapsBox(start, end, bounds, ignoreGrip = 0.12, step = 0.015) {
  const length = start.distanceTo(end);
  if (length <= ignoreGrip) return false;
  const count = Math.ceil((length - ignoreGrip) / step);
  for (let index = 0; index <= count; index++) {
    const along = ignoreGrip + (length - ignoreGrip) * index / count;
    if (bounds.containsPoint(start.clone().lerp(end, along / length))) return true;
  }
  return false;
}

function pointOverlapsBox(point, bounds, radius) {
  return point.distanceTo(bounds.clampPoint(point.clone(), new THREE.Vector3())) <= radius;
}

function segmentOverlapsObjectBounds(start, end, root, radius, ignoreGrip = 0.12, step = 0.015) {
  const length = start.distanceTo(end);
  if (length <= ignoreGrip) return false;
  const meshes = [];
  root.traverse(object => {
    if (!object.isMesh || !object.visible || !object.geometry) return;
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
    if (!object.geometry.boundingBox) return;
    object.updateWorldMatrix(true, false);
    const scale = new THREE.Vector3();
    object.getWorldScale(scale);
    const minimumScale = Math.max(0.0001,
      Math.min(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)));
    meshes.push({
      inverse: object.matrixWorld.clone().invert(),
      bounds: object.geometry.boundingBox.clone().expandByScalar(radius / minimumScale),
    });
  });
  for (let along = ignoreGrip; along <= length; along += step) {
    const worldPoint = start.clone().lerp(end, along / length);
    if (meshes.some(mesh => mesh.bounds.containsPoint(worldPoint.clone().applyMatrix4(mesh.inverse)))) {
      return true;
    }
  }
  return false;
}

function pointOverlapsObjectBounds(point, root, radius) {
  const meshes = [];
  root.traverse(object => {
    if (!object.isMesh || !object.visible || !object.geometry) return;
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
    if (!object.geometry.boundingBox) return;
    object.updateWorldMatrix(true, false);
    const scale = new THREE.Vector3();
    object.getWorldScale(scale);
    const minimumScale = Math.max(0.0001,
      Math.min(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)));
    meshes.push({
      inverse: object.matrixWorld.clone().invert(),
      bounds: object.geometry.boundingBox.clone().expandByScalar(radius / minimumScale),
    });
  });
  return meshes.some(mesh => mesh.bounds.containsPoint(point.clone().applyMatrix4(mesh.inverse)));
}

function isVisibleInHierarchy(object) {
  for (let current = object; current; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

function transformedMeshBounds(meshObject) {
  if (!meshObject.geometry.boundingBox) meshObject.geometry.computeBoundingBox();
  const bounds = meshObject.geometry.boundingBox;
  if (!bounds) return null;
  meshObject.updateWorldMatrix(true, false);
  const center = bounds.getCenter(new THREE.Vector3()).applyMatrix4(meshObject.matrixWorld);
  const half = bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const matrix = meshObject.matrixWorld.elements;
  const edges = [
    new THREE.Vector3(matrix[0], matrix[1], matrix[2]).multiplyScalar(half.x),
    new THREE.Vector3(matrix[4], matrix[5], matrix[6]).multiplyScalar(half.y),
    new THREE.Vector3(matrix[8], matrix[9], matrix[10]).multiplyScalar(half.z),
  ];
  return { center, edges };
}

function visibleMeshBounds(root) {
  const result = [];
  root.traverse(object => {
    if (!object.isMesh || !object.geometry || !isVisibleInHierarchy(object)) return;
    const bounds = transformedMeshBounds(object);
    if (bounds) result.push(bounds);
  });
  return result;
}

function transformedBoundsOverlapDepth(first, second) {
  const axes = [
    first.edges[1].clone().cross(first.edges[2]),
    first.edges[2].clone().cross(first.edges[0]),
    first.edges[0].clone().cross(first.edges[1]),
    second.edges[1].clone().cross(second.edges[2]),
    second.edges[2].clone().cross(second.edges[0]),
    second.edges[0].clone().cross(second.edges[1]),
  ];
  for (const edgeA of first.edges) {
    for (const edgeB of second.edges) axes.push(edgeA.clone().cross(edgeB));
  }
  const centerDelta = second.center.clone().sub(first.center);
  let minimumDepth = Infinity;
  for (const axis of axes) {
    const length = axis.length();
    if (length < 1e-8) continue;
    axis.multiplyScalar(1 / length);
    const radiusA = first.edges.reduce((sum, edge) => sum + Math.abs(edge.dot(axis)), 0);
    const radiusB = second.edges.reduce((sum, edge) => sum + Math.abs(edge.dot(axis)), 0);
    const depth = radiusA + radiusB - Math.abs(centerDelta.dot(axis));
    minimumDepth = Math.min(minimumDepth, depth);
    if (depth <= 0) return depth;
  }
  return minimumDepth;
}

function transformedBoundsOverlap(first, second, penetrationTolerance = 0.008) {
  return transformedBoundsOverlapDepth(first, second) > penetrationTolerance;
}

function projectedConvexHull2D(points) {
  const sorted = [...new Map(points.map(point => [
    `${point.x.toFixed(8)},${point.y.toFixed(8)}`, { x: point.x, y: point.y },
  ])).values()].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (origin, a, b) =>
    (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
  const lower = [];
  for (const point of sorted) {
    while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (const point of [...sorted].reverse()) {
    while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function projectedBoxHull2D(object, camera) {
  object.geometry.computeBoundingBox();
  const { min, max } = object.geometry.boundingBox;
  const points = [];
  for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) {
    for (const z of [min.z, max.z]) {
      points.push(object.localToWorld(new THREE.Vector3(x, y, z)).project(camera));
    }
  }
  return projectedConvexHull2D(points);
}

function polygonArea2D(polygon) {
  if (polygon.length < 3) return 0;
  let twiceArea = 0;
  for (let index = 0; index < polygon.length; index++) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return Math.abs(twiceArea) / 2;
}

function convexPolygonIntersection2D(subject, clip) {
  let output = subject;
  const cross = (start, end, point) =>
    (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
  for (let edgeIndex = 0; edgeIndex < clip.length && output.length; edgeIndex++) {
    const edgeStart = clip[edgeIndex];
    const edgeEnd = clip[(edgeIndex + 1) % clip.length];
    const input = output;
    output = [];
    let previous = input.at(-1);
    let previousInside = cross(edgeStart, edgeEnd, previous) >= -1e-10;
    for (const current of input) {
      const currentInside = cross(edgeStart, edgeEnd, current) >= -1e-10;
      if (currentInside !== previousInside) {
        const segment = { x: current.x - previous.x, y: current.y - previous.y };
        const edge = { x: edgeEnd.x - edgeStart.x, y: edgeEnd.y - edgeStart.y };
        const denominator = segment.x * edge.y - segment.y * edge.x;
        if (Math.abs(denominator) > 1e-12) {
          const offset = { x: edgeStart.x - previous.x, y: edgeStart.y - previous.y };
          const amount = (offset.x * edge.y - offset.y * edge.x) / denominator;
          output.push({ x: previous.x + amount * segment.x, y: previous.y + amount * segment.y });
        }
      }
      if (currentInside) output.push(current);
      previous = current;
      previousInside = currentInside;
    }
  }
  return output;
}

function polygonOutsideFraction(subject, clip) {
  const subjectArea = polygonArea2D(subject);
  if (subjectArea <= 1e-12) return 0;
  return Math.max(0, Math.min(1,
    1 - polygonArea2D(convexPolygonIntersection2D(subject, clip)) / subjectArea));
}

function pointSegmentDistance2D(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  const amount = lengthSquared > 0
    ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared))
    : 0;
  return Math.hypot(point.x - (start.x + amount * dx), point.y - (start.y + amount * dy));
}

function pointNearConvexPolygon2D(point, polygon, margin = 0) {
  if (polygon.length < 3) return false;
  let side = 0;
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    const cross = (end.x - start.x) * (point.y - start.y)
      - (end.y - start.y) * (point.x - start.x);
    if (Math.abs(cross) <= 1e-10) continue;
    const nextSide = Math.sign(cross);
    if (side && nextSide !== side) {
      return margin > 0 && polygon.some((edgeStart, edgeIndex) =>
        pointSegmentDistance2D(point, edgeStart, polygon[(edgeIndex + 1) % polygon.length]) <= margin);
    }
    side = nextSide;
  }
  return true;
}

function segmentsIntersect2D(a, b, c, d) {
  const cross = (start, end, point) =>
    (end.x - start.x) * (point.y - start.y) - (end.y - start.y) * (point.x - start.x);
  const abC = cross(a, b, c), abD = cross(a, b, d);
  const cdA = cross(c, d, a), cdB = cross(c, d, b);
  const onSegment = (start, end, point) =>
    point.x >= Math.min(start.x, end.x) - 1e-10
      && point.x <= Math.max(start.x, end.x) + 1e-10
      && point.y >= Math.min(start.y, end.y) - 1e-10
      && point.y <= Math.max(start.y, end.y) + 1e-10;
  if (abC * abD < 0 && cdA * cdB < 0) return true;
  return (Math.abs(abC) <= 1e-10 && onSegment(a, b, c))
    || (Math.abs(abD) <= 1e-10 && onSegment(a, b, d))
    || (Math.abs(cdA) <= 1e-10 && onSegment(c, d, a))
    || (Math.abs(cdB) <= 1e-10 && onSegment(c, d, b));
}

function segmentNearConvexPolygon2D(start, end, polygon, margin = 0) {
  if (pointNearConvexPolygon2D(start, polygon, margin)
      || pointNearConvexPolygon2D(end, polygon, margin)) return true;
  for (let index = 0; index < polygon.length; index++) {
    const edgeStart = polygon[index];
    const edgeEnd = polygon[(index + 1) % polygon.length];
    if (segmentsIntersect2D(start, end, edgeStart, edgeEnd)) return true;
    if (margin > 0 && Math.min(
      pointSegmentDistance2D(start, edgeStart, edgeEnd),
      pointSegmentDistance2D(end, edgeStart, edgeEnd),
      pointSegmentDistance2D(edgeStart, start, end),
      pointSegmentDistance2D(edgeEnd, start, end),
    ) <= margin) return true;
  }
  return false;
}

function assertHeldPropsClearOfOtherActors(actors, set, time) {
  const actorsWithProps = Object.entries(actors).filter(([, actor]) => actor.parent.visible
    && ((actor.heldProp && isVisibleInHierarchy(actor.heldProp))
      || (actor.cup && actor.cup !== actor.heldProp && isVisibleInHierarchy(actor.cup))
      || (actor.teachingPointer && isVisibleInHierarchy(actor.teachingPointer))));
  if (!actorsWithProps.length) return;

  const targetBoundsByActor = new Map();
  for (const [actorId, actor] of Object.entries(actors)) {
    if (!actor.parent.visible) continue;
    const targets = [];
    for (const { object, label } of actor.clearanceTargets ?? []) {
      if (!isVisibleInHierarchy(object)) continue;
      const bounds = visibleMeshBounds(object);
      if (bounds.length) targets.push({ label, bounds });
    }
    targetBoundsByActor.set(actorId, targets);
  }

  for (const [propActorId, propActor] of actorsWithProps) {
    const props = [];
    if (propActor.heldProp && isVisibleInHierarchy(propActor.heldProp)) {
      props.push({ root: propActor.heldProp, label: `held ${propActor.holding ?? 'prop'}` });
    }
    if (propActor.cup && propActor.cup !== propActor.heldProp && isVisibleInHierarchy(propActor.cup)) {
      props.push({ root: propActor.cup, label: 'sip cup' });
    }
    if (propActor.teachingPointer && isVisibleInHierarchy(propActor.teachingPointer)) {
      props.push({ root: propActor.teachingPointer, label: 'teaching pointer' });
    }
    for (const { root, label: propLabel } of props) {
      const propBounds = visibleMeshBounds(root);
      const wearableHeadphones = root === propActor.heldProp && propActor.holding === 'headphones';
      const deskLaptop = root === propActor.heldProp && propActor.holding === 'laptop';
      if (!wearableHeadphones && !deskLaptop) {
        for (const { object, label: targetLabel } of propActor.clearanceTargets ?? []) {
          if (!isVisibleInHierarchy(object) || isAncestorOfOrSelf(object, root)) continue;
          const targetBounds = visibleMeshBounds(object);
          const overlaps = propBounds.some(prop => targetBounds.some(target =>
            transformedBoundsOverlap(prop, target)));
          if (overlaps) {
            throw new Error(`${set} clearance failed at ${time.toFixed(3)}s: ${propActorId}'s ${propLabel} overlaps its own ${targetLabel}.`);
          }
        }
      }
      for (const [targetActorId, targets] of targetBoundsByActor) {
        if (targetActorId === propActorId) continue;
        for (const { label: targetLabel, bounds: targetBounds } of targets) {
          const overlaps = propBounds.some(prop => targetBounds.some(target =>
            transformedBoundsOverlap(prop, target)));
          if (overlaps) {
            throw new Error(`${set} clearance failed at ${time.toFixed(3)}s: ${propActorId}'s ${propLabel} overlaps ${targetActorId}'s ${targetLabel}.`);
          }
        }
      }
    }
  }
}

function assertHumanBodyJoin(actors, set, time) {
  for (const [actorId, actor] of Object.entries(actors)) {
    if (!actor.parent.visible || !actor.torso || !actor.upperBody) continue;
    const pelvis = actor.seatedBody?.visible ? actor.seatedPelvis
      : actor.standingBody?.visible ? actor.standingPelvis : null;
    if (!pelvis || !isVisibleInHierarchy(actor.torso) || !isVisibleInHierarchy(pelvis)) continue;

    const torsoBounds = transformedMeshBounds(actor.torso);
    const pelvisBounds = transformedMeshBounds(pelvis);
    const overlapDepth = torsoBounds && pelvisBounds
      ? transformedBoundsOverlapDepth(torsoBounds, pelvisBounds) : -Infinity;
    if (overlapDepth < 0.025) {
      throw new Error(`${set} body continuity failed at ${time.toFixed(3)}s: ${actorId}'s shirt and pelvis overlap by only ${overlapDepth.toFixed(3)} world units. Keep the torso and lower body aligned at the shared waist.`);
    }
  }
}

function assertCampfireMascotGripPosition(actors, set, time, camera, shotName) {
  if (set !== 'campfire') return;
  for (const [actorId, actor] of Object.entries(actors)) {
    if (!actor.parent.visible || !actor.roastingStick?.visible || actor.elbows || !actor.bodyPivot) continue;
    const gripPoint = actor.roastingHandPoint;
    const armBlock = actor.armBlocks?.[0];
    if (!gripPoint || !armBlock) continue;

    const localArmCenter = actor.bodyPivot.worldToLocal(
      armBlock.getWorldPosition(new THREE.Vector3()));
    const localGrip = gripPoint.clone().sub(armBlock.position);
    if (Math.abs(localArmCenter.x - CAMPFIRE_MASCOT_ARM_CENTER_LOCAL[0]) > 0.025
        || Math.abs(localArmCenter.y - CAMPFIRE_MASCOT_ARM_Y) > 0.025
        || Math.abs(localArmCenter.z) > 0.025
        || Math.abs(localGrip.x) > 0.015 || Math.abs(localGrip.y) > 0.015
        || Math.abs(localGrip.z) > 0.015) {
      throw new Error(`${set} grip position failed at ${time.toFixed(3)}s: ${actorId}'s skewer must meet the center of the lower lateral hand block, not the face.`);
    }
    if (Number.isFinite(actor.campfireGripFacingYaw)
        && Math.abs(actor.head.rotation.y - actor.campfireGripFacingYaw)
          > CAMPFIRE_MASCOT_GRIP_YAW_TOLERANCE) {
      throw new Error(`${set} grip facing failed at ${time.toFixed(3)}s: ${actorId}'s held-skewer pose must keep the normal side hand beside the body; use a nod or tilt instead of a horizontal turn.`);
    }

    // Correct coordinates are not enough if the camera sees the stick but
    // the mascot's grip is hidden behind the cube. Check both the ordinary
    // arm block and the exact grip point so the skewer cannot appear to start
    // at Claude's mouth or float beside his body.
    if (camera && ['mascot', 'two', 'wide', 'campfire-ots'].includes(shotName)) {
      camera.updateMatrixWorld(true);
      const handCenter = armBlock.getWorldPosition(new THREE.Vector3());
      const handNdc = handCenter.clone().project(camera);
      if (handNdc.z < -1 || handNdc.z > 1 || Math.abs(handNdc.x) > 1 || Math.abs(handNdc.y) > 1) {
        throw new Error(`${set} grip visibility failed at ${time.toFixed(3)}s: ${actorId}'s hand block is outside the ${shotName} camera frame.`);
      }
      const eyeHulls = (actor.eyes ?? []).map(eye => projectedBoxHull2D(eye, camera));
      const eyeBottomNdc = Math.min(...eyeHulls.flat().map(point => point.y));
      if (Number.isFinite(eyeBottomNdc) && handNdc.y >= eyeBottomNdc - 0.012) {
        throw new Error(`${set} grip height failed at ${time.toFixed(3)}s: ${actorId}'s side hand must stay visibly below the eyes in the ${shotName} shot.`);
      }
      const gripWorld = actor.roastingHand.localToWorld(gripPoint.clone());
      const gripNdc = gripWorld.clone().project(camera);
      if (gripNdc.z < -1 || gripNdc.z > 1 || Math.abs(gripNdc.x) > 1 || Math.abs(gripNdc.y) > 1) {
        throw new Error(`${set} grip visibility failed at ${time.toFixed(3)}s: ${actorId}'s normal side-hand grip is outside the ${shotName} camera frame.`);
      }
      // The hand can be correctly mounted in 3D and still look as if it comes
      // out of the mascot's face from an oblique camera. Keep the grip outside
      // the projected cube silhouette; re-stage the camera instead of moving
      // the hand toward the front or mouth area.
      const bodyCorners = [];
      for (const x of [-0.37, 0.37]) for (const y of [-0.32, 0.32]) {
        for (const z of [-0.31, 0.31]) {
          bodyCorners.push(actor.bodyPivot.localToWorld(new THREE.Vector3(x, y, z)).project(camera));
        }
      }
      const bodySilhouette = projectedConvexHull2D(bodyCorners);
      const handSilhouette = projectedBoxHull2D(armBlock, camera);
      const visibleHandFraction = polygonOutsideFraction(handSilhouette, bodySilhouette);
      if (visibleHandFraction < 0.25) {
        throw new Error(`${set} grip framing failed at ${time.toFixed(3)}s: only ${(visibleHandFraction * 100).toFixed(1)}% of ${actorId}'s side hand projects outside the cube silhouette in the ${shotName} shot. Re-stage the camera so the hand reads beside the body.`);
      }
      const stickStart = actor.roastingStick.getWorldPosition(new THREE.Vector3());
      const stickEnd = actor.roastingStick.localToWorld(actor.roastingMarshmallow.position.clone());
      // The first portion is the intentional hand-to-shaft attachment. Check
      // the rest of the rod against the true projected cube hull so contact at
      // the normal side mount does not count as a face-crossing error.
      const projectedStickStart = stickStart.clone().lerp(stickEnd, 0.10).project(camera);
      const projectedStickEnd = stickEnd.project(camera);
      if (segmentNearConvexPolygon2D(projectedStickStart, projectedStickEnd, bodySilhouette, 0.001)) {
        throw new Error(`${set} skewer framing failed at ${time.toFixed(3)}s: ${actorId}'s stick or marshmallow crosses the cube silhouette in the ${shotName} shot. Re-stage the camera to keep the fire-side grip and roasting target beside the body.`);
      }
      const gripRay = gripWorld.clone().sub(camera.position);
      const gripDistance = gripRay.length();
      campfireGripRaycaster.set(camera.position, gripRay.normalize());
      campfireGripRaycaster.near = 0;
      campfireGripRaycaster.far = gripDistance + 0.01;
      const firstBodyHit = campfireGripRaycaster.intersectObject(actor.bodyPivot, true)[0];
      if (!firstBodyHit || firstBodyHit.object !== armBlock) {
        throw new Error(`${set} grip visibility failed at ${time.toFixed(3)}s: ${actorId}'s side hand is occluded in the ${shotName} camera. Re-stage the view; do not move the grip toward the face.`);
      }
    }
  }
}

function isAncestorOfOrSelf(ancestor, object) {
  for (let current = object; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

function skewerOverlapsMascotBody(start, end, marshmallow, body) {
  // The world-space AABB is a conservative broad phase. Test the transformed
  // shaft against the actual rotated body box to avoid treating empty corners
  // of that AABB as solid mascot geometry.
  body.geometry.computeBoundingBox();
  const inverse = body.matrixWorld.clone().invert();
  const scale = new THREE.Vector3();
  body.getWorldScale(scale);
  const factor = 1 / Math.max(0.0001, Math.min(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z)));
  const shaftBox = body.geometry.boundingBox.clone().expandByScalar(0.02 * factor);
  const marshBox = body.geometry.boundingBox.clone().expandByScalar(0.105 * factor);
  const length = start.distanceTo(end);
  const steps = Math.max(1, Math.ceil(length / 0.015));
  for (let index = 0; index <= steps; index++) {
    const amount = index / steps;
    if (amount * length >= 0.12
        && shaftBox.containsPoint(start.clone().lerp(end, amount).applyMatrix4(inverse))) return true;
  }
  return marshBox.containsPoint(marshmallow.clone().applyMatrix4(inverse));
}

function skewerOverlapsTarget(start, end, marshmallow, target, label) {
  const broadBounds = new THREE.Box3().setFromObject(target).expandByScalar(0.02);
  const broadOverlap = segmentOverlapsBox(start, end, broadBounds)
    || pointOverlapsBox(marshmallow, broadBounds, 0.085);
  if (!broadOverlap) return false;
  if (label === 'mascot body') return skewerOverlapsMascotBody(start, end, marshmallow, target);
  // The broad world-axis box is only a quick rejection test. Rotated human
  // heads and articulated limbs have empty corners in that box, so confirm
  // contact against each mesh in its own transformed bounds before rejecting
  // a pose.
  return segmentOverlapsObjectBounds(start, end, target, 0.02, 0.12)
    || pointOverlapsObjectBounds(marshmallow, target, 0.085);
}

function rng(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Window centers and colors measured in the wide shot, with depth fitted to closer shots.
const referenceWindows = [
  [2.5,110.0,1,-5.17], [2.5,121.0,1,-5.17], [2.6,132.1,1,-5.17], [2.9,142.8,1,-5.17], [3.0,153.7,1,-5.17],
  [3.0,175.5,1,-5.17], [3.5,197.5,1,-5.17], [3.5,219.0,1,-5.17], [3.8,230.0,1,-5.17], [4.0,240.7,2,-5.17],
  [4.0,251.5,1,-5.17], [4.0,262.5,1,-5.17], [9.4,109.9,1,-5.17], [9.5,121.0,1,-5.17], [10.0,197.5,2,-5.04],
  [10.4,135.2,1,-5.17], [10.5,219.0,1,-5.17], [10.5,230.0,1,-5.17], [10.8,241.0,2,-5.17], [10.9,251.6,1,-5.17],
  [25.5,132.0,1,-5.17], [25.6,151.7,1,-5.17], [25.7,175.9,1,-5.17], [32.2,132.0,1,-5.17], [32.5,176.0,1,-5.17],
  [32.5,197.5,1,-4.36], [33.0,208.5,1,-5.17], [38.8,132.0,1,-5.17], [39.5,175.5,1,-5.17], [39.5,186.5,1,-3.55],
  [39.5,197.5,1,-3.69], [39.8,208.5,2,-3.82], [39.9,219.4,1,-3.82], [46.1,142.9,1,-5.17], [46.2,154.0,1,-2.88],
  [46.5,197.5,1,-3.73], [46.5,219.5,2,-4.58], [46.9,251.6,1,-2.92], [47.0,262.5,1,-5.17], [52.6,132.1,1,-5.17],
  [52.8,143.0,1,-2.74], [53.0,186.5,1,-3.59], [53.0,197.5,1,-5.08], [59.8,143.0,2,-2.74], [59.8,165.0,2,-5.17],
  [60.0,175.7,1,-3.73], [60.0,186.5,1,-3.77], [60.0,208.5,1,-5.17], [60.5,241.0,1,-3.46], [60.5,251.5,2,-4.0],
  [66.5,165.0,1,-5.17], [67.0,197.5,2,-4.0], [67.0,208.5,1,-5.17], [67.0,230.3,1,-5.17], [67.0,240.7,1,-3.91],
  [67.0,251.5,2,-4.72], [67.0,262.5,1,-5.17], [71.6,189.7,2,-5.17], [162.2,103.5,2,-5.17], [204.9,177.9,1,-5.17],
  [205.0,134.3,1,-5.17], [205.0,167.0,1,-5.17], [205.0,188.7,1,-5.17], [211.0,158.8,1,-5.17], [212.0,145.3,1,-5.17],
  [218.5,178.0,1,-3.55], [218.5,189.0,1,-4.04], [218.8,156.0,1,-5.17], [218.8,167.0,2,-3.15], [229.0,186.3,2,-2.65],
  [229.5,142.5,1,-3.69], [229.5,153.5,1,-5.17], [235.5,196.5,1,-3.77], [235.9,186.2,1,-3.96], [236.0,175.5,1,-5.12],
  [236.5,131.5,1,-5.17], [242.5,186.0,1,-5.17], [243.0,120.5,1,-4.95], [243.0,131.5,1,-5.17], [255.5,188.5,1,-5.17],
  [255.8,167.0,2,-5.17], [269.0,188.5,2,-5.17], [269.5,167.0,1,-5.17], [288.9,196.6,2,-5.17], [292.0,109.8,1,-5.17],
  [295.5,196.5,1,-5.17],
];

function wideReferenceCamera() {
  const { at, look, fov } = cameras.wide;
  const camera = new THREE.PerspectiveCamera(fov, 1080 / 1920, 0.1, 40);
  camera.position.set(...at);
  camera.lookAt(...look);
  camera.updateMatrixWorld();
  return camera;
}

function referencePointAtDepth(camera, x, y, depth) {
  const ray = new THREE.Vector3(x / 150 - 1, 1 - y / 267, 0)
    .unproject(camera).sub(camera.position);
  return ray.multiplyScalar((depth - camera.position.z) / ray.z).add(camera.position);
}

function measuredBuildings(scene) {
  const camera = wideReferenceCamera();
  const rooftops = [
    [-28, 18, 102, -6.2, 0x0a0f22],
    [18, 74, 123, -7.4, 0x0b1024],
    [76, 103, 206, -6.3, 0x0a0f22],
    [94, 181, 219, -7.8, 0x0c122a],
    [182, 200, 177, -7.4, 0x0c1229],
    [200, 225, 126, -6.2, 0x0a0f22],
    [225, 247, 112, -7.2, 0x0a0f22],
    [250, 276, 159, -6.4, 0x0a0f22],
    [276, 328, 178, -7.7, 0x0a1025],
  ];
  for (const [left, right, roof, depth, color] of rooftops) {
    const top = referencePointAtDepth(camera, left, roof, depth);
    const bottom = referencePointAtDepth(camera, right, 348, depth);
    box(scene, unlit(color), (top.x + bottom.x) / 2, (top.y + bottom.y) / 2, depth - 0.15,
      bottom.x - top.x, top.y - bottom.y, 0.3);
  }
}

function measuredSkyline(windows) {
  const camera = wideReferenceCamera();
  const point = new THREE.Vector3();
  for (const points of windows) {
    for (let i = points.length - 1; i >= 0; i--) {
      point.set(...points[i]).project(camera);
      const x = (point.x + 1) * 150;
      const y = (1 - point.y) * 267;
      const visible = x > 0 && x < 300 && y > 75 && y < 292
        && !(x > 72 && x < 195 && y > 148) && !(x > 199 && y > 198)
        && !(x > 15 && x < 45 && y > 223);
      if (visible) points.splice(i, 1);
    }
  }
  for (const [x, y, color, depth] of referenceWindows) {
    const world = referencePointAtDepth(camera, x, y, depth);
    const size = (camera.position.z - depth) / (camera.position.z + 5.17);
    windows[color].push([world.x, world.y, depth, size]);
  }
}

function skyline(scene, random, cafe, calibrated, mood = 'night') {
  const daylight = mood === 'day';
  const dusk = mood === 'dusk' || mood === 'golden-hour';
  const windowPalette = daylight
    ? [0xa9d7ee, 0xd5efff, 0xf3dfad, 0x9ecce2]
    : dusk ? [0xffc27d, 0xffdfa0, 0xf6a17b, 0xe9b5ca]
      : [0xffcd79, 0xffe9ab, 0x9bccfa, 0xffb362];
  const buildingPalette = daylight
    ? [0x687d94, 0x8196a8, 0x74889a, 0x95a4b1]
    : dusk ? [0x28253d, 0x35283f, 0x403146, 0x302c48]
      : [0x0b1025, 0x0d142b, 0x101830, 0x131b36];
  const windowColors = windowPalette.map(unlit);
  const buildings = buildingPalette.map(unlit);
  const windows = windowColors.map(() => []);
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < 15; i++) {
      if (calibrated) continue;
      const x = (i - 7) * (row ? 0.83 : 1.21) + (row ? 0.32 : 0);
      const z = -7.4 + row * 2;
      const w = 0.52 + random() * 0.51;
      const h = 1.6 + random() * 4.5;
      const base = -1.5 + row * 0.15;
      box(scene, buildings[i % buildings.length], x, base + h / 2, z, w, h, 0.3);
      const columns = cafe ? 3 : Math.max(3, Math.floor(w / 0.17));
      const columnSpacing = w / (columns + 0.8);
      const floorSpacing = cafe ? 0.23 : 0.18;
      for (let y = base + 0.25; y < base + h - 0.15; y += floorSpacing) {
        for (let col = 0; col < columns; col++) {
          if (random() > (cafe ? 0.52 : 0.59)) continue;
          const windowX = x + (col - (columns - 1) / 2) * columnSpacing;
          windows[Math.floor(random() * windowColors.length)].push([windowX, y, z + 0.16]);
        }
      }
    }
  }
  if (calibrated) {
    measuredBuildings(scene);
    measuredSkyline(windows);
  }
  const matrix = new THREE.Matrix4();
  const glow = document.createElement('canvas');
  glow.width = glow.height = 32;
  const context = glow.getContext('2d');
  const gradient = context.createRadialGradient(16, 16, 2, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(0.45, 'rgba(255,255,255,0.18)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 32, 32);
  const glowMap = new THREE.CanvasTexture(glow);
  const haloShape = new THREE.PlaneGeometry(cafe ? 0.143 : 0.112, cafe ? 0.207 : 0.156);
  const windowShape = new THREE.BoxGeometry(cafe ? 0.066 : 0.047, cafe ? 0.114 : 0.083, 0.012);
  for (const [i, points] of windows.entries()) {
    const instances = new THREE.InstancedMesh(windowShape, windowColors[i], points.length);
    points.forEach(([x, y, z, size = 1], index) => instances.setMatrixAt(index, matrix.makeScale(size, size, 1).setPosition(x, y, z)));
    scene.add(instances);
    const haloMaterial = new THREE.MeshBasicMaterial({
      color: windowColors[i].color, map: glowMap, transparent: true, depthWrite: false,
    });
    const halos = new THREE.InstancedMesh(haloShape, haloMaterial, points.length);
    points.forEach(([x, y, z, size = 1], index) => halos.setMatrixAt(index, matrix.makeScale(size, size, 1).setPosition(x, y, z + 0.009)));
    scene.add(halos);
  }
  const trim = material(daylight ? (cafe ? 0x94684d : 0x6a594c) : cafe ? 0x5f3827 : 0x211714);
  box(scene, trim, 0, 0.26, -2.35, 10, 0.16, 0.19);
  for (const x of [-2.6, 0.36, 3.34]) box(scene, trim, x, 2.5, -2.35, 0.12, 4.5, 0.18);
  // Fixed city-window lights provide night detail without floating dots.
}

export function human(root, spec) {
  // Keep the clothed silhouette balanced from chest through the hips to the
  // legs. These shared widths prevent the upper body from reading as a
  // separate, oversized block in seated and standing shots.
  const bodyWidth = 0.84;
  const pelvisHeight = 0.34;
  const thighWidth = 0.38;
  const kneeWidth = 0.36;
  const shoeWidth = 0.37;
  const waist = group(root, 0, 0.89, 0);
  // Keep the pelvis under the waist pivot, but give the upper body its own
  // pivot at the waist so speech and breathing can move the chest naturally.
  const upperBody = group(waist, 0, 0, 0);
  const parent = group(upperBody, 0, -0.89, 0);
  const outfit = spec.outfit && typeof spec.outfit === 'object' ? spec.outfit : {};
  const outerwear = outfit.outerwear && typeof outfit.outerwear === 'object' ? outfit.outerwear : null;
  const apron = outfit.apron && typeof outfit.apron === 'object' ? outfit.apron : null;
  const skin = material(spec.skin ?? '#f6c5aa');
  const hair = material(spec.hair ?? '#291913');
  const cloth = material(spec.color ?? '#3648ff');
  const outerCloth = outerwear ? material(outerwear.color ?? spec.color ?? '#3648ff') : null;
  const trim = material(outerwear?.trim ?? spec.cuff ?? '#3045d9');
  const dark = unlit(0x160e10);
  // A pullover (hoodie, sweater, hi-vis or rain jacket) covers the whole torso,
  // so tint the torso itself in the garment colour. Otherwise the shirt shows
  // as pale strips at the sides of the narrower front panel.
  const pulloverStyles = ['sweater', 'hoodie', 'hi-vis-jacket', 'rain-jacket'];
  const pullover = Boolean(outerwear) && pulloverStyles.includes(outerwear.style ?? 'jacket');
  let hood = null;
  const torso = box(parent, (pullover ? outerCloth : cloth).clone(), 0, 1.28, 0, bodyWidth, 0.78, 0.47);
  const vertices = torso.geometry.getAttribute('position');
  const tint = [];
  for (let i = 0; i < vertices.count; i++) {
    const across = vertices.getX(i) / bodyWidth + 0.5;
    const height = vertices.getY(i) / 0.78 + 0.5;
    tint.push(1 - 0.23 * across, 0.92 + 0.08 * height, 0.92 + 0.08 * across);
  }
  torso.geometry.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
  torso.material.vertexColors = true;

  // Shirt patterns are built from small front-facing voxel strips. Their depth
  // sits just beyond the shirt face to prevent z-fighting at every camera angle.
  if (outfit.pattern === 'plaid' || outfit.pattern === 'stripe') {
    const pattern = material(outfit.patternColor ?? spec.cuff ?? '#eee8dc');
    const verticalXs = outfit.pattern === 'plaid' ? [-0.27, -0.09, 0.09, 0.27] : [-0.22, 0, 0.22];
    const horizontalYs = outfit.pattern === 'plaid' ? [1.07, 1.28, 1.49] : [];
    for (const x of verticalXs) box(parent, pattern, x, 1.28, 0.247, 0.018, 0.70, 0.018);
    for (const y of horizontalYs) box(parent, pattern, 0, y, 0.248, 0.76, 0.018, 0.018);
  }

  // Layered outerwear uses separate front panels rather than scaling the body.
  // This keeps the waist seam and shared torso/pelvis width unchanged.
  if (outerwear) {
    const style = outerwear.style ?? 'jacket';
    const fullFront = pullover;
    if (fullFront) {
      box(parent, outerCloth, 0, 1.28, 0.264, 0.79, 0.72, 0.038);
    } else {
      const panelWidth = style === 'vest' || style === 'sleeveless-hoodie' ? 0.29 : 0.31;
      for (const side of [-1, 1]) {
        box(parent, outerCloth, side * 0.16, 1.28, 0.264, panelWidth, 0.72, 0.038);
      }
    }
    if (['cardigan', 'overshirt', 'chore-jacket', 'field-jacket', 'lab-coat',
      'clinic-jacket', 'zip-hoodie', 'track-jacket'].includes(style)) {
      box(parent, trim, -0.285, 1.28, 0.287, 0.018, 0.68, 0.012);
      box(parent, trim, 0.285, 1.28, 0.287, 0.018, 0.68, 0.012);
    }
    if (style === 'lab-coat' || style === 'clinic-jacket' || style === 'field-jacket'
      || style === 'chore-jacket' || style === 'hi-vis-jacket' || style === 'rain-jacket') {
      for (const x of [-0.22, 0.22]) {
        box(parent, trim, x, 1.08, 0.289, 0.13, 0.11, 0.014);
      }
    }
    if (style === 'hoodie' || style === 'zip-hoodie' || style === 'sleeveless-hoodie') {
      hood = mesh(parent, new THREE.IcosahedronGeometry(0.25, 1), outerCloth,
        0, 1.80, -0.17);
      hood.scale.set(0.78, 0.66, 0.55);
    }
    if (outerwear.reflective) {
      const reflective = material(outerwear.reflective);
      box(parent, reflective, 0, 1.43, 0.289, 0.68, 0.045, 0.012);
      box(parent, reflective, 0, 1.08, 0.289, 0.68, 0.045, 0.012);
    }
  }

  // Apron bib and waist panel remain attached to the torso through body motion.
  if (apron) {
    const apronMaterial = material(apron.color ?? '#80513b');
    const apronTrim = material(apron.trim ?? '#5e3e2e');
    box(parent, apronMaterial, 0, 1.16, 0.305, 0.43, 0.47, 0.045);
    box(parent, apronMaterial, 0, 1.48, 0.302, 0.34, 0.20, 0.045);
    box(parent, apronTrim, 0, 1.405, 0.331, 0.45, 0.045, 0.015);
    for (const side of [-1, 1]) {
      box(parent, apronTrim, side * 0.145, 1.56, 0.287, 0.045, 0.25, 0.025);
    }
    box(parent, apronTrim, 0, 1.02, 0.332, 0.21, 0.12, 0.015);
  }

  if (!outerwear && ['button-down', 'blouse', 'polo', 'shirt'].includes(outfit.shirtStyle)) {
    for (const y of [1.44, 1.29, 1.14]) box(parent, trim, 0, y, 0.249, 0.035, 0.035, 0.018);
  }
  // The neckline follows the outermost garment, and the throat patch uses the
  // skin tone, so no fixed off-white block pops out under the chin.
  const collarColor = pullover ? outerCloth : outerwear ? cloth : trim;
  box(parent, skin, 0, 1.55, 0.241, 0.26, 0.19, 0.015);
  const collar = mesh(parent, new THREE.CylinderGeometry(0.32, 0.42, 0.19, 7), collarColor,
    0, 1.715, 0.03);
  collar.rotation.y = 0.12;
  const elbows = [];
  const hands = [];
  const sleeveStyle = outfit.sleeveStyle ?? 'long';
  const outerHasSleeves = outerwear && !['vest', 'sleeveless-hoodie'].includes(outerwear.style);
  const upperSleeveMaterial = outerHasSleeves ? outerCloth
    : sleeveStyle === 'sleeveless' ? skin : cloth;
  const lowerSleeveMaterial = outerHasSleeves || sleeveStyle === 'long' ? (outerHasSleeves ? outerCloth : cloth) : skin;
  const cuffMaterial = outerHasSleeves ? trim : sleeveStyle === 'rolled' ? trim : cloth;
  const arms = [-1, 1].map((side) => {
    const arm = group(parent, side * 0.475, 1.57, 0.04);
    arm.rotation.z = side * 0.13;
    box(arm, upperSleeveMaterial, side * 0.05, -0.10, 0, 0.24, 0.28, 0.24);
    const elbow = group(arm, side * 0.05, -0.23, 0);
    box(elbow, lowerSleeveMaterial, 0, -0.14, 0, 0.24, 0.30, 0.24);
    if (outerHasSleeves || sleeveStyle === 'rolled') {
      box(elbow, cuffMaterial, 0, -0.24, 0.08, 0.22, 0.09, 0.32);
    }
    hands.push(box(elbow, skin, 0, -0.32, 0.24, 0.24, 0.24, 0.24));
    elbows.push(elbow);
    return arm;
  });
  // Match the reference's head-to-shirt ratio while keeping the chin at the
  // same neck seam: modestly widen/tall the head and lift its center by half
  // the added height. Torso and pelvis share the narrower reference width.
  const head = group(parent, 0, 2.17, 0.045);
  head.scale.set(0.97, 0.99, 1);
  const face = new THREE.IcosahedronGeometry(0.60, 1);
  const faceVertices = face.getAttribute('position');
  const faceTint = [];
  for (let i = 0; i < faceVertices.count; i++) {
    const across = THREE.MathUtils.smoothstep(faceVertices.getX(i), -0.38, 0.38);
    const upperFace = THREE.MathUtils.smoothstep(faceVertices.getY(i), -0.22, 0.23);
    faceTint.push(1 - 0.05 * across, 1 + 0.07 * across,
      0.76 + 0.33 * across + 0.12 * upperFace * (1 - across));
  }
  face.setAttribute('color', new THREE.Float32BufferAttribute(faceTint, 3));
  const faceSkin = skin.clone();
  faceSkin.vertexColors = true;
  // Preserve the faceted head silhouette while smoothing its lighting. Flat
  // face normals made the lower cheek read as a dark beard on clean-shaven
  // roles under soft preview and scene lighting.
  faceSkin.flatShading = false;
  const skull = mesh(head, face, faceSkin, 0, 0, 0);
  skull.scale.set(0.94, 1.00, 0.81);
  const brows = [];
  for (const side of [-1, 1]) {
    box(head, skin, side * 0.52, -0.02, 0.025, 0.15, 0.21, 0.20);
    const brow = box(head, hair, side * 0.195, 0.198, 0.492, 0.192, 0.037, 0.035);
    brow.rotation.z = side * -0.11;
    brows.push(brow);
  }
  const eyes = [-0.194, 0.194].map(x => box(head, dark, x, 0.065, 0.477, 0.101, 0.133, 0.025));
  // The source human has a clearly modeled block nose and more vertical space
  // between the eyes, nose, and mouth. Preserve those landmarks in close-ups
  // instead of flattening the center of the face into a tiny nose stub.
  box(head, skin, 0.017, -0.06, 0.515, 0.095, 0.112, 0.086);
  const mouth = box(head, dark, 0, -0.21, 0.458, 0.18, 0.11, 0.032);
  const hairStyle = spec.hairStyle || 'crop';
  // The smooth crop must cover the full top of the skull. The older shallow
  // cap stopped below the head's crown and left a skin-colored wedge visible
  // above the hair in close-ups and tilted poses.
  const cap = mesh(head, new THREE.IcosahedronGeometry(0.60, 1), hair, 0, 0.40, -0.018);
  cap.scale.set(1.00, hairStyle === 'buzz' ? 0.34 : hairStyle === 'crop' ? 0.44 : 0.49, 0.88);
  const looseHairStart = head.children.length;
  if (hairStyle === 'shoulder-length') {
    box(head, hair, 0, -0.24, -0.17, 0.82, 0.61, 0.24);
    for (const side of [-1, 1]) {
      box(head, hair, side * 0.45, -0.15, 0.035, 0.16, 0.60, 0.29);
    }
  }
  if (hairStyle === 'curls') {
    for (const [x, y, z, scale] of [
      [-0.43, 0.48, 0.04, 0.92], [-0.29, 0.57, 0.18, 1], [-0.08, 0.62, 0.21, 0.9],
      [0.15, 0.60, 0.17, 1], [0.37, 0.52, 0.08, 0.9], [-0.27, 0.52, -0.18, 0.9],
      [0.12, 0.56, -0.19, 0.95],
    ]) {
      const curl = mesh(head, new THREE.IcosahedronGeometry(0.105, 0), hair, x, y, z);
      curl.scale.set(1.15 * scale, 0.92 * scale, 1.05 * scale);
    }
  }
  if (hairStyle === 'bun') {
    // Lift the bun above the skull cap so it stays visible in front and three
    // quarter views instead of disappearing behind the head silhouette.
    const bun = mesh(head, new THREE.IcosahedronGeometry(0.19, 1), hair, 0.16, 0.76, -0.34);
    bun.scale.set(1.08, 0.94, 0.90);
  }
  if (hairStyle === 'messy-rounded') {
    for (const [x, y, z, sx, sy, sz] of [
      [-0.37, 0.49, 0.15, 0.17, 0.15, 0.15], [-0.17, 0.57, 0.19, 0.18, 0.15, 0.16],
      [0.05, 0.55, 0.22, 0.19, 0.16, 0.15], [0.27, 0.52, 0.17, 0.18, 0.15, 0.15],
      [0.38, 0.45, 0.06, 0.15, 0.14, 0.15], [-0.25, 0.49, -0.17, 0.18, 0.15, 0.15],
      [0.11, 0.54, -0.18, 0.18, 0.15, 0.15],
    ]) {
      const clump = mesh(head, new THREE.IcosahedronGeometry(0.105, 0), hair, x, y, z);
      clump.scale.set(sx / 0.105, sy / 0.105, sz / 0.105);
    }
  }
  if (hairStyle === 'spiky') {
    const tufts = [
      [-0.44, 0.58, 0.16, 0.25, 0.43],
      [-0.29, 0.65, 0.06, 0.21, 0.25],
      [-0.13, 0.63, 0.24, 0.23, 0.14],
      [0.05, 0.64, 0.15, 0.27, -0.10],
      [0.22, 0.63, 0.23, 0.19, -0.18],
      [0.37, 0.62, 0.09, 0.29, -0.38],
      [0.45, 0.56, 0.23, 0.19, -0.52],
    ];
    const tuftMaterials = spec.hair
      ? [hair]
      : [material('#382118'), hair, material('#321c15')];
    for (const [index, [x, y, z, height, lean]] of tufts.entries()) {
      const tuft = tuftMaterials[index % tuftMaterials.length];
      const spike = mesh(head, new THREE.ConeGeometry(0.092, height * 1.24, 3), tuft, x, y + 0.025, z);
      spike.rotation.z = lean;
    }
  }
  // Loose hair (curls, clumps, tufts, long sides) moves on its own pivot at
  // the crown for secondary motion. The crown cap stays fixed to the skull.
  const looseHair = group(head, 0, 0.40, 0);
  for (const part of head.children.slice(looseHairStart, -1)) {
    part.position.y -= 0.40;
    looseHair.add(part);
  }
  if (spec.beardStyle === 'trimmed') {
    const beard = material(spec.beardColor ?? spec.hair ?? '#85827d');
    box(head, beard, 0, -0.38, 0.435, 0.44, 0.16, 0.13);
    for (const side of [-1, 1]) box(head, beard, side * 0.215, -0.31, 0.405, 0.11, 0.14, 0.13);
  }
  // Keep the pelvis and legs under the same waist pivot as the shirt so every pose
  // moves as one continuous body instead of leaving a gap at the hem.
  const lowerBody = group(waist, 0, -0.89, 0);
  const standingBody = group(lowerBody, 0, 0, 0);
  const seatedBody = group(lowerBody, 0, 0, 0);
  const trousers = material(spec.pants ?? '#3b2925');
  const shoes = material(spec.shoes ?? '#e7ddd5');
  const standingPelvis = box(standingBody, trousers, 0, 0.83, 0, bodyWidth, pelvisHeight, 0.45);
  const legJoints = [-1, 1].map(side => {
    const thigh = group(standingBody, side * 0.20, 0.69, 0);
    box(thigh, trousers, 0, -0.16, 0, thighWidth, 0.37, 0.30);
    const knee = group(thigh, 0, -0.31, 0.02);
    box(knee, trousers, 0, -0.15, 0, kneeWidth, 0.36, 0.29);
    box(knee, shoes, 0, -0.34, 0.12, shoeWidth, 0.13, 0.42);
    return { thigh, knee };
  });
  // The campfire pose uses the same waist, pelvis width, trousers, and shoes;
  // only the leg arrangement changes to a seated silhouette.
  const seatedPelvis = box(seatedBody, trousers, 0, 0.83, 0.02, bodyWidth, pelvisHeight, 0.47);
  for (const x of [-0.20, 0.20]) {
    box(seatedBody, trousers, x, 0.82, 0.25, thighWidth, 0.22, 0.52);
    box(seatedBody, trousers, x, 0.66, 0.46, kneeWidth, 0.38, 0.23);
    box(seatedBody, shoes, x, 0.49, 0.55, shoeWidth, 0.14, 0.36);
  }
  standingBody.visible = false;
  seatedBody.visible = false;
  lowerBody.visible = false;
  return { parent: root, waist, upperBody, lowerBody, standingBody, seatedBody, standingPelvis, seatedPelvis, torso, legJoints,
    head, eyes, mouth, arms, elbows, hands, brows, skin, faceSkin, hood, looseHair,
    hoodBase: hood ? hood.position.clone() : null,
    eyeBase: eyes.map(eye => eye.position.clone()),
    clearanceTargets: [
      { object: torso, label: 'human torso' },
      { object: head, label: 'human head' },
      { object: standingBody, label: 'human standing lower body' },
      { object: seatedBody, label: 'human seated lower body' },
      ...arms.map((object, index) => ({ object, label: `human arm ${index + 1}` })),
    ] };
}

export function mascot(parent, spec) {
  const finishMaterial = color => spec.finish === 'metallic'
    ? new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.46, metalness: 0.58,
      emissive: color === spec.color ? (spec.metalGlow ?? '#000000') : '#000000', emissiveIntensity: 0.65 })
    : material(color);
  const red = finishMaterial(spec.color ?? '#c14d28');
  const front = finishMaterial(spec.color ?? '#7e2018');
  const side = finishMaterial(spec.color ?? '#9b4322');
  const leg = finishMaterial(spec.limbs ?? '#b93b28');
  const legFront = finishMaterial(spec.limbs ?? '#9a291a');
  const dark = unlit(0x120f12);
  const head = group(parent, 0, 0.54, 0);
  const shapes = { cube: [1, 1, 1], tall: [0.83, 1.55, 0.92],
    wide: [1.25, 0.83, 1], fluffy: [1.13, 1.0, 1.19] };
  const [shapeWidth, shapeHeight, shapeDepth] = shapes[spec.shape] ?? shapes.cube;
  const size = spec.size ?? 1;
  head.scale.set(shapeWidth * (spec.width ?? 1) * size,
    shapeHeight * (spec.height ?? 1) * size, shapeDepth * size);
  const baseHeight = (spec.legs === 0 ? 0.32 : 0.54) * head.scale.y;
  head.position.y = baseHeight;
  const fluffyShape = spec.shape === 'fluffy';
  const shell = fluffyShape
    ? mesh(head, new THREE.IcosahedronGeometry(0.44, 1), red, 0, 0, 0)
    : mesh(head, new THREE.BoxGeometry(0.74, 0.64, 0.62, 6, 4, 1), [side, side, red, red, front, side], 0, 0, 0);
  if (fluffyShape) shell.scale.set(1.0, 0.74, 0.75);
  if (fluffyShape) {
    // Embed rounded bumps in the body so the outline reads as soft fur.
    const bumps = [[-0.29, 0.20], [-0.18, 0.27], [-0.06, 0.29],
      [0.06, 0.29], [0.18, 0.27], [0.29, 0.20],
      [-0.38, 0.10], [-0.39, -0.04], [-0.36, -0.17],
      [0.38, 0.10], [0.39, -0.04], [0.36, -0.17]];
    for (const [x, y] of bumps) {
      const bump = mesh(head, new THREE.SphereGeometry(0.105, 12, 8), red, x, y, 0);
      bump.scale.set(1, 0.9, 1.8);
    }
  }
  if (spec.shape === 'tall' && spec.finish === 'metallic' && spec.metalHighlight) {
    box(head, unlit(spec.metalHighlight), -0.29, 0.11, 0.319, 0.025, 0.28, 0.008);
  }
  if (!spec.color) {
    const positions = shell.geometry.getAttribute('position');
    const tint = [];
    for (let i = 0; i < positions.count; i++) {
      const across = positions.getX(i) / (fluffyShape ? 0.88 : 0.74) + 0.5;
      const height = positions.getY(i) / (fluffyShape ? 0.88 : 0.64) + 0.5;
      const warm = Math.exp(-5 * across) * height ** 3;
      tint.push(1.28 + 1.85 * warm, 1.4 + 3.4 * warm, 0.82 + 0.8 * warm);
    }
    shell.geometry.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3));
    (fluffyShape ? shell.material : front).vertexColors = true;
  }
  const armBlocks = [];
  const wristBlocks = [null, null];
  const arms = [-1, 1].map(side => {
    const arm = group(head, side * MASCOT_ARM_X, MASCOT_ARM_Y, 0);
    armBlocks.push(box(arm, leg, side * MASCOT_ARM_BLOCK_OFFSET_X, 0, 0, 0.17, 0.15, 0.19));
    return arm;
  });
  const feet = { 0: [], 2: [-0.19, 0.19], 4: [-0.26, -0.09, 0.09, 0.26] };
  const footMeshes = (feet[spec.legs] ?? feet[4]).map(x =>
    box(head, [leg, leg, leg, leg, legFront, leg], x, -0.424, 0.12, 0.077, 0.24, 0.108));
  const eyeSizes = { tall: [0.082, 0.158], dots: [0.105, 0.105], wide: [0.13, 0.085],
    happy: [0.11, 0.046], sleepy: [0.11, 0.026], terminal: [0.105, 0.10] };
  const [eyeWidth, eyeHeight] = fluffyShape && spec.eyeStyle === 'dots'
    ? [0.0715, 0.0715] : (eyeSizes[spec.eyeStyle] ?? eyeSizes.tall);
  const eyeMaterial = spec.eyeStyle === 'terminal' ? unlit(0x66f9a1) : dark;
  const eyes = [-1, 1].map(side => {
    if (spec.eyeStyle === 'happy') {
      const eye = group(head, side * 0.16 * (spec.eyeSpacing ?? 1), 0.052, 0.322);
      for (const [x, y, angle] of [[-0.041, -0.012, 0.55], [0, 0, 0], [0.041, -0.012, -0.55]]) {
        const segment = box(eye, eyeMaterial, x, y, 0, 0.052, 0.023, 0.014);
        segment.rotation.z = angle;
      }
      return eye;
    }
    const eye = box(head, eyeMaterial, side * 0.16 * (spec.eyeSpacing ?? 1),
      0.052, 0.315, eyeWidth, eyeHeight, 0.014);
    return eye;
  });
  // The antenna hangs from a pivot at the stalk base so it can flex with
  // spring physics. At rest the geometry is identical to the original.
  let antenna = null;
  if ((spec.antenna ?? spec.accessory) === 'bulb') {
    antenna = group(head, 0, 0.3175, 0);
    box(antenna, leg, 0, 0.0475, 0, 0.09, 0.095, 0.09);
    mesh(antenna, new THREE.IcosahedronGeometry(0.105, 0),
      unlit(0xffdc83), 0, 0.1675, 0);
  }

  const logoMark = String(spec.logoMark ?? '').trim().slice(0, 5);
  if (logoMark) {
    const image = document.createElement('canvas');
    image.width = 96;
    image.height = 32;
    const context = image.getContext('2d');
    context.fillStyle = '#f4efe6';
    context.font = 'bold 22px monospace';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(logoMark.toUpperCase(), image.width / 2, image.height / 2, 90);
    const texture = new THREE.CanvasTexture(image);
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.NearestFilter;
    const mark = mesh(head, new THREE.PlaneGeometry(0.32, 0.107),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
      0, -0.205, 0.324);
    mark.renderOrder = 1;
  }

  const holding = spec.holding ?? 'none';
  let heldProp;
  let boxGrips;
  if (holding === 'headphones') {
    heldProp = group(head, 0, 0, 0);
    const headset = material(0x24232b);
    box(heldProp, headset, -0.405, 0.035, 0.08, 0.095, 0.23, 0.15);
    box(heldProp, headset, 0.405, 0.035, 0.08, 0.095, 0.23, 0.15);
    box(heldProp, headset, 0, 0.345, 0.025, 0.72, 0.07, 0.09);
  } else if (holding === 'laptop') {
    // Desk actors stand on the desktop plane. Keep the laptop base at that
    // surface instead of letting it hang below the table edge.
    heldProp = group(parent, 0, 0.0175, 0.43);
    const laptop = material(0x262935);
    box(heldProp, laptop, 0, 0, 0.03, 0.48, 0.035, 0.30);
    box(heldProp, laptop, 0, 0.145, 0.105, 0.46, 0.27, 0.035);
    box(heldProp, material(0x365c76), 0, 0.15, 0.128, 0.41, 0.22, 0.012);
  } else if (holding === 'box') {
    // Keep a carried box with the mascot's upper body and bridge it to both
    // occupied arms, rather than leaving it below the hands at floor level.
    heldProp = group(head, 0, -0.19, 0.45);
    box(heldProp, material(0xd5a65a), 0, 0, 0, 0.52, 0.24, 0.22);
    box(heldProp, material(0xf3d58e), 0, 0, 0.113, 0.07, 0.17, 0.012);
    boxGrips = group(head, 0, 0, 0);
    for (const side of [-1, 1]) {
      box(boxGrips, leg, side * 0.34, -0.12, 0.22, 0.20, 0.10, 0.28);
    }
  } else if (['phone', 'cup', 'sign', 'megaphone'].includes(holding)) {
    // Seat one-handed props against the end/front face of the block arm so
    // they read as gripped instead of hovering beside the mascot.
    heldProp = group(arms[1], 0.18, 0, 0.10);
    wristBlocks[1] = box(arms[1], leg, 0.13, 0, 0.08, 0.12, 0.12, 0.14);
    if (holding === 'phone') {
      box(heldProp, material(0x24252d), 0, 0, 0, 0.14, 0.25, 0.045);
      box(heldProp, unlit(0x8fbedb), 0, 0.015, 0.024, 0.115, 0.19, 0.009);
    } else if (holding === 'cup') {
      mesh(heldProp, new THREE.CylinderGeometry(0.068, 0.058, 0.15, 8),
        material(0xe6d1b9), 0, 0, 0);
      const handle = mesh(heldProp, new THREE.TorusGeometry(0.043, 0.012, 5, 10),
        material(0xe6d1b9), 0.062, 0.005, 0);
      handle.rotation.y = Math.PI / 2;
    } else if (holding === 'sign') {
      box(heldProp, material(0x704b34), 0, 0.03, 0, 0.34, 0.24, 0.045);
      box(heldProp, material(0xc8a87c), 0, 0.03, 0.026, 0.30, 0.20, 0.008);
      const text = String(spec.holdingText ?? '').trim().slice(0, 12);
      if (text) {
        const image = document.createElement('canvas');
        image.width = 128;
        image.height = 48;
        const context = image.getContext('2d');
        context.fillStyle = '#2b2420';
        context.font = 'bold 22px monospace';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(text.toUpperCase(), image.width / 2, image.height / 2, 118);
        const texture = new THREE.CanvasTexture(image);
        texture.magFilter = THREE.NearestFilter;
        texture.minFilter = THREE.NearestFilter;
        const label = mesh(heldProp, new THREE.PlaneGeometry(0.25, 0.094),
          new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
          0, 0.03, 0.032);
        label.renderOrder = 1;
      }
    } else {
      const horn = mesh(heldProp, new THREE.CylinderGeometry(0.13, 0.055, 0.24, 6),
        material(0xd7d4cc), 0, 0, 0);
      horn.rotation.x = Math.PI / 2;
      const mouthpiece = mesh(heldProp, new THREE.CylinderGeometry(0.04, 0.04, 0.10, 6),
        material(0x303039), 0, -0.11, 0);
      mouthpiece.rotation.x = Math.PI / 2;
    }
  }
  if (holding === 'box') {
    arms[0].rotation.z = 0.32;
    arms[1].rotation.z = -0.32;
  }
  // Move the body and its attached props independently of the unchanged legs.
  // With this group's identity transform, the original mascot geometry and
  // coordinates are identical to the original head children.
  const bodyPivot = group(head, 0, 0, 0);
  for (const part of [...head.children]) {
    if (part !== bodyPivot && !footMeshes.includes(part)) bodyPivot.add(part);
  }
  const sipArmSegments = [0, 1].map(() => {
    const segment = box(bodyPivot, leg, 0, 0, 0, 1, 0.105, 0.105);
    segment.visible = false;
    return segment;
  });
  return { parent, head, bodyPivot, eyes, arms, armBlocks, wristBlocks, sipArmSegments,
    footMeshes, baseHeight, heldProp, boxGrips, holding, antenna,
    baseScale: head.scale.clone(),
    eyeBase: eyes.map(eye => eye.position.clone()),
    footDepth: spec.legs === 0 ? 0.32 : 0.544,
    clearanceTargets: [
      { object: shell, label: 'mascot body' },
      ...arms.map((object, index) => ({ object, label: `mascot arm ${index + 1}` })),
      ...footMeshes.map((object, index) => ({ object, label: `mascot foot ${index + 1}` })),
    ] };
}

function drawMiniChecklistCard(context, card) {
  const left = 302;
  const top = 26;
  const width = 143;
  const height = 230;
  context.fillStyle = '#fffefa';
  context.beginPath();
  context.roundRect(left, top, width, height, 6);
  context.fill();
  context.fillStyle = '#23252a';
  context.beginPath();
  context.roundRect(left + 121, top + 6, 14, 4, 2);
  context.fill();

  const wrappedLines = (value, font, maxWidth, maxLines) => {
    context.font = font;
    const words = String(value ?? '').trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && context.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    if (line) lines.push(line);
    if (lines.length > maxLines) {
      const clipped = lines.slice(0, maxLines);
      let finalLine = clipped[maxLines - 1];
      while (finalLine && context.measureText(`${finalLine}…`).width > maxWidth) {
        finalLine = finalLine.slice(0, -1).trimEnd();
      }
      clipped[maxLines - 1] = finalLine ? `${finalLine}…` : '…';
      return clipped;
    }
    return lines;
  };

  const titleLines = wrappedLines(card?.title || 'Checklist', 'bold 9px Arial', 125, 2);
  context.fillStyle = '#303036';
  titleLines.forEach((line, index) => context.fillText(line, left + 9, top + 23 + index * 10));

  let rowY = top + 48 + Math.max(0, titleLines.length - 1) * 9;
  for (const item of (Array.isArray(card?.items) ? card.items : []).slice(0, 5)) {
    const legacy = typeof item === 'string';
    const text = legacy ? item : item?.text;
    if (!text) continue;
    const done = legacy || item.done === true;
    const lines = wrappedLines(text, '6px Arial', 108, 2);
    context.beginPath();
    context.arc(left + 8, rowY - 2.5, 2.7, 0, Math.PI * 2);
    context.strokeStyle = '#b7b5b1';
    context.lineWidth = 0.7;
    if (done) {
      context.fillStyle = '#de6048';
      context.fill();
      context.fillStyle = '#fff';
      context.font = 'bold 4px Arial';
      context.fillText('✓', left + 6.8, rowY - 1);
    } else context.stroke();

    context.font = '6px Arial';
    context.fillStyle = done ? '#858087' : '#34343a';
    lines.forEach((line, lineIndex) => {
      const baseline = rowY + lineIndex * 7;
      context.fillText(line, left + 16, baseline);
      if (done) {
        const lineWidth = Math.min(108, context.measureText(line).width);
        context.beginPath();
        context.moveTo(left + 16, baseline - 1.5);
        context.lineTo(left + 16 + lineWidth, baseline - 1.5);
        context.strokeStyle = '#a5a0a0';
        context.lineWidth = 0.45;
        context.stroke();
      }
    });
    rowY += Math.max(13, lines.length * 7 + 4);
    if (rowY > top + height - 7) break;
  }
}

function desk(scene, cafe, title, mood = 'night', monitorCard = null) {
  const daylight = mood === 'day';
  const golden = mood === 'golden-hour';
  const wood = material(daylight ? (cafe ? 0xb48763 : 0x876448)
    : golden ? (cafe ? 0xa86d43 : 0x7c5035) : cafe ? 0x98613a : 0x694039);
  const tabletop = box(scene, wood, 0, 0.8675, cafe ? 0.65 : 0.62, 5.7, 0.055, cafe ? 1.77 : 1.71);
  tabletop.receiveShadow = true;
  const deskFront = box(scene, material(0x1d110f), 0, 0.28, cafe ? 1.41 : 1.35, 5.5, 1.12, 0.20);
  deskFront.castShadow = true;
  box(scene, material(0x292638), 0.48, 0.916, 0.69, 0.98, 0.035, 0.36);
  // A nearer, slightly smaller monitor keeps the wide-shot footprint while
  // moving its edge out of the human close-up through ordinary perspective.
  const monitor = group(scene, cafe ? 1.39 : 1.36, 0.895, cafe ? 0 : 1.43);
  if (!cafe) monitor.scale.set(1.11, 1.30, 1);
  const monitorScreenY = cafe ? 0.505 : 0.565;
  const standZ = cafe ? -0.01 : -0.08;
  box(monitor, material(0x262538), 0, monitorScreenY, -0.02, 0.99, 0.63, 0.13);
  box(monitor, material(cafe ? 0x6f4934 : 0x573b32), 0, monitorScreenY, 0.05, 0.90, 0.55, 0.014);
  box(monitor, material(0x282431), 0.01, 0.130, standZ, 0.081, 0.27, 0.082);
  box(monitor, material(0x282431), 0.01, 0.025, standZ, 0.36, 0.048, 0.24);
  const screen = document.createElement('canvas');
  screen.width = 480;
  screen.height = 288;
  const ui = screen.getContext('2d');
  ui.fillStyle = daylight ? (cafe ? '#a9cbd8' : '#91b2c8')
    : golden ? (cafe ? '#8a5134' : '#75452f') : cafe ? '#583b2a' : '#613829';
  ui.fillRect(0, 0, screen.width, screen.height);
  ui.fillStyle = '#fff0de';
  ui.font = 'bold 23px sans-serif';
  ui.fillText(title, 24, 155, 258);
  if (monitorCard && Array.isArray(monitorCard.items)) {
    drawMiniChecklistCard(ui, monitorCard);
  } else {
    ui.fillStyle = '#e9e4d8';
    ui.beginPath();
    ui.roundRect(302, 26, 143, 230, 6);
    ui.fill();
    ui.fillStyle = '#71574f';
    for (let i = 0; i < 6; i++) ui.fillRect(314, 60 + i * 14, 85 - (i % 3) * 13, 3);
  }
  const display = new THREE.CanvasTexture(screen);
  display.colorSpace = THREE.SRGBColorSpace;
  mesh(monitor, new THREE.PlaneGeometry(0.90, 0.55), new THREE.MeshBasicMaterial({ map: display }), 0, monitorScreenY, 0.07);
  box(scene, material(0x9b211d), -1.03, 0.922, 0.52, 0.40, 0.054, 0.27);
  box(scene, material(0xf0ded2), -1.03, 0.952, 0.52, 0.38, 0.027, 0.25);
  const trim = material(daylight ? 0x6c5949 : 0x1c1319);
  box(scene, cafe ? trim : unlit(0x090709), 0, cafe ? 5.1 : 5.54, -2.4, 11, 1.5, 0.16);
  const floor = box(scene, material(daylight ? 0x555866 : golden ? 0x302631 : 0x191622), 0, -0.365, 0, 32, 0.17, 32);
  floor.receiveShadow = true;
  const floorPattern = document.createElement('canvas');
  floorPattern.width = floorPattern.height = 256;
  const floorContext = floorPattern.getContext('2d');
  // Project the measured closing-shot shadow onto the reusable ground plane.
  const floorCamera = wideReferenceCamera();
  const floorPoint = (x, y) => {
    const ray = new THREE.Vector3(x / 150 - 1, 1 - y / 267, 0).unproject(floorCamera);
    ray.sub(floorCamera.position);
    const point = floorCamera.position.clone().addScaledVector(ray, (-0.278 - floorCamera.position.y) / ray.y);
    return [(point.x + 6) * 256 / 12, (point.z + 6) * 256 / 12];
  };
  const floorBase = floorContext.createLinearGradient(...floorPoint(150, 410), ...floorPoint(150, 534));
  floorBase.addColorStop(0, daylight ? '#353e50' : golden ? '#241b23' : '#0a0b1b');
  floorBase.addColorStop(0.66, daylight ? '#403c42' : golden ? '#342326' : '#160e17');
  floorBase.addColorStop(1, daylight ? '#332c31' : golden ? '#271719' : '#100a12');
  floorContext.fillStyle = floorBase;
  floorContext.fillRect(0, 0, 256, 256);
  const floorGlow = floorContext.createLinearGradient(...floorPoint(70, 412), ...floorPoint(76, 497));
  floorGlow.addColorStop(0, daylight ? 'rgba(213, 184, 135, 0.08)' : golden ? 'rgba(195, 105, 43, 0.22)' : 'rgba(119, 48, 20, 0.24)');
  floorGlow.addColorStop(1, daylight ? 'rgba(93, 91, 101, 0.04)' : golden ? 'rgba(90, 43, 34, 0.10)' : 'rgba(48, 20, 19, 0.10)');
  floorContext.fillStyle = floorGlow;
  floorContext.beginPath();
  const edge = [[-180, 390], [247, 390], [197, 411], [180, 419], [164, 418],
    [173, 423], [152, 426], [141, 422], [153, 429], [118, 435], [76, 439], [-180, 439]];
  floorContext.moveTo(...floorPoint(...edge[0]));
  for (const point of edge.slice(1)) floorContext.lineTo(...floorPoint(...point));
  floorContext.closePath();
  floorContext.fill();
  const floorMap = new THREE.CanvasTexture(floorPattern);
  floorMap.colorSpace = THREE.SRGBColorSpace;
  const floorBand = mesh(scene, new THREE.PlaneGeometry(12, 12),
    new THREE.MeshBasicMaterial({ map: floorMap, transparent: true, depthWrite: false }),
    0, -0.278, 0);
  floorBand.rotation.x = -Math.PI / 2;
  const lampX = cafe ? -1.30 : -1.51;
  box(scene, trim, lampX, 0.919, 0.04, 0.35, 0.053, 0.30);
  box(scene, trim, lampX, cafe ? 1.22 : 1.33, 0.04, 0.042, cafe ? 0.58 : 0.80, 0.052);
  const shade = mesh(scene, new THREE.ConeGeometry(0.22, 0.30, 4, 1, true), unlit(0xffe6b6), lampX + 0.09, cafe ? 1.53 : 1.74, 0.07);
  shade.material.side = THREE.DoubleSide;
  shade.rotation.z = cafe ? -1.0 : 1.48;
  if (!cafe) {
    const spill = new THREE.SpotLight(0xffad75, daylight ? 0.8 : 6.4, 3, 0.93, 0.65, 2);
    spill.position.set(lampX + 0.20, 1.69, 0.12);
    spill.target.position.set(-1.13, 0.895, 0.84);
    scene.add(spill, spill.target);
    // Keep the warm fill at the lamp bulb, with quadratic falloff into the room.
    const deskBounce = new THREE.PointLight(0xffac78, daylight ? 0.35 : 2.5, daylight ? 1.8 : 3.2, 2);
    deskBounce.position.set(lampX + 0.09, 1.50, 0.12);
    scene.add(deskBounce);
  }
  if (cafe) {
    const mug = material(0xe4cfbc);
    mesh(scene, new THREE.CylinderGeometry(0.105, 0.082, 0.22, 10), mug, -1.05, 1.005, 0.32);
    mesh(scene, new THREE.TorusGeometry(0.064, 0.018, 5, 10), mug, -0.935, 1.02, 0.32);
    box(scene, material(0x3b2116), -1.56, 1.18, -0.35, 0.72, 0.58, 0.52);
  }
  return monitor;
}

function texturedPanel(scene, x, y, z, w, h, title, background, foreground) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  context.fillStyle = background;
  context.fillRect(0, 0, 512, 256);
  context.fillStyle = foreground;
  context.font = 'bold 38px sans-serif';
  context.fillText(title, 28, 70, 450);
  context.fillStyle = 'rgba(255,255,255,0.94)';
  context.beginPath();
  context.roundRect(300, 94, 170, 132, 8);
  context.fill();
  context.fillStyle = 'rgba(45,68,103,0.58)';
  for (let row = 0; row < 5; row++) context.fillRect(318, 116 + row * 19, 112 - (row % 3) * 20, 5);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  mesh(scene, new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: texture }), x, y, z);
}

function roomSideReturns(scene, wallMaterial, halfWidth = 10.9, wallY = 2.8,
  wallHeight = 6.4, backZ = -2.5, frontZ = 3.9) {
  const depth = frontZ - backZ;
  const centerZ = (frontZ + backZ) / 2;
  for (const side of [-1, 1]) {
    box(scene, wallMaterial, side * halfWidth, wallY, centerZ,
      0.22, wallHeight, depth);
  }
}

function neonSign(scene, x, y, z, w, h, text, color = '#5678ff') {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '700 146px Arial, sans-serif';
  context.shadowColor = color;
  context.shadowBlur = 44;
  context.fillStyle = color;
  context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 42);
  context.shadowBlur = 10;
  context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 42);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sign = mesh(scene, new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }), x, y, z);
  sign.renderOrder = 1;
  return sign;
}

function officeSet(scene, title, light, seed) {
  const day = light === 'day';
  const wall = material(day ? 0xd7d0c7 : 0x171a2c);
  const wood = material(day ? 0x80543c : 0x3c251e);
  const floor = box(scene, material(day ? 0xb5a38f : 0x111421), 0, -0.30, 0, 32, 0.16, 32);
  floor.receiveShadow = true;
  box(scene, wall, -4.72, 3.20, -2.5, 1.14, 6.4, 0.20);
  box(scene, wall, 4.72, 3.20, -2.5, 1.14, 6.4, 0.20);
  box(scene, wall, 0, 5.09, -2.5, 8.42, 2.62, 0.20);
  box(scene, wall, 0, 0.50, -2.5, 8.42, 0.95, 0.20);
  // Extend the office walls above and beside the wide preview frustum so the
  // room never exposes the blue clear-color at the frame edges.
  for (const side of [-1, 1]) {
    box(scene, wall, side * 7.65, 3.20, -2.5, 4.70, 6.4, 0.20);
  }
  roomSideReturns(scene, wall, 9.9, 3.20, 6.4, -2.5, 3.8);

  box(scene, unlit(day ? 0x9dc2e0 : 0x111a39), 0, 2.32, -4.25, 8.18, 2.95, 0.08);
  const random = rng(seed);
  for (let index = 0; index < 11; index++) {
    const x = (index - 5) * 0.72;
    const h = 1.10 + random() * 1.8;
    const buildingColor = day ? 0x8395a9 + (index % 3) * 0x070707 : [0x11172a, 0x151d35, 0x1a2340][index % 3];
    box(scene, unlit(buildingColor), x, 0.95 + h / 2, -4.12, 0.64, h, 0.09);
    if (!day) {
      for (let row = 0; row < 4; row++) {
        for (const side of [-1, 1]) {
          if ((index * 3 + row + (side > 0 ? 1 : 0)) % 3 === 0) continue;
          box(scene, unlit((index + row) % 2 ? 0xffd38a : 0xa9c7ff),
            x + side * 0.15, 1.15 + row * 0.28, -4.055, 0.075, 0.12, 0.018);
        }
      }
    }
  }
  const glass = new THREE.MeshBasicMaterial({
    color: day ? 0xd4ebff : 0x293764, transparent: true, opacity: day ? 0.16 : 0.10,
    depthWrite: false, side: THREE.DoubleSide,
  });
  mesh(scene, new THREE.PlaneGeometry(8.12, 2.82), glass, 0, 2.32, -3.98);
  const frame = material(day ? 0xeee8df : 0x242940);
  for (const x of [-4.08, -2.72, -1.36, 0, 1.36, 2.72, 4.08]) {
    box(scene, frame, x, 2.32, -3.89, 0.055, 2.94, 0.09);
  }
  box(scene, frame, 0, 0.91, -3.89, 8.22, 0.08, 0.09);
  box(scene, frame, 0, 3.78, -3.89, 8.22, 0.08, 0.09);

  box(scene, wood, 0, 0.98, 0.62, 4.55, 0.15, 1.18);
  box(scene, material(day ? 0x3b2a22 : 0x201a1b), 0, 0.40, 1.31, 4.38, 0.93, 0.13);
  for (const x of [-1.92, 1.92]) box(scene, wood, x, 0.25, 0.68, 0.14, 0.52, 0.92);
  box(scene, material(day ? 0x343746 : 0x20212d), 0, 0.62, -1.12, 0.85, 0.12, 0.72);
  box(scene, material(day ? 0x343746 : 0x20212d), 0, 1.13, -1.42, 0.88, 0.96, 0.13);
  for (const x of [-0.30, 0.30]) box(scene, material(day ? 0x343746 : 0x20212d), x, 0.35, -1.12, 0.09, 0.52, 0.09);
  const monitorX = 1.15;
  box(scene, material(0x222532), monitorX, 1.49, 0.31, 1.10, 0.72, 0.12);
  texturedPanel(scene, monitorX, 1.49, 0.379, 0.98, 0.58, 'MY STORIES',
    day ? '#dceaff' : '#17234d', day ? '#344967' : '#86b5ff');
  box(scene, material(0x292732), monitorX, 1.06, 0.31, 0.12, 0.34, 0.10);
  box(scene, material(0x292732), monitorX, 0.88, 0.31, 0.43, 0.06, 0.30);
  // Keep the lamp visible beside the mascot instead of hidden behind it.
  const lampX = -1.96;
  box(scene, material(0x292732), lampX, 1.08, 0.52, 0.34, 0.055, 0.24);
  box(scene, material(0x292732), lampX, 1.21, 0.52, 0.045, 0.22, 0.045);
  const lampShade = mesh(scene, new THREE.ConeGeometry(0.19, 0.22, 4),
    unlit(day ? 0xb9d8f4 : 0x7d9fcf), lampX, 1.38, 0.52);
  lampShade.rotation.z = Math.PI;
  const lampLight = new THREE.PointLight(day ? 0xffead2 : 0xffb77d, day ? 0.22 : 1.15, 3.4, 2);
  lampLight.position.set(lampX, 1.46, 0.52);
  scene.add(lampLight);

  // The reference plant sits on the far-right desk corner. Put its pot on the
  // desktop plane and keep the smaller leaves clear of the monitor stand.
  const plantX = 1.98;
  const plantZ = 0.80;
  box(scene, material(day ? 0x594735 : 0x30261f), plantX, 1.23, plantZ, 0.34, 0.36, 0.34);
  for (const [dx, dz, lean] of [[-0.10, 0.02, -0.15], [0, 0.08, 0], [0.10, 0.02, 0.15]]) {
    const leaf = mesh(scene, new THREE.ConeGeometry(0.10, 0.48, 4),
      material(day ? 0x43664d : 0x365344), plantX + dx, 1.66, plantZ + dz);
    leaf.rotation.z = lean;
  }
}

function gymSet(scene, light) {
  const day = light === 'day';
  const wall = material(day ? 0x424454 : 0x181920);
  const metal = material(day ? 0x444754 : 0x262831);
  const rubber = material(day ? 0x454751 : 0x22232b);
  const floor = box(scene, rubber, 0, -0.08, 0, 32, 0.16, 32);
  floor.receiveShadow = true;
  box(scene, wall, 0, 2.8, -2.42, 22, 6.4, 0.22);
  roomSideReturns(scene, wall, 10.9, 2.8, 6.4, -2.42, 3.9);
  for (let i = -5; i <= 5; i++) box(scene, material(day ? 0x555761 : 0x292a33), i * 0.95, 0.01, 0, 0.025, 0.012, 10);
  neonSign(scene, 0, 3.72, -2.26, 4.4, 0.50, 'MY STORIES', '#5f83ff');
  const rail = material(day ? 0x565968 : 0x30323b);
  for (const y of [0.48, 0.83]) box(scene, rail, -2.14, y, -0.83, 2.56, 0.075, 0.32);
  for (let i = 0; i < 7; i++) {
    const x = -3.20 + i * 0.35;
    for (const y of [0.60, 0.94]) {
      const weight = mesh(scene, new THREE.CylinderGeometry(0.105, 0.105, 0.29, 8), metal, x, y, -0.78);
      weight.rotation.z = Math.PI / 2;
    }
  }
  box(scene, metal, 1.55, 1.49, -0.58, 0.11, 2.94, 0.14);
  box(scene, metal, 2.46, 1.49, -0.58, 0.11, 2.94, 0.14);
  for (const y of [0.62, 1.07, 2.47]) box(scene, metal, 2.00, y, -0.58, 1.02, 0.09, 0.14);
  box(scene, material(0x191c26), 1.58, 2.92, -1.28, 1.50, 0.91, 0.14);
  texturedPanel(scene, 1.58, 2.92, -1.198, 1.32, 0.75,
    day ? 'TRAINING' : 'GYM', day ? '#dbe7fa' : '#11172d', day ? '#31588f' : '#7da9ff');
  box(scene, metal, -3.26, 0.40, 0.42, 0.96, 0.10, 1.22);
  box(scene, material(0x272a34), -3.26, 0.88, 0.04, 0.16, 0.82, 0.13);
  for (const x of [1.55, 2.46]) {
    const plate = mesh(scene, new THREE.CylinderGeometry(0.31, 0.31, 0.14, 12), material(day ? 0x2854a5 : 0x244889), x, 1.20, -0.50);
    plate.rotation.z = Math.PI / 2;
  }

  // Boxing bag on a wall bracket, kept in the far-left bay so it does not
  // overlap the dumbbell rack or either character in the paired preview.
  const bagFrame = material(day ? 0x30343e : 0x171a23);
  const bag = material(day ? 0x9d3d36 : 0x74302f);
  const bagBand = material(day ? 0xd1b49a : 0xa86b54);
  box(scene, bagFrame, -4.35, 3.14, -2.13, 0.12, 0.52, 0.12);
  box(scene, bagFrame, -4.35, 3.31, -1.58, 0.12, 0.10, 1.18);
  const chain = mesh(scene, new THREE.CylinderGeometry(0.025, 0.025, 0.47, 6), bagFrame,
    -4.35, 2.99, -0.98);
  const punchingBag = mesh(scene, new THREE.CylinderGeometry(0.30, 0.34, 1.48, 8), bag,
    -4.35, 2.01, -0.98);
  punchingBag.rotation.z = 0.01;
  const bagBands = [box(scene, bagBand, -4.35, 2.55, -0.98, 0.57, 0.09, 0.57),
    box(scene, bagBand, -4.35, 1.42, -0.98, 0.62, 0.08, 0.62)];
  hangFrom(scene, [-4.35, 3.225, -0.98], [chain, punchingBag, ...bagBands],
    { length: 1.5, amplitude: 0.028, seed: 1.3 });

  // Treadmill fills the front-left corner, with a low deck, hand rails, and a
  // small console screen so it reads as a separate machine at set-preview size.
  const treadmillX = -4.27;
  const treadmill = material(day ? 0x252a34 : 0x171a24);
  box(scene, treadmill, treadmillX, 0.31, 1.05, 1.12, 0.16, 2.02);
  box(scene, material(day ? 0x373c47 : 0x242833), treadmillX, 0.405, 1.05, 0.86, 0.035, 1.70);
  for (const side of [-1, 1]) {
    box(scene, treadmill, treadmillX + side * 0.48, 0.80, 0.22, 0.08, 0.92, 0.09);
    box(scene, treadmill, treadmillX + side * 0.48, 1.24, -0.14, 0.08, 0.09, 0.82);
  }
  box(scene, treadmill, treadmillX, 1.27, -0.46, 0.66, 0.38, 0.13);
  box(scene, material(day ? 0x688a9d : 0x405578), treadmillX, 1.29, -0.385, 0.48, 0.24, 0.025);

  // Compact cable/lat-pulldown station in the far-right bay, beyond the bench
  // rack. The frame, weight stack, cable and seat stay clear of the cast.
  const cableFrame = material(day ? 0x3c414b : 0x20232d);
  const cableAccent = material(day ? 0x315fae : 0x244889);
  const cableX = 4.35;
  for (const x of [cableX - 0.63, cableX + 0.63]) {
    box(scene, cableFrame, x, 1.49, -0.72, 0.11, 2.96, 0.13);
  }
  box(scene, cableFrame, cableX, 2.96, -0.72, 1.38, 0.11, 0.14);
  box(scene, cableFrame, cableX, 0.12, -0.32, 1.55, 0.12, 0.98);
  box(scene, cableAccent, cableX - 0.39, 1.40, -0.58, 0.40, 1.20, 0.32);
  for (let row = 0; row < 5; row++) {
    box(scene, material(day ? 0x5a606b : 0x333844), cableX - 0.39, 0.94 + row * 0.20, -0.395,
      0.44, 0.07, 0.04);
  }
  box(scene, cableFrame, cableX + 0.40, 2.83, -0.72, 0.035, 0.15, 0.035);
  box(scene, cableFrame, cableX + 0.40, 2.42, -0.72, 0.035, 0.74, 0.035);
  box(scene, cableFrame, cableX + 0.40, 2.07, -0.72, 0.92, 0.07, 0.08);
  box(scene, material(day ? 0x252a34 : 0x171a24), cableX, 0.60, 0.12, 0.82, 0.12, 0.56);

  const glow = new THREE.PointLight(day ? 0x7da8ff : 0x536dff, day ? 1.2 : 2.5, 7, 2);
  glow.position.set(0, 3.9, -1.0);
  scene.add(glow);
}

function shopSet(scene, light) {
  const day = light === 'day';
  const wall = material(day ? 0xe1d8ce : 0x2a211e);
  const wood = material(day ? 0x956c49 : 0x513725);
  const floor = box(scene, material(day ? 0xa9825b : 0x30251f), 0, -0.08, 0, 32, 0.16, 32);
  floor.receiveShadow = true;
  box(scene, wall, 0, 2.8, -2.45, 22, 6.4, 0.18);
  roomSideReturns(scene, wall, 10.9, 2.8, 6.4, -2.45, 3.9);
  for (let i = -5; i <= 5; i++) box(scene, material(day ? 0xb78b5d : 0x3a2c24), 0, 0.01, i * 0.48, 10, 0.014, 0.035);
  if (day) texturedPanel(scene, -1.50, 3.76, -2.33, 2.80, 0.44, 'NEW ARRIVALS', '#e1d8ce', '#285bd2');
  else texturedPanel(scene, -1.50, 3.76, -2.33, 2.80, 0.44, 'NEW ARRIVALS', '#251d19', '#3065df');
  neonSign(scene, 1.42, 4.12, -2.31, 2.80, 0.32, 'MY STORIES', day ? '#4d72ed' : '#6485ff');

  const rack = material(day ? 0x2e2d31 : 0x1d1a19);
  box(scene, rack, -1.90, 2.76, -0.94, 3.70, 0.07, 0.08);
  for (const x of [-3.65, -0.15]) box(scene, rack, x, 1.75, -0.94, 0.06, 2.02, 0.07);
  const shirts = [0x11141b, 0x174ac1, 0xf0eee7, 0x13161d, 0x1550d2, 0xf3f0e9];
  for (let i = 0; i < shirts.length; i++) {
    const x = -3.17 + i * 0.52;
    box(scene, material(0x34343a), x, 2.51, -0.91, 0.23, 0.08, 0.04);
    const cloth = material(shirts[i]);
    box(scene, cloth, x, 2.06, -0.90, 0.43, 0.72, 0.16);
    box(scene, cloth, x - 0.25, 2.20, -0.90, 0.16, 0.34, 0.16);
    box(scene, cloth, x + 0.25, 2.20, -0.90, 0.16, 0.34, 0.16);
  }

  box(scene, material(0x25232a), 1.55, 3.15, -0.94, 1.76, 1.05, 0.15);
  texturedPanel(scene, 1.55, 3.15, -0.853, 1.56, 0.84, 'PRICE LIST', '#102653', '#d8e6ff');
  for (const y of [1.77, 0.98]) {
    box(scene, wood, 1.55, y, -0.76, 1.85, 0.10, 0.72);
    for (let i = 0; i < 4; i++) {
      const x = 0.90 + i * 0.43;
      box(scene, material(i % 2 ? 0x164dc2 : 0x111723), x, y + 0.15, -0.72, 0.36, 0.15, 0.42);
      box(scene, material(0xe7e5df), x, y + 0.24, -0.72, 0.36, 0.06, 0.42);
      box(scene, material(i % 2 ? 0x164dc2 : 0x111723), x, y + 0.31, -0.72, 0.36, 0.08, 0.42);
    }
  }
  for (const x of [0.65, 2.45]) box(scene, wood, x, 1.42, -0.76, 0.08, 1.84, 0.62);

  const stand = material(0x181a21);
  box(scene, stand, -2.25, 0.06, 0.10, 0.70, 0.12, 0.62);
  box(scene, stand, -2.25, 0.81, 0.10, 0.07, 1.40, 0.07);
  mesh(scene, new THREE.IcosahedronGeometry(0.22, 0), material(day ? 0xd6bba2 : 0x9c7863), -2.25, 2.04, 0.10);
  const mannequin = material(day ? 0x1453cd : 0x103a92);
  box(scene, mannequin, -2.25, 1.31, 0.10, 0.76, 0.80, 0.20);
  box(scene, mannequin, -2.55, 1.36, 0.10, 0.21, 0.57, 0.18);
  box(scene, mannequin, -1.95, 1.36, 0.10, 0.21, 0.57, 0.18);
  const shopLight = new THREE.PointLight(day ? 0xffe1be : 0xffae69, day ? 2.0 : 3.2, 8, 2);
  shopLight.position.set(0, 3.7, 0.4);
  scene.add(shopLight);
}

function classroomBlackboard(scene, wood) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const chalk = canvas.getContext('2d');
  chalk.fillStyle = '#252b2c';
  chalk.fillRect(0, 0, canvas.width, canvas.height);
  const random = rng(241);
  for (let i = 0; i < 6400; i++) {
    chalk.fillStyle = i % 2 ? '#ffffff0b' : '#05080717';
    chalk.fillRect(random() * 1024, random() * 512, 1 + random() * 6, 1);
  }
  chalk.fillStyle = '#f2ecd9';
  chalk.font = 'bold 90px Georgia';
  chalk.fillText('MCP', 106, 160);
  chalk.strokeStyle = '#e4bd83';
  chalk.lineWidth = 4;
  chalk.beginPath();
  chalk.moveTo(110, 178);
  chalk.lineTo(304, 176);
  chalk.stroke();
  chalk.fillStyle = '#ece6d6';
  chalk.font = '44px Georgia';
  chalk.fillText('One plug', 106, 294);
  chalk.fillStyle = '#b8d8d3';
  chalk.fillText('Many tools', 106, 378);
  chalk.strokeStyle = '#b8d8d3';
  chalk.lineWidth = 5;
  chalk.lineCap = 'round';
  chalk.beginPath();
  chalk.roundRect(560, 215, 92, 74, 12);
  chalk.moveTo(580, 215);
  chalk.lineTo(580, 182);
  chalk.moveTo(630, 215);
  chalk.lineTo(630, 182);
  chalk.moveTo(606, 289);
  chalk.bezierCurveTo(606, 353, 697, 337, 730, 337);
  for (const y of [250, 337, 422]) {
    chalk.moveTo(731, 337);
    chalk.lineTo(795, y);
    chalk.roundRect(795, y - 21, 107, 42, 7);
  }
  chalk.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  box(scene, wood, -0.49, 2.35, -1.09, 3.50, 1.80, 0.13);
  mesh(scene, new THREE.PlaneGeometry(3.34, 1.64),
    new THREE.MeshBasicMaterial({ map: texture }), -0.49, 2.35, -1.018);
  box(scene, wood, -0.49, 1.48, -0.96, 3.52, 0.052, 0.26);
  box(scene, material(0xe2dbcb), -1.83, 1.519, -0.91, 0.10, 0.025, 0.026);
  box(scene, material(0x7d6353), 0.68, 1.523, -0.91, 0.20, 0.036, 0.074);
}

function quickPlaceSet(scene, set, light, classroomLesson = false) {
  const day = light === 'day';
  const colors = day
    ? { wall: 0xd9d2c8, floor: 0x9c8a75, trim: 0xb8aa98, wood: 0x78563d, dark: 0x35323a, accent: 0x3563bd }
    : { wall: 0x252432, floor: 0x211d27, trim: 0x514350, wood: 0x52382e, dark: 0x171923, accent: 0x6789ff };
  box(scene, material(colors.floor), 0, -0.08, 0, 32, 0.16, 32).receiveShadow = true;
  const wallMaterial = material(colors.wall);
  box(scene, wallMaterial, 0, 2.8, -2.55, 22, 6.4, 0.18);
  roomSideReturns(scene, wallMaterial, 10.9, 2.8, 6.4, -2.55, 3.9);
  box(scene, material(colors.trim), 0, 0.08, -2.43, 22, 0.16, 0.08);
  const wood = material(colors.wood);
  const dark = material(colors.dark);
  const accent = material(colors.accent);
  const shelf = (x, y, z, width, levels = 3) => {
    box(scene, dark, x, y + 0.55, z, width, 0.08, 0.54);
    for (const side of [-1, 1]) box(scene, dark, x + side * (width / 2 - 0.04), y, z, 0.08, 1.15, 0.52);
    for (let row = 1; row < levels; row++) box(scene, wood, x, y + row * 0.36, z, width, 0.055, 0.52);
  };
  const pendant = (x, color = 0xffd89c) => {
    const cord = box(scene, dark, x, 3.55, -0.62, 0.035, 0.75, 0.035);
    const shade = mesh(scene, new THREE.CylinderGeometry(0.10, 0.25, 0.20, 8), material(color), x, 3.12, -0.62);
    const glow = new THREE.PointLight(color, day ? 0.42 : 1.4, 3.2, 2);
    glow.position.set(x, 3.00, -0.62);
    scene.add(shade, glow);
    hangFrom(scene, [x, 3.925, -0.62], [cord, shade, glow],
      { length: 0.85, amplitude: 0.022, seed: x * 1.7 });
  };

  switch (set) {
    case 'kitchen': {
      const cabinet = material(day ? 0xe7dfd3 : 0x463c3a);
      const counter = material(day ? 0xb8b0a6 : 0x65616b);
      box(scene, cabinet, -0.15, 0.67, -1.45, 4.5, 1.15, 0.55);
      box(scene, counter, -0.15, 1.28, -1.45, 4.62, 0.12, 0.66);
      for (const x of [-1.55, -0.55, 0.45, 1.25]) box(scene, wood, x, 0.69, -1.157, 0.022, 0.82, 0.018);
      for (const x of [-1.85, -0.65, 0.75, 1.55]) {
        box(scene, cabinet, x, 2.60, -2.23, 0.98, 0.84, 0.44);
        box(scene, wood, x + 0.30, 2.59, -1.99, 0.035, 0.28, 0.028);
      }
      box(scene, material(day ? 0xdbe0e3 : 0x6b7079), 2.72, 1.32, -1.75, 0.92, 2.58, 0.82);
      box(scene, material(0x303641), -0.18, 1.38, -1.12, 1.1, 0.10, 0.62);
      for (const x of [-0.48, -0.12, 0.24]) mesh(scene, new THREE.CylinderGeometry(0.12, 0.12, 0.035, 10), dark, x, 1.45, -1.10);
      box(scene, material(day ? 0xa9d1df : 0x24364e), -3.2, 2.42, -2.40, 1.65, 1.75, 0.04);
      break;
    }
    case 'living-room': {
      const couch = group(scene, 0, 0, -1.46);
      couch.rotation.y = -0.11;
      couch.scale.set(1.20, 1, 1.08);
      const upholstery = material(day ? 0x777d89 : 0x565369);
      const cushion = material(day ? 0x969aa5 : 0x706a80);
      const pillow = material(day ? 0xb1a0a4 : 0x90718a);
      box(couch, upholstery, 0, 0.34, 0, 3.46, 0.37, 1.12);
      box(couch, upholstery, 0, 0.86, -0.46, 3.46, 0.89, 0.29);
      for (const x of [-1.55, 1.55]) {
        box(couch, upholstery, x, 0.64, 0.03, 0.36, 0.54, 1.12);
        box(couch, cushion, x, 0.92, 0.03, 0.37, 0.10, 1.09);
        for (const z of [-0.39, 0.40]) box(couch, dark, x, 0.08, z, 0.18, 0.16, 0.18);
      }
      for (const x of [-0.91, 0, 0.91]) {
        box(couch, cushion, x, 0.60, 0.10, 0.89, 0.17, 0.86);
        box(couch, cushion, x, 0.98, -0.32, 0.89, 0.62, 0.24).rotation.x = -0.10;
      }
      for (const x of [-1.05, 1.05]) {
        const throwPillow = box(couch, pillow, x, 0.89, -0.10, 0.44, 0.40, 0.20);
        throwPillow.rotation.x = -0.14;
        throwPillow.rotation.z = x < 0 ? -0.17 : 0.17;
      }
      const table = group(scene, 0, 0, 0.25);
      box(table, material(day ? 0x9c7551 : 0x49352f), 0, 0.42, 0, 2.15, 0.12, 0.78);
      for (const x of [-0.90, 0.90]) {
        for (const z of [-0.27, 0.27]) box(table, wood, x, 0.18, z, 0.15, 0.36, 0.15);
      }
      const tv = group(scene, 0.38, 2.89, -2.22);
      tv.rotation.y = -0.16;
      tv.scale.setScalar(1.25);
      box(tv, dark, 0, 0, -0.13, 1.35, 0.77, 0.34);
      box(tv, material(0x404653), 0, 0, 0.056, 1.52, 0.90, 0.115);
      box(tv, dark, 0, 0, 0.115, 1.43, 0.81, 0.025);
      texturedPanel(tv, 0, 0.014, 0.129, 1.35, 0.72, 'MOVIE NIGHT', day ? '#dce9f6' : '#141a2f', day ? '#31445b' : '#abcaff');
      box(tv, unlit(0x8db9c9), 0.65, -0.378, 0.130, 0.03, 0.017, 0.009);
      box(scene, material(day ? 0x778c86 : 0x3d544d), -3.2, 0.60, -1.3, 0.72, 0.95, 0.58);
      for (const x of [-3.38, -3.02]) {
        const leaves = mesh(scene, new THREE.ConeGeometry(0.28, 0.74, 5), material(day ? 0x4e7759 : 0x365343), x, 1.28, -1.3);
        rootAt(scene, [x, 0.91, -1.3], [leaves], { amplitude: 0.03, seed: x });
      }
      const lamp = group(scene, -1.49, 2.49, -1.58);
      const ceilingY = 3.86;
      const ceiling = box(scene, material(day ? 0xe2d9ce : 0x51495b), 0, ceilingY + 0.06, -0.25, 22, 0.12, 4.6);
      ceiling.userData.noCastShadow = true;
      const canopyY = ceilingY - lamp.position.y - 0.035;
      const lampHardware = material(0x77614a);
      mesh(lamp, new THREE.CylinderGeometry(0.14, 0.11, 0.07, 8), lampHardware, 0, canopyY, 0);
      box(lamp, lampHardware, 0, (canopyY + 0.13) / 2, 0, 0.032, canopyY - 0.13, 0.032);
      mesh(lamp, new THREE.CylinderGeometry(0.095, 0.31, 0.27, 8), material(0x8d6145), 0, 0, 0);
      mesh(lamp, new THREE.CylinderGeometry(0.268, 0.268, 0.025, 8), unlit(0xffd19a), 0, -0.133, 0);
      const lampLight = new THREE.PointLight(0xffbe83, day ? 0.48 : 2.3, 4, 2);
      lampLight.position.y = -0.22;
      lamp.add(lampLight);
      hangFrom(scene, [-1.49, ceilingY - 0.035, -1.58], [lamp],
        { length: ceilingY - 2.49, amplitude: 0.02, seed: 2.6 });
      break;
    }
    case 'bedroom': {
      box(scene, dark, 0, 1.05, -2.13, 3.65, 1.28, 0.18);
      box(scene, material(day ? 0xe7e0d7 : 0x71627a), 0, 0.49, -1.28, 3.70, 0.30, 1.58);
      box(scene, material(day ? 0x8eabc8 : 0x45577a), 0, 0.72, -0.86, 3.62, 0.34, 0.90);
      for (const x of [-1.05, 1.05]) box(scene, material(0xf2e7d7), x, 0.94, -1.87, 0.88, 0.22, 0.48);
      for (const x of [-2.5, 2.5]) {
        box(scene, wood, x, 0.57, -1.06, 0.92, 0.95, 0.65);
        box(scene, material(day ? 0xd8c9b7 : 0x76636b), x, 1.08, -1.06, 0.98, 0.08, 0.70);
        pendant(x, 0xffd19a);
      }
      box(scene, material(day ? 0xa9cfdf : 0x263552), 0, 2.68, -2.40, 2.8, 1.05, 0.04);
      break;
    }
    case 'store': {
      for (const x of [-3.45, 3.45]) {
        shelf(x, 0.48, -1.28, 1.65, 4);
        for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
          box(scene, material([0x2f61c2, 0xe3e2da, 0xb45c40, 0x4d815e][(row + col) % 4]),
            x - 0.52 + col * 0.52, 0.84 + row * 0.35, -0.98, 0.32, 0.23, 0.24);
        }
      }
      box(scene, wood, 0.45, 0.65, -1.00, 2.65, 0.85, 0.70);
      box(scene, material(0x242936), 0.45, 1.12, -0.70, 0.55, 0.20, 0.34);
      texturedPanel(scene, 0, 3.25, -2.39, 3.2, 0.68, 'OPEN TODAY', day ? '#f3eadc' : '#292438', day ? '#284f9e' : '#92b7ff');
      break;
    }
    case 'restaurant': {
      for (const x of [-3, 0, 3]) {
        box(scene, wood, x, 0.89, -1.56, 1.75, 0.11, 0.88);
        for (const legX of [x - 0.62, x + 0.62]) box(scene, dark, legX, 0.42, -1.48, 0.12, 0.86, 0.12);
        for (const side of [-1, 1]) {
          box(scene, dark, x + side * 1.18, 0.48, -1.56, 0.48, 0.72, 0.46);
          box(scene, dark, x + side * 1.18, 0.86, -1.79, 0.48, 0.12, 0.12);
        }
      }
      for (const x of [-2.7, 0, 2.7]) pendant(x, 0xffcb8e);
      box(scene, material(day ? 0xb5d3e2 : 0x23324d), -3.45, 2.55, -2.40, 2.2, 1.75, 0.04);
      texturedPanel(scene, 3.25, 2.66, -2.39, 1.55, 1.15, 'MENU', day ? '#48352c' : '#201b20', '#f1dfc5');
      break;
    }
    case 'office-place': {
      box(scene, material(day ? 0xe7e1d8 : 0x363542), 0, 0.93, -1.45, 6.5, 0.16, 1.30);
      box(scene, material(day ? 0xc3b9aa : 0x51454b), 0, 0.45, -0.94, 0.18, 0.94, 0.18);
      for (const x of [-1.18, 1.18]) {
        box(scene, dark, x, 1.72, -2.25, 1.55, 1.25, 0.10);
        box(scene, material(day ? 0xc4d7e2 : 0x18233c), x, 1.72, -2.17, 1.38, 1.08, 0.045);
        box(scene, wood, x, 1.03, -1.86, 0.12, 0.55, 0.12);
        box(scene, wood, x, 0.76, -1.86, 0.58, 0.06, 0.42);
      }
      texturedPanel(scene, 0, 3.05, -2.39, 2.8, 0.82, 'TEAM / PLAN / BUILD', day ? '#f4f1e9' : '#202334', day ? '#384354' : '#9fbaff');
      for (const x of [-3.8, 3.8]) {
        box(scene, dark, x, 1.80, -2.2, 1.35, 2.8, 0.45);
        for (const y of [0.82, 1.52, 2.22, 2.92]) box(scene, wood, x, y, -1.95, 1.31, 0.055, 0.42);
      }
      box(scene, material(day ? 0xb5d2e1 : 0x253958), -3.0, 2.55, -2.30, 1.2, 1.35, 0.05);
      break;
    }
    case 'bank': {
      box(scene, material(day ? 0x8e857d : 0x353441), 0, 0.92, -1.48, 8.5, 1.78, 0.78);
      for (const x of [-3, -1, 1, 3]) {
        box(scene, material(day ? 0xcdd0cd : 0x6a6871), x, 2.12, -1.12, 1.55, 1.10, 0.06);
        box(scene, dark, x, 2.19, -1.06, 0.78, 0.19, 0.04);
        box(scene, material(day ? 0x9caab0 : 0x51515e), x, 1.92, -1.04, 0.54, 0.035, 0.035);
      }
      box(scene, material(day ? 0x68696e : 0x2b2c37), 3.58, 2.75, -2.36, 1.2, 1.2, 0.16);
      texturedPanel(scene, 3.58, 2.75, -2.26, 0.92, 0.86, 'BANK', day ? '#e3e5e2' : '#1b1d27', day ? '#536679' : '#b5c8df');
      for (const x of [-2.4, 2.4]) {
        const post = mesh(scene, new THREE.CylinderGeometry(0.08, 0.1, 0.76, 8), dark, x, 0.42, -0.20);
        box(scene, dark, x, 0.78, -0.20, 1.15, 0.055, 0.055);
        post.rotation.z = 0;
      }
      break;
    }
    case 'wedding-hall': {
      box(scene, material(day ? 0xe5d9da : 0x463443), 0, 2.45, -2.36, 7.8, 3.8, 0.12);
      for (const x of [-2.7, 2.7]) {
        box(scene, material(day ? 0xf2e7e4 : 0x806079), x, 1.82, -1.88, 0.18, 3.05, 0.18);
        const flowers = material(x < 0 ? 0xd58a96 : 0xe8c6a3);
        for (const [dx, dy] of [[-0.28, 2.55], [0, 2.88], [0.28, 2.60]]) {
          mesh(scene, new THREE.DodecahedronGeometry(0.18, 0), flowers, x + dx, dy, -1.80);
        }
      }
      box(scene, material(day ? 0xf1e5dd : 0x756071), 0, 0.02, -0.45, 2.1, 0.025, 4.1);
      for (const z of [-1.85, -1.05, -0.25]) for (const side of [-1, 1]) {
        for (const x of [side * 2.2, side * 3.15]) {
          box(scene, material(day ? 0xeee6de : 0x716875), x, 0.48, z, 0.72, 0.08, 0.48);
          box(scene, material(day ? 0xeee6de : 0x716875), x, 0.75, z - 0.18, 0.72, 0.55, 0.08);
        }
      }
      break;
    }
    case 'garage-startup': {
      box(scene, dark, 0, 2.0, -2.39, 4.4, 3.15, 0.08);
      for (let x = -1.9; x <= 1.9; x += 0.38) box(scene, material(day ? 0x9a9aa0 : 0x44444d), x, 2.0, -2.32, 0.035, 3.0, 0.04);
      box(scene, wood, -2.9, 0.75, -1.35, 2.4, 1.0, 0.66);
      box(scene, material(day ? 0x333c4a : 0x141a28), -2.9, 1.48, -1.48, 1.45, 0.86, 0.10);
      texturedPanel(scene, 1.0, 3.12, -2.27, 2.2, 0.82, 'BUILD / SHIP / REPEAT', day ? '#fbfbf6' : '#1d2335', day ? '#27344a' : '#b9d2ff');
      for (const x of [2.8, 3.4]) box(scene, material(day ? 0x806341 : 0x533d30), x, 0.48, -1.10, 0.58, 0.85, 0.52);
      for (const x of [-3.7, 3.7]) box(scene, material(day ? 0x9ca0a5 : 0x4b4e56), x, 2.1, -0.9, 0.10, 3.8, 0.12);
      break;
    }
    case 'classroom': {
      if (classroomLesson) {
        classroomBlackboard(scene, wood);
        box(scene, wood, -0.97, 0.91, -0.30, 1.78, 0.10, 1.20);
        for (const x of [-1.72, -0.22]) for (const z of [-0.79, 0.20]) {
          box(scene, dark, x, 0.43, z, 0.085, 0.86, 0.085);
        }
        const deskX = 0.95;
        box(scene, wood, deskX, 1.08, 1.01, 1.43, 0.105, 0.68);
        for (const x of [deskX - 0.62, deskX + 0.62]) {
          box(scene, dark, x, 0.52, 1.18, 0.065, 1.04, 0.065);
        }
        box(scene, material(0x486d8c), 1.14, 1.152, 1.04, 0.43, 0.039, 0.34);
        box(scene, material(0xeadfc9), 1.14, 1.172, 1.04, 0.39, 0.012, 0.30);
      } else {
        box(scene, dark, 0, 2.90, -2.40, 5.5, 1.65, 0.12);
        texturedPanel(scene, 0, 2.90, -2.31, 5.0, 1.27, 'TODAY: A NEW IDEA', day ? '#477451' : '#233c39', '#f2f1dd');
        box(scene, wood, 0, 0.76, -1.5, 4.2, 0.22, 0.75);
        box(scene, dark, 0, 0.63, -1.4, 0.22, 1.1, 0.22);
      }
      for (const z of [-0.55, -1.25, -1.95]) for (const x of [-3.2, 3.2]) {
        box(scene, wood, x, 0.68, z, 1.50, 0.12, 0.70);
        box(scene, dark, x, 0.39, z + 0.1, 0.11, 0.56, 0.11);
        box(scene, material(day ? 0x5175a0 : 0x303f62), x, 1.08, z - 0.30, 1.10, 0.78, 0.08);
      }
      mesh(scene, new THREE.CircleGeometry(0.18, 12), material(day ? 0xf8f0da : 0xd0bd83), 3.95, 3.55, -2.30);
      box(scene, dark, 3.95, 3.55, -2.27, 0.035, 0.31, 0.03);
      break;
    }
    case 'clinic': {
      box(scene, material(day ? 0xf5f0e8 : 0x383943), -0.5, 2.28, -2.39, 3.6, 1.85, 0.10);
      box(scene, material(day ? 0x327b75 : 0x66b4ba), -0.5, 2.28, -2.31, 0.66, 0.21, 0.035);
      box(scene, material(day ? 0x327b75 : 0x66b4ba), -0.5, 2.28, -2.30, 0.20, 0.68, 0.035);
      box(scene, material(day ? 0xd7e5e3 : 0x4e5a63), 2.58, 0.68, -1.38, 2.25, 0.35, 0.86);
      box(scene, material(day ? 0xecebe5 : 0x848b91), 2.58, 0.93, -1.35, 2.25, 0.20, 0.82);
      for (const x of [1.70, 3.46]) box(scene, dark, x, 0.34, -1.38, 0.10, 0.66, 0.10);
      shelf(-3.2, 1.25, -1.42, 1.35, 4);
      for (const x of [-3.48, -3.05]) box(scene, material(day ? 0x5a8c7a : 0x3b6c61), x, 1.55, -1.10, 0.22, 0.38, 0.23);

      // IV stand in the left corner with a readable fluid bag and hooks.
      const clinicMetal = material(day ? 0x7d8b90 : 0x59636a);
      const clinicTeal = material(day ? 0x4a9087 : 0x397c79);
      const ivX = -4.35;
      const ivZ = -0.42;
      box(scene, clinicMetal, ivX, 0.08, ivZ, 0.64, 0.08, 0.64);
      for (const side of [-1, 1]) for (const forward of [-1, 1]) {
        const caster = mesh(scene, new THREE.CylinderGeometry(0.055, 0.055, 0.045, 8), dark,
          ivX + side * 0.24, 0.025, ivZ + forward * 0.24);
        caster.rotation.z = Math.PI / 2;
      }
      box(scene, clinicMetal, ivX, 1.68, ivZ, 0.055, 3.20, 0.055);
      box(scene, clinicMetal, ivX, 3.26, ivZ, 0.62, 0.055, 0.055);
      for (const side of [-1, 1]) {
        box(scene, clinicMetal, ivX + side * 0.28, 3.18, ivZ, 0.055, 0.20, 0.055);
      }
      box(scene, material(day ? 0xb9ded8 : 0x84c4bd), ivX, 2.78, ivZ + 0.08, 0.33, 0.44, 0.12);
      box(scene, clinicTeal, ivX, 2.78, ivZ + 0.147, 0.08, 0.12, 0.025);

      // A vitals monitor and wall medicine cabinet add equipment above the
      // exam bed without covering the clinic cross or central acting area.
      box(scene, material(day ? 0xe3e8e7 : 0x50545e), 3.20, 2.82, -2.30, 1.12, 0.88, 0.16);
      box(scene, material(day ? 0x293a43 : 0x202632), 3.20, 2.88, -2.205, 0.86, 0.55, 0.035);
      box(scene, unlit(day ? 0x95d6cc : 0x397f8d), 3.20, 2.88, -2.18, 0.72, 0.39, 0.012);
      for (const x of [2.36, 4.18]) {
        box(scene, material(day ? 0xf3f2ec : 0x777b83), x, 2.04, -2.32, 0.82, 0.68, 0.14);
        box(scene, material(day ? 0xc8d1d1 : 0x4a505a), x, 2.04, -2.235, 0.68, 0.51, 0.035);
        box(scene, clinicTeal, x, 1.83, -2.205, 0.10, 0.045, 0.022);
      }

      // Rolling medical cart with two drawers and visible casters, staged to
      // the right of the bed and behind the characters' safe central zone.
      const cartX = 4.28;
      const cartZ = 0.76;
      box(scene, material(day ? 0xe3e8e7 : 0x62666f), cartX, 0.78, cartZ, 0.94, 0.82, 0.66);
      box(scene, material(day ? 0xf1f3f0 : 0x848990), cartX, 1.21, cartZ, 1.02, 0.08, 0.72);
      for (const y of [0.67, 0.94]) {
        box(scene, material(day ? 0xcbd4d4 : 0x484e58), cartX, y, cartZ + 0.342, 0.76, 0.035, 0.025);
        box(scene, clinicMetal, cartX, y + 0.045, cartZ + 0.36, 0.12, 0.025, 0.018);
      }
      for (const side of [-1, 1]) {
        const wheel = mesh(scene, new THREE.CylinderGeometry(0.075, 0.075, 0.045, 8), dark,
          cartX + side * 0.34, 0.23, cartZ + 0.20);
        wheel.rotation.z = Math.PI / 2;
        const otherWheel = mesh(scene, new THREE.CylinderGeometry(0.075, 0.075, 0.045, 8), dark,
          cartX + side * 0.34, 0.23, cartZ - 0.20);
        otherWheel.rotation.z = Math.PI / 2;
      }
      box(scene, material(day ? 0xf2eee5 : 0x77716c), 4.20, 1.38, 0.70, 0.20, 0.22, 0.18);
      box(scene, clinicTeal, 4.43, 1.38, 0.72, 0.16, 0.22, 0.16);
      break;
    }
    case 'corner-cafe': {
      box(scene, material(day ? 0xb6d4e1 : 0x22334d), -2.85, 2.45, -2.39, 3.15, 2.2, 0.05);
      for (const x of [-4.35, -2.85, -1.35]) box(scene, wood, x, 2.45, -2.30, 0.055, 2.28, 0.05);
      box(scene, material(day ? 0x836048 : 0x49312b), 1.25, 0.81, -1.31, 4.1, 1.42, 0.74);
      box(scene, material(day ? 0xcbb89f : 0x95715a), 1.25, 1.57, -1.31, 4.18, 0.12, 0.82);
      for (const x of [0.1, 1.3, 2.5]) {
        const stem = mesh(scene, new THREE.CylinderGeometry(0.04, 0.05, 0.65, 8), dark, x, 1.97, -0.99);
        mesh(scene, new THREE.CylinderGeometry(0.20, 0.24, 0.20, 8), accent, x, 2.36, -0.99);
        pendant(x, 0xffd2a0);
      }
      texturedPanel(scene, 3.45, 2.75, -2.34, 1.25, 1.30, 'COFFEE / TEA', day ? '#43352e' : '#211b25', '#f1dfc9');
      for (const x of [-3.8, -3.2]) mesh(scene, new THREE.ConeGeometry(0.24, 0.75, 5), material(day ? 0x55765a : 0x375340), x, 0.74, -0.78);
      break;
    }
    default:
      throw new Error(`Unknown quick place: ${set}`);
  }
  const roomBounce = new THREE.PointLight(day ? 0xffead3 : 0xc7d2f0, day ? 0.24 : 0.62, 7, 2);
  roomBounce.position.set(0, 3.55, 0.45);
  scene.add(roomBounce);
}

function cafeInterior(scene, light = 'golden-hour') {
  const daylight = light === 'day';
  const night = light === 'night';
  const wall = material(daylight ? 0xe0d5c4 : night ? 0x292536 : 0xcab397);
  const cafeTrim = material(daylight ? 0xeee4d4 : night ? 0x7a5841 : 0xe2ceb0);
  box(scene, wall, 0, 2.8, -2.35, 22, 6.4, 0.16);
  roomSideReturns(scene, wall, 10.9, 2.8, 6.4, -2.35, 3.9);

  // The reference cafe has a broad city window to the left of its menu board.
  // Put the skyline on the wall plane so it stays part of the set in every shot.
  const windowX = -3.28;
  const windowY = 2.56;
  box(scene, unlit(daylight ? 0xaed2e7 : night ? 0x101d36 : 0x9bbbd1),
    windowX, windowY, -2.185, 2.48, 2.38, 0.035);
  const skylineColor = unlit(daylight ? 0x91a6b6 : night ? 0x0c1528 : 0x66778c);
  const skylineWindows = unlit(0xffd58d);
  const cityBuildings = [
    [-4.27, 0.37, 1.08], [-3.83, 0.45, 1.58], [-3.32, 0.39, 1.32],
    [-2.87, 0.46, 1.82], [-2.35, 0.36, 1.16],
  ];
  for (const [x, width, height] of cityBuildings) {
    const baseY = 1.39;
    box(scene, skylineColor, x, baseY + height / 2, -2.148, width, height, 0.022);
    if (night) {
      for (let row = 0; row < 3; row++) {
        box(scene, skylineWindows, x, baseY + 0.30 + row * 0.36, -2.131,
          Math.min(0.10, width * 0.25), 0.10, 0.012);
      }
    }
  }
  const windowFrame = material(daylight ? 0xe8e0d2 : night ? 0x443a3b : 0xdfceb6);
  for (const x of [windowX - 1.25, windowX, windowX + 1.25]) {
    box(scene, windowFrame, x, windowY, -2.125, 0.055, 2.45, 0.065);
  }
  for (const y of [windowY - 1.20, windowY + 1.20]) {
    box(scene, windowFrame, windowX, y, -2.125, 2.52, 0.055, 0.065);
  }

  const frontPanel = box(scene, material(daylight ? 0x806047 : night ? 0x392a2a : 0x7a523a),
    0, 0.28, 1.41, 5.5, 1.12, 0.20);
  frontPanel.castShadow = true;
  const tabletop = box(scene, material(daylight ? 0xeadfce : night ? 0x9a785d : 0xe2cfb2),
    0, 0.8675, 0.65, 5.7, 0.055, 1.77);
  tabletop.receiveShadow = true;
  const counterEdge = box(scene, cafeTrim, 0, 0.82, 1.51, 5.48, 0.075, 0.16);
  counterEdge.castShadow = true;
  // Voxel Video Generation's cafe machine reads as a compact silver block with a blue top.
  const espresso = material(daylight ? 0x858d94 : night ? 0x555b65 : 0x777f88);
  box(scene, espresso, -1.52, 1.17, 0.15, 0.76, 0.51, 0.54);
  box(scene, unlit(0x1762d8), -1.52, 1.45, 0.15, 0.78, 0.09, 0.56);
  box(scene, material(0x181b21), -1.52, 1.20, 0.44, 0.48, 0.08, 0.035);
  box(scene, material(0x59534e), -1.25, 1.12, 0.50, 0.34, 0.035, 0.05);
  for (const x of [-1.80, -1.24]) {
    box(scene, material(0xa9b6c1), x, 0.98, 0.15, 0.045, 0.30, 0.045);
  }

  // Three small pastries sit to the right of the espresso machine on the counter.
  const pastries = [
    [1.45, 0xd7a66d], [1.92, 0xb87a4d], [2.39, 0xe1c18e],
  ];
  for (const [x, color] of pastries) {
    const pastry = mesh(scene, new THREE.DodecahedronGeometry(0.12, 0), material(color),
      x, 0.97, 0.12);
    pastry.scale.set(1.13, 0.62, 0.86);
    mesh(scene, new THREE.DodecahedronGeometry(0.045, 0), material(0xf0d19b),
      x + 0.015, 1.035, 0.105);
  }

  // A simple blue fascia is a defining detail of the reference counter.
  box(scene, unlit(0x1559c8), 0, 0.62, 1.526, 5.48, 0.085, 0.025);

  // Move the menu to the right of the window, like the Voxel Video Generation reference.
  const menuX = 0.96;
  for (const x of [-1.36, 1.17]) {
    box(scene, cafeTrim, x, 3.82, -0.97, 0.025, 1.3, 0.025);
    mesh(scene, new THREE.CylinderGeometry(0.09, 0.23, 0.24, 8),
      unlit(0x2855a3), x, 3.17, -0.97);
    mesh(scene, new THREE.CylinderGeometry(0.20, 0.20, 0.03, 8),
      unlit(0xffd0a1), x, 3.048, -0.97);
    const pendantLight = new THREE.PointLight(
      daylight ? 0xffefdc : night ? 0xffbf82 : 0xffcd9a,
      daylight ? 0.22 : night ? 0.72 : 0.95, 4.2, 2,
    );
    pendantLight.position.set(x, 2.98, -0.82);
    scene.add(pendantLight);
  }
  const menuBackground = daylight ? '#211b19' : night ? '#191723' : '#29232d';
  const menuForeground = '#f2e5ce';
  const menu = document.createElement('canvas');
  menu.width = 384;
  menu.height = 256;
  const context = menu.getContext('2d');
  context.fillStyle = menuBackground;
  context.fillRect(0, 0, menu.width, menu.height);
  context.fillStyle = menuForeground;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = 'bold 26px sans-serif';
  context.fillText('MY STORIES', menu.width / 2, 48);
  context.font = 'bold 25px sans-serif';
  context.fillText('COFFEE', menu.width / 2, 126);
  context.fillText('PASTRIES', menu.width / 2, 196);
  const menuTexture = new THREE.CanvasTexture(menu);
  menuTexture.colorSpace = THREE.SRGBColorSpace;
  box(scene, material(daylight ? 0x42372e : 0x17151b), menuX, 3.36, -2.22, 1.70, 1.16, 0.10);
  mesh(scene, new THREE.PlaneGeometry(1.55, 1.02),
    new THREE.MeshBasicMaterial({ map: menuTexture }), menuX, 3.36, -2.16);
  const floor = box(scene, material(daylight ? 0xa28a70 : night ? 0x302735 : 0x92765f),
    0, -0.365, 0, 32, 0.17, 32);
  floor.receiveShadow = true;
}
function podcastSet(scene, light = 'night') {
  const daylight = light === 'day';
  const wall = material(daylight ? 0x35313d : 0x171321);
  box(scene, wall, 0, 2.8, -1.65, 22, 6.4, 0.2);
  roomSideReturns(scene, wall, 10.9, 2.8, 6.4, -1.65, 4.0);
  const floor = box(scene, material(daylight ? 0x302b35 : 0x100e18), 0, -0.08, 0, 32, 0.16, 32);
  floor.receiveShadow = true;
  const foam = daylight ? [material(0x514b58), material(0x625969)]
    : [material(0x2a2435), material(0x342b41)];
  for (let row = 0; row < 6; row++) {
    for (let col = 0; col < 11; col++) {
      box(scene, foam[(row + col) % 2], (col - 5) * 0.53, 0.53 + row * 0.53, -1.5, 0.5, 0.5, 0.13);
    }
  }
  neonSign(scene, 0, 3.52, -1.36, 3.5, 0.44, 'MY STORIES', daylight ? '#537bff' : '#6385ff');
  box(scene, material(0x513b38), 0, 0.85, 0.53, 4.7, 0.1, 1.85);
  box(scene, material(0x241b26), 0, 0.4, 1.38, 4.55, 0.8, 0.12);
  const mic = material(0x282330);
  for (const x of [-0.85, 0.8]) {
    box(scene, mic, x, 0.93, 0.83, 0.23, 0.06, 0.22);
    box(scene, mic, x, 1.1, 0.83, 0.045, 0.34, 0.045);
    const capsule = mesh(scene, new THREE.CylinderGeometry(0.075, 0.065, 0.24, 8),
      mic, x, 1.29, 0.83);
    capsule.rotation.z = x < 0 ? -0.48 : 0.48;
  }
  const accent = new THREE.PointLight(0x5577ff, daylight ? 1.4 : 2.8, 6, 2);
  accent.position.set(0, 3.28, -0.94);
  scene.add(accent);
}

function campfireSet(scene, seed, light = 'night') {
  const dusk = light === 'dusk';
  const random = rng(seed);
  box(scene, material(dusk ? 0x58342d : 0x20182a), 0, -0.15, -2, 36, 0.3, 30);
  if (dusk) {
    const sky = document.createElement('canvas');
    sky.width = 2;
    sky.height = 512;
    const context = sky.getContext('2d');
    const gradient = context.createLinearGradient(0, 0, 0, sky.height);
    gradient.addColorStop(0, '#b43f29');
    gradient.addColorStop(0.55, '#d95631');
    gradient.addColorStop(0.83, '#ed7840');
    gradient.addColorStop(1, '#f5a45b');
    context.fillStyle = gradient;
    context.fillRect(0, 0, sky.width, sky.height);
    const texture = new THREE.CanvasTexture(sky);
    texture.colorSpace = THREE.SRGBColorSpace;
    const horizon = new THREE.Mesh(new THREE.PlaneGeometry(48, 16),
      new THREE.MeshBasicMaterial({ map: texture, depthWrite: false }));
    horizon.position.set(0, 6.4, -23);
    scene.add(horizon);
  }
  const ridgeGeometry = new THREE.IcosahedronGeometry(1, 0);
  const ridges = dusk ? [unlit(0x3e292d), unlit(0x302228)]
    : [unlit(0x10101b), unlit(0x0c0d16)];
  for (let i = 0; i < 7; i++) {
    const ridge = mesh(scene, ridgeGeometry, ridges[i % 2],
      (i - 3) * 5.4, 1.15, -16 - (i % 2) * 1.8);
    ridge.scale.set(5.8, 3.8 + (i % 3) * 0.75, 2);
    ridge.rotation.y = i * 0.7;
  }
  for (let i = 0; i < 28; i++) {
    const x = (random() - 0.5) * 29;
    const z = -2 - random() * 13;
    const height = 1.6 + random() * 4;
    const pine = material(dusk ? (i % 2 ? 0x2d252a : 0x3b2928)
      : i % 2 ? 0x101424 : 0x151827);
    for (let tier = 0; tier < 3; tier++) {
      mesh(scene, new THREE.ConeGeometry(height * (0.25 - tier * 0.05), height * 0.57, 5),
        pine, x, height * (0.34 + tier * 0.2), z);
    }
  }
  const stone = material(0x50444b);
  const wood = material(0x633827);
  for (let i = 0; i < 11; i++) {
    const angle = i * Math.PI * 2 / 11;
    const rock = mesh(scene, new THREE.DodecahedronGeometry(0.18), stone,
      Math.cos(angle) * 0.65, 0.11, 0.8 + Math.sin(angle) * 0.48);
    rock.scale.set(1.25, 0.68, 0.95);
    rock.rotation.y = angle;
  }
  for (let i = 0; i < 5; i++) {
    const log = box(scene, wood, 0, 0.15 + i * 0.025, 0.8, 0.94, 0.13, 0.16);
    log.rotation.y = i * 1.13;
  }
  for (const x of [-1.32, 1.32]) {
    const seat = mesh(scene, new THREE.CylinderGeometry(0.28, 0.33, 1.4, 7), wood, x, 0.28, 0);
    if (x > 0) {
      // Match the mascot's foot line to the long axis of its support log.
      seat.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), CAMPFIRE_MASCOT_YAW)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2));
    } else {
      seat.rotation.z = Math.PI / 2;
    }
  }
  const flames = [0xff4c13, 0xff8519, 0xffbd39, 0xffdc76].map((color, i) =>
    mesh(scene, new THREE.ConeGeometry(0.19 - i * 0.025, 0.93 - i * 0.095, 3),
      unlit(color), (i - 1.5) * 0.12, 0.57, 0.8 + i * 0.055));
  const firelight = new THREE.PointLight(dusk ? 0xff8a3e : 0xff7427, dusk ? 8.7 : 11, 6, 2);
  firelight.position.set(0, 0.65, 0.9);
  scene.add(firelight);
  const embers = Array.from({ length: 26 }, () => {
    const ember = box(scene, unlit(0xff8e38), 0, 0, 0, 0.014, 0.014, 0.014);
    return { ember, phase: random(), drift: random() - 0.5 };
  });
  return { flames, firelight, embers };
}

const campfireCameras = {
  human: { at: [-0.22, 1.7, 3.8], look: [-1.12, 1.3, 0], fov: 37, gaze: 0.57 },
  // Favor the side where Claude's normal Campfire hand is mounted. This keeps
  // the hand and skewer beside the cube instead of making them appear to come
  // through the face near the mouth.
  mascot: { at: [0.20, 1.42, 3.65], look: [1.13, 0.87, 0], fov: 36, gaze: 0.62, mascotYaw: CAMPFIRE_MASCOT_YAW },
  two: { at: [-1.0, 2.01, 6.5], look: [0, 0.93, 0], fov: 59, gaze: 0.66, mascotYaw: CAMPFIRE_MASCOT_YAW },
  wide: { at: [-1.0, 2.38, 7.9], look: [0, 1.1, 0], fov: 59, gaze: 0.66, mascotYaw: CAMPFIRE_MASCOT_YAW },
};

const cameras = {
  human: { at: [-0.16, 2.38, 5.12], look: [0.25, 1.81, 0.0], fov: 35, gaze: -0.12, mascotYaw: 0.25 },
  mascot: { at: [-0.02, 1.70, 3.77], look: [-0.35, 1.255, 1.04], fov: 33.4, roll: 0.028, gaze: -0.22, mascotYaw: 0.38 },
  two: { at: [0.09, 2.48, 7.03], look: [0.09, 1.69, 0], fov: 37, gaze: -0.27 },
  wide: { at: [0.22, 1.53, 10.55], look: [0.22, 1.39, 0], fov: 37, gaze: -0.34 },
  phone: { at: [0.04, 1.71, 3.87], look: [0.04, 1.65, 0.5], fov: 37, gaze: 0 },
};

const deskCameras = {
  ...cameras,
  human: { ...cameras.human, gaze: -0.18 },
};

const officeCameras = {
  human: { at: [0.35, 2.38, 5.12], look: [0.35, 1.81, 0.05], fov: 35, gaze: -0.12, mascotYaw: 0.25 },
  mascot: { at: [-1.15, 2.36, 4.55], look: [-1.15, 1.72, 0.52], fov: 35, gaze: -0.22, mascotYaw: 0.38 },
  two: { at: [-0.40, 2.48, 8.0], look: [-0.40, 1.55, 0.28], fov: 48, gaze: -0.10 },
  wide: { at: [0, 2.55, 10.0], look: [0, 1.38, 0.2], fov: 50, gaze: -0.10 },
};

const floorSetCameras = {
  human: { at: [0.82, 2.38, 5.12], look: [0.82, 1.81, 0.2], fov: 35, gaze: -0.12, mascotYaw: 0.25 },
  mascot: { at: [-0.82, 1.87, 4.55], look: [-0.82, 1.28, 0.2], fov: 35, gaze: -0.22, mascotYaw: 0.38 },
  two: { at: [0, 2.48, 8.5], look: [0, 1.45, 0.2], fov: 52, gaze: -0.10 },
  wide: { at: [0, 2.60, 10.0], look: [0, 1.36, 0.2], fov: 47, gaze: -0.10 },
};

const livingRoomCameras = {
  ...floorSetCameras,
  human: { ...floorSetCameras.human, at: [1.19, 2.15, 3.62], look: [0.88, 1.66, -1.0], fov: 44 },
  mascot: { ...floorSetCameras.mascot, at: [-0.91, 2.01, 2.52], look: [-0.91, 1.24, -1.25], fov: 36 },
  two: { ...floorSetCameras.two, at: [0.08, 2.13, 6.4], look: [0.08, 1.64, -1.1], fov: 55 },
  wide: { ...floorSetCameras.wide, at: [0.03, 2.25, 7.20], look: [0.03, 1.65, -1.1], fov: 49 },
};

const classroomLessonCameras = {
  human: { at: [0.70, 2.30, 4.25], look: [0.89, 1.97, 0.30], fov: 36, gaze: -0.47, mascotYaw: 0.15 },
  mascot: { at: [-0.97, 1.94, 4.15], look: [-1.15, 1.73, 0.16], fov: 40, gaze: -0.42, mascotYaw: 0.12 },
  two: { at: [0.02, 2.21, 7.65], look: [-0.04, 1.78, 0.15], fov: 42, gaze: -0.43, mascotYaw: 0.24 },
  wide: { at: [0.08, 2.58, 8.70], look: [-0.06, 1.68, 0.18], fov: 44, gaze: -0.43, mascotYaw: 0.24 },
};

// Café actors sit closer to center than the floor-set cast. Aim their close-ups
// at their actual stage positions so portrait shots do not crop them offscreen.
const cafeCameras = {
  ...floorSetCameras,
  human: { ...floorSetCameras.human, at: [0.21, 2.38, 5.12], look: [0.21, 1.81, 0.2] },
  mascot: { ...floorSetCameras.mascot, at: [-0.32, 1.87, 4.55], look: [-0.32, 1.28, 0.2] },
};

// ---------------------------------------------------------------------------
// Car interior at night. The car stays at the origin facing +z; the road,
// trees, and road signs scroll toward -z to show motion. Two humans sit in the
// front seats (driver at +x, which is screen-left from the back seat), and the
// rear bench stays empty.
const CAR_SEAT_X = { driver: 0.78, passenger: -0.78 };
const CAR_SPEED = 11;
const CAR_WHEEL_ARM_PITCH = -0.62;
const CAR_WHEEL_ARM_SPREAD = -0.40;
const CAR_WHEEL_ELBOW_PITCH = -0.62;
const CAR_LAP_ELBOW_PITCH = -0.55;
const CAR_SCENERY_NEAR = -24;
const CAR_SCENERY_FAR = 62;

function textPanelTexture(width, height, drawPanel) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const redraw = (...args) => {
    context.clearRect(0, 0, width, height);
    drawPanel(context, width, height, ...args);
    texture.needsUpdate = true;
  };
  return { texture, redraw };
}

function drawClockFace(context, width, height, text) {
  context.fillStyle = '#050a0d';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#7ff0ff';
  context.shadowColor = '#43d8ff';
  context.shadowBlur = 18;
  context.font = '700 150px monospace';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, width / 2, height / 2 + 6);
  context.shadowBlur = 0;
  context.fillStyle = '#7ff0ff88';
  context.font = '600 30px sans-serif';
  context.fillText('AM', width - 46, 34);
}

function drawRoadSign(context, width, height, text) {
  context.fillStyle = '#0d5a37';
  context.fillRect(0, 0, width, height);
  context.strokeStyle = '#e9efe9';
  context.lineWidth = 12;
  context.strokeRect(16, 16, width - 32, height - 32);
  context.fillStyle = '#f2f5f0';
  context.font = '800 150px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, width / 2, height / 2 + 8);
}

function voxelPine(parent, random) {
  const tree = group(parent, 0, 0, 0);
  const trunk = material(0x2a1d16);
  const needles = [0x0f2a1d, 0x123322, 0x0c2419][Math.floor(random() * 3)];
  const leaf = material(needles);
  const height = 3.4 + random() * 3.2;
  box(tree, trunk, 0, 0.6, 0, 0.32, 1.2, 0.32);
  for (let tier = 0; tier < 3; tier++) {
    const size = (1.9 - tier * 0.48) * (0.8 + random() * 0.4);
    const cone = mesh(tree, new THREE.ConeGeometry(size, height * 0.42, 4),
      leaf, 0, 1.1 + tier * height * 0.24 + height * 0.21, 0);
    cone.rotation.y = Math.PI / 4 + random() * 0.3;
  }
  return tree;
}

function carSet(scene, seed) {
  const random = rng(seed + 9);
  const body = material(0x1b1d24);
  const trimDark = material(0x0e0f14);
  const seatCloth = material(0x24252d);
  const seatEdge = material(0x2f303a);
  const dash = material(0x15161c);
  const glass = new THREE.MeshStandardMaterial({ color: 0x0a0d14, roughness: 0.15,
    metalness: 0, transparent: true, opacity: 0.12, depthWrite: false });

  // Body shell: floor, door panels, pillars, roof, hood.
  box(scene, trimDark, 0, 0.30, -0.35, 3.4, 0.16, 4.3);
  // Lighter floor mats so dark shoes still read as silhouettes.
  for (const x of Object.values(CAR_SEAT_X)) box(scene, material(0x4a5060), x, 0.385, 0.55, 0.90, 0.012, 0.95);
  box(scene, body, 0, 0.12, -0.35, 3.5, 0.24, 4.5);
  for (const side of [-1, 1]) {
    box(scene, body, side * 1.68, 0.95, -0.40, 0.12, 1.10, 4.20);
    box(scene, seatEdge, side * 1.61, 1.47, -0.40, 0.04, 0.05, 4.10);
    // A, B, and C pillars.
    const aPillar = box(scene, body, side * 1.58, 2.28, 1.55, 0.12, 1.55, 0.14);
    aPillar.rotation.x = -0.42;
    box(scene, body, side * 1.66, 2.24, -0.78, 0.12, 1.55, 0.16);
    box(scene, body, side * 1.62, 2.24, -2.42, 0.14, 1.55, 0.30);
  }
  box(scene, body, 0, 3.04, -0.55, 3.44, 0.10, 3.95);
  box(scene, trimDark, 0, 2.97, -0.55, 3.20, 0.04, 3.80);
  box(scene, body, 0, 1.18, 2.55, 3.40, 0.22, 1.85);
  const windshield = box(scene, glass, 0, 2.30, 1.58, 3.10, 1.60, 0.02);
  windshield.rotation.x = -0.42;
  windshield.userData.noCastShadow = true;
  const rearWindow = box(scene, glass, 0, 2.30, -2.55, 3.10, 1.40, 0.02);
  rearWindow.userData.noCastShadow = true;

  // Front seats; the cushions sit at the seated rig's hip height.
  for (const x of Object.values(CAR_SEAT_X)) {
    // The cushion stops behind the knees so the shins and shoes hang free.
    box(scene, seatCloth, x, 0.60, -0.02, 0.98, 0.20, 0.62);
    box(scene, seatEdge, x, 0.46, -0.02, 1.00, 0.08, 0.64);
    box(scene, seatCloth, x, 1.30, -0.42, 0.98, 1.30, 0.20);
    box(scene, seatEdge, x, 1.95, -0.42, 0.90, 0.06, 0.20);
    box(scene, seatCloth, x, 2.18, -0.58, 0.48, 0.34, 0.16);
    box(scene, trimDark, x, 1.98, -0.58, 0.06, 0.12, 0.05);
  }
  box(scene, trimDark, 0, 0.78, 0.25, 0.42, 0.46, 1.25);
  box(scene, dash, 0, 1.02, 0.05, 0.36, 0.06, 0.40);
  // Rear bench: always empty, and darker than the front.
  const rearCloth = material(0x2c2e3a);
  box(scene, rearCloth, 0, 0.58, -1.55, 3.10, 0.24, 0.82);
  box(scene, rearCloth, 0, 1.36, -2.08, 3.10, 1.30, 0.22);
  for (const x of [-0.95, 0, 0.95]) {
    box(scene, seatEdge, x, 0.71, -1.55, 0.03, 0.02, 0.80);
    box(scene, rearCloth, x, 2.16, -2.12, 0.46, 0.30, 0.16);
    box(scene, trimDark, x, 1.98, -2.12, 0.05, 0.10, 0.05);
  }
  for (const x of [-0.48, 0.48]) box(scene, seatEdge, x, 1.36, -1.965, 0.03, 1.20, 0.02);
  for (const x of [-0.55, 0.40]) box(scene, material(0x6c7078), x, 0.73, -1.18, 0.10, 0.05, 0.14);

  // Dashboard, instrument cluster, steering wheel, center console clock.
  box(scene, dash, 0, 1.28, 1.36, 3.30, 0.52, 0.74);
  box(scene, dash, 0, 1.58, 1.48, 3.30, 0.12, 0.54);
  box(scene, trimDark, CAR_SEAT_X.driver, 1.56, 1.04, 0.74, 0.18, 0.12);
  const cluster = box(scene, unlit(0x0d3644), CAR_SEAT_X.driver, 1.40, 0.995, 0.60, 0.20, 0.01);
  cluster.userData.noCastShadow = true;
  for (const [x, width] of [[-0.16, 0.18], [0.14, 0.18]]) {
    const gauge = box(scene, unlit(0x2ec9e8), CAR_SEAT_X.driver + x, 1.40, 0.988, width, 0.02, 0.004);
    gauge.userData.noCastShadow = true;
  }
  const column = box(scene, trimDark, CAR_SEAT_X.driver, 1.28, 0.92, 0.12, 0.12, 0.34);
  column.rotation.x = 0.55;
  const wheel = group(scene, CAR_SEAT_X.driver, 1.36, 0.74);
  wheel.rotation.x = -0.42;
  mesh(wheel, new THREE.TorusGeometry(0.30, 0.045, 6, 18), trimDark, 0, 0, 0);
  box(wheel, trimDark, 0, -0.06, 0, 0.56, 0.06, 0.04);
  box(wheel, dash, 0, -0.02, 0, 0.14, 0.14, 0.07);
  const clockPanel = textPanelTexture(512, 256, drawClockFace);
  const clockFace = mesh(scene, new THREE.PlaneGeometry(0.42, 0.21),
    new THREE.MeshBasicMaterial({ map: clockPanel.texture, toneMapped: false }), 0, 1.36, 0.965);
  clockFace.rotation.y = Math.PI;
  clockFace.rotation.x = -0.10;
  clockFace.userData.noCastShadow = true;
  box(scene, trimDark, 0, 1.36, 0.99, 0.50, 0.29, 0.02);
  const mirror = group(scene, 0, 2.66, 1.32);
  box(mirror, trimDark, 0, 0.12, 0.04, 0.04, 0.20, 0.04);
  box(mirror, trimDark, 0, 0, 0, 0.54, 0.16, 0.06);
  box(mirror, material(0x283040), 0, 0, -0.032, 0.48, 0.11, 0.004);

  // Headlights and the cold dashboard glow are the only practicals.
  const headlights = [];
  for (const side of [-1, 1]) {
    box(scene, unlit(0xdfe8ff), side * 1.15, 1.04, 3.46, 0.48, 0.16, 0.04);
    const beam = new THREE.SpotLight(0xdfe6ff, 520, 48, 0.40, 0.5, 1.3);
    beam.position.set(side * 1.15, 1.05, 3.5);
    beam.target.position.set(side * 0.7, 0, 16);
    beam.castShadow = false;
    scene.add(beam, beam.target);
    headlights.push(beam);
  }
  const dashGlow = new THREE.PointLight(0x7fb6ff, 0.75, 3.2, 2);
  dashGlow.position.set(0, 1.70, 0.92);
  scene.add(dashGlow);
  const clusterGlow = new THREE.PointLight(0x6aa8f0, 0.40, 2.0, 2);
  clusterGlow.position.set(CAR_SEAT_X.driver, 1.55, 0.90);
  scene.add(clusterGlow);
  // Faint spill from the dash into the passenger footwell, so the shoes read.
  const footwellGlow = new THREE.PointLight(0x8fb4e8, 1.3, 1.8, 2);
  footwellGlow.position.set(-0.45, 0.72, 1.0);
  scene.add(footwellGlow);
  // Cold moonlight through the rear window so the empty back seat reads.
  const rearMoon = new THREE.PointLight(0x8a9ad0, 4, 3.6, 2);
  rearMoon.position.set(0.5, 2.55, -1.15);
  scene.add(rearMoon);

  // Road, shoulders, and woods. Everything in `scenery` scrolls.
  const asphalt = material(0x15161a);
  const shoulder = material(0x1a1a16);
  const forestFloor = material(0x0b120d);
  const roadSpan = CAR_SCENERY_FAR - CAR_SCENERY_NEAR;
  const roadCenter = (CAR_SCENERY_FAR + CAR_SCENERY_NEAR) / 2;
  box(scene, asphalt, 1.0, -0.02, roadCenter, 7.2, 0.04, roadSpan);
  for (const x of [-3.0, 5.0]) box(scene, shoulder, x, -0.03, roadCenter, 1.0, 0.04, roadSpan);
  box(scene, forestFloor, 1.0, -0.05, roadCenter, 60, 0.04, roadSpan);
  const scenery = [];
  const lineMaterial = material(0xc9a646);
  for (let z = CAR_SCENERY_NEAR; z < CAR_SCENERY_FAR; z += 4.5) {
    const dashLine = box(scene, lineMaterial, 2.2, 0.005, 0, 0.14, 0.02, 1.9);
    scenery.push({ object: dashLine, z });
  }
  const edgeMaterial = material(0xb9bcc2);
  for (let z = CAR_SCENERY_NEAR; z < CAR_SCENERY_FAR; z += 3) {
    const edge = box(scene, edgeMaterial, -2.45, 0.005, 0, 0.10, 0.02, 2.9);
    scenery.push({ object: edge, z });
  }
  for (const [minX, maxX] of [[-14, -4.4], [6.3, 16]]) {
    for (let z = CAR_SCENERY_NEAR; z < CAR_SCENERY_FAR; z += 2.4 + random() * 1.6) {
      const tree = voxelPine(scene, random);
      tree.position.x = minX + random() * (maxX - minX);
      const scale = 0.85 + random() * 0.5;
      tree.scale.setScalar(scale);
      scenery.push({ object: tree, z: z + random() });
    }
  }
  for (const { object } of scenery) {
    object.traverse(child => { if (child.isMesh) child.userData.noCastShadow = true; });
  }

  // The road sign stands on the right shoulder and faces oncoming traffic.
  const signPanel = textPanelTexture(512, 320, drawRoadSign);
  const sign = group(scene, -3.1, 0, 40);
  sign.scale.setScalar(1.45);
  const signFace = mesh(sign, new THREE.PlaneGeometry(1.7, 1.06),
    new THREE.MeshStandardMaterial({ map: signPanel.texture, roughness: 0.55, emissive: 0x0a1a12,
      emissiveIntensity: 0.4 }), 0, 2.55, 0.03);
  signFace.rotation.y = Math.PI;
  box(sign, material(0x0b2416), 0, 2.55, 0.06, 1.74, 1.10, 0.04);
  for (const x of [-0.55, 0.55]) box(sign, material(0x6c7076), x, 1.0, 0.09, 0.08, 2.0, 0.08);
  sign.visible = false;
  let signText = null;
  let clockText = null;
  return {
    car: true,
    scenery,
    sign,
    headlights,
    dashGlow,
    setSign(text) {
      if (text !== signText) {
        signText = text;
        signPanel.redraw(text);
      }
    },
    setClock(text) {
      if (text !== clockText) {
        clockText = text;
        clockPanel.redraw(text);
      }
    },
  };
}

const carCameras = {
  driver: { at: [0.30, 2.30, 3.05], look: [0.78, 1.98, 0], fov: 47 },
  passenger: { at: [-0.30, 2.30, 3.05], look: [-0.78, 1.98, 0], fov: 47 },
  two: { at: [0, 2.40, 4.35], look: [0, 1.86, 0], fov: 44 },
  wide: { at: [0.55, 2.85, 6.6], look: [0, 1.55, 0], fov: 48 },
  road: { at: [0.0, 2.58, -2.10], look: [-0.25, 1.55, 12], fov: 54 },
  backseat: { at: [0.0, 2.40, -0.28], look: [0.0, 1.05, -1.95], fov: 66 },
  clock: { at: [0.04, 1.52, 0.40], look: [0, 1.36, 0.97], fov: 44 },
  footwell: { at: [-0.30, 0.98, 1.50], look: [-0.80, 0.50, 0.45], fov: 64 },
  black: { at: [0, 2.4, 4.35], look: [0, 1.86, 0], fov: 44 },
};

function carClockAt(entries, start, time, fallback) {
  const entry = entries.get(start);
  if (!entry) return fallback;
  return time >= entry.at ? entry.to : entry.from;
}

function stagePosition(set, rig) {
  const isHuman = rig === 'human';
  if (set === 'living-room') {
    return isHuman ? new THREE.Vector3(0.86, 0.025, -1.065) : new THREE.Vector3(-0.94, 0.69, -1.35);
  }
  const campfire = set === 'campfire';
  const roomSet = set === 'office' || set === 'gym' || set === 'shop' || QUICK_PLACE_SET_IDS.has(set);
  const office = set === 'office';
  return new THREE.Vector3(
    campfire ? (isHuman ? -1.15 : 1.27)
      : roomSet ? (isHuman ? (office ? 0.35 : 0.82) : (office ? -1.15 : -0.82))
        : isHuman ? 0.21 : -0.32,
    campfire ? (isHuman ? -0.42 : 0.56)
      : roomSet ? (isHuman ? (office ? 0.055 : 0.025) : (office ? 1.05 : 0))
        : isHuman ? 0.055 : 0.897,
    campfire ? 0.12 : roomSet ? (office ? (isHuman ? 0.05 : 0.52) : 0.2)
      : isHuman ? 0 : 1.10,
  );
}

function phoneProp(scene) {
  const phone = group(scene, 0.04, 1.60, 1.41);
  phone.rotation.z = 0.025;
  phone.scale.x = 0.98;
  phone.scale.y = 1.00;
  const frame = material(0x3a4a4d);
  const skin = material(0xffcc9e);
  const outline = new THREE.Shape();
  const x = 0.355, y = 0.645, r = 0.075;
  outline.moveTo(-x + r, -y);
  outline.lineTo(x - r, -y);
  outline.quadraticCurveTo(x, -y, x, -y + r);
  outline.lineTo(x, y - r);
  outline.quadraticCurveTo(x, y, x - r, y);
  outline.lineTo(-x + r, y);
  outline.quadraticCurveTo(-x, y, -x, y - r);
  outline.lineTo(-x, -y + r);
  outline.quadraticCurveTo(-x, -y, -x + r, -y);
  mesh(phone, new THREE.ExtrudeGeometry(outline, { depth: 0.067, bevelEnabled: false }), frame, 0, 0, -0.027);
  // The reference phone has a centered blue earpiece above the display.
  const earpiece = new THREE.Shape();
  const earpieceWidth = 0.060, earpieceHeight = 0.009;
  earpiece.moveTo(-earpieceWidth, -earpieceHeight);
  earpiece.lineTo(earpieceWidth, -earpieceHeight);
  earpiece.quadraticCurveTo(earpieceWidth + earpieceHeight, -earpieceHeight,
    earpieceWidth + earpieceHeight, 0);
  earpiece.quadraticCurveTo(earpieceWidth + earpieceHeight, earpieceHeight,
    earpieceWidth, earpieceHeight);
  earpiece.lineTo(-earpieceWidth, earpieceHeight);
  earpiece.quadraticCurveTo(-earpieceWidth - earpieceHeight, earpieceHeight,
    -earpieceWidth - earpieceHeight, 0);
  earpiece.quadraticCurveTo(-earpieceWidth - earpieceHeight, -earpieceHeight,
    -earpieceWidth, -earpieceHeight);
  mesh(phone, new THREE.ExtrudeGeometry(earpiece, { depth: 0.012, bevelEnabled: false }),
    unlit(0x31578f), 0, 0.594, 0.038);
  // The reference case has a narrow raised blue side button on its right edge.
  box(phone, unlit(0x31578f), 0.341, 0.30, 0.058, 0.022, 0.12, 0.04);
  // Keep a three-point side grip and a small opposing thumb so the phone reads
  // as held throughout its rise, rather than as skin blocks floating beside it.
  for (const [index, y] of [-0.12, -0.33, -0.54].entries()) {
    const finger = box(phone, skin, -0.325, y, 0.07, 0.14, 0.09, 0.10);
    finger.rotation.z = -0.08 + index * 0.01;
  }
  box(phone, skin, 0.346, -0.241, 0.059, 0.129, 0.11, 0.09).rotation.z = 0.31;
  box(phone, skin, -0.158, -0.72, -0.04, 0.496, 0.26, 0.13);
  const sheet = document.createElement('canvas');
  sheet.width = 500;
  sheet.height = 980;
  const ctx = sheet.getContext('2d');
  const texture = new THREE.CanvasTexture(sheet);
  texture.colorSpace = THREE.SRGBColorSpace;
  mesh(phone, new THREE.PlaneGeometry(0.605, 1.196),
    new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.5 }), 0, -0.026, 0.049);
  let current;
  let currentRevealSignature = '';
  return {
    phone,
    update(content, elapsed = 0) {
      const revealSignature = content.items.map(row =>
        typeof row === 'object' && elapsed < (row.revealAfter ?? 0) ? 'hidden' : 'visible').join(',');
      if (current === content && currentRevealSignature === revealSignature) return;
      current = content;
      currentRevealSignature = revealSignature;
      ctx.fillStyle = '#fffefa';
      ctx.clearRect(0, 0, 500, 980);
      ctx.beginPath();
      ctx.roundRect(0, 0, 500, 980, 42);
      ctx.fill();
      ctx.fillStyle = '#23252a';
      ctx.beginPath();
      ctx.roundRect(424, 19, 48, 12, 6);
      ctx.fill();
      ctx.font = '25px Arial';
      ctx.fillText('9:41', 26, 40);
      const statement = content.style === 'statement';
      ctx.fillStyle = statement ? '#6341a6' : '#ca624f';
      ctx.font = '20px Arial';
      ctx.fillText(statement ? '‹ Statement' : '‹ Lists', 24, 76);
      ctx.fillStyle = '#23252a';
      const wrap = (text, x, y, maxWidth, lineHeight, draw = true) => {
        let line = '';
        for (const word of text.split(/\s+/)) {
          const trial = line ? line + ' ' + word : word;
          if (line && ctx.measureText(trial).width > maxWidth) {
            if (draw) ctx.fillText(line, x, y);
            y += lineHeight;
            line = word;
          } else line = trial;
        }
        if (draw) ctx.fillText(line, x, y);
        return y + lineHeight;
      };
      ctx.font = statement ? 'bold 44px Arial' : 'bold 31px Arial';
      let y = wrap(content.title, 37, statement ? 152 : 125, 425, statement ? 51 : 40) + 39;
      for (const row of content.items) {
        const legacy = typeof row === 'string';
        const done = legacy || row.done;
        const text = legacy ? row : row.text;
        const visible = legacy || elapsed >= (row.revealAfter ?? 0);
        if (statement) {
          if (visible) {
            ctx.fillStyle = '#6341a6';
            ctx.beginPath();
            ctx.roundRect(49, y - 17, 12, 12, 3);
            ctx.fill();
          }
          ctx.fillStyle = '#252333';
          ctx.font = 'bold 31px Arial';
          y = wrap(text, 78, y, 380, 36, visible) + 48;
          ctx.fillStyle = '#ded9e4';
          ctx.fillRect(37, y - 55, 426, 1.5);
          continue;
        }
        const rowFont = legacy ? '26px Arial' : '21px Arial';
        ctx.font = rowFont;
        if (visible) {
          ctx.fillStyle = '#de6048';
          ctx.strokeStyle = '#b7b5b1';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(54, y - 8, legacy ? 13 : 10, 0, Math.PI * 2);
          if (done) {
            ctx.fill();
            ctx.fillStyle = '#fff';
            ctx.font = legacy ? 'bold 17px Arial' : 'bold 14px Arial';
            ctx.fillText('✓', legacy ? 47 : 48, y - 3);
          } else ctx.stroke();
          ctx.fillStyle = !legacy && done ? '#77737a' : '#34343a';
          ctx.font = rowFont;
        }
        if (!legacy && done) {
          if (visible) {
            ctx.fillText(text, 78, y, 375);
            ctx.fillRect(78, y - 6, Math.min(375, ctx.measureText(text).width), 1.3);
          }
          y += 46;
        } else y = wrap(text, legacy ? 82 : 78, y, 375, legacy ? 32 : 24, visible)
          + (legacy ? 26 : 22);
        // The pale separators preserve the breathing room and row structure
        // of the reference phone, including an unrevealed row's blank slot.
        ctx.fillStyle = '#e4e2df';
        ctx.fillRect(78, y - (legacy ? 27 : 26), 375, 1.2);
      }
      texture.needsUpdate = true;
    },
  };
}

function layoutKey(set, light) {
  return set + ':' + light;
}

export function createWorld(canvas, episode) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const previewAspect = Number.isFinite(episode.previewAspect) && episode.previewAspect > 0
    ? episode.previewAspect : null;
  const renderHeight = previewAspect ? 900 : 1920;
  const renderWidth = previewAspect ? Math.round(renderHeight * previewAspect) : 1080;
  renderer.setSize(renderWidth, renderHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(episode.set === 'cafe' ? 0x30315b : 0x141737);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, renderWidth / renderHeight, 0.1, 40);
  const layouts = new Map();
  // Natural acting and secondary physics are on by default; set
  // "naturalMotion": false in an episode to compare with the plain rig.
  const natural = episode.naturalMotion !== false;
  const defaultLights = {
    campfire: 'night', cafe: 'golden-hour', desk: 'night', podcast: 'night',
    office: 'night', gym: 'night', shop: 'day', car: 'night',
    ...Object.fromEntries([...QUICK_PLACE_SET_IDS].map(name =>
      [name, name === 'bedroom' || name === 'living-room' || name === 'restaurant' ? 'night' : 'day'])),
  };
  const lightFor = (set, beat = {}) => beat.light ?? episode.light ?? defaultLights[set] ?? 'base';
  const sceneVariants = new Map();
  for (const beat of episode.beats) {
    const name = beat.set ?? episode.set;
    const light = lightFor(name, beat);
    sceneVariants.set(layoutKey(name, light), { name, light });
  }
  const ambient = new THREE.HemisphereLight(0xcbd9e8, 0x63594f, 0.52);
  scene.add(ambient);
  const key = new THREE.DirectionalLight(0xffecd8, 2.25);
  key.position.set(-3.8, 5.0, 3.4);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -5;
  key.shadow.camera.right = 5;
  key.shadow.camera.top = 5;
  key.shadow.camera.bottom = -3;
  key.shadow.camera.near = 0.1;
  key.shadow.camera.far = 24;
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.024;
  key.shadow.radius = 3;
  key.target.position.set(0, 1.25, 0);
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0xb9c7dc, 0.22);
  fill.position.set(3, 2.4, 4);
  fill.target.position.set(0, 1.25, 0);
  scene.add(fill, fill.target);
  const rim = new THREE.DirectionalLight(0xa7b5d0, 0.08);
  rim.position.set(2, 4, -3);
  rim.target.position.set(0, 1.25, 0);
  scene.add(rim, rim.target);
  const lightProfiles = {
    day: {
      sky: 0xcbd9e8, ground: 0x63594f, ambient: 0.52,
      keyColor: 0xffecd8, key: 2.25, keyPosition: [-3.8, 5.0, 3.4],
      fillColor: 0xb9c7dc, fill: 0.22, fillPosition: [3, 2.4, 4],
      rimColor: 0xa7b5d0, rim: 0.08, rimPosition: [2, 4, -3], exposure: 1.0,
    },
    night: {
      sky: 0x7783a3, ground: 0x242232, ambient: 0.16,
      keyColor: 0x9badcf, key: 0.62, keyPosition: [-3.8, 4.3, -3.2],
      fillColor: 0x9aa0d0, fill: 0.16, fillPosition: [3, 1.8, 3.2],
      rimColor: 0x7484cb, rim: 0.20, rimPosition: [2, 3.5, -3], exposure: 1.02,
    },
    'desk:night:classic': {
      sky: 0x7184b0, ground: 0x241a24, ambient: 0.19,
      keyColor: 0x9db5e0, key: 0.48, keyPosition: [-3.5, 4.3, -3.2],
      fillColor: 0xb4a9bd, fill: 0.13, fillPosition: [3.0, 2.0, 3.3],
      rimColor: 0x6179ca, rim: 0.26, rimPosition: [2.4, 3.8, -3.2], exposure: 1.06,
    },
    'desk:night': {
      sky: 0xa3b1d0, ground: 0x514052, ambient: 0.34,
      keyColor: 0xffdec5, key: 1.58, keyPosition: [-2.8, 4.8, 5.2],
      fillColor: 0xe0e6ff, fill: 0.78, fillPosition: [3.3, 2.4, 4.8],
      rimColor: 0x8099e6, rim: 0.38, rimPosition: [2.4, 3.8, -3.2], exposure: 1.06,
    },
    'living-room:night': {
      sky: 0xa8b4ce, ground: 0x4d4050, ambient: 0.32,
      keyColor: 0xffdbb6, key: 1.65, keyPosition: [-3.0, 4.3, 4.5],
      fillColor: 0xc6d6ff, fill: 0.58, fillPosition: [3.4, 2.5, 4.0],
      rimColor: 0x849de6, rim: 0.36, rimPosition: [2.0, 3.7, -3.0], exposure: 1.08,
    },
    'campfire:night': {
      sky: 0x66759b, ground: 0x201724, ambient: 0.08,
      keyColor: 0x8292bd, key: 0.24, keyPosition: [-3.5, 4.4, -3.2],
      fillColor: 0x6879b8, fill: 0.10, fillPosition: [2.7, 2.2, -2.5],
      rimColor: 0x596ba8, rim: 0.12, rimPosition: [2.3, 3.8, -3.5], exposure: 1.12,
    },
    'campfire:dusk': {
      sky: 0xe1a17c, ground: 0x49302d, ambient: 0.30,
      keyColor: 0xffbd88, key: 1.05, keyPosition: [-4.2, 3.2, -2.4],
      fillColor: 0xe8a67e, fill: 0.18, fillPosition: [3, 2.5, 2.0],
      rimColor: 0xe28b67, rim: 0.12, rimPosition: [2, 3.5, -3], exposure: 1.0,
    },
    'cafe:golden-hour': {
      sky: 0xffdab0, ground: 0x554437, ambient: 0.34,
      keyColor: 0xffc994, key: 1.85, keyPosition: [-4.2, 4.6, 2.1],
      fillColor: 0xe7c7a5, fill: 0.18, fillPosition: [3.2, 2.0, 2.8],
      rimColor: 0xffc38f, rim: 0.12, rimPosition: [2.3, 4, -3], exposure: 1.0,
    },
    // Cold, nearly black 3 AM look: faint moonlight from behind the car, with
    // the dashboard glow and headlights as the only real sources.
    'car:night': {
      sky: 0x3a4568, ground: 0x08090e, ambient: 0.24,
      keyColor: 0x8d9fd4, key: 0.34, keyPosition: [-3.2, 6.0, -4.5],
      fillColor: 0x93a6dc, fill: 0.62, fillPosition: [-1.2, 3.4, 6.0],
      rimColor: 0x6a80c8, rim: 0.40, rimPosition: [2.4, 4.0, -4.0], exposure: 1.22,
    },
    'podcast:night': {
      sky: 0x77709a, ground: 0x221b2b, ambient: 0.13,
      keyColor: 0xb59ad8, key: 0.40, keyPosition: [-3.5, 4.2, -2.8],
      fillColor: 0x8595d0, fill: 0.12, fillPosition: [3, 2, 3],
      rimColor: 0x8178ca, rim: 0.23, rimPosition: [2, 3.8, -3], exposure: 1.04,
    },
  };
  const applyLightingProfile = (set, light) => {
    const useClassicDesk = set === 'desk' && light === 'night' && episode.deskNightLighting === 'classic';
    const profile = lightProfiles[useClassicDesk ? 'desk:night:classic' : `${set}:${light}`]
      ?? lightProfiles[light === 'day' || light === 'golden-hour' || light === 'dusk' ? 'day' : 'night'];
    ambient.color.setHex(profile.sky);
    ambient.groundColor.setHex(profile.ground);
    ambient.intensity = profile.ambient;
    key.color.setHex(profile.keyColor);
    key.intensity = profile.key;
    key.position.set(...profile.keyPosition);
    key.target.position.set(0, 1.25, 0);
    fill.color.setHex(profile.fillColor);
    fill.intensity = profile.fill;
    if (set === 'desk' && light === 'night' && Number.isFinite(episode.deskNightFill)) {
      fill.intensity = THREE.MathUtils.clamp(episode.deskNightFill, 0, 2);
    }
    fill.position.set(...profile.fillPosition);
    fill.target.position.set(0, 1.25, 0);
    rim.color.setHex(profile.rimColor);
    rim.intensity = profile.rim;
    rim.position.set(...profile.rimPosition);
    rim.target.position.set(0, 1.25, 0);
    renderer.toneMappingExposure = profile.exposure;
  };
  for (const [keyName, { name, light }] of sceneVariants) {
    const layout = group(scene, 0, 0, 0);
    if (name === 'campfire') {
      layouts.set(keyName, { layout, ...campfireSet(layout, episode.seed, light) });
      continue;
    }
    if (name === 'car') {
      layouts.set(keyName, { layout, ...carSet(layout, episode.seed) });
      continue;
    }
    if (name === 'podcast') {
      podcastSet(layout, light);
      layouts.set(keyName, { layout });
      continue;
    }
    if (name === 'office') {
      officeSet(layout, episode.title, light, episode.seed);
      layouts.set(keyName, { layout });
      continue;
    }
    if (name === 'gym') {
      gymSet(layout, light);
      layouts.set(keyName, { layout });
      continue;
    }
    if (name === 'shop') {
      shopSet(layout, light);
      layouts.set(keyName, { layout });
      continue;
    }
    if (name === 'cafe') {
      cafeInterior(layout, light);
      layouts.set(keyName, { layout });
      continue;
    }
    if (QUICK_PLACE_SET_IDS.has(name)) {
      quickPlaceSet(layout, name, light, episode.classroomLesson === true);
      layouts.set(keyName, { layout });
      continue;
    }
    const mood = light;
    skyline(layout, rng(episode.seed), false, episode.skyline === 'reference', mood);
    const monitorCard = episode.beats.find(beat => beat.phone)?.phone ?? null;
    const monitor = desk(layout, false, episode.title, mood, monitorCard);
    layouts.set(keyName, { layout, monitor });
  }
  for (const { layout } of layouts.values()) {
    layout.traverse(object => {
      if (!object.isMesh) return;
      const finishes = [object.material].flat();
      if (!finishes.some(finish => finish?.isMeshStandardMaterial)) return;
      object.castShadow = !object.userData.noCastShadow;
      object.receiveShadow = true;
    });
  }
  const actors = {};
  for (const [id, spec] of Object.entries(episode.cast)) {
    // Off-screen voices (rig "voice") speak lines but have no body.
    if (spec.rig === 'voice') continue;
    actors[id] = spec.rig === 'human'
      ? human(group(scene, 0.21, 0.055, 0), spec)
      : mascot(group(scene, -0.32, 0.897, 1.10), spec);
    if (spec.rig === 'mascot') actors[id].parent.scale.setScalar(0.85);
    actors[id].parent.traverse(object => {
      if (object.isMesh) {
        object.castShadow = true;
        object.receiveShadow = true;
      }
    });
    const actor = actors[id];
    if (spec.rig === 'mascot' && episode.classroomLesson === true
        && [...sceneVariants.values()].some(variant => variant.name === 'classroom')) {
      actor.teachingPointer = group(actor.arms[0], -MASCOT_ARM_BLOCK_OFFSET_X, 0, 0);
      const grip = material(0x66412b);
      const shaft = material(0xd8a96c);
      box(actor.teachingPointer, grip, 0, 0.065, 0, 0.051, 0.22, 0.051);
      box(actor.teachingPointer, shaft, 0, 0.65, 0, 0.032, 1.10, 0.032);
    }
    if (actor.holding === 'box') {
      // In Campfire the skewer occupies a hand, so place the same box on the
      // ground beside the seat. Other sets keep the original two-hand grip.
      actor.stagedBox = actor.heldProp.clone();
      actor.stagedBox.scale.set(1.12 * actor.head.scale.x, 1.12 * actor.head.scale.y,
        1.12 * actor.head.scale.z);
      const halfWidthChange = (0.52 * actor.stagedBox.scale.x - 0.5824) / 2;
      actor.stagedBox.position.set(1.10 + halfWidthChange, 0.12 * actor.stagedBox.scale.y, 1.18);
      scene.add(actor.stagedBox);
    }
    if ([...layouts.values()].some(entry => entry.flames)) {
      // Keep each skewer hand-anchored, but aim its tip at its own point above
      // the fire. This keeps larger mascots from sending the rod past the fire
      // and across the other character.
      const humanRig = spec.rig === 'human';
      const shaftLength = humanRig ? 0.41 : 0.86;
      const axisSign = humanRig ? 1 : -1;
      actor.roastingStick = group(actor.parent, 0, 0, 0);
      actor.roastingHand = humanRig ? actor.elbows[1] : actor.arms[0];
      actor.roastingHandPoint = humanRig
        ? new THREE.Vector3(0.09, -0.32, 0.28)
        // Keep the grip centered in the normal Campfire side-hand block so it
        // cannot drift onto the front face near the mouth.
        : new THREE.Vector3(...CAMPFIRE_MASCOT_GRIP_LOCAL);
      actor.roastingTarget = new THREE.Vector3(humanRig ? -0.20 : 0.20, 1.18, 0.80);
      actor.roastingTargetLocal = new THREE.Vector3();
      actor.roastingDirection = new THREE.Vector3();
      actor.roastingPivotWorld = new THREE.Vector3();
      actor.roastingYawAxis = new THREE.Vector3(0, 1, 0);
      actor.roastingAxis = new THREE.Vector3(axisSign, 0, 0);
      actor.roastingShaftLength = shaftLength;
      actor.roastingShaft = box(actor.roastingStick, material(0x633827), axisSign * shaftLength / 2,
        0, 0, shaftLength, 0.024, 0.024);
      actor.roastingMarshmallow = box(actor.roastingStick, material(0xffede2), axisSign * 0.46,
        0, 0, 0.12, 0.12, 0.12);
    }
    if (spec.rig === 'mascot' && actors[id].holding === 'cup') {
      actors[id].cup = actors[id].heldProp;
      actors[id].persistentCup = true;
    } else if (episode.beats.some(beat => beat.action === 'sip' && (beat.actor ?? beat.speaker) === id)) {
      const cupParent = actor.elbows?.[1] ?? actor.arms[1];
      actor.cup = actor.elbows
        ? group(cupParent, 0, -0.22, 0.62)
        : group(cupParent, 0.06, 0.03, 0.17);
      mesh(actor.cup, new THREE.CylinderGeometry(0.07, 0.062, 0.16, 8),
        material(0xe6d1b9), 0, 0, 0);
      mesh(actor.cup, new THREE.CylinderGeometry(0.058, 0.058, 0.012, 8),
        material(0x593d2c), 0, 0.074, 0);
      const mugHandle = mesh(actor.cup, new THREE.TorusGeometry(0.046, 0.011, 4, 6),
        material(0xd5bea2), 0.073, -0.005, 0.012);
      mugHandle.rotation.z = Math.PI / 2;
    }
  }
  const prop = phoneProp(scene);
  // Car dashboard clock: each beat either sets a time, flips from one time to
  // another at an offset, or keeps the previous beat's time.
  const carClockEntries = new Map();
  {
    let current = typeof episode.clock === 'string' ? episode.clock : '3:07';
    for (const entry of episode.beats) {
      const clock = entry.clock;
      if (typeof clock === 'string') {
        carClockEntries.set(entry.start, { from: clock, to: clock, at: 0 });
        current = clock;
      } else if (clock && typeof clock === 'object') {
        carClockEntries.set(entry.start, { from: clock.from, to: clock.to, at: clock.at ?? 0 });
        current = clock.to;
      } else {
        carClockEntries.set(entry.start, { from: current, to: current, at: 0 });
      }
    }
  }
  const castIds = Object.keys(actors);
  const carFog = new THREE.Fog(0x070a15, 8, 44);
  function draw(t, beat) {
    const set = beat.set ?? episode.set;
    const classroomLesson = set === 'classroom' && episode.classroomLesson === true;
    const light = lightFor(set, beat);
    const activeLayoutKey = layoutKey(set, light);
    const libraryPairPreview = beat.previewFraming === 'library-pair' && set === 'desk';
    for (const [name, entry] of layouts) {
      entry.layout.visible = name === activeLayoutKey;
      if (entry.monitor) entry.monitor.visible = !(name === activeLayoutKey && libraryPairPreview);
    }
    const cafe = set === 'cafe';
    const sky = episode.skyline === 'reference' ? 0x0e1436 : 0x141737;
    renderer.setClearColor(set === 'podcast' ? 0x171321 : cafe ? 0x30315b : sky);
    const activeLayout = layouts.get(activeLayoutKey);
    const { flames, firelight, embers } = activeLayout;
    const carLayout = activeLayout.car ? activeLayout : null;
    scene.fog = carLayout ? carFog : null;
    if (carLayout) renderer.setClearColor(0x070a15);
    if (QUICK_PLACE_SET_IDS.has(set)) {
      const day = light === 'day';
      renderer.setClearColor(day ? 0xb7c9d2 : 0x11131e);
    } else if (set === 'office') {
      const day = light === 'day';
      renderer.setClearColor(day ? 0xbac8d6 : 0x0b0e1a);
    } else if (set === 'gym') {
      const day = light === 'day';
      renderer.setClearColor(day ? 0x343747 : 0x0d0e15);
    } else if (set === 'shop') {
      const day = light === 'day';
      renderer.setClearColor(day ? 0xd9cab8 : 0x17100d);
    } else if (set === 'cafe') {
      const day = light === 'day';
      const golden = light === 'golden-hour';
      renderer.setClearColor(day ? 0xaec8d8 : golden ? 0x594254 : 0x111421);
    } else if (set === 'desk') {
      const day = light === 'day';
      renderer.setClearColor(day ? 0xaec6d7 : 0x111a40);
    } else if (set === 'podcast') {
      const day = light === 'day';
      renderer.setClearColor(day ? 0x696371 : 0x171321);
    }
    applyLightingProfile(set, light);
    if (natural) {
      const entry = layouts.get(activeLayoutKey);
      if (!entry.hangers) {
        entry.hangers = [];
        entry.layout.traverse(object => {
          if (object.userData.swing || object.userData.sway) entry.hangers.push(object);
        });
      }
      for (const pivot of entry.hangers) {
        if (pivot.userData.swing) {
          const { length, amplitude, seed } = pivot.userData.swing;
          const angles = pendulumAngles(t, length, amplitude, seed);
          pivot.rotation.set(angles.x, 0, angles.z);
        } else {
          const { amplitude, seed } = pivot.userData.sway;
          pivot.rotation.set(0.4 * amplitude * smoothNoise(t * 0.5, seed + 9),
            0, amplitude * smoothNoise(t * 0.7, seed));
        }
      }
    }
    if (classroomLesson && light === 'day') {
      ambient.intensity = 1.05;
      key.intensity = 1.6;
      fill.intensity = 0.48;
    }
    if (flames) {
      const dusk = light === 'dusk';
      renderer.setClearColor(dusk ? 0xb4442c : 0x080912);
      flames.forEach((flame, i) => {
        flame.scale.y = 0.90 + 0.16 * Math.sin(t * (8 + i) + i);
        flame.rotation.z = 0.13 * Math.sin(t * 7 + i);
      });
      firelight.intensity = (dusk ? 8.7 : 11) + 1.2 * Math.sin(t * 9) + 0.7 * Math.cos(t * 15);
      for (const { ember, phase, drift } of embers) {
        const rise = (phase + t * 0.42) % 1;
        ember.position.set(drift * (0.22 + rise * 0.75), 0.37 + rise * 1.75, 0.83);
        ember.scale.setScalar(1 - 0.75 * rise);
      }
    }
    const time = t - beat.start;
    const cuts = beat.cuts ?? [];
    const cutIndex = cuts.findLastIndex(cut => cut.at <= time);
    const cut = cuts[cutIndex];
    const cameraStyle = cut?.camera ?? beat.camera;
    const shotName = cut?.shot ?? beat.shot;
    const stagePositions = new Map();
    for (const [id, actor] of Object.entries(actors)) {
      const spec = episode.cast[id];
      if (spec.rig === 'mascot') {
        actor.parent.scale.setScalar(flames ? 1.12 : 0.85);
        // Center the mascot's four feet over the Campfire log. Other sets keep
        // the original forward offset used by the desk and floor silhouettes.
        for (const foot of actor.footMeshes ?? []) foot.position.z = set === 'campfire' ? 0 : 0.12;
      }
      const position = carLayout
        ? new THREE.Vector3(CAR_SEAT_X[spec.seat] ?? CAR_SEAT_X.driver, 0.025, 0)
        : stagePosition(set, spec.rig);
      if (classroomLesson) {
        if (spec.rig === 'human') position.set(0.94, 0.025, 0.35);
        else position.set(-0.90, 0.96, 0.05);
      }
      if (beat.previewFraming === 'library-pair' && set === 'desk') {
        // Voxel Video Generation's Library canvas shows the human on the left and the mascot
        // on the right. Keep that paired composition local without shifting
        // the calibrated Desk positions used in generated reels.
        position.x = spec.rig === 'human' ? -1.10 : 1.10;
      }
      actor.parent.position.copy(position);
      stagePositions.set(id, position);
    }
    let otsSpeakerId;
    let otsListenerId;
    let otsListenerYaw = 0;
    if (cameraStyle === 'ots') {
      otsSpeakerId = actors[beat.speaker]
        ? beat.speaker
        : Object.keys(actors).find(id => episode.cast[id].rig === shotName);
      otsListenerId = Object.keys(actors).find(id => id !== otsSpeakerId);
      if (otsSpeakerId && otsListenerId) {
        const speakerPosition = stagePositions.get(otsSpeakerId);
        const listenerPosition = stagePositions.get(otsListenerId);
        const towardSpeakerX = speakerPosition.x - listenerPosition.x;
        const towardSpeakerZ = speakerPosition.z - listenerPosition.z;
        otsListenerYaw = Math.atan2(towardSpeakerX, towardSpeakerZ);
        actors[otsListenerId].parent.rotation.y = otsListenerYaw;
        actors[otsListenerId].head.rotation.y = 0;
        actors[otsListenerId].parent.updateMatrixWorld(true);
      }
    }
    const campfireOtsMascotListener = set === 'campfire'
      && cameraStyle === 'ots'
      && episode.cast[otsListenerId]?.rig === 'mascot';
    const campfireOtsMascotSpeaker = set === 'campfire'
      && cameraStyle === 'ots'
      && episode.cast[otsSpeakerId]?.rig === 'mascot';
    const roomCameras = classroomLesson ? classroomLessonCameras : set === 'desk' ? deskCameras
      : set === 'office' ? officeCameras
      : set === 'living-room' ? livingRoomCameras
      : set === 'cafe' ? cafeCameras
        : set === 'gym' || set === 'shop' || QUICK_PLACE_SET_IDS.has(set) ? floorSetCameras : undefined;
    const shot = (carLayout && (carCameras[shotName] ?? carCameras.two))
      || (flames && campfireCameras[shotName]) || roomCameras?.[shotName] || cameras[shotName];
    const mascotSpec = Object.values(episode.cast).find(spec => spec.rig === 'mascot');
    const mascotRig = Object.values(actors).find(actor => !actor.elbows);
    const mascotHeadroom = shotName === 'mascot'
      ? Math.max(0, mascotRig.head.scale.y - 1) + (mascotSpec.accessory === 'bulb' ? 0.23 : 0)
        + (beat.action === 'hop' || beat.action === 'celebrate' ? 0.24 : 0)
      : 0;
    const mascotSideRoom = shotName === 'mascot' ? Math.max(0, mascotRig.head.scale.x - 1) : 0;
    const humanSpec = Object.values(episode.cast).find(spec => spec.rig === 'human');
    const humanActionHeadroom = shotName === 'human'
      && (beat.action === 'hop' || beat.action === 'celebrate') ? 0.08 : 0;
    const humanHeadroom = shotName === 'human'
      ? 0.22 + (humanSpec.hairStyle && humanSpec.hairStyle !== 'crop' ? 0.14 : 0) + humanActionHeadroom
      : 0;
    const shotStart = cut?.at ?? 0;
    const shotEnd = cuts[cutIndex + 1]?.at ?? beat.end - beat.start;
    const elapsed = Math.max(0, time - shotStart);
    const progress = THREE.MathUtils.clamp(elapsed / (shotEnd - shotStart), 0, 1);
    const pushDuration = cut?.pushDuration ?? beat.pushDuration;
    const pushProgress = pushDuration
      ? THREE.MathUtils.smoothstep(elapsed, 0, pushDuration) : progress;
    const push = (cut?.push ?? (beat.push || (cameraStyle === 'push' ? 0.45 : 0))) * pushProgress;
    const track = cameraStyle === 'track' ? (progress - 0.5) * 0.85 : 0;
    const whip = cameraStyle === 'whip' ? 1 - THREE.MathUtils.smoothstep(elapsed, 0, 0.32) : 0;
    const elevation = cameraStyle === 'high' ? 0.85 : cameraStyle === 'low' ? -0.55 : 0;
    const crash = cameraStyle === 'crash' ? 9 * THREE.MathUtils.smoothstep(elapsed, 0, 0.23) : 0;
    camera.position.set(shot.at[0] + track, shot.at[1] + elevation, shot.at[2] - push);
    const cameraTarget = new THREE.Vector3(
      shot.look[0] + whip,
      shot.look[1] + 0.95 * mascotHeadroom,
      shot.look[2],
    );
    if (cameraStyle === 'top') {
      const stageMembers = [...stagePositions.values()];
      const topCenter = stageMembers.reduce((center, position) => center.add(position), new THREE.Vector3())
        .multiplyScalar(1 / Math.max(1, stageMembers.length));
      cameraTarget.set(topCenter.x, Math.max(0.25, topCenter.y + 0.2), topCenter.z);
      camera.position.set(topCenter.x, cameraTarget.y + 8.0, topCenter.z);
      camera.up.set(0, 0, -1);
      camera.fov = 60;
    } else {
      camera.up.set(0, 1, 0);
    }
    if (cameraStyle === 'ots') {
      if (otsSpeakerId && otsListenerId) {
        const speakerHead = actors[otsSpeakerId].head.getWorldPosition(new THREE.Vector3());
        const listenerHead = actors[otsListenerId].head.getWorldPosition(new THREE.Vector3());
        const speakerPosition = stagePositions.get(otsSpeakerId);
        const listenerPosition = stagePositions.get(otsListenerId);
        const towardSpeakerX = speakerPosition.x - listenerPosition.x;
        const towardSpeakerZ = speakerPosition.z - listenerPosition.z;
        const stageDistance = Math.max(0.1, Math.hypot(towardSpeakerX, towardSpeakerZ));
        const directionX = towardSpeakerX / stageDistance;
        const directionZ = towardSpeakerZ / stageDistance;
        // Keep the listener as a readable foreground shoulder rather than a
        // full-frame wall. The characters stand close together in these sets,
        // so the camera needs more room than the raw subject spacing suggests.
        const cameraDistance = Math.max(3.8, stageDistance * 2.25);
        // At the Desk the mascot stands in front of the human. Move farther
        // around the listener for the reverse angle so the human does not
        // obscure the much smaller speaking character.
        const deskMascotSpeaker = set === 'desk' && episode.cast[otsSpeakerId].rig === 'mascot';
        const hasFrontProp = ['sign', 'cup', 'phone', 'megaphone', 'box', 'laptop'].includes(mascotSpec.holding);
        const adaptiveSideOffset = 5 + 2.8 * Math.max(0, mascotRig.head.scale.x - 1) + (hasFrontProp ? 1.2 : 0);
        // View hand-held props from the opposite side of the listener so the
        // foreground human does not cover the prop-carrying arm.
        const sideOffset = deskMascotSpeaker
          ? (hasFrontProp ? -adaptiveSideOffset : adaptiveSideOffset)
          : Math.min(2.8, Math.max(2.4, stageDistance * 0.95));
        const sideX = directionZ;
        const sideZ = -directionX;
        camera.position.set(
          listenerHead.x - directionX * cameraDistance + sideX * sideOffset,
          listenerHead.y + 0.48 + (speakerHead.y >= listenerHead.y ? 0.02 : -0.08),
          listenerHead.z - directionZ * cameraDistance + sideZ * sideOffset,
        );
        const roomCameraMinZ = {
          cafe: -1.55,
          desk: -1.55,
          office: -1.55,
          podcast: -1.55,
          shop: -0.45,
          ...Object.fromEntries([...QUICK_PLACE_SET_IDS].map(name => [name, -1.55])),
        }[set];
        if (roomCameraMinZ !== undefined && camera.position.z < roomCameraMinZ) {
          // Keep the camera in front of the room's rear wall without dragging
          // it right up beside the listener; use the open side of the room to
          // preserve the intended camera distance after the wall constraint.
          const intendedRadius = Math.hypot(
            camera.position.x - listenerHead.x,
            camera.position.z - listenerHead.z,
          );
          camera.position.z = roomCameraMinZ;
          const zOffset = camera.position.z - listenerHead.z;
          const remainingX = Math.sqrt(Math.max(0, intendedRadius ** 2 - zOffset ** 2));
          const sideSign = Math.sign(camera.position.x - listenerHead.x) || Math.sign(-directionX) || 1;
          camera.position.x = listenerHead.x + sideSign * remainingX;
        }
        const viewDirection = speakerHead.clone().sub(camera.position).normalize();
        const screenRight = new THREE.Vector3(0, 1, 0).cross(viewDirection).normalize();
        cameraTarget.copy(speakerHead).addScaledVector(screenRight, 0.45);
        cameraTarget.y -= 0.14;
        const sizeFactor = Math.min(1, Math.max(0.72, mascotRig.head.scale.x));
        const distanceFactor = Math.hypot(cameraDistance, 5) / Math.hypot(cameraDistance, sideOffset);
        camera.fov = deskMascotSpeaker
          ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(26)) * distanceFactor * sizeFactor))
          : 72;
        if (campfireOtsMascotListener) {
          // The usual OTS root turn would rotate Claude's skewer arm toward
          // the cube face and pull its fixed fire target through the shell.
          // Keep his normal fire-side facing and place the camera on that side
          // so the human speaker and the skewer hand stay readable together.
          camera.position.set(listenerHead.x - 0.15, listenerHead.y + 0.50, listenerHead.z + 4.0);
          cameraTarget.copy(speakerHead).lerp(listenerHead, 0.55);
          camera.fov = 99;
        } else if (campfireOtsMascotSpeaker) {
          // Keep the host as a near-side listener while viewing Claude from
          // the front so his standard fire-side hand and straight skewer stay
          // outside the cube silhouette during the reverse OTS.
          camera.position.set(speakerHead.x - 0.15, listenerHead.y + 0.50, listenerHead.z + 4.0);
          cameraTarget.copy(speakerHead).lerp(listenerHead, 0.55);
          camera.fov = 99;
        }
      } else {
        camera.position.z -= 0.48;
        camera.fov = shot.fov - crash;
      }
    } else {
      if (humanHeadroom) cameraTarget.y += 0.14;
      camera.fov = shot.fov + Math.max(13 * mascotHeadroom, 19 * mascotSideRoom, 15 * humanHeadroom) - crash;
      if (set === 'desk' && shotName === 'human') {
        // Match the source Desk close-up without letting tall hair collide with
        // the caption area. Keep some hair and action headroom in the crop.
        cameraTarget.y -= 0.18;
        camera.fov = shot.fov + 15 * (0.145 + humanActionHeadroom) - crash;
      }
    }
    if (set === 'campfire' && ['two', 'wide'].includes(shotName) && cameraStyle !== 'ots'
        && beat.action === 'sip' && episode.cast[beat.actor ?? beat.speaker].rig === 'human') {
      // The free hand is on the outside edge of the fire-side staging.
      camera.fov += 10;
      cameraTarget.x -= 0.25;
    }
    if (set === 'campfire' && beat.boxPlacement === 'ground' && cameraStyle !== 'ots') {
      if (shotName === 'two') {
        camera.fov += 9;
        cameraTarget.x += 0.12;
      } else if (shotName === 'mascot') {
        camera.fov += 30;
        cameraTarget.y -= 0.27;
        cameraTarget.x += 0.08;
      }
    }
    if (set === 'campfire' && shotName === 'mascot' && mascotRig.head.scale.x < 1 && cameraStyle !== 'ots') {
      // A smaller mascot sits farther from the marshmallow target, so include
      // the full hand-held skewer at the left edge of the portrait frame.
      camera.fov += 4;
      cameraTarget.x -= 0.25;
    }
    if (set === 'campfire' && shotName === 'mascot' && beat.boxPlacement !== 'ground' && cameraStyle !== 'ots') {
      camera.fov += 27;
      cameraTarget.x -= 0.18;
      cameraTarget.y -= 0.12;
    }
    if (beat.previewFraming === 'set-preview') {
      // Keep the cast readable while preserving a safety margin around edge
      // props in the landscape Sets cards. The reel framing remains unchanged.
      camera.fov *= set === 'campfire' ? 0.90 : 0.95;
    }
    camera.updateProjectionMatrix();
    camera.lookAt(cameraTarget);
    camera.rotateZ((shot.roll ?? 0) + (cameraStyle === 'dutch' ? 0.14 : 0));
    if (carLayout) {
      // Road vibration: a small, deterministic shake keeps the car moving.
      camera.position.y += 0.006 * Math.sin(t * 23.0) + 0.004 * Math.sin(t * 37.0 + 1.3);
      camera.rotateZ(0.0025 * Math.sin(t * 5.1));
      camera.updateMatrixWorld(true);
      for (const { object, z } of carLayout.scenery) {
        const span = CAR_SCENERY_FAR - CAR_SCENERY_NEAR;
        const offset = (((z - CAR_SCENERY_NEAR - CAR_SPEED * t) % span) + span) % span;
        object.position.z = CAR_SCENERY_NEAR + offset;
      }
      const signCue = beat.sign;
      if (signCue) {
        carLayout.setSign(signCue.text ?? 'MILE 9');
        carLayout.sign.position.z = 30 - CAR_SPEED * (time - (signCue.at ?? 0));
        carLayout.sign.visible = carLayout.sign.position.z > -12 && carLayout.sign.position.z < 46;
      } else {
        carLayout.sign.visible = false;
      }
      carLayout.setClock(carClockAt(carClockEntries, beat.start, time,
        typeof episode.clock === 'string' ? episode.clock : '3:07'));
    }
    const talking = beat.speaker && time >= 0 && time < beat.speech;
    for (const [id, actor] of Object.entries(actors)) {
      const isHuman = episode.cast[id].rig === 'human';
      const fullBodyRoom = set === 'gym' || set === 'shop' || QUICK_PLACE_SET_IDS.has(set);
      const seated = set === 'campfire' || set === 'living-room' || set === 'car';
      if (actor.lowerBody) actor.lowerBody.visible = fullBodyRoom || set === 'campfire' || set === 'car';
      if (actor.standingBody) actor.standingBody.visible = fullBodyRoom && !seated;
      if (actor.seatedBody) actor.seatedBody.visible = seated;
      if (actor.roastingStick) actor.roastingStick.visible = set === 'campfire';
      if (actor.teachingPointer) actor.teachingPointer.visible = classroomLesson;
      if (actor.stagedBox) {
        const boxOnGround = set === 'campfire' && beat.boxPlacement === 'ground';
        actor.stagedBox.visible = boxOnGround;
        actor.heldProp.visible = !boxOnGround;
        actor.boxGrips.visible = !boxOnGround;
      }
      const singleSubjectRig = cameraStyle !== 'ots' && ['human', 'mascot'].includes(shotName)
        ? shotName : null;
      const supportsAction = id === (beat.actor ?? beat.speaker);
      // The source Desk close-ups keep the listener as a cropped foreground edge.
      const keepDeskListenerAtFrameEdge = set === 'desk'
        && singleSubjectRig && episode.cast[id].rig !== singleSubjectRig;
      actor.parent.visible = carLayout ? shotName !== 'black'
        : shotName === 'phone' ? episode.cast[id].rig === 'mascot'
        : !singleSubjectRig || episode.cast[id].rig === singleSubjectRig || id === beat.speaker
          || supportsAction || keepDeskListenerAtFrameEdge;
      const active = talking && id === beat.speaker;
      const spec = episode.cast[id];
      const isOtsListener = cameraStyle === 'ots' && id === otsListenerId;
      const campfireOtsGripListener = campfireOtsMascotListener && id === otsListenerId;
      const sample = Math.min(beat.energy.length - 1, Math.floor(time * 30));
      // Lip sync reads the raw per-frame energy; the head and body read a
      // smoothed copy so they move with the speech without jittering.
      const mouthEnergy = active ? (beat.energy[sample] ?? 0) : 0;
      const energy = active
        ? (natural ? smoothSamples(beat.energy, 30, time, 0.09, beat.speech) : mouthEnergy) : 0;
      const actionActor = beat.actor ?? beat.speaker;
      const actionProgress = (time - (beat.actionAt ?? 0)) / (beat.actionDuration ?? 0.95);
      const gesture = actionActor === id && actionProgress > 0 && actionProgress < 1
        ? Math.sin(Math.PI * actionProgress) ** 2
        : 0;
      const humanRig = spec.rig === 'human';
      const spinning = beat.action === 'spin' && actionActor === id && gesture > 0;
      const mascotSipLean = episode.cast[id].rig === 'mascot' && beat.action === 'sip'
        && actionActor === id ? gesture : 0;
      const spinYaw = spinning
        ? 2 * Math.PI * THREE.MathUtils.smoothstep(actionProgress, 0, 1)
        : 0;
      // Keep gestures on unoccupied hands. Campfire rigs can have a skewer in
      // one hand and a cup in the other; moving either hand would drag a prop
      // through the body or out of the portrait frame.
      const propArmIndex = actor.heldProp
        ? actor.arms.findIndex(arm => actor.heldProp.parent === arm)
        : -1;
      const lockedArmIndices = new Set();
      if (actor.roastingStick?.visible) lockedArmIndices.add(actor.elbows ? 1 : 0);
      if (actor.teachingPointer?.visible) lockedArmIndices.add(0);
      if (propArmIndex >= 0) lockedArmIndices.add(propArmIndex);
      if (actor.holding === 'box' && !(set === 'campfire' && beat.boxPlacement === 'ground')) {
        lockedArmIndices.add(0);
        lockedArmIndices.add(1);
      }
      const freeArmIndices = [0, 1].filter(index => !lockedArmIndices.has(index));
      const freeGestureArmIndex = freeArmIndices.includes(1) ? 1 : (freeArmIndices[0] ?? -1);
      const heldCupArmIndex = actor.holding === 'cup' ? propArmIndex : -1;
      const actionArmIndex = beat.action === 'sip' && heldCupArmIndex >= 0
        ? heldCupArmIndex : freeGestureArmIndex;
      const actionArm = actionArmIndex >= 0 ? actor.arms[actionArmIndex] : null;
      if (beat.action === 'sip' && actionActor === id && actor.cup && !actor.persistentCup && actionArm) {
        // A cup must follow the free hand, including the human's left hand
        // when the right hand is occupied by a Campfire skewer.
        const cupParent = actor.elbows?.[actionArmIndex] ?? actionArm;
        if (actor.cup.parent !== cupParent) cupParent.add(actor.cup);
        if (actor.elbows) actor.cup.position.set(0, -0.22, 0.62);
        else actor.cup.position.set(actionArmIndex === 0 ? -0.06 : 0.06, 0.03, 0.17);
      }
      const raiseHold = beat.action === 'raise' && actionActor === id
        && actionProgress > 0 && actionProgress < 1
        ? THREE.MathUtils.smoothstep(actionProgress, 0, 0.26)
          * (1 - THREE.MathUtils.smoothstep(actionProgress, 0.82, 1))
        : 0;
      const nodActive = beat.action === 'nod' && actionActor === id && actionProgress > 0 && actionProgress < 1;
      const singleNod = episode.singleNods === true;
      const nodEnvelope = singleNod
        ? Math.sin(Math.PI * actionProgress) ** 2
        : THREE.MathUtils.smoothstep(actionProgress, 0, 0.16)
          * (1 - THREE.MathUtils.smoothstep(actionProgress, 0.90, 1));
      const nodHold = nodActive ? nodEnvelope : 0;
      const nodPulse = singleNod ? nodHold : nodHold * Math.abs(Math.sin(2 * Math.PI * actionProgress));
      const nod = singleNod ? 0.34 * nodPulse : 0.12 * nodHold + 0.46 * nodPulse;
      if (actor.cup && !actor.persistentCup) {
        actor.cup.visible = beat.action === 'sip' && actionActor === id;
      }
      if (actor.cup && spec.rig === 'mascot') {
        actor.cup.rotation.set(0, 0, 0);
        if (actor.persistentCup) actor.cup.position.set(0.18, 0, 0.10);
      }
      if (beat.action === 'hop') actor.parent.position.y += 0.32 * gesture;
      if (beat.action === 'celebrate') actor.parent.position.y += 0.24 * gesture;
      if (beat.action === 'slump'
          && !((set === 'campfire' || classroomLesson) && !humanRig && actor.bodyPivot)) {
        actor.parent.position.y -= 0.17 * gesture;
      }
      if (beat.action === 'lean') actor.parent.position.z += 0.21 * gesture;
      const spinOnBodyPivot = spinning && (humanRig || (set === 'campfire' && actor.bodyPivot));
      actor.parent.rotation.y = spinOnBodyPivot ? 0
        : spinning ? spinYaw : isOtsListener && !campfireOtsGripListener ? otsListenerYaw : 0;
      // In the car the driver mostly watches the road and the passenger turns
      // toward the driver; both glance at whoever is talking.
      const carSpeakerSeat = episode.cast[beat.speaker]?.seat;
      const carYaw = spec.seat === 'driver'
        ? (carSpeakerSeat === 'passenger' && talking ? -0.24 : -0.07)
        : (carSpeakerSeat === 'driver' && talking ? 0.40 : 0.26);
      const baseFacingYaw = carLayout ? carYaw
        : campfireOtsGripListener ? CAMPFIRE_MASCOT_YAW : isOtsListener ? 0
        : (spec.rig === 'human' ? shot.gaze : (shot.mascotYaw ?? 0.13));
      // Idle head drift. The natural layer adds its own small motion, so it
      // halves this base drift to keep the head calm rather than wobbly.
      const idle = natural ? 0.5 : 1;
      actor.head.rotation.y = baseFacingYaw
        + idle * 0.035 * Math.sin(t * 2.3) + (beat.action === 'glance' ? -0.36 * gesture : 0);
      if (set === 'desk' && cameraStyle === 'ots' && id === otsSpeakerId && spec.rig === 'mascot') {
        // The reverse camera is behind the mascot's default front; orient the
        // entire mascot toward it. Parent-mounted props then turn with the body
        // and the spin action remains a full turn around this starting angle.
        actor.parent.rotation.y += Math.atan2(camera.position.x - actor.parent.position.x,
          camera.position.z - actor.parent.position.z);
        actor.head.rotation.y = 0;
      }
      if (beat.action === 'shake') actor.head.rotation.y += 0.48 * gesture * Math.sin(4 * Math.PI * actionProgress);
      if (beat.action === 'look') {
        const cameraYaw = Math.atan2(camera.position.x - actor.parent.position.x,
          camera.position.z - actor.parent.position.z);
        actor.head.rotation.y = THREE.MathUtils.lerp(actor.head.rotation.y, cameraYaw, gesture);
      }
      if (set === 'campfire' && !humanRig && actor.roastingStick?.visible) {
        // A horizontal turn rotates Claude's whole cube and its side arm. Keep
        // the hand on its lower lateral mount while a skewer is held; vertical
        // nods and tilts still carry expression without moving the grip toward
        // the face.
        actor.campfireGripFacingYaw = baseFacingYaw;
        actor.head.rotation.y = THREE.MathUtils.clamp(
          actor.head.rotation.y,
          baseFacingYaw - CAMPFIRE_MASCOT_GRIP_YAW_DRIFT,
          baseFacingYaw + CAMPFIRE_MASCOT_GRIP_YAW_DRIFT,
        );
      } else {
        actor.campfireGripFacingYaw = undefined;
      }
      if (spec.rig === 'human') {
        actor.head.rotation.y -= singleNod ? 0.035 * nodPulse : 0.22 * nodHold + 0.10 * nodPulse;
      }
      const nodPitch = spec.rig === 'human'
        ? (set === 'desk' && shotName === 'human'
          ? DESK_HUMAN_CLOSEUP_NOD_HEAD_PITCH : HUMAN_NOD_HEAD_PITCH)
        : (set === 'campfire' ? 0.20 : 0.66);
      actor.head.rotation.x = -0.025 + idle * 0.055 * Math.sin(t * 2.7) + nodPitch * nod;
      actor.head.rotation.z = idle * 0.025 * Math.sin(t * 1.8) + (beat.action === 'tilt' ? 0.20 * gesture : 0);
      if (spec.rig === 'human') actor.head.rotation.z -= 0.10 * nod;
      if (beat.action === 'facepalm') actor.head.rotation.x += 0.35 * gesture;
      if (beat.action === 'think' || beat.action === 'eyeroll') actor.head.rotation.x -= 0.22 * gesture;
      if (beat.action === 'eyeroll') actor.head.rotation.z += 0.20 * gesture;
      if (beat.action === 'gasp') {
        actor.head.rotation.x -= 0.30 * gesture;
        actor.parent.position.z -= 0.12 * gesture;
      }
      const actorSeed = actor.naturalSeed ??= seedFrom(`${id}:${spec.rig}`);
      const forcedBlinks = actionActor === id && beat.action && beat.action !== 'eyeroll'
        ? [t - time + (beat.actionAt ?? 0) - 0.04] : [];
      const lidClosure = natural
        ? blinkClosure(t, actorSeed, forcedBlinks)
        : (spec.rig === 'human' ? (t + 0.3) % 3.85 < 0.10 : mascotBlink(t)) ? 1 : 0;
      const blink = lidClosure > 0.5;
      const mood = actionActor === id ? (beat.mood ?? 'neutral').toLowerCase() : 'neutral';
      // Mascot listener: eyes open a touch wider while the other actor talks.
      const mascotListen = !humanRig && talking && !active
        ? Math.min(1, Math.max(0, (time - 0.15) / 0.45)) : 0;
      for (const [eyeIndex, eye] of actor.eyes.entries()) {
        eye.scale.y = THREE.MathUtils.lerp(1 + 0.08 * mascotListen, 0.12, lidClosure);
        // Brief squint on stressed syllables so the cube reads as speaking.
        if (!humanRig && !blink) {
          eye.scale.y *= natural ? 1 - 0.14 * THREE.MathUtils.smoothstep(energy, 0.5, 0.75)
            : energy > 0.62 ? 0.86 : 1;
        }
        eye.rotation.z = 0;
        if (mood === 'happy' || mood === 'sad') eye.scale.y *= 0.72;
        if (mood === 'shocked') eye.scale.y *= 1.32;
        if (mood === 'angry') eye.rotation.z = eyeIndex === 0 ? -0.12 : 0.12;
        if (mood === 'smug' && eyeIndex === 0) eye.scale.y *= 0.74;
      }
      if (actor.mouth) {
        const reaction = beat.action === 'react' ? gesture : 0;
        const previous = active ? (beat.energy[sample - 1] ?? 0) : 0;
        const next = active ? (beat.energy[sample + 1] ?? 0) : 0;
        const vowel = Math.max(mouthEnergy, previous * 0.72, next * 0.58);
        actor.mouth.scale.y = 0.19 + Math.max(Math.sqrt(vowel) * 1.34, reaction * 0.53);
        actor.brows[0].position.y = 0.198 + 0.029 * reaction;
        actor.brows[1].position.y = 0.198 + 0.021 * reaction;
        actor.brows[0].rotation.z = 0.11;
        actor.brows[1].rotation.z = -0.11;
        if (mood === 'happy') {
          actor.mouth.scale.y *= 0.58;
          actor.brows[0].position.y += 0.025;
          actor.brows[1].position.y += 0.025;
        } else if (mood === 'angry') {
          actor.brows[0].rotation.z = -0.25;
          actor.brows[1].rotation.z = 0.25;
          actor.head.rotation.x -= 0.08;
        } else if (mood === 'sad') {
          actor.mouth.scale.y *= 0.55;
          actor.brows[0].rotation.z = 0.26;
          actor.brows[1].rotation.z = -0.26;
          actor.head.rotation.x += 0.09;
        } else if (mood === 'shocked') {
          actor.mouth.scale.y = Math.max(actor.mouth.scale.y, 1.9);
        } else if (mood === 'smug') {
          actor.mouth.scale.y *= 0.52;
          actor.brows[1].position.y += 0.035;
        }
        actor.head.rotation.z += 0.08 * reaction;
      }
      const raise = beat.action === 'raise' ? raiseHold : 0;
      for (const [armIndex, arm] of actor.arms.entries()) {
        const occupied = lockedArmIndices.has(armIndex);
        arm.rotation.x = armIndex === actionArmIndex && beat.action === 'raise'
          ? (actor.elbows ? -1.12 : -1.32) * raise
          : occupied ? 0 : -0.05 * energy;
        if (actor.elbows) {
          arm.rotation.x += armIndex === actionArmIndex ? 0.32 * nod : 0;
          actor.elbows[armIndex].rotation.x = armIndex === actionArmIndex
            ? -1.48 * raise + 0.77 * nod : 0;
          actor.elbows[armIndex].rotation.y = beat.action === 'sip' && armIndex === actionArmIndex
            ? (armIndex === 0 ? 1.35 : -1.35) * gesture : 0;
        }
        arm.rotation.z = occupied ? 0
          : isHuman ? (armIndex === 0 ? -0.13 : 0.13 - 0.46 * nod) : 0;
      }
      if (actor.holding === 'box' && !(set === 'campfire' && beat.boxPlacement === 'ground')) {
        actor.arms[0].rotation.x = actor.arms[1].rotation.x = -0.36;
        actor.arms[0].rotation.z = 0.34;
        actor.arms[1].rotation.z = -0.34;
      }
      if (beat.action === 'point' && actionArm) actionArm.rotation.x = -1.50 * gesture;
      if (beat.action === 'wave' && actionArm) {
        actionArm.rotation.x = -2.2 * gesture;
        actionArm.rotation.z += (actionArmIndex === 0 ? -1 : 1)
          * 0.38 * gesture * Math.sin(6 * Math.PI * actionProgress);
      }
      if (beat.action === 'shrug') {
        for (const armIndex of freeArmIndices) {
          actor.arms[armIndex].rotation.z += (armIndex === 0 ? -1 : 1) * 0.62 * gesture;
        }
      }
      if (beat.action === 'celebrate') {
        for (const armIndex of freeArmIndices) actor.arms[armIndex].rotation.x = -2.65 * gesture;
      }
      if (['facepalm', 'think'].includes(beat.action)) {
        if (actionArm) {
          actionArm.rotation.x = -1.15 * gesture;
          actionArm.rotation.z -= (actionArmIndex === 0 ? -1 : 1) * 0.33 * gesture;
          if (actor.elbows) actor.elbows[actionArmIndex].rotation.x = -1.55 * gesture;
        }
      }
      if (beat.action === 'sip' && actionArm) {
        if (humanRig) {
          // A human cup is attached to the wrist in elbow-local coordinates.
          // Raise the whole bent arm toward the chin instead of driving that
          // local cup through the head with the mascot-only reach vector.
          const side = actionArmIndex === 0 ? -1 : 1;
          actionArm.rotation.x = -0.25 * gesture;
          actionArm.rotation.z = side * 0.13 - side * 2.50 * gesture;
          actor.elbows[actionArmIndex].rotation.set(0, 0, 0);
        } else {
          actionArm.rotation.x = -1.60 * gesture;
          actionArm.rotation.z = (actionArmIndex === 0 ? -0.13 : 0.13) + 0.02 * gesture;
          if (actor.elbows) actor.elbows[actionArmIndex].rotation.x = -gesture;
        }
      }
      if (beat.action === 'cross' || beat.action === 'clap') {
        const inward = beat.action === 'clap'
          ? gesture * (0.65 + 0.35 * Math.cos(6 * Math.PI * actionProgress))
          : gesture;
        for (const armIndex of freeArmIndices) {
          actor.arms[armIndex].rotation.x = -1.03 * gesture;
          actor.arms[armIndex].rotation.z += (armIndex === 0 ? 1 : -1) * 0.88 * inward;
        }
      }
      if (beat.action === 'gasp') {
        for (const armIndex of freeArmIndices) actor.arms[armIndex].rotation.x = -1.64 * gesture;
        if (actor.mouth) actor.mouth.scale.y = Math.max(actor.mouth.scale.y, 1.12 * gesture);
      }
      if (beat.action === 'type') {
        const tap = 0.22 * Math.sin(14 * Math.PI * actionProgress);
        for (const armIndex of freeArmIndices) {
          actor.arms[armIndex].rotation.x = (-0.72 + (armIndex === 0 ? tap : -tap)) * gesture;
        }
      }
      if (carLayout && spec.seat === 'driver') {
        // Both hands rest on the wheel unless one is busy with an action.
        for (const [armIndex, arm] of actor.arms.entries()) {
          if (armIndex === actionArmIndex && actionActor === id && gesture > 0) continue;
          const side = armIndex === 0 ? -1 : 1;
          arm.rotation.x = CAR_WHEEL_ARM_PITCH;
          arm.rotation.z = side * CAR_WHEEL_ARM_SPREAD;
          actor.elbows[armIndex].rotation.x = CAR_WHEEL_ELBOW_PITCH;
          actor.elbows[armIndex].rotation.y = 0;
        }
      } else if (carLayout) {
        // The passenger rests both forearms on the lap.
        for (const [armIndex, arm] of actor.arms.entries()) {
          if (armIndex === actionArmIndex && actionActor === id && gesture > 0) continue;
          actor.elbows[armIndex].rotation.x = CAR_LAP_ELBOW_PITCH;
        }
      }
      if (humanRig) {
        const reachingForCup = beat.action === 'sip' && actionActor === id && actor.cup && actionArm;
        for (const [armIndex, elbow] of actor.elbows.entries()) {
          elbow.position.z = reachingForCup && armIndex === actionArmIndex ? 0.20 : 0;
          actor.hands[armIndex].position.z = reachingForCup && armIndex === actionArmIndex ? 0.42 : 0.24;
        }
        if (actor.cup && !actor.persistentCup) {
          // Counter-rotate the cup against the raised arm so it stays upright.
          // The forearm advances with the hand, keeping the wrist connected;
          // the cup depth clears the face while remaining within the grip.
          actor.cup.rotation.set(0, 0, reachingForCup ? -actionArm.rotation.z : 0);
        }
      }
      if (spec.rig === 'mascot') {
        // The mascot arms are small side blocks rather than long bone chains.
        // Reset their shoulder positions each frame, then move the blocks as
        // well as rotating them so front-facing gestures read on the silhouette.
        // Props stay locked to their hands; actions use whichever hand is free.
        // Lower only the occupied Campfire arm so the stick cannot read as
        // coming from the mouth. Keep Claude's free arm in its normal pose.
        const holdingCampfireSkewer = set === 'campfire' && actor.roastingStick?.visible;
        actor.arms[0].position.set(-MASCOT_ARM_X,
          holdingCampfireSkewer ? CAMPFIRE_MASCOT_ARM_Y : MASCOT_ARM_Y, 0);
        actor.arms[1].position.set(MASCOT_ARM_X, MASCOT_ARM_Y, 0);
        actor.arms.forEach(arm => { arm.rotation.y = 0; });
        actor.armBlocks.forEach(block => { block.visible = true; });
        actor.wristBlocks.forEach(block => { if (block) block.visible = true; });
        actor.sipArmSegments.forEach(segment => { segment.visible = false; });
        if (beat.action === 'wave' && actionArm) {
          const side = actionArmIndex === 0 ? -1 : 1;
          actionArm.position.y += 0.52 * gesture;
          actionArm.rotation.z = side * (1.18 * gesture
            + 0.30 * gesture * Math.sin(6 * Math.PI * actionProgress));
        } else if (beat.action === 'raise' && actionArm) {
          const side = actionArmIndex === 0 ? -1 : 1;
          actionArm.position.y += 0.42 * raise;
          actionArm.rotation.z = side * 0.90 * raise;
        } else if (beat.action === 'shrug') {
          for (const armIndex of freeArmIndices) {
            const side = armIndex === 0 ? -1 : 1;
            actor.arms[armIndex].position.y += 0.28 * gesture;
            actor.arms[armIndex].rotation.z = side * 0.98 * gesture;
          }
        } else if (beat.action === 'celebrate') {
          for (const armIndex of freeArmIndices) {
            const side = armIndex === 0 ? -1 : 1;
            actor.arms[armIndex].position.y += 0.40 * gesture;
            actor.arms[armIndex].rotation.z = side * 1.20 * gesture;
          }
        } else if (beat.action === 'gasp') {
          for (const armIndex of freeArmIndices) {
            const side = armIndex === 0 ? -1 : 1;
            actor.arms[armIndex].position.y += 0.27 * gesture;
            actor.arms[armIndex].rotation.z = side * 0.82 * gesture;
          }
        } else if (['facepalm', 'think'].includes(beat.action) && actionArm) {
          const side = actionArmIndex === 0 ? -1 : 1;
          actionArm.position.x -= side * 0.04 * gesture;
          actionArm.position.y += 0.27 * gesture;
          actionArm.rotation.z = side * 1.12 * gesture;
        } else if (beat.action === 'sip' && actionArm && actor.cup && !humanRig) {
          const cupRest = actor.cup.position.clone();
          const shoulder = actionArm.position.clone();
          const targetCup = new THREE.Vector3(0.16, -0.169, 0.53);
          const targetCupOffset = targetCup.clone().sub(shoulder);
          // Bring the cup in front of the shell first, then move it to the
          // mouth. The two visible voxel segments keep the short mascot arm
          // connected without moving the body through its own prop.
          const frontProgress = THREE.MathUtils.smoothstep(gesture, 0, 0.38);
          const reachProgress = THREE.MathUtils.smoothstep(gesture, 0.38, 0.82);
          actor.cup.position.set(
            cupRest.x + (targetCupOffset.x - cupRest.x) * reachProgress,
            cupRest.y + (targetCupOffset.y - cupRest.y) * reachProgress,
            cupRest.z + (targetCupOffset.z - cupRest.z) * frontProgress,
          );
          actor.cup.rotation.x = -0.10 * reachProgress;
          actionArm.rotation.set(0, 0, 0);
          if (gesture > 0.015) {
            actor.armBlocks[actionArmIndex].visible = false;
            if (actor.wristBlocks[actionArmIndex]) actor.wristBlocks[actionArmIndex].visible = false;
            const elbow = shoulder.clone();
            elbow.z += 0.24 * frontProgress;
            const cupPoint = shoulder.clone().add(actor.cup.position);
            const grip = cupPoint.clone().add(new THREE.Vector3(0, 0, -0.07));
            poseBlockSegment(actor.sipArmSegments[0], shoulder, elbow);
            poseBlockSegment(actor.sipArmSegments[1], elbow, grip);
          }
        } else if (beat.action === 'point' && actionArm) {
          const side = actionArmIndex === 0 ? -1 : 1;
          actionArm.position.x += side * 0.12 * gesture;
          actionArm.position.y += 0.10 * gesture;
          actionArm.rotation.z = side * 0.28 * gesture;
        } else if (beat.action === 'cross' || beat.action === 'clap') {
          const inward = beat.action === 'clap'
            ? gesture * (0.65 + 0.35 * Math.cos(6 * Math.PI * actionProgress))
            : gesture;
          for (const armIndex of freeArmIndices) {
            const side = armIndex === 0 ? -1 : 1;
            actor.arms[armIndex].position.x -= side * 0.16 * inward;
            actor.arms[armIndex].position.y += 0.11 * inward;
          }
        }
      }
      actor.head.position.y = (humanRig ? 2.17 - 0.10 * nod : actor.baseHeight) + 0.025 * energy;
      actor.head.position.z = humanRig ? 0.045 + 0.13 * nod : 0;
      const bodyEnergy = !active ? 0 : natural ? energy * 0.85
        : (energy * 2 + (beat.energy[sample - 2] ?? 0) + (beat.energy[sample + 2] ?? 0)) * 0.25;
      const breath = Math.sin(t * 2.35 + (humanRig ? 0 : 0.8));
      const sway = Math.sin(t * 1.55 + (humanRig ? 0.35 : 1.1));
      actor.parent.rotation.x = humanRig ? 0 : 0.011 * breath + 0.018 * bodyEnergy + 0.055 * nodHold;
      actor.parent.rotation.z = humanRig ? 0 : 0.014 * sway;
      if (!humanRig) {
        // Talking: lean into stressed words with a small rhythmic head waggle.
        // Listening: settle into an attentive tilt with a slow nod.
        // Rotation only; Campfire folds these into bodyPivot around the base.
        const talkDrive = Math.min(1, bodyEnergy * 3);
        actor.head.rotation.x += 0.06 * bodyEnergy - 0.018 * mascotListen
          + 0.022 * mascotListen * Math.sin(t * 2.6 + 0.4);
        actor.head.rotation.z += 0.035 * talkDrive * Math.sin(t * 3.4 + 0.7)
          + 0.055 * mascotListen;
      }
      if (actor.upperBody) {
        actor.upperBody.rotation.set(0.035 * breath + 0.055 * bodyEnergy + HUMAN_NOD_BODY_PITCH * nodHold + 0.025 * nodPulse,
          -0.045 * nodHold, 0.025 * sway + 0.035 * bodyEnergy);
      }
      if (actor.waist) {
        actor.waist.rotation.set(0.012 * breath + 0.025 * bodyEnergy + HUMAN_NOD_WAIST_PITCH * nodHold,
          spinning ? spinYaw : 0,
          0.010 * sway + 0.012 * bodyEnergy);
      }
      if (flames) {
        const fireSway = Math.sin(t * 2.1 + (humanRig ? 0 : 1.2));
        const fireBreath = Math.sin(t * 3.5 + (humanRig ? 0 : 0.8));
        actor.parent.rotation.x = humanRig ? 0 : 0.025 * fireBreath + 0.04 * bodyEnergy + 0.055 * nodHold;
        actor.parent.rotation.z = humanRig ? 0 : 0.026 * fireSway;
        if (actor.upperBody) actor.upperBody.rotation.set(0.04 * fireBreath + 0.065 * bodyEnergy
          + HUMAN_NOD_BODY_PITCH * nodHold + 0.025 * nodPulse, -0.045 * nodHold,
          0.031 * fireSway + 0.025 * bodyEnergy);
        if (actor.waist) actor.waist.rotation.set(0.010 * fireBreath + 0.012 * bodyEnergy + HUMAN_NOD_WAIST_PITCH * nodHold,
          spinning ? spinYaw : 0, 0.012 * fireSway);
        actor.head.rotation.z -= 0.012 * fireSway;
        actor.arms[0].rotation.x -= 0.08 + 0.045 * fireBreath;
      }

      if (natural) {
        // ---- Natural acting and secondary physics (see naturalism.js) ----
        // Drivers are pure functions of beat-local time so springs can be
        // evaluated by convolution at any seek position.
        const mine = actionActor === id;
        const actionAt = beat.actionAt ?? 0;
        const actionDuration = beat.actionDuration ?? 0.95;
        const progressAt = tt => (tt - actionAt) / actionDuration;
        const envelopeAt = tt => {
          if (!mine) return 0;
          const p = progressAt(tt);
          return p > 0 && p < 1 ? Math.sin(Math.PI * p) ** 2 : 0;
        };
        // A short wind-up just before an action begins.
        const anticipationAt = tt => {
          if (!mine) return 0;
          const p = progressAt(tt);
          return p > -0.2 && p < 0.06 ? Math.sin(Math.PI * (p + 0.2) / 0.26) : 0;
        };
        const speakerEnergyAt = tt => {
          if (!beat.speaker) return 0;
          return smoothSamples(beat.energy, 30, tt, 0.09, beat.speech);
        };
        const myEnergyAt = tt => (beat.speaker === id ? speakerEnergyAt(tt) : 0);
        const liftScale = { hop: 0.32, celebrate: 0.24, slump: -0.17 }[beat.action] ?? 0;
        const crouch = liftScale > 0 ? 0.06 : 0;
        const liftAt = tt => (mine ? liftScale * envelopeAt(tt) - crouch * anticipationAt(tt) : 0)
          + 0.025 * myEnergyAt(tt);
        const yawAt = tt => {
          if (!mine) return 0;
          const g = envelopeAt(tt);
          if (beat.action === 'glance') return -0.36 * g;
          if (beat.action === 'shake') return 0.48 * g * Math.sin(4 * Math.PI * progressAt(tt));
          if (beat.action === 'look') return 0.30 * g;
          return 0;
        };
        const emphasisAt = tt => onset(myEnergyAt, tt);
        const lagLift = springFollow(liftAt, time, 2.6, 0.32).lag;
        const lagYaw = springFollow(yawAt, time, 2.2, 0.38).lag;
        const lagEmphasis = springFollow(tt => 0.16 * emphasisAt(tt), time, 3.0, 0.35).lag;
        const emphasis = active ? emphasisAt(time) : 0;
        const listening = talking && beat.speaker && beat.speaker !== id;
        const listenerCue = listening ? onset(speakerEnergyAt, time - 0.22) : 0;
        const skewerLocked = set === 'campfire' && actor.roastingStick?.visible && !humanRig;
        const crouchNow = crouch * anticipationAt(time);
        if (crouchNow > 0) actor.parent.position.y -= crouchNow;

        // Gaze: saccades, a bias toward whoever is talking, and look-ups
        // when thinking or rolling the eyes.
        const gaze = saccadeGaze(t, actorSeed);
        const gazeScale = active ? 0.5 : 0.8;
        let gazeX = gaze.x * gazeScale;
        let gazeY = gaze.y * gazeScale;
        if (listening && actors[beat.speaker]) {
          const toward = Math.sign(actors[beat.speaker].parent.position.x - actor.parent.position.x);
          gazeX = THREE.MathUtils.lerp(gazeX, 0.7 * toward, 0.65);
        }
        if (mine && (beat.action === 'think' || beat.action === 'eyeroll')) {
          gazeY = THREE.MathUtils.lerp(gazeY, 1, gesture);
          gazeX = THREE.MathUtils.lerp(gazeX, beat.action === 'think' ? 0.6 : 0, gesture);
        }
        const eyeReach = humanRig ? [0.024, 0.014] : [0.016, 0.011];
        actor.eyes.forEach((eye, index) => {
          const base = actor.eyeBase?.[index];
          if (!base) return;
          eye.position.x = base.x + eyeReach[0] * gazeX;
          eye.position.y = base.y + (skewerLocked ? 0 : eyeReach[1] * gazeY);
        });

        // Follow-through on head turns and landings, emphasis nods on
        // stressed syllables, and small listener nods.
        if (!skewerLocked && !spinning) actor.head.rotation.y += 0.55 * lagYaw;
        // The Campfire skewer grip is calibrated against the eye line, so a
        // mascot holding it keeps its original pitch and eye height.
        if (!skewerLocked) {
          actor.head.rotation.x += 0.16 * emphasis + 0.6 * lagEmphasis + 0.07 * listenerCue;
        }
        if (humanRig) actor.head.rotation.x -= clamp(0.9 * lagLift, -0.08, 0.08);

        if (humanRig) {
          const quirk = 0.5 + 0.5 * Math.sin(actorSeed * 3.7);
          actor.brows[0].position.y += 0.034 * emphasis * (0.7 + 0.6 * quirk)
            + 0.016 * listenerCue + 0.008 * gazeY;
          actor.brows[1].position.y += 0.034 * emphasis * (1.3 - 0.6 * quirk)
            + 0.016 * listenerCue + 0.008 * gazeY;
          if (mine && beat.action === 'think') {
            actor.brows[0].rotation.z -= 0.12 * gesture;
            actor.brows[1].rotation.z += 0.04 * gesture;
          }
          // Mouth shape: wider on rising sounds, rounder on falling ones.
          const slope = myEnergyAt(time + 1 / 30) - myEnergyAt(time - 1 / 30);
          actor.mouth.scale.x = 1 + clamp(2.2 * slope, -0.22, 0.18) + (mood === 'happy' ? 0.12 : 0);
          // Slow weight shifts so a standing body is never perfectly still.
          if (actor.waist) actor.waist.rotation.z += 0.012 * smoothNoise(t * 0.35, actorSeed);
          if (actor.upperBody) actor.upperBody.rotation.y += 0.02 * smoothNoise(t * 0.27, actorSeed + 3);
          // Loose hair and the hood lag behind head and body motion.
          if (actor.looseHair) {
            actor.looseHair.rotation.set(clamp(-1.8 * lagLift - 0.5 * lagEmphasis, -0.06, 0.06),
              0, clamp(-0.45 * lagYaw, -0.05, 0.05));
          }
          if (actor.hood) {
            actor.hood.rotation.x = clamp(1.6 * lagLift, -0.12, 0.12);
            actor.hood.position.y = actor.hoodBase.y + clamp(0.5 * lagLift, -0.03, 0.03);
          }
        } else {
          // Antenna: a springy stalk that whips with turns, hops and speech.
          if (actor.antenna) {
            const talkBob = springFollow(tt => 0.06 * myEnergyAt(tt), time, 3.2, 0.3).lag;
            actor.antenna.rotation.x = clamp(-2.4 * lagLift + 3.0 * talkBob - 1.2 * lagEmphasis
              + 0.035 * smoothNoise(t * 0.9, actorSeed), -0.35, 0.35);
            actor.antenna.rotation.z = clamp(1.4 * lagYaw
              + 0.03 * smoothNoise(t * 0.8, actorSeed + 7), -0.35, 0.35);
          }
          // Squash and stretch on hops, landings and crouches. Feet stay on
          // the floor. Campfire keeps the calibrated skewer pose instead.
          if (set !== 'campfire' && actor.baseScale) {
            const velocity = (liftAt(time + 1 / 60) - liftAt(time - 1 / 60)) * 30;
            const stretch = clamp(0.10 * velocity - 1.4 * lagLift - 0.6 * crouchNow, -0.08, 0.08);
            const { x, y, z } = actor.baseScale;
            actor.head.scale.set(x * (1 - 0.5 * stretch), y * (1 + stretch), z * (1 - 0.5 * stretch));
            actor.head.position.y += actor.footDepth * y * stretch;
          }
        }

        // Arm gestures carry weight: a small wind-up, a lag on the way up
        // and an overshoot that settles after the action.
        const armReach = { point: -1.5, wave: -2.2, celebrate: -2.65 }[beat.action];
        if (mine && armReach && !(set === 'campfire' && !humanRig)) {
          const lagArm = springFollow(envelopeAt, time, 2.0, 0.42).lag;
          const delta = 0.4 * armReach * lagArm - 0.06 * armReach * anticipationAt(time);
          const armIndices = beat.action === 'celebrate' ? freeArmIndices
            : actionArmIndex >= 0 ? [actionArmIndex] : [];
          for (const armIndex of armIndices) actor.arms[armIndex].rotation.x += delta;
        }
      }
      if (!humanRig && actor.bodyPivot) {
        actor.bodyPivot.position.set(0, 0, 0);
        actor.bodyPivot.rotation.set(0, 0, 0);
        if (set === 'campfire') {
          // Rotate about the body's base while leaving any feet planted on the
          // log. The skewer hand stays on its ordinary side arm mount.
          const slump = beat.action === 'slump' && actionActor === id ? gesture : 0;
          actor.bodyPivot.rotation.set(actor.head.rotation.x + actor.parent.rotation.x
            + 0.42 * slump + 0.06 * mascotSipLean,
            spinning ? spinYaw : 0,
            actor.head.rotation.z + actor.parent.rotation.z);
          const base = new THREE.Vector3(0, -0.32, 0);
          actor.bodyPivot.position.copy(base).sub(base.clone().applyEuler(actor.bodyPivot.rotation));
          actor.head.rotation.x = actor.head.rotation.z = 0;
          actor.parent.rotation.x = actor.parent.rotation.z = 0;
          actor.head.position.y = actor.baseHeight;
        } else if (classroomLesson && beat.action === 'slump' && actionActor === id) {
          actor.bodyPivot.rotation.x = 0.34 * gesture;
          const base = new THREE.Vector3(0, -0.32, 0);
          actor.bodyPivot.position.copy(base).sub(base.clone().applyEuler(actor.bodyPivot.rotation));
        }
      }
      if (actor.teachingPointer?.visible) {
        const pointing = beat.action === 'point' && actionActor === id ? gesture : 0;
        const aim = new THREE.Vector3(-1.95 + 0.13 * pointing,
          1.91 + 0.33 * pointing + 0.06 * Math.sin(t * 1.8), -0.91);
        const hand = actor.arms[0];
        hand.worldToLocal(aim);
        aim.sub(actor.teachingPointer.position);
        actor.teachingPointer.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), aim.normalize());
      }
      if (actor.roastingStick?.visible) {
        if (!humanRig) {
          // The prop is a child of this hand, so keep the grip calm while the
          // other arm and the torso continue to move.
          actor.arms[0].rotation.set(-0.02 * Math.sin(t * 2.1), 0, 0.015);
          actor.roastingHandPoint.set(...CAMPFIRE_MASCOT_GRIP_LOCAL);
        }
        actor.parent.updateMatrixWorld(true);
        const handWorld = actor.roastingHand.localToWorld(actor.roastingHandPoint.clone());
        actor.parent.worldToLocal(handWorld);
        actor.roastingTargetLocal.copy(actor.roastingTarget);
        if (humanRig && spinning && actor.waist) {
          // Carry the human's skewer around the waist pivot during the turn.
          // Keeping its target fixed over the fire would pull the shaft back
          // through the rotating torso and head.
          actor.waist.localToWorld(actor.roastingPivotWorld.set(0, 0, 0));
          actor.roastingTargetLocal.sub(actor.roastingPivotWorld)
            .applyAxisAngle(actor.roastingYawAxis, spinYaw)
            .add(actor.roastingPivotWorld);
        } else if (!humanRig && set === 'campfire' && spinning && actor.bodyPivot) {
          // Rotate the skewer target with Claude's body pivot so the normal
          // side grip and straight rod turn together instead of moving the
          // hand onto the cube's front face or sweeping the rod through it.
          actor.bodyPivot.localToWorld(actor.roastingPivotWorld.set(0, 0, 0));
          actor.roastingTargetLocal.sub(actor.roastingPivotWorld)
            .applyAxisAngle(actor.roastingYawAxis, spinYaw)
            .add(actor.roastingPivotWorld);
        }
        actor.parent.worldToLocal(actor.roastingTargetLocal);
        actor.roastingDirection.copy(actor.roastingTargetLocal).sub(handWorld);
        const distance = actor.roastingDirection.length();
        const shaftLength = distance + 0.02;
        actor.roastingStick.position.copy(handWorld);
        actor.roastingStick.quaternion.setFromUnitVectors(
          actor.roastingAxis, actor.roastingDirection.normalize());
        actor.roastingShaft.position.x = actor.roastingAxis.x * shaftLength / 2;
        actor.roastingShaft.scale.x = shaftLength / actor.roastingShaftLength;
        actor.roastingMarshmallow.position.x = actor.roastingAxis.x * distance;
      }
    }
    if (set === 'campfire') {
      for (const actor of Object.values(actors)) actor.parent.updateMatrixWorld(true);
      for (const [propActorId, propActor] of Object.entries(actors)) {
        if (!propActor.roastingStick?.visible || !propActor.parent.visible) continue;
        const shaftLength = propActor.roastingShaft.scale.x * propActor.roastingShaftLength;
        const start = propActor.roastingStick.localToWorld(new THREE.Vector3());
        const end = propActor.roastingStick.localToWorld(
          new THREE.Vector3(propActor.roastingAxis.x * shaftLength, 0, 0));
        const marshmallow = propActor.roastingStick.localToWorld(
          propActor.roastingMarshmallow.position.clone());
        for (const [targetActorId, targetActor] of Object.entries(actors)) {
          if (!targetActor.parent.visible) continue;
          for (const { object, label } of targetActor.clearanceTargets ?? []) {
            if (!object.visible) continue;
            if (targetActor === propActor
                && isAncestorOfOrSelf(object, propActor.roastingHand)) continue;
            const overlap = skewerOverlapsTarget(start, end, marshmallow, object, label);
            if (overlap) {
              throw new Error(`Campfire clearance failed at ${t.toFixed(3)}s: ${propActorId}'s skewer overlaps ${targetActorId}'s ${label}.`);
            }
          }
        }
      }
      for (const [propActorId, propActor] of Object.entries(actors)) {
        if (!propActor.parent.visible) continue;
        const visibleProps = [...new Set([propActor.heldProp, propActor.cup].filter(Boolean))]
          .filter(heldProp => heldProp.visible);
        for (const heldProp of visibleProps) {
          for (const [stickActorId, stickActor] of Object.entries(actors)) {
            if (!stickActor.roastingStick?.visible || !stickActor.parent.visible) continue;
            const shaftLength = stickActor.roastingShaft.scale.x * stickActor.roastingShaftLength;
            const start = stickActor.roastingStick.localToWorld(new THREE.Vector3());
            const end = stickActor.roastingStick.localToWorld(
              new THREE.Vector3(stickActor.roastingAxis.x * shaftLength, 0, 0));
            const marshmallow = stickActor.roastingStick.localToWorld(
              stickActor.roastingMarshmallow.position.clone());
            const shaftOverlap = segmentOverlapsObjectBounds(start, end, heldProp, 0.018, 0.12);
            const marshmallowOverlap = pointOverlapsObjectBounds(marshmallow, heldProp, 0.06);
            if (shaftOverlap || marshmallowOverlap) {
              const propLabel = heldProp === propActor.heldProp
                ? `held ${propActor.holding}` : 'temporary sip cup';
              throw new Error(`Campfire clearance failed at ${t.toFixed(3)}s: ${stickActorId}'s skewer overlaps ${propActorId}'s ${propLabel}.`);
            }
          }
        }
      }
    }
    for (const actor of Object.values(actors)) actor.parent.updateMatrixWorld(true);
    assertHumanBodyJoin(actors, set, t);
    assertCampfireMascotGripPosition(actors, set, t, camera,
      campfireOtsMascotListener ? 'campfire-ots' : shotName);
    assertHeldPropsClearOfOtherActors(actors, set, t);
    prop.phone.visible = shotName === 'phone';
    if (prop.phone.visible) {
      const phoneElapsed = !cut && beat.phoneStart !== undefined ? t - beat.phoneStart : elapsed;
      const lift = THREE.MathUtils.clamp(phoneElapsed / 0.27, 0, 1);
      const settle = THREE.MathUtils.smoothstep(phoneElapsed, 0.28, 0.78);
      // Carry the phone lift and row reveal timing across adjoining dialogue beats.
      prop.phone.position.y = 1.68 - 0.24 * (1 - lift) ** 2 - 0.055 * settle;
      prop.update(beat.phone, phoneElapsed);
    }
    if (carLayout && shotName === 'black') {
      // End cards and hard cuts: an empty black frame.
      activeLayout.layout.visible = false;
      scene.fog = null;
      renderer.setClearColor(0x000000);
      renderer.render(scene, camera);
      activeLayout.layout.visible = true;
      return shotName;
    }
    renderer.render(scene, camera);
    return shotName;
  }
  draw.dispose = () => {
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    scene.traverse(object => {
      if (object.geometry) geometries.add(object.geometry);
      for (const finish of [object.material].flat()) {
        if (!finish) continue;
        if (finish.map) textures.add(finish.map);
        materials.add(finish);
      }
    });
    geometries.forEach(geometry => geometry.dispose());
    textures.forEach(texture => texture.dispose());
    materials.forEach(finish => finish.dispose());
    renderer.dispose();
  };
  return draw;
}

