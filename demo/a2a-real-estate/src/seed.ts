/**
 * Idempotent demo seed, on the ledger of the run (`CHAIN_NETWORK`, src/shared/ledger.ts):
 *
 *  - the registrar's and the bank's DIDs, each in its own Heka wallet, and their issuers
 *  - each seller's DID in the publishers' own store, with its signing key and a `LinkedDomains`
 *    service naming the seller's origin
 *  - each seller's registration: issued by the registrar and claimed by the seller, bound to the
 *    seller's key; Heka gives it a token status list entry
 *  - each seller's site (static/<network>/<domain>): the agent card, the listings, the DID
 *    Configuration, the registration presented for the seller's catalog entry, and the catalog
 *    whose entry carries the seller's signed trust manifest, at both well-known names
 *  - the suspended seller's registration revoked through its issuance session
 *  - the buyer's mortgage pre-approval offer, printed for Heka Wallet
 *
 * DIDs and registrations are kept in the seed state; a re-run republishes the sites with them.
 *
 * Usage: yarn seed [--check | --reset]
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import * as dotenv from 'dotenv'
import qrcode from 'qrcode-generator'

import { createDomainLinkageCredential, didConfiguration } from './core/domain-linkage'
import { DID_CONFIGURATION_PATH, REGISTRATION_VCT } from './core/profiles'
import {
  cardBytes,
  catalogDocument,
  listingsDocument,
  published,
  registrationPresentationTarget,
  signedEntry,
  unsignedEntry,
} from './seed/publication'
import { clearState, loadState, publisherStorePath, saveState, SeedState, statePath } from './seed/state'
import { staticRoot } from './seed/static-root'
import {
  BANK,
  cardUrl,
  listingsUrl,
  MORTGAGE_VCT,
  REGISTRAR,
  registrationUrl,
  Seller,
  SELLERS,
  sellerOrigin,
} from './shared/cast'
import { claimCredentialOffer, HolderAgent } from './shared/holder'
import { IdentityServiceClient, identityServiceFor } from './shared/identity-service'
import { Ledger, ledgerFromEnv } from './shared/ledger'
import { createMortgageOffer } from './shared/mortgage-offer'
import { createPublisherAgent, createPublisherDid, PublisherAgent, publisherSigner } from './shared/publisher-did'

dotenv.config()

/** A Domain Linkage Credential is long-lived: it says who controls the domain, nothing about a release. */
const LINKAGE_VALIDITY_MS = 365 * 24 * 3600 * 1000

function writeSite(seller: Seller, url: string, content: Buffer): void {
  const target = resolve(staticRoot(), seller.domain, `.${new URL(url).pathname}`)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

async function ensureIssuerDids(
  registrar: IdentityServiceClient,
  bank: IdentityServiceClient,
  ledger: Ledger,
  state: SeedState
) {
  if (!state.registrarDid) {
    console.log(`  creating the ${REGISTRAR.name} DID (did:${ledger.didMethod})...`)
    state.registrarDid = (await registrar.createDid(ledger.didMethod)).id
    saveState(state)
  }
  if (!state.bankDid) {
    console.log(`  creating the ${BANK.name} DID (did:${ledger.didMethod})...`)
    state.bankDid = (await bank.createDid(ledger.didMethod)).id
    saveState(state)
  }
  console.log(`  ${REGISTRAR.name}: ${state.registrarDid}`)
  console.log(`  ${BANK.name}: ${state.bankDid}`)
}

/** The credential's icon, embedded in the issuer metadata: a wallet needs no other host to show it. */
function mortgageLogo() {
  const png = readFileSync(resolve(__dirname, '..', 'assets', 'mortgage-pre-approval.png'))
  return { uri: `data:image/png;base64,${png.toString('base64')}`, alt_text: 'A house with an approval check mark' }
}

async function ensureIssuers(registrar: IdentityServiceClient, bank: IdentityServiceClient, state: SeedState) {
  const registrarResult = await registrar.ensureIssuer(
    state.registrarDid as string,
    [
      {
        format: 'vc+sd-jwt',
        id: REGISTRAR.configurationId,
        vct: REGISTRATION_VCT,
        display: [{ name: REGISTRAR.credentialName, background_color: '#2f5d50', text_color: '#ffffff' }],
      },
    ],
    [{ name: REGISTRAR.name }]
  )
  const bankResult = await bank.ensureIssuer(
    state.bankDid as string,
    [
      {
        format: 'vc+sd-jwt',
        id: BANK.configurationId,
        vct: MORTGAGE_VCT,
        display: [
          {
            name: BANK.credentialName,
            description: `Issued by ${BANK.name}`,
            background_color: '#1f3b73',
            text_color: '#ffffff',
            logo: mortgageLogo(),
          },
        ],
      },
    ],
    [{ name: BANK.name }]
  )
  console.log(`  ${REGISTRAR.name} issuer ${registrarResult}, ${BANK.name} issuer ${bankResult}`)
}

async function ensureSellerDids(publishers: PublisherAgent, ledger: Ledger, state: SeedState) {
  for (const seller of SELLERS) {
    if (!state.sellers[seller.key]) {
      console.log(`  creating the DID of ${seller.name}...`)
      const created = await createPublisherDid(publishers, ledger, sellerOrigin(seller))
      state.sellers[seller.key] = {
        did: created.did,
        kmsKeyId: created.kmsKeyId,
        verificationMethodId: created.verificationMethodId,
        origin: created.origin,
      }
      saveState(state)
    }
    console.log(`  ${seller.name}: ${state.sellers[seller.key]?.did}`)
  }
}

async function ensureRegistration(
  registrar: IdentityServiceClient,
  publishers: PublisherAgent,
  state: SeedState,
  seller: Seller
) {
  if (state.registrations[seller.key]) return
  const identity = state.sellers[seller.key]
  const registrarDid = state.registrarDid as string
  if (!identity) throw new Error(`${seller.name} has no DID yet`)

  const { issuanceSession, credentialOffer } = await registrar.createIssuanceOffer(registrarDid, [
    {
      format: 'vc+sd-jwt',
      credentialSupportedId: REGISTRAR.configurationId,
      issuer: { method: 'did', did: registrarDid },
      payload: {
        vct: REGISTRATION_VCT,
        sub: identity.did,
        legal_name: seller.legalName,
        registration_number: seller.registrationNumber,
        registered_since: seller.registeredSince,
      },
      // A public attestation: nothing is selectively disclosed.
      disclosureFrame: { _sd: [] },
    },
  ])
  // Claimed by the seller itself, so the registrar binds the credential to the seller's key.
  const compact = await claimCredentialOffer(publishers as unknown as HolderAgent, credentialOffer, {
    didUrl: identity.verificationMethodId,
  })
  state.registrations[seller.key] = { compact, issuanceSessionId: issuanceSession.id }
  saveState(state)
  console.log(`  ${seller.name}: registered (${seller.registrationNumber})`)
}

async function publishSite(publishers: PublisherAgent, state: SeedState, seller: Seller, now: Date) {
  const identity = state.sellers[seller.key]
  const registration = state.registrations[seller.key]
  if (!identity || !registration) throw new Error(`${seller.name} is not registered yet`)
  const { did, verificationMethodId: kid, origin } = identity
  const sign = publisherSigner(publishers, identity.kmsKeyId)

  const card = cardBytes(seller)
  writeSite(seller, cardUrl(seller), card)
  writeSite(seller, listingsUrl(seller), published(listingsDocument(seller, now)))

  const linkage = await createDomainLinkageCredential({
    did,
    kid,
    origin,
    notBefore: now,
    expires: new Date(now.getTime() + LINKAGE_VALIDITY_MS),
    sign,
  })
  writeSite(seller, `${origin}${DID_CONFIGURATION_PATH}`, published(didConfiguration([linkage])))

  // Presented for this entry and this release of the card: a new card means a new presentation.
  const entry = unsignedEntry(seller, did, card, now)
  const { audience, nonce } = registrationPresentationTarget(entry)
  const presentation = Buffer.from(
    await publishers.sdJwtVc.present({
      sdJwtVc: registration.compact,
      presentationFrame: {},
      verifierMetadata: { audience, nonce, issuedAt: Math.floor(now.getTime() / 1000) },
    }),
    'utf8'
  )
  writeSite(seller, registrationUrl(seller), presentation)

  const signed = await signedEntry({ entry, seller, did, kid, presentation, issuedAt: now, sign })
  const catalog = published(catalogDocument([signed]))
  // ARD §5.1: consumers read both names; the same document is published at both.
  writeSite(seller, `${origin}/.well-known/ai-catalog.json`, catalog)
  writeSite(seller, `${origin}/.well-known/ard.json`, catalog)
  console.log(
    `  ${origin}  card ${entry.digest?.slice(0, 19)}…  ${seller.listings.length} listing${seller.listings.length === 1 ? '' : 's'}`
  )
}

async function suspendRegistrations(registrar: IdentityServiceClient, state: SeedState) {
  for (const seller of SELLERS.filter((candidate) => candidate.suspended)) {
    const registration = state.registrations[seller.key]
    if (!registration || registration.suspendedAt) continue
    if (!registration.issuanceSessionId) throw new Error(`no issuance session to revoke for ${seller.name}`)
    await registrar.revokeIssuanceSession(registration.issuanceSessionId)
    registration.suspendedAt = new Date().toISOString()
    saveState(state)
  }
  for (const seller of SELLERS.filter((candidate) => candidate.suspended)) {
    console.log(`  ${seller.name}: suspended at ${state.registrations[seller.key]?.suspendedAt}`)
  }
}

function printOffer(offer: string) {
  const qr = qrcode(0, 'L')
  qr.addData(offer)
  qr.make()
  console.log(qr.createASCII(1, 2))
  console.log(`  ${offer}`)
}

async function seed() {
  const ledger = ledgerFromEnv()
  const registrar = identityServiceFor('registrar')
  const bank = identityServiceFor('bank')
  const state = loadState()
  const now = new Date()

  console.log(`\n== issuers (${ledger.network}) ==`)
  await ensureIssuerDids(registrar, bank, ledger, state)
  await ensureIssuers(registrar, bank, state)

  const publishers = createPublisherAgent(ledger, publisherStorePath())
  await publishers.initialize()
  try {
    console.log('\n== sellers ==')
    await ensureSellerDids(publishers, ledger, state)

    console.log('\n== registrations ==')
    for (const seller of SELLERS) await ensureRegistration(registrar, publishers, state, seller)

    console.log(`\n== sites (${staticRoot()}) ==`)
    for (const seller of SELLERS) await publishSite(publishers, state, seller, now)
  } finally {
    await publishers.shutdown()
  }

  console.log('\n== suspensions ==')
  await suspendRegistrations(registrar, state)

  console.log(`\n== the buyer's ${BANK.credentialName} ==`)
  state.mortgageOffer = await createMortgageOffer(bank, state.bankDid as string, now)
  state.seededAt = now.toISOString()
  saveState(state)
  console.log('  scan with Heka Wallet:')
  printOffer(state.mortgageOffer)

  console.log(`\nseed complete — state in ${statePath()}`)
}

function check() {
  const state = loadState()
  const missing = [
    ...(state.registrarDid ? [] : ['registrarDid']),
    ...(state.bankDid ? [] : ['bankDid']),
    ...SELLERS.filter((seller) => !state.sellers[seller.key]).map((seller) => `sellers.${seller.key}`),
    ...SELLERS.filter((seller) => !state.registrations[seller.key]).map((seller) => `registrations.${seller.key}`),
  ]
  if (missing.length) {
    console.log(`seed incomplete, missing: ${missing.join(', ')}`)
    process.exit(1)
  }
  console.log(`seed looks complete (seeded at ${state.seededAt ?? 'unknown'})`)
}

async function main() {
  if (process.argv.includes('--check')) return check()

  if (process.argv.includes('--reset')) {
    console.log('resetting the seed state of this ledger: identities and credentials will be issued again')
    clearState()
    // The keys of the abandoned seller DIDs go with them: nothing will update those DIDs again.
    rmSync(publisherStorePath(), { force: true })
    rmSync(staticRoot(), { recursive: true, force: true })
  }

  await seed()
}

main().catch((error) => {
  console.error('[seed] FATAL', error?.response?.data ?? error?.message ?? error)
  if (process.env.SEED_DEBUG === '1') console.error(error?.stack ?? error)
  process.exit(1)
})
