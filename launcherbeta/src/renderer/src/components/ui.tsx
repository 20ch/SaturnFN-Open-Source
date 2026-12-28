import { forwardRef, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react';
import { Avatar as AvatarPrimitive, Dialog, Popover, Select as SelectPrimitive, Separator, Slider as SliderPrimitive, Switch } from 'radix-ui';
import { CheckIcon, CaretDownIcon, XIcon } from '@phosphor-icons/react';
import { cosmeticIconUrl, cosmeticLabel } from '../../../../../Launcher/src/renderer/src/lib/cosmetics';
import { sessionIdentity, useLauncher } from '../lib/launcher';

export const cx = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(' ');

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'glass' | 'primary' | 'danger' | 'quiet' }>(
  function Button({ variant = 'glass', className, type = 'button', ...props }, ref) {
    return <button ref={ref} type={type} className={cx('button', `button-${variant}`, className)} {...props} />;
  },
);

export function IconButton({ label, children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <Button aria-label={label} title={label} className={cx('icon-button', className)} {...props}>{children}</Button>;
}

export function GlassPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('glass-panel', className)}>{children}</div>;
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warning' }) {
  return <span className={cx('badge', `badge-${tone}`)}><span className="status-dot" />{children}</span>;
}

export function Avatar({ name = 'SaturnFN', src, large = false }: { name?: string; src?: string | null; large?: boolean }) {
  const { state, account } = useLauncher();
  const character = account?.equipped.character ?? null;
  const source = src === undefined ? cosmeticIconUrl(character) : src;
  // Match the production launcher's cosmetic fallback when no outfit icon can load.
  const fallback = src === undefined
    ? character ? cosmeticLabel(character).replace(/^(CID|BID|EID|Pickaxe ID|Glider ID)\s\d*\s?/i, '').charAt(0).toUpperCase() || '?' : '—'
    : name.charAt(0).toUpperCase() || '—';
  // Remount Radix's image loading state when the account or outfit changes.
  const identity = state ? sessionIdentity(state.online) : null;
  return <AvatarPrimitive.Root key={JSON.stringify([identity, source])} className={cx('avatar', large && 'avatar-large')}>
    {source && <AvatarPrimitive.Image src={source} alt={name} draggable={false} />}
    <AvatarPrimitive.Fallback delayMs={0} aria-label={name}>{fallback}</AvatarPrimitive.Fallback>
  </AvatarPrimitive.Root>;
}

export function Toggle({ checked, onCheckedChange, label, disabled }: { checked: boolean; onCheckedChange(value: boolean): void; label: string; disabled?: boolean }) {
  return <Switch.Root className="toggle" checked={checked} onCheckedChange={onCheckedChange} aria-label={label} disabled={disabled}><Switch.Thumb className="toggle-thumb" /></Switch.Root>;
}

export function Select({ value, onValueChange, options, label, disabled }: { value: string; onValueChange(value: string): void; options: Array<{ value: string; label: string }>; label: string; disabled?: boolean }) {
  return <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
    <SelectPrimitive.Trigger className="select-trigger button" aria-label={label}><SelectPrimitive.Value /><SelectPrimitive.Icon><CaretDownIcon /></SelectPrimitive.Icon></SelectPrimitive.Trigger>
    <SelectPrimitive.Portal><SelectPrimitive.Content className="select-content" position="popper" sideOffset={6} collisionPadding={16}>
      <SelectPrimitive.Viewport><SelectPrimitive.Group>{options.map(option => <SelectPrimitive.Item className="select-item" key={option.value} value={option.value}>
        <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText><SelectPrimitive.ItemIndicator><CheckIcon /></SelectPrimitive.ItemIndicator>
      </SelectPrimitive.Item>)}</SelectPrimitive.Group></SelectPrimitive.Viewport>
    </SelectPrimitive.Content></SelectPrimitive.Portal>
  </SelectPrimitive.Root>;
}

export function Slider({ value, onValueChange, label }: { value: number; onValueChange(value: number): void; label: string }) {
  return <div className="slider-control"><SliderPrimitive.Root className="slider" value={[value]} min={0} max={100} step={1} onValueChange={values => onValueChange(values[0])} aria-label={label}>
    <SliderPrimitive.Track className="slider-track"><SliderPrimitive.Range className="slider-range" /></SliderPrimitive.Track><SliderPrimitive.Thumb className="slider-thumb" aria-label={label} />
  </SliderPrimitive.Root><output>{value}%</output></div>;
}

export function SettingRow({ icon: Icon, title, description, children }: { icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; title: string; description: string; children: ReactNode }) {
  return <GlassPanel className="setting-row"><Icon className="setting-icon" aria-hidden /><div className="setting-copy"><h3>{title}</h3><p>{description}</p></div><div className="setting-control">{children}</div></GlassPanel>;
}

export function Modal({ open, onOpenChange, title, description, children, className }: { open: boolean; onOpenChange(open: boolean): void; title: string; description?: string; children: ReactNode; className?: string }) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="modal-overlay" /><Dialog.Content className={cx('modal-content', className)}>
    <header className="modal-header"><Dialog.Title>{title}</Dialog.Title><Dialog.Close asChild><IconButton label="Fermer / Close"><XIcon /></IconButton></Dialog.Close></header>
    <Dialog.Description className={cx('modal-description', !description && 'sr-only')}>{description ?? title}</Dialog.Description>{children}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}

export function PopoverControl({ trigger, children, label }: { trigger: ReactNode; children: ReactNode; label: string }) {
  return <Popover.Root><Popover.Trigger asChild>{trigger}</Popover.Trigger><Popover.Portal><Popover.Content className="popover-content" sideOffset={12} align="end" collisionPadding={16} aria-label={label}>
    {children}<Popover.Close className="popover-close" aria-label="Fermer / Close"><XIcon /></Popover.Close>
  </Popover.Content></Popover.Portal></Popover.Root>;
}

export function Divider() { return <Separator.Root decorative orientation="vertical" className="nav-divider" />; }

export function Alert({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'error' | 'success' }) {
  return <div className={cx('alert', `alert-${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}
