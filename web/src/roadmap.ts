// The Beta sheet's data: the roadmap's lanes and cards, and CHANGELOG.md read into releases.
import type { DocGeometry } from './types.ts';

export type Lane = 'idea' | 'planned' | 'doing' | 'done';

export const LANES: readonly { id: Lane; title: string; hint: string }[] = [
  { id: 'idea', title: 'Suggéré', hint: 'Ce qu’on nous a demandé, et ce que nous pesons' },
  { id: 'planned', title: 'Prévu', hint: 'Décidé, pas encore commencé' },
  { id: 'doing', title: 'En cours', hint: 'En construction en ce moment' },
  { id: 'done', title: 'Livré', hint: 'Déjà sorti\u00a0: voir Nouveautés' },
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

/** A line sent for a route without one, waiting for the owner (`proposals` in store.rs). */
export interface ProposedLineItem {
  id: number;
  at: string;
  source: string;
  route: number;
  /** The route's, or null when it is gone. */
  title: string | null;
  activity: string | null;
  line: DocGeometry;
  drawn: boolean;
  author: string | null;
  email: string | null;
  link: string | null;
  note: string | null;
  license: string;
  /** The route has drawn a line of its own since: accepting changes nothing. */
  has_line: boolean;
}

/** An outing or a route someone sent (`contributions` in store.rs): waiting for the owner, or published. */
export interface ContributedItem {
  id: number;
  at: string;
  kind: 'outing' | 'route';
  title: string;
  activity: string;
  day: string | null;
  text: string | null;
  condition: string | null;
  grade: string | null;
  line: DocGeometry;
  top: number | null;
  up: number | null;
  author: string | null;
  email: string | null;
  state: 'new' | 'accepted';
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
