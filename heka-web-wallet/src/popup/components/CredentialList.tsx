import React, { useState } from 'react'

import { isDisplayableLogo } from '../../oid4vci/credential-display'
import type { CredentialSummary } from '../../wallet/summary-cache'

interface Props {
  credentials: CredentialSummary[]
}

const PINK = '#c6136a'
const RED = '#e83d6f'
const CARD = '#1a1118'

/** Without display metadata, the last segment of the vct names the credential. */
const vctLabel = (vct: string) =>
  vct
    .split(/[/#:]/)
    .filter((part) => part.length > 0)
    .pop() ?? vct

export const CredentialList: React.FC<Props> = ({ credentials }) => {
  if (credentials.length === 0) {
    return (
      <div style={styles.empty}>
        <div style={styles.emptyIconWrap}>
          <span style={{ fontSize: 28 }}>🗂️</span>
        </div>
        <p style={styles.emptyTitle}>No credentials yet</p>
        <p style={styles.emptyHint}>
          Accept a credential offer from an issuer, or paste one on the <strong style={{ color: PINK }}>Receive</strong>{' '}
          tab.
        </p>
        <div style={styles.emptyDivider} />
        <p style={styles.emptyTip}>Your private key never leaves this device.</p>
      </div>
    )
  }

  return (
    <div style={styles.list}>
      <div style={styles.sectionHeader}>
        <span style={styles.sectionLabel}>Held Credentials</span>
        <span style={styles.sectionCount}>{credentials.length}</span>
      </div>
      {credentials.map((cred) => (
        <CredentialCard key={cred.id} credential={cred} />
      ))}
    </div>
  )
}

const CredentialCard: React.FC<{ credential: CredentialSummary }> = ({ credential }) => {
  const [expanded, setExpanded] = useState(false)
  const { display } = credential
  const label = display?.name ?? vctLabel(credential.vct)
  const logo = display?.logo && isDisplayableLogo(display.logo.uri) ? display.logo : undefined
  const issuedDate = credential.issuedAt
    ? new Date(credential.issuedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    : 'date unavailable'
  const truncate = (value: string, head = 14, tail = 8) =>
    value.length > head + tail + 3 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value

  return (
    <div style={styles.card}>
      <div
        style={
          display?.backgroundColor ? { ...styles.cardAccent, background: display.backgroundColor } : styles.cardAccent
        }
      />

      <button type="button" style={styles.cardHeader} onClick={() => setExpanded((p) => !p)} aria-expanded={expanded}>
        <div
          style={
            display?.backgroundColor
              ? { ...styles.cardIconWrap, background: display.backgroundColor }
              : styles.cardIconWrap
          }
        >
          {logo ? (
            <img src={logo.uri} alt={logo.altText ?? ''} style={styles.cardLogo} />
          ) : (
            <span style={{ fontSize: 18 }}>🪪</span>
          )}
        </div>
        <div style={styles.cardMeta}>
          <span style={styles.cardTitle}>{label}</span>
          <span style={styles.cardDate}>Issued {issuedDate}</span>
        </div>
        <div style={styles.validBadge}>
          <span style={styles.validDot} />
          Stored
        </div>
        <span style={{ ...styles.chevron, transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)' }}>›</span>
      </button>

      {expanded && (
        <div style={styles.cardBody}>
          <InfoRow label="Type" value={truncate(credential.vct, 22, 10)} mono />
          {credential.issuerName && (
            <InfoRow label="Issuer" value={`${credential.issuerName} (self-declared, not verified)`} />
          )}
          <InfoRow label="Signed by" value={truncate(credential.issuer, 16, 8)} mono />
        </div>
      )}
    </div>
  )
}

const InfoRow: React.FC<{ label: string; value: string; mono?: boolean }> = ({ label, value, mono }) => (
  <div style={infoRowStyles.row}>
    <span style={infoRowStyles.label}>{label}</span>
    <span style={{ ...infoRowStyles.value, ...(mono ? infoRowStyles.mono : {}) }}>{value}</span>
  </div>
)

const infoRowStyles: Record<string, React.CSSProperties> = {
  row: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 8,
    padding: '4px 0',
    borderBottom: '1px solid rgba(255,255,255,0.04)',
  },
  label: {
    fontSize: 9,
    color: 'rgba(255,255,255,0.3)',
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    flexShrink: 0,
    fontWeight: 600,
  },
  value: { fontSize: 11, color: 'rgba(255,255,255,0.6)', textAlign: 'right', wordBreak: 'break-all' },
  mono: { fontFamily: "'JetBrains Mono','Fira Code',monospace", color: PINK },
}

const styles: Record<string, React.CSSProperties> = {
  list: { display: 'flex', flexDirection: 'column', gap: 10 },
  sectionHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  sectionLabel: {
    fontSize: 9,
    color: 'rgba(255,255,255,0.25)',
    textTransform: 'uppercase',
    letterSpacing: '0.1em',
    fontWeight: 700,
  },
  sectionCount: {
    fontSize: 10,
    color: PINK,
    fontWeight: 700,
    background: 'rgba(198,19,106,0.1)',
    border: `1px solid rgba(198,19,106,0.2)`,
    borderRadius: 20,
    padding: '0px 7px',
  },
  card: {
    background: CARD,
    border: '1px solid rgba(198,19,106,0.18)',
    borderRadius: 12,
    overflow: 'hidden',
    boxShadow: '0 2px 12px rgba(0,0,0,0.25)',
    position: 'relative',
  },
  cardAccent: {
    height: 2,
    background: `linear-gradient(90deg, ${PINK}, ${RED})`,
  },
  cardHeader: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '10px 12px',
    cursor: 'pointer',
    width: '100%',
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    textAlign: 'left',
    transition: 'background 0.15s',
  },
  cardIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 9,
    background: 'rgba(198,19,106,0.1)',
    border: '1px solid rgba(198,19,106,0.2)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cardLogo: { width: 24, height: 24, objectFit: 'contain' },
  cardMeta: { flex: 1, display: 'flex', flexDirection: 'column', gap: 2 },
  cardTitle: { fontSize: 13, fontWeight: 700, color: '#fff' },
  cardDate: { fontSize: 10, color: 'rgba(255,255,255,0.3)' },
  validBadge: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 10,
    fontWeight: 700,
    color: '#4ade80',
    background: 'rgba(34,197,94,0.09)',
    border: '1px solid rgba(34,197,94,0.22)',
    borderRadius: 20,
    padding: '2px 8px',
    flexShrink: 0,
  },
  validDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    background: '#22c55e',
    boxShadow: '0 0 4px rgba(34,197,94,0.6)',
  },
  chevron: {
    fontSize: 18,
    color: 'rgba(255,255,255,0.2)',
    transition: 'transform 0.2s ease',
    lineHeight: 1,
  },
  cardBody: {
    padding: '8px 12px 10px',
    borderTop: '1px solid rgba(255,255,255,0.04)',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    background: 'rgba(0,0,0,0.15)',
  },

  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 8,
    padding: '28px 16px',
    textAlign: 'center',
  },
  emptyIconWrap: {
    width: 60,
    height: 60,
    borderRadius: '50%',
    background: 'rgba(198,19,106,0.07)',
    border: '1px solid rgba(198,19,106,0.15)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 14, color: '#fff', fontWeight: 700 },
  emptyHint: { fontSize: 12, color: 'rgba(255,255,255,0.35)', lineHeight: 1.65, maxWidth: 220 },
  emptyDivider: {
    width: 40,
    height: 1,
    background: 'rgba(198,19,106,0.2)',
    borderRadius: 2,
    margin: '4px 0',
  },
  emptyTip: { fontSize: 10, color: 'rgba(255,255,255,0.18)', letterSpacing: '0.02em' },
}
