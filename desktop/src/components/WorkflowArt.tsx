import type { Workflow } from '../services/types'

// Artwork is decorative. The card label and its click target stay in normal flow.
const drawings = {
  qwen: (
    <>
      <circle cx="60" cy="55" r="43" fill="#9beaff" />
      <ellipse cx="60" cy="55" rx="20" ry="43" stroke="#2677a1" />
      <path d="M17 55h86M25 30q35 13 70 0M25 80q35-13 70 0" stroke="#2677a1" />
      <path fill="white" d="M69 49h49q9 0 9 9v26q0 9-9 9h-12v13L89 93H69q-9 0-9-9V58q0-9 9-9Z" />
      <path d="M74 69v5m10-11v17m10-22v27m10-20v12m10-9v6" stroke="#0da9ce" strokeWidth="5" />
      <path d="m115 12 4 10 10 4-10 4-4 10-4-10-10-4 10-4Z" fill="#ffeb74" />
    </>
  ),
  irodori: (
    <>
      <path
        fill="#9beaff"
        d="M49 28h67q10 0 10 10v42q0 10-10 10H97l-1 16-20-16H49q-10 0-10-10V38q0-10 10-10Z"
      />
      <path
        fill="white"
        d="M25 15h73q11 0 11 11v43q0 10-11 10H59L36 95V79H25q-10 0-10-10V25q0-10 10-10Z"
      />
      <path
        stroke="#22b8ea"
        strokeWidth="6"
        d="M32 45v6m10-15v21m10-29v37m10-25v15m10-22v27m10-21v15m10-10v6"
      />
      <path fill="#ffe16b" d="m116 4 4 10 10 4-10 4-4 10-4-10-10-4 10-4Z" />
    </>
  ),
  rvc: (
    <>
      <path fill="#91ddff" d="M22 70V54a48 48 0 0 1 96 0v16h-10V54a38 38 0 0 0-76 0v16Z" />
      <path fill="white" d="M29 63h8v34h-8q-14 0-14-17t14-17Zm82 0h-8v34h8q14 0 14-17t-14-17Z" />
      <rect fill="#46659c" x="31" y="56" width="15" height="48" rx="7" />
      <rect fill="#46659c" x="94" y="56" width="15" height="48" rx="7" />
      <path fill="#ffda54" d="M52 48h23v-8l13 13-13 13v-8H52Z" />
      <path fill="#fff" d="M88 75H65v-8L52 80l13 13v-8h23Z" />
      <path stroke="#fff" d="M37 65v15m63-15v15" />
    </>
  ),
  seed: (
    <>
      <path fill="#5377ac" d="m33 85-4 10-9 6m11-25 40-44 28 26-49 38-11-2Z" />
      <path fill="white" d="M72 56 39 89l-7-12 33-38Z" />
      <circle cx="86" cy="36" r="29" fill="#fff" />
      <path fill="#89e6ff" d="M60 22q11 32 46 35-16 16-38 2-17-14-8-37Z" />
      <path d="M68 20q9 23 37 29M95 19l5 6" />
      <path
        fill="#ffde56"
        d="M100 78v17c-3-1-14 0-14 6 0 8 19 7 19-4V83l15-4v10c-6-1-13 1-13 6 0 8 18 6 18-4V70Z"
      />
      <path stroke="#26b5e6" strokeWidth="5" d="m30 50-9-3m14-9-10-9m20 0-4-11" />
    </>
  ),
  books: (
    <>
      <path fill="#77dfff" d="M10 28h120v68q-34-5-60 7-21-11-60-7Z" />
      <path fill="white" d="M70 28q-21-14-53-11v69q28-4 53 10 26-13 53-10V17Q95 13 70 28Z" />
      <path d="M70 28v68" />
      <path
        stroke="#84aaca"
        d="M29 37q16 0 29 6M29 48q16 0 29 6M29 59q16 0 29 6m24-6q13-6 29-6M82 70q13-6 29-6"
      />
      <path fill="#ffdc45" d="m91 20 16-3v27l-8-5-8 8Z" />
      <path fill="#95e6ff" d="M45 9v16l-12-8Z" />
    </>
  ),
}

export function WorkflowArt({ id }: { id: Workflow }) {
  return (
    <svg
      className="workflowArt"
      viewBox="0 0 140 116"
      aria-hidden="true"
      fill="none"
      stroke="#274974"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="3"
    >
      {drawings[id]}
    </svg>
  )
}

// Diagrams for the audio workflows. All ink comes from the active palette.
const diagrams = {
  qwen: (
    <>
      <g transform="translate(7 8) scale(.89) rotate(-22 63 54)">
        <circle cx="63" cy="54" r="41" fill="var(--ef-case)" />
        <ellipse cx="63" cy="54" rx="20" ry="41" />
        <path d="M22 54h82M63 13v82M30 30q33 13 66 0M30 78q33-13 66 0" />
        <ellipse cx="63" cy="54" rx="55" ry="16" strokeDasharray="5 3" />
        <circle cx="14" cy="61" r="5" fill="var(--ef-key)" />
      </g>
      <path d="M68 62h56v30H94l-13 10V92H68Z" fill="var(--ef-key)" />
      <path d="M76 74v6m8-10v14m8-18v22m8-15v8m8-11v14m8-10v6" strokeWidth="3" />
    </>
  ),
  irodori: (
    <>
      <path fill="var(--ef-metal)" d="m34 25 33-16 42 20v59L76 105 34 84Z" />
      <path fill="var(--surface)" d="m34 25 42 20 33-16-42-20Z" />
      <path fill="var(--ef-case)" d="m34 25 42 20v60L34 84Z" />
      <g transform="matrix(1 .48 0 1 55 65)">
        <circle r="16" fill="var(--ef-key)" />
        <circle r="10" fill="#282828" />
        <circle r="4" fill="var(--ef-key)" />
        <path stroke="#eee" d="M-12-22h24" />
      </g>
      <path d="m85 49 16-8m-16 13 16-8m-16 13 16-8" />
      <path fill="var(--ef-key)" d="m48 24 18-9 11 5-18 9Z" />
    </>
  ),
  rvc: (
    <>
      <path fill="var(--ef-case)" d="m13 67 58-28 56 27v10l-58 28-56-27Z" />
      <path fill="var(--surface)" d="m13 67 58-28 56 27-58 28Z" />
      {[12, 25, 40, 27, 37, 25, 16].map((height, i) => (
        <g key={i} transform={`translate(${29 + 10 * i} ${66 - i * 4.8})`}>
          <path fill={i === 2 || i === 4 ? 'var(--ef-key)' : 'var(--ef-metal)'}
            d={`M0 0v-${height}l4-2 13 6v${height}l-4 2Z`} />
          <path d={`M0 -${height}l13 6 4-2m-4 2v${height}`} />
        </g>
      ))}
      <path d="m59 81 42-20m-11-1 11 1-3 6" />
    </>
  ),
  seed: (
    <>
      <ellipse cx="70" cy="92" rx="26" ry="10" fill="var(--ef-case)" />
      <ellipse cx="70" cy="89" rx="26" ry="10" fill="var(--ef-metal)" />
      <path d="M66 66v23q4 4 8 0V66" fill="var(--surface)" />
      <path d="M46 40v10a24 24 0 0 0 48 0V40" strokeWidth="5" />
      <rect x="53" y="9" width="34" height="56" rx="17" fill="var(--ef-case)" />
      <path d="M53 39v-13a17 17 0 0 1 34 0v13q-17 11-34 0Z" fill="var(--ef-key)" />
      <path d="M54 24h14m-15 5h15m-15 5h15m-12 5h12" />
      <circle cx="70" cy="52" r="3" fill="var(--ef-key)" />
      <path strokeDasharray="3 3" d="M39 20a38 38 0 0 0 0 42m62-42a38 38 0 0 1 0 42" />
    </>
  ),
  books: (
    <>
      <path d="m20 66 61-30 41 20v24L61 110 20 90Z" fill="var(--ef-case)" />
      <path d="m61 88 61-30v19l-61 30Z" fill="var(--surface)" />
      <path d="m66 91 50-25m-43 27 41-20" />
      <path d="m20 66 61-30 41 20-61 30Z" fill="var(--ef-key)" />
      <path d="m23 50 59-29 40 19-59 29Z" fill="var(--ef-metal)" />
      <path d="m23 34 59-29 40 19-59 29Z" fill="var(--surface)" />
      <path d="m41 34 42-21m-33 25 27-13m-19 17 28-14" />
      <path d="m81 76 12-6v24l-6-2-6 8Z" fill="var(--ef-key)" />
    </>
  ),
}

export function EndfieldArt({ id }: { id: Workflow }) {
  return (
    <svg className="efDiagram" viewBox="0 0 140 116" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path opacity=".32" strokeWidth="1" d="M8 12h8m-4-4v8m112 84h8m-4-4v8M8 100h8m-4-4v8m112-92h8m-4-4v8" />
      {diagrams[id]}
    </svg>
  )
}
