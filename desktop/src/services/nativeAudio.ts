type Invoke = <T = number>(name: string, body: unknown) => Promise<T>
const invoke = (window as Window & { __TAURI__?: { core: { invoke: Invoke } } }).__TAURI__?.core.invoke
export const nativeAvailable = !!invoke
export const overview = (source: string) => invoke!<[number, number[]]>('track_overview', { source })

// Only asset identifiers and transport commands cross IPC. All times here
// are absolute in the track. The output thread counts from the clip origin.
export class NativeTrack {
  private id = crypto.randomUUID()
  private loaded = false
  private stopped = false
  private revision = 0
  private timer?: number
  private gain = 1
  private rate = 1
  private sample?: { seconds: number; at: number }
  private displayed = 0
  // Interpolate between native polls without sending a command per animation frame.
  // A stalled player must not let the reader run ahead indefinitely.
  displayTime() {
    if (!this.sample) return
    const elapsed = Math.min(80, performance.now() - this.sample.at)
    const time = this.sample.seconds + (elapsed / 1000) * this.rate
    this.displayed = Math.max(this.displayed, time)
    return this.displayed
  }
  private commands: Promise<void> = Promise.resolve()
  constructor(
    private source: string,
    private origin: number,
    private end: number | undefined,
    private progress: (seconds: number) => void,
    private ended: () => void,
    private fallback: () => void,
  ) {}
  private control(action: string, value = 0) {
    return invoke!('clip_control', { action, value, id: this.id })
  }
  private enqueue(task: () => Promise<void>) {
    this.commands = this.commands
      .then(async () => {
        if (!this.stopped) await task()
      })
      .catch(() => {
        if (this.stopped) return
        this.dispose()
        this.fallback()
      })
    return this.commands
  }
  private poll(revision: number) {
    this.timer = window.setTimeout(() => {
      if (this.stopped || revision !== this.revision) return
      void this.enqueue(async () => {
        const at = await this.control('position')
        if (this.stopped || revision !== this.revision) return
        if (at < 0) {
          this.sample = undefined
          return this.ended()
        }
        this.sample = { seconds: this.origin + at, at: performance.now() }
        this.progress(this.origin + at)
        this.poll(revision)
      })
    }, 50)
  }
  play(at: number) {
    this.sample = undefined
    this.displayed = at
    const revision = ++this.revision
    clearTimeout(this.timer)
    return this.enqueue(async () => {
      if (revision !== this.revision) return
      if (!this.loaded) {
        await invoke!('track_open', {
          id: this.id,
          source: this.source,
          start: this.origin,
          end: this.end ?? null,
          volume: this.gain,
        })
        this.loaded = true
        if (this.stopped) {
          await this.control('stop')
          return
        }
        await this.control('volume', this.gain)
        if (this.rate !== 1) await this.control('speed', this.rate)
      }
      if (revision !== this.revision || this.stopped) return
      const result = await this.control('play', Math.max(0, at - this.origin))
      if (revision !== this.revision || this.stopped) return
      if (result < 0) return this.ended()
      this.poll(revision)
    })
  }
  pause() {
    this.sample = undefined
    const revision = ++this.revision
    clearTimeout(this.timer)
    return this.enqueue(async () => {
      if (!this.loaded) return
      const at = await this.control('pause')
      if (!this.stopped && at >= 0 && revision === this.revision) this.progress(this.origin + at)
    })
  }
  speed(value: number) {
    if (this.rate === value) return
    this.rate = value
    if (this.loaded)
      void this.enqueue(async () => {
        await this.control('speed', this.rate)
      })
  }
  volume(value: number) {
    this.gain = value
    if (this.loaded)
      void this.enqueue(async () => {
        await this.control('volume', this.gain)
      })
  }
  dispose() {
    this.stopped = true
    clearTimeout(this.timer)
    if (this.loaded) void this.control('stop').catch(() => {})
  }
}
