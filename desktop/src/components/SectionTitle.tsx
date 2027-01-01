import { createContext, useContext, type ReactNode } from 'react'

export const EndfieldHeadings = createContext(false)

export function SectionTitle({
  as: Heading = 'h1',
  english,
  children,
  chinese,
}: {
  as?: 'h1' | 'h2'
  english: string
  children: ReactNode
  chinese?: string
}) {
  if (!useContext(EndfieldHeadings)) return <Heading>{children}</Heading>
  return (
    <Heading className="efHeading">
      <span className="efHeadingLabel" aria-hidden="true">
        <svg viewBox="0 0 36 14" fill="none">
          <path fill="currentColor" d="M0 0h36v14H0z" />
          <path stroke="var(--ink)" strokeWidth="1.7" d="M23 2.5 32 11m-8 0h8V3" />
        </svg>
        {english}
      </span>
      {chinese ?? children}
    </Heading>
  )
}
