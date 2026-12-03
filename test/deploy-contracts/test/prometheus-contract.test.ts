// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Drift guard for Istio mesh metric collection.
 *
 * The ambient profile enables mesh telemetry on its own — `defaultProviders.
 * metrics: [prometheus]`, and every mesh pod ships prometheus.io/* annotations
 * (ztunnel :15020, istiod + istio-cni :15014). What was missing for a long time
 * was the collection side: the only pod-discovery job was namespace-scoped to
 * `pipeline-builder`, so istio-system was never scraped and several hundred
 * live `istio_tcp_*` series — the mesh topology plus mTLS coverage — were simply
 * discarded. Nothing failed; the data just never arrived.
 *
 * These assertions pin both halves of the fix across every kubernetes target,
 * because each half is silent when absent.
 */

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { K8S_TARGETS, REPO_ROOT, read } from '../src/index.js';


/** Every target that runs Prometheus against an Istio ambient mesh. */


describe.each(K8S_TARGETS)('istio mesh metrics — %s', (target) => {
  const promCfg = read(`${target}/config/prometheus/prometheus.yml`);
  const netpol = read(`${target}/k8s/networkpolicy.yaml`);

  it('scrapes the istio-system namespace', () => {
    expect(promCfg).toContain("job_name: 'istio-mesh'");
    // The job must target istio-system — the mesh components live there, and
    // the app job deliberately does not look outside pipeline-builder.
    const job = promCfg.slice(promCfg.indexOf("job_name: 'istio-mesh'"));
    expect(job).toContain('istio-system');
  });

  it('keeps the annotation-based discovery contract the mesh pods satisfy', () => {
    const job = promCfg.slice(promCfg.indexOf("job_name: 'istio-mesh'"));
    // ztunnel/istiod/istio-cni carry prometheus.io/scrape + /port; the job has
    // to honour both or it silently scrapes the wrong port (or nothing).
    expect(job).toContain('__meta_kubernetes_pod_annotation_prometheus_io_scrape');
    expect(job).toContain('__meta_kubernetes_pod_annotation_prometheus_io_port');
  });

  it('grants prometheus egress to the mesh metrics ports', () => {
    // Without this the scrape is dropped wherever NetworkPolicy is enforced:
    // allow-internal-egress is same-namespace only, and nothing else covers
    // 15020/15014. Note kindnet (minikube/ec2) does not enforce policy, so this
    // failure would appear ONLY on eks — hence the guard.
    expect(netpol).toContain('allow-prometheus-mesh-scrape');
    const policy = netpol.slice(netpol.indexOf('allow-prometheus-mesh-scrape'));
    expect(policy).toContain('15020'); // ztunnel
    expect(policy).toContain('15014'); // istiod + istio-cni
  });

  it('alerts on plaintext traffic between meshed workloads', () => {
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    expect(rules).toContain('alert: MeshMTLSDegraded');
    const rule = rules.slice(rules.indexOf('alert: MeshMTLSDegraded'));
    // The scoping predicates are the whole rule — without them this pages on
    // ingress traffic, kubelet probes and our own istio-system scrape, all of
    // which are legitimately not mTLS. Behaviour is proven separately by the
    // promtool unit tests in
    // deploy/local/minikube/config/prometheus/alert-rules.test.yml.
    expect(rule).toContain('reporter="destination"');
    expect(rule).toContain('source_workload!="unknown"');
    expect(rule).toContain('source_workload_namespace="pipeline-builder"');
    expect(rule).toContain('destination_workload_namespace="pipeline-builder"');
  });

  it('alerts on refused internal-route calls and on service tokens that will not verify', () => {
    // The two failure modes per-service signing introduces, and neither is
    // visible in any other signal: a refused internal call is a 403 the CALLER
    // may swallow, and an unverifiable service token is a 401 on a background
    // hop. Without these, a half-finished key rotation (private key rolled out
    // before the bundle) looks like nothing at all.
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    expect(rules).toContain('alert: InternalRouteRefused');
    expect(rules).toContain('internal_route_refused_total');
    expect(rules).toContain('alert: ServiceTokenVerifyFailing');
    expect(rules).toContain('service_token_verify_total{result!="ok"}');
    // `subject_mismatch` — a valid signature from the WRONG service — must page,
    // so the rule may not filter results down to the benign ones.
    expect(rules.slice(rules.indexOf('alert: ServiceTokenVerifyFailing'))).toContain('severity: critical');
  });

  it('alerts when a scraped service stops responding', () => {
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    // Every other rule needs the service alive enough to emit the metric it
    // alerts on, so a crashlooping or hung pod tripped nothing at all.
    expect(rules).toContain('alert: ServiceDown');
    expect(rules).toContain('up{job=~"kubernetes-pods|kube-state-metrics|nginx"} == 0');
  });

  it('scrapes the observability stack itself', () => {
    // Without these, a Loki/Thanos/Alertmanager failure is invisible — and
    // LokiRateCapBreach was a DEAD RULE, alerting on a metric
    // (loki_discarded_samples_total) that only Loki emits and nothing collected.
    const files: Record<string, string> = {
      'prometheus.yaml': '9090',
      'alertmanager.yaml': '9093',
      'loki.yaml': '3100',
      'alloy.yaml': '12345',
      'jaeger.yaml': '14269',
    };
    for (const [file, port] of Object.entries(files)) {
      const manifest = read(`${target}/k8s/${file}`);
      expect(manifest).toContain('prometheus.io/scrape: "true"');
      expect(manifest).toContain(`prometheus.io/port: "${port}"`);
    }
    // thanos-query and thanos-store-gateway share one manifest on their own ports.
    const thanos = read(`${target}/k8s/thanos-query.yaml`);
    expect(thanos).toContain('prometheus.io/port: "10902"'); // store-gateway
    expect(thanos).toContain('prometheus.io/port: "9090"'); // query
  });

  it('deploys an exporter sidecar for every datastore', () => {
    // Postgres/Mongo/Redis/pgbouncer speak no Prometheus, so without these the
    // entire data tier is unmonitored — including the single-primary Postgres
    // that is the documented data-tier SPOF.
    const sidecars: Array<[string, string, string]> = [
      ['postgres.yaml', 'postgres-exporter', '9187'],
      ['mongodb.yaml', 'mongodb-exporter', '9216'],
      ['pgbouncer.yaml', 'pgbouncer-exporter', '9127'],
    ];
    for (const [file, container, port] of sidecars) {
      const m = read(`${target}/k8s/${file}`);
      expect(m).toContain(`name: ${container}`);
      expect(m).toContain(`prometheus.io/port: "${port}"`);
    }
    // redis lives in redis.yaml locally and redis-sentinel.yaml on AWS.
    const redisFile = target.includes('minikube') ? 'redis.yaml' : 'redis-sentinel.yaml';
    const redis = read(`${target}/k8s/${redisFile}`);
    expect(redis).toContain('name: redis-exporter');
    expect(redis).toContain('prometheus.io/port: "9121"');
  });

  it('alerts when a datastore stops answering its exporter', () => {
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    // Distinct from ServiceDown: these fire while the exporter is healthy and
    // `up` is 1, which is what a hung/wedged database looks like from outside.
    // Metric names were verified against the exporter binaries, not docs.
    expect(rules).toContain('expr: mongodb_up == 0');
    expect(rules).toContain('expr: redis_up == 0');

    // POSTGRES IS SCOPED, and this asserts the scoping rather than the bare
    // expression. The read replica runs the SAME postgres-exporter image, so an
    // unqualified `pg_up == 0` matched the standby too — firing a
    // severity:critical alert whose text says "every service loses writes" and
    // whose remediation points at deploy/postgres, for a standby whose loss the
    // read path already absorbs by falling back.
    expect(rules).toContain('expr: pg_up{service!="postgres-replica"} == 0');
    expect(rules).not.toContain('expr: pg_up == 0');
    // `!=` and not `==`: an ABSENT label satisfies `!=`, and on docker it IS
    // absent — that target scrapes through a static config with no
    // relabelling, so its pg_up carries no `service` label at all.
    // `service == "postgres"` would match nothing there, silently disabling a
    // critical alert on the target where that is hardest to notice.
    expect(rules).not.toContain('pg_up{service="postgres"} == 0');
  });

  it('gives the standby its own, non-critical unreachable alert', () => {
    // Only where the standby HAS an exporter — docker runs a single one,
    // pointed at the primary, and observes its standby from the primary's side
    // (PostgresReplicationStopped) instead.
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    expect(rules).toContain('expr: pg_up{service="postgres-replica"} == 0');
    const block = rules.slice(rules.indexOf('- alert: PostgresReplicaUnreachable'));
    // Losing a standby costs read throughput and a promotion candidate — not
    // writes, and not correctness. Paging for it would train people to ignore
    // the channel that carries the primary's alert.
    expect(/severity: warning/.test(block.slice(0, 400))).toBe(true);
  });

  it('ships Grafana and Kiali as LEAN-droppable admin UIs', () => {
    for (const file of ['grafana.yaml', 'kiali.yaml']) {
      expect(() => read(`${target}/k8s/${file}`)).not.toThrow();
    }
    // Both must be registered, or the manifests are dead files.
    const kustomization = read(`${target}/k8s/kustomization.yaml`);
    expect(kustomization).toContain('grafana.yaml');
    expect(kustomization).toContain('kiali.yaml');
    // Reached through nginx on a subpath, like pgAdmin. On the AWS targets the
    // admin routes live in admin-consoles.conf (on by default, superadmin-gated — see
    // the admin-console contract below); locally they are in nginx.conf itself,
    // ungated, because the local targets have no ADMIN_CONSOLES_ENABLED at all.
    const nginx = target.startsWith('deploy/aws/')
      ? read(`${target}/nginx/admin-consoles.conf`)
      : read(`${target}/nginx/nginx.conf`);
    expect(nginx).toContain('location /grafana/');
    expect(nginx).toContain('location /kiali/');
  });

  it('keeps Kiali read-only and token-authenticated', () => {
    // nginx applies NO auth to /kiali/, and Kiali has no tenant model — it shows
    // every org's mesh. `anonymous` here would publish that to anyone who can
    // reach the gateway.
    const kiali = read(`${target}/k8s/kiali.yaml`);
    expect(kiali).toContain('strategy: token');
    expect(kiali).not.toContain('strategy: anonymous');
    expect(kiali).toContain('view_only_mode: true');
    // Read-only RBAC: no mutation verbs anywhere in the ClusterRole.
    const role = kiali.slice(kiali.indexOf('kind: ClusterRole'), kiali.indexOf('kind: ClusterRoleBinding'));
    for (const verb of ['"delete"', '"update"', '"patch"']) {
      expect(role).not.toContain(verb);
    }
  });

  it('alerts when the control plane stops reporting', () => {
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    expect(rules).toContain('alert: IstiodDown');
    // Ties the alert to the scrape job added above — renaming one without the
    // other silently disables it.
    expect(rules).toContain('up{job="istio-mesh", mesh_component="istiod"}');
  });

  it('scrapes nginx with honor_labels, so its per-route `service` survives', () => {
    // Under `kubernetes-pods` the target's `service` relabel (= "nginx")
    // overwrote the route label and demoted it to `exported_service`:
    // GatewayLatencyHigh's exclusions matched nothing and paged on SSE streams
    // (2026-11-25). The nginx job must keep it, and kubernetes-pods must not
    // ALSO scrape nginx (two copies of every series).
    expect(promCfg).toContain("job_name: 'nginx'");
    const job = promCfg.slice(promCfg.indexOf("job_name: 'nginx'"));
    const nginxJob = job.slice(0, job.indexOf('job_name:', 'job_name:'.length));
    expect(nginxJob).toContain('honor_labels: true');
    expect(nginxJob).toMatch(/action: keep\s+regex: nginx\b/);
    const podsJob = promCfg.slice(promCfg.indexOf("job_name: 'kubernetes-pods'"));
    expect(podsJob.slice(0, podsJob.indexOf('job_name:', 'job_name:'.length))).toMatch(/action: drop\s+regex: (kube-state-metrics\|)?nginx\b/);
    expect(read(`${target}/config/prometheus/alert-rules.yml`)).toContain('service!~"ws|plugin-logs|registry-v2|metrics"');
  });

  it('keeps held-open channels (SSE, websocket) out of the gateway latency histogram', () => {
    const js = read(`${target}/nginx/metrics.js`);
    expect(js).toContain("ctype.indexOf('text/event-stream') === 0");
    expect(js).toContain('status === 101');
  });

  it('collects the metric its PersistentVolume alerts read, with the RBAC to do it', () => {
    // The alerts are worthless without the scrape job, and the scrape job 401s
    // without nodes/metrics: nodes/proxy only authorises going THROUGH the API
    // server, not a direct :10250 scrape. Egress on 10250 is already granted by
    // allow-kube-api-egress, asserted separately below.
    expect(promCfg).toContain("job_name: 'kubelet'");
    expect(promCfg).toMatch(/kubelet_volume_stats_\(available\|capacity\|used\)_bytes\|kubelet_volume_stats_inodes\(_free\)\?/);
    // ...and cAdvisor for the node disk, which is the ONLY storage signal the
    // hostPath targets have: their manual hostPath PVs report no volume stats.
    expect(promCfg).toContain("job_name: 'kubelet-cadvisor'");
    expect(promCfg).toContain('/metrics/cadvisor');
    expect(promCfg).toMatch(/container_fs_\(limit\|usage\)_bytes\|container_fs_inodes_\(free\|total\)/);
    const rbac = read(`${target}/k8s/prometheus.yaml`);
    expect(rbac).toContain('nodes/metrics');
    const np = read(`${target}/k8s/networkpolicy.yaml`);
    const kubeApi = np.split('---').find((d) => d.includes('name: allow-kube-api-egress')) ?? '';
    expect(kubeApi).toContain('prometheus');
    expect(kubeApi).toContain('10250');
  });

  it('collects the container CPU/memory series the Postgres ladder alerts read', () => {
    // THE GAP THIS CLOSES. Unlike alert-rules.yml, prometheus.yml is NOT
    // byte-identical across targets — three legitimate checksums, because the
    // scrape topologies genuinely differ — so this job had to be added to eks,
    // ec2 and minikube by hand. A target that was missed simply has no data:
    // its saturation alerts never fire, and a rule that matches nothing looks
    // exactly like a healthy database. Nothing else would catch that.
    expect(promCfg).toContain("job_name: 'kubelet-cadvisor-db'");
    const job = promCfg.slice(promCfg.indexOf("job_name: 'kubelet-cadvisor-db'"));
    // Usage AND the spec gauges: every threshold is a RATIO of usage to limit,
    // so the limit has to be queryable too. kube-state-metrics is not a
    // substitute — it exposes limits but no usage, and it is absent on minikube.
    // Matched WITHOUT the shared `container_` prefix: the job expresses these
    // as one regex alternation, `container_(cpu_usage_seconds_total|...)`, so
    // the full metric names never appear as literals.
    for (const metric of ['cpu_usage_seconds_total', 'memory_working_set_bytes',
      'spec_cpu_quota', 'spec_cpu_period', 'spec_memory_limit_bytes']) {
      expect(job).toContain(metric);
    }
    // Scoped to the database pods, which is what keeps the cardinality cost
    // near zero — cAdvisor unfiltered is ~3MB of series per node.
    expect(job).toMatch(/regex: 'postgres\(-replica\)\?-\.\*'/);
    // And it must NOT inherit the general job's label drop: `pod` and
    // `container` are what tell the primary from a standby, since cAdvisor
    // carries no workload label.
    const generalJob = promCfg.slice(
      promCfg.indexOf("job_name: 'kubelet-cadvisor'"),
      promCfg.indexOf("job_name: 'kubelet-cadvisor-db'"),
    );
    expect(generalJob).toContain('labeldrop');
    const nextJob = job.indexOf('job_name:', 'job_name:'.length);
    expect(job.slice(0, nextJob === -1 ? job.length : nextJob)).not.toContain('labeldrop');
  });

  it('collects node CPU with a denominator that survives the filter chain', () => {
    // Same per-target hand-wiring risk as the DB job above. The subtle failure
    // here is the DENOMINATOR: machine_cpu_cores carries no `id` label, so an
    // `id` keep written as a bare '/' drops it and NodeCpuSaturated silently
    // matches nothing — an idle node and a pegged one look identical.
    expect(promCfg).toContain("job_name: 'kubelet-cadvisor-node'");
    const job = promCfg.slice(promCfg.indexOf("job_name: 'kubelet-cadvisor-node'"));
    const next = job.indexOf('job_name:', 'job_name:'.length);
    const nodeJob = job.slice(0, next === -1 ? job.length : next);
    expect(nodeJob).toContain('machine_(cpu_cores|memory_bytes)');
    expect(nodeJob).toContain('container_(cpu_usage_seconds_total|memory_working_set_bytes)');
    // The alternation that admits the empty `id`. Without it there is no ratio.
    expect(nodeJob).toMatch(/regex: '\/\|'/);
    // It must NOT carry the filesystem job's device filter: neither series has
    // a `device` label, so that would drop both.
    expect(nodeJob).not.toContain('device');
  });

  it('collects CPU throttling for the app tier, with its denominator', () => {
    // Throttling is invisible to every usage-ratio rule in the file: a pod can
    // average 40% CPU and still stall in most 100ms periods. periods_total is
    // required because a throttled COUNT means nothing without a total.
    expect(promCfg).toContain("job_name: 'kubelet-cadvisor-apps'");
    const job = promCfg.slice(promCfg.indexOf("job_name: 'kubelet-cadvisor-apps'"));
    const next = job.indexOf('job_name:', 'job_name:'.length);
    const appsJob = job.slice(0, next === -1 ? job.length : next);
    // Matched as the ALTERNATION the job actually writes — the same trap the DB
    // job's assertion above documents: `container_cpu_cfs_(periods|throttled_periods)_total`
    // means neither full metric name appears as a literal anywhere.
    expect(appsJob).toContain('container_cpu_cfs_(periods|throttled_periods)_total');
    // Scoped the same way as the DB job — namespace, pod, container — which is
    // what keeps this a few hundred series instead of the cAdvisor firehose.
    expect(appsJob).toContain("regex: 'pipeline-builder'");
    expect(appsJob).toMatch(/source_labels: \[container\]/);
    // Postgres gets throttling too, on its own job, or the ladder would be
    // reasoning about saturation while blind to the quota enforcing it.
    const dbJob = promCfg.slice(promCfg.indexOf("job_name: 'kubelet-cadvisor-db'"));
    expect(dbJob.slice(0, dbJob.indexOf("job_name: 'kubelet-cadvisor-node'"))).toContain('cpu_cfs_throttled_periods_total');
    // And the cgroup memory pair, which is what ContainerMemoryNearLimit reads.
    // Not the Node heap: @prometheus-io/client exports no heap LIMIT, so there would be no
    // denominator, and the heap is not what the kernel kills for anyway.
    expect(appsJob).toContain('container_memory_working_set_bytes');
    expect(appsJob).toContain('container_spec_memory_limit_bytes');
  });

  it('scrapes CoreDNS, the one namespace nothing else reaches', () => {
    // DNS had NO signal until this job. Prometheus already holds a cluster-wide
    // ClusterRole, so the only thing standing between the rules and their data
    // is the 9153 egress allowance — assert both, because either one missing
    // leaves three rules matching nothing, which looks exactly like healthy DNS.
    expect(promCfg).toContain("job_name: 'kube-dns'");
    const job = promCfg.slice(promCfg.indexOf("job_name: 'kube-dns'"));
    const next = job.indexOf('job_name:', 'job_name:'.length);
    const dnsJob = job.slice(0, next === -1 ? job.length : next);
    expect(dnsJob).toContain('kube-system');
    // Selects by LABEL and sets the port itself: nothing in this repo owns the
    // kube-system manifests, so it cannot rely on prometheus.io/* annotations.
    expect(dnsJob).toMatch(/regex: 'kube-dns\|coredns'/);
    expect(dnsJob).toContain('9153');
    expect(dnsJob).toContain('coredns_dns_(requests|responses)_total');
    const np = read(`${target}/k8s/networkpolicy.yaml`);
    const egress = np.split('---').find((d) => d.includes('name: allow-coredns-metrics-egress')) ?? '';
    expect(egress).toContain('9153');
    // An explicit `to:`, not a ports-only rule — the VPC CNI lesson recorded on
    // allow-dns-egress applies to anything reaching out of this namespace.
    expect(egress).toContain('kubernetes.io/metadata.name: kube-system');
  });

  it('scrapes the ambient waypoint, which enforces L7 authorization', () => {
    // The waypoint runs in pipeline-builder, so `istio-mesh` (istio-system) never
    // sees it, and it carries no prometheus.io/scrape annotation, so the
    // `kubernetes-pods` job never discovered it either — meaning ServiceDown
    // could not fire for it, because it was never a target at all.
    expect(promCfg).toContain("job_name: 'istio-waypoint'");
    const job = promCfg.slice(promCfg.indexOf("job_name: 'istio-waypoint'"));
    const next = job.indexOf('job_name:', 'job_name:'.length);
    const wpJob = job.slice(0, next === -1 ? job.length : next);
    // The pod LABEL two NetworkPolicies already rely on, so the selector cannot
    // drift from them silently.
    expect(wpJob).toContain('gateway_networking_k8s_io_gateway_class_name');
    expect(wpJob).toContain('15020');
    expect(wpJob).toContain('istio_requests_total');
    // And the scrape has to be permitted: default-deny-ingress is in force, so
    // 15020 must be in the shared scrape policy or the job gets nothing.
    const np = read(`${target}/k8s/networkpolicy.yaml`);
    const scrape = np.split('---').find((d) => d.includes('name: allow-prometheus-scraping')) ?? '';
    expect(scrape).toContain('15020');
  });

  it('uses a ports-only egress rule, never an ipBlock', () => {
    // The mesh components are pod IPs in istio-system — RFC1918 on a VPC CNI —
    // so the shared public-egress ipBlock (RFC1918 excepted) would cut exactly
    // them off. Ports-only is what bounds this rule.
    const policy = netpol
      .slice(netpol.indexOf('allow-prometheus-mesh-scrape'))
      .split('---')[0];
    expect(policy).not.toContain('ipBlock');
    expect(policy).not.toContain('169.254');
  });
});

/**
 * The alert-rules file itself, as a COPY-SET.
 *
 * Every other test here asserts that each target CONTAINS a given rule, which cannot catch
 * the thing that actually happens: a rule added to two targets out of three. Nothing was
 * comparing the files, so the three Kubernetes copies could drift apart silently and the
 * first symptom would be an alert that never fires on one environment — the failure mode
 * an alert exists to prevent.
 *
 * The three k8s targets are byte-identical and must stay so. Docker is deliberately NOT in
 * that set: it runs no service mesh, so it ships everything EXCEPT the two Istio alerts.
 * Stating the difference as an exact list is what makes it a contract rather than a
 * tolerance — a third divergence has to be justified here, in writing.
 */
describe('alert-rules.yml is one file, copied', () => {
  const MESH_ONLY = ['MeshMTLSDegraded', 'IstiodDown'];
  /**
   * PersistentVolume capacity comes from the kubelet (kubelet_volume_stats_*),
   * which the docker target has no equivalent of — it is compose, not Kubernetes,
   * and its volumes are host bind mounts. Shipping these there would be three
   * rules that can never fire.
   *
   * They are NOT inert only on docker: ec2 and minikube bind MANUAL hostPath PVs
   * (storageClassName: ""), and the kubelet emits no volume stats for those, so
   * the rules have data on eks alone. They still ship to all three k8s targets
   * because this file is one copy-set — and because the moment a target moves to
   * a real CSI driver the rules are already there.
   */
  const KUBELET_ONLY = [
    'PersistentVolumeFillingUp', 'PersistentVolumeCriticallyFull', 'PersistentVolumeFillingUpFast',
    // Inodes are a second, independent way to run out of room: the same kubelet
    // volume series, so the same exclusion.
    'PersistentVolumeInodesFillingUp',
    // Absolute size for the pb-efs claims, which no percentage rule can cover
    // because EFS reports an unbounded capacity. Same series, same exclusion.
    'PersistentVolumeEfsOversized',
    // Node disk, from cAdvisor on the same kubelet. Docker has neither.
    'NodeDiskFillingUp', 'NodeDiskCriticallyFull', 'NodeDiskInodesFillingUp',
    // Sold-vs-physical storage. Its NUMERATOR is a quota-service gauge docker
    // does scrape, but its denominator is whichever of the two kubelet capacity
    // series exists — and docker has neither, so the division yields nothing and
    // the rule would be silently inert rather than wrong. Excluded for the same
    // reason as the rules above it, not because the question does not apply to a
    // compose deployment.
    'StorageCommitmentExceedsCapacity',
    // Container CPU/memory saturation, from the scoped `kubelet-cadvisor-db`
    // job. Docker's prometheus.yml has NO cadvisor reference at all — compose
    // containers expose no such series — so these three would match nothing
    // there, which is the failure mode indistinguishable from a healthy
    // database. The REPLICATION alerts are not in this list on purpose: they
    // come from the postgres-exporter custom query file, which docker mounts
    // too, so they work there.
    'PostgresPrimaryCpuSaturated', 'PostgresPrimaryMemoryPressure', 'PostgresReadReplicaSaturated',
    // The scale-DOWN signals, same cAdvisor basis and therefore same exclusion.
    'PostgresPrimaryUnderutilised', 'PostgresReadReplicaUnderutilised',
    // CPU throttling (kubelet-cadvisor-apps) and node CPU (kubelet-cadvisor-node).
    // Both are cAdvisor, which docker has no equivalent of.
    'ContainerCpuThrottling', 'NodeCpuSaturated',
    // Memory, from the same two jobs. ContainerMemoryNearLimit is the cgroup
    // figure on purpose — it is the only one that counts every tenant of the
    // limit, including the Chromium that renders PDFs inside `reporting`.
    'ContainerMemoryNearLimit', 'NodeMemorySaturated',
  ];
  /**
   * Scheduled-job health comes from kube-state-metrics, which translates API
   * objects into metrics. The docker target is compose: it has no Kubernetes
   * API, no CronJobs, and no kube-state-metrics to read them, so these two
   * would be rules that can never fire.
   *
   * They DO ship to all three k8s targets even though only eks and ec2 deploy
   * kube-state-metrics (minikube does not, matching pushgateway) — same reason
   * as KUBELET_ONLY: the file is one copy-set, and the rules are already in
   * place the moment a target gains the exporter.
   */
  const KUBE_STATE_ONLY = [
    'CronJobRunFailed', 'CronJobNotScheduled',
    // An unbound claim is an API-object state, not a volume metric — there is no
    // volume yet to collect stats from, which is exactly why kube-state-metrics
    // is the only place this can come from.
    'PersistentVolumeClaimPending',
    // Autoscaler health and pod lifecycle: all four are API-object state with no
    // /metrics equivalent. HpaScalingDisabled doubles as the metrics-server
    // monitor, since kube-system is scraped by nothing here.
    'HpaScalingDisabled', 'HpaAtMaxReplicas', 'PodNotScheduled', 'ContainerRestartLooping',
    // An OOMKill is reported as a container's last_terminated_reason — an
    // API-object field. The kubelet exposes no metric for it.
    'ContainerOOMKilled',
  ];
  /**
   * Alerts that need the POD-LABEL relabelling the `kubernetes-pods` scrape job
   * does. docker scrapes its exporters through static configs with no
   * relabelling, so its series carry `job`/`instance` and no `service` label —
   * there is nothing for `service="postgres-replica"` to match. It also runs a
   * single postgres-exporter, pointed at the primary, so its standby is
   * observed from the PRIMARY's side instead (PostgresReplicationStopped,
   * which docker does carry).
   */
  const POD_LABEL_ONLY = ['PostgresReplicaUnreachable'];
  /**
   * Alerts needing the pgbouncer-exporter sidecar, which docker does not run at
   * all — a pre-existing gap on that target, not one read-splitting introduced.
   * Their metric names were verified by running the pinned exporter image
   * against a real pgbouncer; `cl_waiting` is a SHOW POOLS column, not a metric
   * name, and the exporter renames it to client_waiting_connections.
   */
  const PGBOUNCER_EXPORTER_ONLY = ['PostgresReadPoolQueuing', 'PostgresReadPoolExhausted'];
  /**
   * The rung CONTROLLER's own health. The ladder patches pod resources through
   * the Kubernetes API as the platform pod's ServiceAccount, so on docker there
   * is no API server to patch and `POSTGRES_RUNG_ENABLED` ships false — the
   * controller only ever answers "not running in a Kubernetes pod". Its metrics
   * are therefore never emitted there, and a rule with no series is
   * indistinguishable from health, which is the thing this split exists to
   * avoid. docker also carries none of the saturation rules that drive the
   * ladder (they need cAdvisor), so alerting on the controller alone would be
   * the only half of the loop present.
   */
  const RUNG_CONTROLLER_ONLY = ['PostgresRungAtCeiling', 'PostgresRungBlockedByReplicaCeiling', 'PostgresRungError'];
  /**
   * DNS, from the `kube-dns` job. docker-compose has no CoreDNS at all — name
   * resolution there is Docker's embedded resolver, which exports nothing — so
   * these three would be rules that can never fire.
   *
   * They exist because of a real outage (see the section comment in
   * alert-rules.yml): a `to`-less egress policy made the resolver unreachable
   * cluster-wide and nothing named DNS at any point in the diagnosis.
   */
  const KUBE_DNS_ONLY = ['CoreDnsUnreachable', 'DnsQueriesAbsent', 'DnsResolutionFailing'];
  /**
   * The ambient waypoint, from the `istio-waypoint` job. Mesh-only by nature,
   * like MESH_ONLY — kept separate because these come from the waypoint's own
   * metrics endpoint in `pipeline-builder`, not from istiod in istio-system, and
   * a target that scrapes neither is a different kind of missing.
   */
  const WAYPOINT_ONLY = ['WaypointUnavailable', 'MeshAuthzDenialsSpike'];
  const alertNames = (text: string) =>
    [...text.matchAll(/^ {6}- alert: (\w+)$/gm)].map((m) => m[1]);

  it('is byte-identical across the three Kubernetes targets', () => {
    const [first, ...rest] = K8S_TARGETS.map((t) => read(`${t}/config/prometheus/alert-rules.yml`));
    for (const other of rest) expect(other).toBe(first);
  });

  it('gives docker every rule except the ones needing a mesh or a kubelet', () => {
    const k8s = alertNames(read(`${K8S_TARGETS[0]}/config/prometheus/alert-rules.yml`));
    const docker = alertNames(read('deploy/local/docker/config/prometheus/alert-rules.yml'));
    // Docker has no istiod and no sidecars, so those two rules would alert forever;
    // no kubelet, so the PersistentVolume rules would have no series at all;
    // and no Kubernetes API, so the CronJob rules have nothing to read.
    expect(k8s.filter((a) => !docker.includes(a)).sort()).toEqual([...MESH_ONLY, ...KUBELET_ONLY, ...KUBE_STATE_ONLY, ...POD_LABEL_ONLY, ...PGBOUNCER_EXPORTER_ONLY, ...RUNG_CONTROLLER_ONLY, ...KUBE_DNS_ONLY, ...WAYPOINT_ONLY].sort());
    // Nothing the other way round: a rule must never exist ONLY on the dev stack.
    expect(docker.filter((a) => !k8s.includes(a))).toEqual([]);
  });

  it('names every alert exactly once per file, so one cannot shadow another', () => {
    for (const target of [...K8S_TARGETS, 'deploy/local/docker']) {
      const names = alertNames(read(`${target}/config/prometheus/alert-rules.yml`));
      expect(names.length).toBe(new Set(names).size);
    }
  });
});

/**
 * Plugin-ecosystem operations (docs/runbooks/ecosystem-moderation.md): the alert
 * rules and the "Plugin ecosystem" Grafana dashboard ship on EVERY target —
 * the docker compose stack included — and the dashboard is one file copied
 * byte-for-byte, so a panel fixed on one target can't silently drift.
 */
describe('plugin ecosystem operations', () => {
  const ALL_TARGETS = [...K8S_TARGETS, 'deploy/local/docker'];
  const dashboardPath = (target: string) => (target === 'deploy/local/docker'
    ? `${target}/config/grafana/provisioning/dashboards`
    : `${target}/config/grafana/dashboards`);

  it.each(ALL_TARGETS)('%s alerts on SLA breaches (incl. the 4h security lane), re-sign failures and approver shortage', (target) => {
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    for (const alert of ['EcosystemSecurityLaneSLABreach', 'EcosystemStandardLaneSLABreach', 'EcosystemResignFailures', 'EcosystemResignStalled', 'EcosystemApproverShortage']) {
      expect(rules).toContain(`alert: ${alert}`);
    }
    const security = rules.slice(rules.indexOf('alert: EcosystemSecurityLaneSLABreach'));
    expect(security).toContain('ecosystem_requests_sla_breached{lane="security"}');
    expect(security.slice(0, security.indexOf('- alert:', 10))).toContain('severity: critical');
  });

  it.each(ALL_TARGETS)('%s alerts on a refused paid signup, a rejected billing credential and a signup stuck past a day', (target) => {
    const rules = read(`${target}/config/prometheus/alert-rules.yml`);
    const rule = (name: string) => {
      const at = rules.indexOf(`alert: ${name}\n`);
      expect(at).toBeGreaterThan(-1);
      return rules.slice(at, rules.indexOf('- alert:', at + 10));
    };
    expect(rule('BillingProvisionRefused')).toMatch(/platform_billing_provision_total\{outcome="refused"\}[\s\S]*platform_billing_reconcile_total\{outcome="refused"\}/);
    const auth = rule('BillingAuthMisconfigured');
    expect(auth).toMatch(/platform_billing_provision_total\{outcome="auth_error"\}[\s\S]*platform_billing_reconcile_total\{outcome="auth_error"\}/);
    expect(auth).toContain('severity: critical');
    expect(rule('BillingReconcileStuck')).toContain('max(platform_billing_pending_oldest_age_seconds) > 86400');
  });

  /** Every dashboard, with the metrics it must keep referencing. */
  const DASHBOARDS = [
    {
      file: 'plugin-ecosystem.json',
      uid: 'plugin-ecosystem',
      title: 'Plugin ecosystem',
      metrics: ['ecosystem_requests_pending', 'ecosystem_requests_oldest_pending_age_seconds', 'ecosystem_decisions_total', 'ecosystem_auto_approvals_total', 'ecosystem_resign_images_total', 'ecosystem_notifications_total'],
    },
    {
      file: 'platform-health.json',
      uid: 'platform-health',
      title: 'Platform health',
      // One metric per failure mode that looks healthy from above, which is the
      // whole point of this dashboard: throttling under a fine average, inodes
      // under free bytes, a frozen autoscaler, DNS up with nobody reaching it,
      // and the alerting stack's own health. If a panel is dropped the alert it
      // pairs with still fires, into a dashboard with nowhere to look.
      metrics: [
        'nginx_http_requests_total', 'http_requests_total',
        'container_cpu_cfs_throttled_periods_total', 'container_memory_working_set_bytes',
        'machine_cpu_cores', 'machine_memory_bytes',
        'kube_horizontalpodautoscaler_status_condition',
        'kubelet_volume_stats_inodes_free',
        'coredns_dns_requests_total', 'istio_requests_total',
        's2s_requests_total', 's2s_request_retries_total',
        'sse_active_connections', 'sse_backpressure_disconnects_total',
        'prometheus_rule_evaluation_failures_total', 'alertmanager_notifications_failed_total',
        'prometheus_tsdb_head_series', 'thanos_compact_halted',
        // Paid-signup billing provisioning: an outcome the platform owns end to
        // end (a refused plan, a broken service credential, a signup stuck
        // waiting) and each alerted — so each needs somewhere to look.
        'platform_billing_provision_total', 'platform_billing_reconcile_total',
        'platform_billing_pending_count', 'platform_billing_pending_oldest_age_seconds',
      ],
    },
    {
      file: 'product-health.json',
      uid: 'product-health',
      title: 'Product health',
      // The tenant-facing half, which no infrastructure panel can see. These are
      // APPLICATION counters, so unlike the platform dashboard nothing here is
      // substrate-specific — which is also why a drift between targets would be
      // meaningless rather than explainable.
      //
      // One metric per question the dashboard exists to answer. The last two are
      // the deliberate asymmetries worth protecting: `mongo_index_unknown` is
      // reported WITHOUT an alert (an operator's hand-added index is expected, and
      // index-reconcile.ts leaves it alone), while `platform_cascade_dead_total`
      // (read for kind="user.erased": a GDPR erasure that ran out of retries) has
      // an alert and would otherwise have had no panel at all.
      metrics: [
        'pipeline_executions_total', 'plugin_builds_total',
        'plugin_build_duration_seconds_bucket', 'plugin_job_wait_seconds_bucket',
        'platform_orgs_total', 'platform_users_total', 'platform_memberships_active_total',
        'platform_logins_total', 'platform_logins_failed_total',
        'platform_webauthn_ceremonies_total', 'platform_totp_verifications_total',
        'platform_step_up_total', 'platform_sso_jit_provisioned_total',
        'compliance_scans_total', 'plugin_vuln_findings_total', 'plugin_vuln_new_findings_total',
        'plugin_security_notifications_total',
        'quota_pool_resolution_failed_total', 'quota_fail_open_total', 'quota_fail_closed_total',
        // The build-economics three, and each is pinned for a reason a panel
        // could silently take away. `quota_overshoot_total` is the ONLY series
        // showing the one imprecision the credit meter accepts by design
        // (admission is a check, not a reservation), so losing the panel would
        // make a bounded, deliberate overshoot indistinguishable from a leak.
        // `pipeline_compute_credits_total` is the denominator the tier ladder
        // has to be re-derived from before pipeline execution can be charged at
        // all — and `pipeline_compute_actions_total` is what says how much of
        // that denominator was actually measured. Pricing off the first without
        // the second is pricing off an unknown.
        'quota_overshoot_total', 'pipeline_compute_credits_total', 'pipeline_compute_actions_total',
        'ai_tokens_total', 'ai_generation_duration_seconds_bucket', 'help_search_miss_total',
        // The Ask agent's cost and injection signals: what one turn's tools charged
        // and what its generation budget refused, and the off-allowlist fields a
        // propose tool refused (alerted as AskProposalRefusedFields).
        'ai_tool_generation_charged_total', 'ask_turn_generation_budget_refused_total', 'ask_proposal_refused_fields_total',
        'billing_invoice_ingested_total',
        'mongo_index_unknown', 'platform_cascade_dead_total',
        // Alert delivery. `alert_delivery_enabled` is the one panel that answers
        // "would anyone hear this?" — and `oncall_pages_total` separates an
        // accepted page from a disabled one, which is what keeps the
        // always-present Alertmanager route from reading as a failure.
        'alert_delivery_enabled', 'alert_delivery_configured', 'oncall_pages_total',
        'alertmanager_notifications_failed_total',
        // The outstanding obligation itself, written by the per-case sweep on
        // every tick including the empty ones. Pinned because it is published
        // whatever ONCALL_ENABLED says and is the ONLY series showing a
        // deployment what it has promised before it buys a pager — a panel that
        // silently vanished would take that visibility with it.
        'oncall_cases_due',
        // The INBOUND half, and the only honest evidence of coverage: an
        // accepted page is a 202 from the provider, where an acknowledgement is
        // a human. Pinned alongside the rota gauge because both are states a
        // panel can silently lose — and losing them takes with it the only two
        // answers to "is anyone actually being woken".
        'oncall_page_ack_seconds_bucket', 'oncall_schedule_uncovered_seconds',
      ],
    },
  ] as const;

  it('states the current rule count where the docs quote it', () => {
    // `deploy-operations.md` opens its inhibition section with the rule COUNT,
    // because the number is the argument: at this many rules one root cause is a
    // pager flood. A number in prose drifts the moment a rule is added, and it
    // had already drifted twice — 158 while the file held 172, then 172 while it
    // held 177, both times introduced by the same change that added the rules.
    //
    // Guarded rather than removed, unlike the panel count next to it, because
    // here the figure carries the point rather than decorating it.
    const rules = read(`${K8S_TARGETS[0]}/config/prometheus/alert-rules.yml`)
      .match(/^\s*- alert: /gm)?.length ?? 0;
    expect(rules).toBeGreaterThan(50);
    const doc = read('docs/deploy-operations.md');
    const quoted = /At (\d+) rules one root cause is a pager flood/.exec(doc);
    expect(quoted?.[1]).toBe(String(rules));
  });

  it.each(DASHBOARDS)('ships $file identically on every target, still reading its metrics', (spec) => {
    const [first, ...rest] = ALL_TARGETS.map((t) => read(`${dashboardPath(t)}/${spec.file}`));
    for (const other of rest) expect(other).toBe(first);
    const dashboard = JSON.parse(first!) as { uid: string; title: string; panels: Array<{ targets?: Array<{ expr: string }> }> };
    expect(dashboard).toMatchObject({ uid: spec.uid, title: spec.title });
    const exprs = dashboard.panels.flatMap((p) => p.targets ?? []).map((t) => t.expr).join('\n');
    for (const metric of spec.metrics) expect([metric, exprs.includes(metric)]).toEqual([metric, true]);
  });

  it('provisions the dashboard directory, and names every dashboard in the ConfigMap', () => {
    for (const t of ALL_TARGETS) expect(read(`${dashboardPath(t)}/dashboards.yaml`)).toContain('path: /etc/grafana/provisioning/dashboards');
    // The provisioner loads whatever is in the mounted directory, so a dashboard
    // that exists in config/ but is missing from the ConfigMap never appears —
    // and nothing reports it missing. This is that check.
    const setup = read('deploy/bin/k8s-resources.sh');
    for (const spec of DASHBOARDS) expect(setup).toContain(`--from-file=${spec.file}=`);
  });

  it.each(K8S_TARGETS)('%s mounts the grafana-dashboards ConfigMap its setup script creates', (target) => {
    const grafana = read(`${target}/k8s/grafana.yaml`);
    expect(grafana).toContain('mountPath: /etc/grafana/provisioning/dashboards');
    expect(grafana).toContain('name: grafana-dashboards');
    const setup = read('deploy/bin/k8s-resources.sh');
    expect(setup).toMatch(/configmap\s+grafana-dashboards/);
    expect(setup).toContain('grafana/dashboards/plugin-ecosystem.json');
  });

  it('compose mounts the provisioning directory the dashboards live in', () => {
    expect(read('deploy/local/docker/docker-compose.yml')).toContain('./config/grafana/provisioning:/etc/grafana/provisioning:ro');
  });
});

/**
 * The admin consoles on the AWS gateway are OFF unless the operator opts
 * in, and when on, every request passes platform's superadmin gate first. Each
 * property fails silently: a missing auth_request would publish a datastore to
 * the internet, and the only symptom would be that it works.
 */
describe.each(['deploy/aws/ec2', 'deploy/aws/eks'])('admin consoles on the AWS gateway — %s', (target) => {
  const nginx = read(`${target}/nginx/nginx.conf`);
  const enabled = read(`${target}/nginx/admin-consoles.conf`);
  const disabled = read(`${target}/nginx/admin-consoles-disabled.conf`);
  const CONSOLES = ['/pgadmin/', '/mongo-express/', '/grafana/', '/kiali/'];

  it('keeps no console route in nginx.conf itself — only the deploy-time include', () => {
    expect(nginx).toContain('include /etc/nginx/admin-consoles.conf;');
    for (const c of CONSOLES) expect(nginx).not.toContain(`location ${c} {`);
  });

  it('gates every console behind the platform superadmin check and strips the token', () => {
    for (const c of CONSOLES) {
      const block = enabled.slice(enabled.indexOf(`location ${c} {`)).split('\n        }\n')[0];
      expect([c, block.includes('auth_request /_pb_admin_console_check;')]).toEqual([c, true]);
      expect([c, block.includes('proxy_set_header Cookie $pb_cookie_without_console;')]).toEqual([c, true]);
    }
    expect(enabled).toContain('internal;');
    expect(enabled).toContain(':3000/admin/console-check');
  });

  it('ships the consoles ON, and keeps a 404 stub for when they are turned off', () => {
    // The default is ON: these are gated routes, not open ones — every request
    // auth_requests platform for a superadmin, in the system org, at AAL2, and
    // the console never sees the credential. The 404 stub still has to exist and
    // still has to 404, because turning them off must actually turn them off.
    expect(disabled).toMatch(/location ~ \^\/\(pgadmin\|mongo-express\|grafana\|kiali\)/);
    expect(disabled).toContain('return 404;');
    expect(read(`${target}/.env.example`)).toMatch(/^ADMIN_CONSOLES_ENABLED=true$/m);
    const res = read('deploy/bin/k8s-resources.sh');
    // ONE default, in both places. A template saying `true` with a shell
    // fallback saying `false` means an absent variable disables the consoles
    // while the shipped config claims otherwise — the state-drift shape this
    // repo keeps finding and removing.
    expect(res).toContain('"${ADMIN_CONSOLES_ENABLED:-true}" = true');
    expect(res).toContain('admin-consoles-disabled.conf');
  });

  // The client IP comes from real_ip, trusting only the load balancer.
  it('derives the client IP from X-Forwarded-For only behind the trusted proxy CIDRs, and overwrites it', () => {
    expect(nginx).toContain('include /etc/nginx/real-ip.conf;');
    expect(nginx).toContain('real_ip_header X-Forwarded-For;');
    expect(nginx).toContain('real_ip_recursive on;');
    expect(nginx).not.toContain('$proxy_add_x_forwarded_for');
    expect(enabled).not.toContain('$proxy_add_x_forwarded_for');
    expect(nginx).toContain('limit_req_zone $binary_remote_addr zone=public_submissions');
    expect(read(`${target}/.env.example`)).toMatch(/^TRUST_PROXY=1$/m);
  });
});


/**
 * Histogram thresholds have to be REACHABLE.
 *
 * `histogram_quantile` interpolates between bucket boundaries and cannot see past the
 * last FINITE one, so a quantile on a histogram whose buckets end at 300s can never
 * exceed 300 however slow the thing gets. An alert comparing it against a bigger number
 * is not a strict alert — it is an alert that cannot fire, and it looks identical to a
 * healthy system forever.
 *
 * This is not hypothetical. The support response alerts were written against business
 * targets measured in HOURS while their histogram still used the default buckets, which
 * end at 300 seconds; every one of them was unfireable, and `PluginQueueProcessingSlow`
 * was unsatisfiable for the same reason. Fixing those meant adding a bucket table, and
 * a table is exactly the kind of thing that gets extended for a new metric while an old
 * threshold quietly moves past its ceiling. So the relationship is asserted rather than
 * remembered.
 *
 * Only OUR histograms are in scope. `nginx_http_request_duration_seconds` is defined by
 * the nginx exporter's own configuration, not by `HISTOGRAM_BUCKETS`, so this knows
 * nothing about its ceiling and says nothing about it.
 */
describe('alert thresholds stay inside their histogram buckets', () => {
  const METRICS_TS = 'packages/api-server/src/api/metrics.ts';

  /** `HISTOGRAM_BUCKETS` from the registry, parsed out of the source. */
  function bucketTable(): { explicit: Map<string, number>; fallback: number } {
    const src = read(METRICS_TS);
    const table = /const HISTOGRAM_BUCKETS[\s\S]*?\n\};/.exec(src);
    expect(table).not.toBeNull();
    const explicit = new Map<string, number>();
    for (const m of table![0].matchAll(/(\w+):\s*\[([^\]]+)\]/g)) {
      const bounds = [...m[2]!.matchAll(/[\d.]+/g)].map((n) => Number(n[0]));
      explicit.set(m[1]!, bounds[bounds.length - 1]!);
    }
    // The `?? [...]` default applied to any histogram with no entry in the table.
    const dflt = /HISTOGRAM_BUCKETS\[name\] \?\? \[([^\]]+)\]/.exec(src);
    expect(dflt).not.toBeNull();
    const defaults = [...dflt![1]!.matchAll(/[\d.]+/g)].map((n) => Number(n[0]));
    return { explicit, fallback: defaults[defaults.length - 1]! };
  }

  /** Metric names this repo records histogram observations on. */
  function observedHistograms(): Set<string> {
    const names = new Set<string>();
    for (const dir of ['api', 'platform', 'packages']) {
      for (const file of walkTs(join(REPO_ROOT, dir))) {
        for (const m of readFileSync(file, 'utf-8').matchAll(/\bobserve\(\s*'([a-z][a-z0-9_]*)'/g)) {
          names.add(m[1]!);
        }
      }
    }
    return names;
  }

  function walkTs(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'lib' || entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkTs(full, out);
      else if (entry.name.endsWith('.ts') && !entry.name.includes('.test.')) out.push(full);
    }
    return out;
  }

  /**
   * Every `histogram_quantile(…) > N` in the rules, as (alert, metric, N).
   *
   * The threshold is taken from immediately after the quantile's own closing paren, which
   * matters: `GatewayLatencyHigh` ends `… and sum(increase(…)) >= 20`, and that 20 is a
   * request COUNT, not a latency. A looser scan would compare it against a bucket ceiling
   * in seconds and fail the test for the wrong reason.
   */
  function quantileThresholds(rules: string): Array<{ alert: string; metric: string; threshold: number }> {
    const out: Array<{ alert: string; metric: string; threshold: number }> = [];
    for (const block of rules.split(/\n(?=\s*- alert:)/)) {
      const name = /- alert:\s*(\S+)/.exec(block);
      const expr = /expr:\s*([\s\S]*?)(?=\n\s*(?:for|labels|annotations|keep_firing_for):)/.exec(block);
      if (!name || !expr) continue;
      const flat = expr[1]!.split(/\s+/).join(' ');
      let at = flat.indexOf('histogram_quantile(');
      while (at !== -1) {
        let depth = 0;
        let i = at + 'histogram_quantile'.length;
        for (; i < flat.length; i++) {
          if (flat[i] === '(') depth++;
          else if (flat[i] === ')' && --depth === 0) break;
        }
        const inner = flat.slice(at, i);
        const metric = /\b([a-z][a-z0-9_]*)_bucket\b/.exec(inner);
        const cmp = /^\s*[><]=?\s*([\d.]+)/.exec(flat.slice(i + 1));
        if (metric && cmp) out.push({ alert: name[1]!, metric: metric[1]!, threshold: Number(cmp[1]) });
        at = flat.indexOf('histogram_quantile(', i);
      }
    }
    return out;
  }

  it('compares every quantile against a value its buckets can actually reach', () => {
    const { explicit, fallback } = bucketTable();
    const observed = observedHistograms();
    const found = quantileThresholds(read('deploy/aws/eks/config/prometheus/alert-rules.yml'));

    // Guards the guard: a regex that matched nothing would pass this silently.
    expect(found.length).toBeGreaterThanOrEqual(4);

    const unreachable = found
      .filter(({ metric }) => explicit.has(metric) || observed.has(metric))
      .filter(({ metric, threshold }) => threshold >= (explicit.get(metric) ?? fallback))
      .map(({ alert, metric, threshold }) => {
        const ceiling = explicit.get(metric) ?? fallback;
        const how = explicit.has(metric) ? 'its HISTOGRAM_BUCKETS entry' : 'the default buckets';
        return `${alert}: ${metric} threshold ${threshold} >= ${ceiling} (${how})`;
      });

    expect({
      unreachable,
      fix: 'histogram_quantile cannot return a value above the last finite bucket boundary, so '
        + 'this alert can never fire. Either extend the metric\'s HISTOGRAM_BUCKETS entry in '
        + `${METRICS_TS} past the threshold (put a boundary ON it, so the comparison is exact), `
        + 'or lower the threshold below the current ceiling.',
    }).toEqual({ unreachable: [], fix: expect.any(String) });
  });

  it('gives every histogram an alert threshold below its ceiling on all four targets', () => {
    // The rules are one copied file, so the eks read above is the fleet's answer for the
    // three k8s targets — but docker ships a SUBSET, and a subset can still contain a
    // quantile rule. Checking it separately costs one read and removes the assumption.
    const { explicit, fallback } = bucketTable();
    const observed = observedHistograms();
    const docker = quantileThresholds(read('deploy/local/docker/config/prometheus/alert-rules.yml'))
      .filter(({ metric }) => explicit.has(metric) || observed.has(metric))
      .filter(({ metric, threshold }) => threshold >= (explicit.get(metric) ?? fallback));
    expect(docker).toEqual([]);
  });
});

/**
 * Client-side `kubectl apply` copies the whole object into the
 * last-applied-configuration annotation, capped at 262144 bytes. The alert
 * rules alone are close to that, so prometheus-config is rejected outright
 * ("metadata.annotations: Too long") and a fresh install stops at Phase 4.
 * ConfigMaps go through server-side apply, which keeps no such annotation.
 */
describe('ConfigMaps survive the 256 KB annotation cap', () => {
  const res = read('deploy/bin/k8s-resources.sh');

  it('applies ConfigMaps server-side', () => {
    expect(res).toMatch(/^pb_kube_apply_ss\(\) \{.*apply --server-side --force-conflicts --field-manager=pb-deploy -f - ; \}$/m);
    expect(res).toMatch(/^pb_configmap\(\) \{.*pb_kube_apply_ss create configmap/m);
  });
});
