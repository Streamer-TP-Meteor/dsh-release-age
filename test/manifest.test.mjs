import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = name => readFileSync(join(root, name), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('manifest declares the bundle, the client entry and the compatibility floor', () => {
  assert.equal(pkg.name, 'dsh-release-age')
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, 'src/index.js')
  assert.equal(pkg.exports['.'], './src/index.js')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.engines.dsh, '>=0.2.2-rc.1')
  assert.match(pkg.engines.node, /\^22\.19\.0/)
  assert.equal(pkg.dependencies, undefined, 'no runtime dependencies')
  assert.equal(pkg.devDependencies, undefined, 'tests use node:test only')

  for (const file of [pkg.main, pkg.exports['./client'], pkg.dsh.bundle.patch]) {
    assert.ok(existsSync(join(root, file)), `${file} exists`)
  }
})

test('the bundle patch inserts the host row named like the package', () => {
  const patch = read(pkg.dsh.bundle.patch)
  assert.match(patch, /- insert:/)
  assert.match(patch, /id: +release-age/)
  assert.match(patch, /name: +dsh-release-age/)
})

test('the licence file, README and changelog ship with the package metadata', () => {
  assert.match(read('LICENSE'), /^MIT License/)
  assert.ok(read('README.md').length > 500)
  assert.match(read('CHANGELOG.md'), /## \[0\.3\.0\]/)
  assert.match(read('CHANGELOG.md'), /## \[0\.2\.0\]/)
  for (const file of ['README.md', 'CHANGELOG.md', 'SECURITY.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(file), `${file} is in the published files list`)
  }
})
