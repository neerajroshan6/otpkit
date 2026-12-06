import { Counter, Registry } from "prom-client";
import type { OtpEvent, OtpEventListener } from "@otpkitjs/core";

export interface PrometheusMetricsOptions {
  /** Registry to register on; defaults to a new one. Pass prom-client's `register` to share the default. */
  registry?: Registry;
  /** Metric name prefix. */
  prefix?: string;
  /**
   * Adds a `tenant` label. Leave off when tenants are many or user-defined:
   * every distinct label value creates a new time series.
   */
  tenantLabel?: boolean;
}

export interface PrometheusMetrics {
  /** Pass to `createOtpService({ onEvent })`. */
  onEvent: OtpEventListener;
  registry: Registry;
}

/**
 * Counts otpkit events as Prometheus counters. Verify success rate:
 * `sum(rate(otpkit_verify_total{result="ok"}[5m])) / sum(rate(otpkit_verify_total[5m]))`
 */
export function prometheusMetrics(options: PrometheusMetricsOptions = {}): PrometheusMetrics {
  const registry = options.registry ?? new Registry();
  const p = options.prefix ?? "otpkit_";
  const tenant = options.tenantLabel ? ["tenant"] : [];
  const counter = (name: string, help: string, labels: string[]) =>
    new Counter({ name: `${p}${name}`, help, labelNames: [...tenant, ...labels], registers: [registry] });

  const sent = counter("sent_total", "Codes handed to a provider", ["channel", "purpose", "provider", "resend"]);
  const sendFailed = counter("send_failed_total", "Sends where every provider failed", ["channel", "purpose"]);
  const providerFailures = counter("provider_failures_total", "Individual provider send failures", ["channel", "provider"]);
  const rateLimited = counter("rate_limited_total", "Sends or resends blocked by a rate limit", ["purpose", "scope"]);
  const verify = counter("verify_total", "Verify calls by result", ["result", "purpose"]);
  const delivery = counter("delivery_total", "Delivery reports by status", ["provider", "status"]);

  const t = (e: OtpEvent) => (options.tenantLabel ? { tenant: e.tenantId } : {});

  const onEvent: OtpEventListener = (e) => {
    switch (e.type) {
      case "sent":
        sent.inc({ ...t(e), channel: e.channel, purpose: e.purpose, provider: e.provider, resend: String(e.resend) });
        break;
      case "send_failed":
        sendFailed.inc({ ...t(e), channel: e.channel, purpose: e.purpose });
        break;
      case "provider_failed":
        providerFailures.inc({ ...t(e), channel: e.channel, provider: e.provider });
        break;
      case "rate_limited":
        rateLimited.inc({ ...t(e), purpose: e.purpose, scope: e.scope });
        break;
      case "verified":
        verify.inc({ ...t(e), result: "ok", purpose: e.purpose });
        break;
      case "verify_failed":
        // "unknown" when the request no longer exists, so purpose is not known.
        verify.inc({ ...t(e), result: e.reason, purpose: e.purpose ?? "unknown" });
        break;
      case "delivery":
        delivery.inc({ ...t(e), provider: e.provider, status: e.status });
        break;
    }
  };

  return { onEvent, registry };
}
