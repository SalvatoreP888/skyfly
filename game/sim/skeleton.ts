import { Quaternion, Vector3 } from 'three'
import joints from '../assets/pivots.json'

export type Joint = keyof typeof joints
export const bones = Object.keys(joints) as Joint[]
const rest = (name: Joint) => new Vector3().fromArray(joints[name].slice(1) as number[])
export function poseMap<T>(fn: (name: Joint) => T) {
  return Object.fromEntries(bones.map((b) => [b, fn(b)])) as Record<Joint, T>
}
export const parents = poseMap((name) => joints[name][0] as Joint | null)
export const offsets = poseMap((name) => {
  const parent = parents[name]
  return parent ? rest(name).sub(rest(parent)) : new Vector3(0, 0.017, 0)
})
export const makePose = () => poseMap(() => ({ p: new Vector3(), q: new Quaternion() }))
export type Pose = ReturnType<typeof makePose>
