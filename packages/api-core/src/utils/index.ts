// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

export {
  setLogContextProvider,
  redactSensitive,
  createLogger,
  type Logger,
  logger,
  default,
} from './logger.js';
export { logFields } from './log-fields.js';
export * from './api-key.js';
export * from './safe-require.js';
export * from './secure-compare.js';
export * from './crash-handlers.js';
export * from './concurrency-gate.js';
export {
  sendSuccess,
  sendError,
  sendQuotaExceeded,
  type QuotaExceededDetails,
  sendPaginatedNested,
  paginationMeta,
  type PaginationMeta,
  extractDbError,
  errorMessage,
  sendBadRequest,
  sendInternalError,
  parsePaginationParams,
  type PaginationParams,
  type SortParams,
} from './response.js';
export {
  getParam,
  parseQueryInt,
  parseQueryString,
  parseOptionalDate,
  parsePositiveInt,
  parseQueryIntClamped,
  parsePage,
  listPage,
  isReasonableString,
  validateBulkArray,
  parseReportInterval,
  parseReportTimezone,
  parseWeekStart,
  isValidTimezone,
  parseDateRange,
  type Page,
  type ReportInterval,
  type WeekStart,
  REPORT_INTERVALS,
  WEEK_STARTS,
} from './params.js';
export * from './headers.js';
export * from './identity.js';
export * from './plugin-remediation-hash.js';
// JWK primitives. Platform IS the token signer, so it legitimately needs
// `publicJwkFrom` + `derToJoseSignature` from the package surface.
// `jwkThumbprint` and `publicKeyFromJwk` are kid-derivation/verification
// plumbing used only inside api-core — deep-import them from there instead of
// leaking them to every service.
export {
  USER_TOKEN_ALGORITHM,
  USER_TOKEN_CURVE,
  JWKS_PATH,
  decodeJwtHeader,
  isJwksDocument,
  publicJwkFrom,
  derToJoseSignature,
  encodeJwsSigningInput,
  compactJws,
} from './jwk.js';
export type {
  PublicJwk,
  JwksDocument,
} from './jwk.js';
export * from './object.js';
export * from './date.js';
export * from './calendar.js';
export * from './cron.js';
export {
  resetSupportAliasesCache,
  getPrimarySupportAlias,
  getAllSupportAliases,
  resolveRecipientAlias,
  DEFAULT_SUPPORT_ALIAS,
} from './alias-resolver.js';
export * from './concurrency.js';
export * from './audit.js';
export {
  getDefaultKeyProvider,
  resetDefaultKeyProvider,
  setKeyProvider,
  encryptSecret,
  decryptSecret,
  isEncryptedBlob,
  type EncryptedBlob,
  type KeyProvider,
  EnvKeyProvider,
  KmsKeyProvider,
  initSecretEncryption,
  type PerOrgKmsConfig,
  type PerOrgKmsResolver,
  PerOrgKmsKeyProvider,
  PER_ORG_KMS_CACHE_TTL_MS,
  PER_ORG_KMS_INVALIDATION_PREFIX,
} from './secret-encryption.js';
export * from './secret-rotation.js';
export {
  setCounterEmitter,
  resetCounterEmitter,
  setGaugeEmitter,
  resetGaugeEmitter,
  emitGauge,
  emitCounter,
} from './metric-emitter.js';
export * from './aws-scrub.js';
export {
  extractPredicate,
  SPDX_PREDICATE_TYPE,
} from './dsse.js';
export {
  maskLine,
  looksSensitive,
  REDACTED,
  SENSITIVE_VALUE_PATTERNS,
} from './sensitive-patterns.js';
export {
  isPrivateAddress,
  assertSafeUrl,
  safeFetch,
  type SafeFetchResponse,
} from './ssrf.js';
export * from './env.js';
export * from './service-registry.js';
export * from './retention.js';
export * from './compliance-attributes.js';
export {
  leadingZeroBits,
  proofOfWorkHash,
  challengeKey,
  clampDifficulty,
  createProofOfWorkChallenge,
  parseProofOfWorkChallenge,
  verifyProofOfWork,
  solveProofOfWork,
  POW_DEFAULT_DIFFICULTY,
  POW_MAX_DIFFICULTY,
  POW_CHALLENGE_TTL_MS,
  type ProofOfWorkChallenge,
  type ProofOfWorkSolution,
} from './proof-of-work.js';
export {
  compareSemver,
  compareSemverLenient,
  compareSemverParts,
  isSemver,
  isVersionRange,
  maxSatisfying,
  parseSemver,
  parseVersionSpec,
  satisfiesRange,
  satisfiesVersionSpec,
  type SemverParts,
  type VersionSpec,
} from './semver.js';
export * from './pipeline-identity.js';
