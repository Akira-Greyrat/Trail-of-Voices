// Clip the outgoing page at the moving crease. The turned leaf shows its
// shaded reverse side. Only the live flow owns selection and reading position.
export function pageCurl(flow: HTMLElement, toLeft: boolean) {
  const paper = flow.parentElement!
  paper.querySelector('.pageCurl')?.remove()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !flow.animate) return
  const layer = document.createElement('div')
  layer.className = 'pageCurl'
  layer.inert = true
  layer.setAttribute('aria-hidden', 'true')
  const face = document.createElement('div')
  face.className = 'pageCurlFace'
  const old = flow.cloneNode(true) as HTMLElement
  face.append(old)
  const fold = document.createElement('div')
  fold.className = 'pageCurlFold'
  layer.append(face, fold)
  paper.append(layer)
  old.scrollLeft = flow.scrollLeft
  old.scrollTop = flow.scrollTop
  if (!toLeft) {
    layer.style.transform = 'scaleX(-1)'
    old.style.transform = 'scaleX(-1)'
    old.style.transformOrigin = (paper.clientWidth / 2 - flow.offsetLeft) + 'px center'
  }
  const w = paper.clientWidth, h = paper.clientHeight
  const width = Math.min(w * 0.32, h * 0.58)
  fold.style.width = width + 'px'
  const masks: Keyframe[] = [], bends: Keyframe[] = []
  for (let i = 0; i <= 24; i++) {
    const t = i / 24
    const lift = Math.sin(Math.PI * t)
    const x = w * (1 - t)
    const slope = Math.min(0.24, w / h * 0.2) * lift
    const skew = slope * h / 2
    masks.push({clipPath: 'polygon(0 0, ' + (x+skew) + 'px 0, ' + (x-skew) + 'px 100%, 0 100%)'})
    bends.push({
      transform: 'translateX(' + (x-w) + 'px) rotate(' + Math.atan(slope) + 'rad) scaleX(' + lift + ')',
    })
  }
  const timing = {duration: 460, easing: 'cubic-bezier(.32,.06,.21,1)', fill: 'both' as const}
  fold.animate(bends, timing)
  const turn = face.animate(masks, timing)
  turn.onfinish = turn.oncancel = () => layer.remove()
}
