import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/**
 * Signs, notarizes and staples the disk image, so macOS trusts the download itself and not only the app inside.
 * Stapling changes the file, so its line leaves latest-mac.yml: updates use the .zip.
 * Usage: node scripts/notarize-dmg.mjs <dmg> <latest-mac.yml>, with CSC_NAME and Apple credentials set.
 */
export function notarizeDmg(dmg, feed, env = process.env) {
  const credentials = env.APPLE_API_KEY
    ? ['--key', env.APPLE_API_KEY, '--key-id', env.APPLE_API_KEY_ID, '--issuer', env.APPLE_API_ISSUER]
    : env.APPLE_KEYCHAIN_PROFILE
    ? ['--keychain-profile', env.APPLE_KEYCHAIN_PROFILE]
    : ['--apple-id', env.APPLE_ID, '--password', env.APPLE_APP_SPECIFIC_PASSWORD, '--team-id', env.APPLE_TEAM_ID]
  step('codesign', ['--force', '--timestamp', '--sign', `Developer ID Application: ${env.CSC_NAME}`, dmg])
  step('xcrun', ['notarytool', 'submit', dmg, '--wait', ...credentials])
  // staple fails when Apple did not accept the image, whatever notarytool exited with
  step('xcrun', ['stapler', 'staple', dmg])
  step('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose', dmg])
  writeFileSync(feed, readFileSync(feed, 'utf8').replace(/ {2}- url: \S+\.dmg\n(?: {4}.*\n)+/, ''))
}

function step(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  // The arguments may hold a password, so the message names only the command
  if (result.status !== 0) throw new Error(`${command} ${args[0]} exited ${result.status ?? 'signal'}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) notarizeDmg(process.argv[2], process.argv[3])
