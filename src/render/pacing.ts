// Keep at most two submissions outstanding. On constrained graphics devices
// update simulation and poll inputs while waiting instead of queueing stale
// flight poses. Zero-time fence checks never block the main thread.
export class DrawQueue {
  private pending: WebGLSync[] = []
  constructor(private gl: WebGL2RenderingContext) {}
  ready() {
    const gl = this.gl
    while (this.pending.length) {
      const fence = this.pending[0]
      const result = gl.clientWaitSync(fence, 0, 0)
      if (result === gl.TIMEOUT_EXPIRED) break
      gl.deleteSync(fence)
      this.pending.shift()
    }
    return this.pending.length < 2
  }
  submitted() {
    const gl = this.gl
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    if (fence) {
      this.pending.push(fence)
      gl.flush()
    }
  }
  // A lost context invalidates every outstanding sync.
  lost() {
    this.pending.length = 0
  }
}

// A software renderer can spend more than half its frame resolving MSAA.
// Detect only the fallback class locally. No device information is stored.
export function softwareRasterizer() {
  const gl = document.createElement('canvas').getContext('webgl2', { antialias: false })
  if (!gl) return false
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const software =
    !!info &&
    /SwiftShader|llvmpipe|lavapipe|software rasterizer|softpipe|basic render driver/i.test(
      gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
    )
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return software
}
