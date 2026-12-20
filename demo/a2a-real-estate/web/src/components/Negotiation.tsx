import { useMemo } from 'react'

import type {
  AgreementDraftEvent,
  AgreementEvent,
  AuthorizationEvent,
  NegotiationEvent,
} from '../../../src/user-agent/chat/events'
import { authorizationProgress, qrPath, timeOf, type Tone, usd } from '../format'
import { Badge, Card, Facts } from './common'

const NEGOTIATION_STATE: Record<NegotiationEvent['state'], [string, Tone]> = {
  running: ['Negotiating', 'pending'],
  continued: ['Continues below', 'neutral'],
  agreed: ['Agreed', 'good'],
  'no-deal': ['No deal', 'neutral'],
  failed: ['Failed', 'bad'],
  cancelled: ['Cancelled', 'neutral'],
}

export function NegotiationCard(props: { event: NegotiationEvent; onCancel: () => void }) {
  const { event, onCancel } = props
  const [label, tone] = NEGOTIATION_STATE[event.state]
  return (
    <Card
      title={`${event.continuation ? 'Price negotiation, continued' : 'Price negotiation'}: ${event.listing.title}`}
      subtitle={`${event.seller} · ${event.listing.id} · asking ${usd(event.listing.askingPrice)} · over A2A`}
      aside={<Badge tone={tone}>{label}</Badge>}
      className="negotiation"
    >
      {event.continuation && !event.steps.length && event.state === 'running' && (
        <p className="muted">Waiting for the mortgage pre-approval…</p>
      )}
      <ol className="timeline">
        {event.steps.map((step, index) => (
          <li key={index} className={`step step-${step.from}${step.final ? ' step-final' : ''}`}>
            <span className="step-who">{step.from === 'buyer' ? 'Your agent' : 'Seller agent'}</span>
            <span className="step-text">{step.text}</span>
            <span className="step-amount">
              {step.amount !== undefined && usd(step.amount)}
              {step.final && <span className="final-tag">final</span>}
            </span>
          </li>
        ))}
      </ol>
      {event.state === 'running' && (
        <div className="actions">
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel the negotiation
          </button>
        </div>
      )}
    </Card>
  )
}

function QrCode({ value }: { value: string }) {
  const { size, path } = useMemo(() => qrPath(value), [value])
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the presentation request">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#111" shapeRendering="crispEdges" />
    </svg>
  )
}

const AWAITING: AuthorizationEvent['state'][] = ['requested', 'wallet-fetched']

export function AuthorizationCard(props: {
  event: AuthorizationEvent
  simulatedHolder: boolean
  onPresentSimulated: () => void
}) {
  const { event, simulatedHolder, onPresentSimulated } = props
  const waiting = AWAITING.includes(event.state)
  const showQr = waiting || event.state === 'verified'
  const requested = event.requested
  const claims = event.result?.outcome === 'authorized' ? event.result.claims : undefined
  return (
    <Card
      title="Mortgage pre-approval requested"
      subtitle={`by ${event.seller}, inside the A2A task (OID4VP In-Task Authorization)`}
      className={`authorization authorization-${event.state}`}
    >
      <div className="authorization-body">
        {showQr && (
          <figure className={waiting ? 'qr-figure' : 'qr-figure qr-used'}>
            <QrCode value={event.request} />
            <figcaption>Scan with Heka Wallet</figcaption>
          </figure>
        )}
        <div className="authorization-details">
          {requested?.purpose && <p className="purpose">{requested.purpose}</p>}
          <Facts
            items={[
              ['Credential', <span className="mono">{requested?.credentialType ?? 'not stated'}</span>],
              ['Claims to disclose', requested?.claims.length ? requested.claims.join(', ') : 'not stated'],
              ...(event.expiresAt ? [['Expires', timeOf(event.expiresAt)] as [string, string]] : []),
            ]}
          />
          <ol className="progress">
            {authorizationProgress(event.state).map((step) => (
              <li key={step.label} className={`progress-${step.status}`}>
                {step.label}
              </li>
            ))}
          </ol>
          {event.source === 'simulated' && (
            <p className="simulated-label">Presented by the simulated holder (development), not by a wallet</p>
          )}
          {event.source === 'wallet' && <p className="muted">Presented from a wallet</p>}
          {claims && (
            <p className="disclosed">
              Disclosed:{' '}
              {Object.entries(claims)
                .map(([name, value]) => `${name} ${String(value)}`)
                .join(', ')}
            </p>
          )}
          {event.result?.outcome === 'denied' && event.result.reason && (
            <p className="denied-reason">{event.result.reason}</p>
          )}
          {simulatedHolder && waiting && event.source !== 'simulated' && (
            <button type="button" className="dev" onClick={onPresentSimulated}>
              Present with the simulated holder (development)
            </button>
          )}
        </div>
      </div>
    </Card>
  )
}

export function AgreementCard(props: { event: AgreementEvent; onPrepare: () => void; onAnother: () => void }) {
  const { event, onPrepare, onAnother } = props
  const { agreement } = event
  return (
    <Card title="Price agreed" subtitle={`${agreement.title} (${agreement.listingId})`} className="agreement">
      <div className="agreed-price">{usd(agreement.price)}</div>
      <Facts
        items={[
          ['Seller', agreement.seller],
          ['Mortgage pre-approved by', agreement.lender ?? 'not disclosed'],
          ['Agreed at', timeOf(agreement.agreedAt)],
        ]}
      />
      <div className="actions">
        <button type="button" disabled={!event.actionable} onClick={onPrepare}>
          Prepare the agreement
        </button>
        <button type="button" className="secondary" disabled={!event.actionable} onClick={onAnother}>
          Negotiate another house
        </button>
      </div>
    </Card>
  )
}

export function AgreementDraftCard({ event }: { event: AgreementDraftEvent }) {
  const { agreement } = event
  return (
    <Card title="Agreement summary" subtitle="A draft to prepare the agreement from; no legal document is produced">
      <Facts
        items={[
          ['House', `${agreement.title} (${agreement.listingId})`],
          ['Price', usd(agreement.price)],
          ['Seller', agreement.seller],
          ['Mortgage pre-approved by', agreement.lender ?? 'not disclosed'],
          ['Agreed at', new Date(agreement.agreedAt).toLocaleString('en-GB')],
        ]}
      />
    </Card>
  )
}
