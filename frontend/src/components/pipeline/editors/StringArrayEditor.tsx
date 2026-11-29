import { useId } from 'react';
import { Input } from '@/components/ui/Input';
import { useRowIds } from '@/hooks/useRowIds';
import { Button } from '@/components/ui/Button';

/** Props for {@link StringArrayEditor}. */
interface StringArrayEditorProps {
  /** Current array of string values. */
  value: string[];
  /** Callback when the array changes (add, remove, or edit an item). */
  onChange: (val: string[]) => void;
  /** Placeholder text for each input field. */
  placeholder?: string;
  /** Whether all inputs should be disabled. */
  disabled?: boolean;
  /** Optional label rendered above the list. */
  label?: string;
  /** Label for the add button (defaults to "+ Add"). */
  addLabel?: string;
}

/**
 * Generic editor for a dynamic list of string values.
 *
 * Renders each string as a text input with a remove button, plus a
 * configurable add button. Used for subnet IDs, security group IDs,
 * availability zones, shell commands, and similar array fields.
 */
export default function StringArrayEditor({
  value, onChange, placeholder = '', disabled, label, addLabel = '+ Add',
}: StringArrayEditorProps) {
  const uid = useId();
  const { ids, add, remove, replace } = useRowIds(value, onChange, 'str');
  // Each row's name: the list's label (without its required marker) and position.
  const itemName = (label ?? 'Item').replace(/\s*\*$/, '');

  return (
    <div>
      {label && <span className="label" id={`${uid}-items`}>{label}</span>}
      <div role="group" aria-labelledby={label ? `${uid}-items` : undefined} className="space-y-2">
        {value.map((item, idx) => (
          <div key={ids[idx]} className="flex items-center space-x-2">
            <Input
              type="text"
              value={item}
              onChange={(e) => replace(idx, e.target.value)}
              aria-label={`${itemName} ${idx + 1}`}
              placeholder={placeholder}
              disabled={disabled}
              className="flex-1"
            />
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
        onClick={() => add('')}
        disabled={disabled}
        className="mt-2 text-sm"
      >
        {addLabel}
      </Button>
    </div>
  );
}
