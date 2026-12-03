// GENERATED FROM docs/observability-logs.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: c967fc4db6543e7a506575d063d7ce4ccdc5363dc92b2e81d4cbd357d2851224
// SPDX-License-Identifier: Apache-2.0
import { FileSearch } from 'lucide-react';
import type { HelpTopic } from '../types';

export const observabilityLogsTopic: HelpTopic = {
  "icon": FileSearch,
  "id": "observability-logs",
  "title": "Logs",
  "description": "Per-organization application logs — search syntax, entry detail, download, masking",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Application logs from every Pipeline Builder service, searchable in the dashboard at Deliver → Logs (/dashboard/logs)."
        }
      ]
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Isolation is enforced by Loki, not by a query filter. Every organization is a separate Loki tenant, and the tenant header is derived server-side from your verified token — a malformed query cannot cross the boundary.",
            "You never write LogQL. A small search syntax is compiled server-side; raw queries from the browser are refused. That indirection is what makes the surface safe to expose per-tenant.",
            "Credentials are masked before they are stored, not just on display — and a search term that looks like a credential is rejected.",
            "Export is a separate permission (logs:export) from viewing (observability:read), because bulk egress leaves the building and outlives a revoked session.",
            "Retention is 30 days by default, platform-wide, from LOG_RETENTION_HOURS (720). A wider request is narrowed with a banner rather than rejected. That one variable sets both Loki's retention_period and the query clamp, so they cannot drift apart.",
            "Not the audit trail. /dashboard/audit records who did what; these are the services' own log lines."
          ]
        }
      ]
    },
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "This page is the per-organization window onto the platform's own application logs. A member sees only the lines their organization produced; a system administrator can additionally read the shared infrastructure tenant and span several organizations at once."
        },
        {
          "type": "text",
          "content": "It is for two audiences: developers debugging their own pipelines and plugins, and operators standing up or tuning the logging stack. If you want the audit record of an action rather than a service's log line, see Audit Events."
        }
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "list",
          "items": [
            "A service logs a line inside a request scope. The logger stamps the request's orgId, userId and requestId from the tenant scope (setLogContextProvider, wired once in api-server's tenant-context.ts) — an explicit field on the call wins — and sets logTenant, the tenant the line is routed to (see Lines about another organization). Keys that carry secrets (passwords, tokens, secrets, authorization, cookies, API keys, private keys, credentials, prompts, request bodies and headers) are redacted before the line is written, nested objects included.",
            "Masking runs at ingest. Credential-shaped values are replaced with [REDACTED] before the line is stored — and again on the way out.",
            "Grafana Alloy routes the line. Its loki.process pipeline promotes orgId to structured metadata and uses stage.tenant to send the line to the logTenant organization's Loki tenant. The stored line is the service's whole JSON record — message plus every field the service logged (error, status, code, requestId, trace_id and the rest). Alloy used to cut the line down to its message, which threw those fields away at ingest; nothing is dropped now. A line that isn't JSON (nginx, Postgres) is stored as written.",
            "A line with no logTenant goes to _infra. Anything written outside a request scope — service startup, background workers, nginx, Postgres, Loki itself — lands in the infrastructure tenant, visible only to system administrators. This is fail-closed by construction.",
            "A search compiles to LogQL server-side. Your filter is parsed, validated against the field allow-list, and combined with the tenant header taken from your token.",
            "Loki answers within its tenant only. The organization scope is a property of the request to Loki, not a clause in the query."
          ]
        },
        {
          "type": "text",
          "content": "Lines about another organization"
        },
        {
          "type": "text",
          "content": "A line routes to one organization's tenant, and that organization sees every field on it. So a line written while handling one organization's request that names a different organization — a system administrator acting on an organization, a parent organization on its team, a connector owner sharing a runner — would show the other organization's ids, and the acting user, to whichever tenant it landed in."
        },
        {
          "type": "text",
          "content": "The logger decides this centrally, not each call site:"
        },
        {
          "type": "list",
          "items": [
            "Its own organization. logTenant is the request's organization, or — for a background job with no request — the orgId the line names.",
            "Another organization. When the line's explicit orgId differs from the request's, or it carries targetOrgId, teamOrgId, ownerOrgId, childOrgId, sourceOrgId, otherOrgId, organizationId, parentOrgId, parentOrganizationId, callerOrgId or requestedOrgId naming another organization, logTenant is cleared and the line goes to _infra, readable only by system administrators. Its fields are kept for them."
          ]
        },
        {
          "type": "text",
          "content": "Call sites follow two rules: name another organization only through orgId or one of those keys (so the rule sees it), and never put another organization's names or members' emails in a line written for a request — log their ids, which the rule routes to _infra."
        },
        {
          "type": "text",
          "content": "Why your view is sparser than a raw container log"
        },
        {
          "type": "text",
          "content": "Infrastructure noise is not yours. And because a pod is shared — one platform replica serves every organization — \"the whole log file for this container\" is not something an organization can be shown. The raw view and the download give you your lines from that stream, and say so in the file."
        },
        {
          "type": "text",
          "content": "Why masking happens at ingest"
        },
        {
          "type": "text",
          "content": "Masking only the display would leave the real value in storage and still matchable. Someone could search for a guess and learn from whether it hit, confirming the secret even though the line renders as [REDACTED]. Masking at write time closes that, and is also why a search term that looks like a credential is refused outright."
        },
        {
          "type": "text",
          "content": "Masking is a net under the rule that services should not log secrets in the first place — not a licence to log them."
        }
      ]
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "text",
          "content": "Platform settings"
        },
        {
          "type": "table",
          "headers": [
            "Setting",
            "Where",
            "Note"
          ],
          "rows": [
            [
              "LOKI_URL",
              "ops-center env",
              "Defaults to http://loki:3100"
            ],
            [
              "LOKI_BASE_SELECTOR",
              "ops-center env",
              "Anchor matcher when no label is constrained; defaults to service_name=~\".+\""
            ]
          ]
        },
        {
          "type": "text",
          "content": "Loki settings"
        },
        {
          "type": "text",
          "content": "All five live in each target's config/loki/loki-config.yml."
        },
        {
          "type": "table",
          "headers": [
            "Setting",
            "Why it is required"
          ],
          "rows": [
            [
              "auth_enabled: true",
              "Turns on per-organization tenancy. Every Loki client must then send X-Scope-OrgID, Grafana included"
            ],
            [
              "multi_tenant_queries_enabled: true",
              "Lets an administrator read several tenants in one query"
            ],
            [
              "allow_structured_metadata: true",
              "Required, or Loki rejects the orgId metadata Alloy attaches"
            ],
            [
              "deletion_mode: filter-and-delete",
              "Enables per-tenant deletion when an organization is removed"
            ],
            [
              "retention_period: ${LOG_RETENTION_HOURS:-720}h",
              "30 days by default; expanded by -config.expand-env"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Storage size"
        },
        {
          "type": "text",
          "content": "Loki keeps its chunks in the RustFS loki bucket. Each stored line is the service's whole JSON record, not just its message, so plan for about 7× the log storage that message-only lines took."
        },
        {
          "type": "text",
          "content": "Measured with the platform's own logger on 400 call sites sampled from the 1,627 in the services (their real messages and field names, synthetic values, request context stamped as it is in production):"
        },
        {
          "type": "table",
          "headers": [
            "",
            "Message only (before)",
            "Whole record (after)"
          ],
          "rows": [
            [
              "Mean bytes per line",
              "43",
              "380"
            ],
            [
              "Median bytes per line",
              "37",
              "378"
            ],
            [
              "Raw volume",
              "1×",
              "8.9×"
            ],
            [
              "Compressed (gzip, a stand-in for Loki's chunk compression)",
              "1×",
              "7.2×"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The per-line random ids (requestId, trace_id, orgId) are most of the growth and barely compress. Loki's ingestion limits are raised to match (see limits_config: 40/80 MB/s per tenant, 12/48 MB per stream, lines over 256 KB truncated)."
        },
        {
          "type": "text",
          "content": "Sizing: at the default 30-day retention, size the RustFS volume for roughly 7× the loki bucket's size before this change, or keep the volume and lower LOG_RETENTION_HOURS to about a seventh of the window (≈ 4 days for the same footprint). The post-deploy check in Deploy operations → Log ingestion measures the real growth on your install."
        },
        {
          "type": "text",
          "content": "Steps"
        },
        {
          "type": "list",
          "items": [
            "Set auth_enabled: true in the target's loki-config.yml, along with the other Loki settings above. Tenancy does not work without it.",
            "Point every Loki client at a tenant. With auth on, any client that does not send X-Scope-OrgID is refused — including Grafana.",
            "Confirm logTenant reaches Alloy. Tenancy depends on it: the logger sets it, Alloy (config/alloy/config.alloy) routes on it (and promotes orgId to structured metadata for filtering). Lines missing it become _infra lines.",
            "Regenerate the masking stages rather than hand-editing them:"
          ]
        },
        {
          "type": "text",
          "content": "bash node scripts/gen-alloy-masking.mjs # print the block node scripts/gen-alloy-masking.mjs --write # rewrite the block in all four config.alloy files node scripts/gen-alloy-masking.mjs --check # CI: fail if a config drifted"
        },
        {
          "type": "text",
          "content": "They are generated from packages/api-core/src/utils/sensitive-patterns.ts, the single source shared with the logger and the read path. The script reads api-core's built lib/, so rebuild api-core after editing the patterns."
        },
        {
          "type": "list",
          "items": [
            "Grant logs:export deliberately. Viewing rides observability:read, which the built-in Member role already has; export is granted to admins and owners by default so an organization can let members read logs on screen while withholding bulk egress."
          ]
        },
        {
          "type": "text",
          "content": "If Loki is unreachable — a LEAN deployment omits it — the pages render an empty state with a banner rather than an error."
        }
      ]
    },
    {
      "id": "what-you-can-see",
      "title": "What you can see",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "You are",
            "You see"
          ],
          "rows": [
            [
              "A member of an organization",
              "Only lines your organization produced"
            ],
            [
              "A system administrator",
              "The _infra tenant by default; any organization, or several (up to 100 tenants per query, _infra included), by selecting them. Reading an organization's tenant is audited as observability.logs.cross-org-read"
            ]
          ]
        }
      ]
    },
    {
      "id": "searching",
      "title": "Searching",
      "blocks": [
        {
          "type": "code",
          "content": "level:error service_name:platform \"connection refused\" -healthz /timed? out/"
        },
        {
          "type": "table",
          "headers": [
            "Form",
            "Meaning"
          ],
          "rows": [
            [
              "field:value",
              "Exact match on an allow-listed field"
            ],
            [
              "\"quoted phrase\" or a bare word",
              "The line contains this text — anywhere in the stored record, so \"returned 409\" finds a line whose error field says it"
            ],
            [
              "-term",
              "The line does not contain this text"
            ],
            [
              "/regex/",
              "The line matches this regular expression"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Allow-listed fields: service_name, service, level, pod, container, event, eventCategory, actor, pluginName, orgId, trace_id, requestId. An unrecognized field is an error rather than a silently ignored filter. trace_id and requestId live in the stored record, so their filters parse it (| json) first; orgId is structured metadata and needs no parsing."
        },
        {
          "type": "text",
          "content": "Regular expressions are safe to use freely: Loki evaluates them with RE2, which is linear-time and has no catastrophic-backtracking failure mode."
        },
        {
          "type": "text",
          "content": "Time range"
        },
        {
          "type": "text",
          "content": "Presets (15m / 1h / 6h / 24h / 7d / 30d), or an absolute range. Clicking a bar in the volume histogram zooms to that bucket. A request wider than LOG_RETENTION_HOURS (30 days by default) is narrowed to that window with a banner; a to in the future is refused."
        }
      ]
    },
    {
      "id": "reading-an-entry",
      "title": "Reading an entry",
      "blocks": [
        {
          "type": "text",
          "content": "The row shows the record's message. Expand it (the › chevron) for the record's own fields — error, status, code and requestId first, the rest alphabetically, nested values as compact JSON — then the stream labels and structured metadata, plus:"
        },
        {
          "type": "list",
          "items": [
            "Copy line (the whole stored record) / Copy as JSON",
            "Show context — the lines either side of it in the same stream",
            "View trace — the logger stamps trace_id into the record, so you can jump straight to the distributed trace"
          ]
        },
        {
          "type": "text",
          "content": "View as text renders the current selection as a plain-text extract."
        }
      ]
    },
    {
      "id": "downloading",
      "title": "Downloading",
      "blocks": [
        {
          "type": "text",
          "content": "Two formats: .log (plain text) or .jsonl (one JSON object per line, labels preserved). Either way each line is the whole stored record, fields included."
        },
        {
          "type": "text",
          "content": "The download runs the same compiled query, tenant scope and masking as the search on screen — it is not a separate path, so you get exactly what you can see. Each file opens with a preamble recording the organization, filter, window and masking notice."
        },
        {
          "type": "table",
          "headers": [
            "Property",
            "Value"
          ],
          "rows": [
            [
              "Permission",
              "logs:export (separate from viewing), plus the org's administrative actions require MFA policy when it is on (machine credentials pass)"
            ],
            [
              "Cap",
              "100 MB, 1,000,000 entries or 60 seconds, whichever comes first"
            ],
            [
              "Truncation",
              "A truncated file says so on its last line"
            ],
            [
              "Audit",
              "Recorded as observability.logs.export"
            ],
            [
              "Impersonation",
              "Refused during a read-only impersonation session"
            ]
          ]
        }
      ]
    },
    {
      "id": "what-gets-masked",
      "title": "What gets masked",
      "blocks": [
        {
          "type": "text",
          "content": "JWTs, Bearer tokens, AWS access keys, Stripe / GitHub (classic and fine-grained) / GitLab / Slack tokens, credentials embedded in connection strings and URLs, ?token=-style query parameters, inline secret= assignments, private-key headers, and AWS account identifiers."
        }
      ]
    },
    {
      "id": "related",
      "title": "Related",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Audit Events — the tamper-evident record of who did what",
            "Permissions — observability:read and logs:export",
            "Environment Variables — LOKI_URL, LOKI_BASE_SELECTOR"
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/observability-logs.md"
};
