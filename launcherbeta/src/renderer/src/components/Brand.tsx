export function Brand({ compact = false }: { compact?: boolean }) {
  return <span className={compact ? 'brand brand-compact' : 'brand'}><img className="brand-logo" src="./assets/saturn-logo.png" alt="" draggable={false} />{!compact && <span>SATURN<span className="brand-fn">FN</span></span>}</span>;
}
