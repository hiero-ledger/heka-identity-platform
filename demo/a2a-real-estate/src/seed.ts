/**
 * Idempotent demo seed.
 *
 * Produces everything the demo needs before anything is served, on the ledger of the run
 * (`CHAIN_NETWORK`, src/shared/ledger.ts):
 *  - the issuer's DID, in its Heka wallet (the registrar's client)
 *  - a DID per published resource, in the publishers' own store, with a signing key and a
 *    `LinkedDomains` service naming the publisher's origin
 *  - a TrustCo OID4VC issuer offering Resource Passport and Finance Data Officer credentials
 *  - every credential gets its own token status list entry from Heka, so anything can be revoked
 *    independently (through its issuance session)
 *  - resource cards, then Resource Passports pinning those cards, then catalogs pinning
 *    those passports — each layer digest-bound to the one below
 *  - a credential offer for the operator's Finance Data Officer credential (scan with Heka Wallet)
 *
 * Pro's passport is deliberately issued for Acme's agent DID: a genuine, unexpired,
 * correctly-signed TrustCo credential that simply belongs to someone else. Only the subject
 * binding check catches it.
 *
 * Usage: yarn seed [--check | --reset]
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import * as dotenv from 'dotenv'

import { sha256Digest } from './core/digest'
import { RESOURCE_PASSPORT_VCT, ROLE_CREDENTIAL_VCT } from './core/types'
import { buildCard, buildCatalog, buildCatalogEntry } from './seed/cards'
import { clearState, loadState, publisherStorePath, saveState, statePath, SeedState } from './seed/state'
import {
  ACME_DOMAIN,
  DEMO_RESOURCES,
  DemoResource,
  OFFICER_CREDENTIAL,
  PRO_DOMAIN,
  catalogUrl,
  cardUrl,
} from './shared/demo-config'
import { claimCredentialOffer, createHolderAgent, HolderAgent } from './shared/holder'
import { IdentityServiceClient, identityServiceFor } from './shared/identity-service'
import { Ledger, ledgerFromEnv } from './shared/ledger'
import { createOfficerOffer } from './shared/officer-offer'
import { createPublisherAgent, createPublisherDid } from './shared/publisher-did'

dotenv.config()

const STATIC_ROOT = resolve(process.cwd(), 'static')
const AGENT_URL = process.env.SELLER_AGENT_URL ?? `http://localhost:${process.env.SELLER_AGENT_PORT ?? 10003}/`

function writeStatic(site: string, relativePath: string, content: string): string {
  const target = resolve(STATIC_ROOT, site, relativePath)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
  return target
}

async function ensureDids(identityService: IdentityServiceClient, ledger: Ledger, state: SeedState) {
  if (!state.issuerDid) {
    console.log(`  creating the TrustCo issuer DID (did:${ledger.didMethod})...`)
    state.issuerDid = (await identityService.createDid(ledger.didMethod)).id
    saveState(state)
  }
  console.log(`  TrustCo: ${state.issuerDid}`)

  const missing = DEMO_RESOURCES.filter((resource) => !state.dids[resource.key])
  if (missing.length) {
    const publishers = createPublisherAgent(ledger, publisherStorePath())
    await publishers.initialize()
    try {
      for (const resource of missing) {
        console.log(`  creating the publisher DID of ${resource.displayName}...`)
        const created = await createPublisherDid(publishers, ledger, `https://${resource.domain}`)
        state.dids[resource.key] = created.did
        state.publisherKeys = {
          ...state.publisherKeys,
          [resource.key]: {
            kmsKeyId: created.kmsKeyId,
            verificationMethodId: created.verificationMethodId,
            origin: created.origin,
          },
        }
        saveState(state)
      }
    } finally {
      await publishers.shutdown()
    }
  }
  for (const resource of DEMO_RESOURCES) console.log(`  ${resource.displayName}: ${state.dids[resource.key]}`)
}

async function ensureIssuer(identityService: IdentityServiceClient, state: SeedState) {
  const issuerDid = state.issuerDid as string

  try {
    await identityService.createIssuer(issuerDid, [
      { format: 'vc+sd-jwt', id: 'ResourcePassport', vct: RESOURCE_PASSPORT_VCT },
      { format: 'vc+sd-jwt', id: OFFICER_CREDENTIAL.configurationId, vct: ROLE_CREDENTIAL_VCT },
    ])
    console.log('  issuer registered with both credential configurations')
  } catch (error: unknown) {
    // Re-running the seed against an existing issuer is expected.
    const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message ?? ''
    console.log(`  issuer already registered${message ? ` (${message})` : ''}`)
  }
}

/**
 * Issue a Resource Passport and return its compact SD-JWT.
 *
 * `subjectDid` is passed separately from the resource on purpose — for Pro it is Acme's agent
 * DID, which is what makes the replayed credential detectable.
 */
async function issueResourcePassport(
  identityService: IdentityServiceClient,
  holder: HolderAgent,
  state: SeedState,
  resource: DemoResource,
  subjectDid: string,
  cardDigest: string
): Promise<string> {
  const issuerDid = state.issuerDid as string

  const { issuanceSession, credentialOffer } = await identityService.createIssuanceOffer(issuerDid, [
    {
      format: 'vc+sd-jwt',
      credentialSupportedId: 'ResourcePassport',
      issuer: { method: 'did', did: issuerDid },
      payload: {
        vct: RESOURCE_PASSPORT_VCT,
        resource_did: subjectDid,
        resource_name: resource.displayName,
        resource_type: resource.resourceType,
        resource_card_url: cardUrl(resource),
        resource_card_digest: cardDigest,
        operator: {
          legal_name: resource.operator.legalName,
          domain: resource.operator.domain,
          kyb_ref: resource.operator.kybRef,
        },
        capabilities: resource.capabilities,
      },
      // Resource passports are public attestations — nothing is selectively disclosed.
      disclosureFrame: { _sd: [] },
    },
  ])

  const compact = await claimCredentialOffer(holder, credentialOffer)
  // The session is what revocation names; Heka set the credential's `status` claim when it issued it.
  if (issuanceSession.id) {
    state.issuanceSessions[resource.key] = issuanceSession.id
    saveState(state)
  }
  return compact
}

async function seed() {
  const ledger = ledgerFromEnv()
  const identityService = identityServiceFor('registrar')
  const state = loadState()

  console.log(`\n== identities (${ledger.network}) ==`)
  await ensureDids(identityService, ledger, state)

  console.log('\n== issuer ==')
  await ensureIssuer(identityService, state)

  console.log('\n== resource cards ==')
  const cardDigests = new Map<string, string>()
  for (const resource of DEMO_RESOURCES) {
    const card = `${JSON.stringify(buildCard(resource, AGENT_URL), null, 2)}\n`
    writeStatic(resource.site, `.well-known/${resource.cardFile}`, card)
    cardDigests.set(resource.key, sha256Digest(card))
    console.log(`  ${resource.site}/${resource.cardFile} (${cardDigests.get(resource.key)})`)
  }

  console.log('\n== resource passports ==')
  const holder = createHolderAgent('seed-holder', ledger)
  await holder.initialize()

  const attestationDigests = new Map<string, string>()
  try {
    for (const resource of DEMO_RESOURCES) {
      // The lookalike gets a real credential issued for Acme's agent — a replay.
      const subjectDid =
        resource.key === 'pro' ? (state.dids.acmeAgent as string) : (state.dids[resource.key] as string)

      const compact = await issueResourcePassport(
        identityService,
        holder,
        state,
        resource,
        subjectDid,
        cardDigests.get(resource.key) as string
      )

      writeStatic(resource.site, `.well-known/attestations/${resource.attestationFile}`, compact)
      attestationDigests.set(resource.key, sha256Digest(compact))

      const note = resource.key === 'pro' ? '  <- subject is Acme’s agent (replay)' : ''
      console.log(`  ${resource.site}/${resource.attestationFile} subject=${subjectDid.slice(0, 42)}...${note}`)
    }
  } finally {
    await holder.shutdown()
  }

  console.log('\n== catalogs ==')
  for (const [site, domain] of [
    ['acme-site', ACME_DOMAIN],
    ['pro-site', PRO_DOMAIN],
  ] as const) {
    const entries = DEMO_RESOURCES.filter((resource) => resource.site === site).map((resource) =>
      buildCatalogEntry(resource, state.dids[resource.key] as string, attestationDigests.get(resource.key) as string)
    )
    writeStatic(site, '.well-known/ai-catalog.json', `${JSON.stringify(buildCatalog(domain, entries), null, 2)}\n`)
    console.log(`  ${catalogUrl(domain)} (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'})`)
  }

  console.log('\n== operator credential ==')
  state.officerOffer = await createOfficerOffer(identityService, state)
  state.seededAt = new Date().toISOString()
  saveState(state)
  console.log(`  scan with Heka Wallet to receive the ${OFFICER_CREDENTIAL.role} credential:`)
  console.log(`  ${state.officerOffer}`)

  console.log(`\nseed complete — state in ${statePath()}`)
}

function check() {
  const state = loadState()
  const missing: string[] = []
  if (!state.issuerDid) missing.push('issuerDid')
  for (const resource of DEMO_RESOURCES) {
    if (!state.dids[resource.key]) missing.push(`dids.${resource.key}`)
  }

  if (missing.length) {
    console.log(`seed incomplete, missing: ${missing.join(', ')}`)
    process.exit(1)
  }
  console.log(`seed looks complete (seeded at ${state.seededAt ?? 'unknown'})`)
}

async function main() {
  if (process.argv.includes('--check')) return check()

  if (process.argv.includes('--reset')) {
    console.log('resetting seed state — identities and credentials will be re-issued')
    clearState()
    // The keys of the abandoned publisher DIDs go with them: nothing will update those DIDs again.
    rmSync(publisherStorePath(), { force: true })
  }

  await seed()
}

main().catch((error) => {
  console.error('[seed] FATAL', error?.response?.data ?? error?.message ?? error)
  if (process.env.SEED_DEBUG === '1') console.error(error?.stack ?? error)
  process.exit(1)
})
