/**
 * Capture a real mortgage pre-approval presentation from the live Identity Service.
 *
 * Fixtures come from the live service (CLAUDE.md): the decoder and the relying party's policy are
 * tested against a presentation Heka actually verified, not one invented in a test. This creates a
 * verification session in the first seller's wallet with the DCQL query the seller agents send,
 * presents the bank's credential from the simulated holder, reads the verified session back and
 * writes the presentation to src/core/__tests__/fixtures/mortgage-presentation.sd-jwt. Needs Heka
 * and a complete seed.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import * as dotenv from 'dotenv'

import { identityServiceFor } from '../shared/identity-service'
import { mortgageDcqlQuery, readPresentedCredential } from '../shared/presented-credential'
import { SimulatedWallet } from '../shared/simulated-wallet'

dotenv.config()

const FIXTURE = resolve(process.cwd(), 'src/core/__tests__/fixtures/mortgage-presentation.sd-jwt')

async function main() {
  // A seller agent's wallet verifies, as in the demo; the pre-approval comes from the bank's.
  const verifier = identityServiceFor('seller-one')
  const verifierDid = await verifier.prepareWallet()

  const { verificationSession, authorizationRequest } = await verifier.createVerificationSession({
    publicVerifierId: verifierDid,
    requestSigner: { method: 'did', did: verifierDid },
    dcql: { query: mortgageDcqlQuery() },
  })
  console.log(`[capture] session ${verificationSession.id}`)

  const wallet = new SimulatedWallet(identityServiceFor('bank'))
  await wallet.initialize()
  await wallet.present(authorizationRequest)
  console.log('[capture] presented by the simulated holder')

  // Verification is asynchronous on Heka's side; poll briefly rather than trust the submit.
  let record = await verifier.getVerificationSession(verificationSession.id)
  for (let attempt = 0; attempt < 20 && record.state !== 'ResponseVerified'; attempt++) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 500))
    record = await verifier.getVerificationSession(verificationSession.id)
  }
  if (record.state !== 'ResponseVerified') throw new Error(`session did not verify (state ${record.state})`)

  const raw = record.authorizationResponsePayload?.vp_token
  console.log(`[capture] vp_token: ${JSON.stringify(raw).slice(0, 80)}…`)
  // The seller agents' reader: the DCQL form (keyed by credential query id), exactly one presentation.
  const compact = readPresentedCredential(record).vpToken

  mkdirSync(dirname(FIXTURE), { recursive: true })
  writeFileSync(FIXTURE, `${compact}\n`)
  console.log(`[capture] sharedAttributes: ${JSON.stringify(record.sharedAttributes)}`)
  console.log(`[capture] wrote ${FIXTURE} (${compact.length} chars, ${compact.split('~').length - 1} separators)`)

  await wallet.shutdown()
}

main().catch((error) => {
  console.error('[capture] FATAL', error?.response?.data ?? error?.message ?? error)
  process.exit(1)
})
