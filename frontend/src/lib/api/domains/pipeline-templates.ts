// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ApiCore } from '../core';
import { buildQuery, type ProposedByOptions } from '../util';
import type { ApiResponse, BuilderProps, PipelineTemplate, TemplateVisibility } from '@/types';

export function pipelineTemplatesApi(core: ApiCore) {
  return {
    /** List golden-path pipeline templates the caller can see: their own org's
     *  `org`/`public` templates + their own `private` drafts, widened by the
     *  parent org's and the system org's public catalog. */
    listPipelineTemplates: async (params?: Record<string, string>) => {
      return core.request<ApiResponse<{ templates: PipelineTemplate[]; pagination: { total: number; limit: number; offset: number; hasMore: boolean } }>>(
        `/api/pipeline-templates${buildQuery(params)}`,
      );
    },

    /**
     * Render a template into a concrete pipeline `props` by supplying its declared
     * inputs. The returned props flow straight into `createPipeline` (the normal
     * create path, where compliance + quota apply). Their `organization` is the
     * org's pipeline identity, set by the server.
     */
    instantiatePipelineTemplate: async (
      id: string,
      body: { project: string; pipelineName?: string; inputs?: Record<string, string | number | boolean> },
    ) => {
      return core.request<ApiResponse<{ props: BuilderProps; description?: string; keywords?: string[] }>>(
        `/api/pipeline-templates/${encodeURIComponent(id)}/instantiate`,
        { method: 'POST', body: JSON.stringify(body) },
      );
    },

    /** Fetch a single template by id (full record, incl. props + inputs). */
    getPipelineTemplate: async (id: string) => {
      return core.request<ApiResponse<{ template: PipelineTemplate }>>(`/api/pipeline-templates/${encodeURIComponent(id)}`);
    },

    createPipelineTemplate: async (data: {
      name: string;
      description?: string;
      keywords?: string[];
      category?: string;
      visibility?: TemplateVisibility;
      props: BuilderProps;
      inputs?: PipelineTemplate['inputs'];
    }, opts?: ProposedByOptions) => {
      return core.request<ApiResponse<{ template: PipelineTemplate }>>('/api/pipeline-templates', {
        method: 'POST',
        body: JSON.stringify(data),
        headers: core.proposedByHeader(opts),
      });
    },

    /** Partial-update an existing template (name/description/keywords/category/
     *  visibility/props/inputs/isActive). Mirrors PUT /api/pipeline-templates/:id. */
    updatePipelineTemplate: async (id: string, data: {
      name?: string;
      description?: string;
      keywords?: string[];
      category?: string;
      visibility?: TemplateVisibility;
      props?: BuilderProps;
      inputs?: PipelineTemplate['inputs'];
      isActive?: boolean;
      /** Optimistic concurrency: the `updatedAt` the edit was based on (412
       *  PRECONDITION_FAILED when the template changed since). Absent: last write wins. */
      expectedUpdatedAt?: string;
    }, opts?: ProposedByOptions) => {
      return core.request<ApiResponse<{ template: PipelineTemplate }>>(`/api/pipeline-templates/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
        headers: core.proposedByHeader(opts),
      });
    },

    deletePipelineTemplate: async (id: string) => {
      return core.request<ApiResponse<{ message: string }>>(`/api/pipeline-templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    /** List the org's soft-deleted templates (tombstones), most-recent first —
     *  powers the "recently deleted" restore UI. */
    listDeletedTemplates: async (params?: Record<string, string>) => {
      return core.request<ApiResponse<{ templates: PipelineTemplate[] }>>(`/api/pipeline-templates/deleted${buildQuery(params)}`);
    },

    /** Restore a soft-deleted template. Step-up gated (reverses a destructive
     *  action): pass the token from StepUpModal; the api forwards it as the
     *  `X-Step-Up-Token` header. */
    restorePipelineTemplate: async (id: string, stepUpToken?: string) => {
      return core.request<ApiResponse<{ template: PipelineTemplate }>>(`/api/pipeline-templates/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        headers: core.stepUpHeader(stepUpToken),
      });
    },

    /** Permanently hard-delete a soft-deleted template tombstone (bypasses the retention
     *  window). Irreversible + step-up gated like restore: pass the re-verified token. */
    purgePipelineTemplate: async (id: string, stepUpToken?: string) => {
      return core.request<ApiResponse<undefined>>(`/api/pipeline-templates/${encodeURIComponent(id)}/purge`, {
        method: 'POST',
        headers: core.stepUpHeader(stepUpToken),
      });
    },
  };
}
