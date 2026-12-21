import type { ReactNode } from 'react'

import type { Tone } from '../format'

export function Card(props: {
  title: ReactNode
  subtitle?: ReactNode
  aside?: ReactNode
  className?: string
  children?: ReactNode
}) {
  return (
    <article className={`card ${props.className ?? ''}`}>
      <header className="card-header">
        <div>
          <h3>{props.title}</h3>
          {props.subtitle && <p className="card-subtitle">{props.subtitle}</p>}
        </div>
        {props.aside}
      </header>
      {props.children}
    </article>
  )
}

export function Badge(props: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`badge badge-${props.tone}`}>
      {props.tone === 'pending' && <span className="spinner" aria-hidden />}
      {props.children}
    </span>
  )
}

/** Three pulsing dots: an agent writing its next message, or working on what it announced. */
export function Typing(props: { label: string }) {
  return (
    <span className="typing" aria-label={props.label}>
      <span />
      <span />
      <span />
    </span>
  )
}

/** Label and value pairs; values may be long identifiers, which wrap. */
export function Facts(props: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="facts">
      {props.items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}
