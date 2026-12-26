import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

// A Kubernetes List is a single manifest. Use one template so probes, rollout
// policy and pod hardening are identical across the nine HTTP applications.
const services = {
  gateway: [3000],
  auth: [3001, 'AUTH_PASSWORD', 'JWT_SECRET'],
  user: [3002, 'PROFILE_PASSWORD'],
  borrowing: [3003, 'BORROWING_PASSWORD', 'FINE_SERVICE_TOKEN'],
  catalog: [3004, 'CATALOG_PASSWORD'],
  fine: [3005, 'FINE_PASSWORD', 'FINE_SERVICE_TOKEN', 'RABBITMQ_PASSWORD'],
  notification: [3006, 'NOTIFICATION_PASSWORD'],
  search: [3007, 'SEARCH_PASSWORD', 'RABBITMQ_PASSWORD'],
  report: [3008, 'REPORT_PASSWORD', 'RABBITMQ_PASSWORD'],
};
const workers = {
  catalog: 'relay-worker', borrowing: 'relay-worker', notification: 'consumer-worker',
};
const tag = process.env.LIBRARY_TAG || 'p10';
if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(tag)) throw new Error('Use a short lowercase release tag');
const image = name => 'library-' + name + ':' + tag;
export const images = [...Object.keys(services), 'migrate'].map(image);
export const credentials = [...new Set(Object.values(services).flatMap(([, ...keys]) => keys))];
const pod = {
  automountServiceAccountToken: false, enableServiceLinks: false, terminationGracePeriodSeconds: 20,
  securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
};
const probe = path => ({ httpGet: { path, port: 'http' }, periodSeconds: 5, timeoutSeconds: 4, failureThreshold: 3 });

function container(name, keys) {
  return {
    name, image: image(name), imagePullPolicy: 'Never',
    securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
    resources: {
      requests: { cpu: '50m', memory: '64Mi' },
      limits: { cpu: '1', memory: name === 'search' ? '768Mi' : '256Mi' },
    },
    envFrom: [{ configMapRef: { name: 'library-config' } }],
    env: keys.map(key => ({
      name: key, valueFrom: { secretKeyRef: { name: 'library-credentials', key } },
    })),
  };
}

function application([name, [port, ...keys]]) {
  const labels = { app: name };
  const containers = [{
    ...container(name, keys), ports: [{ name: 'http', containerPort: port }],
    startupProbe: { ...probe('/health/live'), failureThreshold: 36 },
    livenessProbe: probe('/health/live'), readinessProbe: probe('/health/ready'),
  }];
  if (workers[name]) {
    containers.push({
      ...container(name, [keys[0], 'RABBITMQ_PASSWORD']),
      name: workers[name], command: ['node', 'dist/' + workers[name] + '.js'],
    });
  }
  return [
    { apiVersion: 'v1', kind: 'Service', metadata: { name },
      spec: { type: 'ClusterIP', selector: labels, ports: [{ name: 'http', port, targetPort: 'http' }] } },
    { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name },
      spec: {
        replicas: 1, selector: { matchLabels: labels }, revisionHistoryLimit: 3,
        minReadySeconds: 3, progressDeadlineSeconds: 240,
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
        template: { metadata: { labels }, spec: { ...pod, containers } },
      } },
  ];
}

export const config = { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'library-config' },
  data: { LIBRARY_NETWORK: 'container', EMBEDDING_PROVIDER: 'deterministic', ANSWER_PROVIDER: 'offline' } };
export const migration = {
  apiVersion: 'batch/v1', kind: 'Job', metadata: { name: 'migrate-' + tag },
  spec: { backoffLimit: 1, activeDeadlineSeconds: 180, template: { spec: {
    ...pod, restartPolicy: 'Never',
    containers: [container('migrate', credentials.filter(key => key.endsWith('_PASSWORD') && key !== 'RABBITMQ_PASSWORD'))],
  } } },
};
export const applications = Object.entries(services).flatMap(application);
export const ports = { postgres: 5432, redis: 6379, rabbitmq: 5672, elasticsearch: 9200 };

// The disposable kind node shares a private Docker network with the four
// infrastructure containers. No host database ports or public load balancers.
export function infrastructure(addresses) {
  return Object.entries(ports).flatMap(([name, port]) => {
    if (isIP(addresses[name]) !== 4) throw new Error('Missing private IPv4 address for ' + name);
    return [
      { apiVersion: 'v1', kind: 'Service', metadata: { name },
        spec: { type: 'ClusterIP', ports: [{ name: 'tcp', port }] } },
      { apiVersion: 'discovery.k8s.io/v1', kind: 'EndpointSlice',
        metadata: { name: name + '-local', labels: { 'kubernetes.io/service-name': name, 'endpointslice.kubernetes.io/managed-by': 'library-demo' } },
        addressType: 'IPv4', ports: [{ name: 'tcp', port, protocol: 'TCP' }],
        endpoints: [{ addresses: [addresses[name]], conditions: { ready: true } }] },
    ];
  });
}

export const list = items => ({ apiVersion: 'v1', kind: 'List', items });
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(list([config, migration, ...applications]), null, 2));
}
