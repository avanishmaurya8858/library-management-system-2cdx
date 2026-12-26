import { execFileSync } from 'node:child_process';
import { bindHost, localUrl, networkHost, ports, type Service } from '@library/contracts';

it('enables DNS and wildcard listeners only with an explicit container setting', () => {
  const previous = process.env.LIBRARY_NETWORK;
  try {
    for (const mode of ['local', 'unknown', 'container']) {
      process.env.LIBRARY_NETWORK = mode;
      const internal = mode === 'container';
      expect(bindHost()).toBe(internal ? '0.0.0.0' : '127.0.0.1');
      expect(networkHost('postgres')).toBe(internal ? 'postgres' : '127.0.0.1');
      for (const name of Object.keys(ports) as Service[]) {
        expect(localUrl(name)).toBe('http://' + (internal ? name : '127.0.0.1') + ':' + ports[name]);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.LIBRARY_NETWORK;
    else process.env.LIBRARY_NETWORK = previous;
  }
});

type Resource = { kind: string; metadata: { name: string }; spec: {
  type: string; ports: { port: number }[];
  strategy: { rollingUpdate: { maxUnavailable: number } };
  template: { spec: {
    securityContext: { runAsNonRoot: boolean };
    containers: {
      image: string; env: { name: string; valueFrom: { secretKeyRef: { key: string } } }[];
      securityContext: { readOnlyRootFilesystem: boolean };
      ports: { containerPort: number }[];
      readinessProbe: { httpGet: { path: string } }; livenessProbe: { httpGet: { path: string } };
      resources: { requests: object; limits: object };
    }[];
  } };
} };

it('renders every private service, probe, worker and scoped secret with one migration Job', () => {
  const { items }: { items: Resource[] } = JSON.parse(execFileSync(process.execPath, ['deploy/kubernetes.mjs'], {
    encoding: 'utf8', timeout: 10000, env: { ...process.env, LIBRARY_TAG: 'test' },
  }));
  expect(items.filter(r => r.kind === 'Job')).toHaveLength(1);
  expect(items.filter(r => r.kind === 'Secret')).toHaveLength(0);
  const deployments = items.filter(r => r.kind === 'Deployment');
  expect(deployments).toHaveLength(9);
  for (const [name, port] of Object.entries(ports)) {
    const service = items.find(r => r.kind === 'Service' && r.metadata.name === name)!;
    const deployment = deployments.find(r => r.metadata.name === name)!;
    expect(service.spec.type).toBe('ClusterIP');
    expect(service.spec.ports[0]!.port).toBe(port);
    expect(deployment.spec.strategy.rollingUpdate.maxUnavailable).toBe(0);
    const pod = deployment.spec.template.spec;
    expect(pod.securityContext.runAsNonRoot).toBe(true);
    expect(pod.containers).toHaveLength(['catalog', 'borrowing', 'notification'].includes(name) ? 2 : 1);
    const api = pod.containers[0]!;
    expect(api.ports[0]!.containerPort).toBe(port);
    expect(api.readinessProbe.httpGet.path).toBe('/health/ready');
    expect(api.livenessProbe.httpGet.path).toBe('/health/live');
    for (const container of pod.containers) {
      expect(container.image).toBe('library-' + name + ':test');
      expect(container.securityContext.readOnlyRootFilesystem).toBe(true);
      expect(container.resources.limits).toHaveProperty('memory');
      expect(container.resources.requests).toHaveProperty('cpu');
      const keys = container.env.map(e => e.valueFrom.secretKeyRef.key);
      expect(keys).toEqual(container.env.map(e => e.name));
      expect(keys).not.toContain('POSTGRES_PASSWORD');
      if (name !== 'auth') expect(keys).not.toContain('JWT_SECRET');
      if (name === 'gateway') expect(keys).toEqual([]);
    }
  }
});
