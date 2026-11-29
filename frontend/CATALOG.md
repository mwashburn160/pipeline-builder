# Component catalogue

The shared UI primitives (`src/components/ui/`, plus `ErrorBoundary` and
`StepUpDialog`) rendered in isolation with [Storybook](https://storybook.js.org)
10 and its `@storybook/nextjs-vite` framework. That framework stands in for
`next/link`, `next/router`, `next/dynamic` and `next/head`, so the components
render unmodified.

## Run it

```sh
cd frontend
pnpm catalog          # dev server on http://localhost:6006 (hot reload)
pnpm catalog:build    # type-check the stories, then build storybook-static/
```

`catalog:build` runs `tsc -p tsconfig.catalog.json` first, because the Vite
build does not type-check. CI runs it in the `frontend catalog` job of
`test.yml`, so a story that no longer compiles or bundles fails the PR. The
output, `storybook-static/`, is gitignored.

In the toolbar:

- **Theme** switches light and dark. Dark is the `.dark` class on `<html>`,
  which is what `useDarkMode` sets in the app, and every `--pb-*` token in
  `globals.css` flips with it.
- **Viewport** resizes the preview. Components with a phone layout, such as
  the Modal sheet, the TabBar scroller and the ModalFooter 44px targets, also
  have a pinned `Mobile` story.
- The **Accessibility** panel runs axe on the open story.

## Where things live

| Path | What |
|------|------|
| `.storybook/main.ts` | Framework, addons (`a11y`, `themes`), story glob, Vite aliases |
| `.storybook/preview.tsx` | `globals.css`, theme decorator, `ToastProvider`, the network guard |
| `.storybook/mocks/` | Static stand-ins for modules that need a platform (the dashboard shell) |
| `stories/` | The stories: `stories/ui/` for `src/components/ui/`, top level for the rest |
| `stories/catalog.ts` | `DARK`, `MOBILE` and `MOBILE_DARK`, which pin a story's theme or viewport |
| `tsconfig.catalog.json` | Type-checks `stories/` and `.storybook/` |

The stories live outside `src/` and outside `tsconfig.json` on purpose.
`next build`, with its type-check and bundles, the bundle budget and jest
(including coverage of `src/**`) never see them.

## Add a story

1. Create `stories/ui/<Component>.stories.tsx`, or `stories/<Component>.stories.tsx`
   for a component outside `src/components/ui/`:

   ```tsx
   import type { Meta, StoryObj } from '@storybook/nextjs-vite';
   import { fn } from 'storybook/test';
   import { Widget } from '@/components/ui/Widget';
   import { DARK, MOBILE } from '../catalog';

   const meta = {
     title: 'Primitives/Widget',
     component: Widget,
     args: { label: 'Example', onChange: fn() },
   } satisfies Meta<typeof Widget>;

   export default meta;
   type Story = StoryObj<typeof meta>;

   export const Default: Story = {};
   export const Dark: Story = { ...DARK };
   export const Mobile: Story = { ...MOBILE }; // when it has a phone layout
   ```

2. Use static props only. Pass callbacks as `fn()` so they show up in the
   Actions panel. A component that loads data gets its call stubbed in the
   story's `beforeEach`: `spyOn(api, 'getProfile').mockResolvedValue(…)`
   (see `StepUpDialog.stories.tsx`), and the function returns the restore. Any
   `fetch` a story does not stub is rejected by the guard in `preview.tsx`, so
   no story can reach a real API.
3. A component that needs the whole dashboard shell gets a static stand-in under
   `.storybook/mocks/`, aliased in `main.ts`. `DashboardLayout` is done this way.
4. Run `pnpm catalog:build` and `pnpm eslint`. The stories are linted with the
   rest of the frontend and type-checked under the same strict flags as `src/`
   (including `noUncheckedIndexedAccess`).
5. If axe reports a violation, fix it in the component. While a fix is pending,
   set `parameters: { a11y: { test: 'todo' } }` on that story with a comment
   that names the defect. The project default is `test: 'error'`.
