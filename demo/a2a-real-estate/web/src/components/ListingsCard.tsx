import { useEffect, useRef } from 'react'

import type { ListingsEvent } from '../../../src/user-agent/chat/events'
import { floorsText, usd } from '../format'
import { Card } from './common'

export function ListingsCard(props: { event: ListingsEvent; onPick: (identifier: string, listingId: string) => void }) {
  const { event, onPick } = props
  const ref = useRef<HTMLElement>(null)
  const wasPickable = useRef(event.pickable)

  // The houses open again further up the chat (another house, or no deal): bring them into view.
  useEffect(() => {
    if (event.pickable && !wasPickable.current) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    wasPickable.current = event.pickable
  }, [event.pickable])

  const houses = event.groups.reduce((count, group) => count + group.listings.filter((l) => l.matches).length, 0)
  return (
    <section ref={ref}>
      <Card
        title="Houses for sale"
        subtitle={`${houses} matching, from verified sellers only`}
        className={event.pickable ? 'listings pickable' : 'listings'}
      >
        {event.groups.map((group) => (
          <section key={group.identifier} className="seller-group">
            <h4>
              {group.seller} <span className="verified-tag">verified seller</span>
            </h4>
            <ul className="listing-list">
              {group.listings.map((listing) => (
                <li key={listing.id} className={listing.matches ? 'listing' : 'listing listing-dropped'}>
                  <div className="listing-main">
                    <strong>{listing.title}</strong>
                    <span className="muted">
                      {' '}
                      {listing.id} · {listing.address}
                    </span>
                    <div className="listing-floors">{floorsText(listing.floorAreas)}</div>
                  </div>
                  <div className="listing-price">{usd(listing.askingPrice)}</div>
                  <div className="listing-action">
                    {listing.matches ? (
                      <button
                        type="button"
                        disabled={!event.pickable}
                        onClick={() => onPick(group.identifier, listing.id)}
                      >
                        Negotiate
                      </button>
                    ) : (
                      <span className="dropped-reason">{listing.reason}</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {event.withoutMatches.length > 0 && (
          <div className="without-matches">
            <h5>Verified, without a matching house</h5>
            <ul>
              {event.withoutMatches.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </section>
  )
}
