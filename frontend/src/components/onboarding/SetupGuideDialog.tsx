// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { OrgSetupStep } from '@/components/onboarding/OrgSetupStep';
import type { User } from '@/types';

interface SetupGuideDialogProps {
  orgId: string;
  user: User | null;
  /** "Remind me later", the X and Escape. */
  onLater: () => void;
  /** "Done — don't show again". */
  onDone: () => void;
}

/** The "finish setting up your organization" dialog `SetupGuidePopup` shows (and loads on demand). */
export function SetupGuideDialog({ orgId, user, onLater, onDone }: SetupGuideDialogProps) {
  return (
    <Modal title="Finish setting up your organization" onClose={onLater} maxWidth="max-w-lg" tall>
      <OrgSetupStep
        variant="modal"
        status={{ orgId, user }}
        doneLabel="Done — don't show again"
        onDone={onDone}
        secondaryAction={<Button variant="secondary" onClick={onLater} className="w-full sm:w-auto">Remind me later</Button>}
      />
    </Modal>
  );
}
