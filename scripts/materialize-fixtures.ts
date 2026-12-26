import { rmSync } from 'node:fs'
import { writeVault } from '../tests/support/fixture-vault'

rmSync('fixtures/vault', { recursive: true, force: true })
writeVault('fixtures/vault')
console.log('Wrote fixtures/vault')
