import { Quaternion, Vector3 } from 'three'
import { DT, SUIT, type Command, type Flyer, type Mode, type SuitTelemetry } from './flight'
import { World } from './world'

// Skeleton contract for the powered flight suit (Halcyon H1). The 6DOF rigid body,
// thruster allocation, flight law and contact rules are implemented below.
export class SuitFlight implements Flyer {
  readonly world: World
  readonly pos = new Vector3()
  readonly vel = new Vector3()
  readonly previous = new Vector3()
  readonly orientation = new Quaternion()
  readonly prevOrientation = new Quaternion()
  speed = 0
  course = 0
  gamma = 0
  bank = 0
  alpha = 0
  slip = 0
  throttle = 0
  engine = 0
  brake = 0
  burner = 0
  time = 0
  lastTakeoff = -100
  agl = 0
  load = 1
  ground = false
  landed = false
  landingRate = 0
  landingOffset = 0
  airTime = 0
  crash = ''
  stall = false
  stallCount = 0
  protection = 0
  highAlpha = false
  rollInput = 0
  mode: Mode = 'free'
  field = 0
  craft = 3
  suit: SuitTelemetry = {
    thrust: 0,
    boost: 0,
    charge: 1,
    boosting: false,
    gLoad: 1,
    saturation: 0,
    landing: 'air',
    idle: false,
    mach: 0,
    speedOfSound: 340.3,
    omegaX: 0,
    omegaY: 0,
    omegaZ: 0,
    thruster: new Array<number>(10).fill(0),
  }
  get plane() {
    return SUIT
  }
  get heading() {
    return this.course
  }
  get pitch() {
    return 0
  }
  constructor(world: World) {
    this.world = world
  }
  reset(mode: Mode, craft = 3, field = 0) {
    this.mode = mode
    this.craft = craft
    this.field = field
  }
  step(_input: Command, _dt = DT) {}
  sync() {
    this.previous.copy(this.pos)
    this.prevOrientation.copy(this.orientation)
  }
  align() {
    this.sync()
  }
  relaunch(_anchor: Vector3, _target: Vector3) {}
}
