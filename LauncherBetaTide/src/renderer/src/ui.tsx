import { forwardRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Dialog, Select as SelectPrimitive, Slider as SliderPrimitive, Switch as SwitchPrimitive } from 'radix-ui';
import { cosmeticIconUrl } from '@/lib/cosmetics';
import { CheckIcon, ChevronIcon, CloseIcon, type Icon } from './icons';

export const cx = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(' ');

type Variant = 'light' | 'glass' | 'ghost' | 'danger';
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }>(
  function Button({ variant = 'glass', className, type = 'button', ...props }, ref) {
    return <button ref={ref} type={type} className={cx('btn', `btn-${variant}`, className)} {...props} />;
  },
);

/** A square glass button; `tip` is the label shown on hover and read by screen readers. */
export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { tip: string; tipSide?: 'top' | 'top-end' | 'right' | 'bottom' | 'left'; variant?: 'glass' | 'ghost' }>(
  function IconButton({ tip, tipSide = 'bottom', variant = 'glass', className, type = 'button', ...props }, ref) {
    return <button ref={ref} type={type} aria-label={tip} data-tip={tip} data-tip-side={tipSide} className={cx('icon-btn', `icon-btn-${variant}`, className)} {...props} />;
  },
);

/** Liner's filter chips: one is pressed at a time. */
export function Chips<T extends string>({ value, onChange, options, label }: { value: T; onChange(value: T): void; options: Array<{ value: T; label: string; badge?: ReactNode }>; label: string }) {
  return <div className="chips" role="tablist" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" role="tab" aria-selected={value === option.value} className="chip" onClick={() => onChange(option.value)}>
      {option.label}{option.badge}
    </button>)}
  </div>;
}

export function Spinner({ className }: { className?: string }) {
  return <span className={cx('spinner', className)} aria-hidden />;
}

export function Switch({ checked, onCheckedChange, label, disabled }: { checked: boolean; onCheckedChange(value: boolean): void; label: string; disabled?: boolean }) {
  return <SwitchPrimitive.Root className="switch" checked={checked} onCheckedChange={onCheckedChange} aria-label={label} disabled={disabled}>
    <SwitchPrimitive.Thumb className="switch-thumb" />
  </SwitchPrimitive.Root>;
}

export function Select({ value, onValueChange, options, label, disabled }: { value: string; onValueChange(value: string): void; options: Array<{ value: string; label: string }>; label: string; disabled?: boolean }) {
  return <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
    <SelectPrimitive.Trigger className="select" aria-label={label}><SelectPrimitive.Value /><SelectPrimitive.Icon className="select-caret"><ChevronIcon /></SelectPrimitive.Icon></SelectPrimitive.Trigger>
    <SelectPrimitive.Portal><SelectPrimitive.Content className="select-menu" position="popper" sideOffset={6} collisionPadding={12}>
      <SelectPrimitive.Viewport>{options.map(option => <SelectPrimitive.Item className="select-item" key={option.value} value={option.value}>
        <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText><SelectPrimitive.ItemIndicator className="select-check"><CheckIcon /></SelectPrimitive.ItemIndicator>
      </SelectPrimitive.Item>)}</SelectPrimitive.Viewport>
    </SelectPrimitive.Content></SelectPrimitive.Portal>
  </SelectPrimitive.Root>;
}

export function Slider({ value, onValueChange, label }: { value: number; onValueChange(value: number): void; label: string }) {
  return <div className="slider-field">
    <SliderPrimitive.Root className="slider" value={[value]} min={0} max={100} step={1} onValueChange={values => onValueChange(values[0])}>
      <SliderPrimitive.Track className="slider-track"><SliderPrimitive.Range className="slider-range" /></SliderPrimitive.Track>
      <SliderPrimitive.Thumb className="slider-thumb" aria-label={label} />
    </SliderPrimitive.Root>
    <output>{value} %</output>
  </div>;
}

export function Modal({ open, onOpenChange, title, description, children, className, closeLabel = 'Fermer' }: { open: boolean; onOpenChange(open: boolean): void; title: string; description?: string; children: ReactNode; className?: string; closeLabel?: string }) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="modal-scrim" />
    <Dialog.Content className={cx('modal', className)}>
      <header className="modal-head"><Dialog.Title>{title}</Dialog.Title>
        <Dialog.Close asChild><IconButton tip={closeLabel} variant="ghost"><CloseIcon /></IconButton></Dialog.Close></header>
      <Dialog.Description className={cx('modal-lede', !description && 'sr-only')}>{description ?? title}</Dialog.Description>
      {children}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

/** A cosmetic's icon from fortnite-api.com, or the name's initial when there is none or it fails to load. */
export function Portrait({ template, name, className, src }: { template?: string | null; name: string; className?: string; src?: string | null }) {
  const url = src === undefined ? cosmeticIconUrl(template ?? null) : src;
  const [failed, setFailed] = useState<string | null>(null);
  return <span className={cx('portrait', className)}>
    {url && failed !== url
      ? <img src={url} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(url)} />
      : <span className="portrait-initial" aria-hidden>{name.charAt(0).toUpperCase() || '?'}</span>}
  </span>;
}

export function Vbucks({ amount, language }: { amount: number; language: string }) {
  return <span className="vbucks"><img src="./assets/vbucks.png" alt="" draggable={false} />{amount.toLocaleString(language)}<span className="sr-only"> V-Bucks</span></span>;
}

/** One line of a list panel, as in Liner's track lists: a quiet icon, a title, its detail, and whatever acts on it. */
export function Row({ icon: Glyph, title, detail, children, className }: { icon?: Icon; title: ReactNode; detail?: ReactNode; children?: ReactNode; className?: string }) {
  return <div className={cx('row', className)}>
    {Glyph && <span className="row-icon"><Glyph /></span>}
    <div className="row-copy"><span className="row-title">{title}</span>{detail && <span className="row-detail">{detail}</span>}</div>
    {children !== undefined && <div className="row-end">{children}</div>}
  </div>;
}

export function Notice({ tone = 'info', children, icon: Glyph }: { tone?: 'info' | 'error' | 'success'; children: ReactNode; icon?: Icon }) {
  return <div className={cx('notice', `notice-${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>{Glyph && <Glyph />}<div>{children}</div></div>;
}
