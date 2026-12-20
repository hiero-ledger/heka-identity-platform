import type { CriteriaEvent, SearchEvent, VerificationEvent } from '../../../src/user-agent/chat/events'
import type { AgentConfig } from '../api'
import { checkLabel, evidenceFacts, usd, verdictLabel, verificationReason, verificationTone } from '../format'
import { Badge, Card, Facts } from './common'

export function CriteriaCard({ event }: { event: CriteriaEvent }) {
  const { criteria } = event
  return (
    <Card
      title="Your task"
      subtitle={event.readBy === 'llm' ? 'Read by the language model, then validated' : 'Read from your message'}
    >
      <Facts
        items={[
          ['Floors', `at least ${criteria.minFloors}`],
          ['Area of each floor', `at least ${criteria.minFloorArea} m²`],
          ['Target price', usd(criteria.target)],
          ['Most you would pay', usd(criteria.limit)],
        ]}
      />
    </Card>
  )
}

export function SearchCard({ event }: { event: SearchEvent }) {
  return (
    <Card title="Registry search" subtitle={`“${event.query}” at ${event.registry}, A2A agents only`}>
      {event.results.length ? (
        <table className="results">
          <thead>
            <tr>
              <th>Seller agent</th>
              <th>Publisher</th>
              <th className="number">Relevance</th>
            </tr>
          </thead>
          <tbody>
            {event.results.map((result) => (
              <tr key={`${result.identifier}`}>
                <td>{result.displayName}</td>
                <td className="mono">{result.publisher || 'no publisher domain'}</td>
                <td className="number">{result.score}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No results.</p>
      )}
      <p className="note">
        Relevance only. ARD: a score MUST NOT be interpreted as a trust, compliance, or safety judgment. Your agent
        verifies each entry itself.
      </p>
    </Card>
  )
}

export function VerificationCard({ event, config }: { event: VerificationEvent; config?: AgentConfig }) {
  const tone = verificationTone(event)
  const evidence = event.evidence
  return (
    <article className={`card verification verification-${tone}`}>
      <div className="verification-row">
        <Badge tone={tone}>
          {event.state === 'pending' ? 'Verifying' : verdictLabel(event.verdict ?? 'UNAVAILABLE')}
        </Badge>
        <div className="verification-main">
          <strong>{event.seller}</strong>
          <span className="muted mono"> {evidence?.publisherDomain ?? ''}</span>
          <p className="reason">{verificationReason(event, config?.registrar)}</p>
        </div>
      </div>
      {evidence && event.state === 'done' && (
        <details className="evidence">
          <summary>Evidence</summary>
          {evidence.checks.length > 0 && (
            <ul className="checks">
              {evidence.checks.map((check, index) => (
                <li key={`${check.check}-${index}`} className={check.passed ? 'passed' : 'failed'}>
                  <span className="mark" aria-label={check.passed ? 'passed' : 'failed'}>
                    {check.passed ? '✓' : '✗'}
                  </span>
                  <span className="check-name">{checkLabel(check.check)}</span>
                  <span className="check-detail">{check.detail}</span>
                </li>
              ))}
            </ul>
          )}
          <Facts
            items={[
              ...evidenceFacts(evidence).map(([label, value]): [string, string] => [label, value]),
              ...(event.auditId ? [['Audit record', event.auditId] as [string, string]] : []),
            ]}
          />
        </details>
      )}
    </article>
  )
}
