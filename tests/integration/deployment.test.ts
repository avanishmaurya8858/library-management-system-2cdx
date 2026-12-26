import { execFileSync } from 'node:child_process';
import { ports } from '@library/contracts';

type Config = Record<string, {
  ports?: { host_ip: string; published: string }[];
  environment?: Record<string, string>; healthcheck?: object; image: string;
}>;

it.each(['minimal', 'full'])('resolves the real %s Compose profile with private dependencies', profile => {
  // Never print the resolved environment. Compose expands local credentials.
  const result = execFileSync('docker', [
    'compose', '-f', 'compose.yaml', '-f', 'compose.stack.yaml', '--profile', profile, 'config', '--format', 'json',
  ], { encoding: 'utf8', timeout: 25000, env: { ...process.env, COMPOSE_PROFILES: profile, LIBRARY_TAG: 'test' } });
  const services: Config = JSON.parse(result).services;
  const common = ['gateway', 'auth', 'catalog', 'borrowing', 'fine'];
  const apps = profile === 'minimal' ? common : Object.keys(ports);
  expect(Object.keys(services).filter(key => key in ports).sort()).toEqual(apps.sort());
  for (const name of apps) {
    expect(services[name]!.image).toBe('library-' + name + ':test');
    expect(services[name]!.healthcheck).toBeDefined();
    expect(Object.keys(services[name]!.environment ?? {})).not.toContain('POSTGRES_PASSWORD');
  }
  const published = Object.entries(services).filter(([, value]) => value.ports?.length);
  expect(published.map(([name]) => name).sort()).toEqual(
    profile === 'minimal' ? ['gateway'] : ['gateway', 'grafana', 'prometheus'],
  );
  for (const [, value] of published) expect(value.ports!.every(p => p.host_ip === '127.0.0.1')).toBe(true);
  expect(Object.keys(services)).toEqual(expect.arrayContaining(['postgres', 'redis', 'rabbitmq', 'loan-relay']));
  expect('elasticsearch' in services).toBe(profile === 'full');
  expect('migrate' in services).toBe(false);
}, 30000);
