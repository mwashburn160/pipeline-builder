// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useId } from 'react';
import { Play } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { RunnerChoice, useRunnerChoice } from '@/components/pipeline/RunnerChoice';

/**
 * Run pipeline for a REGISTERED pipeline that no runner is linked to: choose
 * the pipeline runner to run it with (the only one is asked about; several are
 * listed, an unreachable one can't be picked). The run probes only that
 * runner, which is linked once it finds the pipeline. When the runners can't
 * be read, Run still works: every runner is asked to find it.
 */
export function RunWithRunnerModal({ pipelineId, pipelineLabel, onRun, onClose, running = false }: {
  pipelineId: string;
  pipelineLabel: string;
  /** Start the run: with the chosen runner's id, or null to let every runner be asked. */
  onRun: (runnerId: string | null) => void;
  onClose: () => void;
  running?: boolean;
}) {
  const uid = useId();
  const choice = useRunnerChoice(pipelineId);
  const { runner } = choice;

  return (
    <Modal
      title="Run pipeline"
      onClose={() => running ? undefined : onClose()}
      maxWidth="max-w-lg"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={running}>Cancel</Button>
          <Button
            onClick={() => onRun(runner?.id ?? null)}
            disabled={running || choice.loading || choice.needsPick || choice.noneUsable}
            className="inline-flex items-center gap-2"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            {runner ? `Run with ${runner.label}` : 'Run'}
          </Button>
        </div>
      )}
    >
      <div className="space-y-3 text-sm">
        <RunnerChoice mode="run" uid={uid} state={choice} pipelineLabel={pipelineLabel} disabled={running} />
      </div>
    </Modal>
  );
}
