// The Beta sheet's data: the roadmap's lanes and cards, and CHANGELOG.md read into releases.

export type Lane = 'idea' | 'planned' | 'doing' | 'done';

export const LANES: readonly { id: Lane; title: string; hint: string }[] = [
  { id: 'idea', title: 'Suggested', hint: 'What you asked for, and what we are weighing' },
  { id: 'planned', title: 'Planned', hint: 'Decided, not started yet' },
  { id: 'doing', title: 'In progress', hint: 'Being built now' },
  { id: 'done', title: 'Shipped', hint: 'Out now: see What’s new' },
];

/** A card of the public roadmap, as /api/board gives it; `asked` counts the messages filed on it. */
export interface Card {
  id: number;
  lane: Lane;
  title: string;
  body: string;
  position: number;
  moved: string;
  asked: number;
}

/** A message from the Feedback sheet that the owner has not filed yet. */
export interface InboxItem {
  id: number;
  at: string;
  message: string;
  email: string | null;
  page: string | null;
  agent: string | null;
}

/** The position that puts a card at `index` in a lane whose other cards sit at `positions` (ascending). */
export function placeAt(positions: readonly number[], index: number): number {
  const before = positions[index - 1];
  const after = positions[index];
  if (before === undefined) return after === undefined ? 1 : after - 1;
  return after === undefined ? before + 1 : (before + after) / 2;
}

/** One release of CHANGELOG.md, its notes grouped as the file groups them (Added, Changed, Fixed...). */
export interface Release {
  version: string;
  date: string;
  groups: { title: string; items: string[] }[];
}

/** The releases of a Keep a Changelog file, newest first, "Unreleased" left out. An item may wrap over lines. */
export function releases(md: string): Release[] {
  const all: Release[] = [];
  let release: Release | undefined;
  let items: string[] | undefined;
  for (const line of md.split('\n')) {
    if (line.startsWith('## ')) {
      const head = /^## \[(\d[^\]]*)\](?: - (\d{4}-\d{2}-\d{2}))?/.exec(line);
      release = head ? { version: head[1] ?? '', date: head[2] ?? '', groups: [] } : undefined;
      if (release) all.push(release);
      items = undefined;
    } else if (release && line.startsWith('### ')) {
      items = [];
      release.groups.push({ title: line.slice(4).trim(), items });
    } else if (items && line.startsWith('- ')) {
      items.push(line.slice(2).trim());
    } else if (items && /^\s+\S/.test(line)) {
      const last = items.pop();
      if (last !== undefined) items.push(`${last} ${line.trim()}`);
    }
  }
  return all;
}
