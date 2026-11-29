// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Messages page: the `?message=<id>` deep link and the server-side filters.
 *
 * The deep link must open a message that is NOT on the loaded inbox page — it
 * is fetched through `GET /messages/:id` — and the read/priority/channel
 * filters must reach the server instead of narrowing the loaded page.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import MessagesPage from '../src/components/message/MessagesTab';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/RecentlyDeletedPanel', () => ({ __esModule: true, RecentlyDeletedPanel: () => null }));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ organizations: [] })));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, useFeatures: () => ({ supportAlias: 'support@x.io', supportAliases: [] }) }));
jest.mock('@/hooks/useMessageNotifications', () => ({
  __esModule: true,
  useMessageNotifications: () => ({ unreadCount: 0, connected: false, everConnected: false, onNotification: () => () => {} }),
}));
jest.mock('@/hooks/usePolling', () => ({ __esModule: true, usePolling: () => {} }));
// The thread panel's own fetches are out of scope — render the subject it was handed.
// Each MOUNT is recorded: the thread holds a per-thread reply draft, so the page
// must remount it (not re-render it) when another thread is opened.
const threadMounts: string[] = [];
jest.mock('@/components/message/ThreadView', () => ({
  __esModule: true,
  ThreadView: ({ rootMessage }: { rootMessage: { id: string; subject: string } }) => {
    const { useState } = require('react');
    const [mountedFor] = useState(() => { threadMounts.push(rootMessage.id); return rootMessage.id; });
    return <div data-testid="thread" data-mounted-for={mountedFor}>{rootMessage.subject}</div>;
  },
}));

const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/messages', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

const getMessages = jest.fn<AnyFn>();
const getMessage = jest.fn<AnyFn>();
const markMessageAsRead = jest.fn<AnyFn>();
const deleteMessage = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getMessages: (...a: unknown[]) => getMessages(...a),
    getMessage: (...a: unknown[]) => getMessage(...a),
    markMessageAsRead: (...a: unknown[]) => markMessageAsRead(...a),
    deleteMessage: (...a: unknown[]) => deleteMessage(...a),
    getUnreadCount: () => Promise.resolve({ data: { count: 0 } }),
  },
}));

const linked = {
  id: 'm-old', subject: 'Linked from an email', content: 'body', orgId: 'org-2', recipientOrgId: 'org-1',
  messageType: 'conversation', createdAt: '2026-01-01T00:00:00Z', readBy: {},
};

beforeEach(() => {
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  mockRouter.query = {};
  mockRouter.replace.mockClear();
  getMessages.mockReset().mockResolvedValue({ data: { messages: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } });
  getMessage.mockReset();
  markMessageAsRead.mockReset().mockResolvedValue({ success: true });
});

describe('message deep link', () => {
  it('opens a message that is not on the loaded page by fetching it by id', async () => {
    mockRouter.query = { message: 'm-old' };
    getMessage.mockResolvedValue({ success: true, data: { message: linked } });

    render(<MessagesPage />);

    expect(await screen.findByTestId('thread')).toHaveTextContent('Linked from an email');
    expect(getMessage).toHaveBeenCalledWith('m-old', expect.objectContaining({ signal: expect.any(Object) }));
    // Opening it marks it read for the viewer's org, same as a click.
    await waitFor(() => expect(markMessageAsRead).toHaveBeenCalledWith('m-old'));
  });

  it('says so when the linked message is not visible to the viewer', async () => {
    mockRouter.query = { message: 'm-gone' };
    getMessage.mockResolvedValue({ success: false, statusCode: 404, message: 'Message not found.' });

    render(<MessagesPage />);

    expect(await screen.findByText(/could not be found/i)).toBeInTheDocument();
    expect(screen.queryByTestId('thread')).not.toBeInTheDocument();
  });

  it('writes the open message into the URL when one is picked from the list', async () => {
    getMessages.mockResolvedValue({ data: { messages: [linked], pagination: { total: 1, limit: 25, offset: 0, hasMore: false } } });

    render(<MessagesPage />);
    // The row previews the content; its unread dot carries an sr-only label.
    const row = (await screen.findByText('body')).closest('button[data-message-id]') as HTMLElement;
    expect(row).toHaveTextContent('Unread');
    fireEvent.click(row);

    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.objectContaining({ message: 'm-old' }) }),
      undefined,
      { shallow: true },
    ));
  });
});

describe('deleting the open message', () => {
  it('closes the thread AND drops it from the URL, like Back does', async () => {
    const mine = { ...linked, createdBy: 'u1' };
    mockRouter.query = { message: 'm-old' };
    getMessage.mockResolvedValue({ success: true, data: { message: mine } });
    getMessages.mockResolvedValue({ data: { messages: [mine], pagination: { total: 1, limit: 25, offset: 0, hasMore: false } } });
    deleteMessage.mockResolvedValue({ success: true });

    render(<MessagesPage />);
    expect(await screen.findByTestId('thread')).toBeInTheDocument();
    mockRouter.replace.mockClear();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete message' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Delete$/ }));

    await waitFor(() => expect(deleteMessage).toHaveBeenCalledWith('m-old'));
    await waitFor(() => expect(screen.queryByTestId('thread')).not.toBeInTheDocument());
    expect(mockRouter.replace).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.not.objectContaining({ message: expect.anything() }) }),
      undefined,
      { shallow: true },
    );
  });
});

describe('message filters', () => {
  it('sends read-state, priority and channel to the server', async () => {
    render(<MessagesPage />);
    await waitFor(() => expect(getMessages).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Filter by read state'), { target: { value: 'unread' } });
    await waitFor(() => expect(getMessages).toHaveBeenLastCalledWith(expect.objectContaining({ isRead: false })));

    fireEvent.change(screen.getByLabelText('Filter by priority'), { target: { value: 'urgent' } });
    fireEvent.change(screen.getByLabelText('Filter by channel'), { target: { value: 'support' } });
    await waitFor(() => expect(getMessages).toHaveBeenLastCalledWith(
      expect.objectContaining({ isRead: false, priority: 'urgent', channel: 'support', offset: 0 }),
    ));
  });
});

describe('switching threads', () => {
  it('remounts the thread view, so a reply draft typed in one thread never posts into another', async () => {
    threadMounts.length = 0;
    const other = { ...linked, id: 'm-two', subject: 'Second thread', content: 'other body' };
    getMessages.mockResolvedValue({ data: { messages: [linked, other], pagination: { total: 2, limit: 25, offset: 0, hasMore: false } } });

    render(<MessagesPage />);
    fireEvent.click((await screen.findByText('body')).closest('button[data-message-id]') as HTMLElement);
    expect(await screen.findByTestId('thread')).toHaveAttribute('data-mounted-for', 'm-old');

    fireEvent.click(screen.getByText('other body').closest('button[data-message-id]') as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('thread')).toHaveTextContent('Second thread'));
    expect(screen.getByTestId('thread')).toHaveAttribute('data-mounted-for', 'm-two');
    expect(threadMounts).toEqual(['m-old', 'm-two']);
  });
});
