// Builds the realm this demo's Keycloak imports (the keycloak-realm job of docker-compose.yml): the
// platform realm of heka-sso-service/keycloak, which the root Compose imports as well, plus the demo's
// clients and their service accounts from demo-realm.json, one per party (src/shared/heka-auth.ts).
//
// The service accounts have fixed ids. The Identity Service derives a wallet from the token's subject,
// role and org_id, and Keycloak in dev mode keeps no data, so a re-imported realm must give every party
// the same wallet again.
//
// The clients carry development secrets, as the platform realm's do; HEKA_CLIENT_SECRET_<PARTY> in the
// environment (e.g. HEKA_CLIENT_SECRET_SELLER_ONE) replaces one.
//
//   node prepare-realm.mjs <platform realm> <demo-realm.json> <output realm file>

import { readFileSync, writeFileSync } from 'node:fs'

const [platformRealmFile, demoFile, outFile] = process.argv.slice(2)
if (!outFile) throw new Error('usage: node prepare-realm.mjs <platform realm> <demo-realm.json> <output realm file>')

const realm = JSON.parse(readFileSync(platformRealmFile, 'utf8'))
const demo = JSON.parse(readFileSync(demoFile, 'utf8'))

// The heka login theme is a jar built by the root Compose (keycloak-theme-builder), which this demo does
// not build; without the setting Keycloak uses its own theme instead of logging a missing theme on every page.
delete realm.loginTheme

for (const client of demo.clients) {
  if (realm.clients.some((c) => c.clientId === client.clientId)) {
    throw new Error(`The platform realm already has a client '${client.clientId}'`)
  }
  const party = client.clientId.replace(/^a2a-real-estate-/, '')
  const override = process.env[`HEKA_CLIENT_SECRET_${party.toUpperCase().replace(/-/g, '_')}`]
  realm.clients.push(override ? { ...client, secret: override } : client)
}

for (const user of demo.users) {
  if (realm.users.some((u) => u.username === user.username || u.id === user.id)) {
    throw new Error(`The platform realm already has a user '${user.username}' or id ${user.id}`)
  }
  realm.users.push(user)
}

writeFileSync(outFile, JSON.stringify(realm, null, 2))
console.log(
  `prepare-realm: realm '${realm.realm}' written to ${outFile}, with client(s) ${demo.clients
    .map((c) => c.clientId)
    .join(', ')}`
)
