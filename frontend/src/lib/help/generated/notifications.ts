// GENERATED FROM docs/notifications.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 487c1072cf0c81f35f39ed6e12d6242b5d6e687af3cd40256ee4487d767cdf01
// SPDX-License-Identifier: Apache-2.0
import { Bell } from 'lucide-react';
import type { HelpTopic } from '../types';

export const notificationsTopic: HelpTopic = {
  "icon": Bell,
  "id": "notifications",
  "title": "Notifications",
  "description": "Email, Slack, webhooks and the in-app inbox — what an operator enables and what an organization configures",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Every way Pipeline Builder tells a human something: email, Slack, outbound webhooks, and the in-app inbox."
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
            "The two halves are not connected in the product. An org admin can fill in every notification setting — recipients, digests, an external security address — and have all of it deliver nothing, because EMAIL_ENABLED is false on the instance. Nothing in the org-facing UI says so.",
            "Email is off out of the box on a laptop install. Both local targets ship EMAIL_ENABLED=false; both AWS targets ship true.",
            "Only the platform service holds mail credentials. Every other service that sends mail goes through platform's internal relay, which accepts a fixed caller list and resolves recipients itself.",
            "In-app is the source of truth for ecosystem notices; email is the courtesy copy. Turning email off never loses an in-app message.",
            "Leave SES_ACCESS_KEY_ID blank on AWS. A non-empty value overrides the instance role or Pod Identity and sending fails with InvalidClientTokenId.",
            "The AWS provision fails on a placeholder Slack webhook, on purpose — so nobody discovers at 3am that alerts were going nowhere.",
            "A new SES account is sandboxed: 200 messages a day, verified recipients only. admin@internal, the default bootstrap identifier, is not a verified recipient.",
            "DKIM verification is asynchronous. The stack reaches CREATE_COMPLETE before email actually works."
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
          "content": "Two people configure this, and they configure different halves:"
        },
        {
          "type": "table",
          "headers": [
            "Who",
            "Decides"
          ],
          "rows": [
            [
              "Operator",
              "Whether the instance can send email at all, and where platform-wide alerts land"
            ],
            [
              "Organization admin",
              "Who in their org hears about what, and on which channel"
            ]
          ]
        },
        {
          "type": "note",
          "content": "Read this first. The two halves are not connected in the product. The one place the platform switch surfaces to an org admin is the Send test button on an email alert destination, which reports email-disabled. If you operate an instance, tell your org admins which channels actually work."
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
            "The operator sets one master switch and one sender identity. EMAIL_ENABLED plus EMAIL_PROVIDER (smtp or ses) are read by the platform service only.",
            "Other services relay through platform. They call POST /internal/notify-email, which is service-token-only and accepts exactly six callers — billing, compliance, ops-center, plugin, quota and reporting — each limited to its own request shape (tenant email, report email, quota notice, offer notice, alert email, ecosystem notice). No other service holds SMTP or SES credentials.",
            "Alerts split on tenancy. Alertmanager routes tenancy: platform (or unlabelled) alerts to the ops-team Slack channels, and tenancy: org alerts to the ops-center service instead, which fans them out to that org's own destinations. The org route sets continue: false, so a per-org alert never reaches the ops channels.",
            "Per-org destinations are the org admin's choice — Slack, an HTTPS webhook, in-app, or email — and the alert relay needs ALERT_WEBHOOK_INSTANCE_TOKEN wired on both sides.",
            "Plugin-security and compliance webhooks bypass all of that, sent by those services directly to the org's configured URL.",
            "The in-app inbox is always on, so it is the one channel that cannot be misconfigured into silence."
          ]
        }
      ]
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "text",
          "content": "As the operator:"
        },
        {
          "type": "list",
          "items": [
            "Decide whether email works at all — set EMAIL_ENABLED and pick a provider. See Platform: outbound email for every variable and its default.",
            "On AWS, let setup.sh --email provision the sending path — domain identity with Easy DKIM, a configuration set plus SNS topic for bounces and complaints, a scoped IAM grant, and the .env edits. See SES on the AWS targets, and note the two things the deploy cannot do for you.",
            "Set both ops Slack webhooks. The AWS provision refuses to continue on a CHANGE_ME placeholder — see The provision fails on a placeholder webhook.",
            "Wire the alert relay token on both sides so per-org alerts can reach the ops-center service. See The alert relay token.",
            "Verify with a real send, not by reading config:"
          ]
        },
        {
          "type": "text",
          "content": "bash SMOKE_EMAIL_TO=you@example.com bash deploy/bin/post-provision-smoke.sh k8s"
        },
        {
          "type": "list",
          "items": [
            "Tell your org admins which channels work. Nothing in the product will."
          ]
        },
        {
          "type": "text",
          "content": "As an organization admin:"
        },
        {
          "type": "list",
          "items": [
            "Add alert destinations for your org — Slack, HTTPS webhook, in-app or email — and use Send test on each. An email destination reporting email-disabled means the operator has email off."
          ]
        },
        {
          "type": "text",
          "content": "Each destination in the list then shows its last delivery (delivery: when, whether it worked, the failure class — timeout, rejected, unreachable or unknown-channel — and how many attempts in a row have failed). After 3 failures in a row the org's owners and admins are emailed once; nothing more is sent about that destination until it delivers again. The platform's own AlertRelayDeliveryFailing alert fires only when a channel fails for at least two orgs and half of those using it, so one org's revoked webhook reaches that org, not the operator's pager."
        },
        {
          "type": "list",
          "items": [
            "Set who hears what: per-org alert rules, plugin security notifications, and compliance notifications.",
            "Choose a digest mode where offered — immediate, daily or weekly.",
            "Check Order of operations before assuming a missing notification is a bug; Symptoms lists what each misconfiguration looks like."
          ]
        }
      ]
    },
    {
      "id": "the-channels",
      "title": "The channels",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Channel",
            "Who configures it",
            "Gated by"
          ],
          "rows": [
            [
              "Email",
              "operator (whether) + org admin (who)",
              "EMAIL_ENABLED on the platform service"
            ],
            [
              "Ops-team Slack (platform-wide alerts)",
              "operator only",
              "SLACK_CRITICAL_WEBHOOK_URL / SLACK_WARNING_WEBHOOK_URL"
            ],
            [
              "Per-org Slack / HTTPS webhook / in-app / email (alerts)",
              "org admin",
              "ALERT_WEBHOOK_INSTANCE_TOKEN wired on both sides"
            ],
            [
              "Per-org HTTPS webhook (plugin security, compliance)",
              "org admin",
              "nothing platform-level — sent by the plugin / compliance service directly"
            ],
            [
              "In-app inbox (/dashboard/inbox?tab=messages)",
              "nobody — always on",
              "the message service (MESSAGE_ENABLED, defaults on)"
            ],
            [
              "SNS email (SES bounces/complaints)",
              "operator, AWS targets only",
              "ALERT_EMAIL"
            ]
          ]
        },
        {
          "type": "text",
          "content": "In-app is the source of truth for ecosystem notices; email is the courtesy copy. Turning email off never loses an in-app message."
        }
      ]
    },
    {
      "id": "platform-outbound-email",
      "title": "Platform: outbound email",
      "blocks": [
        {
          "type": "text",
          "content": "One switch, one sender identity, one provider. All of it is read by the platform service only — no other service holds SMTP or SES credentials. Other services send through platform's internal relay (POST /internal/notify-email), which is service-token-only and accepts exactly six callers: billing, compliance, ops-center, plugin, quota and reporting. GET /internal/notify-email/status lets ask-agent, ops-center, plugin and reporting ask whether email is on."
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default (code)",
            "Notes"
          ],
          "rows": [
            [
              "EMAIL_ENABLED",
              "false",
              "The master switch. Anything but the literal string true is off."
            ],
            [
              "EMAIL_PROVIDER",
              "smtp",
              "smtp or ses. An unrecognized value logs a warning and falls back to SMTP."
            ],
            [
              "EMAIL_FROM",
              "noreply@example.com",
              "Envelope sender. On the AWS targets this must match the address the IAM policy allows."
            ],
            [
              "EMAIL_FROM_NAME",
              "Platform",
              "Display name. Every shipped .env.example overrides it to pipeline-builder."
            ],
            [
              "SMTP_HOST / SMTP_PORT / SMTP_SECURE",
              "localhost / 587 / false",
              ""
            ],
            [
              "SMTP_USER / SMTP_PASS",
              "empty",
              "An empty SMTP_USER means the transport is built with no auth rather than with empty credentials."
            ],
            [
              "SES_REGION",
              "AWS_REGION, else us-east-1",
              "SES identities are regional."
            ],
            [
              "SES_ACCESS_KEY_ID / SES_SECRET_ACCESS_KEY",
              "empty",
              "Leave these blank on AWS. A non-empty access key id makes the SES client use static credentials, overriding the instance role or Pod Identity association — sending then fails with InvalidClientTokenId. deploy/aws/ec2/bin/bootstrap.sh blanks them defensively for exactly this reason."
            ],
            [
              "EMAIL_SEND_TIMEOUT_MS",
              "10000",
              "Upper bound on one send, per transport phase. Sends are awaited inline on request paths, so a stalled mail server fails fast instead of holding the request for minutes; a timeout counts on platform_email_send_total{outcome=\"failure\"}."
            ],
            [
              "SES_CONFIGURATION_SET",
              "empty",
              "Applied to every SES send. Empty means no configuration set; sends still work, but bounces and complaints go nowhere you can see."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Where it is off, and where it is on"
        },
        {
          "type": "table",
          "headers": [
            "Target",
            "EMAIL_ENABLED in .env.example",
            "SLACK_*_WEBHOOK_URL in .env.example"
          ],
          "rows": [
            [
              "deploy/local/docker",
              "false",
              "empty — the deliberate \"no ops Slack\" choice"
            ],
            [
              "deploy/local/minikube",
              "false",
              "empty"
            ],
            [
              "deploy/aws/ec2",
              "true",
              "CHANGE_ME — the provision fails until you decide"
            ],
            [
              "deploy/aws/eks",
              "true",
              "CHANGE_ME"
            ]
          ]
        },
        {
          "type": "text",
          "content": "So on a laptop install, email is off out of the box. Invitations, email verification and anonymous plugin submissions behave accordingly — see Symptoms."
        },
        {
          "type": "text",
          "content": "SES_CONFIGURATION_SET is only present in the ec2 and eks .env.example files. The docker target neither ships the key nor passes it to the platform container in docker-compose.yml, so it cannot be set there at all. On minikube it is absent from .env.example but would be picked up if added, because the k8s targets build the app-env ConfigMap from the whole .env."
        },
        {
          "type": "text",
          "content": "SES on the AWS targets"
        },
        {
          "type": "text",
          "content": "setup.sh --email (the default on both AWS targets; --no-email opts out) provisions the sending path and wires the app to it in one step:"
        },
        {
          "type": "list",
          "items": [
            "A domain identity with Easy DKIM. EKS calls"
          ]
        },
        {
          "type": "text",
          "content": "sesv2 create-email-identity for the deploy domain and UPSERTs the three <token>._domainkey.<domain> CNAMEs into the public hosted zone. EC2 does the same through AWS::SES::EmailIdentity in deploy/aws/ec2/template.yaml, with the DKIM CNAMEs going to the public HostedZoneId. Pass CREATE_SES_IDENTITY=false (EKS) / CreateSesIdentity=false (EC2) when the domain is already a verified identity in the account."
        },
        {
          "type": "list",
          "items": [
            "A configuration set plus an SNS topic for BOUNCE, COMPLAINT and"
          ]
        },
        {
          "type": "text",
          "content": "REJECT events — <cluster>-email-events on EKS, <stack>-email-events on EC2. SES enforces reputation at the account level, so this is how you find out before SES throttles you rather than after."
        },
        {
          "type": "list",
          "items": [
            "ALERT_EMAIL, when given, is subscribed to that SNS topic by email. It is"
          ]
        },
        {
          "type": "text",
          "content": "not an application setting and the platform never reads it — it is a human address for SES reputation warnings. You must confirm the subscription email AWS sends, or the subscription stays pending and delivers nothing."
        },
        {
          "type": "list",
          "items": [
            "A scoped IAM grant. ses:SendEmail and ses:SendRawEmail on identity/*"
          ]
        },
        {
          "type": "text",
          "content": "and the configuration set, with a condition on ses:FromAddress equal to EMAIL_FROM (EC2 falls back to noreply@<domain> when EmailFrom is empty). The condition is the scope; the rest is what SES authorizes against — the platform's nodemailer SES transport submits a raw message (SendRawEmail), SES checks every identity on a message (in the sandbox, each recipient's too), and every send routes through the configuration set. EKS binds it to the platform ServiceAccount via Pod Identity; EC2 attaches it to the instance role. A mismatch between EMAIL_FROM and the address in the policy is an AccessDenied at send time, not at deploy time."
        },
        {
          "type": "list",
          "items": [
            "The .env edits. EMAIL_ENABLED, EMAIL_PROVIDER=ses, EMAIL_FROM,"
          ]
        },
        {
          "type": "text",
          "content": "EMAIL_FROM_NAME, SES_CONFIGURATION_SET and a SES_REGION pinned to the actual deploy region. On EKS, EMAIL_PROVIDER and SES_CONFIGURATION_SET are also applied on every re-deploy (pb_wire_ses_provider), but only to an .env still holding the template's SMTP placeholders — a real SMTP relay is kept."
        },
        {
          "type": "text",
          "content": "Two things the deploy cannot do for you:"
        },
        {
          "type": "list",
          "items": [
            "DKIM verification is asynchronous — minutes to hours after the CNAMEs"
          ]
        },
        {
          "type": "text",
          "content": "publish. The stack reaches CREATE_COMPLETE first."
        },
        {
          "type": "list",
          "items": [
            "A new SES account is sandboxed: 200 messages a day, and only to verified"
          ]
        },
        {
          "type": "text",
          "content": "recipients, until you request production access. Smoke-testing in the sandbox means verifying a real recipient address — admin@internal, the default bootstrap identifier, is not one."
        },
        {
          "type": "text",
          "content": "EKS re-runs of setup.sh reuse an existing IAM policy rather than rewriting it. If you change EMAIL_FROM later, or are upgrading a cluster deployed before the grant covered SendRawEmail, the old document stays and sends fail with AccessDeniedException ... ses:SendRawEmail. Delete the <cluster>-eks-ses policy and re-run, or publish the new document in place (no restart needed):"
        },
        {
          "type": "code",
          "content": "aws iam create-policy-version --set-as-default \\\n  --policy-arn arn:aws:iam::<account>:policy/<cluster>-eks-ses \\\n  --policy-document file://ses-policy.json",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Moving the account out of the sandbox (mailbox, custom MAIL FROM, DMARC, bounce alerts, production access) is a checklist in AWS deployment → Going to production."
        },
        {
          "type": "text",
          "content": "Verifying it"
        },
        {
          "type": "text",
          "content": "deploy/bin/post-provision-smoke.sh sends a real message through the running platform pod:"
        },
        {
          "type": "code",
          "content": "SMOKE_EMAIL_TO=you@example.com bash deploy/bin/post-provision-smoke.sh k8s",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "It skips when EMAIL_ENABLED is not true, and skips when neither SMOKE_EMAIL_TO nor ALERT_EMAIL is set. A failure points at EMAIL_* in .env and at the platform egress NetworkPolicy."
        }
      ]
    },
    {
      "id": "platform-alertmanager-and-ops-team-slack",
      "title": "Platform: Alertmanager and ops-team Slack",
      "blocks": [
        {
          "type": "text",
          "content": "Platform-wide alerts (tenancy: platform, or no tenancy label) go to the ops-team Slack channels — #ops-pager for severity: critical, #ops-warnings for severity: warning. Per-org alerts (tenancy: org + an org_id label) are relayed to the ops-center service instead and never reach the ops channels; the route sets continue: false."
        },
        {
          "type": "text",
          "content": "The two Slack webhooks"
        },
        {
          "type": "text",
          "content": "SLACK_CRITICAL_WEBHOOK_URL and SLACK_WARNING_WEBHOOK_URL live in .env. They are never written into config/alertmanager/alertmanager.yml. The receivers use api_url_file, reading the URL from a mounted file per notification:"
        },
        {
          "type": "table",
          "headers": [
            "Mounted path",
            "Source"
          ],
          "rows": [
            [
              "/etc/alertmanager-slack/critical-url",
              "SLACK_CRITICAL_WEBHOOK_URL"
            ],
            [
              "/etc/alertmanager-slack/warning-url",
              "SLACK_WARNING_WEBHOOK_URL"
            ],
            [
              "/etc/alertmanager-secrets/relay-token",
              "ALERT_WEBHOOK_INSTANCE_TOKEN"
            ]
          ]
        },
        {
          "type": "text",
          "content": "On the k8s targets those are the alertmanager-slack and alertmanager-relay Secrets, created by pb_secret in deploy/bin/k8s-resources.sh; on docker they are compose secrets. A Slack incoming-webhook URL is bearer-equivalent — anyone holding it can post to the channel — so it belongs in a Secret, not in a ConfigMap that anyone with namespace read access can read. Rotating a URL is a Secret update plus a pod restart, with no config change, because Alertmanager re-reads the file."
        },
        {
          "type": "text",
          "content": "The provision fails on a placeholder webhook — on purpose"
        },
        {
          "type": "text",
          "content": "Every target's setup runs pb_check_alert_delivery (deploy/bin/gen-env-secrets.sh) before it creates the Alertmanager Secret/ConfigMap, and treats a non-zero return as fatal:"
        },
        {
          "type": "list",
          "items": [
            "deploy/local/docker/bin/setup.sh",
            "deploy/local/minikube/bin/setup.sh",
            "deploy/aws/ec2/bin/startup.sh",
            "deploy/aws/eks/bin/setup.sh"
          ]
        },
        {
          "type": "text",
          "content": "It fails the deploy when either URL is still CHANGE_ME or otherwise malformed, and it also fails when alertmanager.yml itself contains api_url:, CHANGE_ME or T00000000 — i.e. when somebody pasted a credential back into the world-readable ConfigMap."
        },
        {
          "type": "text",
          "content": "Why it is a deploy gate rather than a runtime warning: you should finish a deploy already knowing your alerts will arrive. A placeholder webhook id lets every layer report success — Prometheus fires, Alertmanager routes, Slack answers 404 — and the only trace is a line in a pod log. Checking at deploy time puts the answer in front of the one person who is already watching and can fix it in seconds, so the first real alert is also the first proof rather than the first test."
        },
        {
          "type": "text",
          "content": "The check goes further than syntax: unless SKIP_ALERT_TEST_SEND=1 is set, it posts a labelled test message to each webhook. Slack answering 403/404/410 — a revoked webhook, an archived channel, an uninstalled app — is indistinguishable from a placeholder at alert time, so a definitive rejection fails the deploy. Not being able to reach Slack from the machine running setup (no egress, a proxy) only warns; the cluster's own path is proven afterwards by post-provision-smoke.sh, which fires a real test alert and watches Alertmanager's alertmanager_notifications_total / _failed_total counters."
        },
        {
          "type": "text",
          "content": "Running without ops-team Slack is a supported choice. Set both keys to an empty value. The check then prints a banner naming exactly what stops working — platform-wide alerts fire into Alertmanager and go no further, visible only in Alertmanager's own UI and API; per-org destinations are unaffected — and succeeds. What it will not do is let a placeholder through silently. The local targets ship both keys empty for this reason; the AWS targets ship CHANGE_ME, because a production deploy has to make the call explicitly."
        },
        {
          "type": "text",
          "content": "pb_gen_env_secrets skips SLACK_* when filling CHANGE_ME placeholders (you cannot generate someone else's webhook URL), which is why they are the one pair of CHANGE_ME values that survives secret generation."
        },
        {
          "type": "text",
          "content": "The alert relay token"
        },
        {
          "type": "text",
          "content": "ALERT_WEBHOOK_INSTANCE_TOKEN is generated by gen-env-secrets and wired into both ends:"
        },
        {
          "type": "list",
          "items": [
            "Alertmanager reads it from /etc/alertmanager-secrets/relay-token"
          ]
        },
        {
          "type": "text",
          "content": "(credentials_file) and presents it as a Bearer token, together with an X-Alertmanager-Instance: alertmanager header, on POST http://ops-center:3000/observability/alert-webhook."
        },
        {
          "type": "list",
          "items": [
            "ops-center (which serves the relay since the operations control plane"
          ]
        },
        {
          "type": "text",
          "content": "was split out of platform) receives it as ALERT_WEBHOOK_INSTANCES=[{\"id\":\"alertmanager\",\"token\":\"…\",\"previousToken\":\"…\"}], built from the same value by docker-compose.yml / k8s/ops-center.yaml."
        },
        {
          "type": "text",
          "content": "With no instances configured the relay answers 503 and no per-org alert destination ever fires. An unknown instance id or a mismatched token is rejected. ALERT_WEBHOOK_INSTANCE_TOKEN_PREVIOUS exists only for a rotation overlap — ops-center accepts both while it is set, so Alertmanager can be restarted on the new token without dropping alerts. See Secret Rotation."
        }
      ]
    },
    {
      "id": "organization-alert-destinations",
      "title": "Organization: alert destinations",
      "blocks": [
        {
          "type": "text",
          "content": "Dashboard → Observability → Alert destinations (/dashboard/observability/alert-destinations; the alert pages are palette-only in the sidebar). Viewing needs observability:read, which the built-in Member role holds. Creating, editing, deleting and Send test all need observability:write, enforced on the route as well as in the UI."
        },
        {
          "type": "text",
          "content": "Four channels:"
        },
        {
          "type": "table",
          "headers": [
            "Channel",
            "Target",
            "Behaviour"
          ],
          "rows": [
            [
              "slack",
              "Slack incoming-webhook URL",
              "Rendered as a coloured attachment — red critical, yellow warning, plus a ✅ on resolve"
            ],
            [
              "webhook",
              "any HTTPS endpoint",
              "Receives the Alertmanager payload unchanged"
            ],
            [
              "in-app",
              "none",
              "Appends a row to the org's inbox (/dashboard/inbox?tab=messages), authored by the system org"
            ],
            [
              "email",
              "an address",
              "ops-center hands it to platform's relay (the alert-email leg) — only works when EMAIL_ENABLED=true. A retried webhook does not re-send an identical (alert, recipient) email inside the dedupe window"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Each destination carries a minSeverity and an enabled flag. Targets are masked on read-back because a webhook URL is itself a credential: a Slack or webhook URL reads back as its origin only (https://hooks.slack.com/•••• — none of the path, query or userinfo, where the secret lives), and an email address as •••• plus its last 12 characters (the last 4 for a very short one). The API never returns the raw value after creation. Both webhook transports resolve and pin the target address and refuse redirects."
        },
        {
          "type": "text",
          "content": "Deleting a destination is a soft delete: deleted ones are listed separately and can be restored or purged, both of which need observability:write plus a fresh step-up. Every write is audited (alert.destination.create, .update, .delete, .restore, .purge, .test)."
        },
        {
          "type": "text",
          "content": "Send test delivers a real info-severity test alert to one destination with a bounded timeout (ALERT_DELIVERY_TIMEOUT_MS, 5 s). This is the only place in the product where the platform email switch is visible to an org admin: an email destination reports the skip reason email-disabled rather than claiming success."
        },
        {
          "type": "text",
          "content": "What actually fires per-org"
        },
        {
          "type": "text",
          "content": "Out of the box, four shipped rules in deploy/*/config/prometheus/alert-rules.yml carry tenancy: org and an org_id label, and therefore reach org destinations: LokiRateCapBreach, PluginBuildFailureRateHigh, PipelineDeployFailed and PipelineStageFailureRateHigh. An org rule must keep org_id through every aggregation (or re-derive it with label_replace, as LokiRateCapBreach does): the org route ends continue: false, so an org alert without one would reach no destination at all — test/deploy-contracts checks this. A platform-side fault that tenants feel, such as PooledQuotaResolutionDenying, is tenancy: platform and pages the ops channels."
        },
        {
          "type": "text",
          "content": "Dashboard → Observability → Alert rules lets an org author its own rules (observability:read to view, observability:write to change). A PromQL matcher walk pins every selector to the authoring org's org_id, so a rule cannot span tenants, and the rendered rule carries tenancy: org so the relay routes it."
        },
        {
          "type": "text",
          "content": "Be aware of the gap: those authored rules are rendered by GET /observability/alert-rules/materialized.yml (platform:read), and no shipped deploy target fetches that document into Prometheus. Every target's prometheus.yml lists exactly one rule_files entry, /etc/prometheus/alert-rules.yml. Until an operator wires the materialized document in, org-authored rules are stored and previewable but never evaluated."
        }
      ]
    },
    {
      "id": "organization-plugin-security-notifications",
      "title": "Organization: plugin security notifications",
      "blocks": [
        {
          "type": "text",
          "content": "Dashboard → Settings → Organization → Pipelines → \"Plugin security notifications\" (/dashboard/settings?tab=organization&section=pipelines#plugin-security)."
        },
        {
          "type": "text",
          "content": "The card is visible with org_settings:write or plugins:read; the write controls and Send test need org_settings:write. The routes match: GET is plugins:read, PUT and POST …/test are org_settings:write, and the test is rate-limited to 5 per minute per org because it can reach people and an external endpoint."
        },
        {
          "type": "text",
          "content": "Two notices are routed here:"
        },
        {
          "type": "list",
          "items": [
            "N30 — a plugin version was blocked. The build failed a scan gate"
          ]
        },
        {
          "type": "text",
          "content": "(IMAGE_SCAN_UNAVAILABLE, or fixable Critical findings over the platform floor) and nothing was stored. Always sent immediately, regardless of the digest setting."
        },
        {
          "type": "list",
          "items": [
            "N31 — a rescan found new Critical/High findings in a version already"
          ]
        },
        {
          "type": "text",
          "content": "stored (or a known finding newly listed on CISA KEV). Honours the org's Rescan findings toggle and digest mode, and is deduplicated per (version, CVE, KEV status) for 180 days. When the org's pipelines run the version, its pipeline owners hear it too (notifyPipelineOwners)."
        },
        {
          "type": "text",
          "content": "Two more go to the org's pipeline owners (pipelines:write) rather than the plugin security recipients, while notifyPipelineOwners is on (the default):"
        },
        {
          "type": "list",
          "items": [
            "N32 — a pipeline is running a vulnerable plugin. A lookup or runtime"
          ]
        },
        {
          "type": "text",
          "content": "check graded a pipeline's plugin version error or louder. Immediate, deduplicated per (pipeline, version) per 24 hours."
        },
        {
          "type": "list",
          "items": [
            "N33 — a risk acceptance lapsed, so the pipeline's findings are live again."
          ]
        },
        {
          "type": "text",
          "content": "The remediation notices (see Automatic remediation) are all transactional and also go to the org's security webhook. N36, N37 and N39 follow the same recipients, external address and digest setting as N31 (the sender batches them like N31):"
        },
        {
          "type": "list",
          "items": [
            "N36 — a fixed version was published, or is awaiting approval in propose"
          ]
        },
        {
          "type": "text",
          "content": "mode."
        },
        {
          "type": "list",
          "items": [
            "N37 — a remediation rollout finished or paused. Also sent to the pipeline"
          ]
        },
        {
          "type": "text",
          "content": "owners (pipelines:write) of affected organizations when their notifyPipelineOwners is on. It is also sent (\"Rollout paused\", with the reason and how many attempts were made) when a published fix's rollout never started and is no longer retried — the pipeline service refused it, or 5 attempts failed; Retry on the remediation starts it again. Not sent when the give-up follows a manual Retry: the person who pressed it sees the answer."
        },
        {
          "type": "list",
          "items": [
            "N39 — the owner request: the findings a remediation couldn't fix, each with"
          ]
        },
        {
          "type": "text",
          "content": "its package, CVE, fixed version, reason and the upgrade level it would need. Sent once per remediation."
        },
        {
          "type": "text",
          "content": "N38 — a pipeline was rolled back off a fix version, or couldn't be because its previous version is gone. It goes only to that pipeline's organization's pipeline owners (when notifyPipelineOwners is on), always immediately."
        },
        {
          "type": "text",
          "content": "Every remediation notice is deduplicated for 90 days, so a retried job or a redelivered rollout report notifies nobody twice."
        },
        {
          "type": "text",
          "content": "N40 is not routed here: it is the fix request sent to a third-party listing's publisher (publishers:manage), with the findings and their fixed versions, and the note to its installers (plugin_installs:manage) that it was sent. It is sent once per (version, findings set), immediately, and never to an owner-less (community) publisher. It never takes a raw address. See Automatic remediation."
        },
        {
          "type": "text",
          "content": "N41 — unused plugin versions went stale (automatic tidying). One digest per organization, at most once a week, to the same recipients and verified external address, listing only versions that went stale since the last one, each with its dates and a Keep link. An organization with nothing newly stale gets nothing. Transactional; it is sent in both notify and on mode. See Automatic tidying."
        },
        {
          "type": "text",
          "content": "Settings, stored one row per org in plugin_security_notification_prefs (absent = the defaults below):"
        },
        {
          "type": "table",
          "headers": [
            "Setting",
            "Column",
            "Default",
            "Meaning"
          ],
          "rows": [
            [
              "Recipients",
              "recipient_mode",
              "writers",
              "writers = the uploader (while still a member) plus every member holding plugins:write; users = only the members you pick"
            ],
            [
              "Chosen members",
              "target_users",
              "{}",
              "Resolved at send time against active membership — a stale id, or someone who left, receives nothing"
            ],
            [
              "Rescan findings",
              "notify_rescan",
              "true",
              "Turns N31 off entirely"
            ],
            [
              "Pipeline owners",
              "notify_pipeline_owners",
              "true",
              "Whether the org's pipeline writers (pipelines:write) hear about the versions their pipelines run: the pipeline lines of N31, N32, N33, and the remediation notices N37 (as an affected organization) and N38"
            ],
            [
              "Rescan delivery",
              "digest_mode",
              "immediate",
              "immediate, daily or weekly. Applies to N31 only"
            ],
            [
              "Webhook URL",
              "webhook_url",
              "none",
              "https only, validated in the browser and again on the server"
            ],
            [
              "Webhook signing secret",
              "webhook_secret",
              "none",
              "Encrypted under the org's key, never returned — the UI shows only \"set\" / \"not set\". Each delivery is signed X-PB-Signature: sha256=…"
            ],
            [
              "External address",
              "external_email_enc",
              "none",
              "One address outside the org, encrypted at rest and shown only masked"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The external address is verify-on-add. Saving a new address emails a single-use link, valid 24 hours, to that address. It receives nothing until its owner opens /notifications/confirm and presses the button — an explicit click, so a mail scanner following the link cannot burn the token. Until then the badge reads Pending confirmation (or Confirmation link expired), and Resend confirmation issues a fresh link. The catalog permits a raw address recipient on N30–N33, the remediation notices N36–N39 and the tidying digest N41 only; the relay rejects it on every other event."
        },
        {
          "type": "text",
          "content": "The webhook is sent by the plugin service itself, not through the platform relay, so it keeps working when outbound email is off. The in-app + email leg goes through the relay, and email is subject to EMAIL_ENABLED like everything else."
        },
        {
          "type": "text",
          "content": "Send test fires one notice on every configured channel and reports per channel: the relay (in-app + email), the webhook (with the HTTP code on failure), and the external address — which is reported as pending, and skipped, when it has not been confirmed. The button is disabled while you have unsaved changes."
        }
      ]
    },
    {
      "id": "organization-compliance-notifications",
      "title": "Organization: compliance notifications",
      "blocks": [
        {
          "type": "text",
          "content": "Dashboard → Compliance → Settings → Notifications (/dashboard/compliance). The page needs compliance:read; the form is read-only without compliance:write, and the PUT is gated on it."
        },
        {
          "type": "table",
          "headers": [
            "Setting",
            "Default",
            "Meaning"
          ],
          "rows": [
            [
              "Notify on block",
              "on",
              "A compliance rule blocked a plugin or pipeline"
            ],
            [
              "Notify on warning",
              "off",
              "A non-blocking violation"
            ],
            [
              "Email",
              "off",
              "Off by default. Turning it on is what adds the email leg"
            ],
            [
              "Recipients",
              "all org admins",
              "Pick specific members, or leave empty for every admin/owner"
            ],
            [
              "Digest mode",
              "immediate",
              "immediate, daily or weekly"
            ],
            [
              "Webhook URL",
              "none",
              "https only, rejected at save time rather than silently failing on every future send"
            ],
            [
              "Webhook secret",
              "none",
              "HMAC-signed deliveries; never echoed back, only hasWebhookSecret"
            ]
          ]
        },
        {
          "type": "text",
          "content": "In-app is always delivered and is the primary channel. The webhook is added when a URL is set, email when it is enabled. A digest batch is marked sent only when every enabled channel delivered, so a flaky channel leaves the batch pending rather than losing its content — at the cost of a possible duplicate on retry."
        },
        {
          "type": "text",
          "content": "Compliance owns no SMTP or SES stack. Its email channel posts to platform's /internal/notify-email with a service token scoped to the tenant the email is for; platform resolves targetUsers (intersected with active membership) or falls back to every active admin/owner, and sends."
        }
      ]
    },
    {
      "id": "organization-paid-plan-could-not-be-set-up",
      "title": "Organization: paid plan could not be set up",
      "blocks": [
        {
          "type": "text",
          "content": "Sent by platform when billing refuses, for good, the paid plan an org chose at signup (see Paid signups). The org is on the free developer tier, so without this nobody would know the plan they picked is missing."
        },
        {
          "type": "list",
          "items": [
            "Who gets it: every active owner and admin of the org. Only they can choose a plan.",
            "How: an in-app message to each of them, and one email to all of them when outbound email is on. Platform sends it itself, so nothing goes through /internal/notify-email.",
            "What it says: \"Your plan couldn't be set up for org\", naming the plan and billing's reason, and asks them to open Usage & billing and choose a plan.",
            "What else they see: Usage & billing shows a Your plan couldn't be set up — choose a plan prompt until the org has a subscription."
          ]
        },
        {
          "type": "text",
          "content": "It is sent once per refusal, since a refused signup is never retried. A failure to send is logged and never changes the signup or the provisioning outcome. No preference turns it off."
        }
      ]
    },
    {
      "id": "per-user-preferences",
      "title": "Per-user preferences",
      "blocks": [
        {
          "type": "text",
          "content": "Dashboard → Notifications (/dashboard/notifications) — no permission required; it is the signed-in user's own page, saved per user and per organization on the server, so it follows them across devices."
        },
        {
          "type": "text",
          "content": "Three things live there:"
        },
        {
          "type": "list",
          "items": [
            "In-app preferences — currently one: Mute quota warnings, which hides the"
          ]
        },
        {
          "type": "text",
          "content": "approaching-limit banner. It still appears once a limit is exceeded, because requests are being rejected at that point."
        },
        {
          "type": "list",
          "items": [
            "Plugin ecosystem emails — four opt-outs, each of which stops only the"
          ]
        },
        {
          "type": "text",
          "content": "email for that kind of notice:"
        },
        {
          "type": "table",
          "headers": [
            "Toggle",
            "Stored field",
            "Covers"
          ],
          "rows": [
            [
              "Review emails",
              "reviewsEmail",
              "N15, N16"
            ],
            [
              "Upgrade and deprecation emails",
              "upgradesEmail",
              "N13, N14, N26, N27, N35"
            ],
            [
              "Install request emails",
              "installsEmail",
              "N11, N12"
            ],
            [
              "Daily moderation digest email",
              "moderationDigestEmail",
              "N2, N6, N17, N24 — shown only to members of the system org"
            ]
          ]
        },
        {
          "type": "text",
          "content": "All four default to on. In-app messages are always delivered, and transactional or security notices ignore these entirely."
        },
        {
          "type": "list",
          "items": [
            "Links out to the two org-level surfaces, Alert destinations and the"
          ]
        },
        {
          "type": "text",
          "content": "Organization settings tab, rather than duplicating them."
        },
        {
          "type": "text",
          "content": "The ecosystem notice catalog"
        },
        {
          "type": "text",
          "content": "packages/api-core/src/types/ecosystem-notifications.ts is the single table both the sender (plugin) and the relay (platform) read. Each of N1–N41 declares its channels (in_app | email), its opt-out key or null for transactional, an optional digest cadence, and whether a raw email address may be addressed."
        },
        {
          "type": "text",
          "content": "Transactional and cannot be turned off: N1, N3, N4, N5, N7, N8, N9, N10, N18, N19, N20, N21, N22, N23, N25, N28, N29, N30, N31, N32, N33, N34, N36, N37, N38, N39, N40, N41."
        },
        {
          "type": "text",
          "content": "N35 — superseded plugin versions are being retired. When the platform's version retention pass deprecates old versions of an Official plugin (the start of their notice period) or yanks them once the notice is over, each organization that can reach one of those versions hears once per pass: one in-app message and email to its approvers (plugin_installs:manage, falling back to the root org), listing every affected version, what happened to it, the date a deprecated one is yanked, and the version to move to. The pass sends this instead of the per-version deprecation (N14) and yank (N8) notices, so a pass that retires dozens of versions is still one message. The upgrade and deprecation email opt-out (upgradesEmail) covers its email; the in-app copy always arrives."
        },
        {
          "type": "text",
          "content": "Digest cadences: hourly flushes at the top of the hour; daily at 09:00 UTC; weekly on Monday 09:00 UTC. Several queued notices of the same event coalesce into one email with a count-bearing subject and one line per item."
        },
        {
          "type": "text",
          "content": "Two design points worth knowing as an admin:"
        },
        {
          "type": "list",
          "items": [
            "Recipients travel as rules, never as lists. The plugin service names a rule"
          ]
        },
        {
          "type": "text",
          "content": "(org_permission, org_members, moderators, superadmins, user, address); platform resolves it against the directory at send time. A digest that flushes tomorrow reaches tomorrow's approvers, the plugin service never handles an email address, and a publisher can never learn who installed their plugin."
        },
        {
          "type": "list",
          "items": [
            "One message per recipient. Nobody ever sees another recipient's address in a"
          ]
        },
        {
          "type": "text",
          "content": "To: line."
        }
      ]
    },
    {
      "id": "order-of-operations",
      "title": "Order of operations",
      "blocks": [
        {
          "type": "text",
          "content": "For an operator standing up an instance:"
        },
        {
          "type": "list",
          "items": [
            "Decide the sender identity before the deploy. On AWS, EMAIL_FROM is"
          ]
        },
        {
          "type": "text",
          "content": "baked into an IAM condition; changing it later means editing or deleting the policy."
        },
        {
          "type": "list",
          "items": [
            "Deploy with --email (default) or --no-email, and with `--alert-email"
          ]
        },
        {
          "type": "text",
          "content": "<address>` if you want SES reputation warnings. Confirm the SNS subscription email AWS sends."
        },
        {
          "type": "list",
          "items": [
            "Create the two Slack incoming webhooks and put them in .env — or set both to"
          ]
        },
        {
          "type": "text",
          "content": "empty deliberately. The deploy will not proceed on CHANGE_ME."
        },
        {
          "type": "list",
          "items": [
            "Let DKIM verify. Until it does, SES sends can fail even though the stack is"
          ]
        },
        {
          "type": "text",
          "content": "complete."
        },
        {
          "type": "list",
          "items": [
            "If the SES account is still sandboxed, request production access, or accept"
          ]
        },
        {
          "type": "text",
          "content": "that only verified recipients receive anything."
        },
        {
          "type": "list",
          "items": [
            "Run post-provision-smoke.sh with SMOKE_EMAIL_TO set and confirm both the"
          ]
        },
        {
          "type": "text",
          "content": "email test and the alert-delivery test."
        },
        {
          "type": "list",
          "items": [
            "Tell your org admins which channels work. Nothing in the product will."
          ]
        },
        {
          "type": "text",
          "content": "For an org admin, once the operator says email works:"
        },
        {
          "type": "list",
          "items": [
            "Observability → Alert destinations: add a Slack or webhook destination,"
          ]
        },
        {
          "type": "text",
          "content": "press Send test, and confirm it arrived before relying on it."
        },
        {
          "type": "list",
          "items": [
            "Settings → Organization → Pipelines → Plugin security notifications: choose"
          ]
        },
        {
          "type": "text",
          "content": "recipients, add the security team's external address, confirm it from the link, then Send test."
        },
        {
          "type": "list",
          "items": [
            "Compliance → Settings → Notifications: turn on email if you want it — it is"
          ]
        },
        {
          "type": "text",
          "content": "off by default even when the platform can send."
        },
        {
          "type": "list",
          "items": [
            "Tell members that Notifications is their own page, and that turning off an"
          ]
        },
        {
          "type": "text",
          "content": "ecosystem email never turns off the in-app copy."
        }
      ]
    },
    {
      "id": "symptoms",
      "title": "Symptoms",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "Symptom",
            "Cause",
            "Fix"
          ],
          "rows": [
            [
              "Invitation says \"Invitation sent successfully\", invitee gets nothing",
              "EMAIL_ENABLED=false. The send is a no-op that returns success, so the API answers 201 and the UI reports delivery. The invitation row really exists; only the email is missing.",
              "Enable email, then Resend the invitation, or hand over the one-time acceptUrl the send (and resend) response carries when delivery is not sent. A resend mints a new token, so any earlier link stops working. (resend does return a 500 when a send genuinely fails — but only when EMAIL_ENABLED is true.)"
            ],
            [
              "\"Verification email sent\", nothing arrives",
              "Same no-op. POST /auth/send-verification reports success regardless.",
              "Enable email and re-send. A superadmin can instead mark their own address verified directly from Settings → Account (the \"unverified\" callout), which is the no-outbound-email operator convenience; it is superadmin-only, because every user owns their personal org and a broader gate would reduce to \"anyone can self-verify\"."
            ],
            [
              "Anonymous plugin submissions 404 with SUBMISSIONS_DISABLED",
              "The path refuses unless ANONYMOUS_SUBMISSIONS_ENABLED=true, and SUBMISSION_POW_SECRET, SUBMISSION_EMAIL_HASH_SECRET and PLUGIN_QUARANTINE_BUILDKIT_ADDR are all set, and platform reports outbound email on. The magic link is the anonymous submitter's only identity, so email is not optional here. The email status is cached 60 s and fails closed — an unreachable platform counts as off.",
              "Turn on email; allow up to 60 s for the cached answer to expire. Check the plugin log for ANONYMOUS_SUBMISSIONS_ENABLED is on but the path is not configured, which names the missing secrets."
            ],
            [
              "External security address stuck on Pending confirmation",
              "The confirmation link is itself an email (an N30 address notice). With email off it never arrives; the link also expires after 24 h.",
              "Enable email, then Resend confirmation."
            ],
            [
              "Org has email notifications configured, nothing is delivered",
              "The platform switch is off. Nothing in the org UI shows this.",
              "Ask the operator. Meanwhile, Send test on an email alert destination returns email-disabled — that is the diagnostic."
            ],
            [
              "An alert destination test succeeds but real alerts never arrive",
              "The destination is fine; the alert is not routed. Either the rule has no tenancy: org + org_id labels, or it is an org-authored rule that Prometheus is not loading (see What actually fires per-org).",
              "Check the rule's labels, and check that Prometheus' rule_files actually includes the document holding your rule."
            ],
            [
              "Per-org destinations dead everywhere, relay logs 503",
              "ALERT_WEBHOOK_INSTANCES is empty on ops-center — usually ALERT_WEBHOOK_INSTANCE_TOKEN was never generated into .env, or the k8s Secret was not updated.",
              "Re-run gen-env-secrets, recreate the alertmanager-relay Secret, restart ops-center and alertmanager."
            ],
            [
              "Deploy aborts on SLACK_CRITICAL_WEBHOOK_URL",
              "Deliberate. A placeholder webhook 404s into nothing at 03:00 and looks exactly like a healthy pipeline.",
              "Set both to real webhooks, or set both to empty to run without ops Slack. SKIP_ALERT_TEST_SEND=1 skips only the live test post, not the format check."
            ],
            [
              "Deploy aborts saying alertmanager.yml carries an inline webhook URL",
              "Somebody pasted a URL into the ConfigMap, which is readable by anyone with namespace read access.",
              "Remove it; the receivers read api_url_file from the alertmanager-slack Secret."
            ],
            [
              "SES returns AccessDenied on send",
              "EMAIL_FROM does not match the ses:FromAddress condition in the IAM policy — commonly after changing the sender on an EKS re-run, which reuses the existing policy.",
              "Align the two, or delete the <cluster>-eks-ses policy and re-run setup."
            ],
            [
              "SES returns InvalidClientTokenId",
              "SES_ACCESS_KEY_ID is non-empty, so static credentials override the instance role / Pod Identity.",
              "Blank SES_ACCESS_KEY_ID and SES_SECRET_ACCESS_KEY on the AWS targets."
            ],
            [
              "SES accepts only some recipients",
              "The account is still in the SES sandbox: verified recipients only, 200/day.",
              "Request production access."
            ],
            [
              "Bounces and complaints are invisible",
              "SES_CONFIGURATION_SET is empty, so sends do not route through the configuration set. Not settable at all on the docker target.",
              "Set it on the AWS targets (the deploy does this for you with --email), and subscribe ALERT_EMAIL to the SNS topic."
            ],
            [
              "Webhook destination rejected at save",
              "Both the browser and the server require https://. Compliance rejects a non-https URL at save time precisely so it does not fail silently on every later send.",
              "Use https."
            ]
          ]
        }
      ]
    },
    {
      "id": "limits-worth-knowing",
      "title": "Limits worth knowing",
      "blocks": [
        {
          "type": "list",
          "items": [
            "A disabled email send reports success. EmailService.send returns true"
          ]
        },
        {
          "type": "text",
          "content": "when EMAIL_ENABLED is not true. Callers that surface an emailSent flag — invitations, ecosystem delivery reports — therefore count messages as sent that were never attempted. The per-org alert destination email channel is the exception: it reports skipped with email-disabled."
        },
        {
          "type": "list",
          "items": [
            "Recipient addresses are never written to operational logs. The audit trail"
          ]
        },
        {
          "type": "text",
          "content": "carries the recipient where it genuinely matters."
        },
        {
          "type": "list",
          "items": [
            "In-app delivery depends on the message service. MESSAGE_ENABLED defaults"
          ]
        },
        {
          "type": "text",
          "content": "to on and is not listed in any .env.example; set to false it disables in-app notices, which have no email fallback."
        },
        {
          "type": "list",
          "items": [
            "The ops-team Slack channel names are fixed in config — #ops-pager and"
          ]
        },
        {
          "type": "text",
          "content": "#ops-warnings in alertmanager.yml. Change them there, not in .env."
        },
        {
          "type": "list",
          "items": [
            "Alertmanager batching — group_wait 30 s, group_interval 5 m,"
          ]
        },
        {
          "type": "text",
          "content": "repeat_interval 4 h. A test alert can take up to two minutes to appear."
        }
      ]
    },
    {
      "id": "see-also",
      "title": "See also",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Incident Webhook — the inbound direction: pointing"
          ]
        },
        {
          "type": "text",
          "content": "PagerDuty, Datadog or your own Alertmanager at the platform so firing alerts become DORA incidents. Distinct from the relay described here."
        },
        {
          "type": "list",
          "items": [
            "Plugin Publishing — what N30 and N31 mean.",
            "Compliance — what generates a compliance notification.",
            "Environment Variables — the raw variable"
          ]
        },
        {
          "type": "text",
          "content": "tables."
        },
        {
          "type": "list",
          "items": [
            "Secret Rotation — rotating the alert relay"
          ]
        },
        {
          "type": "text",
          "content": "bearer with an overlap window."
        }
      ]
    }
  ],
  "sourceDoc": "docs/notifications.md"
};
