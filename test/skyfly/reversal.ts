import { Vector3 } from 'three'
import { Flight, neutral, DT } from '../../game/sim/flight'
import { hammerCenter, type Pilot } from '../../game/sim/hammer'

/** Accelerate on a level north heading. All lateral positions below are
 * in metres measured from the flying collision center, positive right. */
export function straight(f: Flight, pilot: Pilot) {
  f.spawn(3, pilot)
  f.p.y = 940
  f.bodyYaw = f.pitch = f.yaw = 0
  if (f.acro) f.attitude.reset(f)
  f.tick(neutral())
  const c = { ...neutral(), forward: 1 }
  for (let i = 0; i < 260; i++) f.tick(c)
}
const longAxis = new Vector3()
const degrees = 180 / Math.PI

export function measureReversal(f: Flight, pilot: Pilot) {
  straight(f, pilot)
  const pose = f.body.pose
  const facing = (part: 'hip' | 'chest') => {
    const v = longAxis.set(0, 1, 0).applyQuaternion(pose[part].q)
    return degrees * Math.atan2(v.x, -v.z)
  }
  const sample = (tick: number) => ({
    tick,
    vx: f.v.x,
    chest: facing('chest'),
    pelvis: facing('hip'),
    boots: 0.5 * (pose.bootL.p.x + pose.bootR.p.x) - f.p.x,
    wrist: pose.handR.p.x - f.p.x,
    head: hammerCenter.clone().applyQuaternion(pose.handR.q).add(pose.handR.p).x - f.p.x,
    elbow: degrees * pose.armR.q.angleTo(pose.foreR.q),
  })
  const c = { ...neutral(), forward: 1, side: 1 }
  const data = [sample(0)]
  for (let tick = 1; tick <= 120; tick++) {
    if (tick === 49) c.side = -1
    f.tick(c)
    data.push(sample(tick))
  }
  const after = data.slice(49)
  function crossing(key: keyof (typeof data)[number], sign = -1) {
    const row = after.find((r) => sign * r[key] > 0)
    return row ? Math.round((row.tick - 48) * DT * 1000) : null
  }
  const round = (n: number) => Number(n.toFixed(3))
  return {
    pilot,
    afterSwitchMs: {
      ...(f.dhor ? { hammerCrossesLeft: crossing('head'), wristCrossesLeft: crossing('wrist') } : {}),
      chestPointsLeft: crossing('chest'),
      velocityTurnsLeft: crossing('vx'),
      hipsPointLeft: crossing('pelvis'),
      bootsSwingRight: crossing('boots', 1),
    },
    ...(f.dhor
      ? {
          hammerSweepM: round(Math.max(...data.map((r) => r.head)) - Math.min(...data.map((r) => r.head))),
          elbowFlexionDegrees: {
            folded: round(Math.max(...data.map((r) => r.elbow))),
            extended: round(Math.min(...data.map((r) => r.elbow))),
          },
        }
      : {}),
    peakChestToHipDegrees: round(Math.max(...after.map((r) => Math.abs(r.chest - r.pelvis)))),
  }
}
