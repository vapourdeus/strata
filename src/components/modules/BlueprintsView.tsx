import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, FileCode, ArrowUp, X } from 'lucide-react';
import { BlueprintDoc, Project } from '../../types/strata';

interface BlueprintsViewProps {
  project: Project;
  blueprints: BlueprintDoc[];
  selectedId?: string;
  theme: 'dark' | 'light';
  onAskAboutBlueprint: (question: string, focus?: string) => void;
  returnLink?: { label: string; onReturn: () => void } | null;
}

export const BlueprintsView: React.FC<BlueprintsViewProps> = ({
  project,
  blueprints,
  selectedId,
  theme,
  onAskAboutBlueprint,
  returnLink,
}) => {
  const [tab, setTab] = useState<'floorplan' | 'mermaid' | 'documents'>('floorplan');
  const [activeDocId, setActiveDocId] = useState(selectedId || blueprints[0]?.id || '');
  const [showMermaidSource, setShowMermaidSource] = useState(false);
  const [askInput, setAskInput] = useState('');
  const [focusedComponent, setFocusedComponent] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (selectedId && blueprints.some((b) => b.id === selectedId)) {
      setActiveDocId(selectedId);
      setTab('documents');
    } else if (!blueprints.some((b) => b.id === activeDocId)) {
      setActiveDocId(blueprints[0]?.id || '');
    }
  }, [selectedId, blueprints, activeDocId]);

  useEffect(() => {
    try {
      localStorage.setItem('floorplan-theme', theme);
      const win = iframeRef.current?.contentWindow as (Window & {
        floorplanTheme?: { set: (m: 'dark' | 'light') => void };
      }) | null;
      win?.floorplanTheme?.set(theme);
    } catch {
      // Ignore pre-load timing
    }
  }, [theme, tab, project.floorplanSlug, project.floorplanUrl]);

  // Listen for Floorplan #ask=host postMessage so right-click "Ask about this" focuses that part in the Floorplan Ask bar
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.data && event.data.type === 'floorplan:ask') {
        const names = Array.isArray(event.data.items)
          ? event.data.items.map((it: { name?: string; id?: string }) => it.name || it.id).filter(Boolean)
          : [];
        const label = names.join(', ') || project.name;
        setFocusedComponent(label);
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [project.name]);

  const activeDoc = blueprints.find((b) => b.id === activeDocId) || blueprints[0];

  const mermaidCode = activeDoc
    ? [
        'flowchart LR',
        ...activeDoc.mermaidDiagram.nodes.map((n) => `  ${n.id}["${n.label}"]`),
        ...activeDoc.mermaidDiagram.edges.map((e) =>
          e.label ? `  ${e.from} -->|${e.label}| ${e.to}` : `  ${e.from} --> ${e.to}`
        ),
      ].join('\n')
    : '';

  const handleFloorplanAsk = (e: React.FormEvent) => {
    e.preventDefault();
    if (!askInput.trim()) return;
    onAskAboutBlueprint(askInput.trim(), focusedComponent ?? undefined);
    setAskInput('');
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Mode switcher */}
      <div className="h-11 px-6 border-b border-hairline flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          {returnLink && (
            <button
              type="button"
              onClick={returnLink.onReturn}
              className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong text-[12px] text-primary flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>{returnLink.label}</span>
            </button>
          )}
          <div className="flex items-center gap-1 bg-subtle p-0.5 rounded-[7px]">
          {[
            { id: 'floorplan', label: 'Floorplan' },
            { id: 'mermaid', label: 'Mermaid' },
            { id: 'documents', label: 'Documents' },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id as typeof tab)}
              className={`px-3 py-1 rounded-[5px] text-[12px] cursor-pointer transition-colors ${
                tab === item.id ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
              }`}
            >
              {item.label}
            </button>
          ))}
          </div>
        </div>

        {tab === 'floorplan' && (
          <span className="text-[12px] text-muted hidden sm:inline">
            Double-click any box to zoom inside, or use the Ask bar on the map
          </span>
        )}

        {tab === 'mermaid' && (
          <button
            type="button"
            disabled={!activeDoc}
            onClick={() => setShowMermaidSource((v) => !v)}
            className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong text-[12px] text-secondary hover:text-primary cursor-pointer disabled:opacity-40 disabled:cursor-default"
          >
            {showMermaidSource ? 'Hide Mermaid code' : 'View Mermaid code'}
          </button>
        )}
      </div>

      {/* 1. Embedded interactive Floorplan map + Floating Fast Ask Bar */}
      {tab === 'floorplan' && (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {project.floorplanNote && (
            <div className="px-6 py-2 bg-surface border-b border-hairline text-[12px] text-secondary shrink-0">
              {project.floorplanNote}
            </div>
          )}
          <div data-guide="blueprints-map" className="flex-1 w-full h-full bg-canvas overflow-hidden relative">
          {!project.floorplanUrl && (!project.floorplanSlug || (project.isOnboarding && project.floorplanSlug === 'canvas-forge')) ? (
            <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-2">
              <div className="text-[14px] font-medium text-primary">No architecture map yet</div>
              <p className="text-[12.5px] text-muted max-w-[380px]">
                Finalize your Canvas or import an existing repository to generate an interactive Floorplan architecture map.
              </p>
            </div>
          ) : (
            <>
              <iframe
                key={project.floorplanUrl ?? project.floorplanSlug}
                ref={iframeRef}
                title={`${project.name} Floorplan`}
                src={`${project.floorplanUrl ?? `/floorplan/${project.floorplanSlug}/index.html`}#tour=0&ask=host`}
                onLoad={() => {
                  try {
                    const win = iframeRef.current?.contentWindow as (Window & {
                      floorplanTheme?: { set: (m: 'dark' | 'light') => void };
                    }) | null;
                    win?.floorplanTheme?.set(theme);
                  } catch {
                    // ignore
                  }
                }}
                className="w-full h-full border-0"
              />

              {/* Fast Ask Bar anchored at top-center clear of Floorplan bottom zoom & attribution controls */}
              <div data-guide="blueprints-ask" className="absolute top-3 left-1/2 -translate-x-1/2 w-full max-w-[520px] px-4 z-20">
                <form
                  onSubmit={handleFloorplanAsk}
                  className="rounded-[12px] bg-elevated/95 backdrop-blur border border-strong p-1.5 pl-3 flex items-center gap-2 shadow-sm"
                >
                  {focusedComponent && (
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-[6px] bg-subtle border border-hairline text-[11.5px] text-primary shrink-0">
                      <span className="truncate max-w-[140px]">{focusedComponent}</span>
                      <button
                        type="button"
                        aria-label="Clear focused component"
                        onClick={() => setFocusedComponent(null)}
                        className="text-muted hover:text-primary cursor-pointer"
                      >
                        <X className="w-3 h-3" strokeWidth={1.5} />
                      </button>
                    </span>
                  )}

                  <input
                    value={askInput}
                    onChange={(e) => setAskInput(e.target.value)}
                    placeholder={`Ask anything about ${project.name}'s architecture...`}
                    aria-label="Ask about architecture"
                    className="flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none min-w-0"
                  />

                  <button
                    type="submit"
                    disabled={!askInput.trim()}
                    aria-label="Send architecture question"
                    className="w-8 h-8 rounded-[8px] btn-primary flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35 shrink-0"
                  >
                    <ArrowUp className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </form>
              </div>
            </>
          )}
          </div>
        </div>
      )}

      {/* 2. Clean Mermaid architecture diagram */}
      {tab === 'mermaid' && (
        <div className="flex-1 overflow-y-auto p-6">
          {!activeDoc ? (
            <div className="h-full flex items-center justify-center text-[13px] text-muted">
              No blueprint diagrams yet
            </div>
          ) : (
            <div className="max-w-[920px] mx-auto space-y-5">
              <div className="flex items-center gap-2">
                {blueprints.map((bp) => (
                  <button
                    key={bp.id}
                    onClick={() => setActiveDocId(bp.id)}
                    className={`h-8 px-3 rounded-[8px] border text-[12px] cursor-pointer ${
                      activeDoc.id === bp.id
                        ? 'bg-selected border-strong text-primary font-medium'
                        : 'bg-surface border-hairline text-secondary hover:text-primary'
                    }`}
                  >
                    {bp.title}
                  </button>
                ))}
              </div>

              <div className="rounded-[12px] bg-surface border border-hairline p-8 overflow-x-auto">
                <svg width="840" height="290" viewBox="0 0 840 290" className="mx-auto">
                  <defs>
                    <marker
                      id="arrow"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted)" />
                    </marker>
                  </defs>

                  {activeDoc.mermaidDiagram.edges.map((edge, idx) => {
                    const from = activeDoc.mermaidDiagram.nodes.find((n) => n.id === edge.from);
                    const to = activeDoc.mermaidDiagram.nodes.find((n) => n.id === edge.to);
                    if (!from || !to) return null;
                    const x1 = from.x + 170;
                    const y1 = from.y + 32;
                    const x2 = to.x;
                    const y2 = to.y + 32;
                    const mx = (x1 + x2) / 2;
                    const my = (y1 + y2) / 2 - 10;
                    return (
                      <g key={idx}>
                        <path
                          d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`}
                          fill="none"
                          stroke="var(--text-muted)"
                          strokeWidth="1.25"
                          markerEnd="url(#arrow)"
                        />
                        {edge.label && (
                          <text
                            x={mx}
                            y={my}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                            fontSize="11"
                            fontFamily="var(--font-mono)"
                          >
                            {edge.label}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {activeDoc.mermaidDiagram.nodes.map((node) => (
                    <g key={node.id} transform={`translate(${node.x}, ${node.y})`}>
                      <rect
                        width="170"
                        height="64"
                        rx="10"
                        fill="var(--bg-elevated)"
                        stroke="var(--border-strong)"
                        strokeWidth="1"
                      />
                      <text
                        x="16"
                        y="27"
                        fill="var(--text-primary)"
                        fontSize="13"
                        fontWeight="500"
                        fontFamily="var(--font-sans)"
                      >
                        {node.label}
                      </text>
                      <text
                        x="16"
                        y="46"
                        fill="var(--text-muted)"
                        fontSize="11"
                        fontFamily="var(--font-mono)"
                      >
                        {node.sub}
                      </text>
                    </g>
                  ))}
                </svg>
              </div>

              {showMermaidSource && (
                <pre className="p-4 rounded-[10px] bg-surface border border-hairline font-mono text-[12px] text-secondary overflow-x-auto">
                  {mermaidCode}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* 3. Blueprint Documents */}
      {tab === 'documents' && (
        <div className="flex-1 flex max-md:flex-col overflow-hidden">
          {blueprints.length > 0 && (
            <div className="hidden max-md:flex items-center px-3 py-2 border-b border-hairline bg-surface/40 shrink-0">
              <select
                aria-label="Select blueprint document"
                value={activeDoc?.id ?? ''}
                onChange={(e) => setActiveDocId(e.target.value)}
                className="w-full h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12.5px] text-primary outline-none"
              >
                {blueprints.map((bp) => (
                  <option key={bp.id} value={bp.id}>
                    {bp.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="w-[256px] max-md:hidden shrink-0 border-r border-hairline bg-surface/40 p-2.5 overflow-y-auto space-y-5">
            {(['Containers', 'Components', 'Feature Blueprints'] as const).map((cat) => {
              const list = blueprints.filter((b) => b.category === cat);
              if (list.length === 0) return null;
              return (
                <div key={cat}>
                  <div className="px-2 pb-1.5 text-[12px] text-muted">{cat}</div>
                  <div className="space-y-0.5">
                    {list.map((bp) => (
                      <button
                        key={bp.id}
                        onClick={() => setActiveDocId(bp.id)}
                        className={`w-full text-left px-2.5 py-2 rounded-[8px] text-[13px] transition-colors cursor-pointer ${
                          activeDoc?.id === bp.id
                            ? 'bg-selected text-primary font-medium'
                            : 'text-secondary hover:text-primary hover-surface'
                        }`}
                      >
                        {bp.title}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto px-8 py-8">
            {activeDoc ? (
              <div className="max-w-[680px] mx-auto space-y-5">
                <div>
                  <div className="text-[12px] font-mono text-muted mb-1">
                    {activeDoc.id} · {activeDoc.category}
                  </div>
                  <h1 className="text-[22px] font-medium text-primary">{activeDoc.title}</h1>
                  <p className="text-[14px] text-secondary mt-2 leading-relaxed">{activeDoc.summary}</p>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {activeDoc.files.map((f) => (
                    <span
                      key={f}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] bg-surface border border-hairline font-mono text-[11.5px] text-secondary"
                    >
                      <FileCode className="w-3.5 h-3.5 text-muted" strokeWidth={1.5} />
                      {f}
                    </span>
                  ))}
                </div>

                <p className="text-[14px] text-secondary leading-relaxed pt-2">{activeDoc.body}</p>
              </div>
            ) : (
              <div className="text-[13px] text-muted">No blueprint documents yet</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
