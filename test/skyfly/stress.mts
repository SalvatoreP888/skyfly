import assert from 'node:assert/strict'
import RAPIER from '@dimforge/rapier3d-compat'
import { City, starts, SEA } from '../../game/sim/city'
import { Flight, DT, neutral, type Approach, type Cue } from '../../game/sim/flight'
import { handlingModes } from '../../game/sim/momentum'
import { random } from '../../game/sim/math'
import { bones, parents, offsets } from '../../game/sim/pose'
import { Chase } from '../../game/view/camera'
import { Take } from '../../game/sim/take'
import { Vector3 } from 'three'
import { mkdirSync, writeFileSync } from 'node:fs'

await RAPIER.init()
const city = new City()
const analog = process.argv.includes('--analog')
function stress(seed: number) {
  const rand = random(seed)
  const a = new Vector3()
  const report = {
    seed,
    flights: 0,
    ticks: 0,
    jointSamples: 0,
    cue: {} as Partial<Record<Cue, number>>,
    tumbles: 0,
    relights: 0,
    maxGap: 0,
    worst: null as null | {
      b: string
      hero: string
      mode: string
      site: number
      trial: number
      i: number
      phase: string
    },
    maxCamNormError: 0,
    minCameraDistance: Infinity,
  }
  for (const mode of handlingModes)
    for (const hero of ['atlas', 'dhor'] as const) {
      const f = new Flight(city, mode),
        camera = new Chase(),
        take = new Take()
      f.cue = (key, intensity) => {
        report.cue[key] = (report.cue[key] || 0) + 1
        take.note(key, intensity)
      }
      for (let site = 0; site < starts.length; site++) {
        for (let trial = 0; trial < 2; trial++) {
          f.setHandling(mode)
          f.spawn(site, hero)
          if (!site) f.prepareLaunch()
          camera.reset(f)
          take.clear()
          camera.camera.aspect = trial ? 390 / 844 : 16 / 9
          camera.screenHeight = trial ? 844 : 760
          let c = neutral(),
            mark: Approach | undefined,
            down = -1
          // Keep the pilot clock running across starts. Different animation
          // phases and a cut during recovery exposed the street corner failure.
          for (let i = 0; i < 1800; i++) {
            if (i === 900 && mark) {
              f.retry(mark)
              camera.reset(f)
              take.clear()
            }
            if (i % 60 === 0)
              c = {
                ...neutral(),
                forward: analog ? (rand() < 0.8 ? 0.005 + 0.995 * rand() : 0) : Number(rand() < 0.73),
                side: analog
                  ? rand() < 0.31
                    ? 2 * rand() - 1
                    : 0
                  : rand() < 0.2
                    ? Math.sign(0.5 - rand())
                    : 0,
                yaw: (rand() - 0.5) * DT * 3.9,
                pitch: (rand() - 0.5) * DT * 2.34,
                roll: rand() < 0.22 ? Math.sign(0.5 - rand()) : 0,
                rise: (i <= 60 && site === 1) || rand() < 0.1,
                sink: rand() < 0.08,
                lift: analog ? rand() : 1,
                brake: rand() < 0.08,
                boost: rand() < 0.29,
              }
            if (i === 219 && f.powered) mark = f.saveApproach(site)
            if (i === 720) f.setHandling(mode === 'acro' ? 'momentum' : 'acro')
            if (i === 884) f.setHandling(mode)
            c.cut =
              ((i === 268 || i === 1151) && f.phase !== 'off') ||
              (f.phase === 'off' && down >= 0 && i - down === 124)
            const old = f.phase
            f.tick(c)
            if (old !== 'off' && f.phase === 'off') {
              report.tumbles++
              down = i
            }
            if (old === 'off' && f.phase !== 'off') {
              report.relights++
              down = -1
            }
            take.record(f, f.time)
            if (i % 3 === 0) {
              camera.update(f, 3 * DT, 0, f.time)
              assert.ok(Number.isFinite(camera.camera.position.length()))
              const err = Math.abs(camera.camera.quaternion.length() - 1)
              assert.ok(err < 1e-5)
              report.maxCamNormError = Math.max(report.maxCamNormError, err)
              if (camera.visibility > 0.9)
                report.minCameraDistance = Math.min(
                  report.minCameraDistance,
                  camera.camera.position.distanceTo(f.p),
                )
            }
            assert.ok(
              Number.isFinite(
                f.p.length() + f.speed + f.height + f.v.length() + f.body.pose.chest.q.length(),
              ),
            )
            assert.ok(f.p.y > SEA - 2)
            if (f.phase === 'off') assert.equal(f.thrust, 0)
            for (const b of bones) {
              const joint = f.body.pose[b],
                parent = parents[b]
              assert.ok(Number.isFinite(joint.p.length()) && Math.abs(joint.q.length() - 1) < 1e-5)
              if (!parent) continue
              const p = f.body.pose[parent]
              const gap = a.copy(offsets[b]).applyQuaternion(p.q).add(p.p).distanceTo(joint.p)
              if (gap > report.maxGap) {
                report.maxGap = gap
                report.worst = { b, hero, mode, site, trial, i, phase: f.phase }
              }
              report.jointSamples++
            }
            report.ticks++
          }
          assert.ok(take.open())
          for (const t of [0, 0.11, 2.6, 7.8, 8]) {
            take.seek(t)
            assert.ok(Number.isFinite(take.image.body.pose.head.p.length()))
          }
          take.close()
          report.flights++
        }
      }
      f.dispose()
      console.log(mode, hero, report.ticks, report.maxGap)
    }
  assert.ok(report.maxGap < 0.02, JSON.stringify(report))
  assert.ok(report.tumbles > 100 && report.relights > 100)
  return report
}
const results = (analog ? [283133, 1699] : [39538, 7708, 23152, 7528]).map(stress)
mkdirSync('verification', { recursive: true })
const output = analog ? 'skyfly-stress-analog' : 'skyfly-stress'
writeFileSync('verification/' + output + '.json', JSON.stringify(results, null, 2) + '\n')
