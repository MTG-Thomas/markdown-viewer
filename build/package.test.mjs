import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const build = dirname(fileURLToPath(import.meta.url))
const components = readdirSync(build).filter(name => existsSync(join(build, name, 'build.sh'))).sort()
const assets = ['background', 'content', 'icons', 'options', 'popup'].map(dir => dir + '/sample')
const unpacked = ['themes/old', 'vendor/old', 'manifest.json']
const archive = 'markdown-viewer.zip'

function run(t, args, expectedStatus, failure = '') {
  const root = mkdtempSync(join(tmpdir(), 'markdown viewer '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = name => join(root, name)
  const read = name => readFileSync(path(name), 'utf8')
  function write(name, contents) {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), contents, { mode: 0o700 })
  }

  for (const name of [...assets, ...unpacked, archive, 'LICENSE', 'manifest.chrome.json', 'manifest.firefox.json']) {
    write(name, name)
  }
  write('build/tmp/markdown-viewer/unrelated', 'keep')
  copyFileSync(join(build, 'package.sh'), path('build/package.sh'))
  for (const name of components) {
    const script = name + '/build.sh'
    if (name === 'marked' || name === 'themes') {
      mkdirSync(path('build/' + name))
      copyFileSync(join(build, script), path('build/' + script))
    } else {
      write('build/' + script, 'basename "$(dirname "$0")" >> "$LOG"\n')
    }
  }

  // Exercise the real install fallback, compiler, theme and cleanup commands offline.
  write('bin/npm', `#!/bin/sh
    [ "$1" = i ] || exit 1
    basename "$PWD" >> "$LOG"
    mkdir node_modules || exit 99
    [ "$FAIL" != install ] || exit 41
  `)
  write('bin/npx', `#!/bin/sh
    [ "$FAIL" != "$1" ] || exit 42
    case "$1" in
      rollup) echo compiled > tmp/marked.js ;;
      terser) cat tmp/marked.js ;;
      csso) exit 0 ;;
      *) exit 99 ;;
    esac
  `)
  write('bin/git', '#!/bin/sh\nmkdir cleanrmd\n')
  write('bin/node', '#!/bin/sh\necho "$2" > ../../themes/browser.css\n')
  if (failure) {
    write('bin/zip', '#!/bin/sh\nset -e\necho zip >> "$LOG"\necho partial > "$2"\nexit 43\n')
  }
  write('events', '')
  const before = readdirSync(root)
  const beforeBuild = readdirSync(path('build'))
  const result = spawnSync('sh', ['build/package.sh', ...args], {
    cwd: root, encoding: 'utf8', timeout: 10000,
    env: { PATH: path('bin') + ':' + process.env.PATH, TMPDIR: root, LOG: path('events'), FAIL: failure },
  })
  assert.ifError(result.error)
  assert.equal(result.status, expectedStatus, result.stderr)
  assert.deepEqual(readdirSync(root), before.filter(name => !failure || name !== archive))
  assert.deepEqual(readdirSync(path('build')), beforeBuild)
  assert.equal(read('build/tmp/markdown-viewer/unrelated'), 'keep')
  for (const name of ['marked/node_modules', 'marked/tmp', 'themes/node_modules', 'themes/cleanrmd']) {
    assert.equal(existsSync(path('build/' + name)), false, name)
  }
  return { read, zip: path(archive), stderr: result.stderr, events: read('events').trim().split('\n').filter(Boolean) }
}

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} builds the unpacked extension and its ZIP layout`, t => {
    const { read, events, zip } = run(t, [browser], 0)
    assert.deepEqual(events.sort(), components)
    const prefix = browser === 'chrome' ? 'markdown-viewer/' : ''
    const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' })
    const entries = unzip('-Z1', zip).trim().split('\n').filter(name => !name.endsWith('/'))
    const expected = [...assets, 'LICENSE', 'manifest.json', 'themes/browser.css', 'vendor/marked.min.js']
    assert.deepEqual(entries.sort(), expected.map(name => prefix + name).sort())
    assert.equal(read('manifest.json'), `manifest.${browser}.json`)
    assert.equal(read('themes/browser.css'), browser + '\n')
    assert.equal(read('vendor/marked.min.js'), 'compiled\n')
    for (const name of expected) assert.equal(unzip('-p', zip, prefix + name), read(name))
  })

  for (const [failure, status, last] of [
    ['install', 41, 'marked'], ['rollup', 42, 'marked'], ['csso', 42, 'themes'], ['zip', 43, 'zip'],
  ]) {
    test(`${browser} stops and cleans up on ${failure} failure`, t => {
      const { read, events, stderr } = run(t, [browser], status, failure)
      assert.equal(events.at(-1), last)
      if (failure !== 'zip') assert.match(stderr, new RegExp(last))
      for (const name of unpacked) assert.equal(read(name), name)
    })
  }
}

for (const args of [[], [''], ['safari'], ['chrome', 'firefox']]) {
  test(`rejects ${JSON.stringify(args)} before touching outputs`, t => {
    const { read, events, stderr } = run(t, args, 2)
    assert.match(stderr, /chrome.*firefox/)
    assert.deepEqual(events, [])
    for (const name of [...unpacked, archive]) assert.equal(read(name), name)
  })
}
