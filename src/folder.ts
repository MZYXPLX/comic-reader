// Opening a whole folder of pages: chosen with the folder picker or dropped onto the page.
// Files are read in path order (subfolders included), so chapters in subfolders stay in sequence.

export interface Picked {
  files: File[];
  /** Name of the top folder, when a folder was picked or dropped. */
  folder?: string;
}

const byPath = (a: { path: string }, b: { path: string }) => a.path.localeCompare(b.path, undefined, { numeric: true });
const hidden = (path: string) => path.split('/').some((part) => part.startsWith('.') || part === '__MACOSX');

/** Files from the folder picker (`<input webkitdirectory>`), in path order. */
export function fromFolderInput(list: FileList): Picked {
  const items = [...list]
    .map((file) => ({ file, path: file.webkitRelativePath || file.name }))
    .filter((it) => !hidden(it.path))
    .sort(byPath);
  const first = items[0]?.path ?? '';
  return { files: items.map((it) => it.file), folder: first.includes('/') ? first.split('/')[0] : undefined };
}

/**
 * Files from a drop. Dropped folders are read recursively; a drop of plain files keeps the
 * browser's file list. Returns no folder name when nothing dropped was a folder.
 */
export async function fromDrop(dt: DataTransfer): Promise<Picked> {
  const entries = [...dt.items]
    .filter((it) => it.kind === 'file')
    .map((it) => it.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (!entries.some((e) => e.isDirectory)) return { files: [...dt.files] };
  const found: { file: File; path: string }[] = [];
  for (const e of entries) await walk(e, found);
  found.sort(byPath);
  const folder = entries.length === 1 ? entries[0].name : undefined;
  return { files: found.filter((it) => !hidden(it.path)).map((it) => it.file), folder };
}

async function walk(entry: FileSystemEntry, out: { file: File; path: string }[]): Promise<void> {
  const path = entry.fullPath.replace(/^\//, '');
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    out.push({ file, path });
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries returns the folder's contents in batches; keep reading until a batch is empty.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    for (const child of batch) await walk(child, out);
  }
}
