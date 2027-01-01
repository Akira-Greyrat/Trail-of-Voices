import type { Page } from '../services/types'

// Separate the signal strokes so they inherit the foreground on the selected tab.
const paths: Record<Page, [string, string]> = {
  home: ['M3 10 12 3 21 10V18L18 21H3Z', 'M8 14V17M12 10V17M16 13V17'],
  setup: ['M3 4H21V9L19 11H3ZM3 14H21V19L19 21H3Z', 'M6 7.5H9M6 17.5H9'],
  extract: ['M2 10V14M5.5 6V18M9 9V15M12 12H14L18 6H21M14 12 18 18H21', 'M19 6H21M19 18H21'],
  generate: ['M2 10V14M6 6V18M10 3V21M14 9V15', 'M18 8 22 12 18 16'],
  cover: ['M8 5 10 3H16V12L14 14H8ZM4 11V14L8 18H16L20 14V11M12 18V21M9 21H15', 'M11 7H13M11 10H13'],
  training: ['M2 9 12 4 22 9 12 14ZM6 11V17L12 20 18 17V11', 'M21 10V16'],
  library: ['M3 4H7V20H3ZM10 4H14V20H10Z', 'M17 5 20 4 23 19 20 20Z'],
  books: ['M4 6 7 3H20V21H4ZM4 16H20M8 18.5H16', 'M9 9V11M12 7V13M15 9V11'],
  reader: ['M2 4H8L12 6 16 4H22V18H16L12 20 8 18H2ZM12 6V20', 'M5 9H8M16 9H19'],
  github: ['M3 3H8V8H3ZM3 16H8V21H3ZM5.5 8V16M5.5 15 9 12H15L18.5 8', 'M16 3H21V8H16Z'],
  about: ['M3 7 7 3H21V17L17 21H3ZM10 11H12V17M10 17H14', 'M12 7V8'],
  sys: ['M2 7H6M11 7H22M2 17H13M18 17H22', 'M6 4.5H11V9.5H6ZM13 14.5H18V19.5H13Z'],
}

export function EndfieldIcon({ page }: { page: Page }) {
  const [frame, signal] = paths[page]
  return (
    <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeLinecap="square" strokeLinejoin="miter" strokeMiterlimit={2} aria-hidden="true">
      <path d={frame} />
      <path className="railSignal" d={signal} />
    </svg>
  )
}
