import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { HelpTopic } from '@/lib/help/types';
import { Card } from '@/components/ui/Card';
import { revealStyle } from '@/components/ui/RevealOnView';
import { HelpSectionCard } from './HelpSection';
import { PluginDirectoryLinks } from './PluginDirectoryLinks';

interface HelpAccordionTopicProps {
  topic: HelpTopic;
  defaultOpen?: boolean;
  /**
   * Render without the surrounding Card. Used where a parent Card already
   * provides the surface — the search-result card, and HelpTopicGroup, which
   * lists a whole category as divided rows in one Card. Nesting Cards
   * double-draws the border, shadow AND padding.
   */
  bare?: boolean;
}

/** A single help topic rendered as a collapsible accordion. */
export function HelpAccordionTopic({ topic, defaultOpen = false, bare = false }: HelpAccordionTopicProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  // Only a person's toggle animates the body in — never the first render (a
  // deep link opens its topic already expanded).
  const [toggled, setToggled] = useState(false);
  // Re-open when the deep link changes while the page is already mounted —
  // `useState` only reads its initial value once, so following a second
  // citation to another topic would otherwise do nothing.
  useEffect(() => { if (defaultOpen) setIsOpen(true); }, [defaultOpen]);
  const Icon = topic.icon;

  const body = (
    <>
      {/* The heading holds the toggle (disclosure pattern): a heading inside a
          button drops out of the headings list, and a button takes phrasing
          content only — hence spans throughout. */}
      <h3 className="m-0">
        <button
          type="button"
          onClick={() => { setToggled(true); setIsOpen((prev) => !prev); }}
          aria-expanded={isOpen}
          className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-muted/30 transition-colors"
        >
          <span className="p-1.5 rounded-lg bg-info-bg flex-shrink-0">
            <Icon className="w-4 h-4 text-brand" aria-hidden />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold text-fg">
              {topic.title}
            </span>
            {/* The h3 sets the serif on the title; the description stays in the body sans. */}
            <span className="block text-xs font-normal tracking-normal text-fg-muted truncate [font-family:var(--pb-font-sans),ui-sans-serif,system-ui,sans-serif]">
              {topic.description}
            </span>
          </span>
          <span className={`flex-shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}>
            <ChevronDown className="w-5 h-5 text-fg-subtle" aria-hidden />
          </span>
        </button>
      </h3>

      {/* Expandable body */}
      {isOpen && (
        <div className={toggled ? 'reveal' : undefined} style={toggled ? revealStyle({ duration: 0.25, fromY: '-4px' }) : undefined}>
          <div className="px-4 pb-4 pt-1 border-t border-default">
            {/* Generated topics can repeat a section id (e.g. two `overview`
                sections), so the index disambiguates the key. */}
            {topic.sections.map((section, i) => (
              <div key={`${section.id}:${i}`}>
                <HelpSectionCard title={section.title} blocks={section.blocks} />
                {topic.id === 'plugins' && section.id === 'plugin-catalog' && (
                  <PluginDirectoryLinks />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );

  // `.card` carries p-6; the header row pads itself, so the Card must not.
  return bare ? body : <Card className="p-0 overflow-hidden">{body}</Card>;
}
