import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Children, Fragment, isValidElement, useState, type ReactNode } from 'react';

/**
 * Accessible action menu (keyboard, screen reader, touch) – the way without drag for each drag action.
 * Performance (P5 measurement): Lists have hundreds of lines with a menu. Until the first opening, the menu is
 * just a simple button; only the first click (mouse, touch, enter/space) the Radix menu is set up.
 */
/** `text`: Trigger with visible inscription – width by content, minimum height 44 px (check R1) */
export function Menu({ label, trigger, children, small, text, compactMobile, onCloseAutoFocus }: { label: string; trigger: ReactNode; children: ReactNode | (() => ReactNode); small?: boolean; text?: boolean; compactMobile?: boolean; onCloseAutoFocus?: () => void }) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const button = (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="menu"
      className={`${text ? 'inline-flex min-h-11 items-center whitespace-nowrap border border-zinc-300 px-3 text-zinc-800 dark:border-zinc-700 dark:text-zinc-200' : `grid ${small ? 'size-9' : 'size-11'} place-items-center text-zinc-500`} ${compactMobile ? 'max-sm:size-11 max-sm:justify-center max-sm:p-0' : ''} shrink-0 rounded-lg hover:bg-zinc-100 data-[state=open]:bg-zinc-100 dark:hover:bg-zinc-800 dark:data-[state=open]:bg-zinc-800`}
      // Drag and do not trigger line keyboard
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={
        mounted
          ? undefined
          : () => {
              setMounted(true);
              setOpen(true);
            }
      }
    >
      {trigger}
    </button>
  );
  if (!mounted) return button;
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>{button}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          // A menu action has already focused something else (input field, selection window)?
          // Get back on the shutter – otherwise the field just opened will close again on slow devices.
          onCloseAutoFocus={(e) => {
            if (onCloseAutoFocus) {
              e.preventDefault();
              onCloseAutoFocus();
              return;
            }
            const a = document.activeElement;
            if (a && a !== document.body && !a.closest('[role="menu"]') && !a.closest('[aria-haspopup="menu"]')) e.preventDefault();
          }}
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="menu-pop z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-52 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-xl border border-zinc-200 bg-white p-1 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900"
        >
          {/* As a function: Content is only calculated with current status when opened */}
          {open && (typeof children === 'function' ? children() : children)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * `hint`: short explanation under the entry – especially why it is not working 0.150, developer report B:
 * “explain technical blockages instead of unexplained deactivate”; a tool tip alone on the mobile phone is not
 * enough.
 */
export function MenuItem({ onSelect, children, danger, disabled, hint, ...data }: { onSelect: () => void; children: ReactNode; danger?: boolean; disabled?: boolean; hint?: string } & { [k: `data-${string}`]: string | undefined }) {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      {...data}
      className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-3 outline-none data-[disabled]:cursor-default data-[highlighted]:bg-zinc-100 dark:data-[highlighted]:bg-zinc-800 ${hint ? 'py-1' : ''} ${disabled && !hint ? 'data-[disabled]:opacity-40' : ''} ${
        danger ? 'text-red-700 dark:text-red-400' : ''
      }`}
    >
      {hint ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={`flex items-center gap-2 ${disabled ? 'opacity-50' : ''}`}>{children}</span>
          <span className="text-xs text-zinc-500">{hint}</span>
        </span>
      ) : (
        children
      )}
    </DropdownMenu.Item>
  );
}

/** Heading of a menu group (project menu) – quiet, non-selectable */
export const MenuLabel = ({ children }: { children: ReactNode }) => <DropdownMenu.Label className="px-3 pt-2 pb-1 text-xs font-medium text-zinc-500">{children}</DropdownMenu.Label>;

/**
 * 0.150 (ADR 0152): Group menu. Empty groups disappear along with dividing lines - never orphaned separators,
 * no matter which rights hide which entries `false`/`null` Contextual menus follow in order 1 Open/Edit · 2
 * Organize · 3 Collaborate · 4 Continue to use/return · 5 Remove (deposited at the end).
 */
export function MenuGroups({ groups }: { groups: { key: string; label?: string; items: ReactNode }[] }) {
  const filled = groups.filter((g) => flat(g.items).length > 0);
  return (
    <>
      {filled.map((g, i) => (
        <Fragment key={g.key}>
          {i > 0 && <MenuSeparator />}
          {g.label && <MenuLabel>{g.label}</MenuLabel>}
          <DropdownMenu.Group data-menu-group={g.key}>{g.items}</DropdownMenu.Group>
        </Fragment>
      ))}
    </>
  );
}

/** visible children (fragments dissolved, false/null/'' removed) */
function flat(node: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  Children.forEach(node, (c) => {
    if (c === null || c === undefined || c === false || c === true || c === '') return;
    if (isValidElement<{ children?: ReactNode }>(c) && c.type === Fragment) out.push(...flat(c.props.children));
    else out.push(c);
  });
  return out;
}

export const MenuSeparator = () => <DropdownMenu.Separator className="my-1 h-px bg-zinc-100 dark:bg-zinc-800" />;
