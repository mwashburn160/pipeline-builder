// GENERATED FROM docs/error-handling.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: bcd8c001ca85c83fd547fb048a41b601a9e11da8c69e5891af5f84686e047901
// SPDX-License-Identifier: Apache-2.0
import { TriangleAlert } from 'lucide-react';
import type { HelpTopic } from '../types';

export const errorHandlingTopic: HelpTopic = {
  "icon": TriangleAlert,
  "id": "error-handling",
  "title": "Error Handling",
  "description": "The error-to-HTTP convention and the typed AppError catalog",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "How a failure inside the codebase becomes an HTTP response: throw a typed AppError."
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
            "One rule. Throw a typed error class from @pipeline-builder/api-core. A central layer turns it into a response — no per-controller mapping table.",
            "Status and code travel with the error, so renaming a message can never silently change a status, and the same failure maps identically everywhere it is thrown.",
            "A bare new Error() is a bug. It lands as a generic 500.",
            "Background paths are the exception. Webhooks, crons and promotion grants catch and log instead of throwing — there is no response to translate to.",
            "The plugin ecosystem adds narrow codes so a client can react without parsing prose, with the specifics in details."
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
          "content": "Every expected, user-facing failure in service and handler code is expressed as a thrown error object that already knows its own HTTP status and machine-readable code. A single translation layer converts it to the wire format."
        },
        {
          "type": "text",
          "content": "This is for anyone writing service or route code in this repo. If you are instead consuming the API and want to know what a given code means, the code tables below — pipeline naming, pipeline source and repository, AI generation, plugin ecosystem, authentication, general, template, submission, plugin security fix and billing — and Plugin Installing are the reference you want."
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
            "Code throws a typed error. throw new NotFoundError('Plan not found') — not a status, not a response object, just the error.",
            "The error carries its own contract. Each class in packages/api-core/src/errors/app-errors.ts fixes an HTTP status and a stable code string.",
            "A central layer translates it. withRoute (packages/api-server/src/api/route-wrapper.ts) catches the throw; the status and code come off the error, the message becomes the body, and details is passed through when set. No controller needs a lookup table.",
            "The client reacts to code, not to the message. Messages are for humans and may be reworded; code is the stable contract."
          ]
        },
        {
          "type": "text",
          "content": "Every error body has the same shape (sendError in packages/api-core/src/utils/response.ts):"
        },
        {
          "type": "code",
          "content": "{ \"success\": false, \"statusCode\": 409, \"message\": \"…\", \"code\": \"CONFLICT\", \"details\": { } }",
          "language": "json"
        },
        {
          "type": "text",
          "content": "A thrown value that is not an AppError becomes 500 INTERNAL_ERROR with the message Internal server error and details.requestId — the raw message is never echoed, since a database error carries SQL and bound parameters. The one exception is Postgres 22P02 (a value that could not be cast, such as a malformed UUID path parameter), which answers 400 VALIDATION_ERROR \"Invalid identifier or value format\"."
        },
        {
          "type": "text",
          "content": "The typed classes"
        },
        {
          "type": "table",
          "headers": [
            "Class",
            "Status",
            "code"
          ],
          "rows": [
            [
              "NotFoundError",
              "404",
              "NOT_FOUND"
            ],
            [
              "ForbiddenError",
              "403",
              "INSUFFICIENT_PERMISSIONS"
            ],
            [
              "ValidationError",
              "400",
              "VALIDATION_ERROR"
            ],
            [
              "ConflictError",
              "409",
              "CONFLICT, or a narrower 409 code passed as the second argument (with optional details)"
            ],
            [
              "ConcurrencyConflictError",
              "412",
              "PRECONDITION_FAILED — an optimistic-concurrency write lost; details carries expectedUpdatedAt / currentUpdatedAt"
            ],
            [
              "AIDisabledError",
              "403",
              "AI_DISABLED — the organization switched AI features off"
            ],
            [
              "AIOutputInvalidError",
              "502",
              "AI_OUTPUT_INVALID — the AI model answered, but not with a usable result (see AI generation codes)"
            ],
            [
              "AIConfigurationError",
              "503 (default)",
              "SERVICE_UNAVAILABLE (default) — an AI request can't be served as asked (the org's own provider key won't load, nothing is configured); thrown instead of falling back to the platform key"
            ],
            [
              "AppError (base)",
              "explicit",
              "explicit"
            ]
          ]
        },
        {
          "type": "text",
          "content": "AppError is the escape hatch for a one-off (status, code, message, details?). Every code has a default status in ErrorCodeStatus (packages/api-core/src/types/error-codes.ts); the subclasses take their status from there."
        },
        {
          "type": "code",
          "content": "import { NotFoundError, ConflictError } from '@pipeline-builder/api-core';\n\nconst plan = await Plan.findById(id);\nif (!plan) throw new NotFoundError('Plan not found');         // → 404 NOT_FOUND\nif (existing) throw new ConflictError('Alias already taken');  // → 409 CONFLICT",
          "language": "ts"
        }
      ]
    },
    {
      "id": "applying-the-convention",
      "title": "Applying the convention",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Pick the closest typed class for the failure you are reporting. Reach for AppError directly only when no subclass fits.",
            "Throw it, don't return it. The translation layer only sees thrown errors.",
            "Never throw a bare new Error('...') for a user-facing failure — it becomes an opaque 500. If you need to write the response yourself, call sendError in the route instead.",
            "Wrap fail-soft background paths in try/catch and log or emit a metric. A webhook handler, cron or promotion grant has no request to answer, so a throw there just loses the failure.",
            "Attach machine-readable specifics to details when the caller needs to act on them (which gates failed, which findings blocked a build) rather than burying them in the message."
          ]
        }
      ]
    },
    {
      "id": "pipeline-naming-codes",
      "title": "Pipeline naming codes",
      "blocks": [
        {
          "type": "text",
          "content": "A pipeline's names come from its project and its organization identity (see Pipeline naming); these refusals say which rule a write broke."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PIPELINE_ORGANIZATION_MISMATCH",
              "400",
              "A create (or template instantiate) named an organization other than the caller's org identity, or an update one other than the pipeline's stored one. details.expected is the identity; omit organization to get it"
            ],
            [
              "PIPELINE_NAME_INVALID",
              "400",
              "The project (its resolved value) holds a character outside letters, digits, -, _, ., or is too long for the 100-character CodePipeline name; or an explicit pipelineName is not a CodePipeline name. details.field, details.maxLength"
            ],
            [
              "PIPELINE_PROJECT_IMMUTABLE",
              "400",
              "An update changed the pipeline's project (case aside): it is fixed at create"
            ],
            [
              "PIPELINE_IDENTITY_FROZEN",
              "409",
              "A write would change the CodePipeline or stack name of a pipeline already registered as deployed, or being deployed through a pipeline runner — a second stack would be deployed and the first orphaned. details.current, details.next, details.lock (registered \\",
              "deploying)"
            ],
            [
              "PIPELINE_PROJECT_COLLISION",
              "409",
              "A create's project maps to the same slot as an existing pipeline's different project (spring-boot vs spring_boot). details.existingProject"
            ],
            [
              "PIPELINE_ALREADY_EXISTS",
              "409",
              "A create (without ?upsert=true) into a slot that already holds a pipeline. The message is written for a person (open that pipeline, or use another project name); details.pipelineId, details.pipelineName, details.normalized ({ project, organization }). POST /pipelines/validate reports the same as a name-stage warning carrying details.code and details.pipelineId"
            ],
            [
              "ORG_SLUG_IMMUTABLE",
              "400",
              "An organization update tried to change its slug, which is set once at creation"
            ]
          ]
        }
      ]
    },
    {
      "id": "pipeline-source-and-repository-codes",
      "title": "Pipeline source and repository codes",
      "blocks": [
        {
          "type": "text",
          "content": "Why a pipeline's source can't deploy, and why Generate from Git couldn't read a repository."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PIPELINE_SOURCE_INVALID",
              "400",
              "A create, update or bulk write whose props.synth.source cannot deploy: missing, an unknown type, missing the option its type needs (repo, bucketName, repositoryName), an unknown trigger, or a codestar source without a valid AWS CodeConnections connectionArn (arn:aws:codeconnections:<region>:<account>:connection/<id>, or the legacy codestar-connections form). details.field names the path. POST /pipelines/validate reports it as a source-stage problem next to the other problems"
            ],
            [
              "REPOSITORY_NOT_ACCESSIBLE",
              "400",
              "A from-URL generation or analysis (/pipelines/generate/from-url[/stream], /pipelines/analyze/from-url) where the Git provider answered 401, 403 or 404 for the repository (a used-up request limit — 429, or GitHub's 403 with x-ratelimit-remaining: 0 — is REPOSITORY_RATE_LIMITED instead): it is private (no token, or a token that cannot read it) or does not exist. On the stream it is the error event's code. On github.com, read without repoRead, details.storedToken says whether the org's stored GitHub token could read it through a pipeline runner ({ available: true }, or { available: false, reason })"
            ],
            [
              "REPOSITORY_MOVED",
              "400",
              "A from-URL generation or analysis where the Git provider answered the repository's metadata read with a redirect: the repository was renamed or moved. The message says to use its current URL. Redirects are never followed. On the stream it is the error event's code"
            ],
            [
              "REPOSITORY_RATE_LIMITED",
              "429",
              "A from-URL generation or analysis where the Git provider's limit on repository reads is used up (a 429, or GitHub's 403 with x-ratelimit-remaining: 0) — the provider's limit, not the platform's own (RATE_LIMIT_EXCEEDED). details.resetAt (ISO time) when the provider said when it resets; on github.com, read without repoRead, the same details.storedToken as REPOSITORY_NOT_ACCESSIBLE. A token raises the limit. On the stream it is the error event's code"
            ],
            [
              "REPOSITORY_STORED_TOKEN_UNAVAILABLE",
              "409",
              "A from-URL generation or analysis asked to read with the org's stored GitHub token (repoRead: 'stored_token') that can't: details.reason is no_runner, runner_choice_required (several pipeline runners could, and none was named or is the one last deployed through), runner_unreachable, team_deploys_not_shared (no pipeline runner can read with it), or token_missing (no github-token secret for the owner or the org in the runner's region). Before the stream starts it is the HTTP answer, after it the error event's code"
            ],
            [
              "REPOSITORY_CONNECTION_READ_FAILED",
              "409",
              "A from-URL generation or analysis asked to read the repository through a CodeConnections connection (repoRead: 'connection') and it didn't happen: details.reason is no_runner, runner_choice_required, runner_unreachable, team_deploys_not_shared, connection_unusable (the runner refused the connection — details.refusal names how: SOURCE_CONNECTION_NOT_FOUND, _NOT_AVAILABLE, _WRONG_ACCOUNT, _WRONG_REGION, _WRONG_PROVIDER), region_unsupported (the connection isn't in the runner stack's own region), busy (the inspect project is at its build limit), clone_failed (the connection couldn't clone it — its app isn't installed on the owner, or the branch isn't there), inspection_failed or timed_out. Before the stream starts it is the HTTP answer, after it the error event's code"
            ]
          ]
        }
      ]
    },
    {
      "id": "ai-generation-codes",
      "title": "AI generation codes",
      "blocks": [
        {
          "type": "text",
          "content": "Every AI generation (pipeline from a prompt, from a Git URL, refine; plugin; JSON and streaming) answers a failure through handleAIError with a sentence of ours, never the provider's text. On a stream the code is the error event's code."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "AI_OUTPUT_INVALID",
              "502",
              "The model answered, but not with a usable pipeline or plugin. details.reason says why, and the message says what to do: truncated (the answer was cut off at the output limit), invalid-json (it was not valid JSON), schema-mismatch (it did not match the pipeline or plugin format), no-output (the model returned nothing), context-overflow (the request was larger than the self-hosted model's context window, OPENAI_COMPATIBLE_CONTEXT_TOKENS). The invalid-json and schema-mismatch messages name the model and suggest a larger or more capable one. The service log line carries the request id, provider, model, finish reason, output length, token counts and, for a schema mismatch, the failing paths and issue codes; it never carries the model's text, the prompt or any value. An Ask draft that a generator refused this way is declined with the same advice"
            ]
          ]
        }
      ]
    },
    {
      "id": "plugin-ecosystem-codes",
      "title": "Plugin ecosystem codes",
      "blocks": [
        {
          "type": "text",
          "content": "The plugin ecosystem's refusals carry a narrower code so a client can react without parsing the message. A refusal that lists what failed puts it in the response's details — that is the plugin service's EcosystemError, an AppError that also carries details."
        },
        {
          "type": "text",
          "content": "Publisher and publishing"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_VERSION_FROZEN",
              "409",
              "The version is referenced by a publish request or already listed: it can't be re-uploaded, edited or deleted"
            ],
            [
              "PLUGIN_DIGEST_MISMATCH",
              "409",
              "The version's image digest isn't the one the request pinned; approval fails closed"
            ],
            [
              "PUBLISHER_REQUIRED",
              "409",
              "The org has no publisher profile yet"
            ],
            [
              "PUBLISHER_HANDLE_RESERVED",
              "409",
              "The handle (or listing name) is reserved; submit a claim request"
            ],
            [
              "PUBLISH_GATE_FAILED",
              "409",
              "A version request fails a submit gate; details.gates lists them"
            ],
            [
              "PUBLISHER_TERMS_REQUIRED",
              "403",
              "The publisher hasn't accepted the current terms version"
            ],
            [
              "PUBLISHER_ROOT_ORG_REQUIRED",
              "403",
              "A team org tried to act as a publisher"
            ],
            [
              "PUBLISHER_SUSPENDED",
              "403",
              "The system org suspended the publisher"
            ],
            [
              "PLUGIN_PUBLISHING_DISABLED",
              "403",
              "PLUGIN_PUBLISHING_ENABLED is off for tenant orgs"
            ],
            [
              "PLUGIN_NAME_LISTED",
              "409",
              "An auto-created placeholder plugin can't take the name of a listed plugin; install the listing instead"
            ],
            [
              "PLUGIN_NAME_SHADOWS",
              "409",
              "An upload whose name would override a listing or the parent org's plugin, refused because the consumption policy's name shadowing is deny. details.shadows lists what it would override"
            ],
            [
              "PLUGIN_NAME_LOCKED",
              "409",
              "A by-name delete, restore or purge of the name is running; uploads and builds of it are refused until it finishes. details.name"
            ],
            [
              "NAME_TAKEN",
              "409",
              "An anonymous submission names a listing another submitter owns, a reserved or Official/Verified name, or one confusable with a top listing. details.reason says which"
            ],
            [
              "SUBMISSIONS_DISABLED",
              "404",
              "The anonymous submission API is off on this instance; answered as a plain Not found"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Verified publisher eligibility"
        },
        {
          "type": "text",
          "content": "Each of these carries details.checks listing every eligibility check."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "VERIFIED_PLAN_REQUIRED",
              "403",
              "A Verified application (or its approval) from an org whose plan lacks verified_publisher (Team, Business or Enterprise)"
            ],
            [
              "VERIFIED_DOMAIN_REQUIRED",
              "409",
              "A Verified application from an org with no DNS-verified domain, or naming a domain the org hasn't verified"
            ],
            [
              "VERIFIED_OWNER_MFA_REQUIRED",
              "409",
              "A Verified application from an org whose owner has no passkey or authenticator app"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Governance and moderation"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_REVIEWS_DISABLED",
              "403",
              "PLUGIN_REVIEWS_ENABLED is off: reviews are read-only (writing, editing, votes, reports and replies are refused; moderation still works)"
            ],
            [
              "REVIEW_SELF_PROMOTION",
              "403",
              "A member of the publisher's own org (or a team under it) tried to review one of its listings, or vote on one of its reviews"
            ],
            [
              "SEPARATION_OF_DUTIES",
              "403",
              "An Ecosystem Manager tried to decide a request from their own org, their own upload, or give both approvals of a two-person decision"
            ],
            [
              "SYSTEM_ORG_REQUIRED",
              "403",
              "An ecosystem-governance route was called from an org other than the system org"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Consuming a listing"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "QUOTA_EXCEEDED",
              "429",
              "With details.quotaType: 'listings': at (or, after a downgrade, over) the plan's listings limit. Every quota refusal carries details: { quotaType, limit, used, resetAt, upgradeUrl, quota } and a message naming the quota, the reset date and the upgrade page"
            ],
            [
              "AI_MEMBER_SHARE_EXCEEDED",
              "429",
              "An aiCalls reservation refused by the account's optional per-member share (aiCallsPerMemberPct): the caller's own share for the period is spent, though the organization may have headroom. details.quota = { type: 'aiCalls', limit: <share>, used, remaining, resetAt }; Retry-After = time to the period reset. See API Quotas → AI calls"
            ],
            [
              "AI_TOKEN_BUDGET_EXCEEDED",
              "429",
              "An aiCalls reservation refused by the account's optional per-period token budget (aiTokenBudget, platform-key tokens in + out). details.quota.limit = the budget, used = tokens spent this period"
            ],
            [
              "PLUGIN_NOT_INSTALLED",
              "403",
              "A plugin reference, or lookup, needs an install the org doesn't have. details.reason: not_installed, pending_approval, denied, official_explicit (the policy turned off implicit Official installs) or version_outside_install (the requested version is outside the install's range)"
            ],
            [
              "PLUGIN_BLOCKED_BY_POLICY",
              "403",
              "The org's consumption policy refuses the listing or version. details.reason: tier (not in allowedTiers), blocked_listing (in blockedListings) or advisory (a published advisory at or above blockOnAdvisory)"
            ],
            [
              "PLUGIN_UNAVAILABLE",
              "409",
              "The listing or version can't be used. details.reason: yanked (a pin to a yanked listing version), suspended or paused (a paused listing takes no new installs)"
            ],
            [
              "PLUGIN_DELETED",
              "410",
              "An unqualified reference (no publisher) names a plugin your organization deleted. It does not fall back to a listing of the same name; restore the plugin or reference the listing with publisher. details: reason: 'deleted', state, name"
            ],
            [
              "IMAGE_VERIFICATION_FAILED",
              "409",
              "The image's signature doesn't verify, or, for a listing, its signed trust tier and publisher don't match the publisher's current tier and handle"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Vulnerability gates"
        },
        {
          "type": "text",
          "content": "Vulnerability state never refuses a pipeline request — save, synth, deploy or run. A flagged, vulnerable or unscanned version resolves, and the answer carries severity-graded warnings (warnings[] on /plugins/lookup and /plugins/runtime-check, pluginWarnings[] on pipeline create / update / validate / bulk / instantiate): each has a code (VULN_KEV, VULN_FLAGGED, VULN_CRITICAL_FIXABLE, VULN_HIGH_FIXABLE, UNSCANNED, SCAN_STALE, COMPLIANCE_VULN_RULE, VULN_ACCEPTED, COMPLIANCE_UNAVAILABLE), a severity (info \\| warning \\| error \\| critical) and, for a finding, suggestedVersion. Fixable Highs grade warning only above the org's warnFixableHigh; a pipeline's active risk acceptance downgrades the warnings about the findings it accepted to info (VULN_ACCEPTED). See Plugin Installing. The only vulnerability-related refusals are build outcomes (a build never stores an unscannable or over-the-floor image) and the removal rule:"
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_VERSION_IN_USE",
              "409",
              "Deleting or purging a plugin version (or image) a pipeline still references — declared, deployed (a deleted pipeline's still-running deploy too) or with an open deployed exposure. No force override. details: reason: 'in_use', pipelineCount, orgCount, pipelines[] (the caller org's own: id, name, sources, deleted), severity, vulnerability (flagged, kev, critical/high counts), suggestedVersion. reason: 'listed' is a version published to the ecosystem, deletable with ?force=true and a step-up"
            ],
            [
              "IMAGE_SCAN_UNAVAILABLE",
              "422",
              "A build outcome, not a request answer: the built image could not be vulnerability-scanned after every retry, so nothing was saved (PLUGIN_ALLOW_UNSCANNED persists it unscanned instead). Carried as code on the build stream's ERROR event and as details.errorCode on plugin.build.failed"
            ],
            [
              "PLUGIN_VULN_GATE",
              "422",
              "A build outcome: the image has more fixable findings at or above PLUGIN_VULN_FAIL_ON (default Critical) than PLUGIN_VULN_MAX_FINDINGS. The message lists the top CVEs with their fixed versions; the build stream's ERROR event carries code and details (gated, high, maxFindings, failOn, findings[])"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Managed toolchain"
        },
        {
          "type": "text",
          "content": "pipeline-bootstrap and cdk-synth are the managed toolchain: one release, published by the system org, never listed in the ecosystem, and managed in the Toolchain console."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PLUGIN_MANAGED_NAME_RESERVED",
              "403",
              "An organization other than the system org uploaded a plugin under a managed toolchain name. Publish a custom synth environment under another name"
            ],
            [
              "PLUGIN_MANAGED_NOT_LISTABLE",
              "400",
              "A managed toolchain name in a publish request (including publishRequest=true on upload), an anonymous submission or an install"
            ],
            [
              "PLUGIN_MANAGED_PRERELEASE",
              "400",
              "An upload of a prerelease (-dev.N) version of a managed toolchain name"
            ],
            [
              "PLUGIN_VERSION_IMMUTABLE",
              "409",
              "A re-upload of an existing managed toolchain version. Build a new release version instead"
            ],
            [
              "TOOLCHAIN_USE_CONSOLE",
              "400",
              "A generic plugin route (update, deprecate, yank, delete, purge) was called on a managed toolchain version, from any organization"
            ],
            [
              "TOOLCHAIN_RELEASE_NOT_ELIGIBLE",
              "400",
              "A pipeline's toolchain.release pin, or PUT /plugins/toolchain/org-default, named a release your organization may not choose: it must be live (not yanked, deprecated or inactive), have both halves, and be a current or former platform default or your organization's canary. GET /plugins/toolchain/eligible lists the ones you may choose. A pin is only checked when it changes"
            ],
            [
              "TOOLCHAIN_PIN_VIA_RELEASE",
              "400",
              "A managed cdk-synth step pinned on its own (plugin.filter.version). Pin the whole release with toolchain.release instead"
            ],
            [
              "TOOLCHAIN_NO_DEFAULT",
              "409",
              "Nothing resolves: no pin, no org default, no canary, and no platform default is set (a fresh install before init-platform). Never answered with \"the highest version\""
            ],
            [
              "TOOLCHAIN_PAIR_MISMATCH",
              "500",
              "The release a default points at is missing a half, or its halves disagree. It is never served"
            ],
            [
              "TOOLCHAIN_INITIAL_ALREADY_SET",
              "409",
              "System org: a second initial-default call; the initial default is set once, on a fresh install. details.currentDefault"
            ],
            [
              "TOOLCHAIN_DEFAULT_CHANGED",
              "409",
              "System org: setting the platform default with an expectedCurrentDefault that no longer matches. details: expectedCurrentDefault, currentDefault"
            ],
            [
              "TOOLCHAIN_DEFAULT_REQUIRED",
              "409",
              "System org: yanking the platform default when there is no live previous default to restore. Set another default first"
            ],
            [
              "TOOLCHAIN_GUARD_PAIR_INCOMPLETE, TOOLCHAIN_GUARD_UNSCANNED, TOOLCHAIN_GUARD_VULN_FLOOR, TOOLCHAIN_GUARD_METADATA, TOOLCHAIN_GUARD_CANARY_GATE",
              "409",
              "System org: one code per guard on setting the platform default — the release is not a complete live pair, a half is not scanned, it is over the PLUGIN_VULN_MAX_FINDINGS floor, the bootstrap carries no complete toolchain metadata, or the canary gate did not pass"
            ],
            [
              "BOOTSTRAP_IMAGE_UNRESOLVED",
              "500",
              "The CLI could not resolve the bootstrap image, and there is no fallback image: the platform is unreachable, no default is set, a pin was deleted, a signature check failed, or a pipeline deploy --local-spec ran without --toolchain-file. pipeline synth stops"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Resolver warnings. A release that still resolves but should be moved off comes back with a warning (printed by pipeline synth, carried in warnings[] by the lookup and the org-default panel), never a refusal: an exact selection keeps working."
        },
        {
          "type": "table",
          "headers": [
            "Warning code",
            "When"
          ],
          "rows": [
            [
              "TOOLCHAIN_RELEASE_YANKED",
              "The pinned release, or your organization's default, was yanked. It resolves only because it is selected exactly; your organization's toolchain managers (and, for a pin, its pipeline writers) were notified"
            ],
            [
              "TOOLCHAIN_RELEASE_DEPRECATED",
              "The pinned release or org default was deprecated: it can't be chosen for a new pin or default"
            ],
            [
              "TOOLCHAIN_RELEASE_INACTIVE",
              "A half of the pinned release or org default is inactive"
            ],
            [
              "TOOLCHAIN_RELEASE_NOT_PROMOTED",
              "A pin or org default names a release that was never the platform default and is not your organization's canary (an ex-canary release, or one set before it lost eligibility)"
            ],
            [
              "TOOLCHAIN_RELEASE_VULNERABLE",
              "PUT /plugins/toolchain/org-default only: the release you set picked up fixable Critical or KEV findings after it was promoted. It is still eligible, and the default is set"
            ]
          ]
        },
        {
          "type": "text",
          "content": "How pipeline create reports install failures"
        },
        {
          "type": "text",
          "content": "Pipeline create and update report the install codes per step in a single 400: every qualified plugin reference (one with publisher) that isn't installed, is blocked by policy or can't resolve is listed with its reason. See Plugin Installing."
        }
      ]
    },
    {
      "id": "authentication-and-session-codes",
      "title": "Authentication and session codes",
      "blocks": [
        {
          "type": "text",
          "content": "The four TOKEN_* codes are the only 401s a client answers with a token refresh and a retry. Every other 401 and 403 below needs something else from the person, so a client must not sign them out or loop on a refresh."
        },
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "TOKEN_MISSING, TOKEN_INVALID, TOKEN_EXPIRED, TOKEN_REVOKED",
              "401",
              "The request's access token is absent, malformed or forged, expired, or revoked. Refresh the session and retry"
            ],
            [
              "UNAUTHORIZED",
              "401",
              "The request isn't authenticated in a way the route accepts"
            ],
            [
              "INVALID_CREDENTIALS",
              "401",
              "A credential the request presented was refused: a wrong password, or a passkey or second-factor sign-in that didn't verify. Deliberately never says which part was wrong"
            ],
            [
              "MFA_REQUIRED",
              "401",
              "The session isn't MFA-grade for this route. Send the person to sign in again with a second factor — a refresh can never raise the session's assurance"
            ],
            [
              "REAUTH_REQUIRED",
              "401",
              "The session is MFA-grade, but its sign-in is older than the route allows. The person must sign in again, not merely refresh"
            ],
            [
              "STEP_UP_REQUIRED",
              "401",
              "A step-up-gated route was called without an X-Step-Up-Token"
            ],
            [
              "STEP_UP_INVALID",
              "401",
              "The step-up token failed verification (forged, expired or the wrong shape)"
            ],
            [
              "STEP_UP_MISMATCH",
              "401",
              "The step-up token was issued to a different user than the session's"
            ],
            [
              "STEP_UP_REPLAY",
              "401",
              "The step-up token was already used; each one is single-use"
            ],
            [
              "STEP_UP_METHOD_REQUIRED",
              "401",
              "The step-up was earned with a factor this route doesn't accept. details.methods lists the ones it does"
            ],
            [
              "STEP_UP_NOT_AVAILABLE",
              "403",
              "An organization service account reached a step-up-gated route. There's no person behind it to re-verify, so it can never pass"
            ],
            [
              "HUMAN_SESSION_REQUIRED",
              "403",
              "A machine credential (a service principal, an org service account or an exchanged access key) reached a route that needs a person"
            ],
            [
              "MFA_ENROLLMENT_REQUIRED",
              "403",
              "A bootstrap admin who still has to enrol a second factor reached a route outside enrolment, sign-out and setup"
            ],
            [
              "IMPERSONATION_READ_ONLY",
              "403",
              "A read-only impersonation session tried to change something (anything but GET, HEAD or OPTIONS)"
            ],
            [
              "ORG_MISMATCH",
              "403",
              "A service call for one organization tried to act on another organization's resource (for example a plugin token asking to sign or discard another org's image). The attempt is recorded on the authz.denied audit trail"
            ],
            [
              "ORG_NOT_FOUND",
              "404",
              "The organization the request names doesn't exist"
            ],
            [
              "USER_NOT_REGISTERED",
              "404",
              "\"Add member\" named an email with no account. Send an invitation instead"
            ],
            [
              "CLIENT_UPGRADE_REQUIRED",
              "426",
              "The pipeline-manager CLI is older than the platform's PIPELINE_MANAGER_MIN_VERSION. Run pipeline-manager --upgrade"
            ]
          ]
        }
      ]
    },
    {
      "id": "general-codes",
      "title": "General codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "MISSING_REQUIRED_FIELD",
              "400",
              "A required field is absent from the request body"
            ],
            [
              "DUPLICATE_ENTRY",
              "409",
              "The write would create a record that already exists"
            ],
            [
              "IDEMPOTENCY_IN_PROGRESS",
              "409",
              "A request with the same Idempotency-Key is still running. Retry shortly: once it finishes, a retry gets its answer"
            ],
            [
              "PAYLOAD_TOO_LARGE",
              "413",
              "The request body is larger than the route accepts"
            ],
            [
              "COMPLIANCE_VIOLATION",
              "403",
              "A pipeline or plugin write broke one of your organization's blocking compliance rules. See Compliance"
            ],
            [
              "COMPLIANCE_SERVICE_UNAVAILABLE",
              "503",
              "A pipeline create, update or deploy couldn't reach the compliance service to check the write, so it was refused rather than let through unchecked"
            ],
            [
              "DATABASE_ERROR",
              "500",
              "A database operation failed. The message never carries the SQL or its values"
            ],
            [
              "NOT_IMPLEMENTED",
              "501",
              "The configured provider has no such capability"
            ]
          ]
        }
      ]
    },
    {
      "id": "template-codes",
      "title": "Template codes",
      "blocks": [
        {
          "type": "text",
          "content": "Synth-time template errors, raised when a pipeline config or plugin spec with {{ … }} templates is uploaded or synthesized: TEMPLATE_PARSE_ERROR, TEMPLATE_UNKNOWN_PATH, TEMPLATE_CYCLE, TEMPLATE_TYPE_MISMATCH, TEMPLATE_SECRETS_RESERVED, TEMPLATE_CONTRACT_VIOLATION, TEMPLATE_SIZE_EXCEEDED and TEMPLATE_VALIDATION_FAILED, all 400. Each is explained in Template Syntax → Error catalog."
        }
      ]
    },
    {
      "id": "anonymous-submission-codes",
      "title": "Anonymous submission codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PROOF_OF_WORK_INVALID",
              "400",
              "An anonymous plugin submission's proof-of-work answer is missing, malformed, expired, too easy, wrong, or was already used"
            ],
            [
              "SUBMISSION_LIMIT",
              "429",
              "The anonymous submitter (per verified email, or per client IP) has reached the rolling 24-hour submission cap"
            ]
          ]
        }
      ]
    },
    {
      "id": "plugin-security-fix-codes",
      "title": "Plugin security fix codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "REMEDIATION_STAGE_CONFLICT",
              "409",
              "Approve, reject or retry on a remediation that isn't in a stage that allows it. details.stage says where it is"
            ],
            [
              "PLUGIN_REMEDIATION_MODE_OFF",
              "409",
              "Approve or retry of a plugin remediation while your organization's plugin security fixes mode is off, so nothing would run"
            ],
            [
              "PIPELINE_REMEDIATION_OFF",
              "409",
              "A remediation proposal was applied while plugin security fixes are off for the pipeline (its effective setting — pipeline, team, root — is off)"
            ],
            [
              "PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED",
              "403",
              "A pipeline chose apply for plugin security fixes, but its root organization doesn't allow pipelines to apply and its default isn't apply"
            ],
            [
              "PLUGIN_REMEDIATION_DISABLED",
              "503",
              "The operator turned plugin security fixes off for this deployment (PLUGIN_REMEDIATION_ENABLED=false)"
            ]
          ]
        }
      ]
    },
    {
      "id": "billing-codes",
      "title": "Billing codes",
      "blocks": [
        {
          "type": "table",
          "headers": [
            "code",
            "Status",
            "When"
          ],
          "rows": [
            [
              "PAYMENT_METHOD_REQUIRED",
              "402",
              "The change needs a payment method on file"
            ],
            [
              "PLAN_OVER_CAP",
              "409",
              "A plan change would put the account over the new plan's limits. Remove members, support contacts or resources first; details.overages lists them"
            ],
            [
              "ADDON_OVER_CAP",
              "409",
              "Removing or shrinking an add-on would put the account over its limits; details.overages lists them"
            ],
            [
              "DISCOUNT_CEILING_EXCEEDED",
              "400",
              "A discount's value is above the configured ceiling"
            ],
            [
              "DISCOUNT_NOT_FOUND",
              "404",
              "The discount code is invalid or unknown"
            ],
            [
              "DISCOUNT_INACTIVE",
              "409",
              "A token was requested for an inactive discount"
            ]
          ]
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
            "Plugin Installing — the install and policy model these codes enforce",
            "API Reference — the endpoints that return them",
            "Plugin Publishing — the publisher and Verified flows"
          ]
        }
      ]
    }
  ],
  "sourceDoc": "docs/error-handling.md"
};
