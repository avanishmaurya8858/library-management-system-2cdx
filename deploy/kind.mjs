// Only the disposable, single-node kind rehearsal in docs/demo.md.
// Use the kubeconfig returned by that local node. Never read the user's context.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { applications, config, credentials, images, infrastructure, list, migration, ports } from './kubernetes.mjs';

const [name, action] = process.argv.slice(2);
if (!/^lib10-[a-z0-9]{4,15}$/.test(name) || !['load', 'install', 'check'].includes(action)) {
  throw new Error('Expected a dedicated lib10-<suffix> cluster and load, install or check');
}
const project = process.env.COMPOSE_PROJECT_NAME;
if (!/^library-[a-z0-9-]+$/.test(project ?? '')) throw new Error('Set an isolated COMPOSE_PROJECT_NAME');
const root = '.local/' + name;
mkdirSync(root, { recursive: true });

const read = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 45000 }).trim();
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit', timeout: 600000 });
const node = name + '-control-plane';
if (read('kind', 'get', 'nodes', '--name', name) !== node) throw new Error('Expected one local kind node');
const kube = read('kind', 'get', 'kubeconfig', '--name', name);
if (!/server: https:\/\/127\.0\.0\.1:\d+\s/.test(kube)) throw new Error('Expected loopback Kubernetes endpoint');
const file = root + '/config';
writeFileSync(file, kube + '\n', { mode: 0o600 });
const scope = ['--kubeconfig', file, '--context', 'kind-' + name, '--namespace', 'library'];
const kubectl = (...args) => run('kubectl', ...scope, ...args);
const get = (...args) => JSON.parse(read('kubectl', ...scope, 'get', ...args, '-o', 'json'));
function apply(resource, dry = false) {
  const secret = resource.kind === 'Secret';
  try {
    execFileSync('kubectl', [...scope, 'apply', '--server-side', '--validate=strict',
      ...(dry ? ['--dry-run=server'] : []), '-f', '-'], {
      input: JSON.stringify(resource), timeout: 60000, stdio: ['pipe', 'inherit', secret ? 'pipe' : 'inherit'],
    });
  } catch {
    throw new Error('Could not apply ' + resource.kind);
  }
}

if (action === 'load') {
  const archive = root + '/images.tar';
  run('docker', 'image', 'save', '-o', archive, ...images);
  run('kind', 'load', 'image-archive', archive, '--name', name);
}
if (action === 'install') {
  const network = project + '_default';
  const networks = id => JSON.parse(read('docker', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', id));
  const addresses = {};
  for (const service of Object.keys(ports)) {
    const id = read('docker', 'compose', '-f', 'compose.yaml', '-f', 'compose.stack.yaml', '--profile', 'full', 'ps', '-q', service);
    addresses[service] = networks(id)[network].IPAddress;
  }
  if (!networks(node)[network]) run('docker', 'network', 'connect', network, node);
  apply({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'library' } });
  const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env };
  const data = {};
  for (const key of credentials) {
    if (!env[key]) throw new Error('Missing ' + key);
    data[key] = Buffer.from(env[key]).toString('base64');
  }
  const dependencies = [config, ...infrastructure(addresses)];
  apply(list([...dependencies, migration, ...applications]), true);
  apply(list(dependencies));
  apply({ apiVersion: 'v1', kind: 'Secret', metadata: { name: 'library-credentials' }, data });
  apply(migration);
  kubectl('wait', '--for=condition=complete', 'job/' + migration.metadata.name, '--timeout=200s');
  apply(list(applications));
  kubectl('wait', '--for=condition=Available', 'deployment', '--all', '--timeout=260s');
}
if (action === 'check') {
  const target = 'deployment/catalog';
  const ready = () => kubectl('rollout', 'status', target, '--timeout=200s');
  const smoke = () => kubectl('exec', 'deployment/gateway', '--', 'node', '-e',
    "fetch('http://gateway:3000/v1/books/b01',{signal:AbortSignal.timeout(6000)}).then(r=>r.json()).then(b=>{require('assert').equal(b.title,'The Last Copy');console.log('PASS Gateway to Catalog',b.id)})");
  kubectl('rollout', 'restart', target);
  ready();
  smoke();
  const patch = [{ op: 'replace', path: '/spec/template/spec/containers/0/readinessProbe/httpGet/path', value: '/missing' }];
  kubectl('patch', target, '--type=json', '-p', JSON.stringify(patch));
  try {
    let failed = false;
    for (let attempt = 0; attempt < 35; attempt++) {
      const pods = get('pods', '-l', 'app=catalog').items;
      const bad = pods.find(p => p.spec.containers[0].readinessProbe.httpGet.path === '/missing');
      if (bad && bad.status.containerStatuses?.[0]?.ready === false &&
          get('events', '--field-selector', 'involvedObject.name=' + bad.metadata.name).items
            .some(event => event.reason === 'Unhealthy' && event.message.includes('404'))) {
        failed = true;
        break;
      }
      await sleep(1500);
    }
    if (!failed) throw new Error('Did not observe a real failed readiness probe');
    console.log('PASS new Catalog failed readiness with HTTP 404');
    smoke();
  } finally {
    kubectl('rollout', 'undo', target);
    ready();
  }
  if (get(target).spec.template.spec.containers[0].readinessProbe.httpGet.path !== '/health/ready') {
    throw new Error('Readiness probe was not restored');
  }
  smoke();
  kubectl('get', 'deployments');
}
