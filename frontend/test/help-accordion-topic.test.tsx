// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A help topic's header is a heading that CONTAINS its toggle (the disclosure
 * pattern), not a button wrapping an <h3>: a heading inside a button is lost
 * from the headings list a screen-reader user navigates by, and a button may
 * only hold phrasing content.
 */

import { describe, it, expect } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { BookOpen } from 'lucide-react';
import { HelpAccordionTopic } from '../src/components/help/HelpAccordionTopic';
import type { HelpTopic } from '../src/lib/help/types';

const topic: HelpTopic = {
  id: 'secrets',
  title: 'Secrets',
  description: 'Store tokens safely.',
  icon: BookOpen,
  sections: [{ id: 'overview', title: 'Overview', blocks: [{ type: 'text', content: 'Body copy.' }] }],
} as HelpTopic;

describe('HelpAccordionTopic', () => {
  it('renders a heading that holds the expand/collapse button', () => {
    render(<HelpAccordionTopic topic={topic} />);
    const heading = screen.getByRole('heading', { level: 3, name: /Secrets/ });
    const toggle = within(heading).getByRole('button');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.querySelector('h1,h2,h3,h4,h5,h6,div,p')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Body copy.')).toBeInTheDocument();
  });
});
