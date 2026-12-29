import type { ReactElement, ReactNode } from 'react'

/** Pairs of "what you do" / "what happens"; stacked on a phone, side by side on a PC. */
export function Operations({ items }: { readonly items: readonly (readonly [string, ReactNode])[] }): ReactElement {
  return (
    <dl className="help-operations">
      {items.map(([operation, result]) => (
        <div key={operation}>
          <dt>{operation}</dt>
          <dd>{result}</dd>
        </div>
      ))}
    </dl>
  )
}
