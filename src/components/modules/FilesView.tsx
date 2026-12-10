import React, { useEffect, useState } from 'react';
import { formatExactTime, formatRelativeTime } from '../../lib/time';
import {
  Folder,
  FileText,
  FileCode,
  Image as ImageIcon,
  FileSpreadsheet,
  Upload,
  FolderPlus,
  LayoutGrid,
  List,
  RefreshCw,
  Cloud,
  ChevronRight,
  MessageSquare,
  X,
  Link2,
  Trash2,
  Pencil,
} from 'lucide-react';
import { CloudMirrorConfig, DriveFileItem, Project } from '../../types/strata';
import { SyncFolderPicker } from '../SyncFolderPicker';
import { confirmDialog } from '../../lib/confirm';

interface FilesViewProps {
  project: Project;
  files: DriveFileItem[];
  selectedId?: string;
  onUploadFiles: (parentId: string | null, files: File[]) => void;
  onCreateFolder: (parentId: string | null, name: string) => void;
  onMoveFileToFolder: (fileId: string, folderId: string | null) => void;
  onDeleteFile?: (fileId: string) => void;
  onRenameFile?: (fileId: string, name: string) => void;
  onUpdateCloudMirror: (folderUrl: string) => void;
  onSyncNow: () => void;
  onAskAboutFile: (file: DriveFileItem) => void;
}

function inferKind(name: string): DriveFileItem['kind'] {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.md')) return 'md';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  if (lower.endsWith('.csv')) return 'csv';
  if (/\.(png|jpg|jpeg|webp|gif|svg)$/.test(lower)) return 'image';
  return 'txt';
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const FilesView: React.FC<FilesViewProps> = ({
  project,
  files,
  selectedId,
  onUploadFiles,
  onCreateFolder,
  onMoveFileToFolder,
  onDeleteFile,
  onRenameFile,
  onUpdateCloudMirror,
  onSyncNow,
  onAskAboutFile,
}) => {
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [layout, setLayout] = useState<'list' | 'grid'>('list');
  const [selectedFileId, setSelectedFileId] = useState<string | null>(selectedId ?? null);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!selectedId) return;
    const hit = files.find((f) => f.id === selectedId);
    if (!hit) return;
    if (hit.kind === 'folder') {
      setCurrentFolderId(hit.id);
      setSelectedFileId(null);
    } else {
      setCurrentFolderId(hit.parentId ?? null);
      setSelectedFileId(hit.id);
    }
  }, [selectedId]);
  const [dragActive, setDragActive] = useState(false);
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');

  const [mirrorModalOpen, setMirrorModalOpen] = useState(false);

  useEffect(() => {
    if (!mirrorModalOpen && !newFolderOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (mirrorModalOpen) setMirrorModalOpen(false);
        else if (newFolderOpen) setNewFolderOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mirrorModalOpen, newFolderOpen]);
  const [mirrorProvider, setMirrorProvider] = useState<CloudMirrorConfig['provider']>(
    project.cloudMirror.provider === 'none' ? 'local-folder' : project.cloudMirror.provider
  );
  const [mirrorUrl, setMirrorUrl] = useState(
    project.cloudMirror.provider === 'local-folder' ? '' : project.cloudMirror.folderUrl
  );
  const [mirrorFolderName, setMirrorFolderName] = useState(
    project.cloudMirror.folderName || project.name
  );

  useEffect(() => {
    setMirrorProvider(project.cloudMirror.provider === 'none' ? 'local-folder' : project.cloudMirror.provider);
    setMirrorUrl(project.cloudMirror.provider === 'local-folder' ? '' : project.cloudMirror.folderUrl);
    setMirrorFolderName(project.cloudMirror.folderName || project.name);
  }, [project.id, project.cloudMirror.provider, project.cloudMirror.folderUrl, project.cloudMirror.folderName, project.name]);

  const q = searchQuery.trim().toLowerCase();
  const visibleItems = files
    .filter((f) => (q ? f.name.toLowerCase().includes(q) : f.parentId === currentFolderId))
    .sort((a, b) => {
      if (a.kind === 'folder' && b.kind !== 'folder') return -1;
      if (a.kind !== 'folder' && b.kind === 'folder') return 1;
      return a.name.localeCompare(b.name);
    });

  const breadcrumbs: DriveFileItem[] = [];
  {
    const visited = new Set<string>();
    let cur = files.find((f) => f.id === currentFolderId) || null;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      breadcrumbs.unshift(cur);
      cur = cur.parentId ? files.find((f) => f.id === cur!.parentId) || null : null;
    }
  }
  const currentFolder = breadcrumbs[breadcrumbs.length - 1] || null;
  const selectedFile = files.find((f) => f.id === selectedFileId) || null;

  const fileIcon = (kind: DriveFileItem['kind']) => {
    switch (kind) {
      case 'folder':
        return <Folder className="w-4 h-4 text-secondary" strokeWidth={1.5} />;
      case 'html':
        return <FileCode className="w-4 h-4 text-muted" strokeWidth={1.5} />;
      case 'image':
        return <ImageIcon className="w-4 h-4 text-muted" strokeWidth={1.5} />;
      case 'csv':
        return <FileSpreadsheet className="w-4 h-4 text-muted" strokeWidth={1.5} />;
      default:
        return <FileText className="w-4 h-4 text-muted" strokeWidth={1.5} />;
    }
  };

  const handleNativeDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);

    if (draggedItemId) {
      setDraggedItemId(null);
      return;
    }

    const dropped = Array.from(e.dataTransfer.files || []);
    if (dropped.length > 0) onUploadFiles(currentFolderId, dropped);
  };

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files || []);
    if (picked.length > 0) onUploadFiles(currentFolderId, picked);
    e.target.value = '';
  };

  const handleCreateFolder = (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderNameInput.trim()) return;
    onCreateFolder(currentFolderId, folderNameInput.trim());
    setFolderNameInput('');
    setNewFolderOpen(false);
  };

  const handleSaveMirror = (e: React.FormEvent) => {
    e.preventDefault();
    if (!mirrorUrl.trim()) return;
    onUpdateCloudMirror(mirrorUrl.trim());
    setMirrorModalOpen(false);
  };

  const providerLabel =
    project.cloudMirror.provider === 'local-folder'
      ? project.cloudMirror.localSource === 'google-drive'
        ? 'Google Drive'
        : project.cloudMirror.localSource === 'sharepoint'
        ? 'SharePoint'
        : 'OneDrive'
      : project.cloudMirror.provider === 'google-drive'
      ? 'Google Drive'
      : project.cloudMirror.provider === 'sharepoint'
      ? 'SharePoint'
      : 'Local only';

  return (
    <div
      className="h-full flex flex-col overflow-hidden relative"
      onDragOver={(e) => {
        e.preventDefault();
        if (!draggedItemId) setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={handleNativeDrop}
    >
      {/* Top Drive toolbar */}
      <div className="h-11 px-6 border-b border-hairline flex items-center justify-between gap-3 shrink-0">
        {/* Breadcrumbs */}
        <div className="flex items-center gap-1.5 text-[13px] min-w-0">
          <button
            onClick={() => {
              setCurrentFolderId(null);
              setSelectedFileId(null);
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.stopPropagation();
              if (draggedItemId) {
                onMoveFileToFolder(draggedItemId, null);
                setDraggedItemId(null);
              }
            }}
            className={`hover:text-primary transition-colors cursor-pointer ${
              currentFolder ? 'text-muted' : 'text-primary font-medium'
            }`}
          >
            {project.cloudMirror.folderName || project.name}
          </button>
          {breadcrumbs.map((folder, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={folder.id}>
                <ChevronRight className="w-3.5 h-3.5 text-muted shrink-0" strokeWidth={1.5} />
                {isLast ? (
                  <span className="text-primary font-medium truncate">{folder.name}</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setCurrentFolderId(folder.id);
                      setSelectedFileId(null);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.stopPropagation();
                      if (draggedItemId && draggedItemId !== folder.id) {
                        onMoveFileToFolder(draggedItemId, folder.id);
                        setDraggedItemId(null);
                      }
                    }}
                    className="text-muted hover:text-primary transition-colors cursor-pointer truncate"
                  >
                    {folder.name}
                  </button>
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter files..."
            aria-label="Filter files"
            className="h-8 w-[160px] px-2.5 rounded-[7px] bg-surface border border-hairline text-[12px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
          <div className="flex items-center bg-subtle p-0.5 rounded-[7px]">
            <button
              onClick={() => setLayout('list')}
              title="List view"
              className={`w-7 h-7 rounded-[5px] flex items-center justify-center cursor-pointer ${
                layout === 'list' ? 'bg-surface text-primary' : 'text-muted hover:text-primary'
              }`}
            >
              <List className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
            <button
              onClick={() => setLayout('grid')}
              title="Grid view"
              className={`w-7 h-7 rounded-[5px] flex items-center justify-center cursor-pointer ${
                layout === 'grid' ? 'bg-surface text-primary' : 'text-muted hover:text-primary'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>

          <button
            onClick={() => setNewFolderOpen(true)}
            className="h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>New folder</span>
          </button>

          <label className="h-8 px-3 rounded-[8px] btn-primary flex items-center gap-1.5 text-[12px] font-medium cursor-pointer">
            <Upload className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Upload</span>
            <input type="file" multiple onChange={handleFileInput} className="hidden" />
          </label>
        </div>
      </div>

      {/* Two-way Cloud Mirror strip */}
      <div className="px-6 py-2.5 border-b border-hairline bg-surface/40 flex items-center justify-between gap-3 flex-wrap text-[12px]">
        <div className="flex items-center gap-2 min-w-0">
          <Cloud className="w-4 h-4 text-secondary shrink-0" strokeWidth={1.5} />
          {project.cloudMirror.provider !== 'none' ? (
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span className="text-primary font-medium">{providerLabel} mirror</span>
              <span className="text-muted">·</span>
              {project.cloudMirror.provider === 'local-folder' ? (
                <span className="font-mono text-secondary truncate max-w-[340px]" title={project.cloudMirror.folderUrl}>
                  {project.cloudMirror.folderUrl}
                </span>
              ) : (
                <a
                  href={project.cloudMirror.folderUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-secondary hover:text-primary underline underline-offset-2 truncate max-w-[340px]"
                >
                  {project.cloudMirror.folderUrl}
                </a>
              )}
              {project.cloudMirror.lastError ? (
                <span className="text-secondary">· {project.cloudMirror.lastError}</span>
              ) : (
                <span className="text-muted">
                  · {project.cloudMirror.folderName ? `${project.cloudMirror.folderName}, ` : ''}two-way synced {project.cloudMirror.lastSynced.toLowerCase()}
                </span>
              )}
            </div>
          ) : (
            <span className="text-secondary">
              Mirror a Google Drive, OneDrive or SharePoint folder two ways
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {project.cloudMirror.provider !== 'none' && (
            <button
              onClick={onSyncNow}
              className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>Sync now</span>
            </button>
          )}
          <button
            data-guide="mirror"
            onClick={() => setMirrorModalOpen(true)}
            className="h-7 px-2.5 rounded-[6px] bg-surface border border-hairline hover:border-strong flex items-center gap-1.5 text-[12px] text-primary cursor-pointer"
          >
            <Link2 className="w-3.5 h-3.5 text-secondary" strokeWidth={1.5} />
            <span>{project.cloudMirror.provider !== 'none' ? 'Change folder' : 'Link a cloud folder'}</span>
          </button>
        </div>
      </div>

      {/* Main File Explorer + Optional Preview Pane */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-6">
          {visibleItems.length === 0 ? (
            <div className="h-[260px] rounded-[12px] border border-dashed border-strong flex flex-col items-center justify-center text-center gap-2">
              <Upload className="w-5 h-5 text-muted" strokeWidth={1.5} />
              <div className="text-[13.5px] text-primary font-medium">Drop files anywhere here</div>
              <div className="text-[12px] text-muted">
                PDFs, Markdown, wireframes, CSVs and images sync automatically with your linked cloud folder
              </div>
            </div>
          ) : layout === 'list' ? (
            <div className="rounded-[12px] bg-surface border border-hairline overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-hairline text-[12px] text-muted">
                    <th className="py-2.5 px-4 font-normal">Name</th>
                    <th className="py-2.5 px-4 font-normal">Owner</th>
                    <th className="py-2.5 px-4 font-normal">Modified</th>
                    <th className="py-2.5 px-4 font-normal">Size</th>
                    <th className="py-2.5 px-4 font-normal text-right">Sync</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline text-[13px]">
                  {visibleItems.map((item) => {
                    const selected = selectedFileId === item.id;
                    return (
                      <tr
                        key={item.id}
                        draggable
                        onDragStart={() => setDraggedItemId(item.id)}
                        onDragEnd={() => setDraggedItemId(null)}
                        onDragOver={(e) => {
                          if (item.kind === 'folder') e.preventDefault();
                        }}
                        onDrop={(e) => {
                          if (item.kind === 'folder' && draggedItemId && draggedItemId !== item.id) {
                            e.stopPropagation();
                            onMoveFileToFolder(draggedItemId, item.id);
                            setDraggedItemId(null);
                          }
                        }}
                        onClick={() => {
                          if (item.kind === 'folder') {
                            setCurrentFolderId(item.id);
                            setSelectedFileId(null);
                          } else {
                            setSelectedFileId(item.id);
                          }
                        }}
                        className={`cursor-pointer transition-colors ${
                          selected ? 'bg-selected' : 'hover-surface'
                        }`}
                      >
                        <td className="py-2.5 px-4">
                          <div className="flex items-center gap-2.5">
                            {fileIcon(item.kind)}
                            <span className="text-primary font-medium">{item.name}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-secondary">{item.updatedBy}</td>
                        <td className="py-2.5 px-4 text-muted" title={formatExactTime(item.updatedAt)}>
                          {formatRelativeTime(item.updatedAt)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[12px] tabular-nums text-muted">
                          {item.sizeLabel}
                        </td>
                        <td className="py-2.5 px-4 text-right text-[12px] text-muted capitalize">
                          {item.syncState}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
              {visibleItems.map((item) => {
                const selected = selectedFileId === item.id;
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={() => setDraggedItemId(item.id)}
                    onDragOver={(e) => {
                      if (item.kind === 'folder') e.preventDefault();
                    }}
                    onDrop={(e) => {
                      if (item.kind === 'folder' && draggedItemId && draggedItemId !== item.id) {
                        e.stopPropagation();
                        onMoveFileToFolder(draggedItemId, item.id);
                        setDraggedItemId(null);
                      }
                    }}
                    onClick={() => {
                      if (item.kind === 'folder') {
                        setCurrentFolderId(item.id);
                        setSelectedFileId(null);
                      } else {
                        setSelectedFileId(item.id);
                      }
                    }}
                    className={`p-4 rounded-[12px] bg-surface border cursor-pointer transition-colors space-y-3 ${
                      selected ? 'border-strong bg-selected' : 'border-hairline hover:border-strong'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      {fileIcon(item.kind)}
                      <span className="text-[11px] font-mono text-muted">{item.sizeLabel}</span>
                    </div>
                    <div>
                      <div className="text-[13px] font-medium text-primary truncate">{item.name}</div>
                      <div className="text-[11.5px] text-muted mt-0.5" title={formatExactTime(item.updatedAt)}>
                        {item.updatedBy} · {formatRelativeTime(item.updatedAt)}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="mt-4 text-[12px] text-muted">
            Tip: drag files from your desktop into this window, or drag items onto a folder to organize.
          </div>
        </div>

        {/* File preview drawer */}
        {selectedFile && selectedFile.kind !== 'folder' && (
          <aside className="w-[320px] shrink-0 border-l border-hairline bg-surface/50 flex flex-col">
            <div className="h-11 px-4 border-b border-hairline flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-primary truncate">{selectedFile.name}</span>
              <button
                type="button"
                aria-label="Close file preview"
                onClick={() => setSelectedFileId(null)}
                className="text-muted hover:text-primary cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
            <div className="p-4 flex-1 overflow-y-auto space-y-4">
              <div className="space-y-1 text-[12px] text-muted">
                <div>Type: <span className="text-secondary font-mono">{selectedFile.kind}</span></div>
                <div>Size: <span className="text-secondary font-mono">{selectedFile.sizeLabel}</span></div>
                <div>
                  Updated:{' '}
                  <span className="text-secondary" title={formatExactTime(selectedFile.updatedAt)}>
                    {formatRelativeTime(selectedFile.updatedAt)} by {selectedFile.updatedBy}
                  </span>
                </div>
                <div>Mirror status: <span className="text-secondary capitalize">{selectedFile.syncState}</span></div>
              </div>

              {selectedFile.kind === 'image' && (
                <img
                  src={`/api/files/${selectedFile.id}/content`}
                  alt={selectedFile.name}
                  className="w-full rounded-[8px] border border-hairline bg-canvas"
                />
              )}
              {selectedFile.kind === 'pdf' && selectedFile.storagePath && (
                <iframe
                  title={selectedFile.name}
                  src={`/api/files/${selectedFile.id}/content`}
                  className="w-full h-[260px] rounded-[8px] border border-hairline bg-canvas"
                />
              )}
              {selectedFile.kind === 'html' && selectedFile.storagePath && (
                <iframe
                  title={selectedFile.name}
                  src={`/api/files/${selectedFile.id}/content`}
                  sandbox="allow-scripts"
                  className="w-full h-[260px] rounded-[8px] border border-hairline bg-canvas"
                />
              )}
              {selectedFile.previewText && selectedFile.kind !== 'image' && (
                <pre className="p-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[11.5px] text-secondary whitespace-pre-wrap leading-relaxed">
                  {selectedFile.previewText}
                </pre>
              )}

              <a
                href={`/api/files/${selectedFile.id}/content?download=1`}
                className="w-full h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center justify-center gap-1.5 text-[12px] text-primary cursor-pointer"
              >
                <span>Download</span>
              </a>

              <button
                type="button"
                onClick={() => onAskAboutFile(selectedFile)}
                className="w-full h-8 px-3 rounded-[8px] btn-primary flex items-center justify-center gap-1.5 text-[12px] font-medium cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>Ask agent about this file</span>
              </button>

              {(onRenameFile || onDeleteFile) && (
                <div className="pt-2 border-t border-hairline space-y-2">
                  {renamingId === selectedFile.id && onRenameFile ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (renameInput.trim() && renameInput.trim() !== selectedFile.name) {
                          onRenameFile(selectedFile.id, renameInput.trim());
                        }
                        setRenamingId(null);
                      }}
                      className="flex gap-1.5"
                    >
                      <input
                        autoFocus
                        value={renameInput}
                        onChange={(e) => setRenameInput(e.target.value)}
                        aria-label="New file name"
                        className="flex-1 h-8 px-2.5 rounded-[6px] bg-canvas border border-hairline text-[12px] text-primary outline-none focus:border-strong"
                      />
                      <button type="submit" className="h-8 px-2.5 rounded-[6px] btn-primary text-[12px] cursor-pointer">
                        Save
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2">
                      {onRenameFile && (
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(selectedFile.id);
                            setRenameInput(selectedFile.name);
                          }}
                          className="flex-1 h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center justify-center gap-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>Rename</span>
                        </button>
                      )}
                      {onDeleteFile && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (await confirmDialog(`Delete "${selectedFile.name}"? This cannot be undone.`, 'Delete')) {
                              onDeleteFile(selectedFile.id);
                              setSelectedFileId(null);
                            }
                          }}
                          className="flex-1 h-8 px-3 rounded-[8px] bg-surface border border-hairline hover:border-strong flex items-center justify-center gap-1.5 text-[12px] text-secondary hover:text-primary cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Drag-and-drop overlay */}
      {dragActive && (
        <div className="absolute inset-3 z-30 rounded-[14px] bg-elevated/95 border-2 border-dashed border-[var(--accent)] flex flex-col items-center justify-center gap-2 pointer-events-none">
          <Upload className="w-6 h-6 text-primary" strokeWidth={1.5} />
          <div className="text-[15px] font-medium text-primary">Drop files to add and sync</div>
          <div className="text-[12.5px] text-secondary">
            Files added here mirror automatically to {providerLabel}
          </div>
        </div>
      )}

      {/* New Folder Modal */}
      {newFolderOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          onClick={() => setNewFolderOpen(false)}
        >
          <form
            onSubmit={handleCreateFolder}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[360px] rounded-[12px] bg-elevated border border-strong p-5 space-y-4"
          >
            <div className="text-[15px] font-medium text-primary">New folder</div>
            <input
              autoFocus
              value={folderNameInput}
              onChange={(e) => setFolderNameInput(e.target.value)}
              placeholder="Folder name"
              className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline text-[13px] text-primary outline-none focus:border-strong"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-3.5 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
              >
                Create
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cloud Mirror Config Modal */}
      {mirrorModalOpen && (
        <div
          data-guide="mirror-modal"
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setMirrorModalOpen(false)}
        >
          <form
            onSubmit={handleSaveMirror}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[480px] rounded-[14px] bg-elevated border border-strong p-6 space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-[16px] font-medium text-primary">Mirror cloud folder</h2>
                <p className="text-[12.5px] text-secondary mt-1">
                  Keep Strata Files synced two ways with a cloud folder.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close mirror modal"
                onClick={() => setMirrorModalOpen(false)}
                className="text-muted hover:text-primary cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex items-center gap-1 bg-subtle p-0.5 rounded-[8px]">
              {[
                { id: 'local-folder', label: 'On this computer' },
                { id: 'google-drive', label: 'Drive link' },
                { id: 'sharepoint', label: 'SharePoint link' },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setMirrorProvider(p.id as CloudMirrorConfig['provider'])}
                  className={`flex-1 h-8 rounded-[6px] text-[12.5px] cursor-pointer ${
                    mirrorProvider === p.id ? 'bg-surface text-primary font-medium' : 'text-muted hover:text-primary'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {mirrorProvider === 'local-folder' ? (
              <>
                <p className="text-[12px] text-muted">
                  Pick a folder that Google Drive for desktop or OneDrive syncs on this computer. No sign-in or OAuth app needed.
                </p>
                <SyncFolderPicker
                  suggestedName={project.name}
                  onPick={(p) => {
                    onUpdateCloudMirror(p);
                    setMirrorModalOpen(false);
                  }}
                />
              </>
            ) : (
            <>
            <div className="space-y-1.5">
              <label className="text-[12px] text-secondary">Folder URL</label>
              <input
                value={mirrorUrl}
                onChange={(e) => setMirrorUrl(e.target.value)}
                placeholder={mirrorProvider === 'sharepoint' ? 'https://contoso.sharepoint.com/:f:/s/team/...' : 'https://drive.google.com/drive/folders/...'}
                className="w-full h-9 px-3 rounded-[8px] bg-canvas border border-hairline font-mono text-[12px] text-primary outline-none focus:border-strong"
              />
            </div>

            <p className="text-[12px] text-muted">
              Strata reads the folder name from {mirrorProvider === 'sharepoint' ? 'Microsoft Graph' : 'Google Drive'} once the
              {mirrorProvider === 'sharepoint' ? ' SharePoint / OneDrive' : ' Google Drive'} connector is signed in. Until then files stay local.
            </p>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setMirrorModalOpen(false)}
                className="h-8 px-3 rounded-[8px] text-[12px] text-secondary hover:text-primary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-4 rounded-[8px] btn-primary text-[12px] font-medium cursor-pointer"
              >
                Enable two-way mirror
              </button>
            </div>
            </>
            )}
          </form>
        </div>
      )}
    </div>
  );
};
