// The parts of scripts/install-test.mjs that decide what a newcomer is told to do: reading the README's steps, the Node
// version, and the environment the clone's commands get. The install itself is run with `npm run test:install`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSteps, nodeIsEnough, cleanEnv } from '../../scripts/install-test.mjs';

const README = `# A tool

## Before

\`\`\`sh
echo not this one
\`\`\`

## Run it

\`\`\`sh
git clone https://example.org/a/tool.git
cd tool
npm install
npm run dev        # API on :3000, page on http://localhost:5173
\`\`\`

Node 22.13 or newer.

**Production:** \`npm run build && npm start\` serves everything on \`:3000\`.

## Testing

\`\`\`sh
npm test
\`\`\`
`;

test('the steps are the commands under "Run it", without their comments, and the last one starts the server', () => {
  assert.deepEqual(readSteps(README), {
    setup: ['git clone https://example.org/a/tool.git', 'cd tool', 'npm install'],
    start: 'npm run dev', url: 'http://localhost:5173', node: [22, 13], production: 'npm run build && npm start',
  });
});

test('a README that leaves a step out is refused, and the message names what is missing', () => {
  const without = (from, to = '') => { const r = README.replace(from, to); assert.notEqual(r, README); return () => readSteps(r); };
  assert.throws(without('## Run it', '## Running'), /README: no section "## Run it"/);
  assert.throws(without(/git clone .*\n/), /README: no "git clone" step/);
  assert.throws(without(' on http://localhost:5173'), /README: .* no address to open/);
  assert.throws(without('Node 22.13 or newer.'), /README: .* version of Node/);
  assert.throws(without(/```sh\ngit clone[\s\S]*?```\n/), /README: no commands under "Run it"/);
});

test('the Node version is compared as numbers', () => {
  assert.equal(nodeIsEnough('22.13.0', [22, 13]), true);
  assert.equal(nodeIsEnough('22.9.0', [22, 13]), false);
  assert.equal(nodeIsEnough('24.0.0', [22, 13]), true);
  assert.equal(nodeIsEnough('9.99.0', [22, 13]), false);
});

test('the clone does not get this checkout\'s tools, settings or home folder', () => {
  const env = cleanEnv({ PATH: '/usr/bin:/repo/node_modules/.bin:/opt/node/bin', HOME: '/home/me', LANG: 'en', npm_config_cache: '/c', NODE_PATH: '/n', GLOSSY_DATA: '/d', HTTPS: '1', PORT: '3000', API_PORT: '1', VITE_PORT: '2' }, '/empty');
  assert.deepEqual(env, { PATH: '/usr/bin:/opt/node/bin', HOME: '/empty', LANG: 'en' });
});
