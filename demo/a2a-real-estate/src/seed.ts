/**
 * Idempotent demo seed.
 *
 * Produces everything the demo needs before anything is served, on the ledger of the run
 * (`CHAIN_NETWORK`, src/shared/ledger.ts):
 *  - the issuer's DID, in its Heka wallet (the registrar's client)
 *  - a DID per published resource, in the publishers' own store, with a signing key and a
 *    `LinkedDomains` service naming the publisher's origin
 *  - a TrustCo OID4VC issuer offering the registration and Finance Data Officer credentials;
 *    Heka gives every credential its own token status list entry, so each can be revoked
 *    independently (through its issuance session)
 *  - agent cards, then catalogs whose entries pin the cards' bytes by digest
 *  - a credential offer for the operator's Finance Data Officer credential (scan with Heka Wallet)
 *
 * The entries carry no trust manifest yet: the publishers' signed manifests, their Domain
 * Linkage Credentials and their registration presentations are not produced here.
 *
 * Usage: yarn seed [--check | --reset]
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import * as dotenv from 'dotenv'

import { sha256Digest } from './core/digest'
import { REGISTRATION_VCT } from './core/profiles'
import { ROLE_CREDENTIAL_VCT } from './core/types'
import { buildCard, buildCatalog, buildCatalogEntry } from './seed/cards'
import { clearState, loadState, publisherStorePath, saveState, statePath, SeedState } from './seed/state'
import { ACME_DOMAIN, DEMO_RESOURCES, OFFICER_CREDENTIAL, PRO_DOMAIN, catalogUrl } from './shared/demo-config'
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
      { format: 'vc+sd-jwt', id: 'RegisteredSeller', vct: REGISTRATION_VCT },
      { format: 'vc+sd-jwt', id: OFFICER_CREDENTIAL.configurationId, vct: ROLE_CREDENTIAL_VCT },
    ])
    console.log('  issuer registered with both credential configurations')
  } catch (error: unknown) {
    // Re-running the seed against an existing issuer is expected.
    const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message ?? ''
    console.log(`  issuer already registered${message ? ` (${message})` : ''}`)
  }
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

  console.log('\n== catalogs ==')
  for (const [site, domain] of [
    ['acme-site', ACME_DOMAIN],
    ['pro-site', PRO_DOMAIN],
  ] as const) {
    const entries = DEMO_RESOURCES.filter((resource) => resource.site === site).map((resource) =>
      buildCatalogEntry(resource, cardDigests.get(resource.key) as string)
    )
    writeStatic(site, '.well-known/ai-catalog.json', `${JSON.stringify(buildCatalog(entries), null, 2)}\n`)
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
