// The parts of scripts/install-test.mjs that decide what a newcomer is told to do: reading the README's steps, the Node
// version, and the environment the clone's commands get. The install itself is run with `npm run test:install`, and
// that it fails when it should with `npm run test:install:cases`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { shellBlock, readSteps, cloneOf, wrongPort, nodeIsEnough, cleanEnv } from '../../scripts/install-test.mjs';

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
    start: 'npm run dev', url: 'http://localhost:5173', node: '22.13', production: 'npm run build && npm start',
    ports: [{ text: 'http://localhost:5173', port: '5173', of: 'page' }, { text: 'API on :3000', port: '3000', of: 'server' }, { text: ':3000', port: '3000', of: 'server' }],
  });
});

test('other ways to write the same steps are read the same', () => {
  const same = (from, to) => { const r = README.replace(from, to); assert.notEqual(r, README); assert.deepEqual(readSteps(r), readSteps(README)); };
  same('cd tool\nnpm install', 'cd tool && npm install');
  same('**Production:** ', '**Production**: ');
  assert.equal(readSteps(README.replace('22.13 or', '24 or')).node, '24');
});

test('a port that the README names must be the one its sentence is about', () => {
  const said = (from, to) => { const r = README.replace(from, to); assert.notEqual(r, README); return wrongPort(readSteps(r).ports, { page: '5173', server: '3000' }); };
  const add = (sentence) => said('Node 22.13', `${sentence} Node 22.13`);
  for (const right of ['Then open http://localhost:5173.', 'Then open http://localhost:5173/?project=1.', 'Run `adb reverse tcp:5173 tcp:5173`, or open https://<your-ip>:5173.', 'Try `curl http://localhost:3000/api/projects`.', 'With the server on `:3000`:', 'API on http://localhost:3000, page on http://localhost:5173.', 'The API server on http://localhost:3000 answers.', 'Vite dev server on http://localhost:5173.', 'It listens on port 3000.']) assert.equal(add(right), null, right);
  assert.match(add('Then open http://localhost:5174.'), /says "http:\/\/localhost:5174" for the page; the page is on port 5173 and the server on 3000/);
  assert.match(add('Then open http://localhost:3000.'), /"http:\/\/localhost:3000" for the page/);
  assert.match(add('Then open the server at http://localhost:3000.'), /for the page/);
  assert.match(add('The API server on http://localhost:5173 answers.'), /for the server/);
  assert.match(add('Then open http://localhost.'), /"http:\/\/localhost" for the page/);
  assert.match(add('Open https://<your-ip>:3000 there.'), /for the page/);
  assert.match(add('Try `curl http://localhost:5173/api/projects`.'), /for the server/);
  assert.match(add('Run `adb reverse tcp:8080 tcp:8080`.'), /says ":8080"; the page/);
  assert.match(add('It listens on port 8080.'), /says "port 8080"; the page/);
  assert.match(said('API on :3000', 'API on :5173'), /"API on :5173" for the server/);
  assert.match(said('page on http://localhost:5173', 'page on http://localhost:3000'), /for the page/);
  assert.match(said('everything on `:3000`', 'everything on `:5173`'), /":5173" for the server/);   // in production one process serves both
  assert.match(said('everything on `:3000`', 'everything on http://localhost:5173'), /for the server/);
});

test('the server\'s address in a comment is not the one to open', () => {
  const block = (comment) => shellBlock(`\`\`\`sh\nnpm run dev   # ${comment}\n\`\`\``).url;
  assert.equal(block('API on http://localhost:3000, page on http://localhost:5173'), 'http://localhost:5173');
  for (const only of ['API on http://localhost:3000', 'api on http://localhost:3000', 'API server at `http://localhost:3000`']) assert.equal(block(only), null, only);
});

test('the address and the folder of a clone command', () => {
  const url = 'https://example.org/a/tool.git';
  assert.deepEqual(cloneOf(`git clone ${url}`), { url, folder: 'tool' });
  assert.deepEqual(cloneOf(`git clone --depth 1 ${url} here`), { url, folder: 'here' });
  assert.deepEqual(cloneOf('git clone git@example.org:a/tool.git'), { url: 'git@example.org:a/tool.git', folder: 'tool' });
  assert.equal(cloneOf('git clone'), null);
});

test('a README that leaves a step out is refused, and the message names what is missing', () => {
  const without = (from, to = '') => { const r = README.replace(from, to); assert.notEqual(r, README); return () => readSteps(r); };
  assert.throws(without('## Run it', '## Running'), /README: no section "## Run it"/);
  assert.throws(without(/git clone .*\n/), /README: no "git clone" step/);
  assert.throws(without(' on http://localhost:5173'), /README: .* no address to open/);
  assert.throws(without('Node 22.13 or newer.'), /README: .* version of Node/);
  assert.throws(without('https://example.org/a/tool.git'), /README: no address in "git clone"/);
  assert.throws(without('**Production:**', 'Production:'), /README: no production command/);
  for (const key of ['git@example.org:a/tool.git', 'ssh://git@example.org/a/tool.git']) assert.throws(without('https://example.org/a/tool.git', key), /README: .* works only with a key/);
  assert.throws(without(/```sh\ngit clone[\s\S]*?```\n/), /README: no commands under "Run it"/);
});

test('the Node version is compared as numbers', () => {
  assert.equal(nodeIsEnough('22.13.0', '22.13'), true);
  assert.equal(nodeIsEnough('22.9.0', '22.13'), false);
  assert.equal(nodeIsEnough('24.0.0', '22.13'), true);
  assert.equal(nodeIsEnough('9.99.0', '22.13'), false);
  assert.equal(nodeIsEnough('24.0.0', '24'), true);
});

test('the clone does not get this checkout\'s tools, settings, repository or home folder', () => {
  const env = cleanEnv({ PATH: '/repo/node_modules/.bin:/opt/node/bin', HOME: '/home/me', LANG: 'en', GIT_DIR: '/repo/.git', SSH_AUTH_SOCK: '/s', npm_config_cache: '/c', NODE_PATH: '/n', GLOSSY_DATA: '/d', HTTPS: '1', PORT: '3000', API_PORT: '1', VITE_PORT: '2' }, '/empty', '/only');
  assert.deepEqual(env, { PATH: '/only:/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/empty', LANG: 'en', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' });
});
