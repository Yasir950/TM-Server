// A small "available on Pro" card used in place of what the workspace's plan doesn't include
export function Locked({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-dashed border-tm-line bg-tm-surface/60 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-500">
        {title}
        <span className="rounded-md bg-tm-blue px-1.5 py-0.5 text-[10px] font-semibold text-tm-on-blue">PRO</span>
      </h2>
      <p className="mt-1 text-sm text-zinc-500">{children}</p>
    </section>
  );
}
