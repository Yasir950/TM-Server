import { Icon, type IconName } from "../icons";

// One settings card on the Admin page
export function AdminCard({ ref, icon, title, hint, children }: { ref?: React.Ref<HTMLElement>; icon: IconName; title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section ref={ref} className="rounded-2xl border border-tm-line bg-tm-card p-5">
      <div className={`mb-4 flex gap-3 ${hint ? "items-start" : "items-center"}`}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-tm-blue-light text-tm-blue">
          <Icon name={icon} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-tm-ink">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}
