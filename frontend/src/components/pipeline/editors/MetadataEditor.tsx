import { Select } from '@/components/ui/Select';
import { useCallback, useId } from 'react';
import { MetadataEntry } from '@/types/form-types';
import { Button } from '@/components/ui/Button';
import { useCombobox } from '@/hooks/useCombobox';
import { useRowIds } from '@/hooks/useRowIds';
import { coerceEntryValue, TemplateValueHint, useTemplateValueStyle } from './entry-value';
import { METADATA_KEY_GROUPS, type MetadataKeyOption } from '@pipeline-builder/api-core/metadata-keys';

/** Props for {@link MetadataEditor}. */
interface MetadataEditorProps {
  /** Current list of metadata key-value-type entries. */
  value: MetadataEntry[];
  /** Callback when the list changes (add, remove, or edit an entry). */
  onChange: (val: MetadataEntry[]) => void;
  /** Whether all inputs should be disabled. */
  disabled?: boolean;
  /** Optional label rendered above the list. */
  label?: string;
}

/**
 * Value input for a metadata entry. String entries get template-awareness —
 * parsing and highlighting inline when `{{ ... }}` tokens are present.
 * Numeric and boolean entries fall through to plain inputs.
 */
function MetadataValueInput({
  name,
  entry,
  disabled,
  onChange,
}: {
  /** Accessible name ("Metadata 2 value"). */
  name: string;
  entry: MetadataEntry;
  disabled?: boolean;
  onChange: (v: string) => void;
}): React.ReactElement {
  const { validation, invalid, border } = useTemplateValueStyle(entry);

  return (
    <div className="flex-1">
      <input
        type={entry.type === 'number' ? 'number' : 'text'}
        value={entry.value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={name}
        placeholder="Value"
        disabled={disabled}
        className={`w-full px-3 py-1.5 border ${border} rounded-lg text-sm bg-surface text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-[color:var(--pb-ring)] focus:border-brand transition-colors`}
      />
      <TemplateValueHint validation={validation} invalid={invalid} />
    </div>
  );
}

/**
 * Autocomplete combobox for metadata key input.
 *
 * Shows a categorized dropdown of predefined metadata keys filtered by the
 * current input. Selecting a predefined key also sets the entry's type.
 */
function MetadataKeyCombobox({
  name,
  value,
  onChange,
  onSelectPredefined,
  disabled,
}: {
  /** Accessible name ("Metadata 2 key"). */
  name: string;
  value: string;
  onChange: (val: string) => void;
  onSelectPredefined: (opt: MetadataKeyOption) => void;
  disabled?: boolean;
}) {
  const { open, setOpen, filter, activeIndex, setActiveIndex, wrapperRef, inputRef, handleInputChange, handleKeyDown, dismiss, listboxId, optionId, inputAriaProps } = useCombobox(onChange);

  const handleSelect = useCallback(
    (opt: MetadataKeyOption) => {
      onChange(opt.key);
      onSelectPredefined(opt);
      dismiss();
    },
    [onChange, onSelectPredefined, dismiss],
  );

  const query = (filter || value).toLowerCase();
  const filteredGroups = METADATA_KEY_GROUPS.map((group) => ({
    ...group,
    keys: group.keys.filter(
      (k) =>
        k.key.toLowerCase().includes(query) ||
        k.label.toLowerCase().includes(query) ||
        group.category.toLowerCase().includes(query),
    ),
  })).filter((g) => g.keys.length > 0);
  // Flat, render-ordered option list so keyboard nav can track a single active index across groups.
  const flatKeys = filteredGroups.flatMap((g) => g.keys);

  return (
    <div ref={wrapperRef} className="relative flex-1">
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={handleInputChange}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => handleKeyDown(e, flatKeys, handleSelect)}
        placeholder="Key (type or select)"
        aria-label={name}
        disabled={disabled}
        autoComplete="off"
        className="w-full px-3 py-1.5 border border-default rounded-lg text-sm bg-surface text-fg placeholder:text-fg-subtle focus:outline-none focus:ring-2 focus:ring-[color:var(--pb-ring)] focus:border-brand transition-colors"
        {...inputAriaProps}
      />
      {open && !disabled && filteredGroups.length > 0 && (
        <div role="listbox" id={listboxId} aria-label="Metadata keys" className="absolute z-50 mt-1 w-full max-h-60 overflow-auto bg-surface border border-default rounded-xl shadow-lg text-sm">
          {(() => {
            let flatIndex = -1;
            return filteredGroups.map((group) => (
              <div key={group.category}>
                <div className="px-3 py-1 text-xs font-semibold text-fg-muted bg-canvas sticky top-0">
                  {group.category}
                </div>
                {group.keys.map((opt) => {
                  flatIndex += 1;
                  const i = flatIndex;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="option"
                      id={optionId(i)}
                      aria-selected={i === activeIndex}
                      ref={(el) => { if (i === activeIndex) el?.scrollIntoView({ block: 'nearest' }); }}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(i)}
                      onClick={() => handleSelect(opt)}
                      className={`w-full text-left px-3 py-1.5 cursor-pointer flex justify-between items-center text-fg transition-colors ${i === activeIndex ? 'bg-info-bg' : 'hover:bg-blue-50 dark:hover:bg-blue-900/30'}`}
                    >
                      <span className="truncate">{opt.label}</span>
                      <span className="ml-2 text-xs text-fg-subtle shrink-0">{opt.type}</span>
                    </button>
                  );
                })}
              </div>
            ));
          })()}
        </div>
      )}
    </div>
  );
}

/**
 * Editor for a list of typed metadata key-value entries.
 *
 * Each entry has a key (with autocomplete from predefined metadata keys),
 * a type selector (string, number, boolean), and a value input that adapts
 * to the selected type. Boolean entries render as a true/false dropdown.
 */
export default function MetadataEditor({ value, onChange, disabled, label }: MetadataEditorProps) {
  const uid = useId();
  const { ids, add, remove, update } = useRowIds(value, onChange, 'meta');

  const handleChange = (index: number, field: keyof MetadataEntry, val: string) =>
    update(index, (entry) => coerceEntryValue({ ...entry, [field]: val }));

  // Picking a predefined key also adopts its declared type, so the value has to
  // be coerced for that new type in the same update.
  const handleSelectPredefined = (index: number, opt: MetadataKeyOption) =>
    update(index, (entry) => coerceEntryValue({ ...entry, key: opt.key, type: opt.type }));

  return (
    <div>
      {label && <span className="label" id={`${uid}-metadata`}>{label}</span>}
      <div role="group" aria-labelledby={label ? `${uid}-metadata` : undefined} className="space-y-2">
        {value.map((entry, idx) => (
          <div key={ids[idx]} className="flex items-center space-x-2">
            <MetadataKeyCombobox
              name={`Metadata ${idx + 1} key`}
              value={entry.key}
              onChange={(v) => handleChange(idx, 'key', v)}
              onSelectPredefined={(opt) => handleSelectPredefined(idx, opt)}
              disabled={disabled}
            />
            <Select
              aria-label={`Metadata ${idx + 1} type`}
              value={entry.type}
              onChange={(e) => handleChange(idx, 'type', e.target.value)}
              disabled={disabled}
              className="px-2 py-1.5 border border-default rounded-lg text-sm bg-surface text-fg focus:outline-none focus:ring-2 focus:ring-[color:var(--pb-ring)] focus:border-brand transition-colors"
            >
              <option value="string">String</option>
              <option value="number">Number</option>
              <option value="boolean">Boolean</option>
            </Select>
            {entry.type === 'boolean' ? (
              <Select
                aria-label={`Metadata ${idx + 1} value`}
                value={entry.value}
                onChange={(e) => handleChange(idx, 'value', e.target.value)}
                disabled={disabled}
                className="flex-1 px-3 py-1.5 border border-default rounded-lg text-sm bg-surface text-fg focus:outline-none focus:ring-2 focus:ring-[color:var(--pb-ring)] focus:border-brand transition-colors"
              >
                <option value="true">true</option>
                <option value="false">false</option>
              </Select>
            ) : (
              <MetadataValueInput
                name={`Metadata ${idx + 1} value`}
                entry={entry}
                disabled={disabled}
                onChange={(v) => handleChange(idx, 'value', v)}
              />
            )}
            <Button
              variant="link"
              onClick={() => remove(idx)}
              disabled={disabled}
              className="text-danger hover:text-danger text-sm"
            >
              Remove
            </Button>
          </div>
        ))}
      </div>
      <Button
        variant="link"
        onClick={() => add({ key: '', value: '', type: 'string' })}
        disabled={disabled}
        className="mt-2 text-sm"
      >
        + Add Entry
      </Button>
    </div>
  );
}
