import { Download, Plus, Workflow } from 'lucide-react';
import { LogoMark } from './LogoMark';

/** No projects yet: three ways to start, nothing pretend. */
export function EmptyWorkspace({ name, onNew, onImport, onExample }: { name: string; onNew: () => void; onImport: () => void; onExample: () => void }) {
  const opts = [
    { title: 'New project', desc: 'An empty canvas for your idea.', icon: <Plus className="w-4 h-4" strokeWidth={1.5} />, run: onNew },
    { title: 'Import an existing project', desc: 'Bring in a repo and your past Claude or Codex chat.', icon: <Download className="w-4 h-4" strokeWidth={1.5} />, run: onImport },
    { title: 'Open the example project', desc: 'A filled-in canvas to look around first.', icon: <Workflow className="w-4 h-4" strokeWidth={1.5} />, run: onExample },
  ];
  return (
    <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
      <div className="w-full max-w-[440px] space-y-6">
        <div className="flex items-center gap-2.5">
          <LogoMark />
          <span className="text-[14px] font-medium text-primary">Strata</span>
        </div>
        <div>
          <h1 className="text-[20px] font-medium text-primary">{name ? `No projects yet, ${name.split(/\s+/)[0]}` : 'No projects yet'}</h1>
          <p className="text-[13px] text-secondary mt-1.5">Start one to get a canvas, an agent chat and a task board.</p>
        </div>
        <div className="space-y-2">
          {opts.map((o) => (
            <button key={o.title} onClick={o.run} className="w-full text-left p-3.5 rounded-[10px] bg-surface border border-hairline hover:border-strong flex items-start gap-3 cursor-pointer">
              <span className="w-8 h-8 rounded-[8px] bg-subtle border border-hairline flex items-center justify-center text-secondary shrink-0">{o.icon}</span>
              <span>
                <span className="block text-[13.5px] font-medium text-primary">{o.title}</span>
                <span className="block text-[12.5px] text-secondary mt-0.5">{o.desc}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
