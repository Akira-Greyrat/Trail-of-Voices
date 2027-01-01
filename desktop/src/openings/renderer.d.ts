declare module '*.opening.js' {
  export const duration: number
  export function draw(canvas: HTMLCanvasElement, progress: number, logo: HTMLImageElement, accent: string): void
}
